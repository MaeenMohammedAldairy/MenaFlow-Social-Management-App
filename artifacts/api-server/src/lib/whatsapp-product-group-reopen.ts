/**
 * whatsapp-product-group-reopen.ts
 *
 * Re-arms the extraction jobs of a product group whose membership just changed.
 *
 * A group is not fixed at import time: WhatsApp hands over an album one message
 * at a time, and a merchant (or the auto-association rule) links a caption to
 * its photos later. When that happens, every message of the group has to be read
 * *together* — otherwise the caption is extracted alone and stays without its
 * price, and the photos are extracted alone and keep a name read off a label.
 * Both halves were written as separate one-message suggestions in the live
 * workspace, and the job that would have noticed went `complete` without a word.
 *
 * So the unit of work is the group: this module gives each member job a new
 * ruleset version, which is what tells the worker to read the group again and
 * to write the answer as the next version of one suggestion instead of a second
 * card.
 *
 * Its own module because the callers are `whatsapp-content-associations.ts`
 * (which cannot import `whatsapp-product-extraction.ts`: the extraction module
 * already imports the associations) and the extraction worker itself.
 */

import { createHash } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  db,
  menaWhatsAppMessages,
  productExtractionSources,
  productExtractionSuggestions,
  whatsappProductExtractionJobs,
} from "@workspace/db";
import { logger } from "./logger.ts";
import { analyzedMessageIds } from "./whatsapp-extraction-coverage.ts";
import { whatsappProductExtractionJobId } from "./whatsapp-product-bundle-settle.ts";

/** Members per call, so one accepted decision cannot reopen a whole workspace. */
export const GROUP_REOPEN_MEMBER_LIMIT = 50;

/** Jobs that are not mid-run and may therefore be handed back to the queue. */
const REOPENABLE_STATUSES = [
  "pending",
  "waiting_media",
  "waiting_association",
  "complete",
  "review",
  "failed",
] as const;

export const ACTIVE_GROUP_REPROCESS_STATUSES = [
  "pending",
  "processing",
  "waiting_media",
  "waiting_association",
] as const;
type ActiveGroupReprocessStatus =
  (typeof ACTIVE_GROUP_REPROCESS_STATUSES)[number];

export type GroupReopenResult = {
  activeStatus?: ActiveGroupReprocessStatus;
  /** Jobs moved back to `pending` with a new version. */
  reopened: number;
  /** Running jobs that recorded a request to rerun after the current claim. */
  deferred: number;
  /** Members that had no job at all and got one. */
  created: number;
  /** The version the group was reopened at. */
  rulesetVersion: string;
};

function groupVersionFrom(rulesetVersion: string | null | undefined): number {
  const digits = String(rulesetVersion ?? "v1").replace(/\D/g, "");
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

/**
 * Reopens a group for extraction at the next ruleset version.
 *
 * A running job retains its claim but records a newer requested generation; the
 * worker returns it to the queue when it detects that change. A suggestion whose
 * product was already created is not reopened for that message — a catalog row
 * a human edited must not be rewritten. Other callers that bypass this group
 * reopen path still need their own durable request handling.
 */
type ExtractionTransaction = Parameters<
  Parameters<typeof db.transaction>[0]
>[0];

export async function reopenWhatsAppProductExtractionGroup(
  input: {
    workspaceId: string;
    messageIds: readonly string[];
    reason:
      | "association_accepted"
      | "association_reverted"
      | "bundle_grown"
      | "media_arrived"
      | "manual_reprocess";
    /** An explicit button press is idempotent while this group is already queued. */
    skipActive?: boolean;
  },
  transaction?: ExtractionTransaction,
): Promise<GroupReopenResult> {
  if (!transaction) {
    return db.transaction((tx) =>
      reopenWhatsAppProductExtractionGroup(input, tx),
    );
  }
  const memberIds = [...new Set(input.messageIds.filter(Boolean))];
  if (memberIds.length > GROUP_REOPEN_MEMBER_LIMIT) {
    throw new Error("WHATSAPP_PRODUCT_GROUP_TOO_LARGE");
  }
  if (memberIds.length === 0) {
    return { reopened: 0, deferred: 0, created: 0, rulesetVersion: "v1" };
  }
  const now = new Date();
  const members = new Set(memberIds);

  // Everything the group already produced, from its members' ids alone: the
  // sources say which suggestions covered them, the suggestions say how far the
  // chain has run and whether a human already took one into the catalog, and the
  // jobs say which ruleset each read used.
  const [sourceRows, jobRows] = await Promise.all([
    transaction
      .select({
        messageId: productExtractionSources.messageId,
        suggestionId: productExtractionSources.suggestionId,
      })
      .from(productExtractionSources)
      .where(
        and(
          eq(productExtractionSources.workspaceId, input.workspaceId),
          inArray(productExtractionSources.messageId, memberIds),
        ),
      ),
    transaction
      .select({ rulesetVersion: whatsappProductExtractionJobs.rulesetVersion })
      .from(whatsappProductExtractionJobs)
      .where(
        and(
          eq(whatsappProductExtractionJobs.workspaceId, input.workspaceId),
          inArray(whatsappProductExtractionJobs.messageId, memberIds),
        ),
      ),
  ]);
  const priorSuggestionIds = [
    ...new Set(
      sourceRows
        .map((row) => row.suggestionId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const priorSuggestions =
    priorSuggestionIds.length > 0
      ? await transaction
          .select({
            id: productExtractionSuggestions.id,
            version: productExtractionSuggestions.version,
            productId: productExtractionSuggestions.productId,
            extractedData: productExtractionSuggestions.extractedData,
          })
          .from(productExtractionSuggestions)
          .where(
            and(
              eq(productExtractionSuggestions.workspaceId, input.workspaceId),
              inArray(productExtractionSuggestions.id, priorSuggestionIds),
            ),
          )
      : [];

  // A suggestion that already created a product freezes its message: the group
  // still re-extracts through its other members, but a live draft is never
  // quietly re-cut from under the merchant. The freeze guards against SILENT
  // re-cuts only — an explicit merchant press (manual_reprocess) is not silent:
  // the merchant asked for a fresh reading of exactly this group, and the
  // extraction side answers it as a NEW suggestion version for review without
  // rewriting the product row (its `canCreate` rule). Without this exemption the
  // freeze ate every member of a product-backed group and manual re-open
  // returned `reopened: 0` — the «إعادة فتح الألبوم 0/234» of the photo-silence
  // audit: 234 explicit re-opens produced zero fresh readings.
  const frozenSuggestionIds = new Set(
    priorSuggestions.filter((row) => row.productId).map((row) => row.id),
  );
  if (frozenSuggestionIds.size > 0 && input.reason !== "manual_reprocess") {
    for (const source of sourceRows) {
      if (source.suggestionId && frozenSuggestionIds.has(source.suggestionId)) {
        members.delete(source.messageId);
      }
    }
  }

  // A reading of the group that already covered every one of its members is not
  // worth paying for twice: bumping the version would make the worker re-run the
  // model on the same messages and file the same answer as a new version. Only a
  // group that actually gained something — the caption that was never read with
  // its photos, or media that arrived after the text was read — is reopened.
  // An explicit merchant request is different: it intentionally pays for a
  // fresh reading even if the sources have not changed.
  // The first source query finds relevant suggestion ids, but it is restricted
  // to the current members. Load all sources of those suggestions before testing
  // for exact coverage; otherwise an older, wider reading looks like an exact fit.
  const coverageSources =
    priorSuggestionIds.length > 0
      ? await transaction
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
                priorSuggestionIds,
              ),
            ),
          )
      : [];
  const coveredBy = new Map<string, Set<string>>();
  for (const source of coverageSources) {
    if (!source.suggestionId) continue;
    const covered = coveredBy.get(source.suggestionId) ?? new Set<string>();
    covered.add(source.messageId);
    coveredBy.set(source.suggestionId, covered);
  }
  const alreadyReadTogether =
    input.reason !== "media_arrived" &&
    input.reason !== "manual_reprocess" &&
    members.size > 0 &&
    priorSuggestions.some((row) => {
      if (
        row.version !==
        Math.max(...priorSuggestions.map((item) => item.version))
      )
        return false;
      const covered =
        analyzedMessageIds(row.extractedData) ?? coveredBy.get(row.id);
      return (
        Boolean(covered) &&
        [...members].every((messageId) => covered!.has(messageId)) &&
        // …and nothing outside the group was read with them, or the answer would
        // be a wider reading than the one the group now asks for.
        covered!.size === members.size
      );
    });
  if (alreadyReadTogether) {
    return {
      reopened: 0,
      deferred: 0,
      created: 0,
      rulesetVersion: `v${Math.max(
        ...priorSuggestions.map((row) => row.version),
        1,
      )}`,
    };
  }

  // The maximum over the whole group, from both kinds of rows: a four-message
  // album has to stay on one chain instead of four chains at four numbers.
  const reachedVersion = Math.max(
    ...priorSuggestions.map((row) => row.version),
    ...jobRows.map((row) => groupVersionFrom(row.rulesetVersion)),
    1,
  );
  if (members.size === 0) {
    return {
      reopened: 0,
      deferred: 0,
      created: 0,
      rulesetVersion: `v${reachedVersion + 1}`,
    };
  }

  // Lock existing jobs in a deterministic order: a claim or completion cannot
  // slip between deciding whether a job is running and recording the request.
  const scheduled = await transaction.transaction(async (transaction) => {
    const jobs = await transaction
      .select()
      .from(whatsappProductExtractionJobs)
      .where(
        and(
          eq(whatsappProductExtractionJobs.workspaceId, input.workspaceId),
          inArray(whatsappProductExtractionJobs.messageId, [...members]),
        ),
      )
      .orderBy(asc(whatsappProductExtractionJobs.id))
      .for("update");
    const version =
      Math.max(
        reachedVersion,
        ...jobs.map((job) => groupVersionFrom(job.rulesetVersion)),
      ) + 1;
    const rulesetVersion = `v${version}`;
    const activeStatus = input.skipActive
      ? ACTIVE_GROUP_REPROCESS_STATUSES.find((status) =>
          jobs.some(
            (job) =>
              job.status === status &&
              !(
                status === "waiting_association" &&
                input.reason === "manual_reprocess" &&
                job.lastError === "ARCHIVE_REQUIRES_MANUAL_REVIEW"
              ),
          ),
        )
      : undefined;
    if (activeStatus) {
      return { reopened: 0, deferred: 0, rulesetVersion, activeStatus };
    }
    let reopened = 0;
    let deferred = 0;
    for (const job of jobs) {
      if (
        job.status !== "processing" &&
        !REOPENABLE_STATUSES.some((status) => status === job.status)
      )
        continue;
      const running = job.status === "processing";
      await transaction
        .update(whatsappProductExtractionJobs)
        .set({
          requestGeneration: (job.requestGeneration ?? 0) + 1,
          rulesetVersion,
          idempotencyKey: createHash("sha256")
            .update(`${input.workspaceId}:${job.messageId}:${rulesetVersion}`)
            .digest("hex"),
          // Keep the running claim and its timeout; it will observe the new
          // generation before committing and put the latest request back in line.
          ...(running
            ? {}
            : {
                status: "pending" as const,
                stage: "received" as const,
                attempts: 0,
                lastError: null,
                deadLetterAt: null,
                claimToken: null,
                nextRunAt: now,
                updatedAt: now,
              }),
        })
        .where(
          and(
            eq(whatsappProductExtractionJobs.workspaceId, input.workspaceId),
            eq(whatsappProductExtractionJobs.id, job.id),
          ),
        );
      if (running) deferred += 1;
      else reopened += 1;
    }
    return { reopened, deferred, rulesetVersion, activeStatus: undefined };
  });
  const { reopened, deferred, rulesetVersion } = scheduled;
  if (scheduled.activeStatus) {
    return {
      reopened: 0,
      deferred: 0,
      created: 0,
      rulesetVersion,
      activeStatus: scheduled.activeStatus,
    };
  }

  let created = 0;
  // A member with no job at all — imported before extraction existed, or whose
  // job was never created because it had nothing readable — gets one, or the
  // group would be read without it forever.
  {
    const jobless = await transaction
      .select({ messageId: whatsappProductExtractionJobs.messageId })
      .from(whatsappProductExtractionJobs)
      .where(
        and(
          eq(whatsappProductExtractionJobs.workspaceId, input.workspaceId),
          inArray(whatsappProductExtractionJobs.messageId, [...members]),
        ),
      );
    const hasJob = new Set(jobless.map((row) => row.messageId));
    const withoutJob = await transaction
      .select({
        id: menaWhatsAppMessages.id,
        ownerId: menaWhatsAppMessages.ownerId,
        source: menaWhatsAppMessages.source,
        workspaceId: menaWhatsAppMessages.workspaceId,
      })
      .from(menaWhatsAppMessages)
      .where(
        and(
          eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
          inArray(menaWhatsAppMessages.id, [...members]),
        ),
      )
      .then((rows) => rows.filter((row) => !hasJob.has(row.id)));
    for (const message of withoutJob) {
      if (message.source === "archive" && input.reason !== "manual_reprocess")
        continue;
      const jobId = whatsappProductExtractionJobId(
        message.workspaceId,
        message.id,
      );
      const inserted = await transaction
        .insert(whatsappProductExtractionJobs)
        .values({
          id: jobId,
          ownerId: message.ownerId,
          workspaceId: message.workspaceId,
          messageId: message.id,
          status: "pending",
          stage: "received",
          attempts: 0,
          rulesetVersion,
          dedupeKey: `${jobId}:${rulesetVersion}`,
          idempotencyKey: createHash("sha256")
            .update(`${message.workspaceId}:${message.id}:${rulesetVersion}`)
            .digest("hex"),
          nextRunAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: whatsappProductExtractionJobs.id });
      if (inserted.length === 0) {
        // Another transaction created a job after our locked read. It may
        // already be running with an older snapshot; silently ignoring the
        // conflict would commit the association without recording this request.
        // Roll back so the caller can retry against the now-existing row.
        throw new Error("WHATSAPP_PRODUCT_GROUP_REOPEN_JOB_INSERT_CONFLICT");
      }
      created += inserted.length;
    }
  }

  if (reopened > 0 || deferred > 0 || created > 0) {
    logger.info(
      {
        workspaceId: input.workspaceId,
        reason: input.reason,
        rulesetVersion,
        members: members.size,
        reopened,
        deferred,
        created,
      },
      "WHATSAPP_PRODUCT_GROUP_REOPENED",
    );
  }
  return { reopened, deferred, created, rulesetVersion };
}
