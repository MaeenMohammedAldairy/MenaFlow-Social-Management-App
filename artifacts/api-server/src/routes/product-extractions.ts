import { createHash, randomUUID } from "node:crypto";

import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import {
  PostgresRateLimitStore,
  resolveRateLimitStoreMode,
} from "../lib/postgres-rate-limit-store";
import { resolveManualReprocessRateLimit } from "../lib/whatsapp-extraction-rate-limits";
import {
  db,
  menaWhatsAppGroups,
  menaWhatsAppLinkCandidates,
  menaWhatsAppMessageMedia,
  menaInventoryMovements,
  menaProductChanges,
  menaProductChangeProposals,
  menaProductExtractionEvents,
  menaProductMatchCandidates,
  menaProductSupplierOffers,
  menaProductSuppliers,
  menaWhatsAppMessages,
  pool,
  productExtractionSources,
  productExtractionSuggestions,
  products,
  whatsappProductExtractionJobs,
  workspaces,
} from "@workspace/db";
import { canonicalWhatsAppSenderId } from "../lib/whatsapp-message-sender.ts";
import { metaString } from "../lib/meta-inbox-utils";
import { resolveWhatsAppSourceMediaIds } from "../lib/product-source-media.ts";
import {
  existingWorkspaceProductMediaIds,
  selectedReviewMedia,
} from "../lib/product-review-media.ts";

import { requestOwnerId, requireOwnerId } from "../lib/owner-access";

import { queueUnprocessedWhatsAppProductMessages } from "../lib/whatsapp-product-extraction";
import {
  resolveProductGroup,
  resolveProductGroups,
} from "../lib/whatsapp-product-group.ts";
import {
  QUOTA_EXHAUSTED_REASON_PREFIX,
  estimateExtractionQuota,
} from "../lib/extraction-quota-policy";
import { getSubscriptionOverview } from "../lib/subscriptions";
import { normalizedProductName } from "../lib/product-utils.ts";
import {
  formatProductPrice,
  PRODUCT_CURRENCY_LABELS,
} from "../lib/product-price-format.ts";
import {
  acceptedExtractionProductFields,
  reviewedProductPriceMetadata,
  missingProductFieldMessages,
  missingProductFields,
} from "../lib/product-draft-policy";
import {
  PRODUCT_SKU_CONFLICT_MESSAGE,
  isProductSkuConflict,
  parseProductInput,
} from "../lib/product-validation";
import {
  createdProductIds,
  requestedVariantLabels,
  storedProductVariants,
  variantProductName,
  variantProductSku,
} from "../lib/product-draft-variants.ts";
import {
  canBulkApproveProductSuggestion,
  canQuickApproveProductSuggestion,
  productReviewReasons,
} from "../lib/product-extraction-review.ts";
import {
  buildProductExtractionPagination,
  parseProductExtractionListQuery,
  summarizeProductExtractionSuggestions,
  productExtractionHiddenStatuses,
} from "../lib/product-extraction-list-policy";
import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context";
import {
  buildChangeDiff,
  computeExtractionConfidence,
  isCalibratedCompleteExtraction,
} from "../lib/product-intake-policy.ts";
import {
  effectiveSupplierOfferStatus,
  selectSupplierOfferForProduct,
} from "../lib/product-supplier-policy.ts";
import {
  recordExtractionEvent,
  recordProductChanges,
  requireProductWriter,
} from "../lib/product-intake-service.ts";
import {
  ACTIVE_GROUP_REPROCESS_STATUSES,
  GROUP_REOPEN_MEMBER_LIMIT,
} from "../lib/whatsapp-product-group-reopen.ts";
import { requestWhatsAppProductGroupReview } from "../lib/whatsapp-product-group-request.ts";
import { extractionReasonMessage } from "../lib/product-extraction-reasons.ts";
import { supportedAvailability } from "../lib/product-extraction-evidence.ts";
import {
  productExtractionAlbumCompletionMessage,
  productExtractionMediaStateMessage,
  type ProductExtractionAlbumCompletion,
} from "../lib/product-extraction-media-policy.ts";
import {
  markLegacyVisionFactsUnverified,
  type ProductFact,
} from "../lib/product-facts.ts";

import { WHATSAPP_EXTRACTION_BATCH_LIMIT } from "../lib/whatsapp-extraction-batch.ts";

import { whatsappGroupJobDisplay } from "../lib/whatsapp-extraction-coverage.ts";

const router = Router();

/** Prompt versions before v7 did not distinguish image-grounded facts. */
function legacyVisionPrompt(version: string | null | undefined): boolean {
  const match = /^v(\d+)$/.exec(version ?? "");
  return !match || Number(match[1]) < 7;
}

/**
 * What the batch just queued will cost in AI quota.
 *
 * Queueing two hundred messages on a plan that includes ten generations used to
 * look free until the queue quietly paused. The estimate is information, so a
 * subscription read that fails must never block the extraction itself.
 */
async function extractionQuotaEstimate(workspaceId: string, messages: number) {
  try {
    const overview = await getSubscriptionOverview(workspaceId);
    const plan = overview.plans.find(
      (candidate) => candidate.id === overview.planId,
    );
    return estimateExtractionQuota({
      messages,
      used: overview.usage.aiGenerations,
      limit: plan?.limits.aiGenerations ?? 0,
    });
  } catch (error) {
    logger.warn(
      {
        workspaceId,
        reason:
          error instanceof Error ? error.message : "QUOTA_ESTIMATE_FAILED",
      },
      "Could not estimate the AI quota cost of product extraction",
    );
    return null;
  }
}
import {
  mediaUrls,
  mediaRequestOrigin,
  type ProductMediaPreview,
  productMediaUrl,
  catalogProductResponse,
} from "./product-route-helpers";
import { logger } from "../lib/logger.ts";
import { registerProductExtractionMergeRoute } from "./product-extraction-merge";
import { aiProviderCooldownSnapshot } from "../lib/metered-ai-provider";

router.get(
  "/social/products/whatsapp-extractions",
  requireWorkspace,
  async (req, res) => {
    if (!requireOwnerId(req, res)) return;
    const workspaceId = requestWorkspaceId(req);
    // A flat page of the fifty newest suggestions cannot serve a review queue:
    // most of them are `not_product` — a message that turned out to be a post
    // candidate or a greeting — so the few suggestions holding an actual product
    // were buried under cards that say «لم يستخرج منتجًا من الرسالة», and
    // anything past the fiftieth row was unreachable. Filters and an offset make
    // the queue pagable, and the counts below keep the badge honest about what is
    // actually waiting for a decision.
    const listQuery = parseProductExtractionListQuery(
      req.query as Record<string, unknown>,
    );
    if (!listQuery.ok) {
      res.status(400).json({ error: listQuery.error });
      return;
    }
    const rawSourceMessageId = req.query.sourceMessageId;
    const sourceMessageId =
      typeof rawSourceMessageId === "string" ? rawSourceMessageId.trim() : "";
    if (rawSourceMessageId !== undefined && !sourceMessageId) {
      res.status(400).json({ error: "معرّف الرسالة غير صالح." });
      return;
    }
    const bundle = sourceMessageId
      ? await resolveProductGroup(workspaceId, sourceMessageId)
      : null;
    const targetedMembers =
      bundle && !bundle.conflict
        ? bundle.memberIds
        : sourceMessageId
          ? [sourceMessageId]
          : [];
    const [targetedSource] = sourceMessageId
      ? await db
      .select({ groupJid: menaWhatsAppMessages.groupJid })
      .from(menaWhatsAppMessages)
          .where(
            and(
        eq(menaWhatsAppMessages.workspaceId, workspaceId),
        eq(menaWhatsAppMessages.id, sourceMessageId),
            ),
          )
          .limit(1)
      : [];
    const targetedJobs = sourceMessageId
      ? await db
          .select({
      messageId: whatsappProductExtractionJobs.messageId,
      status: whatsappProductExtractionJobs.status,
      lastError: whatsappProductExtractionJobs.lastError,
      updatedAt: whatsappProductExtractionJobs.updatedAt,
          })
          .from(whatsappProductExtractionJobs)
          .where(
            and(
      eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
      inArray(whatsappProductExtractionJobs.messageId, targetedMembers),
            ),
          )
      : [];
    const notDismissed = and(
      eq(productExtractionSuggestions.workspaceId, workspaceId),
      ne(productExtractionSuggestions.status, "dismissed"),
    );
    // The same presence test as `suggestionHasPrice` in the list policy,
    // applied inside SQL so the missing-price count and the `price=missing`
    // filter cannot disagree with the rows they describe.
    const hasPriceExpr = () =>
      sql<boolean>`coalesce(btrim(${productExtractionSuggestions.extractedData}->>'price'), '') <> ''`;
    const senderRoleFilter =
      typeof req.query.senderRole === "string" &&
      ["merchant", "customer", "unknown"].includes(req.query.senderRole)
        ? (req.query.senderRole as "merchant" | "customer" | "unknown")
        : null;
    // Superseded versions stay out of the queue unless the client asked for them
    // by name: the chain is readable through `?status=superseded`, but a review
    // surface that shows an answered card next to its replacement is the
    // duplication the merchant is being asked to look past.
    const hiddenStatuses = productExtractionHiddenStatuses(listQuery.statuses);
    const filteredWhere = and(
      eq(productExtractionSuggestions.workspaceId, workspaceId),
      ...(listQuery.statuses.includes("dismissed")
        ? []
        : [ne(productExtractionSuggestions.status, "dismissed")]),
      ...(sourceMessageId
        ? [
            exists(
              db
                .select({ id: productExtractionSources.messageId })
                .from(productExtractionSources)
                .where(
                  and(
          eq(productExtractionSources.workspaceId, workspaceId),
                    eq(
                      productExtractionSources.suggestionId,
                      productExtractionSuggestions.id,
                    ),
                    inArray(
                      productExtractionSources.messageId,
                      targetedMembers,
                    ),
                  ),
                ),
            ),
          ]
        : []),
      ...(hiddenStatuses.length > 0
        ? [notInArray(productExtractionSuggestions.status, hiddenStatuses)]
        : []),
      ...(listQuery.classification
        ? [
            eq(
              productExtractionSuggestions.classification,
              listQuery.classification,
            ),
          ]
        : []),
      ...(listQuery.statuses.length > 0
        ? [inArray(productExtractionSuggestions.status, listQuery.statuses)]
        : []),
      ...(senderRoleFilter
        ? [eq(productExtractionSuggestions.senderRole, senderRoleFilter)]
        : []),
      ...(listQuery.pricePresence === "missing"
        ? [sql`not (${hasPriceExpr()})`]
        : listQuery.pricePresence === "present"
          ? [hasPriceExpr()]
          : []),
    );
    const unfiltered =
      listQuery.classification === null &&
      listQuery.statuses.length === 0 &&
      listQuery.pricePresence === "any" &&
      senderRoleFilter === null &&
      !sourceMessageId;
    // Wave 1: independent top-level reads (counts, page rows, filtered total,
    // and one grouped scan of jobs instead of 4 sequential queries).
    const [countRows, suggestions, filteredTotalRows, jobStatusRows] =
      await Promise.all([
        db
          .select({
            classification: productExtractionSuggestions.classification,
            status: productExtractionSuggestions.status,
            hasPrice: hasPriceExpr(),
            total: sql<number>`count(*)::int`,
          })
          .from(productExtractionSuggestions)
          .where(notDismissed)
          .groupBy(
            productExtractionSuggestions.classification,
            productExtractionSuggestions.status,
            hasPriceExpr(),
          ),
        db
          .select()
          .from(productExtractionSuggestions)
          .where(filteredWhere)
          .orderBy(desc(productExtractionSuggestions.createdAt), desc(productExtractionSuggestions.id))
          .limit(listQuery.limit)
          .offset(listQuery.offset),
        unfiltered
          ? Promise.resolve(null)
          : db
              .select({ total: sql<number>`count(*)::int` })
              .from(productExtractionSuggestions)
              .where(filteredWhere),
        db
          .select({
            status: whatsappProductExtractionJobs.status,
            total: sql<number>`count(*)::int`,
            quotaPaused: sql<number>`count(*) filter (where ${and(
              eq(whatsappProductExtractionJobs.status, "pending"),
              or(
                eq(whatsappProductExtractionJobs.reasonCode, "PAUSED_AI_QUOTA"),
                eq(whatsappProductExtractionJobs.lastError, "PAUSED_AI_QUOTA"),
                sql`${whatsappProductExtractionJobs.lastError} like ${`${QUOTA_EXHAUSTED_REASON_PREFIX}%`}`,
              ),
            )})::int`,
            noText: sql<number>`count(*) filter (where ${and(
              eq(whatsappProductExtractionJobs.status, "complete"),
              eq(whatsappProductExtractionJobs.lastError, "PRODUCT_TEXT_REQUIRED"),
            )})::int`,
            alreadyCovered: sql<number>`count(*) filter (where ${and(
              eq(whatsappProductExtractionJobs.status, "complete"),
              eq(
                whatsappProductExtractionJobs.reasonCode,
                "SKIPPED_ALREADY_COVERED",
              ),
            )})::int`,
          })
          .from(whatsappProductExtractionJobs)
          .where(eq(whatsappProductExtractionJobs.workspaceId, workspaceId))
          .groupBy(whatsappProductExtractionJobs.status),
      ]);
    const suggestionCounts = summarizeProductExtractionSuggestions(countRows);
    const total = unfiltered
      ? suggestionCounts.total - suggestionCounts.superseded
      : (filteredTotalRows?.[0]?.total ?? 0);
    const pagination = buildProductExtractionPagination({
      total,
      limit: listQuery.limit,
      offset: listQuery.offset,
    });
    const possibleDuplicateSuggestions = suggestions.filter(
      (suggestion) => suggestion.status === "possible_duplicate",
    );
    const suggestionIds = suggestions.map(({ id }) => id);
    const pageProductIds = [
      ...new Set(
        suggestions.flatMap((suggestion) => {
          const created = createdProductIds(suggestion.extractedData);
          return [suggestion.productId, ...created].filter((id): id is string =>
            Boolean(id),
          );
        }),
      ),
    ];
    // Wave 2: page-scoped reads that depend only on `suggestions`.
    const [
      workspaceProductsResult,
      matchCandidateRowsResult,
      supplierOfferRowsResult,
      sourceRowsResult,
    ] = await Promise.all([
      possibleDuplicateSuggestions.length
        ? db
            .select({
              id: products.id,
              name: products.name,
              sku: products.sku,
              status: products.status,
              description: products.description,
              price: products.price,
              currency: products.currency,
              availability: products.availability,
            })
            .from(products)
            .where(eq(products.workspaceId, workspaceId))
        : null,
      suggestionIds.length
        ? db
            .select()
            .from(menaProductMatchCandidates)
            .where(
              and(
                eq(menaProductMatchCandidates.workspaceId, workspaceId),
                inArray(menaProductMatchCandidates.suggestionId, suggestionIds),
              ),
            )
            .orderBy(
              desc(menaProductMatchCandidates.score),
              asc(menaProductMatchCandidates.createdAt),
              asc(menaProductMatchCandidates.id),
            )
        : null,
      suggestionIds.length
        ? db
            .select()
            .from(menaProductSupplierOffers)
            .where(
              and(
                eq(menaProductSupplierOffers.workspaceId, workspaceId),
                or(
                  inArray(menaProductSupplierOffers.suggestionId, suggestionIds),
                  ...(pageProductIds.length
                    ? [
                        inArray(
                          menaProductSupplierOffers.productId,
                          pageProductIds,
                        ),
                      ]
                    : []),
                ),
              ),
            )
            .orderBy(
              desc(menaProductSupplierOffers.observedAt),
              asc(menaProductSupplierOffers.id),
            )
        : null,
      suggestionIds.length
        ? db
            .select({
              suggestionId: productExtractionSources.suggestionId,
              messageId: menaWhatsAppMessages.id,
              cover: sql<
                string | null
              >`(select o.cover_media_id from mena_whatsapp_bundle_member_overrides o
                where o.workspace_id=${workspaceId} and o.message_id=${menaWhatsAppMessages.id} and o.included and o.cover_media_id is not null
                and exists(select 1 from mena_whatsapp_content_associations a where a.workspace_id=o.workspace_id and a.decision='accepted' and a.content_bundle_id=o.bundle_id)
                order by o.updated_at desc limit 1)`,
              textBody: menaWhatsAppMessages.textBody,
              caption: menaWhatsAppMessages.caption,
              senderName: menaWhatsAppMessages.senderName,
              senderId: menaWhatsAppMessages.senderId,
              groupId: menaWhatsAppMessages.groupId,
              instanceName: menaWhatsAppMessages.instanceName,
              messageTimestamp: menaWhatsAppMessages.messageTimestamp,
              groupName: menaWhatsAppGroups.name,
            })
            .from(productExtractionSources)
            .innerJoin(
              menaWhatsAppMessages,
              and(
                eq(menaWhatsAppMessages.id, productExtractionSources.messageId),
                eq(menaWhatsAppMessages.workspaceId, workspaceId),
              ),
            )
            .leftJoin(
              menaWhatsAppGroups,
              and(
                eq(menaWhatsAppGroups.id, menaWhatsAppMessages.groupId),
                eq(menaWhatsAppGroups.workspaceId, workspaceId),
              ),
            )
            .where(
              and(
                eq(productExtractionSources.workspaceId, workspaceId),
                inArray(productExtractionSources.suggestionId, suggestionIds),
              ),
            )
            // Stable order: the preview list is assembled from album members that
            // often share a timestamp, and a reshuffled list reads as a different
            // bundle to anyone comparing two reviews.
            .orderBy(
              asc(menaWhatsAppMessages.messageTimestamp),
              asc(menaWhatsAppMessages.mediaGroupIndex),
              asc(menaWhatsAppMessages.id),
            )
        : null,
    ]);
    const workspaceProducts = workspaceProductsResult ?? [];
    const matchCandidateRows = matchCandidateRowsResult ?? [];
    const supplierOfferRows = supplierOfferRowsResult ?? [];
    const sourceRows = sourceRowsResult ?? [];
    const duplicateProductsBySuggestionId = new Map(
      possibleDuplicateSuggestions.map((suggestion) => {
        const extracted = suggestion.extractedData as {
          name?: string | null;
          sku?: string | null;
        };
        const normalizedName = extracted.name
          ? normalizedProductName(extracted.name)
          : "";
        const normalizedSku = extracted.sku?.trim().toUpperCase();
        const matches = workspaceProducts
          .filter(
            (product) =>
              product.id === suggestion.matchedProductId ||
              (normalizedName &&
                normalizedProductName(product.name) === normalizedName) ||
              (normalizedSku &&
                product.sku?.trim().toUpperCase() === normalizedSku),
          )
          .slice(0, 3);
        return [
          suggestion.id,
          matches.map(
            ({
              id,
              name,
              sku,
              status,
              description,
              price,
              currency,
              availability,
            }) => ({
              id,
              name,
              sku,
              status,
              description,
              price,
              currency,
              availability,
            }),
          ),
        ];
      }),
    );
    const candidateProductIds = [
      ...new Set(
        matchCandidateRows
          .map((row) => row.productId)
          .filter((id) => id && id !== "unmatched"),
      ),
    ];
    const supplierIds = [
      ...new Set(
        [
          ...suggestions.map((suggestion) => suggestion.supplierId),
          ...supplierOfferRows.map((offer) => offer.supplierId),
        ].filter((id): id is string => Boolean(id)),
      ),
    ];
    const sourceMessageIds = [
      ...new Set(sourceRows.map(({ messageId }) => messageId)),
    ];
    const firstSourceByGroupKey = new Map<string, string>();
    const firstSourceIdBySuggestionId = new Map<string, string>();
    for (const source of sourceRows) {
      if (
        source.suggestionId &&
        !firstSourceIdBySuggestionId.has(source.suggestionId)
      ) {
        firstSourceIdBySuggestionId.set(source.suggestionId, source.messageId);
      }
    }
    for (const suggestion of suggestions) {
      const groupKey = suggestion.groupKey;
      if (!groupKey || firstSourceByGroupKey.has(groupKey)) continue;
      const firstSourceId = firstSourceIdBySuggestionId.get(suggestion.id) ?? null;
      if (firstSourceId) firstSourceByGroupKey.set(groupKey, firstSourceId);
    }
    // Wave 3: dependent enrichment reads + batched bundle resolution in parallel.
    const [
      candidateProductsResult,
      supplierRowsResult,
      sourceMediaRowsResult,
      resolvedBundles,
    ] = await Promise.all([
      candidateProductIds.length
        ? db
            .select({
              id: products.id,
              name: products.name,
              sku: products.sku,
              status: products.status,
              description: products.description,
              price: products.price,
              currency: products.currency,
              availability: products.availability,
              category: products.category,
              supplierId: products.supplierId,
            })
            .from(products)
            .where(
              and(
                eq(products.workspaceId, workspaceId),
                inArray(products.id, candidateProductIds),
              ),
            )
        : null,
      supplierIds.length
        ? db
            .select({
              id: menaProductSuppliers.id,
              displayName: menaProductSuppliers.displayName,
              preferredPriceLabel: menaProductSuppliers.preferredPriceLabel,
              role: menaProductSuppliers.role,
              trust: menaProductSuppliers.trust,
              productMessageCount: menaProductSuppliers.productMessageCount,
              lastSeenAt: menaProductSuppliers.lastSeenAt,
            })
            .from(menaProductSuppliers)
            .where(
              and(
                eq(menaProductSuppliers.workspaceId, workspaceId),
                inArray(menaProductSuppliers.id, supplierIds),
              ),
            )
        : null,
      sourceMessageIds.length
        ? db
            .select({
              messageId: menaWhatsAppMessageMedia.messageId,
              id: menaWhatsAppMessageMedia.id,
              mediaType: menaWhatsAppMessageMedia.mediaType,
            })
            .from(menaWhatsAppMessageMedia)
            .innerJoin(
              menaWhatsAppMessages,
              and(
                eq(
                  menaWhatsAppMessages.id,
                  menaWhatsAppMessageMedia.messageId,
                ),
                eq(
                  menaWhatsAppMessages.workspaceId,
                  menaWhatsAppMessageMedia.workspaceId,
                ),
                eq(
                  menaWhatsAppMessages.instanceName,
                  menaWhatsAppMessageMedia.instanceName,
                ),
                eq(
                  menaWhatsAppMessages.groupId,
                  menaWhatsAppMessageMedia.groupId,
                ),
                eq(
                  menaWhatsAppMessages.groupJid,
                  menaWhatsAppMessageMedia.groupJid,
                ),
              ),
            )
            .where(
              and(
                eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
                eq(menaWhatsAppMessageMedia.downloadStatus, "stored"),
                isNotNull(menaWhatsAppMessages.groupId),
                sql`${menaWhatsAppMessages.groupJid} like ${"%@g.us"}`,
                inArray(menaWhatsAppMessageMedia.messageId, sourceMessageIds),
              ),
            )
            .orderBy(
              asc(menaWhatsAppMessageMedia.mediaIndex),
              asc(menaWhatsAppMessageMedia.createdAt),
            )
        : null,
      firstSourceByGroupKey.size > 0
        ? resolveProductGroups(workspaceId, [
            ...firstSourceByGroupKey.values(),
          ]).catch(() => null)
        : null,
    ]);
    const candidateProducts = candidateProductsResult ?? [];
    const supplierRows = supplierRowsResult ?? [];
    const sourceMediaRows = sourceMediaRowsResult ?? [];
    const candidateProductById = new Map(
      candidateProducts.map((product) => [product.id, product]),
    );
    const matchCandidatesBySuggestionId = new Map<
      string,
      Array<
        (typeof matchCandidateRows)[number] & {
          product: (typeof candidateProducts)[number] | null;
        }
      >
    >();
    for (const row of matchCandidateRows) {
      const current = matchCandidatesBySuggestionId.get(row.suggestionId) ?? [];
      current.push({
        ...row,
        product: candidateProductById.get(row.productId) ?? null,
      });
      matchCandidatesBySuggestionId.set(row.suggestionId, current);
    }
    const supplierById = new Map(supplierRows.map((row) => [row.id, row]));
    const productToSuggestionIds = new Map<string, string[]>();
    for (const suggestion of suggestions) {
      const linkedProductIds = [
        suggestion.productId,
        ...createdProductIds(suggestion.extractedData),
      ].filter((id): id is string => Boolean(id));
      for (const productId of linkedProductIds) {
        const current = productToSuggestionIds.get(productId) ?? [];
        current.push(suggestion.id);
        productToSuggestionIds.set(productId, current);
      }
    }
    const offersBySuggestionId = new Map<
      string,
      Array<
        (typeof supplierOfferRows)[number] & {
          effectiveStatus: string;
          supplier: (typeof supplierRows)[number] | null;
        }
      >
    >();
    for (const offer of supplierOfferRows) {
      const targets = new Set<string>();
      if (offer.suggestionId && suggestionIds.includes(offer.suggestionId)) {
        targets.add(offer.suggestionId);
      }
      if (offer.productId) {
        for (const suggestionId of productToSuggestionIds.get(
          offer.productId,
        ) ?? []) {
          targets.add(suggestionId);
        }
      }
      for (const suggestionId of targets) {
        const current = offersBySuggestionId.get(suggestionId) ?? [];
        current.push({
          ...offer,
          effectiveStatus: effectiveSupplierOfferStatus(offer),
          supplier: supplierById.get(offer.supplierId) ?? null,
        });
        offersBySuggestionId.set(suggestionId, current);
      }
    }
    const jobCounts = Object.fromEntries(
      jobStatusRows.map((row) => [row.status, row.total]),
    ) as Record<string, number>;
    const pendingJobs = {
      pending: jobCounts.pending ?? 0,
      processing: jobCounts.processing ?? 0,
      waitingMedia: jobCounts.waiting_media ?? 0,
      waitingAssociation: jobCounts.waiting_association ?? 0,
      failed: jobCounts.failed ?? 0,
      quotaPaused: jobStatusRows.reduce(
        (sum, row) => sum + Number(row.quotaPaused ?? 0),
        0,
      ),
      noText: jobStatusRows.reduce(
        (sum, row) => sum + Number(row.noText ?? 0),
        0,
      ),
      alreadyCovered: jobStatusRows.reduce(
        (sum, row) => sum + Number(row.alreadyCovered ?? 0),
        0,
      ),
    };
    const requestOrigin = mediaRequestOrigin(req);
    const sourceMediaByMessageId = new Map<string, ProductMediaPreview[]>();
    const unpreviewableSourceMessageIds = new Set<string>();
    for (const media of sourceMediaRows) {
      const url = productMediaUrl(media.id, media.mediaType, requestOrigin);
      if (!url) {
        unpreviewableSourceMessageIds.add(media.messageId);
        continue;
      }
      const current = sourceMediaByMessageId.get(media.messageId) ?? [];
      current.push({ id: media.id, url, mediaType: media.mediaType });
      sourceMediaByMessageId.set(media.messageId, current);
    }
    const sourcesBySuggestionId = new Map<
      string,
      Array<{
        id: string;
        text: string;
        supplierKey?: string;
        senderName: string | null;
        messageTimestamp: string | null;
        groupName: string | null;
        mediaPreviews: ProductMediaPreview[];
      }>
    >();
    const covers = new Map<string,string>();
    for (const source of sourceRows) {
      if (!source.suggestionId) continue;
      if(source.cover) covers.set(source.suggestionId,source.cover);
      const current = sourcesBySuggestionId.get(source.suggestionId) ?? [];
      const sender = canonicalWhatsAppSenderId(source.senderId);
      current.push({
        id: source.messageId,
        text: [source.textBody, source.caption]
          .filter((value): value is string => Boolean(value?.trim()))
          .filter((value, index, values) => values.indexOf(value) === index)
          .join("\n"),
        senderName: source.senderName,
        ...(sender && source.groupId && source.instanceName
          ? {
          supplierKey: createHash("sha256")
                .update(
                  JSON.stringify([
                    workspaceId,
                    source.instanceName,
                    source.groupId,
                    sender,
                  ]),
                )
            .digest("hex"),
            }
          : {}),
        messageTimestamp: source.messageTimestamp?.toISOString() ?? null,
        groupName: source.groupName,
        mediaPreviews: sourceMediaByMessageId.get(source.messageId) ?? [],
      });
      sourcesBySuggestionId.set(source.suggestionId, current);
    }
    const bundleByGroupKey = new Map<
      string,
      { bundleId: string; memberIds: string[] } | null
    >();
    for (const [groupKey, firstSourceId] of firstSourceByGroupKey) {
      const group = resolvedBundles?.get(firstSourceId);
      bundleByGroupKey.set(
        groupKey,
        group && !group.conflict && group.bundleId && group.memberIds.length > 1
          ? { bundleId: group.bundleId, memberIds: group.memberIds }
          : null,
      );
    }
    const bundleForSuggestion = (suggestion: {
      groupKey: string | null;
    }): { bundleId: string; memberIds: string[] } | null =>
      suggestion.groupKey
        ? (bundleByGroupKey.get(suggestion.groupKey) ?? null)
        : null;
    res.json({
      suggestions: suggestions.map((suggestion) => {
        const suggestionSources = sourcesBySuggestionId.get(suggestion.id) ?? [];
        const cover = covers.get(suggestion.id);
        if(cover){
          for(const source of suggestionSources) source.mediaPreviews = [...source.mediaPreviews].sort((a,b)=>Number(b.id===cover)-Number(a.id===cover));
          suggestionSources.sort((a,b)=>Number(b.mediaPreviews[0]?.id===cover)-Number(a.mediaPreviews[0]?.id===cover));
        }
        const storedExtracted = (suggestion.extractedData ?? {}) as {
          name?: string | null;
          description?: string | null;
          price?: string | null;
          currency?: string | null;
          availability?: string | null;
          priceStatus?: string | null;
          priceOptions?: unknown;
          variants?: unknown;
          unverifiedVariants?: boolean;
          currencyDerivedFromCountry?: boolean | null;
          generated_sku?: boolean | null;
          vision_images?: {
            sent?: number;
            stored?: number;
            used?: number;
            folded?: number;
          } | null;
          album_completion?: string | null;
        };
        const sourceMediaIds = suggestionSources.flatMap((source) =>
          source.mediaPreviews.map((preview) => preview.id),
        );
        // The price as the merchant reads it, written by the same formatter the
        // catalog and the published text use — including each size's price.
        const legacyVision =
          legacyVisionPrompt(suggestion.promptVersion) &&
          ((storedExtracted.vision_images?.used ?? 0) > 0 ||
            (!storedExtracted.vision_images &&
              suggestion.mediaState === "included"));
        const extracted = {
          ...storedExtracted,
          ...markLegacyVisionFactsUnverified(
            suggestion.extractedData as Record<string, unknown>,
            legacyVision,
          ),
          unverifiedVariants:
            storedExtracted.unverifiedVariants === true ||
            (Array.isArray(storedExtracted.variants) &&
              storedProductVariants(storedExtracted.variants).length !==
                storedExtracted.variants.length),
          // Older suggestions predate semantic availability validation.
          availability: supportedAvailability(
            storedExtracted.availability,
            (suggestion.evidence as Record<string, unknown> | null)
              ?.availability,
          )
            ? storedExtracted.availability
            : null,
          priceLabel: formatProductPrice(
            storedExtracted.price,
            storedExtracted.currency,
          ),
          ...(Array.isArray(storedExtracted.variants)
            ? {
                variants: storedProductVariants(storedExtracted.variants).map(
                  (variant) => ({
                    ...variant,
                    priceLabel: formatProductPrice(
                      variant.price,
                      storedExtracted.currency,
                    ),
                  }),
                ),
              }
            : {}),
        };
        const missingFields = missingProductFields({
          name: extracted.name ?? null,
          description: extracted.description ?? null,
          price: extracted.price ?? null,
          currency: extracted.currency ?? null,
          availability: extracted.availability ?? null,
          mediaUrls: sourceMediaIds,
        });
        const sourceMediaPreviewsComplete = !suggestionSources.some((source) =>
          unpreviewableSourceMessageIds.has(source.id),
        );
        // Why this row is waiting, and whether one tap may create the draft.
        // The server decides both so the card and the server cannot disagree.
        const counts = storedExtracted.vision_images;
        // Correct older rows whose folded siblings were reported as read.
        const effectiveMediaState =
          suggestion.mediaState === "included" &&
          counts &&
          (counts.used ?? 0) < (counts.stored ?? 0)
          ? "partial"
            : suggestion.mediaState === "not_applicable" &&
                sourceMediaIds.length > 0
            ? "partial"
            : suggestion.mediaState;
        // How the album ended, taken from what the extraction wrote down rather
        // than guessed from the media state: an album still arriving and an album
        // whose deadline passed both look `partial` on the card otherwise.
        const storedAlbumCompletion = storedExtracted.album_completion;
        const albumCompletion: ProductExtractionAlbumCompletion | null =
          storedAlbumCompletion === "complete" ||
          storedAlbumCompletion === "sealed_partial" ||
          storedAlbumCompletion === "sealed_member_deleted" ||
          storedAlbumCompletion === "awaiting_media" ||
          storedAlbumCompletion === "not_an_album" ||
          storedAlbumCompletion === "unknown"
            ? storedAlbumCompletion
            : null;
        const reviewInput = {
          classification: suggestion.classification,
          status: suggestion.status,
          extractedData: extracted,
          senderRole: suggestion.senderRole,
          mediaState: effectiveMediaState,
          visionUsed:
            (counts?.used ?? 0) > 0 ||
            (!counts && suggestion.mediaState === "included"),
          sourceMediaPreviewsComplete,
          sourceMediaCount: sourceMediaIds.length,
        };
        return {
          ...suggestion,
          mediaState: effectiveMediaState,
          extractedData: extracted,
          sources: suggestionSources,
          sourceMediaPreviewsComplete,
          matchCandidates:
            matchCandidatesBySuggestionId.get(suggestion.id) ?? [],
          supplierOffers: offersBySuggestionId.get(suggestion.id) ?? [],
          supplier: suggestion.supplierId
            ? (supplierById.get(suggestion.supplierId) ?? null)
            : null,
          missingFields,
          missingFieldMessages: missingProductFieldMessages(missingFields),
          // The accepted bundle behind this reading, when one exists: the
          // card splits it through the bundle-member overrides, which
          // re-extract both halves. `null` means there is no accepted
          // bundle here to split.
          bundleId: bundleForSuggestion(suggestion)?.bundleId ?? null,
          bundleMemberIds: bundleForSuggestion(suggestion)?.memberIds ?? [],
          reviewReasons: productReviewReasons(reviewInput),
          canQuickApprove: canQuickApproveProductSuggestion(reviewInput),
          canBulkApprove: canBulkApproveProductSuggestion(reviewInput),
          // What the group's photos did, in words: `partial` and `lost` are
          // different problems with different fixes, and the card has to show it.
          mediaStateMessage: effectiveMediaState
            ? productExtractionMediaStateMessage(effectiveMediaState)
            : null,
          albumCompletion,
          // Only say something when the album itself has a story: «وصلت كل صور
          // الألبوم» adds nothing to a card whose photos are already counted.
          albumCompletionMessage:
            albumCompletion === "sealed_partial"
              ? productExtractionAlbumCompletionMessage(albumCompletion, {
                  expected: counts?.sent,
                  stored: counts?.stored,
                })
              : null,
          ...(suggestion.status === "possible_duplicate"
            ? {
                possibleDuplicateProducts:
                  duplicateProductsBySuggestionId.get(suggestion.id) ?? [],
              }
            : {}),
        };
      }),
      ...(sourceMessageId
        ? {
            sourceJob: {
              ...whatsappGroupJobDisplay(targetedMembers, targetedJobs),
              ...(targetedSource?.groupJid?.endsWith("@g.us")
                ? { groupJid: targetedSource.groupJid }
                : {}),
            },
          }
        : {}),
      workspaceCountry:
        (
          await db
        .select({ country: workspaces.country })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
            .limit(1)
        )[0]?.country ?? null,
      // The currencies a price can be written in, named by the same table the
      // server formats prices with — so the card's question and the price the
      // merchant ends up with cannot disagree.
      currencies: Object.entries(PRODUCT_CURRENCY_LABELS).map(
        ([code, label]) => ({
        code,
        label,
        }),
      ),
      pendingJobs,
      suggestionCounts,
      pagination,
    });
  },
);

router.post(
  "/social/products/extract-whatsapp",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    if (!requireOwnerId(req, res)) return;
    const workspaceId = requestWorkspaceId(req);
    const hasTargetMessage = req.body?.messageId !== undefined;
    const messageId =
      typeof req.body?.messageId === "string" ? req.body.messageId.trim() : "";
    if (hasTargetMessage && !messageId) {
      res.status(400).json({ error: "معرّف الرسالة غير صالح." });
      return;
    }
    const rawIds: unknown = req.body?.messageIds;
    let messageIds: string[] | undefined;
    if (rawIds !== undefined) {
      if (
        hasTargetMessage ||
        !Array.isArray(rawIds) ||
        rawIds.length === 0 ||
          rawIds.length > WHATSAPP_EXTRACTION_BATCH_LIMIT ||
        rawIds.some((id: unknown) => typeof id !== "string" || !id.trim())
      ) {
        res
          .status(400)
          .json({
            error: `اختر من 1 إلى ${WHATSAPP_EXTRACTION_BATCH_LIMIT} رسالة دون الجمع بين الطلب الفردي والجماعي.`,
          });
        return;
      }
      messageIds = [...new Set(rawIds.map((id: string) => id.trim()))];
    }
    try {
      let groupSourceMessageIds: string[] | undefined;
      const queuedMessages = messageIds
        ? await queueUnprocessedWhatsAppProductMessages(
            workspaceId,
            messageIds,
            "manual",
            (ids) => {
            groupSourceMessageIds = ids;
            },
          )
        : await queueUnprocessedWhatsAppProductMessages(
            workspaceId,
            messageId || undefined,
          );
      const quota = await extractionQuotaEstimate(workspaceId, queuedMessages);
      res.status(202).json({
        queuedMessages,
        ...(groupSourceMessageIds ? { groupSourceMessageIds } : {}),
        ...(quota ? { quota } : {}),
      });
    } catch (error) {
      const code =
        error instanceof Error ? error.message : "PRODUCT_QUEUE_FAILED";
      if (
        code === "WHATSAPP_PRODUCT_GROUP_TOO_LARGE" ||
          code === "WHATSAPP_CONTENT_ASSOCIATION_ALBUM_CONFLICT" ||
        code === "WHATSAPP_ASSOCIATED_MESSAGE_UNAVAILABLE"
      ) {
        res.status(409).json({
          code,
          error:
            code === "WHATSAPP_PRODUCT_GROUP_TOO_LARGE"
            ? "تعذّر التحليل: المجموعة تتجاوز 50 رسالة. راجع روابط المجموعة قبل المحاولة."
            : code === "WHATSAPP_CONTENT_ASSOCIATION_ALBUM_CONFLICT"
              ? "يوجد تعارض في ربط الألبوم؛ راجع الارتباطات قبل التحليل."
              : "إحدى رسائل المجموعة لم تعد متاحة؛ حدّث الرسائل ثم حاول مجددًا.",
        });
        return;
      }
      logger.error(
        {
          workspaceId,
          reason:
            error instanceof Error ? error.message : "PRODUCT_QUEUE_FAILED",
        },
        "Failed to queue WhatsApp product extraction",
      );
      res.status(500).json({
        error: "تعذر جدولة معالجة الرسائل. أعد المحاولة بعد قليل.",
      });
    }
  },
);

router.post(
  "/social/products/whatsapp-extractions/:id/create-draft",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    const workspaceId = requestWorkspaceId(req);
    if (!ownerId) return;
    const suggestionId = metaString(req.params.id);
    if (!suggestionId) {
      res.status(400).json({ error: "معرّف الاقتراح غير صالح." });
      return;
    }
    // Only new clients opt in. Check uploads before locking the suggestion, so
    // storage latency does not hold a database row lock.
    const useProvidedMedia = req.body?.useProvidedMedia === true;
    // Which sizes to create, when the advertisement lists several. Checked
    // before the row lock: a malformed list is the client's mistake, not a
    // reason to hold a transaction open.
    const requestedVariants = requestedVariantLabels(req.body?.variants);
    if (requestedVariants === null) {
      res.status(400).json({ error: "قائمة الأحجام غير صالحة." });
      return;
    }
    const rawMedia = req.body?.product?.mediaUrls;
    const invalidMediaList =
      useProvidedMedia &&
      (!Array.isArray(rawMedia) ||
        rawMedia.length > 20 ||
        rawMedia.some((id: unknown) => typeof id !== "string"));
    let existingUploads = new Set<string>();
    let storageError: unknown;
    if (useProvidedMedia && !invalidMediaList) {
      try {
        existingUploads = await existingWorkspaceProductMediaIds(
          rawMedia,
          workspaceId,
        );
      } catch (error) {
        storageError = error;
      }
    }
    let result: Awaited<ReturnType<typeof createDrafts>>;
    const createDrafts = () =>
      db.transaction(async (transaction) => {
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
      if (suggestion.status === "draft_created" && suggestion.productId) {
        // One product per size: a suggestion that created several drafts links
        // the first in `productId` and lists them all in its extracted data.
        const ids = [
          ...new Set([
            suggestion.productId,
            ...createdProductIds(suggestion.extractedData),
          ]),
        ];
        const rows = await transaction
          .select()
          .from(products)
          .where(
            and(
              eq(products.workspaceId, workspaceId),
              inArray(products.id, ids),
            ),
          );
        const created = ids
          .map((id) => rows.find((row) => row.id === id))
          .filter((row): row is (typeof rows)[number] => row !== undefined);
        return created.length
          ? { status: "created" as const, products: created }
          : { status: "missing" as const };
      }
        if (suggestion.status === "superseded")
          return { status: "superseded" as const };
      if (invalidMediaList) return { status: "invalid_media" as const };
      if (storageError) throw storageError;
      const manualProduct = req.body?.product;
      const hasManualProduct = manualProduct !== undefined;
      const overrideReason =
        typeof req.body?.overrideReason === "string"
          ? req.body.overrideReason.trim()
          : "";
      if (
        suggestion.status === "possible_duplicate" &&
        hasManualProduct &&
        !overrideReason
      ) {
        return { status: "override_reason_required" as const };
      }
      if (
        suggestion.status !== "review" &&
        !(suggestion.status === "possible_duplicate" && hasManualProduct)
      ) {
        return { status: "conflict" as const };
      }
      if (suggestion.classification === "not_product" && !hasManualProduct) {
        return { status: "incomplete" as const };
      }
        const visionCounts = (
          suggestion.extractedData as {
            vision_images?: { used?: number };
          } | null
        )?.vision_images;
        const imageReadingUsed =
          (visionCounts?.used ?? 0) > 0 ||
        (!visionCounts && suggestion.mediaState === "included");
        if (!hasManualProduct && imageReadingUsed)
          return { status: "review_required" as const };
      const candidate = suggestion.extractedData as Partial<{
        name: string | null;
        sku: string | null;
        aliases: string[];
        description: string | null;
        price: string | null;
        currency: string | null;
        availability: "in_stock" | "out_of_stock" | "preorder" | null;
        priceStatus: "confirmed" | "unquoted" | "ambiguous" | "missing";
        rawPriceText: string | null;
        features: ProductFact[];
        specifications: ProductFact[];
        accessories: ProductFact[];
        variants: unknown;
        unverifiedVariants: boolean;
      }>;
        if (
          !hasManualProduct &&
          candidate.availability &&
          !supportedAvailability(
            candidate.availability,
            (suggestion.evidence as Record<string, unknown> | null)
              ?.availability,
          )
        ) {
        return { status: "review_required" as const };
      }
      // One product per size. The sizes the advertisement lists are stored on
      // the suggestion; the request names which of them to create.
      const legacyFacts = markLegacyVisionFactsUnverified(
        (suggestion.extractedData ?? {}) as Record<string, unknown>,
        imageReadingUsed && legacyVisionPrompt(suggestion.promptVersion),
      );
      const storedVariants = storedProductVariants(candidate.variants);
      const sizes = requestedVariants.map((label) =>
        storedVariants.find((variant) => variant.label === label),
      );
      if (sizes.some((variant) => !variant)) {
        return { status: "unknown_variant" as const };
      }
        if (
          (candidate.unverifiedVariants ||
            (Array.isArray(candidate.variants) &&
              candidate.variants.length !== storedVariants.length)) &&
          !hasManualProduct &&
          sizes.length === 0
        ) {
        return { status: "variant_unverified" as const };
      }
        if (
          storedVariants.length > 1 &&
          sizes.length === 0 &&
          !hasManualProduct
        ) {
        // No single product to accept: the server asks which size instead of
        // picking one of the prices for the merchant.
          return {
            status: "variant_required" as const,
            variants: storedVariants,
          };
      }
      // Keep the extracted number while validating: a price without currency
      // needs merchant correction because the product table requires both.
      const acceptedPrice = acceptedExtractionProductFields({
        price: candidate.price,
        currency: candidate.currency,
        rawPriceText: candidate.rawPriceText,
        priceStatus: candidate.priceStatus,
      });
      const baseInput = hasManualProduct
        ? {
            ...manualProduct,
              // An older client that does not carry the extraction's provenance
              // still lands on the same product: the suggestion's category and
              // supplier fill in only when the editor sent neither.
              ...(manualProduct.supplierId === undefined &&
              suggestion.supplierId
                ? { supplierId: suggestion.supplierId }
                : {}),
              ...(manualProduct.category === undefined && suggestion.category
                ? { category: suggestion.category }
                : {}),
            status: "draft",
          }
        : {
            sku: candidate.sku,
            name: candidate.name,
            aliases: candidate.aliases ?? [],
            description: candidate.description ?? "",
              category: suggestion.category ?? null,
              supplierId: suggestion.supplierId ?? null,
            price: acceptedPrice.price,
            currency: acceptedPrice.currency,
              availability: supportedAvailability(
                candidate.availability,
                (suggestion.evidence as Record<string, unknown> | null)
                  ?.availability,
              )
                ? candidate.availability
                : "unknown",
            status: "draft",
            mediaUrls: [],
          };
      // A chosen size carries its own price — the one the message states for it
      // — and the size is written into the name.
      const requested = sizes.length
        ? sizes.map((variant) => ({
            input: {
              ...baseInput,
              name: variantProductName(baseInput.name, variant!.label),
              price: variant!.price,
              // Several sizes cannot share one SKU (unique per workspace).
              ...(sizes.length > 1
                ? { sku: variantProductSku(baseInput.sku, variant!.label) }
                : {}),
            },
            variant: variant!,
          }))
        : [{ input: baseInput, variant: null }];
      const parsed: {
        input: NonNullable<ReturnType<typeof parseProductInput>>;
        variant: (typeof storedVariants)[number] | null;
      }[] = [];
      for (const entry of requested) {
        const input = parseProductInput(entry.input);
        if (!input) {
          const requestedPrice = entry.input.price;
          const requestedCurrency = entry.input.currency;
            if (
              requestedPrice != null &&
              String(requestedPrice).trim() &&
              !String(requestedCurrency ?? "").trim()
            ) {
            return { status: "currency_required" as const };
          }
          return { status: "incomplete" as const };
        }
        parsed.push({ input, variant: entry.variant });
      }
      // The manual create route refuses a SKU already in the catalog with a
      // 409; this route used to hit the unique index instead and answer 500.
      const requestedSkus = parsed
        .map((entry) => entry.input.sku)
        .filter((sku): sku is string => Boolean(sku));
      if (new Set(requestedSkus).size !== requestedSkus.length) {
        return { status: "duplicate_sku" as const };
      }
      if (requestedSkus.length) {
        const [existingSku] = await transaction
          .select({ id: products.id })
          .from(products)
          .where(
            and(
              eq(products.workspaceId, workspaceId),
              inArray(products.sku, requestedSkus),
            ),
          )
          .limit(1);
        if (existingSku) return { status: "duplicate_sku" as const };
      }
      // Per-variant photo selection (no variant bleed): share-lock the union of
      // requested media, then resolve each size variant against its own list
      // rather than copying variant[0]'s photos onto every sibling size.
      const requestedMediaUnion = useProvidedMedia
        ? [...new Set(parsed.flatMap((entry) => entry.input.mediaUrls))]
        : undefined;
      const sourceMedia = await resolveWhatsAppSourceMediaIds({
        workspaceId,
        suggestionId,
        transaction,
          ...(requestedMediaUnion
            ? { candidateMediaIds: requestedMediaUnion }
            : {}),
      });
      const selectedMediaPerVariant = parsed.map((entry) =>
        useProvidedMedia
            ? selectedReviewMedia(
                entry.input.mediaUrls,
                sourceMedia,
                existingUploads,
              )
          : sourceMedia,
      );
      if (selectedMediaPerVariant.some((media) => !media)) {
        return { status: "invalid_media" as const };
      }
      const createdProducts = [];
      for (const [variantIndex, entry] of parsed.entries()) {
        const selectedMedia = selectedMediaPerVariant[variantIndex]!;
        // Extraction drafts are never verified here, and `verify` is not a column.
          const {
            inventoryReason,
            verify: _verify,
            ...productInput
          } = entry.input;
        const priceMetadata = reviewedProductPriceMetadata(
          entry.variant
            ? acceptedExtractionProductFields({
                price: entry.variant.price,
                currency: productInput.currency,
                rawPriceText: entry.variant.rawPriceText,
                // A size whose quote holds its price is as grounded as a price
                // can be; one without a quote keeps the number, unconfirmed.
                priceStatus: entry.variant.quote ? "confirmed" : "unquoted",
              })
            : acceptedPrice,
          productInput,
        );
        const [product] = await transaction
          .insert(products)
          .values({
            id: randomUUID(),
            ownerId,
            workspaceId,
            ...productInput,
            normalizedName: normalizedProductName(productInput.name),
            sourceTrust:
              suggestion.senderRole === "merchant" ? "merchant" : "customer",
            lastExtractionSuggestionId: suggestionId,
              updatedReason: overrideReason
                ? "duplicate_override"
                : "extraction",
            availability:
                entry.input.inventoryTracked &&
                (entry.input.stockOnHand ?? 0) <= 0
                ? "out_of_stock"
                : entry.input.inventoryTracked
                  ? "in_stock"
                  : entry.input.availability,
            mediaUrls: selectedMedia,
            // The reading's structured parts come along with the name and the
            // price: a merchant accepting a card should land the same product the
            // automatic path would have written, not a thinner one. Facts keep
            // their quotes, so the editor can show where each line came from.
            features: legacyFacts.features ?? candidate.features ?? [],
              specifications:
                legacyFacts.specifications ?? candidate.specifications ?? [],
              accessories:
                legacyFacts.accessories ?? candidate.accessories ?? [],
            ...priceMetadata,
            verifiedAt: null,
            updatedAt: new Date(),
          })
          .returning();
          if (!product)
            throw new Error("PRODUCT_EXTRACTION_DRAFT_CREATE_FAILED");
        if (product.stockOnHand > 0) {
          await transaction.insert(menaInventoryMovements).values({
            id: randomUUID(),
            workspaceId,
            productId: product.id,
            actorId: ownerId,
            type: "opening_balance",
            stockDelta: product.stockOnHand,
            reason: inventoryReason || "رصيد افتتاحي",
            createdAt: new Date(),
          });
        }
        createdProducts.push(product);
      }
        // Link the extraction's supplier offers to the products they priced.
        // A variant product takes its own size's offer (label, then price +
        // currency); the single-price path takes the offer matching the
        // product price. An offer can become preferred for only one product
        // per approval, so a used offer is never handed to a sibling size.
        if (suggestion.supplierId) {
          const suggestionOffers = await transaction
            .select()
            .from(menaProductSupplierOffers)
            .where(
              and(
                eq(menaProductSupplierOffers.workspaceId, workspaceId),
                eq(menaProductSupplierOffers.suggestionId, suggestion.id),
                eq(menaProductSupplierOffers.supplierId, suggestion.supplierId),
              ),
            );
          const usedOfferIds = new Set<string>();
          for (const [index, product] of createdProducts.entries()) {
            const entry = parsed[index]!;
            const productSupplierId =
              entry.input.supplierId ?? product.supplierId ?? null;
            if (
              !productSupplierId ||
              productSupplierId !== suggestion.supplierId
            ) {
              continue;
            }
            const selected = selectSupplierOfferForProduct(
              suggestionOffers.filter((offer) => !usedOfferIds.has(offer.id)),
              {
                price: entry.variant?.price ?? product.price,
                currency: product.currency,
                label: entry.variant?.label ?? null,
              },
              new Date(),
            );
            if (!selected) continue;
            if (entry.variant?.label) {
              const labelMatches =
                selected.label?.trim().toLowerCase() ===
                entry.variant.label.trim().toLowerCase();
              const priceMatches =
                selected.price !== null &&
                selected.price !== undefined &&
                Number(selected.price) === Number(entry.variant.price) &&
                (selected.currency ?? null) === (product.currency ?? null);
              if (!labelMatches && !priceMatches) continue;
            }
            usedOfferIds.add(selected.id);
            await transaction
              .update(menaProductSupplierOffers)
              .set({ productId: product.id })
              .where(
                and(
                  eq(menaProductSupplierOffers.workspaceId, workspaceId),
                  eq(menaProductSupplierOffers.id, selected.id),
                ),
              );
            await transaction
              .update(products)
              .set({ preferredOfferId: selected.id, updatedAt: new Date() })
              .where(
                and(
                  eq(products.workspaceId, workspaceId),
                  eq(products.id, product.id),
                ),
              );
            product.preferredOfferId = selected.id;
          }
        }
      const createdIds = createdProducts.map((product) => product.id);
      await transaction
        .update(productExtractionSuggestions)
        .set({
          status: "draft_created",
          productId: createdIds[0],
          // Every size created from this suggestion, so a later request returns
          // all of them and the card can say how many were made.
          extractedData: {
            ...(suggestion.extractedData ?? {}),
            createdProductIds: createdIds,
          },
          overrideReason: overrideReason || null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(productExtractionSuggestions.id, suggestionId),
            eq(productExtractionSuggestions.workspaceId, workspaceId),
          ),
        );
      return { status: "created" as const, products: createdProducts };
    });
    try {
      result = await createDrafts();
    } catch (error) {
      if (!isProductSkuConflict(error)) throw error;
      result = { status: "duplicate_sku" as const };
    }
    if (result.status === "duplicate_sku") {
      res.status(409).json({
        code: "DUPLICATE_SKU",
        error: `${PRODUCT_SKU_CONFLICT_MESSAGE} غيّر رقم المنتج / SKU في المحرر أو احذفه ثم احفظ المسودة.`,
      });
      return;
    }
    if (result.status === "missing") {
      res.status(404).json({ error: "لم يتم العثور على اقتراح المنتج." });
      return;
    }
    if (result.status === "superseded") {
      res
        .status(409)
        .json({
          error:
            "تغيّر الاقتراح بعد إعادة التحليل؛ حدّث قائمة المراجعة وافتح النتيجة الأحدث.",
        });
      return;
    }
    if (result.status === "conflict") {
      res.status(409).json({
        error: "راجع المنتج المرتبط بالاقتراح أو عالج المطابقة المحتملة أولاً.",
      });
      return;
    }
    if (result.status === "invalid_media") {
      res
        .status(422)
        .json({
          error:
            "إحدى الوسائط المحددة غير متاحة أو ليست من مصادر الاقتراح أو مساحة العمل.",
        });
      return;
    }
    if (result.status === "currency_required") {
      res
        .status(422)
        .json({
          error: "اختر عملة للسعر، أو احذف السعر إذا أردت حفظ المسودة بدونه.",
        });
      return;
    }
    if (result.status === "unknown_variant") {
      res
        .status(422)
        .json({ error: "أحد الأحجام المختارة غير موجود في هذا الاقتراح." });
      return;
    }
    if (result.status === "review_required") {
      res
        .status(422)
        .json({
          code: "REVIEW_REQUIRED",
          error: "افتح المحرر وراجع الصور وحالة التوفر قبل حفظ المسودة.",
        });
      return;
    }
    if (result.status === "variant_unverified") {
      res
        .status(422)
        .json({
          code: "VARIANT_UNVERIFIED",
          error:
            "تعذّر إثبات سعر الحجم من الاقتباس. راجع المصدر واكتب بيانات المنتج في المحرر.",
        });
      return;
    }
    if (result.status === "variant_required") {
      res.status(409).json({
        code: "VARIANT_REQUIRED",
        error:
          "هذا الإعلان يعرض أكثر من حجم ولكل حجم سعره — اختر الحجم المراد إنشاء مسودته.",
        variants: result.variants.map(({ label, price }) => ({ label, price })),
      });
      return;
    }
    if (result.status === "incomplete") {
      res.status(422).json({
        error: "لا يمكن إنشاء مسودة قبل استخراج اسم منتج صالح على الأقل.",
      });
      return;
    }
    if (result.status === "override_reason_required") {
      res.status(409).json({
        error:
          "هذا الاقتراح مطابق لمنتج موجود. اكتب سبباً واضحاً لإنشاء منتج مختلف قبل المتابعة.",
      });
      return;
    }
    // `product` is the first size, for clients that show one; `products` is
    // every size created by this request.
    const createdProducts = await Promise.all(
      result.products.map((product) =>
        catalogProductResponse(
          product,
          workspaceId,
          [],
          mediaRequestOrigin(req),
        ),
      ),
    );
    res.status(201).json({
      product: createdProducts[0],
      products: createdProducts,
      postIds: [],
    });
  },
);

router.post(
  "/social/products/whatsapp-extractions/:id/dismiss",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    if (!requireOwnerId(req, res)) return;
    const workspaceId = requestWorkspaceId(req);
    const suggestionId = metaString(req.params.id);
    if (!suggestionId) {
      res.status(400).json({ error: "معرّف الاقتراح غير صالح." });
      return;
    }
    const [updated] = await db
      .update(productExtractionSuggestions)
      .set({
        status: "dismissed",
        dismissedFromStatus: sql`${productExtractionSuggestions.status}`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(productExtractionSuggestions.id, suggestionId),
          eq(productExtractionSuggestions.workspaceId, workspaceId),
          ne(productExtractionSuggestions.status, "draft_created"),
          ne(productExtractionSuggestions.status, "dismissed"),
        ),
      )
      .returning({ id: productExtractionSuggestions.id });
    if (!updated) {
      res
        .status(404)
        .json({ error: "لم يتم العثور على اقتراح قابل للاستبعاد." });
      return;
    }
    res.json({ dismissed: true });
  },
);

router.post(
  "/social/products/whatsapp-extractions/:id/restore",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    const workspaceId = requestWorkspaceId(req);
    const suggestionId = metaString(req.params.id);
    if (!suggestionId) {
      res.status(400).json({ error: "معرّف الاقتراح غير صالح." });
      return;
    }
    const [target] = await db
      .select({
        id: productExtractionSuggestions.id,
        status: productExtractionSuggestions.status,
        groupKey: productExtractionSuggestions.groupKey,
        version: productExtractionSuggestions.version,
        productId: productExtractionSuggestions.productId,
        classification: productExtractionSuggestions.classification,
        dismissedFromStatus: productExtractionSuggestions.dismissedFromStatus,
      })
      .from(productExtractionSuggestions)
      .where(
        and(
        eq(productExtractionSuggestions.id, suggestionId),
        eq(productExtractionSuggestions.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    if (!target || target.status !== "dismissed") {
      res.status(404).json({ error: "الاقتراح غير موجود أو ليس مستبعداً." });
      return;
    }
    if (target.productId && !target.dismissedFromStatus) {
      res
        .status(409)
        .json({
          error:
            "تعذرت استعادة اقتراح قديم مرتبط بمنتج لأن حالته السابقة غير محفوظة.",
        });
      return;
    }
    if (target.groupKey) {
      const [newerOrActive] = await db
        .select({ id: productExtractionSuggestions.id })
        .from(productExtractionSuggestions)
        .where(
          and(
          eq(productExtractionSuggestions.workspaceId, workspaceId),
          eq(productExtractionSuggestions.groupKey, target.groupKey),
          ne(productExtractionSuggestions.id, target.id),
          gt(productExtractionSuggestions.version, target.version),
          ),
        )
        .limit(1);
      if (newerOrActive) {
        res.status(409).json({
          error:
            "توجد نسخة أحدث من تحليل هذه المجموعة، ولا يمكن استعادة النسخة القديمة المستبعدة.",
        });
        return;
      }
    }
    const [restored] = await db
      .update(productExtractionSuggestions)
      // Older rows have no saved state. Conservatively require duplicate review
      // for products rather than bypassing the separate-product safeguard.
      .set({
        status:
          target.dismissedFromStatus ??
          (target.classification === "product"
            ? "possible_duplicate"
            : "review"),
        dismissedFromStatus: null,
        updatedAt: new Date(),
      })
      .where(
        and(
        eq(productExtractionSuggestions.id, suggestionId),
        eq(productExtractionSuggestions.workspaceId, workspaceId),
        eq(productExtractionSuggestions.status, "dismissed"),
        ),
      )
      .returning({ id: productExtractionSuggestions.id });
    if (!restored) {
      res.status(404).json({ error: "الاقتراح غير موجود أو ليس مستبعداً." });
      return;
    }
    await recordExtractionEvent({
      workspaceId,
      event: "SUGGESTION_RESTORED",
      suggestionId,
    });
    res.json({ restored: true });
  },
);

router.post(
  "/social/products/whatsapp-extractions/:id/review",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    const workspaceId = requestWorkspaceId(req);
    if (!ownerId) return;
    const suggestionId = metaString(req.params.id);
    const field = req.body?.field;
    const correct = req.body?.correct;
    const reviewableFields = new Set([
      "classification",
      "grouping",
      "name",
      "description",
      "sku",
      "price",
      "currency",
      "availability",
    ]);
    if (
      !suggestionId ||
      typeof field !== "string" ||
      !reviewableFields.has(field) ||
      typeof correct !== "boolean"
    ) {
      res.status(400).json({ error: "تقييم الاقتراح غير صالح." });
      return;
    }
    const outcome = await db.transaction(async (transaction) => {
      const [suggestion] = await transaction
        .select()
        .from(productExtractionSuggestions)
        .where(
          and(
            eq(productExtractionSuggestions.id, suggestionId),
            eq(productExtractionSuggestions.workspaceId, workspaceId),
            ne(productExtractionSuggestions.status, "dismissed"),
          ),
        )
        .for("update")
        .limit(1);
      if (!suggestion) return null;
      const fieldReview = {
        ...(suggestion.fieldReview ?? {}),
        [field]: correct,
      };
      const extractedData = (suggestion.extractedData ?? {}) as Record<
        string,
        unknown
      >;
      const storedOverall = Number(
        (suggestion.confidence as Record<string, unknown> | null)?._overall,
      );
      const serverConfidence =
        Number.isFinite(storedOverall) && storedOverall > 0
          ? storedOverall
          : computeExtractionConfidence({
              data: extractedData as Parameters<
                typeof computeExtractionConfidence
              >[0]["data"],
              evidence: suggestion.evidence ?? {},
              senderRole: suggestion.senderRole,
              currencyDerivedFromCountry: Boolean(
                extractedData.currencyDerivedFromCountry,
              ),
              vision:
                ((extractedData.vision_images as { used?: number } | undefined)
                  ?.used ?? 0) > 0,
              generatedSku: Boolean(extractedData.generated_sku),
            });
      const complete = isCalibratedCompleteExtraction({
        data: extractedData as Parameters<
          typeof isCalibratedCompleteExtraction
        >[0]["data"],
        evidence: suggestion.evidence ?? {},
        modelConfidence: suggestion.confidence ?? {},
        serverConfidence,
        fieldReview,
      });
      await transaction
      .update(productExtractionSuggestions)
      .set({
          fieldReview,
          complete,
        reviewedBy: ownerId,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(productExtractionSuggestions.id, suggestionId),
          eq(productExtractionSuggestions.workspaceId, workspaceId),
          ne(productExtractionSuggestions.status, "dismissed"),
        ),
        );
      return { complete };
    });
    if (!outcome) {
      res.status(404).json({ error: "لم يتم العثور على اقتراح قابل للتقييم." });
      return;
    }
    res.json({ reviewed: true, field, correct, complete: outcome.complete });
  },
);

const reprocessActiveMessages = {
  pending: "هذه المجموعة في طابور التحليل بالفعل.",
  processing: "يجري تحليل هذه المجموعة الآن.",
  waiting_media: "التحليل بانتظار تنزيل وسائط المجموعة.",
  waiting_association: "التحليل بانتظار تأكيد ربط الرسائل في مصادر البيانات.",
} satisfies Record<(typeof ACTIVE_GROUP_REPROCESS_STATUSES)[number], string>;

// B6a — approved decision #4 «3 في 15 دقيقة»: every explicit reprocess press
// is a full AI re-read, so the endpoint carries its own sliding-window limit.
// Preliminary values behind feature flags until a load test measures them.
const manualReprocessRate = resolveManualReprocessRateLimit();
const manualReprocessRateLimit = rateLimit({
  store:
    resolveRateLimitStoreMode() === "postgres"
      ? new PostgresRateLimitStore(pool, "manual-reprocess")
      : undefined,
  windowMs: manualReprocessRate.windowMs,
  limit: manualReprocessRate.limit,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const userId = requestOwnerId(req);
    return userId ? `user:${userId}` : `workspace:${requestWorkspaceId(req)}`;
  },
  handler: (_req, res) => {
    res.status(429).json({
      error: "طلبات إعادة التحليل كثيرة جدًا. انتظر قليلًا ثم حاول مجددًا.",
      code: "WHATSAPP_REPROCESS_RATE_LIMITED",
    });
  },
});

router.post(
  "/social/products/whatsapp-extractions/:id/reprocess",
  requireWorkspace,
  requireProductWriter,
  manualReprocessRateLimit,
  async (req, res) => {
    const workspaceId = requestWorkspaceId(req);
    const suggestionId = metaString(req.params.id);
    if (!suggestionId) {
      res.status(400).json({ error: "معرّف الاقتراح غير صالح." });
      return;
    }
    const [suggestion] = await db
      .select()
      .from(productExtractionSuggestions)
      .where(
        and(
        eq(productExtractionSuggestions.id, suggestionId),
        eq(productExtractionSuggestions.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    if (!suggestion) {
      res.status(404).json({ error: "لم يتم العثور على الاقتراح." });
      return;
    }
    // The whole active version of the group is re-read, not superseded
    // historical versions that may have held stale message membership.
    const sourceRows = suggestion.groupKey
      ? await db
          .select({ messageId: productExtractionSources.messageId })
          .from(productExtractionSources)
          .innerJoin(
            productExtractionSuggestions,
            and(
              eq(
                productExtractionSuggestions.id,
                productExtractionSources.suggestionId,
              ),
              eq(
                productExtractionSuggestions.workspaceId,
                productExtractionSources.workspaceId,
              ),
            ),
          )
          .where(
            and(
            eq(productExtractionSources.workspaceId, workspaceId),
            eq(productExtractionSuggestions.groupKey, suggestion.groupKey),
            eq(productExtractionSuggestions.version, suggestion.version),
            ne(productExtractionSuggestions.status, "superseded"),
            ),
          )
      : await db
          .select({ messageId: productExtractionSources.messageId })
          .from(productExtractionSources)
          .where(
            and(
            eq(productExtractionSources.workspaceId, workspaceId),
            eq(productExtractionSources.suggestionId, suggestionId),
            ),
          );
    const currentMembers = new Set(sourceRows.map((row) => row.messageId));
    if (currentMembers.size === 0) {
      res.status(422).json({ error: "لا توجد رسالة مصدر يمكن إعادة تحليلها." });
      return;
    }
    // Historical versions can contain members that no longer belong together.
    // Never recombine those histories merely because they share a group key.
    const bundle = await resolveProductGroup(
      workspaceId,
      [...currentMembers][0],
    );
    if (
      !bundle ||
      bundle.conflict ||
      [...currentMembers].some((id) => !bundle.memberIds.includes(id))
    ) {
      res
        .status(409)
        .json({
          error:
            "تغيّر ربط مصادر الاقتراح؛ أعد التحليل من بطاقة المجموعة الحالية بعد مراجعة الربط.",
        });
      return;
    }
    const messageIds = bundle.memberIds;
    if (messageIds.length > GROUP_REOPEN_MEMBER_LIMIT) {
      res.status(422).json({
        error:
          "تعذّرت إعادة التحليل لأن مجموعة المصادر تتجاوز 50 رسالة؛ راجع المجموعة قبل المحاولة.",
        code: "WHATSAPP_PRODUCT_GROUP_TOO_LARGE",
      });
      return;
    }
    const active = await db
      .select({ status: whatsappProductExtractionJobs.status })
      .from(whatsappProductExtractionJobs)
      .where(
        and(
        eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
        inArray(whatsappProductExtractionJobs.messageId, messageIds),
          inArray(whatsappProductExtractionJobs.status, [
            ...ACTIVE_GROUP_REPROCESS_STATUSES,
          ]),
        ),
      );
    const activeStatus = ACTIVE_GROUP_REPROCESS_STATUSES.find((status) =>
      active.some((job) => job.status === status),
    );
    if (activeStatus) {
      res
        .status(409)
        .json({
          code: "WHATSAPP_REPROCESS_ALREADY_ACTIVE",
          error: reprocessActiveMessages[activeStatus],
          status: activeStatus,
        });
      return;
    }
    const reopened = await requestWhatsAppProductGroupReview(
      workspaceId,
      messageIds,
    );
    if (reopened.activeStatus) {
      res
        .status(409)
        .json({
          code: "WHATSAPP_REPROCESS_ALREADY_ACTIVE",
          error: reprocessActiveMessages[reopened.activeStatus],
          status: reopened.activeStatus,
        });
      return;
    }
    if (reopened.reopened + reopened.deferred + reopened.created === 0) {
      res.status(409).json({
        code: "WHATSAPP_REPROCESS_NO_ELIGIBLE_SOURCES",
        error:
          "لا توجد مصادر قابلة لإعادة التحليل لهذا الاقتراح. راجع المنتج المرتبط أو الرسائل الأصلية.",
      });
      return;
    }
    await recordExtractionEvent({
      workspaceId,
      event: "EXTRACTION_REPROCESSED",
      suggestionId,
      context: {
        rulesetVersion: reopened.rulesetVersion,
        groupKey: suggestion.groupKey,
        messages: messageIds.length,
      },
    });
    res.status(202).json({
      rulesetVersion: reopened.rulesetVersion,
      queued: reopened.reopened + reopened.deferred + reopened.created > 0,
      reopened: reopened.reopened,
      created: reopened.created,
      // Whether the queue is even running: a job that nobody polls is not a
      // request that will be served, and the screen has to be able to say so.
      workerEnabled:
        process.env.WHATSAPP_PRODUCT_EXTRACTION_WORKER_ENABLED !== "false",
    });
  },
);

router.post(
  "/social/products/whatsapp-extractions/:id/propose-update",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    const workspaceId = requestWorkspaceId(req);
    const ownerId = requestOwnerId(req);
    const suggestionId = metaString(req.params.id);
    if (!suggestionId || !ownerId) {
      res.status(400).json({ error: "معرّف الاقتراح غير صالح." });
      return;
    }
    const [suggestion] = await db
      .select()
      .from(productExtractionSuggestions)
      .where(
        and(
        eq(productExtractionSuggestions.id, suggestionId),
        eq(productExtractionSuggestions.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    if (!suggestion) {
      res.status(404).json({ error: "لم يتم العثور على الاقتراح." });
      return;
    }
    if (
      suggestion.status !== "review" &&
      suggestion.status !== "possible_duplicate"
    ) {
      res.status(409).json({
        error: "لا يمكن اقتراح تحديث لهذا الاقتراح في حالته الحالية.",
      });
      return;
    }
    const productId =
      typeof req.body?.productId === "string"
        ? req.body.productId
        : suggestion.matchedProductId;
    if (!productId) {
      res.status(422).json({ error: "لا يوجد منتج مطابق لتحديثه." });
      return;
    }
    const [product] = await db
      .select()
      .from(products)
      .where(
        and(eq(products.id, productId), eq(products.workspaceId, workspaceId)),
      )
      .limit(1);
    if (!product) {
      res.status(404).json({ error: "المنتج المطابق غير موجود في المساحة." });
      return;
    }
    const candidate = suggestion.extractedData as Record<string, unknown>;
    const diff = buildChangeDiff(
      ["name", "description", "price", "currency", "availability", "aliases"],
      {
        name: product.name,
        description: product.description,
        price: product.price,
        currency: product.currency,
        availability: product.availability,
        aliases: product.aliases,
      },
      {
        name:
          typeof candidate.name === "string" ? candidate.name : product.name,
        description:
          typeof candidate.description === "string"
            ? candidate.description
            : product.description,
        price:
          typeof candidate.price === "string" ? candidate.price : product.price,
        currency:
          typeof candidate.currency === "string"
            ? candidate.currency
            : product.currency,
        availability: supportedAvailability(
          candidate.availability,
          (suggestion.evidence as Record<string, unknown> | null)?.availability,
        )
            ? candidate.availability
            : product.availability,
        aliases: Array.isArray(candidate.aliases)
          ? candidate.aliases
          : product.aliases,
      },
      suggestion.evidence as Record<string, string | null>,
    );
    if (!Object.keys(diff).length) {
      res.status(422).json({ error: "لا توجد تغييرات جديدة في هذا الاقتراح." });
      return;
    }
    const proposalId = randomUUID();
    const [inserted] = await db
      .insert(menaProductChangeProposals)
      .values({
      id: proposalId,
      workspaceId,
      productId,
      suggestionId,
      diff,
      createdAt: new Date(),
      updatedAt: new Date(),
      })
      .onConflictDoNothing()
      .returning({
      id: menaProductChangeProposals.id,
      diff: menaProductChangeProposals.diff,
    });
    if (!inserted) {
      const [existing] = await db
        .select({
          id: menaProductChangeProposals.id,
          diff: menaProductChangeProposals.diff,
        })
        .from(menaProductChangeProposals)
        .where(
          and(
          eq(menaProductChangeProposals.workspaceId, workspaceId),
          eq(menaProductChangeProposals.productId, productId),
          eq(menaProductChangeProposals.suggestionId, suggestionId),
          eq(menaProductChangeProposals.status, "proposed"),
          ),
        )
        .limit(1);
      if (existing) {
        res
          .status(200)
          .json({
            proposalId: existing.id,
            diff: existing.diff,
            existing: true,
          });
        return;
      }
      res
        .status(409)
        .json({ error: "يوجد مقترح تحديث قائم بالفعل لهذا الاقتراح." });
      return;
    }
    await db
      .update(productExtractionSuggestions)
      .set({ status: "update_proposed", updatedAt: new Date() })
      .where(
        and(
        eq(productExtractionSuggestions.id, suggestionId),
        eq(productExtractionSuggestions.workspaceId, workspaceId),
        ),
      );
    await recordExtractionEvent({
      workspaceId,
      event: "PROPOSAL_CREATED",
      suggestionId,
      context: { productId, fields: Object.keys(diff) },
    });
    res.status(201).json({ proposalId: inserted.id, diff: inserted.diff });
  },
);

// One-tap merge (Phase 5) lives in its own module to keep this router
// under the file-size lint; the route itself is unchanged.
registerProductExtractionMergeRoute(router);

const ALLOWED_PROPOSAL_PATCH_FIELDS = new Set([
  "name",
  "description",
  "price",
  "currency",
  "availability",
  "aliases",
]);

router.post(
  "/social/products/change-proposals/:id/decide",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    const workspaceId = requestWorkspaceId(req);
    const actorId = requestOwnerId(req);
    const proposalId = metaString(req.params.id);
    const decision = req.body?.decision;
    if (!proposalId || (decision !== "accepted" && decision !== "rejected")) {
      res.status(400).json({ error: "قرار التحديث غير صالح." });
      return;
    }
    const outcome = await db
      .transaction(async (transaction) => {
      // Atomically claim the pending proposal so concurrent requests cannot
      // double-apply the diff or emit duplicate audit records.
      const [proposal] = await transaction
        .update(menaProductChangeProposals)
        .set({
          status: decision,
          decidedBy: actorId,
          decidedAt: new Date(),
          updatedAt: new Date(),
        })
          .where(
            and(
          eq(menaProductChangeProposals.id, proposalId),
          eq(menaProductChangeProposals.workspaceId, workspaceId),
          eq(menaProductChangeProposals.status, "proposed"),
            ),
          )
        .returning();
      if (!proposal) {
        return { kind: "not_found" as const };
      }
      const [product] = await transaction
        .select()
        .from(products)
          .where(
            and(
          eq(products.id, proposal.productId),
          eq(products.workspaceId, workspaceId),
            ),
          )
        .for("update")
        .limit(1);
      if (!product) {
        throw new Error("PROPOSAL_PRODUCT_MISSING");
      }
        const diff = proposal.diff as Record<
          string,
          { before: unknown; after: unknown }
        >;
      const allowedEntries = Object.entries(diff).filter(
          ([field]) =>
            ALLOWED_PROPOSAL_PATCH_FIELDS.has(field) && field in product,
      );
      if (decision === "accepted" && allowedEntries.length > 0) {
        // The proposal's comparison is only valid against the product it was
        // based on. Lock first so a concurrent edit cannot slip between this
        // check and the update; throwing also rolls back the claimed decision.
          if (
            allowedEntries.some(
              ([field, change]) =>
                JSON.stringify(
                  (product as Record<string, unknown>)[field] ?? null,
                ) !== JSON.stringify(change.before ?? null),
            )
          )
            throw new Error("PROPOSAL_STALE");
        const patch: Record<string, unknown> = {};
        for (const [field, change] of allowedEntries) {
          patch[field] = change.after;
        }
        const nextName =
          typeof patch.name === "string" ? patch.name : product.name;
        const now = new Date();
        patch.normalizedName = normalizedProductName(nextName);
        patch.updatedBy = actorId;
        patch.updatedReason = "extraction_update";
        patch.updatedAt = now;
        if (product.status === "active" && product.verifiedAt) {
          patch.verifiedAt = now;
        }
        await transaction
          .update(products)
          .set(patch)
            .where(
              and(
            eq(products.id, product.id),
            eq(products.workspaceId, workspaceId),
              ),
            );
        await transaction.insert(menaProductChanges).values(
          allowedEntries.map(([field, change]) => ({
            id: randomUUID(),
            workspaceId,
            productId: product.id,
            field,
            beforeValue: change.before ?? null,
            afterValue: change.after ?? null,
            sourceType: "extraction" as const,
            sourceId: proposal.suggestionId,
            actorId,
            createdAt: new Date(),
          })),
        );
      }
      await transaction
        .update(productExtractionSuggestions)
        .set({
            status:
              decision === "accepted" ? "accepted_update" : "rejected_update",
          updatedAt: new Date(),
        })
          .where(
            and(
          eq(productExtractionSuggestions.id, proposal.suggestionId),
          eq(productExtractionSuggestions.workspaceId, workspaceId),
            ),
          );
      return {
        kind: "decided" as const,
        proposal,
        changedFields: allowedEntries.map(([field]) => field),
      };
      })
      .catch((error: unknown) => {
        if (
          error instanceof Error &&
          error.message === "PROPOSAL_PRODUCT_MISSING"
        ) {
        return { kind: "product_missing" as const };
      }
      if (error instanceof Error && error.message === "PROPOSAL_STALE") {
        return { kind: "stale" as const };
      }
      throw error;
    });
    if (outcome.kind === "not_found") {
      res
        .status(404)
        .json({ error: "مقترح التحديث غير موجود أو تم البت فيه." });
      return;
    }
    if (outcome.kind === "product_missing") {
      res.status(404).json({ error: "المنتج المرتبط بالمقترح غير موجود." });
      return;
    }
    if (outcome.kind === "stale") {
      res
        .status(409)
        .json({
          error:
            "تغيّر المنتج منذ إنشاء المقترح. راجع المنتج، ثم ارفض هذا المقترح وأنشئ مقترحًا جديدًا من الاقتراح المصدر إن لزم.",
        });
      return;
    }
    await recordExtractionEvent({
      workspaceId,
      event:
        decision === "accepted" ? "PROPOSAL_ACCEPTED" : "PROPOSAL_REJECTED",
      suggestionId: outcome.proposal.suggestionId,
      context: { proposalId, productId: outcome.proposal.productId },
    });
    res.json({ status: decision, changedFields: outcome.changedFields });
  },
);

router.get(
  "/social/products/:id/changes",
  requireWorkspace,
  async (req, res) => {
    const workspaceId = requestWorkspaceId(req);
    const productId = metaString(req.params.id);
    if (!productId) {
      res.status(400).json({ error: "معرّف المنتج غير صالح." });
      return;
    }
    const [product] = await db
      .select({ id: products.id })
      .from(products)
      .where(
        and(eq(products.id, productId), eq(products.workspaceId, workspaceId)),
      )
      .limit(1);
    if (!product) {
      res.status(404).json({ error: "المنتج غير موجود." });
      return;
    }
    const changes = await db
      .select()
      .from(menaProductChanges)
      .where(
        and(
        eq(menaProductChanges.workspaceId, workspaceId),
        eq(menaProductChanges.productId, productId),
        ),
      )
      .orderBy(desc(menaProductChanges.createdAt))
      .limit(200);
    res.json({ changes });
  },
);

router.get(
  "/social/products/change-proposals",
  requireWorkspace,
  async (req, res) => {
    const workspaceId = requestWorkspaceId(req);
    const statusFilter =
      typeof req.query.status === "string" &&
      ["proposed", "accepted", "rejected", "expired"].includes(req.query.status)
        ? (req.query.status as "proposed" | "accepted" | "rejected" | "expired")
        : null;
    const offset = Number(req.query.offset ?? 0);
    const limit = Number(req.query.limit ?? 100);
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    ) {
      res.status(400).json({ error: "معلمات الصفحة غير صالحة." });
      return;
    }
    const proposalRows = await db
      .select()
      .from(menaProductChangeProposals)
      .where(
        and(
        eq(menaProductChangeProposals.workspaceId, workspaceId),
        ...(statusFilter
          ? [eq(menaProductChangeProposals.status, statusFilter)]
          : []),
        ),
      )
      .orderBy(
        desc(menaProductChangeProposals.createdAt),
        desc(menaProductChangeProposals.id),
      )
      .limit(limit + 1)
      .offset(offset);
    const proposals = proposalRows.slice(0, limit);
    const nextOffset = proposalRows.length > limit ? offset + limit : null;
    if (!proposals.length) {
      res.json({ proposals: [], nextOffset });
      return;
    }
    const productIds = [...new Set(proposals.map((item) => item.productId))];
    const suggestionIds = [
      ...new Set(proposals.map((item) => item.suggestionId)),
    ];
    const [productRows, suggestionRows] = await Promise.all([
      db
        .select({
          id: products.id,
          name: products.name,
          sku: products.sku,
          status: products.status,
        })
        .from(products)
        .where(
          and(
          eq(products.workspaceId, workspaceId),
          inArray(products.id, productIds),
          ),
        ),
      db
        .select({
          id: productExtractionSuggestions.id,
          evidence: productExtractionSuggestions.evidence,
          senderRole: productExtractionSuggestions.senderRole,
        })
        .from(productExtractionSuggestions)
        .where(
          and(
          eq(productExtractionSuggestions.workspaceId, workspaceId),
          inArray(productExtractionSuggestions.id, suggestionIds),
          ),
        ),
    ]);
    const productById = new Map(productRows.map((item) => [item.id, item]));
    const suggestionById = new Map(
      suggestionRows.map((item) => [item.id, item]),
    );
    res.json({
      nextOffset,
      proposals: proposals.map((proposal) => ({
        id: proposal.id,
        productId: proposal.productId,
        suggestionId: proposal.suggestionId,
        diff: proposal.diff,
        status: proposal.status,
        createdAt: proposal.createdAt,
        decidedAt: proposal.decidedAt,
        product: productById.get(proposal.productId) ?? null,
        evidence: suggestionById.get(proposal.suggestionId)?.evidence ?? {},
        senderRole:
          suggestionById.get(proposal.suggestionId)?.senderRole ?? "unknown",
      })),
    });
  },
);

router.get(
  "/social/products/extraction-metrics",
  requireWorkspace,
  async (req, res) => {
    const workspaceId = requestWorkspaceId(req);
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const events = await db
      .select({
        event: menaProductExtractionEvents.event,
        total: sql<number>`count(*)::int`,
      })
      .from(menaProductExtractionEvents)
      .where(
        and(
        eq(menaProductExtractionEvents.workspaceId, workspaceId),
        gte(menaProductExtractionEvents.createdAt, since),
        ),
      )
      .groupBy(menaProductExtractionEvents.event);
    const suggestions = await db
      .select({
        status: productExtractionSuggestions.status,
        classification: productExtractionSuggestions.classification,
        total: sql<number>`count(*)::int`,
      })
      .from(productExtractionSuggestions)
      .where(
        and(
        eq(productExtractionSuggestions.workspaceId, workspaceId),
        gte(productExtractionSuggestions.createdAt, since),
        ),
      )
      .groupBy(
        productExtractionSuggestions.status,
        productExtractionSuggestions.classification,
      );
    const daily = await db
      .select({
        day: sql<string>`to_char(date_trunc('day', ${menaProductExtractionEvents.createdAt}), 'YYYY-MM-DD')`,
        event: menaProductExtractionEvents.event,
        total: sql<number>`count(*)::int`,
      })
      .from(menaProductExtractionEvents)
      .where(
        and(
        eq(menaProductExtractionEvents.workspaceId, workspaceId),
        gte(menaProductExtractionEvents.createdAt, since),
        inArray(menaProductExtractionEvents.event, [
          "EXTRACTION_SUCCEEDED",
          "EXTRACTION_FAILED",
        ]),
        ),
      )
      .groupBy(
        sql`date_trunc('day', ${menaProductExtractionEvents.createdAt})`,
        menaProductExtractionEvents.event,
      )
      .orderBy(
        sql`date_trunc('day', ${menaProductExtractionEvents.createdAt})`,
      );
    // Why jobs ended the way they did, and which instruction produced which
    // answer. A count of failures without their reasons is a number you cannot
    // act on, and a prompt change with no version on the rows it produced cannot
    // be measured afterwards — both gaps were found by hand in the last audit.
    const failureReasons = await db
      .select({
        reasonCode: whatsappProductExtractionJobs.reasonCode,
        status: whatsappProductExtractionJobs.status,
        total: sql<number>`count(*)::int`,
      })
      .from(whatsappProductExtractionJobs)
      .where(
        and(
        eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
        gte(whatsappProductExtractionJobs.updatedAt, since),
        ),
      )
      .groupBy(
        whatsappProductExtractionJobs.reasonCode,
        whatsappProductExtractionJobs.status,
      )
      .orderBy(sql`count(*)::int desc`);
    // No raw model output or SQL error text in metrics: just an actionable,
    // privacy-preserving count for this known rejection class.
    const [sharedSourceFailures] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(whatsappProductExtractionJobs)
      .where(
        and(
        eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
        eq(whatsappProductExtractionJobs.status, "failed"),
          eq(
            whatsappProductExtractionJobs.lastError,
            "PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE",
          ),
        gte(whatsappProductExtractionJobs.updatedAt, since),
        ),
      );
    const promptVersions = await db
      .select({
        promptVersion: productExtractionSuggestions.promptVersion,
        total: sql<number>`count(*)::int`,
        products: sql<number>`count(*) filter (where ${productExtractionSuggestions.classification} = 'product')::int`,
        notProducts: sql<number>`count(*) filter (where ${productExtractionSuggestions.classification} <> 'product')::int`,
        withName: sql<number>`count(*) filter (where ${productExtractionSuggestions.classification} = 'product' and nullif(trim(coalesce(${productExtractionSuggestions.extractedData}->>'name', '')), '') is not null)::int`,
        withDescription: sql<number>`count(*) filter (where ${productExtractionSuggestions.classification} = 'product' and nullif(trim(coalesce(${productExtractionSuggestions.extractedData}->>'description', '')), '') is not null)::int`,
        withPrice: sql<number>`count(*) filter (where ${productExtractionSuggestions.classification} = 'product' and nullif(trim(coalesce(${productExtractionSuggestions.extractedData}->>'price', '')), '') is not null)::int`,
        withCurrency: sql<number>`count(*) filter (where ${productExtractionSuggestions.classification} = 'product' and nullif(trim(coalesce(${productExtractionSuggestions.extractedData}->>'currency', '')), '') is not null)::int`,
        withFacts: sql<number>`count(*) filter (where ${productExtractionSuggestions.classification} = 'product' and (coalesce(jsonb_array_length(${productExtractionSuggestions.extractedData}->'features'), 0) + coalesce(jsonb_array_length(${productExtractionSuggestions.extractedData}->'specifications'), 0) + coalesce(jsonb_array_length(${productExtractionSuggestions.extractedData}->'accessories'), 0)) > 0)::int`,
      })
      .from(productExtractionSuggestions)
      .where(
        and(
        eq(productExtractionSuggestions.workspaceId, workspaceId),
        gte(productExtractionSuggestions.createdAt, since),
        ),
      )
      .groupBy(productExtractionSuggestions.promptVersion);
    // Link quality (strict plan Phase 6): how the association layer is
    // doing next to extraction — decided in the window, plus what still
    // waits on the merchant right now.
    const links = await db
      .select({
        status: menaWhatsAppLinkCandidates.status,
        total: sql<number>`count(*)::int`,
      })
      .from(menaWhatsAppLinkCandidates)
      .where(
        and(
        eq(menaWhatsAppLinkCandidates.workspaceId, workspaceId),
        gte(menaWhatsAppLinkCandidates.updatedAt, since),
        ),
      )
      .groupBy(menaWhatsAppLinkCandidates.status);
    const [pendingLinksNow] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(menaWhatsAppLinkCandidates)
      .where(
        and(
        eq(menaWhatsAppLinkCandidates.workspaceId, workspaceId),
        eq(menaWhatsAppLinkCandidates.status, "pending"),
        ),
      );
    const countEvent = (name: string) =>
      events.find((item) => item.event === name)?.total ?? 0;
    const created = suggestions
      .filter((item) => item.classification === "product")
      .reduce((sum, item) => sum + item.total, 0);
    const activated = suggestions
      .filter((item) => item.status === "draft_created")
      .reduce((sum, item) => sum + item.total, 0);
    res.json({
      events,
      suggestions,
      extractionSucceeded: countEvent("EXTRACTION_SUCCEEDED"),
      extractionFailed: countEvent("EXTRACTION_FAILED"),
      reprocessed: countEvent("EXTRACTION_REPROCESSED"),
      proposalsAccepted: countEvent("PROPOSAL_ACCEPTED"),
      merges: countEvent("SUGGESTION_MERGED"),
      links,
      pendingLinksNow: pendingLinksNow?.total ?? 0,
      // Provider isolation is only real if it is visible: a provider inside
      // its throttle cooldown never pauses the other one, and this snapshot
      // is where that separation shows up for the operator.
      providers: aiProviderCooldownSnapshot(),
      conversionRate: created ? activated / created : 0,
      failureReasons: failureReasons.map((row) => ({
        ...row,
        // The merchant-facing sentence, so an operator reading this endpoint
        // does not need the code table at hand.
        message: row.reasonCode
          ? extractionReasonMessage(row.reasonCode)
          : "لم يُسجَّل سبب لهذا التشغيل.",
      })),
      promptVersions,
      sharedSourceEvidenceFailures: sharedSourceFailures?.total ?? 0,
      daily,
    });
  },
);

export default router;
