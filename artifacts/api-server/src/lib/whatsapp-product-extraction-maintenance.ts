import { and, asc, eq, gt, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import {
  db,
  menaWhatsAppMessages,
  productExtractionSources,
  productExtractionSuggestions,
  products,
  whatsappProductExtractionJobs,
} from "@workspace/db";
import { logger } from "./logger.ts";
import type { ProductExtractionCandidate } from "./product-extraction.ts";
import { recordExtractionEvent } from "./product-intake-service.ts";
import { resolveWhatsAppSourceMediaIds } from "./product-source-media.ts";
import type { parseStoredWhatsAppImageFingerprint } from "./whatsapp-image-fingerprint.ts";
import { resolveProductGroup } from "./whatsapp-product-group.ts";

const RELINK_SUGGESTION_BATCH = 100;

/** Jobs examined per sweep, and how often the sweep runs. */
export const waitingMediaSweepLimit = 50;
export const waitingMediaSweepIntervalMs = 5 * 60_000;
let lastWaitingMediaSweepAt = 0;

/**
 * Releases jobs parked in `waiting_media` behind media that will never arrive
 * back to `pending` so the bundle media gate can re-decide whether text or
 * remaining photos are still extractable.
 *
 * Throttled and bounded because it runs inside a 3-second loop.
 */
export async function releaseJobsWaitingOnTerminalMedia(
  now: number = Date.now(),
): Promise<number> {
  if (now - lastWaitingMediaSweepAt < waitingMediaSweepIntervalMs) return 0;
  lastWaitingMediaSweepAt = now;

  const stuck = await db
    .select({
      id: whatsappProductExtractionJobs.id,
      workspaceId: whatsappProductExtractionJobs.workspaceId,
    })
    .from(whatsappProductExtractionJobs)
    .leftJoin(
      menaWhatsAppMessages,
      and(
        eq(
          menaWhatsAppMessages.workspaceId,
          whatsappProductExtractionJobs.workspaceId,
        ),
        eq(menaWhatsAppMessages.id, whatsappProductExtractionJobs.messageId),
      ),
    )
    .where(
      and(
        eq(whatsappProductExtractionJobs.status, "waiting_media"),
        or(
          eq(
            whatsappProductExtractionJobs.lastError,
            "WHATSAPP_MEDIA_DOWNLOAD_FAILED",
          ),
          and(
            eq(menaWhatsAppMessages.mediaAvailable, true),
            inArray(menaWhatsAppMessages.mediaDownloadStatus, [
              "failed",
              "not_required",
            ]),
          ),
        ),
      ),
    )
    .orderBy(asc(whatsappProductExtractionJobs.updatedAt))
    .limit(waitingMediaSweepLimit);
  if (stuck.length === 0) return 0;

  const released = await db
    .update(whatsappProductExtractionJobs)
    .set({
      status: "pending",
      stage: "received",
      lastError: null,
      deadLetterAt: null,
      nextRunAt: new Date(now),
      updatedAt: new Date(now),
    })
    .where(
      and(
        inArray(
          whatsappProductExtractionJobs.id,
          stuck.map((job) => job.id),
        ),
        // A different worker may have claimed a row since the SELECT above.
        eq(whatsappProductExtractionJobs.status, "waiting_media"),
      ),
    )
    .returning({ id: whatsappProductExtractionJobs.id });

  logger.warn(
    {
      jobs: released.length,
      workspaces: [...new Set(stuck.map((job) => job.workspaceId))].length,
      limit: waitingMediaSweepLimit,
    },
    "PRODUCT_EXTRACTION_WAITING_MEDIA_RELEASED_FOR_REDECISION",
  );
  return released.length;
}

/**
 * Media downloads often finish after a suggestion has already become a draft.
 * This sweep attaches those late images/videos without touching merchant edits:
 * it only appends media ids that are not on the product yet.
 */
let relinkCursorId: string | null = null;

export async function relinkCompletedExtractionMedia(): Promise<number> {
  let suggestions = await db
    .select({
      id: productExtractionSuggestions.id,
      workspaceId: productExtractionSuggestions.workspaceId,
      productId: productExtractionSuggestions.productId,
      extractedData: productExtractionSuggestions.extractedData,
    })
    .from(productExtractionSuggestions)
    .where(
      and(
        isNotNull(productExtractionSuggestions.productId),
        ne(productExtractionSuggestions.status, "dismissed"),
        // Matches partial index `mena_product_extraction_relink_consent_idx` so
        // idle passes avoid scanning and deserializing every approved suggestion.
        sql`${productExtractionSuggestions.extractedData}->>'media_relink_consent' = 'true'`,
        ...(relinkCursorId
          ? [gt(productExtractionSuggestions.id, relinkCursorId)]
          : []),
      ),
    )
    .orderBy(asc(productExtractionSuggestions.id))
    .limit(RELINK_SUGGESTION_BATCH);

  if (suggestions.length < RELINK_SUGGESTION_BATCH && relinkCursorId !== null) {
    // Reached the end of the table — wrap around to the beginning on the next pass.
    relinkCursorId = null;
    if (suggestions.length === 0) {
      suggestions = await db
        .select({
          id: productExtractionSuggestions.id,
          workspaceId: productExtractionSuggestions.workspaceId,
          productId: productExtractionSuggestions.productId,
          extractedData: productExtractionSuggestions.extractedData,
        })
        .from(productExtractionSuggestions)
        .where(
          and(
            isNotNull(productExtractionSuggestions.productId),
            ne(productExtractionSuggestions.status, "dismissed"),
            sql`${productExtractionSuggestions.extractedData}->>'media_relink_consent' = 'true'`,
          ),
        )
        .orderBy(asc(productExtractionSuggestions.id))
        .limit(RELINK_SUGGESTION_BATCH);
      if (suggestions.length === RELINK_SUGGESTION_BATCH) {
        relinkCursorId = suggestions.at(-1)?.id ?? null;
      }
    }
  } else if (suggestions.length === RELINK_SUGGESTION_BATCH) {
    relinkCursorId = suggestions.at(-1)?.id ?? null;
  }

  const byProduct = new Map<
    string,
    { workspaceId: string; mediaIds: Set<string> }
  >();
  for (const suggestion of suggestions) {
    // Legacy approvals do not record which photos were deliberately removed.
    // Never mutate a reviewed catalog product without explicit relink consent.
    if (
      !suggestion.productId ||
      (suggestion.extractedData as Record<string, unknown> | null)
        ?.media_relink_consent !== true
    ) {
      continue;
    }
    let mediaIds = await resolveWhatsAppSourceMediaIds({
      workspaceId: suggestion.workspaceId,
      suggestionId: suggestion.id,
    });
    const directSources = await db
      .select({ messageId: productExtractionSources.messageId })
      .from(productExtractionSources)
      .where(
        and(
          eq(productExtractionSources.workspaceId, suggestion.workspaceId),
          eq(productExtractionSources.suggestionId, suggestion.id),
        ),
      );
    const directMessageIds = [
      ...new Set(directSources.map((row) => row.messageId)),
    ];
    if (directMessageIds.length > 0) {
      const resolvedGroup = await resolveProductGroup(
        suggestion.workspaceId,
        directMessageIds[0],
      );
      if (
        resolvedGroup &&
        !resolvedGroup.conflict &&
        resolvedGroup.bundleId &&
        resolvedGroup.memberIds.length > directMessageIds.length
      ) {
        const directSet = new Set(directMessageIds);
        const extraMemberIds = resolvedGroup.memberIds.filter(
          (id) => !directSet.has(id),
        );
        const competingProducts = await db
          .select({ productId: productExtractionSuggestions.productId })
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
              eq(productExtractionSources.workspaceId, suggestion.workspaceId),
              inArray(
                productExtractionSources.messageId,
                resolvedGroup.memberIds,
              ),
              isNotNull(productExtractionSuggestions.productId),
              ne(productExtractionSuggestions.productId, suggestion.productId),
              ne(productExtractionSuggestions.status, "dismissed"),
              ne(productExtractionSuggestions.status, "superseded"),
            ),
          )
          .limit(1);
        const extraRows =
          extraMemberIds.length > 0
            ? await db
                .select({
                  textBody: menaWhatsAppMessages.textBody,
                  caption: menaWhatsAppMessages.caption,
                })
                .from(menaWhatsAppMessages)
                .where(
                  and(
                    eq(
                      menaWhatsAppMessages.workspaceId,
                      suggestion.workspaceId,
                    ),
                    inArray(menaWhatsAppMessages.id, extraMemberIds),
                  ),
                )
            : [];
        const extraHasUnrelatedText = extraRows.some((row) =>
          Boolean(row.textBody?.trim() || row.caption?.trim()),
        );
        if (competingProducts.length === 0 && !extraHasUnrelatedText) {
          const bundleMediaIds = await resolveWhatsAppSourceMediaIds({
            workspaceId: suggestion.workspaceId,
            messageIds: resolvedGroup.memberIds,
          });
          if (bundleMediaIds.length > 0) {
            mediaIds = [...new Set([...mediaIds, ...bundleMediaIds])];
          }
        }
      }
    }
    if (mediaIds.length === 0) continue;
    const current = byProduct.get(suggestion.productId) ?? {
      workspaceId: suggestion.workspaceId,
      mediaIds: new Set<string>(),
    };
    for (const mediaId of mediaIds) current.mediaIds.add(mediaId);
    byProduct.set(suggestion.productId, current);
  }

  let relinked = 0;
  const relinkedProducts: Array<{
    productId: string;
    workspaceId: string;
    mediaCount: number;
  }> = [];
  for (const [productId, value] of byProduct) {
    const missing = [...value.mediaIds];
    if (missing.length === 0) continue;
    const updated = await db.execute(sql`
      UPDATE ${products} AS p
         SET media_urls = (
               SELECT coalesce(jsonb_agg(ordered.value ORDER BY ordered.ordinality), '[]'::jsonb)
                 FROM (
                       SELECT element.value, min(element.ordinality) AS ordinality
                         FROM jsonb_array_elements_text(
                                coalesce(nullif(p.media_urls, 'null'::jsonb), '[]'::jsonb)
                                || cast(${JSON.stringify(missing)} as jsonb)
                              ) WITH ORDINALITY AS element(value, ordinality)
                        GROUP BY element.value
                      ) AS ordered
             ),
             updated_at = now()
       WHERE p.id = ${productId}
         AND p.workspace_id = ${value.workspaceId}
         AND NOT coalesce(nullif(p.media_urls, 'null'::jsonb), '[]'::jsonb)
               @> cast(${JSON.stringify(missing)} as jsonb)
      RETURNING p.id
    `);
    const rows = (updated as unknown as { rows?: unknown[] })?.rows ?? [];
    if (rows.length === 0) continue;
    relinked += missing.length;
    relinkedProducts.push({
      productId,
      workspaceId: value.workspaceId,
      mediaCount: missing.length,
    });
  }
  for (const entry of relinkedProducts) {
    await recordExtractionEvent({
      workspaceId: entry.workspaceId,
      event: "MEDIA_RELINKED",
      context: { productId: entry.productId, mediaCount: entry.mediaCount },
    });
  }
  if (relinkedProducts.length > 0) {
    for (const entry of relinkedProducts) {
      await db
        .update(productExtractionSuggestions)
        .set({ mediaState: "partial", updatedAt: new Date() })
        .where(
          and(
            eq(productExtractionSuggestions.workspaceId, entry.workspaceId),
            inArray(productExtractionSuggestions.productId, [entry.productId]),
            inArray(productExtractionSuggestions.mediaState, [
              "lost",
              "pending",
            ]),
          ),
        );
    }
    logger.info(
      { products: relinkedProducts.length, mediaIds: relinked },
      "PRODUCT_EXTRACTION_MEDIA_RELINKED",
    );
  }
  return relinked;
}

/** Cache evidence can reopen a classification for manual review, never certify a product. */
export function photoOnlyReview(
  candidates: ProductExtractionCandidate[],
  photos: ReturnType<typeof parseStoredWhatsAppImageFingerprint>[],
  ids: string[],
  expected: number,
): ProductExtractionCandidate | null {
  if (
    !expected ||
    !ids.length ||
    photos.length !== expected ||
    !candidates.length ||
    candidates.some((c) => c.classification !== "not_product") ||
    photos.some((photo) => !photo?.isProduct || photo.isLogoOnly)
  ) {
    return null;
  }
  for (const field of ["brand", "model", "category"] as const) {
    const values = photos
      .map((photo) => photo?.[field]?.trim().toLowerCase())
      .filter(Boolean);
    if (new Set(values).size > 1) return null;
  }
  return {
    ...candidates[0],
    classification: "product",
    complete: false,
    sourceMessageIds: ids,
    imageIndexes: photos.map((_, i) => i + 1),
    data: { ...candidates[0].data, photoOnly: true, priceStatus: "missing" },
  };
}
