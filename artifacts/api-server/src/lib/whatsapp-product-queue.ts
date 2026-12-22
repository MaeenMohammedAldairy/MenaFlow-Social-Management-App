/**
 * Queueing WhatsApp messages for product extraction, extracted from
 * `whatsapp-product-extraction.ts` so the worker module stays under the
 * repository line ceiling. This file owns only the transition from stored
 * messages to extraction jobs; grouping, media gates and persistence remain
 * with the extraction worker and its existing collaborators.
 */

import { and, asc, eq, inArray, ne, notExists, or, sql } from "drizzle-orm";
import {
  db,
  menaWhatsAppGroupSelections,
  menaWhatsAppGroups,
  menaWhatsAppMessages,
  productExtractionSources,
  whatsappProductExtractionJobs,
} from "@workspace/db";
import {
  settledJobQueuePolicy,
  type ProductQueueIntent,
} from "./whatsapp-product-autoqueue-policy.ts";
import { queueEligibilityPolicy } from "./product-extraction-queue-eligibility.ts";
import { visionProductExtractionEnabled } from "./product-vision-extraction.ts";
import {
  buildInitialWhatsAppProductExtractionJobValues,
  isEmptyWhatsAppAlbumContainer,
  resolveProductBundleSettleMs,
  resolveWhatsAppAlbumSettleMs,
} from "./whatsapp-product-bundle-settle.ts";
import { shouldResetMediaForRequeue } from "./product-extraction-media-policy.ts";
import { resolveWhatsAppExtractionBatch } from "./whatsapp-extraction-batch.ts";
import { resolveProductGroup } from "./whatsapp-product-group.ts";
import { GROUP_REOPEN_MEMBER_LIMIT } from "./whatsapp-product-group-reopen.ts";
import { requestWhatsAppProductGroupsReview } from "./whatsapp-product-group-request.ts";
import { resetFailedWhatsAppMedia } from "./whatsapp-media-reset.ts";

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
        ...(intent === "automatic"
          ? [ne(menaWhatsAppMessages.source, "archive")]
          : []),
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
        deadLetterAt: null,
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
