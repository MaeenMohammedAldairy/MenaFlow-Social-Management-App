import { and, eq } from "drizzle-orm";
import type { Router } from "express";

import { db, productExtractionSuggestions, products } from "@workspace/db";

import { metaString } from "../lib/meta-inbox-utils";
import { requireOwnerId } from "../lib/owner-access";
import { acceptedExtractionProductFields } from "../lib/product-draft-policy";
import { supportedAvailability } from "../lib/product-extraction-evidence.ts";
import {
  recordExtractionEvent,
  requireProductWriter,
} from "../lib/product-intake-service.ts";
import { resolveWhatsAppSourceMediaIds } from "../lib/product-source-media.ts";
import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context";

export function registerProductExtractionMergeRoute(router: Router): void {
  /**
   * One-tap merge (strict plan Phase 5): fold a duplicate suggestion INTO the
   * catalog product it matches, instead of forcing the merchant through the
   * proposal diff flow. The merge is fill-only by design (owner decision
   * 2026-12-21): it writes fields the product does not have yet (empty
   * description/category/price/availability, new aliases) and appends the
   * suggestion's source media, but it never silently overwrites a value the
   * merchant already has — corrections belong in the proposal flow above.
   * The suggestion closes as `accepted_update` with the merge recorded in its
   * evidence, so the outcome stays auditable without a new status value.
   */
  router.post(
    "/social/products/whatsapp-extractions/:id/merge",
    requireWorkspace,
    requireProductWriter,
    async (req, res) => {
      const ownerId = requireOwnerId(req, res);
      if (!ownerId) return;
      const workspaceId = requestWorkspaceId(req);
      const suggestionId = metaString(req.params.id);
      if (!suggestionId) {
        res.status(400).json({ error: "معرّف الاقتراح غير صالح." });
        return;
      }
      const requestedProductId =
        typeof req.body?.productId === "string" && req.body.productId.trim()
          ? req.body.productId.trim()
          : null;

      const outcome = await db.transaction(async (transaction) => {
        const [suggestion] = await transaction
          .select()
          .from(productExtractionSuggestions)
          .where(
            and(
              eq(productExtractionSuggestions.id, suggestionId),
              eq(productExtractionSuggestions.workspaceId, workspaceId),
            ),
          )
          .for("update")
          .limit(1);
        if (!suggestion) return { status: "missing" as const };
        if (
          suggestion.status !== "review" &&
          suggestion.status !== "possible_duplicate"
        ) {
          return { status: "conflict" as const };
        }
        const productId = requestedProductId ?? suggestion.matchedProductId;
        if (!productId) return { status: "no_match" as const };
        const [product] = await transaction
          .select()
          .from(products)
          .where(
            and(
              eq(products.id, productId),
              eq(products.workspaceId, workspaceId),
            ),
          )
          .for("update")
          .limit(1);
        if (!product) return { status: "product_missing" as const };

        const candidate = suggestion.extractedData as Partial<{
          name: string | null;
          description: string | null;
          price: string | null;
          currency: string | null;
          rawPriceText: string | null;
          priceStatus: string | null;
          availability: "in_stock" | "out_of_stock" | "preorder" | null;
          aliases: string[];
        }>;
        const evidence =
          (suggestion.evidence as Record<string, unknown> | null) ?? {};
        const patch: Partial<typeof products.$inferInsert> = {};
        const mergedFields: string[] = [];

        if (
          !product.name?.trim() &&
          typeof candidate.name === "string" &&
          candidate.name.trim()
        ) {
          patch.name = candidate.name.trim();
          mergedFields.push("name");
        }
        if (
          !product.description?.trim() &&
          typeof candidate.description === "string" &&
          candidate.description.trim()
        ) {
          patch.description = candidate.description.trim();
          mergedFields.push("description");
        }
        if (!product.category && suggestion.category) {
          patch.category = suggestion.category;
          mergedFields.push("category");
        }
        if (product.price == null && candidate.price && candidate.currency) {
          const accepted = acceptedExtractionProductFields({
            price: candidate.price,
            currency: candidate.currency,
            rawPriceText: candidate.rawPriceText ?? null,
            priceStatus: candidate.priceStatus ?? null,
          });
          if (accepted.price != null && accepted.currency) {
            patch.price = accepted.price;
            patch.currency = accepted.currency;
            mergedFields.push("price");
          }
        }
        const candidateAvailability = supportedAvailability(
          candidate.availability,
          evidence.availability as string | undefined,
        )
          ? candidate.availability
          : null;
        if (
          candidateAvailability &&
          (!product.availability || product.availability === "unknown")
        ) {
          patch.availability = candidateAvailability;
          mergedFields.push("availability");
        }
        const aliasUnion = [
          ...new Set([
            ...((product.aliases ?? []) as string[]),
            ...((candidate.aliases ?? []) as string[]),
          ]),
        ];
        if (aliasUnion.length > (product.aliases?.length ?? 0)) {
          patch.aliases = aliasUnion;
          mergedFields.push("aliases");
        }

        const sourceMedia = await resolveWhatsAppSourceMediaIds({
          workspaceId,
          suggestionId,
          transaction,
        });
        const existingMedia = (product.mediaUrls ?? []) as string[];
        const mergedMedia = [
          ...new Set([...existingMedia, ...sourceMedia]),
        ].slice(0, 20);
        const mediaAttached = mergedMedia.length - existingMedia.length;
        if (mediaAttached > 0) {
          patch.mediaUrls = mergedMedia;
          mergedFields.push("media");
        }

        patch.updatedAt = new Date();
        patch.lastExtractionSuggestionId = suggestionId;
        await transaction
          .update(products)
          .set(patch)
          .where(eq(products.id, product.id));

        const mergedAt = new Date().toISOString();
        await transaction
          .update(productExtractionSuggestions)
          .set({
            status: "accepted_update",
            // Evidence is a flat string map on this table; the merge outcome
            // travels as merge* keys (see SUGGESTION_MERGED event for the
            // structured record).
            evidence: {
              ...evidence,
              mergeProductId: product.id,
              mergeAt: mergedAt,
              mergeFields: mergedFields.join(","),
              mergeMediaAttached: String(mediaAttached),
            },
            updatedAt: new Date(),
          })
          .where(eq(productExtractionSuggestions.id, suggestionId));

        return {
          status: "merged" as const,
          productId: product.id,
          mergedFields,
          mediaAttached,
        };
      });

      if (
        outcome.status === "missing" ||
        outcome.status === "product_missing"
      ) {
        res
          .status(404)
          .json({ error: "الاقتراح أو المنتج غير موجود في المساحة." });
        return;
      }
      if (outcome.status === "conflict") {
        res.status(409).json({ error: "هذا الاقتراح لم يعد قابلًا للدمج." });
        return;
      }
      if (outcome.status === "no_match") {
        res
          .status(422)
          .json({ error: "لا يوجد منتج مطابق لدمج هذا الاقتراح فيه." });
        return;
      }
      await recordExtractionEvent({
        workspaceId,
        event: "SUGGESTION_MERGED",
        suggestionId,
        context: {
          productId: outcome.productId,
          fieldsFilled: outcome.mergedFields,
          mediaAttached: outcome.mediaAttached,
        },
      });
      res.json({
        productId: outcome.productId,
        mergedFields: outcome.mergedFields,
        mediaAttached: outcome.mediaAttached,
      });
    },
  );
}
