import { storedPhotoEvidence, bundleConflict } from "./whatsapp-bundle-quality.ts";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  db,
  menaWhatsAppImageFingerprints,
  menaWhatsAppGroupSelections,
  menaWhatsAppGroups,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
  menaProductExtractionEvents,
  menaProductMatchCandidates,
  productExtractionSources,
  productExtractionSuggestions,
  products,
  whatsappProductExtractionJobs,
  workspaces,
} from "@workspace/db";
import {
  QUOTA_EXHAUSTED_REASON_PREFIX,
  planExtractionFailure,
  resolveExtractionQuotaPauseMs,
} from "./extraction-quota-policy.ts";
import {
  AUTOQUEUE_WORKSPACE_BATCH_SIZE,
  isQuotaPauseRow,
  planAutoQueuePass,
  settledJobQueuePolicy,
  type ProductQueueIntent,
} from "./whatsapp-product-autoqueue-policy.ts";
import { queueEligibilityPolicy } from "./product-extraction-queue-eligibility.ts";
import { createLogThrottle } from "./log-throttle.ts";
import {
  isEmptyWhatsAppAlbumContainer,
  resolveAlbumArrivalQuietGate,
  buildInitialWhatsAppProductExtractionJobValues,
  resolveProductBundleSettleMs,
  resolveWhatsAppAlbumSettleMs,
} from "./whatsapp-product-bundle-settle.ts";
import {
  expandFoldedAlbumCandidates,
  prepareAlbumFoldedSources,
} from "./whatsapp-album-vision-folding.ts";
import { autoAcceptWhatsAppAssociationsForWorkspace } from "./whatsapp-association-auto-accept.ts";
import { runWhatsAppAutoQueueWorkspace } from "./whatsapp-autoqueue-workspace.ts";
import {
  decideWhatsAppExtractionMediaState,
  decideWhatsAppMediaGate,
  describeWhatsAppAlbumCompletion,
  whatsAppAlbumEvidenceFrom,
  type ProductExtractionAlbumCompletion,
  shouldResetMediaForRequeue,
  WHATSAPP_ALBUM_SEAL_AFTER_MS,
  type ProductExtractionMediaState,
} from "./product-extraction-media-policy.ts";
import { resetFailedWhatsAppMedia } from "./whatsapp-media-reset.ts";
import {
  CLAIMABLE_JOB_STATUSES,
  FRESH_WORK_JOB_STATUS,
} from "./product-extraction-lifecycle.ts";
import {
  detectGroupDisagreement,
  extractWhatsAppProductCandidates,
  generatedProductSku,
  isCompleteProductExtraction,
  productExtractionSourceKey,
  type ProductExtractionCandidate,
  type ProductExtractionContext,
  type ProductExtractionSource,
} from "./product-extraction.ts";
import {
  extractionEventForReason,
  extractionReasonFor,
  reasonCodeFromLastError,
  safeExtractionFailureMessage,
  requiresReasonForTransition,
  type ExtractionReasonCode,
} from "./product-extraction-reasons.ts";
import {
  connectedWhatsAppMessageIds,
  whatsappProductExtractionGroupKey,
} from "./whatsapp-content-association-logic.ts";
import {
  resolveProductGroup,
  type ProductGroupResolution,
} from "./whatsapp-product-group.ts";
import { loadAssociationContextRows } from "./whatsapp-association-context.ts";
import {
  WHATSAPP_MEDIA_GROUP_SOURCES,
  isConfirmedWhatsAppMediaGroupSource,
} from "./whatsapp-album-relations.ts";
import {
  PRODUCT_FACT_KINDS,
  totalFactCount,
  unverifiedFactCount,
} from "./product-facts.ts";
import { parseStoredWhatsAppImageFingerprint } from "./whatsapp-image-fingerprint.ts";
import { PRODUCT_EXTRACTION_PROMPT_VERSION } from "./product-extraction-prompt-version.ts";
import type { AiImage } from "./ai-image-validation.ts";
import { isPriceReadyForDraft } from "./product-price-parsing.ts";
import {
  computeExtractionConfidence,
  extractionConfidenceReasons,
  matchProductCandidate,
  type SenderRole,
} from "./product-intake-policy.ts";
import { recordExtractionEvent } from "./product-intake-service.ts";
import {
  getWhatsAppContentAssociationDecisions,
  getWhatsAppContentBundle,
  whatsappAssociationPairKey,
} from "./whatsapp-content-associations.ts";
import {
  findWhatsAppProductBundleSuggestions,
  selectAutoAcceptableProductBundleSuggestions,
  WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS,
  WHATSAPP_BUNDLE_REASON,
} from "./whatsapp-association-suggestions.ts";
import type { ProductAvailability } from "./product-validation.ts";
import { normalizedProductName } from "./product-utils.ts";
import { shouldAutoCreateProductDraft } from "./product-draft-policy.ts";
import {
  prepareVisionImage,
  readStoredVisionMedia,
  selectVisionMedia,
  visionProductExtractionEnabled,
} from "./product-vision-extraction.ts";
import { readMediaObject } from "./whatsapp-media-storage.ts";
import { logger } from "./logger.ts";
import { isMissingSchemaError } from "./schema-readiness.ts";
import { resolveWhatsAppSourceMediaIds } from "./product-source-media.ts";
import { whatsappProductJobClaimCondition } from "./whatsapp-product-job-claim.ts";
import { GROUP_REOPEN_MEMBER_LIMIT } from "./whatsapp-product-group-reopen.ts";
import { requestWhatsAppProductGroupsReview } from "./whatsapp-product-group-request.ts";
import {
  analyzedMessageIds,
  contentFingerprintForMessages,
  contentFingerprintState,
  mediaSnapshotFingerprint,
  mediaSnapshotChanged,
  messageTextForExtraction as messageText,
} from "./whatsapp-extraction-coverage.ts";
import { resolveWhatsAppExtractionBatch } from "./whatsapp-extraction-batch.ts";
import { claimWhatsAppProductGroupExtraction } from "./whatsapp-product-group-claim.ts";

function extractionProductInput(candidate: ProductExtractionCandidate) {
  // A price without a currency cannot be a product: the catalog checks it. The
  // number is still on the suggestion, with the merchant's words for it.
  const hasVerifiedPricePair = Boolean(
    candidate.data.price && candidate.data.currency,
  );
  const priceGrounded =
    hasVerifiedPricePair &&
    // «confirmed» is the only state that may reach a product on its own: an
    // unquoted or ambiguous number waits for a person, which is the same rule
    // that keeps an invented price out of the catalog.
    isPriceReadyForDraft(candidate.data.priceStatus);
  return {
    sku: candidate.data.sku,
    name: candidate.data.name ?? "",
    aliases: candidate.data.aliases,
    description: candidate.data.description ?? "",
    price: priceGrounded ? candidate.data.price : null,
    currency: priceGrounded ? candidate.data.currency : null,
    rawPriceText: priceGrounded ? (candidate.data.rawPriceText ?? null) : null,
    priceStatus: candidate.data.priceStatus ?? null,
    features: candidate.facts.features,
    specifications: candidate.facts.specifications,
    accessories: candidate.facts.accessories,
    availability: (candidate.data.availability ??
      "unknown") as ProductAvailability,
    status: "draft" as const,
  };
}

export async function requeueWhatsAppProductMessage(
  workspaceId: string,
  messageId: string,
  resolvedGroup?: ProductGroupResolution | null,
): Promise<void> {
  const now = new Date();
  const [job] = await db
    .select()
    .from(whatsappProductExtractionJobs)
    .where(
      and(
        eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
        eq(whatsappProductExtractionJobs.messageId, messageId),
      ),
    )
    .limit(1);
  // Media completion cannot resolve an ambiguous link or a history conflict.
  // Only an association decision may resume that separate gate.
  if (job?.status === "waiting_association") return;
  if (job && (job.status === "complete" || job.status === "failed")) {
    // A media arrival or a link decision must not silently re-run settled work
    // in manual mode. Waiting/processing work is a request already in flight.
    const [message] = await db
      .select({
        groupId: menaWhatsAppMessages.groupId,
        instanceName: menaWhatsAppMessages.instanceName,
      })
      .from(menaWhatsAppMessages)
      .where(
        and(
          eq(menaWhatsAppMessages.workspaceId, workspaceId),
          eq(menaWhatsAppMessages.id, messageId),
        ),
      )
      .limit(1);
    if (!message?.groupId) return;
    const [group] = await db
      .select({ parentGroupId: menaWhatsAppGroups.parentGroupId })
      .from(menaWhatsAppGroups)
      .where(
        and(
          eq(menaWhatsAppGroups.workspaceId, workspaceId),
          eq(menaWhatsAppGroups.instanceName, message.instanceName),
          eq(menaWhatsAppGroups.id, message.groupId),
        ),
      )
      .limit(1);
    const groupIds = [message.groupId, group?.parentGroupId].filter(
      (id): id is string => Boolean(id),
    );
    const [automatic] = await db
      .select({ id: menaWhatsAppGroupSelections.id })
      .from(menaWhatsAppGroupSelections)
      .where(
        and(
          eq(menaWhatsAppGroupSelections.workspaceId, workspaceId),
          eq(menaWhatsAppGroupSelections.instanceName, message.instanceName),
          eq(menaWhatsAppGroupSelections.selected, true),
          eq(menaWhatsAppGroupSelections.productAutoExtract, true),
          inArray(menaWhatsAppGroupSelections.groupId, groupIds),
        ),
      )
      .limit(1);
    if (!automatic) return;
  }
  if (job) {
    // A bundle accepted (or split) *after* a single-message suggestion was
    // created has to produce a new version with every current source, without
    // touching the old row. Use the single grouping authority so detached
    // album photos stay out of this bundle.
    const bundle =
      resolvedGroup !== undefined
        ? resolvedGroup
        : await resolveProductGroup(workspaceId, messageId);
    if (bundle && !bundle.conflict && bundle.memberIds.length > 1) {
      const priorSources = await db
        .select({ suggestionId: productExtractionSources.suggestionId })
        .from(productExtractionSources)
        .where(
          and(
            eq(productExtractionSources.workspaceId, workspaceId),
            eq(productExtractionSources.messageId, messageId),
          ),
        );
      const priorSuggestionIds = [
        ...new Set(
          priorSources
            .map((row) => row.suggestionId)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const [prior] =
        priorSuggestionIds.length > 0
          ? await db
              .select({
                id: productExtractionSuggestions.id,
                version: productExtractionSuggestions.version,
                status: productExtractionSuggestions.status,
                productId: productExtractionSuggestions.productId,
              })
              .from(productExtractionSuggestions)
              .where(
                and(
                  eq(productExtractionSuggestions.workspaceId, workspaceId),
                  inArray(productExtractionSuggestions.id, priorSuggestionIds),
                ),
              )
              .orderBy(
                desc(productExtractionSuggestions.version),
                desc(productExtractionSuggestions.createdAt),
              )
              .limit(1)
          : [];
      if (
        prior &&
        prior.status !== "superseded" &&
        prior.status !== "dismissed" &&
        !prior.productId
      ) {
        const priorSources = await db
          .select({ messageId: productExtractionSources.messageId })
          .from(productExtractionSources)
          .where(
            and(
              eq(productExtractionSources.workspaceId, workspaceId),
              eq(productExtractionSources.suggestionId, prior.id),
            ),
          );
        const known = new Set(priorSources.map((item) => item.messageId));
        if (bundle.memberIds.some((id) => !known.has(id))) {
          const rulesetVersion = `v${prior.version + 1}`;
          // A group-level reopen may already have scheduled a newer version.
          // Do not downgrade that pending request to this message's history.
          const currentVersion =
            Number(String(job.rulesetVersion).replace(/\D/g, "")) || 1;
          if (job.status === "pending" && currentVersion >= prior.version + 1)
            return;
          await db
            .update(whatsappProductExtractionJobs)
            .set({
              status: "pending",
              stage: "received",
              attempts: 0,
              lastError: null,
              claimToken: null,
              rulesetVersion,
              idempotencyKey: createHash("sha256")
                .update(`${workspaceId}:${messageId}:${rulesetVersion}`)
                .digest("hex"),
              nextRunAt: now,
              updatedAt: now,
            })
            .where(
              and(
                eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
                eq(whatsappProductExtractionJobs.id, job.id),
                eq(
                  whatsappProductExtractionJobs.requestGeneration,
                  job.requestGeneration,
                ),
                eq(whatsappProductExtractionJobs.status, job.status),
                ne(whatsappProductExtractionJobs.status, "processing"),
              ),
            );
          return;
        }
      }
    }
  }
  await db
    .update(whatsappProductExtractionJobs)
    .set({
      status: "pending",
      stage: "received",
      attempts: 0,
      lastError: null,
      nextRunAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
        eq(whatsappProductExtractionJobs.messageId, messageId),
        or(
          inArray(whatsappProductExtractionJobs.status, [
            "waiting_media",
            "failed",
          ]),
          and(
            eq(whatsappProductExtractionJobs.status, "complete"),
            eq(
              whatsappProductExtractionJobs.lastError,
              "PRODUCT_TEXT_REQUIRED",
            ),
          ),
        ),
      ),
    );
}

/**
 * Compatibility wrapper for existing callers (routes + tests). The single
 * grouping authority is `resolveProductGroup` in `./whatsapp-product-group.ts`;
 * new code must call that directly.
 */
export async function whatsappProductBundleMemberIds(
  workspaceId: string,
  messageId: string,
): Promise<ProductGroupResolution | null> {
  return resolveProductGroup(workspaceId, messageId);
}

/**
 * Wake the jobs of a product group whose media just settled.
 *
 * The download worker knows one thing: *this* message's photos are now stored.
 * The unit of work is the group, so a wake-up aimed at one message revives one
 * job out of thirteen and leaves the rest parked behind a `pending` row that no
 * longer exists — measured as six `waiting_media` jobs on one album of thirteen
 * messages. This revives the sibling jobs too, and only the waiting ones: a
 * sibling's `failed` is the merchant's decision to re-run, not a download's
 * business.
 *
 * Attempts are not reset here. A wait gives its attempt back at the moment it
 * parks (see `refundsAttemptForStatus`), so a revived job arrives with the count
 * it earned, and a bundle that keeps failing still reaches its ceiling.
 */
export async function requeueWhatsAppProductBundle(
  workspaceId: string,
  messageId: string,
): Promise<number> {
  const bundle = await resolveProductGroup(workspaceId, messageId);
  const siblings = (bundle?.memberIds ?? []).filter((id) => id !== messageId);
  const now = new Date();
  let released = 0;
  if (siblings.length > 0) {
    const rows = await db
      .update(whatsappProductExtractionJobs)
      .set({
        status: "pending",
        stage: "received",
        lastError: null,
        nextRunAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
          inArray(whatsappProductExtractionJobs.messageId, siblings),
          eq(whatsappProductExtractionJobs.status, "waiting_media"),
        ),
      )
      .returning({ id: whatsappProductExtractionJobs.id });
    released = rows.length;
    if (released > 0) {
      logger.info(
        { workspaceId, settledMessageId: messageId, released },
        "PRODUCT_EXTRACTION_BUNDLE_RELEASED_ON_MEDIA_SETTLED",
      );
    }
  }
  await requeueWhatsAppProductMessage(workspaceId, messageId, bundle);
  return released + 1;
}

export async function queueUnprocessedWhatsAppProductMessages(
  workspaceId: string,
  target?: string | readonly string[],
  intent: ProductQueueIntent = "manual",
  onResolvedGroups?: (sourceIds: string[]) => void,
): Promise<number> {
  const targetIds = typeof target === "string" ? [target] : target;
  const targetedManual = Boolean(targetIds && intent === "manual");
  const batch = targetIds !== undefined && typeof target !== "string";
  if (targetIds?.length === 0) return 0;
  const [connection] = await db
    .select({ id: menaWhatsAppGroupSelections.id })
    .from(menaWhatsAppGroupSelections)
    .where(
      and(
        eq(menaWhatsAppGroupSelections.workspaceId, workspaceId),
        eq(menaWhatsAppGroupSelections.selected, true),
      ),
    )
    .limit(1);
  if (!connection) {
    if (batch) throw new Error("WHATSAPP_ASSOCIATED_MESSAGE_UNAVAILABLE");
    return 0;
  }

  const settledJobs = settledJobQueuePolicy(intent);
  const eligibility = queueEligibilityPolicy({
    visionExtractionEnabled: visionProductExtractionEnabled(),
  });
  const messages = await db
    .selectDistinct({
      id: menaWhatsAppMessages.id,
      messageTimestamp: menaWhatsAppMessages.messageTimestamp,
      ownerId: menaWhatsAppMessages.ownerId,
      textBody: menaWhatsAppMessages.textBody,
      caption: menaWhatsAppMessages.caption,
      mediaAvailable: menaWhatsAppMessages.mediaAvailable,
      mediaDownloadStatus: menaWhatsAppMessages.mediaDownloadStatus,
      mediaGroupId: menaWhatsAppMessages.mediaGroupId,
      mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
      // Selected because this is a DISTINCT query and PostgreSQL requires every
      // ORDER BY expression to appear in the select list. The column is part of
      // the order, not of what the caller reads from the row.
      mediaGroupIndex: menaWhatsAppMessages.mediaGroupIndex,
    })
    .from(menaWhatsAppMessages)
    .innerJoin(
      menaWhatsAppGroups,
      and(
        eq(menaWhatsAppGroups.id, menaWhatsAppMessages.groupId),
        eq(menaWhatsAppGroups.workspaceId, workspaceId),
        eq(menaWhatsAppGroups.instanceName, menaWhatsAppMessages.instanceName),
      ),
    )
    .innerJoin(
      menaWhatsAppGroupSelections,
      and(
        eq(menaWhatsAppGroupSelections.workspaceId, workspaceId),
        eq(
          menaWhatsAppGroupSelections.instanceName,
          menaWhatsAppMessages.instanceName,
        ),
        or(
          eq(menaWhatsAppGroupSelections.groupId, menaWhatsAppMessages.groupId),
          eq(
            menaWhatsAppGroupSelections.groupId,
            menaWhatsAppGroups.parentGroupId,
          ),
        ),
        eq(menaWhatsAppGroupSelections.selected, true),
        ...(intent === "automatic"
          ? [eq(menaWhatsAppGroupSelections.productAutoExtract, true)]
          : []),
      ),
    )
    .where(
      and(
        eq(menaWhatsAppMessages.workspaceId, workspaceId),
        ...(targetIds ? [inArray(menaWhatsAppMessages.id, targetIds)] : []),
        eq(menaWhatsAppMessages.messageStatus, "received"),
        ...(intent === "automatic" ? [ne(menaWhatsAppMessages.source, "archive")] : []),
        ...(targetedManual
          ? []
          : [
              or(
                sql`length(trim(coalesce(${menaWhatsAppMessages.textBody}, ''))) > 0`,
                sql`length(trim(coalesce(${menaWhatsAppMessages.caption}, ''))) > 0`,
                // A photo with nothing written on it is worth queueing only when
                // something downstream can read it. With vision extraction off, such a
                // job could only finish as `PRODUCT_TEXT_REQUIRED`; with it on, refusing
                // the message would mean the stored image is never looked at by anything.
                // `media_available` also covers a `failed` download, which is the point:
                // queueing the message is what resets its media and hands the download
                // worker a fresh set of attempts.
                ...(eligibility.admitMediaOnlyMessages
                  ? [eq(menaWhatsAppMessages.mediaAvailable, true)]
                  : []),
              ),
            ]),
        ...(targetedManual
          ? []
          : [
              notExists(
                db
                  .select({ messageId: productExtractionSources.messageId })
                  .from(productExtractionSources)
                  .where(
                    and(
                      eq(productExtractionSources.workspaceId, workspaceId),
                      eq(
                        productExtractionSources.messageId,
                        menaWhatsAppMessages.id,
                      ),
                    ),
                  ),
              ),
            ]),
        // The timer only ever looks at messages nobody has queued yet, so it
        // cannot revive a settled job or keep re-selecting the same oldest page.
        // Bulk manual queueing excludes jobs that are already active or finished
        // cleanly (retaining only failed / NEEDS_TEXT jobs for revival) so
        // `limit(200)` advances through the backlog instead of re-reading the
        // same oldest 200 already-queued rows.
        ...(settledJobs.excludeMessagesWithJobs
          ? [
              notExists(
                db
                  .select({
                    messageId: whatsappProductExtractionJobs.messageId,
                  })
                  .from(whatsappProductExtractionJobs)
                  .where(
                    and(
                      eq(
                        whatsappProductExtractionJobs.workspaceId,
                        workspaceId,
                      ),
                      eq(
                        whatsappProductExtractionJobs.messageId,
                        menaWhatsAppMessages.id,
                      ),
                    ),
                  ),
              ),
            ]
          : !targetedManual
            ? [
                notExists(
                  db
                    .select({
                      messageId: whatsappProductExtractionJobs.messageId,
                    })
                    .from(whatsappProductExtractionJobs)
                    .where(
                      and(
                        eq(
                          whatsappProductExtractionJobs.workspaceId,
                          workspaceId,
                        ),
                        eq(
                          whatsappProductExtractionJobs.messageId,
                          menaWhatsAppMessages.id,
                        ),
                        or(
                          inArray(whatsappProductExtractionJobs.status, [
                            "pending",
                            "processing",
                            "waiting_media",
                            "waiting_association",
                          ]),
                          and(
                            eq(
                              whatsappProductExtractionJobs.status,
                              "complete",
                            ),
                            sql`${whatsappProductExtractionJobs.lastError} is distinct from 'PRODUCT_TEXT_REQUIRED'`,
                          ),
                        ),
                      ),
                    ),
                ),
              ]
            : []),
      ),
    )
    // A timestamp alone is not an order: several messages of one album share the
    // same second, and PostgreSQL is free to return them in any order it finds
    // convenient — so the same bundle could be numbered differently on every
    // re-read. The album index is the provider's own statement about which photo
    // came first; the primary key is the fallback when it is absent (a plain
    // photo, or a provider that sent no index). Together they make the reading
    // reproducible, which is what a version number is supposed to mean.
    .orderBy(
      asc(menaWhatsAppMessages.messageTimestamp),
      asc(menaWhatsAppMessages.mediaGroupIndex),
      asc(menaWhatsAppMessages.id),
    )
    .limit(200);
  if (batch && messages.length !== new Set(targetIds).size) {
    throw new Error("WHATSAPP_ASSOCIATED_MESSAGE_UNAVAILABLE");
  }
  const eligibleMessages = targetedManual
    ? messages
    : messages.filter((message) => !isEmptyWhatsAppAlbumContainer(message));
  if (eligibleMessages.length === 0) return 0;

  if (targetedManual && targetIds) {
    const groups = await resolveWhatsAppExtractionBatch(
      targetIds,
      (id) => resolveProductGroup(workspaceId, id),
      GROUP_REOPEN_MEMBER_LIMIT,
    );
    const messagesById = new Map(messages.map((item) => [item.id, item]));
    // Never enqueue an orphan empty provider album container (0 children, no
    // text, no media) — it has nothing readable and would only record a noisy
    // PRODUCT_TEXT_REQUIRED job. A container that actually has album siblings
    // resolves with `members.length > 1` and passes through normally.
    const actionableGroups = groups.filter((members) => {
      if (members.length !== 1) return true;
      const single = messagesById.get(members[0]);
      return !single || !isEmptyWhatsAppAlbumContainer(single);
    });
    if (actionableGroups.length === 0) return 0;
    const results = await requestWhatsAppProductGroupsReview(
      workspaceId,
      actionableGroups,
    );
    onResolvedGroups?.(
      actionableGroups.map(
        (members) => targetIds.find((id) => members.includes(id)) ?? members[0],
      ),
    );
    return results.reduce(
      (count, result) =>
        count + result.reopened + result.deferred + result.created,
      0,
    );
  }
  // Legacy bulk and automatic paths keep their existing per-message reset.
  const resettable = eligibleMessages
    .filter((message) => shouldResetMediaForRequeue(message))
    .map((message) => message.id);
  if (resettable.length > 0)
    await resetFailedWhatsAppMedia(workspaceId, resettable);
  const now = new Date();
  const settleMs = resolveProductBundleSettleMs();
  const albumSettleMs = resolveWhatsAppAlbumSettleMs();
  const inserted = await db
    .insert(whatsappProductExtractionJobs)
    .values(
      eligibleMessages.map((message) =>
        buildInitialWhatsAppProductExtractionJobValues({
          ownerId: message.ownerId,
          workspaceId,
          messageId: message.id,
          intent,
          now,
          messageTimestamp: message.messageTimestamp,
          hasText: Boolean(message.textBody?.trim() || message.caption?.trim()),
          mediaAvailable: Boolean(message.mediaAvailable),
          mediaGroupId: message.mediaGroupId,
          mediaGroupSource: message.mediaGroupSource,
          settleMs,
          albumSettleMs,
        }),
      ),
    )
    .onConflictDoNothing()
    .returning({ id: whatsappProductExtractionJobs.id });
  let revivedCount = 0;
  if (settledJobs.reviveSettledJobs) {
    // Pressing «استخراج المنتجات» again means "try these once more", so a job
    // that failed — or that ended with no text to read — is put back in the
    // queue with its attempts reset. The timer never reaches this branch.
    const revived = await db
      .update(whatsappProductExtractionJobs)
      .set({
        status: "pending",
        stage: "received",
        attempts: 0,
        lastError: null,
        nextRunAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
          or(
            eq(whatsappProductExtractionJobs.status, "failed"),
            and(
              eq(whatsappProductExtractionJobs.status, "complete"),
              eq(
                whatsappProductExtractionJobs.lastError,
                "PRODUCT_TEXT_REQUIRED",
              ),
            ),
          ),
          inArray(
            whatsappProductExtractionJobs.messageId,
            eligibleMessages.map((message) => message.id),
          ),
        ),
      )
      .returning({ id: whatsappProductExtractionJobs.id });
    revivedCount = revived.length;
  }
  return inserted.length + revivedCount;
}

async function hasUnresolvedAssociation(
  message: {
    id: string;
    workspaceId: string;
    instanceName: string;
    groupId: string | null;
    remoteMessageId: string;
    replyToRemoteId: string | null;
    messageTimestamp: Date | null;
    createdAt: Date;
  },
  confirmedMembers: ReadonlySet<string>,
): Promise<boolean> {
  if (!message.groupId) return false;
  const rows = await loadAssociationContextRows(
    message,
    WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS,
  );
  const suggestions = findWhatsAppProductBundleSuggestions(rows);
  const candidates = selectAutoAcceptableProductBundleSuggestions(
    suggestions,
  ).concat([...suggestions.values()].flat().filter(item => item.reason === WHATSAPP_BUNDLE_REASON.reply && item.evidence?.autoAcceptable === false)).filter(
    (suggestion) =>
      suggestion.sourceMessageId === message.id ||
      suggestion.candidateMessageId === message.id,
  );
  if (candidates.length === 0) return false;
  const decisions = await getWhatsAppContentAssociationDecisions({
    workspaceId: message.workspaceId,
    instanceName: message.instanceName,
    groupId: message.groupId,
  });
  const edges = [...decisions].map(([pair, decision]) => {
    const [leftMessageId, rightMessageId] = pair.split("\u0000");
    return { leftMessageId, rightMessageId, decision };
  });
  return candidates.some((candidate) => {
    if (
      confirmedMembers.has(candidate.sourceMessageId) &&
      confirmedMembers.has(candidate.candidateMessageId)
    )
      return false;
    if (
      decisions.has(
        whatsappAssociationPairKey(
          candidate.sourceMessageId,
          candidate.candidateMessageId,
        ),
      )
    )
      return false;
    const outsideId = confirmedMembers.has(candidate.sourceMessageId)
      ? candidate.candidateMessageId
      : candidate.sourceMessageId;
    const outside = connectedWhatsAppMessageIds(outsideId, edges);
    // An earlier explicit rejection across components prevents automatic
    // linking. Do not wait forever for a decision the auto-linker cannot make.
    return ![...confirmedMembers].some((id) =>
      outside.some(
        (other) =>
          decisions.get(whatsappAssociationPairKey(id, other)) === "rejected",
      ),
    );
  });
}

async function releaseSupersededGeneration(
  job: typeof whatsappProductExtractionJobs.$inferSelect,
): Promise<void> {
  // Only the original owner may hand its newer request back to the queue.
  // A reclaimed job has a different token and is already another worker's job.
  await db
    .update(whatsappProductExtractionJobs)
    .set({
      status: "pending",
      stage: "received",
      claimToken: null,
      attempts: 0,
      lastError: null,
      nextRunAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        whatsappProductJobClaimCondition(job),
        eq(whatsappProductExtractionJobs.status, "processing"),
        ne(
          whatsappProductExtractionJobs.requestGeneration,
          job.requestGeneration,
        ),
      ),
    );
}

async function updateJob(
  job: typeof whatsappProductExtractionJobs.$inferSelect,
  updates: Omit<
    Partial<typeof whatsappProductExtractionJobs.$inferInsert>,
    "attempts"
  > & {
    /** A number, or SQL when the attempt counter has to be given back. */
    attempts?: number | SQL;
    /**
     * The event to write beside this transition. A conclusion that is not
     * reported is a conclusion nobody can count afterwards, which is why the
     * six re-extractions that died on a CHECK constraint looked identical to a
     * job that never ran.
     */
    event?: {
      event: string;
      suggestionId?: string | null;
      context?: Record<string, unknown>;
    };
  },
): Promise<boolean> {
  const { event, ...columns } = updates;
  const reason = columns.reasonCode;
  if (requiresReasonForTransition(columns)) {
    // Every terminal state names its reason, so an unlabelled conclusion is a
    // bug in the caller and is reported as one instead of being stored as a
    // silent `complete`.
    columns.reasonCode = extractionReasonFor({
      status: String(columns.status ?? job.status),
      reason,
    });
  }
  const changed = await db
    .update(whatsappProductExtractionJobs)
    .set({
      ...columns,
      ...(columns.status && columns.status !== "processing"
        ? { claimToken: null }
        : {}),
      updatedAt: new Date(),
    })
    .where(
      and(
        whatsappProductJobClaimCondition(job),
        eq(
          whatsappProductExtractionJobs.requestGeneration,
          job.requestGeneration,
        ),
      ),
    )
    .returning({ id: whatsappProductExtractionJobs.id });
  if (changed.length === 0) {
    await releaseSupersededGeneration(job);
    return false;
  }
  if (event) {
    await recordExtractionEvent({
      workspaceId: job.workspaceId,
      event: event.event,
      jobId: job.id,
      suggestionId: event.suggestionId ?? null,
      context: { messageId: job.messageId, ...event.context },
    });
  }
  return true;
}

/** Suggestions examined per relink pass; ordered, so none is starved. */
const RELINK_SUGGESTION_BATCH = 100;

/**
 * The pace at which a job waiting on a download looks again. The media and
 * extraction queues both run every 60 seconds, so anything longer is dead time
 * added to a merchant's offer for no protection.
 */
const PRODUCT_MEDIA_WAIT_INTERVAL_MS = 60_000;

/**
 * What a product group already has stored, so a group is read once per version
 * instead of once per message.
 *
 * This replaces the guard that let a job finish as `complete` because *its own*
 * message already had a source row at `v1`. A group is one offer, so the unit of
 * coverage is the whole group: a caption that arrives after its photos were
 * stored must re-read the group together, or the price is written nowhere and the
 * merchant has to notice that themselves — which is what happened to the two
 * price-bearing messages that vanished behind a silent `complete`.
 */
/**
 * What a group has already produced.
 *
 * A group's history is looked up two ways on purpose. The `group_key` is the
 * cheap and stable one, but the identity of a group *changes* when a late
 * association is accepted: three photos read as an album become a bundle the
 * moment their caption arrives, and the rows written under the album key would
 * otherwise be invisible — re-extraction would file a second open card next to
 * the first, which is the duplicate we set out to remove. So the messages
 * themselves are the fallback: whatever covered any member of the group belongs
 * to this group's chain, including a single-message reading from before the
 * bundle existed.
 */
async function extractionGroupCoverage(input: {
  workspaceId: string;
  groupKey: string;
  messageIds: readonly string[];
  /** Inside a write, the same read has to come from the writer's transaction. */
  transaction?: Pick<typeof db, "select">;
}): Promise<{
  coveredMessageIds: string[];
  suggestions: Array<{
    id: string;
    groupKey: string | null;
    version: number;
    itemIndex: number;
    rulesetVersion: string;
    productId: string | null;
    extractionInputHash: string | null;
    extractedData: Record<string, unknown>;
    status: (typeof productExtractionSuggestions.$inferSelect)["status"];
    classification: (typeof productExtractionSuggestions.$inferSelect)["classification"];
  }>;
}> {
  const reader = input.transaction ?? db;
  const fields = {
    id: productExtractionSuggestions.id,
    groupKey: productExtractionSuggestions.groupKey,
    version: productExtractionSuggestions.version,
    itemIndex: productExtractionSuggestions.itemIndex,
    rulesetVersion: productExtractionSuggestions.rulesetVersion,
    productId: productExtractionSuggestions.productId,
    extractionInputHash: productExtractionSuggestions.extractionInputHash,
    extractedData: productExtractionSuggestions.extractedData,
    status: productExtractionSuggestions.status,
    classification: productExtractionSuggestions.classification,
  };
  // Flat queries rather than a join: the group's rows come from the index on
  // `(workspace, group_key)`, the links from the indexes on `message_id` and
  // `suggestion_id`.
  const [byKey, byMessages] = await Promise.all([
    reader
      .select(fields)
      .from(productExtractionSuggestions)
      .where(
        and(
          eq(productExtractionSuggestions.workspaceId, input.workspaceId),
          eq(productExtractionSuggestions.groupKey, input.groupKey),
        ),
      ),
    input.messageIds.length > 0
      ? reader
          .select({
            messageId: productExtractionSources.messageId,
            suggestionId: productExtractionSources.suggestionId,
          })
          .from(productExtractionSources)
          .where(
            and(
              eq(productExtractionSources.workspaceId, input.workspaceId),
              inArray(productExtractionSources.messageId, [
                ...input.messageIds,
              ]),
            ),
          )
      : Promise.resolve([]),
  ]);
  const ids = new Set(byKey.map((row) => row.id));
  const borrowedIds = [
    ...new Set(
      byMessages
        .map((row) => row.suggestionId)
        .filter((id): id is string => Boolean(id) && !ids.has(id as string)),
    ),
  ];
  const borrowed =
    borrowedIds.length > 0
      ? await reader
          .select(fields)
          .from(productExtractionSuggestions)
          .where(
            and(
              eq(productExtractionSuggestions.workspaceId, input.workspaceId),
              inArray(productExtractionSuggestions.id, borrowedIds),
            ),
          )
      : [];
  const suggestions = [...byKey, ...borrowed];
  if (suggestions.length === 0)
    return { coveredMessageIds: [], suggestions: [] };
  const sourceRows = await reader
    .select({
      messageId: productExtractionSources.messageId,
      suggestionId: productExtractionSources.suggestionId,
    })
    .from(productExtractionSources)
    .where(
      and(
        eq(productExtractionSources.workspaceId, input.workspaceId),
        inArray(
          productExtractionSources.suggestionId,
          suggestions.map((row) => row.id),
        ),
      ),
    );
  return {
    coveredMessageIds: [...new Set(sourceRows.map((row) => row.messageId))],
    suggestions,
  };
}

/** Multiple live, independently keyed histories require an explicit resolution. */
function hasConflictingBundleHistories(
  suggestions: readonly { groupKey: string | null; status: string }[],
): boolean {
  const keys = new Set(
    suggestions
      .filter(
        (row) =>
          row.status !== "superseded" &&
          row.status !== "dismissed" &&
          row.groupKey,
      )
      .map((row) => row.groupKey),
  );
  return keys.size > 1;
}

/** Keep an existing source-specific album key; never silently merge two histories. */
async function resolveAlbumExtractionKey(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
  mediaGroupId: string;
  reader?: Pick<typeof db, "select">;
}): Promise<string | null> {
  const scope = {
    workspaceId: input.workspaceId,
    instanceName: input.instanceName,
    groupId: input.groupId,
  };
  const keys = WHATSAPP_MEDIA_GROUP_SOURCES.map((source) =>
    whatsappProductExtractionGroupKey(scope, {
      mediaGroupId: `${input.mediaGroupId}:${source}`,
      messageId: "",
    }),
  );
  const rows = await (input.reader ?? db)
    .select({ groupKey: productExtractionSuggestions.groupKey })
    .from(productExtractionSuggestions)
    .where(
      and(
        eq(productExtractionSuggestions.workspaceId, input.workspaceId),
        inArray(productExtractionSuggestions.groupKey, keys),
      ),
    );
  const existing = new Set(rows.map((row) => row.groupKey));
  if (existing.size > 1) return null;
  return existing.values().next().value ?? keys[0];
}

/**
 * Stores the answers a rejected extraction produced on the job row, when the
 * extractor had any to give.
 */
async function recordRejectedExtractionResponses(
  job: typeof whatsappProductExtractionJobs.$inferSelect,
  error: unknown,
): Promise<void> {
  const rejected = (error as { rejectedResponses?: unknown } | null)
    ?.rejectedResponses;
  if (!Array.isArray(rejected) || rejected.length === 0) return;
  try {
    await db
      .update(whatsappProductExtractionJobs)
      .set({
        rawExtractionResponse: {
          rejected: rejected.filter(
            (item): item is string => typeof item === "string",
          ),
        },
        updatedAt: new Date(),
      })
      .where(
        and(
          whatsappProductJobClaimCondition(job),
          eq(
            whatsappProductExtractionJobs.requestGeneration,
            job.requestGeneration,
          ),
        ),
      );
  } catch (writeError) {
    // Diagnosing a failure must never become one: the original error still
    // travels, and this is logged as the side note it is.
    logger.warn(
      {
        workspaceId: job.workspaceId,
        jobId: job.id,
        reason:
          writeError instanceof Error
            ? writeError.message
            : "PRODUCT_EXTRACTION_RAW_RESPONSE_UNSTORED",
      },
      "Could not store the rejected extraction response",
    );
  }
}

async function readStoredVisionObject(locator: {
  provider: "supabase" | "local";
  locator: string;
}): Promise<Buffer> {
  return locator.provider === "supabase"
    ? readMediaObject(locator.locator)
    : readFile(locator.locator);
}

/**
 * The images of a group, read for the same call that reads its text.
 *
 * Reports what was available as well as what was used: a suggestion written from
 * two of thirteen photos has to be able to say so, or a reviewer cannot tell
 * «the photos had nothing to read» from «we never opened them».
 */
async function collectStoredVisionImages(
  workspaceId: string,
  sources: readonly ProductExtractionSource[],
): Promise<{
  images: AiImage[];
  /** One message id per image, in the same order, including repeated ids. */
  sourceIds: string[];
  mediaIds: string[];
  sent: number;
  stored: number;
  used: number;
  pending: number;
}> {
  const empty = {
    images: [] as AiImage[],
    sourceIds: [] as string[],
    mediaIds: [] as string[],
    sent: 0,
    stored: 0,
    used: 0,
    pending: 0,
  };
  // Vision stays opt-in: it spends AI quota on messages that previously cost
  // nothing. With it off the counts stay zero, which the media state reports as
  // `not_applicable` rather than as a loss.
  if (!visionProductExtractionEnabled()) return empty;
  const rows = await db
    .select({
      id: menaWhatsAppMessageMedia.id,
      messageId: menaWhatsAppMessageMedia.messageId,
      mediaType: menaWhatsAppMessageMedia.mediaType,
      mimeType: menaWhatsAppMessageMedia.mimeType,
      sizeBytes: menaWhatsAppMessageMedia.sizeBytes,
      downloadStatus: menaWhatsAppMessageMedia.downloadStatus,
      storageProvider: menaWhatsAppMessageMedia.storageProvider,
      storageKey: menaWhatsAppMessageMedia.storageKey,
      storagePath: menaWhatsAppMessageMedia.storagePath,
      mediaIndex: menaWhatsAppMessageMedia.mediaIndex,
    })
    .from(menaWhatsAppMessageMedia)
    .where(
      and(
        eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
        inArray(
          menaWhatsAppMessageMedia.messageId,
          sources.map((source) => source.id),
        ),
      ),
    )
    .orderBy(
      asc(menaWhatsAppMessageMedia.messageId),
      asc(menaWhatsAppMessageMedia.mediaIndex),
    );
  const visualRows = rows.filter((row) => {
    const type = row.mediaType?.toLowerCase() ?? "";
    const mime = row.mimeType?.toLowerCase() ?? "";
    return type === "image" || mime.startsWith("image/");
  });
  const storedRows = visualRows.filter(
    (row) => row.downloadStatus === "stored",
  );
  const pending = visualRows.filter(
    (row) => row.downloadStatus !== "stored" && row.downloadStatus !== "failed",
  ).length;
  if (storedRows.length === 0) {
    return { ...empty, sent: visualRows.length, pending };
  }
  const images: AiImage[] = [];
  const sourceIds: string[] = [];
  const mediaIds: string[] = [];
  for (const row of selectVisionMedia(storedRows)) {
    // An image that cannot be traced to a message cannot be quoted either, so it
    // is not sent: every fact of the reading has to name a source.
    if (!row.messageId) continue;
    try {
      const buffer = await readStoredVisionMedia(row, readStoredVisionObject);
      images.push(await prepareVisionImage(buffer, row.mimeType));
      sourceIds.push(row.messageId);
      mediaIds.push(row.id);
    } catch (error) {
      logger.warn(
        {
          workspaceId,
          mediaId: row.id,
          reason:
            error instanceof Error
              ? error.message
              : "PRODUCT_VISION_MEDIA_FAILED",
        },
        "Skipping image for product extraction",
      );
    }
  }
  return {
    images,
    sourceIds,
    mediaIds,
    sent: visualRows.length,
    stored: storedRows.length,
    used: images.length,
    pending,
  };
}

/**
 * The workspace's business country, used only to settle an ambiguous currency
 * word («45 ريال»). A missing or unknown country leaves extraction exactly as
 * strict as it was, so this lookup is allowed to fail quietly.
 */
async function workspaceExtractionContext(
  workspaceId: string,
): Promise<ProductExtractionContext> {
  try {
    const [workspace] = await db
      .select({ country: workspaces.country })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    return { workspaceCountry: workspace?.country ?? null };
  } catch (error) {
    logger.warn(
      { workspaceId, error },
      "PRODUCT_EXTRACTION_WORKSPACE_COUNTRY_UNAVAILABLE",
    );
    return { workspaceCountry: null };
  }
}

export async function processProductExtractionJob(
  job: typeof whatsappProductExtractionJobs.$inferSelect,
): Promise<void> {
  const [message] = await db
    .select()
    .from(menaWhatsAppMessages)
    .where(
      and(
        eq(menaWhatsAppMessages.id, job.messageId),
        eq(menaWhatsAppMessages.workspaceId, job.workspaceId),
      ),
    )
    .limit(1);
  if (!message || message.messageStatus !== "received") {
    // A deleted or withdrawn message has nothing to read. Naming that in the
    // reason column is what lets the review screen say «هذه الرسالة لم تعد
    // متوفرة» instead of showing an offer that will never arrive.
    await updateJob(job, {
      status: "complete",
      stage: "persistence",
      reasonCode: "SKIPPED_MESSAGE_UNRECEIVABLE",
      lastError: null,
    });
    return;
  }

  // An orphaned album photo: the message arrived inside a protocol album
  // association whose parent key was missing, so it belongs to no album this
  // system can name. The sync path already refuses to invent one (it stores the
  // type `albumMediaUnresolved` and leaves `mediaGroupId` null); this is the other
  // half — a merchant-visible reason instead of a value no screen ever read. Once
  // here, no grouping can reach it: every album path filters on a confirmed
  // source, so the job would otherwise end as an unremarkable `RECORDED` (or an
  // offer built from a photo that has no product around it).
  if (message.messageType === "albumMediaUnresolved") {
    await updateJob(job, {
      status: "complete",
      stage: "association",
      reasonCode: "SKIPPED_ALBUM_MEDIA_ORPHANED",
      lastError: null,
    });
    return;
  }

  const group = await resolveProductGroup(job.workspaceId, message.id);
  if (group?.conflict) {
    await updateJob(job, {
      status: "waiting_association",
      stage: "association",
      reasonCode: "WAITING_ASSOCIATION",
      lastError: "WHATSAPP_CONTENT_ASSOCIATION_ALBUM_CONFLICT",
      nextRunAt: new Date(Date.now() + 60 * 60_000),
      attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
      event: { event: extractionEventForReason("WAITING_ASSOCIATION") },
    });
    return;
  }
  const confirmedBundle = group?.bundleId
    ? { id: group.bundleId, messageIds: group.memberIds }
    : null;
  const sourceMessageIds = group?.memberIds ?? [message.id];
  const sourceMessages = await db
    .select()
    .from(menaWhatsAppMessages)
    .where(
      and(
        eq(menaWhatsAppMessages.workspaceId, job.workspaceId),
        inArray(menaWhatsAppMessages.id, sourceMessageIds),
      ),
    )
    // Same reasoning as the batch query above: ties are the normal case inside
    // one album, so the order must not depend on the planner.
    .orderBy(
      asc(menaWhatsAppMessages.messageTimestamp),
      asc(menaWhatsAppMessages.mediaGroupIndex),
      asc(menaWhatsAppMessages.id),
    );
  if (sourceMessages.length > 1 || sourceMessages.some(row => row.mediaAvailable && (row.caption || row.textBody))) {
    const categories = await storedPhotoEvidence(db, job.workspaceId, sourceMessageIds);
    const issue = bundleConflict(sourceMessages, categories, false);
    if (issue) {
      await updateJob(job, {
        status: "waiting_association", stage: "association", reasonCode: "WAITING_ASSOCIATION",
        lastError: `WHATSAPP_BUNDLE_${issue.toUpperCase()}`,
        nextRunAt: new Date(Date.now() + 60 * 60_000),
        attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
        event: { event: extractionEventForReason("WAITING_ASSOCIATION") },
      });
      return;
    }
  }
  // A live album may gain a read-only archive sibling. Never send that
  // sibling as implicit context until the merchant has queued it explicitly.
  const archived = sourceMessages.filter(m => m.source === "archive").map(m => m.id);
  if (archived.length) {
    const queued = await db.select({id: whatsappProductExtractionJobs.messageId})
      .from(whatsappProductExtractionJobs).where(and(
        eq(whatsappProductExtractionJobs.workspaceId, job.workspaceId),
        inArray(whatsappProductExtractionJobs.messageId, archived),
      ));
    if (queued.length < archived.length) {
      await updateJob(job, {
        status: "waiting_association", stage: "association", reasonCode: "WAITING_ASSOCIATION",
        lastError: "ARCHIVE_REQUIRES_MANUAL_REVIEW", nextRunAt: new Date(Date.now() + 60 * 60_000),
        attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
      });
      return;
    }
  }
  // What this reading will actually consume, fingerprinted per message. A
  // member whose words changed since the last reading is a new input even if
  // the message id is the same — the offer must be read again, not skipped
  // behind a silent `complete`.
  const currentContentFingerprints = contentFingerprintForMessages(
    sourceMessages.map((item) => ({ id: item.id, text: messageText(item) })),
  );
  if (sourceMessages.length !== sourceMessageIds.length) {
    await updateJob(job, {
      status: "failed",
      stage: "association",
      reasonCode: "FAILED_ASSOCIATED_MESSAGE_UNAVAILABLE",
      lastError: "WHATSAPP_ASSOCIATED_MESSAGE_UNAVAILABLE",
      event: {
        event: extractionEventForReason(
          "FAILED_ASSOCIATED_MESSAGE_UNAVAILABLE",
        ),
      },
    });
    return;
  }

  // Include media identity/status and the vision setting in future coverage
  // comparisons. Do not re-read historical rows solely because they predate it.
  const mediaSnapshot = await db
    .select({
      id: menaWhatsAppMessageMedia.id,
      messageId: menaWhatsAppMessageMedia.messageId,
      mediaIndex: menaWhatsAppMessageMedia.mediaIndex,
      mediaType: menaWhatsAppMessageMedia.mediaType,
      mimeType: menaWhatsAppMessageMedia.mimeType,
      downloadStatus: menaWhatsAppMessageMedia.downloadStatus,
      sha256: menaWhatsAppMessageMedia.sha256,
      sizeBytes: menaWhatsAppMessageMedia.sizeBytes,
      storageProvider: menaWhatsAppMessageMedia.storageProvider,
      storageKey: menaWhatsAppMessageMedia.storageKey,
      storagePath: menaWhatsAppMessageMedia.storagePath,
    })
    .from(menaWhatsAppMessageMedia)
    .where(
      and(
        eq(menaWhatsAppMessageMedia.workspaceId, job.workspaceId),
        inArray(menaWhatsAppMessageMedia.messageId, sourceMessageIds),
      ),
    );
  const currentMediaFingerprint = mediaSnapshotFingerprint(
    mediaSnapshot,
    visionProductExtractionEnabled(),
  );

  // A job can be carried by any member, so check replies touching every member
  // of the confirmed group before paying for a reading.
  const confirmedMembers = new Set(sourceMessageIds);
  // A manual group never generates review candidates. Do not park a job
  // waiting for a decision the merchant cannot see. Parent opt-outs win too.
  const [manualLinking] = message.groupId
    ? await db
        .select({ id: menaWhatsAppGroupSelections.id })
        .from(menaWhatsAppGroupSelections)
        .innerJoin(
          menaWhatsAppGroups,
          and(
            eq(menaWhatsAppGroups.id, message.groupId),
            eq(menaWhatsAppGroups.workspaceId, job.workspaceId),
            eq(menaWhatsAppGroups.instanceName, message.instanceName),
            or(
              eq(menaWhatsAppGroupSelections.groupId, menaWhatsAppGroups.id),
              eq(
                menaWhatsAppGroupSelections.groupId,
                menaWhatsAppGroups.parentGroupId,
              ),
            ),
          ),
        )
        .where(
          and(
            eq(menaWhatsAppGroupSelections.workspaceId, job.workspaceId),
            eq(menaWhatsAppGroupSelections.instanceName, message.instanceName),
            eq(menaWhatsAppGroupSelections.selected, true),
            eq(menaWhatsAppGroupSelections.linkAutomation, "manual"),
          ),
        )
        .limit(1)
    : [];
  for (const sourceMessage of manualLinking ? [] : sourceMessages) {
    if (!(await hasUnresolvedAssociation(sourceMessage, confirmedMembers)))
      continue;
    await updateJob(job, {
      status: "waiting_association",
      stage: "association",
      reasonCode: "WAITING_ASSOCIATION",
      lastError: "WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW",
      nextRunAt: new Date(Date.now() + 60 * 60_000),
      attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
      event: { event: extractionEventForReason("WAITING_ASSOCIATION") },
    });
    return;
  }

  // One product group, one reading of it. The identity is the album or the
  // accepted bundle — never the message that happens to carry the job — so a
  // group that gains a message re-reads itself instead of filing a second card
  // for the same offer, and the version chain has something to attach to.
  const albumScope =
    !confirmedBundle &&
    message.groupId &&
    message.mediaGroupId &&
    isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)
      ? {
          workspaceId: job.workspaceId,
          instanceName: message.instanceName,
          groupId: message.groupId,
          mediaGroupId: message.mediaGroupId,
        }
      : null;
  const groupKey = albumScope
    ? await resolveAlbumExtractionKey(albumScope)
    : whatsappProductExtractionGroupKey(
        {
          workspaceId: job.workspaceId,
          instanceName: message.instanceName,
          groupId: message.groupId ?? "",
        },
        {
          bundleId: confirmedBundle?.id ?? null,
          // Retain legacy identity for unconfirmed markers until explicitly migrated.
          mediaGroupId: message.mediaGroupId
            ? `${message.mediaGroupId}:${message.mediaGroupSource ?? "none"}`
            : null,
          messageId: message.id,
        },
      );
  if (!groupKey) {
    await updateJob(job, {
      status: "waiting_association",
      stage: "association",
      reasonCode: "WAITING_ASSOCIATION",
      lastError: "WHATSAPP_ALBUM_HISTORY_CONFLICT",
      nextRunAt: new Date(Date.now() + 60 * 60_000),
      attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
      event: { event: extractionEventForReason("WAITING_ASSOCIATION") },
    });
    logger.warn(
      { workspaceId: job.workspaceId, messageId: job.messageId },
      "WHATSAPP_ALBUM_HISTORY_CONFLICT",
    );
    return;
  }
  const coverage = await extractionGroupCoverage({
    workspaceId: job.workspaceId,
    groupKey,
    messageIds: sourceMessages.map((item) => item.id),
  });
  // An accepted bundle may combine independently extracted histories. Do not
  // supersede unrelated review cards or choose a product's history implicitly.
  if (confirmedBundle && hasConflictingBundleHistories(coverage.suggestions)) {
    await updateJob(job, {
      status: "waiting_association",
      stage: "association",
      reasonCode: "WAITING_ASSOCIATION",
      lastError: "WHATSAPP_BUNDLE_HISTORY_CONFLICT",
      nextRunAt: new Date(Date.now() + 60 * 60_000),
      attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
      event: { event: extractionEventForReason("WAITING_ASSOCIATION") },
    });
    logger.warn(
      { workspaceId: job.workspaceId, messageId: job.messageId },
      "WHATSAPP_BUNDLE_HISTORY_CONFLICT",
    );
    return;
  }
  const priorGroupSuggestion = coverage.suggestions.reduce(
    (best, current) =>
      !best || current.version > best.version ? current : best,
    null as null | (typeof coverage.suggestions)[number],
  );
  // Evidence may cite only a subset of messages. For new readings use the
  // complete input snapshot; retain the historic fallback for legacy rows.
  const snapshot = analyzedMessageIds(priorGroupSuggestion?.extractedData);
  // A member whose text changed is not covered, even if the id was read
  // before: the fingerprint of what was read is on the row. Legacy readings
  // carry none and are not invalidated by missing data.
  const contentState = contentFingerprintState(
    priorGroupSuggestion,
    currentContentFingerprints,
  );
  const coveredMessageIds = snapshot ?? new Set(coverage.coveredMessageIds);
  const uncoveredMessages = sourceMessages.filter(
    (item) => !coveredMessageIds.has(item.id),
  );
  const sameMembership =
    uncoveredMessages.length === 0 &&
    (!snapshot || snapshot.size === sourceMessages.length) &&
    contentState.changed.length === 0 &&
    !mediaSnapshotChanged(
      priorGroupSuggestion?.extractedData,
      currentMediaFingerprint,
    );
  if (
    sameMembership &&
    priorGroupSuggestion &&
    priorGroupSuggestion.rulesetVersion === job.rulesetVersion
  ) {
    // Nothing new to read: every message of the group is already a source of a
    // suggestion at this version. Naming that is the point — the same test used
    // to end the job in silence, and a silent `complete` is what lost a caption
    // its price.
    await updateJob(job, {
      status: "complete",
      stage: "persistence",
      reasonCode: "SKIPPED_ALREADY_COVERED",
      lastError: null,
      event: {
        event: extractionEventForReason("SKIPPED_ALREADY_COVERED"),
        suggestionId: priorGroupSuggestion.id,
        context: { groupKey, version: priorGroupSuggestion.version },
      },
    });
    return;
  }
  // A new member may be a photo whose download is still pending. Do not call
  // it unreadable or complete the request before the media gate can park it.
  const groupGrew =
    uncoveredMessages.length > 0 && coverage.suggestions.length > 0;
  // Album siblings arrive as separate webhooks, often several seconds apart.
  // The first captioned photo is not a complete offer: wait until the album has
  // been quiet for a short window, even when its expected count is unknown.
  const isConfirmedAlbum = sourceMessages.some(
    (item) =>
      Boolean(item.mediaGroupId) &&
      isConfirmedWhatsAppMediaGroupSource(item.mediaGroupSource),
  );
  const jobCreatedAt =
    job.createdAt instanceof Date ? job.createdAt : new Date(job.createdAt);
  const latestAlbumActivity = sourceMessages.reduce((latest, item) => {
    const createdAt =
      item.createdAt instanceof Date
        ? item.createdAt
        : new Date(item.createdAt);
    return createdAt > latest ? createdAt : latest;
  }, jobCreatedAt);
  const latestAlbumActivityAt = Number.isFinite(latestAlbumActivity.getTime())
    ? latestAlbumActivity
    : new Date();
  const albumQuietGate = resolveAlbumArrivalQuietGate({
    isAlbum: isConfirmedAlbum,
    latestActivityAt: latestAlbumActivityAt,
    quietMs: resolveWhatsAppAlbumSettleMs(),
  });
  if (albumQuietGate.action === "wait") {
    await updateJob(job, {
      status: "waiting_media",
      stage: "media",
      reasonCode: "WAITING_MEDIA",
      lastError: albumQuietGate.reason,
      nextRunAt: albumQuietGate.nextRunAt,
      attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
      event: {
        event: "EXTRACTION_WAITING_MEDIA",
        context: {
          albumSettling: true,
          latestAlbumActivityAt: latestAlbumActivityAt.toISOString(),
          nextRunAt: albumQuietGate.nextRunAt.toISOString(),
        },
      },
    });
    return;
  }
  // Provider albums may arrive over several webhooks. Do not extract the first
  // visible member as if it were the whole album when the provider declared a
  // larger count; park the explicit request until its media rows arrive.
  const expectedAlbumMedia = Math.max(
    0,
    ...sourceMessages
      .filter((item) =>
        isConfirmedWhatsAppMediaGroupSource(item.mediaGroupSource),
      )
      .map((item) => group?.transferredIds?.includes(item.id) ? 0 :
        (item.mediaGroupExpectedCount ?? 0) - (item.mediaGroupId ? group?.excludedAlbumCounts?.[item.mediaGroupId] ?? 0 : 0)),
  );
  // The album's arrival state, kept for the reason code at the end of the run:
  // «complete» is evidence that every declared photo arrived; «sealed_partial»
  // is a deadline that expired on the ones that never did. The merchant's card
  // must never confuse the two.
  let albumCompletion: ProductExtractionAlbumCompletion =
    expectedAlbumMedia > 0 ? "unknown" : "not_an_album";
  let albumExpected = 0;
  let albumStored = 0;
  const albumMemberFailed = sourceMessages.some(
    (item) => item.mediaDownloadStatus === "failed",
  );
  // A member deleted upstream can never deliver its photo, so the declared count
  // is unreachable by construction. Without this the album would wait on a count
  // that cannot clear and be sealed by the deadline as if the sender had simply
  // gone quiet — blaming time for a deletion.
  const albumMemberDeleted = sourceMessages.some(
    (item) => item.messageStatus === "deleted",
  );
  if (expectedAlbumMedia > 0) {
    const mediaTimestamps = await db
      .select({ updatedAt: menaWhatsAppMessageMedia.updatedAt })
      .from(menaWhatsAppMessageMedia)
      .where(
        and(
          eq(menaWhatsAppMessageMedia.workspaceId, job.workspaceId),
          inArray(menaWhatsAppMessageMedia.messageId, sourceMessageIds),
        ),
      );
    // Recorded before the branch: an album whose photos all arrived must be
    // reported as `complete`, and a count of zero here would have made the
    // finished album look like one that never moved.
    albumExpected = expectedAlbumMedia;
    albumStored = mediaTimestamps.length;
    if (mediaTimestamps.length >= expectedAlbumMedia) {
      // Every declared photo is in storage. That is evidence, not a deadline, so
      // it outranks a deletion or a failed sibling: the album the merchant will
      // see is whole. (A deleted member that still counted toward `expected`
      // cannot reach here — its count can never be met — which is the point of
      // sealing it below instead of waiting.)
      albumCompletion = "complete";
    } else {
      const anythingPending = sourceMessages.some(
        (item) =>
          item.mediaAvailable &&
          item.mediaDownloadStatus !== "stored" &&
          item.mediaDownloadStatus !== "failed",
      );
      const latestActivity = mediaTimestamps.reduce((best, row) => {
        const touched = new Date(row.updatedAt);
        return touched > best ? touched : best;
      }, new Date(job.createdAt));
      // Seal the album when WhatsApp has said all it will say: no media row
      // for the bundle has been touched in ten minutes, and nothing is still
      // being downloaded. The merchant gets the partial offer instead of an
      // offer that never arrives.
      const idleMs = Date.now() - latestActivity.getTime();
      albumCompletion = describeWhatsAppAlbumCompletion(
        whatsAppAlbumEvidenceFrom({
          expectedAlbumMedia,
          storedMediaRows: mediaTimestamps.length,
          mediaPending: anythingPending,
          mediaFailed: albumMemberFailed,
          albumMemberDeleted,
          idleMs,
        }),
      );
      // Every state but `awaiting_media` ends the wait and lets the offer be read
      // from what arrived. The three are not interchangeable — a deadline means
      // the photos may still exist upstream, a deletion means the sender withdrew
      // one, and `unknown` means a download of ours failed — so each names its own
      // reason code and log. All three are worth a warning: each one produces a
      // merchant-visible offer that is known to be short of the declared count.
      // The opposite mistake is the expensive one: parking a job in
      // `waiting_media` for a photo that can never arrive leaves it there forever,
      // which is the failure these states exist to end.
      if (
        albumCompletion === "sealed_partial" ||
        albumCompletion === "sealed_member_deleted" ||
        albumCompletion === "unknown"
      ) {
        logger.warn(
          {
            workspaceId: job.workspaceId,
            jobId: job.id,
            messageIds: sourceMessageIds,
            expectedAlbumMedia,
            storedMediaRows: mediaTimestamps.length,
            albumMemberDeleted,
          },
          albumCompletion === "sealed_member_deleted"
            ? "PRODUCT_EXTRACTION_ALBUM_SEALED_MEMBER_DELETED"
            : albumCompletion === "unknown"
              ? "PRODUCT_EXTRACTION_ALBUM_SEALED_MEDIA_UNKNOWN"
              : "PRODUCT_EXTRACTION_ALBUM_SEALED_MEDIA_PARTIAL",
        );
      } else {
        await updateJob(job, {
          status: "waiting_media",
          stage: "media",
          reasonCode: "WAITING_MEDIA",
          lastError: "WHATSAPP_ALBUM_MEDIA_INCOMPLETE",
          nextRunAt: new Date(Date.now() + PRODUCT_MEDIA_WAIT_INTERVAL_MS),
          attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
        });
        return;
      }
    }
  }
  const mediaGate = decideWhatsAppMediaGate(
    sourceMessages.map((item) => ({
      id: item.id,
      hasText: messageText(item).length > 0,
      mediaAvailable: item.mediaAvailable,
      mediaDownloadStatus: item.mediaDownloadStatus,
    })),
  );
  if (mediaGate.outcome === "terminal") {
    const terminalReason: ExtractionReasonCode = "FAILED_MEDIA_UNRECOVERABLE";
    // Reached only when the bundle holds neither text nor a stored photo: the
    // download worker claims only messages whose `media_download_status` is
    // `pending`, and a retryable error keeps the row `pending` with a scheduled
    // attempt — so `failed` means the download gave up for good and nothing here
    // can ever be read. Parking the job in `waiting_media` for it would leave it
    // there forever: never resuming, never spending an attempt, never reaching a
    // state the merchant can see. Failing it is what makes it repairable —
    // re-running extraction resets the media and requeues the job.
    await updateJob(job, {
      status: "failed",
      stage: "media",
      reasonCode: terminalReason,
      lastError: mediaGate.reason,
      event: {
        event: extractionEventForReason(terminalReason),
        context: { messagesWithoutMedia: mediaGate.messageIds.length },
      },
    });
    logger.warn(
      {
        workspaceId: job.workspaceId,
        jobId: job.id,
        messageIds: mediaGate.messageIds,
      },
      "PRODUCT_EXTRACTION_MEDIA_TERMINALLY_FAILED",
    );
    return;
  }
  if (mediaGate.outcome === "waiting") {
    // An hour was how long this park lasted, which is longer than the media
    // worker's own cycle: a photo that landed two minutes later waited fifty-eight
    // more minutes for its offer to be read. The queue runs every 60 seconds, so
    // the wait is set to that pace. A download that gave up for good is *not*
    // waited on — the gate reports it as `failedMediaSkipped` and the bundle is
    // extracted from what exists, so this branch can only be reached while
    // something is genuinely still in flight.
    await updateJob(job, {
      status: "waiting_media",
      stage: "media",
      reasonCode: "WAITING_MEDIA",
      lastError: mediaGate.reason,
      nextRunAt: new Date(Date.now() + PRODUCT_MEDIA_WAIT_INTERVAL_MS),
      // The claim spent an attempt to answer "not yet"; give it back. The quota
      // path already refunds this way, and for the same reason: a job must not
      // exhaust its retries on something that is not its failure. Without it,
      // five minutes of slow photos would dead-letter a bundle whose only fault
      // was importing while the download queue was cold — and a dead job cannot
      // be woken by the photo finally landing.
      attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
    });
    await recordExtractionEvent({
      workspaceId: job.workspaceId,
      event: "EXTRACTION_WAITING_MEDIA",
      jobId: job.id,
      context: {
        messageId: job.messageId,
        // Siblings that already gave up: kept in the event so a reviewer can see
        // the offer will come back with fewer photos than the merchant sent.
        deadMediaSiblings: mediaGate.failedMessageIds.length,
      },
    });
    return;
  }
  if (mediaGate.failedMediaSkipped.length > 0) {
    // Something readable survived — the bundle's text, or a photo that did
    // arrive — so the offer is extracted and the product shows the missing
    // photo as a field to complete. Typical cause upstream: the message was
    // imported weeks after it was sent, and WhatsApp no longer serves media
    // that old, so those downloads can never succeed no matter how many
    // attempts they get.
    logger.warn(
      {
        workspaceId: job.workspaceId,
        jobId: job.id,
        skippedMessageIds: mediaGate.failedMediaSkipped,
      },
      "PRODUCT_EXTRACTION_PROCEEDING_WITHOUT_FAILED_MEDIA",
    );
  }
  // Prefer the merchant's ad when reading a new generation. Leave chronology
  // intact for conflict checks, timestamps and coverage fingerprints.
  const orderedSources = group?.primaryAdId ? [...sourceMessages].sort((a,b)=>
    Number(b.id===group.primaryAdId)-Number(a.id===group.primaryAdId)) : sourceMessages;
  const sources: ProductExtractionSource[] = orderedSources.map((item) => ({
    id: item.id,
    // One group identity for the whole bundle, so the model reads the caption
    // with its photos instead of each message as a case of one.
    groupId: `bundle:${confirmedBundle?.id ?? message.mediaGroupId ?? message.groupId ?? message.id}`,
    groupKey,
    messageTimestamp: item.messageTimestamp?.toISOString() ?? null,
    replyToMessageId: item.replyToRemoteId
      ? (sourceMessages.find(
          (source) => source.remoteMessageId === item.replyToRemoteId,
        )?.id ?? null)
      : null,
    text: messageText(item),
  }));
  const groupClaim = await claimWhatsAppProductGroupExtraction(
    job,
    sourceMessageIds,
  );
  if (groupClaim !== "acquired") {
    if (groupClaim === "lost") await releaseSupersededGeneration(job);
    return;
  }
  // A sibling may have finished after our first coverage read but before we won
  // the group claim. Re-read now: other siblings will yield to this claim.
  const freshCoverage = await extractionGroupCoverage({
    workspaceId: job.workspaceId,
    groupKey,
    messageIds: sourceMessageIds,
  });
  if (
    confirmedBundle &&
    hasConflictingBundleHistories(freshCoverage.suggestions)
  ) {
    await updateJob(job, {
      status: "waiting_association",
      stage: "association",
      reasonCode: "WAITING_ASSOCIATION",
      lastError: "WHATSAPP_BUNDLE_HISTORY_CONFLICT",
      nextRunAt: new Date(Date.now() + 60 * 60_000),
      attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
    });
    return;
  }
  const freshLatest = freshCoverage.suggestions.reduce(
    (best, current) =>
      !best || current.version > best.version ? current : best,
    null as null | (typeof freshCoverage.suggestions)[number],
  );
  const freshSnapshot = analyzedMessageIds(freshLatest?.extractedData);
  const freshMembers =
    freshSnapshot ?? new Set(freshCoverage.coveredMessageIds);
  const freshContent = contentFingerprintState(
    freshLatest,
    currentContentFingerprints,
  );
  if (
    freshLatest?.rulesetVersion === job.rulesetVersion &&
    sourceMessageIds.every((id) => freshMembers.has(id)) &&
    (!freshSnapshot || freshSnapshot.size === sourceMessageIds.length) &&
    freshContent.changed.length === 0 &&
    !mediaSnapshotChanged(freshLatest?.extractedData, currentMediaFingerprint)
  ) {
    await updateJob(job, {
      status: "complete",
      stage: "persistence",
      reasonCode: "SKIPPED_ALREADY_COVERED",
      lastError: null,
      event: {
        event: extractionEventForReason("SKIPPED_ALREADY_COVERED"),
        suggestionId: freshLatest.id,
        context: { groupKey, version: freshLatest.version },
      },
    });
    return;
  }
  const extractionContext = await workspaceExtractionContext(job.workspaceId);
  // Text and photos are one offer, so they are read by one call. Two calls were
  // the shape before: the second answer *replaced* the first, and the Massage
  // Gun message lost its name, its price («9500») and its description because
  // thirteen photos answered afterwards with only what is visible in pixels
  // («محرك قوي عالي السرعة», confidence 0.40, no price). A bundle that had text
  // was not allowed to see its images at all — a caption plus photos was read as
  // a caption.
  const visionImages = await collectStoredVisionImages(
    job.workspaceId,
    sources,
  );
  const visionUsed = visionImages.images.length > 0;
  const sourceMessageMetaById = new Map(
    sourceMessages.map((item) => [
      item.id,
      {
        id: item.id,
        textBody: item.textBody,
        caption: item.caption,
        mediaAvailable: item.mediaAvailable,
        mediaGroupId: item.mediaGroupId,
        mediaGroupSource: item.mediaGroupSource,
      },
    ]),
  );
  const foldedSources = prepareAlbumFoldedSources({
    sources,
    messageMetaById: sourceMessageMetaById,
    visionImageSourceIds: visionImages.sourceIds,
  });
  const aiSources =
    foldedSources.aiSources.length > 0 ? foldedSources.aiSources : sources;
  if (!aiSources.some((source) => source.text) && !visionUsed) {
    // Nothing readable: not a failure, but the merchant has to be told the
    // group carried no text and no picture anyone could open.
    await updateJob(job, {
      status: "complete",
      stage: "extraction",
      reasonCode: "NEEDS_TEXT",
      lastError: "PRODUCT_TEXT_REQUIRED",
      event: { event: extractionEventForReason("NEEDS_TEXT") },
    });
    return;
  }
  let extraction: Awaited<ReturnType<typeof extractWhatsAppProductCandidates>>;
  try {
    extraction = await extractWhatsAppProductCandidates(
      job.workspaceId,
      aiSources,
      {
        ...extractionContext,
        images: visionImages.images,
        // Which messages the pictures came from, so a fact read off a photo can
        // be shown with its photo next to it instead of as an unsourced claim.
        imageSourceIds: visionImages.sourceIds,
      },
    );
  } catch (error) {
    // The rejected answer is stored and the failure rethrown unchanged: the
    // retry plan, the attempt counter and the reason code all stay owned by the
    // queue, and what this adds is the thing only this job can know — what the
    // model had written.
    await recordRejectedExtractionResponses(job, error);
    throw error;
  }
  // Re-attach any unseen sibling photos of a confirmed album onto the candidate
  // that claimed their sampled album photos so all album photos stay with the
  // product instead of becoming false `not_product` rows.
  if (foldedSources.albumFolds.length > 0) {
    extraction = {
      ...extraction,
      candidates: expandFoldedAlbumCandidates(
        extraction.candidates,
        foldedSources.albumFolds,
      ),
    };
  }
  // A confirmed bundle is already the boundary. Never group independent
  // posts by proximity here, or overwrite a multi-product model answer.
  if (visionUsed && visionImages.sent === visionImages.used && sources.every((source) => !source.text?.trim()) &&
      extraction.candidates.length && extraction.candidates.every((c) => c.classification === "not_product")) {
    const readings = await db.select({ fingerprint: menaWhatsAppImageFingerprints.fingerprint })
      .from(menaWhatsAppImageFingerprints).where(and(
        eq(menaWhatsAppImageFingerprints.workspaceId, job.workspaceId),
        inArray(menaWhatsAppImageFingerprints.mediaId, visionImages.mediaIds),
      ));
    const photos = readings.map((row) =>
      (row.fingerprint as { isProduct?: boolean } | null)?.isProduct === true
        ? parseStoredWhatsAppImageFingerprint(row.fingerprint) : null);
    const candidate = photoOnlyReview(extraction.candidates, photos, sourceMessageIds, visionImages.mediaIds.length);
    if (candidate) extraction.candidates = [candidate];
  }
  // The group's answer is kept as the model structured it: one item per product,
  // each tied to the messages it quoted. The merge that used to collapse a
  // bundle's items into one row is what put a neighbour's price on the wrong
  // product, and a bundle is one *reading*, not one product — the Drain Powder
  // album is three products and has to appear as three cards.
  const disagreement = detectGroupDisagreement(extraction.candidates);
  // A currency the workspace's country settled is grounded in the message only
  // as far as the word «ريال» goes — which rial came from a setting. It stays
  // reviewable for the same reason a vision candidate does, so it never becomes
  // an automatic draft with a price the merchant has not seen.
  const currencyDerivedFromCountry = extraction.candidates.some(
    (candidate) => candidate.currencyDerivedFromCountry,
  );
  const requiresManualReview =
    visionUsed || currencyDerivedFromCountry || disagreement.mixedGroup;
  // Count stored unseen siblings separately for diagnostics. They are attached
  // by inference, not read by the model, and therefore remain partial coverage.
  const storedByMessageId = new Map(
    sourceMessages.map((item) => [
      item.id,
      item.mediaDownloadStatus === "stored",
    ]),
  );
  const foldedStoredImages = foldedSources.albumFolds.reduce(
    (count, fold) =>
      count +
      fold.siblingIds.filter((id) => storedByMessageId.get(id) === true).length,
    0,
  );
  // What the group's photos did, kept on the row so a text-only extraction is
  // never mistaken for a complete one.
  const mediaState: ProductExtractionMediaState =
    visionImages.sent > 0 || visionImages.stored > 0
      ? decideWhatsAppExtractionMediaState({
          sent: visionImages.sent,
          stored: visionImages.stored,
          used: visionImages.used,
          folded: foldedStoredImages,
          pending: visionImages.pending,
        })
      : mediaGate.outcome === "ready" && mediaGate.failedMediaSkipped.length > 0
        ? "lost"
        : sourceMessages.some((item) => item.mediaAvailable)
          ? "partial"
          : "not_applicable";
  // Vision off (or no image rows at all) while photos of the group died: the
  // offer was written without them, and the row has to say which of the two
  // happened. `not_applicable` means "this deployment does not read images";
  // `lost` means "there were images and WhatsApp would not give them back".
  const mediaIgnored = mediaState === "partial" || mediaState === "lost";
  // Which way a group ended: stored as new, re-read because the group grew,
  // stored while some of its media is gone, or an album that either finished
  // arriving or ran out of waiting time.
  //
  // The seal comes first because it is the more precise cause. Sealing only
  // happens when no member is still downloading and none failed, so a sealed
  // album's missing photos are missing *because* the deadline passed —
  // «مع صور ناقصة» would blame the provider for a decision this system took.
  // A failed download or a lost file still outranks everything else, and a
  // re-read keeps its own name, so nothing that already had a meaning changes.
  const recordedReason: ExtractionReasonCode =
    albumCompletion === "sealed_member_deleted"
      ? "RECORDED_ALBUM_MEMBER_DELETED"
      : albumCompletion === "sealed_partial"
        ? "RECORDED_ALBUM_SEALED_PARTIAL"
        : albumCompletion === "unknown"
          ? "RECORDED_ALBUM_MEDIA_UNKNOWN"
          : mediaIgnored
            ? "RECORDED_MEDIA_PARTIAL"
            : groupGrew
              ? "REEXTRACTED_GROUP_GROWN"
              : albumCompletion === "complete"
                ? "RECORDED_ALBUM_COMPLETE"
                : "RECORDED";

  const senderRole: SenderRole = sourceMessages.some(
    (message) => message.fromMe,
  )
    ? "merchant"
    : sourceMessages.some((message) => message.senderId)
      ? "customer"
      : "unknown";
  const persisted = await db.transaction(async (transaction) => {
    await transaction.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${`product-extraction:${job.workspaceId}`}, 0)
      )
    `);
    // Lock the job until the result is committed. A later claim or explicit
    // reset must not let this older worker write after losing ownership.
    const [ownedJob] = await transaction
      .select({ id: whatsappProductExtractionJobs.id })
      .from(whatsappProductExtractionJobs)
      .where(
        and(
          whatsappProductJobClaimCondition(job),
          eq(
            whatsappProductExtractionJobs.requestGeneration,
            job.requestGeneration,
          ),
        ),
      )
      .limit(1)
      .for("update");
    if (!ownedJob) {
      return { outcome: "claim_lost" as const, suggestionIds: [] as string[] };
    }
    // The chain belongs to the group, not to the message that happened to carry
    // the job: a caption re-read with its photos is the next version of the same
    // offer, and a replay of the same run is the same version, so it writes
    // nothing twice.
    // The chain belongs to the group, not to the message that happened to carry
    // the job: a caption re-read with its photos is the next version of the same
    // offer, and a replay of the same run is the same version, so it writes
    // nothing twice. Read inside the lock, because a second member of the group
    // can be persisting at this very moment.
    if (albumScope) {
      const lockedKey = await resolveAlbumExtractionKey({
        ...albumScope,
        reader: transaction,
      });
      if (lockedKey !== groupKey) {
        return {
          outcome: "album_history_conflict" as const,
          suggestionIds: [] as string[],
        };
      }
    }
    let storedGroup = await extractionGroupCoverage({
      workspaceId: job.workspaceId,
      groupKey,
      messageIds: sourceMessageIds,
      transaction,
    });
    if (storedGroup.suggestions.length > 0) {
      // Approval and dismissal lock/update individual suggestions without the
      // worker's advisory lock. Wait for those decisions, then re-read: otherwise
      // a stale pre-lock snapshot could supersede an approved/dismissed card.
      await transaction
        .select({ id: productExtractionSuggestions.id })
        .from(productExtractionSuggestions)
        .where(
          and(
            eq(productExtractionSuggestions.workspaceId, job.workspaceId),
            inArray(
              productExtractionSuggestions.id,
              storedGroup.suggestions.map((row) => row.id),
            ),
          ),
        )
        .orderBy(asc(productExtractionSuggestions.id))
        .for("update");
      storedGroup = await extractionGroupCoverage({
        workspaceId: job.workspaceId,
        groupKey,
        messageIds: sourceMessageIds,
        transaction,
      });
    }
    const groupState = storedGroup.suggestions;
    if (confirmedBundle && hasConflictingBundleHistories(groupState)) {
      return {
        outcome: "bundle_history_conflict" as const,
        suggestionIds: [] as string[],
      };
    }
    const storedCoverage = new Set(storedGroup.coveredMessageIds);
    const replayed = job.idempotencyKey
      ? groupState.filter(
          (row) => row.extractionInputHash === job.idempotencyKey,
        )
      : [];
    const latestGroupVersion = Math.max(
      0,
      ...groupState.map((row) => row.version),
    );
    if (
      replayed.some((row) => {
        if (row.version !== latestGroupVersion) return false;
        const members = analyzedMessageIds(row.extractedData);
        return (
          members &&
          members.size === sourceMessageIds.length &&
          sourceMessageIds.every((id) => members.has(id)) &&
          contentFingerprintState(row, currentContentFingerprints).changed
            .length === 0 &&
          !mediaSnapshotChanged(row.extractedData, currentMediaFingerprint)
        );
      })
    ) {
      // An identical run must not create a second version. A reused job key with
      // changed input is not a replay and must not suppress the newer reading.
      return { outcome: "replayed" as const, suggestionIds: [] as string[] };
    }
    const priorGroupSuggestion = groupState.reduce(
      (best, current) =>
        !best || current.version > best.version ? current : best,
      null as null | (typeof groupState)[number],
    );
    const storedSnapshot = analyzedMessageIds(
      priorGroupSuggestion?.extractedData,
    );
    const priorMembers = storedSnapshot ?? storedCoverage;
    const storedContent = contentFingerprintState(
      priorGroupSuggestion,
      currentContentFingerprints,
    );
    if (
      sourceMessageIds.every((id) => priorMembers.has(id)) &&
      (!storedSnapshot || storedSnapshot.size === sourceMessageIds.length) &&
      storedContent.changed.length === 0 &&
      !mediaSnapshotChanged(
        priorGroupSuggestion?.extractedData,
        currentMediaFingerprint,
      ) &&
      priorGroupSuggestion?.rulesetVersion === job.rulesetVersion
    ) {
      // Another member wrote the same complete input at this version while we
      // were reading; candidate evidence alone may omit some inputs.
      return { outcome: "covered" as const, suggestionIds: [] as string[] };
    }
    const isReprocess = groupState.length > 0;
    const jobVersion =
      Number(String(job.rulesetVersion).replace(/\D/g, "")) || 1;
    const suggestionVersion = priorGroupSuggestion
      ? priorGroupSuggestion.version + (isReprocess ? 1 : 0)
      : jobVersion;
    // The row this item replaces, item by item rather than "whatever the group's
    // newest row was". Two reasons, and the second is the one that was learned the
    // hard way: a chain that names one predecessor for all three items of a
    // multi-product album makes `mena_product_extraction_version_key` (unique on
    // workspace, predecessor, version) reject the second insert — the same class
    // of silent write failure that killed the six re-extractions.
    const priorForItem = (itemIndex: number) =>
      groupState.reduce(
        (best, row) =>
          row.itemIndex === itemIndex &&
          (!best || row.version > best.version) &&
          row.version < suggestionVersion
            ? row
            : best,
        null as null | (typeof groupState)[number],
      );
    // Supersede before inserting: one group leaves one open suggestion, and the
    // older versions stay readable as the chain that produced it. A suggestion a
    // merchant already turned into a product is never superseded from behind —
    // the catalog row is theirs now, not ours.
    const supersedeCandidates = groupState
      .filter(
        (row) =>
          !row.productId &&
          row.status !== "superseded" &&
          // The merchant said «not a product» — a re-run does not take that
          // decision back, it leaves it where it was decided.
          row.status !== "dismissed",
      )
      .map((row) => row.id);
    let supersedeIds: string[] = [];
    if (supersedeCandidates.length > 0) {
      const superseded = await transaction
        .update(productExtractionSuggestions)
        .set({ status: "superseded", updatedAt: new Date() })
        .where(
          and(
            eq(productExtractionSuggestions.workspaceId, job.workspaceId),
            inArray(productExtractionSuggestions.id, supersedeCandidates),
            isNull(productExtractionSuggestions.productId),
            ne(productExtractionSuggestions.status, "superseded"),
            ne(productExtractionSuggestions.status, "dismissed"),
          ),
        )
        .returning({ id: productExtractionSuggestions.id });
      supersedeIds = superseded.map((row) => row.id);
    }

    const existingProducts = await transaction
      .select({
        id: products.id,
        name: products.name,
        sku: products.sku,
        aliases: products.aliases,
        normalizedName: products.normalizedName,
      })
      .from(products)
      .where(eq(products.workspaceId, job.workspaceId));
    const seenNames = new Set(
      existingProducts.map(
        (product) =>
          product.normalizedName ?? normalizedProductName(product.name),
      ),
    );
    const seenSkus = new Set(
      existingProducts.flatMap((product) =>
        product.sku ? [product.sku.toUpperCase()] : [],
      ),
    );
    // WhatsApp extraction produces review suggestions only. Even a complete,
    // merchant-authored text candidate must be approved before a product draft
    // is created; this applies equally to manual and automatic queue requests.
    const manualReviewBySource = true;
    const createdSuggestionIds: string[] = [];
    const createdProductIds: string[] = [];
    for (const [itemIndex, candidate] of extraction.candidates.entries()) {
      const sourceKey = productExtractionSourceKey(candidate.sourceMessageIds);
      const name = candidate.data.name
        ? normalizedProductName(candidate.data.name)
        : "";
      const sku = candidate.data.sku?.toUpperCase() ?? null;
      const match = matchProductCandidate({
        name: candidate.data.name,
        sku: candidate.data.sku,
        aliases: candidate.data.aliases,
        products: existingProducts,
      });
      const hasGeneratedSku =
        candidate.classification === "product" &&
        Boolean(candidate.data.name) &&
        !candidate.evidence.sku;
      const computedConfidence = computeExtractionConfidence({
        data: candidate.data,
        evidence: candidate.evidence,
        senderRole,
        currencyDerivedFromCountry,
        vision: visionUsed,
        generatedSku: hasGeneratedSku,
      });
      const draftCandidate = {
        classification: candidate.classification,
        data: candidate.data,
        complete: isCompleteProductExtraction(candidate),
        seenNames,
        seenSkus,
        manualReviewRequired:
          manualReviewBySource || match.strategy !== "new_product",
      };
      const decision = shouldAutoCreateProductDraft(draftCandidate, name, sku);
      // A suggestion that already created a product is never silently merged
      // into a new version of its group: the merchant reviews the conflict
      // instead, because the catalog row is theirs now and not ours to rewrite.
      const canCreate =
        !candidate.data.photoOnly &&
        decision.canCreate &&
        match.strategy === "new_product" &&
        !groupState.some((row) => row.productId);
      const status =
        candidate.classification !== "product"
          ? "review"
          : match.strategy === "exact_sku" ||
              match.strategy === "exact_name" ||
              match.strategy === "alias_match" ||
              match.strategy === "fuzzy_candidate"
            ? "possible_duplicate"
            : canCreate
              ? "draft_created"
              : "review";
      const suggestionId = randomUUID();
      const productId = canCreate ? randomUUID() : null;
      createdSuggestionIds.push(suggestionId);
      if (productId) createdProductIds.push(productId);
      logger.info(
        {
          workspaceId: job.workspaceId,
          suggestionId,
          classification: candidate.classification,
          decision: canCreate ? decision.reason : status,
          source: requiresManualReview ? "vision" : "text",
          senderRole,
          matchStrategy: match.strategy,
          model: extraction.model,
        },
        "Product extraction suggestion recorded",
      );
      if (productId) {
        const sourceMedia = await resolveWhatsAppSourceMediaIds({
          workspaceId: job.workspaceId,
          messageIds: candidate.sourceMessageIds,
        });
        await transaction.insert(products).values({
          id: productId,
          ownerId: job.ownerId,
          workspaceId: job.workspaceId,
          ...extractionProductInput(candidate),
          sku:
            candidate.data.sku ??
            generatedProductSku(candidate.sourceMessageIds),
          normalizedName: name || null,
          sourceTrust: senderRole,
          lastExtractionSuggestionId: suggestionId,
          updatedReason: "extraction",
          mediaUrls: sourceMedia,
          verifiedAt: null,
          updatedAt: new Date(),
        });
        if (name) seenNames.add(name);
        if (sku) seenSkus.add(sku);
        existingProducts.push({
          id: productId,
          name: candidate.data.name ?? "",
          sku: candidate.data.sku ?? null,
          aliases: candidate.data.aliases,
          normalizedName: name || null,
        });
      }
      await transaction.insert(productExtractionSuggestions).values({
        id: suggestionId,
        ownerId: job.ownerId,
        workspaceId: job.workspaceId,
        sourceKey,
        groupKey,
        version: suggestionVersion,
        itemIndex: itemIndex + 1,
        previousSuggestionId: priorForItem(itemIndex + 1)?.id ?? null,
        promptVersion: extraction.promptVersion,
        mediaState,
        senderRole,
        matchStrategy: match.strategy,
        matchedProductId: match.productId,
        matchScore: String(match.score),
        extractionInputHash: job.idempotencyKey ?? null,
        rulesetVersion: job.rulesetVersion,
        modelVersion: extraction.model,
        classification: candidate.classification,
        extractedData: {
          ...candidate.data,
          ...(sourceMessages.some((m) => !m.senderId) ? { unknownSender: true } : {}),
          // The parts of the offer that are not a name, a price or a paragraph:
          // each with the quote that proves it, so «12 رأس تدليك» is a fact a
          // publication can use instead of a phrase buried in a description.
          features: candidate.facts.features,
          specifications: candidate.facts.specifications,
          accessories: candidate.facts.accessories,
          fact_counts: {
            features: candidate.facts.features.length,
            specifications: candidate.facts.specifications.length,
            accessories: candidate.facts.accessories.length,
            unverified: unverifiedFactCount(candidate.facts),
          },
          media_state: mediaState,
          // How many photos the group carried, reached storage, and were read —
          // so the card can say «قُرئت 4 من 4 صور» instead of leaving the
          // merchant to guess whether a missing size was on a photo nobody opened.
          vision_media_ids: (candidate.imageIndexes ?? []).flatMap((index) =>
            visionImages.mediaIds[index - 1]
              ? [visionImages.mediaIds[index - 1]!]
              : [],
          ),
          vision_images: {
            sent: visionImages.sent,
            stored: visionImages.stored,
            used: visionImages.used,
            folded: foldedStoredImages,
            pending: visionImages.pending,
          },
          // Which rial came from the country rather than from the message. The
          // review card asks the merchant to confirm it before one-tap approval.
          currencyDerivedFromCountry: candidate.currencyDerivedFromCountry,
          group_key: groupKey,
          // Did the album finish arriving, or did the reading start without it?
          // Stored separately from `reason_code` so a card can explain the album
          // after the job row is gone, and so «still arriving» never reads as
          // «photos are missing».
          album_completion: albumCompletion,
          // Candidate sources identify evidence for this one product, not every
          // message read in the AI request. Preserve the input snapshot separately
          // so a later UI can compare membership without misclassifying multi-item
          // answers or silently guessing for older suggestions.
          analyzed_message_ids: sourceMessageIds,
          analyzed_content_fingerprints: currentContentFingerprints,
          analyzed_media_fingerprint: currentMediaFingerprint,
          re_extracted: isReprocess,
          disagreement: disagreement.reasons,
          mixed_group: disagreement.mixedGroup,
          self_confidence: candidate.confidence,
          computed_confidence: computedConfidence,
          confidence_reasons: extractionConfidenceReasons({
            data: candidate.data,
            evidence: candidate.evidence,
            senderRole,
            currencyDerivedFromCountry,
            vision: visionUsed,
            generatedSku: hasGeneratedSku,
          }),
          generated_sku: hasGeneratedSku,
          sender_role: senderRole,
          evidence_spans: candidate.evidenceSpans ?? {},
        },
        evidence: candidate.evidence,
        confidence: { ...candidate.confidence, _overall: computedConfidence },
        aiModel: extraction.model,
        status,
        productId,
        updatedAt: new Date(),
      });
      await transaction.insert(menaProductMatchCandidates).values({
        id: randomUUID(),
        workspaceId: job.workspaceId,
        suggestionId,
        productId: match.productId ?? productId ?? "unmatched",
        strategy: match.strategy,
        score: String(match.score),
        reasons: match.reasons,
      });
      for (const messageId of candidate.sourceMessageIds) {
        await transaction.insert(productExtractionSources).values({
          workspaceId: job.workspaceId,
          messageId,
          suggestionId,
          itemIndex: itemIndex + 1,
        });
      }
    }
    return {
      outcome: "stored" as const,
      suggestionIds: createdSuggestionIds,
      productIds: createdProductIds,
      supersededIds: supersedeIds,
      version: suggestionVersion,
    };
  });

  if (persisted.outcome === "claim_lost") {
    await releaseSupersededGeneration(job);
    logger.info(
      { workspaceId: job.workspaceId, jobId: job.id },
      "PRODUCT_EXTRACTION_CLAIM_LOST",
    );
    return;
  }
  if (
    persisted.outcome === "album_history_conflict" ||
    persisted.outcome === "bundle_history_conflict"
  ) {
    const errorCode =
      persisted.outcome === "album_history_conflict"
        ? "WHATSAPP_ALBUM_HISTORY_CONFLICT"
        : "WHATSAPP_BUNDLE_HISTORY_CONFLICT";
    await updateJob(job, {
      status: "waiting_association",
      stage: "association",
      reasonCode: "WAITING_ASSOCIATION",
      lastError: errorCode,
      nextRunAt: new Date(Date.now() + 60_000),
      attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
      event: { event: extractionEventForReason("WAITING_ASSOCIATION") },
    });
    logger.warn(
      { workspaceId: job.workspaceId, messageId: job.messageId },
      errorCode,
    );
    return;
  }
  if (persisted.outcome !== "stored") {
    // A second write of the same version lost the race to the first, or another
    // member of the group stored it while we were reading. Both are recorded as
    // what they are: nothing was lost, and the reason says so.
    await updateJob(job, {
      status: "complete",
      stage: "persistence",
      reasonCode: "SKIPPED_ALREADY_COVERED",
      lastError: null,
      promptVersion: extraction.promptVersion,
      event: {
        event: extractionEventForReason("SKIPPED_ALREADY_COVERED"),
        context: { race: persisted.outcome, groupKey },
      },
    });
    return;
  }

  await updateJob(job, {
    status: "complete",
    stage: "persistence",
    reasonCode: recordedReason,
    promptVersion: extraction.promptVersion,
    // The answer itself, kept on the job: a report that «الاستخراج ضعيف» can only
    // be acted on if the words the model sent are still somewhere.
    rawExtractionResponse: {
      model: extraction.model,
      promptVersion: extraction.promptVersion,
      candidates: extraction.candidates.length,
      response: extraction.rawResponse.slice(0, 20_000),
    },
    lastError: null,
    event: {
      event: extractionEventForReason(recordedReason),
      suggestionId: persisted.suggestionIds[0] ?? null,
      context: {
        senderRole,
        rulesetVersion: job.rulesetVersion,
        groupKey,
        version: persisted.version,
        candidateCount: extraction.candidates.length,
        productCount: persisted.productIds.length,
        supersededCount: persisted.supersededIds.length,
        mediaState,
        factCount: extraction.candidates.reduce(
          (total, candidate) => total + totalFactCount(candidate.facts),
          0,
        ),
        unverifiedFactCount: extraction.candidates.reduce(
          (total, candidate) => total + unverifiedFactCount(candidate.facts),
          0,
        ),
        model: extraction.model,
      },
    },
  });

  logger.info(
    {
      workspaceId: job.workspaceId,
      messageId: job.messageId,
      sourceMessageCount: sourceMessageIds.length,
      completeCandidateCount: extraction.candidates.filter(
        (candidate) =>
          candidate.classification === "product" && candidate.complete,
      ).length,
    },
    "WhatsApp product extraction completed",
  );
}

/**
 * Postpones every other pending job of the workspace to the same resume time.
 *
 * Each of them would fail identically within seconds, and each failure would
 * spend an attempt, so the queue waits for the quota to come back instead of
 * consuming itself. Only jobs that would run sooner are touched, so an operator
 * who deliberately requeued one message keeps that intent.
 */
async function pauseWorkspaceExtractionQueue(
  workspaceId: string,
  resumeAt: Date,
  quotaReason: string = `${QUOTA_EXHAUSTED_REASON_PREFIX}WORKSPACE_PAUSED`,
): Promise<number> {
  const paused = await db
    .update(whatsappProductExtractionJobs)
    .set({
      nextRunAt: resumeAt,
      reasonCode: "PAUSED_AI_QUOTA",
      lastError: sql`coalesce(${whatsappProductExtractionJobs.lastError}, ${quotaReason})`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
        eq(whatsappProductExtractionJobs.status, "pending"),
        lt(whatsappProductExtractionJobs.nextRunAt, resumeAt),
      ),
    )
    .returning({ id: whatsappProductExtractionJobs.id });
  return paused.length;
}

let autoQueueRunning = false;
let autoQueueCursor: string | null = null;
/** A workspace that fails on every pass is reported, not re-reported per pass. */
const workspaceFailureThrottle = createLogThrottle(5 * 60_000);

/**
 * Workspaces that have selected at least one group, strictly after a cursor,
 * ascending. Selecting a group *is* the merchant's opt-in to having that
 * conversation's messages turned into products.
 */
async function workspacesWithSelectedGroups(
  after: string | null,
  limit: number,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ workspaceId: menaWhatsAppGroupSelections.workspaceId })
    .from(menaWhatsAppGroupSelections)
    .where(
      and(
        eq(menaWhatsAppGroupSelections.selected, true),
        ...(after ? [gt(menaWhatsAppGroupSelections.workspaceId, after)] : []),
      ),
    )
    .orderBy(asc(menaWhatsAppGroupSelections.workspaceId))
    .limit(limit);
  return rows.map((row) => row.workspaceId);
}

/**
 * Whether a workspace's extraction queue is currently postponed for an
 * exhausted AI quota — see `isQuotaPauseRow` for why queueing over that would
 * burn the quota twice.
 */
export async function hasActiveExtractionQuotaPause(
  workspaceId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const [paused] = await db
    .select({
      status: whatsappProductExtractionJobs.status,
      lastError: whatsappProductExtractionJobs.lastError,
      reasonCode: whatsappProductExtractionJobs.reasonCode,
      nextRunAt: whatsappProductExtractionJobs.nextRunAt,
    })
    .from(whatsappProductExtractionJobs)
    .where(
      and(
        eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
        eq(whatsappProductExtractionJobs.status, "pending"),
        gt(whatsappProductExtractionJobs.nextRunAt, now),
        or(
          eq(whatsappProductExtractionJobs.reasonCode, "PAUSED_AI_QUOTA"),
          sql`${whatsappProductExtractionJobs.lastError} like ${`${QUOTA_EXHAUSTED_REASON_PREFIX}%`}`,
        ),
      ),
    )
    .limit(1);
  return paused ? isQuotaPauseRow(paused, now) : false;
}

/**
 * Queues extraction work for every workspace that has selected a group, without
 * anyone pressing a button.
 *
 * Before this existed the only caller of `queueUnprocessedWhatsAppProductMessages`
 * was the manual endpoint, so a message that arrived after the merchant's last
 * tap was never extracted at all — the catalog looked idle while the queue was
 * simply never filled. Selection enables association processing; the separate
 * productAutoExtract setting opts a group into automatic extraction. Quota is
 * still enforced downstream where a job hitting the limit is postponed.
 *
 * Returns the number of messages queued. Never throws: one unreachable
 * workspace must not stop the others, and a failed pass must not take the worker
 * loop down with it.
 */
export async function autoQueueWhatsAppProductExtractions(): Promise<number> {
  if (autoQueueRunning) return 0;
  autoQueueRunning = true;
  const started = performance.now();
  const cpuBefore = process.cpuUsage();
  try {
    const page = await workspacesWithSelectedGroups(
      autoQueueCursor,
      AUTOQUEUE_WORKSPACE_BATCH_SIZE,
    );
    const restartPage =
      autoQueueCursor !== null && page.length === 0
        ? await workspacesWithSelectedGroups(
            null,
            AUTOQUEUE_WORKSPACE_BATCH_SIZE,
          )
        : [];
    const plan = planAutoQueuePass({
      cursor: autoQueueCursor,
      workspaces: page,
      restartWorkspaces: restartPage,
    });
    autoQueueCursor = plan.nextCursor;

    let queued = 0;
    let quotaPaused = 0;
    let errored = 0;
    for (const workspaceId of plan.visit) {
      try {
        const result = await runWhatsAppAutoQueueWorkspace(workspaceId, {
          link: async (id, quotaPaused) =>
            autoAcceptWhatsAppAssociationsForWorkspace(id, {
              skipVisionModelCalls: await quotaPaused(),
            }),
          isQuotaPaused: hasActiveExtractionQuotaPause,
          queue: (id) =>
            queueUnprocessedWhatsAppProductMessages(id, undefined, "automatic"),
        });
        if (result.quotaPaused) quotaPaused += 1;
        queued += result.queued;
      } catch (error) {
        // A missing column/table affects every workspace identically: abort the
        // fan-out so the shared schema gate pauses all queues with one log
        // instead of emitting one stack trace per workspace every tick.
        if (isMissingSchemaError(error)) throw error;
        errored += 1;
        // A workspace that fails on every pass is still counted in the pass
        // summary; only its stack trace is held back between reports.
        if (workspaceFailureThrottle.shouldLog(workspaceId)) {
          logger.warn(
            { workspaceId, error },
            "WHATSAPP_PRODUCT_AUTOQUEUE_WORKSPACE_FAILED",
          );
        }
      }
    }

    if (plan.visit.length > 0) {
      // Includes concurrent activity on the same process, not per-tenant cost.
      const cpu = process.cpuUsage(cpuBefore);
      logger.info(
        {
          fastQueue: process.env.WHATSAPP_PRODUCT_FAST_QUEUE === "true",
          durationMs: Math.round(performance.now() - started),
          processCpuMs: Math.round((cpu.user + cpu.system) / 1000),
          processRssMiB: Math.round(process.memoryUsage.rss() / 1048576),
          workspaces: plan.visit.length,
          restarted: plan.restarted,
          queued,
          quotaPaused,
          errored,
          cursor: autoQueueCursor,
        },
        "WHATSAPP_PRODUCT_AUTOQUEUE_PASS",
      );
    }
    return queued;
  } catch (error) {
    logger.warn({ error }, "WHATSAPP_PRODUCT_AUTOQUEUE_PASS_FAILED");
    return 0;
  } finally {
    autoQueueRunning = false;
  }
}

/** Jobs examined per sweep, and how often the sweep runs. */
export const waitingMediaSweepLimit = 50;
export const waitingMediaSweepIntervalMs = 5 * 60_000;
let lastWaitingMediaSweepAt = 0;

/**
 * Fails jobs that are parked in `waiting_media` behind media that will never
 * arrive.
 *
 * The gate now refuses to park a job there in the first place, but rows written
 * before that change are already stuck and nothing else looks at them: the queue
 * selects `pending` only, so a `waiting_media` job is invisible to every pass.
 * Three such jobs sat in production for twelve hours behind a
 * `pendingJobs.waitingMedia` count that read as progress.
 *
 * Two conditions mark such a row:
 * - the job's own message has media that failed for good, or
 * - the job was parked with `WHATSAPP_MEDIA_DOWNLOAD_FAILED`, which is the mark
 *   the old gate wrote when *any* message of the bundle — including a sibling
 *   this join does not reach — had given up.
 *
 * The sweep releases those rows back to `pending` rather than failing them,
 * because whether a dead download is fatal is a question about the whole
 * bundle — is there text, or a photo that did arrive? — and only the gate, which
 * sees every source message, can answer it. A bundle with nothing readable left
 * is failed by the gate on the very next pass; a bundle with an offer written in
 * text is extracted instead of being thrown away for a photograph WhatsApp no
 * longer serves.
 *
 * Throttled and bounded because it runs inside a 3-second loop: a join over the
 * jobs table on every pass would cost more than the queue it protects.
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
            eq(menaWhatsAppMessages.mediaDownloadStatus, "failed"),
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

let productQueueRunning = false;

export async function processWhatsAppProductExtractionQueue(): Promise<void> {
  if (productQueueRunning) return;
  productQueueRunning = true;
  try {
    await releaseJobsWaitingOnTerminalMedia();
    const staleBefore = new Date(Date.now() - 10 * 60_000);
    await db
      .update(whatsappProductExtractionJobs)
      .set({
        status: "pending",
        stage: "received",
        claimToken: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(whatsappProductExtractionJobs.status, "processing"),
          lt(whatsappProductExtractionJobs.updatedAt, staleBefore),
        ),
      );
    const jobs = await db.transaction(async (transaction) => {
      const pending = await transaction
        .select()
        .from(whatsappProductExtractionJobs)
        .where(
          and(
            // `pending`, and every state that parks itself with a promise to look
            // again: a job that wrote `next_run_at = now + 60s` into
            // `waiting_media` was, until this line, unreadable by anything. The
            // list is imported from the lifecycle module so a state cannot be
            // added without deciding, here, who reads it.
            inArray(whatsappProductExtractionJobs.status, [
              ...CLAIMABLE_JOB_STATUSES,
            ]),
            lte(whatsappProductExtractionJobs.nextRunAt, new Date()),
          ),
        )
        .orderBy(
          // Fresh work before a re-check. A waiting job is by definition older
          // than anything pending, and `limit(3)` is the whole throughput of this
          // pipeline: reclaimed purely by age, the thirteen parked jobs of
          // 2026-11-27 would spend every pass re-deciding themselves and a
          // merchant's new message would wait behind them forever.
          asc(
            sql`case when ${whatsappProductExtractionJobs.status} = ${FRESH_WORK_JOB_STATUS} then 0 else 1 end`,
          ),
          asc(whatsappProductExtractionJobs.createdAt),
        )
        .limit(5)
        .for("update", { skipLocked: true });
      if (pending.length === 0) return [];
      const claimedAt = new Date();
      return transaction
        .update(whatsappProductExtractionJobs)
        .set({
          status: "processing",
          claimToken: randomUUID(),
          attempts: sql`${whatsappProductExtractionJobs.attempts} + 1`,
          lastAttemptAt: claimedAt,
          updatedAt: claimedAt,
        })
        .where(
          inArray(
            whatsappProductExtractionJobs.id,
            pending.map((job) => job.id),
          ),
        )
        .returning();
    });

    await Promise.allSettled(
      jobs.map(async (job) => {
        try {
          await processProductExtractionJob(job);
        } catch (error) {
          const reason = safeExtractionFailureMessage(error);
          const plan = planExtractionFailure({
            reason,
            attempts: job.attempts,
            quotaPauseMs: resolveExtractionQuotaPauseMs(),
          });
          // A failure is only useful if it says which kind. A model that refused
          // to answer and a database that refused to write look identical in
          // `last_error` alone, and the six re-extractions that died on a CHECK
          // constraint were read as "the model is bad" for days.
          //
          // The mapping lives in `reasonCodeFromLastError` and nowhere else. This
          // block used to repeat it with two prefixes, so `GEMINI_CONTENTS_REQUIRED`
          // — the provider refusing a request body — was filed under
          // `FAILED_PERSISTENCE` on every one of the twelve live jobs that broke,
          // pointing at SQL while the answer was in the request.
          const failureReason: ExtractionReasonCode =
            plan.kind === "quota_pause"
              ? "PAUSED_AI_QUOTA"
              : reasonCodeFromLastError(reason);
          const updated = await updateJob(job, {
            status: plan.status,
            stage:
              failureReason === "FAILED_PERSISTENCE"
                ? "persistence"
                : "extraction",
            reasonCode: failureReason,
            promptVersion: PRODUCT_EXTRACTION_PROMPT_VERSION,
            lastError: reason,
            nextRunAt: plan.nextRunAt,
            // The attempt was already counted when the job was claimed. A quota
            // failure is not this job's fault, so the counter is given back —
            // otherwise a month without quota would fail the backlog permanently.
            ...(plan.consumeAttempt
              ? {}
              : {
                  attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
                }),
          });
          if (!updated) {
            logger.info(
              { workspaceId: job.workspaceId, jobId: job.id },
              "PRODUCT_EXTRACTION_CLAIM_LOST",
            );
            return;
          }
          await recordExtractionEvent({
            workspaceId: job.workspaceId,
            event: extractionEventForReason(failureReason),
            jobId: job.id,
            context: {
              messageId: job.messageId,
              reason,
              attempt: job.attempts,
              retry: plan.kind === "retry",
            },
          });
          const pausedJobs = plan.pauseWorkspaceQueue
            ? await pauseWorkspaceExtractionQueue(
                job.workspaceId,
                plan.nextRunAt,
                reason,
              )
            : 0;
          if (plan.kind === "quota_pause") {
            logger.warn(
              {
                workspaceId: job.workspaceId,
                messageId: job.messageId,
                reason,
                pausedJobs,
                resumeAt: plan.nextRunAt.toISOString(),
              },
              "PRODUCT_EXTRACTION_PAUSED_FOR_AI_QUOTA",
            );
          } else {
            logger.error(
              {
                workspaceId: job.workspaceId,
                messageId: job.messageId,
                attempt: job.attempts,
                retry: plan.kind === "retry",
                reason,
              },
              "WhatsApp product extraction job failed",
            );
          }
        }
      }),
    );
  } finally {
    productQueueRunning = false;
  }
}

/**
 * Media downloads often finish after a suggestion has already become a draft.
 * This sweep attaches those late images/videos without touching merchant edits:
 * it only appends media ids that are not on the product yet.
 *
 * Two details are the whole point. The scan is ordered by `updated_at`, because
 * an unordered `LIMIT` returned whatever the index happened to yield and rows
 * that never came up were never relinked. And the write is one statement inside
 * the database — read the row, append, write it back — because a merchant saving
 * the product between the read and the write used to have their edit replaced by
 * the sweep's snapshot of what the media list looked like a moment earlier.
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
    )
      continue;
    let mediaIds = await resolveWhatsAppSourceMediaIds({
      workspaceId: suggestion.workspaceId,
      suggestionId: suggestion.id,
    });
    // If a text-only offer became a draft product BEFORE its photo album was
    // linked into an accepted content bundle, follow the resolved bundle when
    // unambiguous (no conflict, single product in the bundle, and no other
    // unextracted product text outside this suggestion's sources).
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
    // One statement, evaluated against the row as it is when the update runs:
    // appending here is what keeps a merchant's concurrent edit of the same
    // product from being overwritten.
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
    // A product that used to say «its photos are gone» no longer may: the media
    // state on its suggestions is what the review card reads. It moves to
    // `partial` and not to `included`, because relinking proves that images
    // reached the product, never that the extraction call saw them — and the
    // difference is exactly what the field exists to tell a reviewer.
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
  if (!expected || !ids.length || photos.length !== expected || !candidates.length ||
      candidates.some((c) => c.classification !== "not_product") ||
      photos.some((photo) => !photo?.isProduct || photo.isLogoOnly)) return null;
  for (const field of ["brand", "model", "category"] as const) {
    const values = photos.map((photo) => photo?.[field]?.trim().toLowerCase()).filter(Boolean);
    if (new Set(values).size > 1) return null;
  }
  return {
    ...candidates[0], classification: "product", complete: false,
    sourceMessageIds: ids, imageIndexes: photos.map((_, i) => i + 1),
    data: { ...candidates[0].data, photoOnly: true, priceStatus: "missing" },
  };
}
