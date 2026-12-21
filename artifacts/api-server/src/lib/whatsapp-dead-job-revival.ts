/**
 * B6b — approved decision (revive the 233 of 245 dead jobs), released only
 * after B6a put the four rate limits in place. A dead job is a `failed`
 * extraction job — «مغلقة بـFAIL» in the audit ledger. The `dead_letter_at`
 * stamp is the newer code's marker for the same terminal state (the lifecycle
 * rule: only `failed` is a dead-letter state) and is NOT set on historical
 * rows, so the backlog reads by status, not by stamp. Its message was never
 * read into a card. Reviving it is the approved operation — the existing
 * reprocess path (`requestWhatsAppProductGroupsReview`) reactivates the SAME
 * job row (`requestGeneration` bumps, `dead_letter_at` clears, the job returns
 * to `pending`) and the next extraction reads the whole product group from it.
 *
 * Two rules shape everything here:
 *   1. Never a bulk blind requeue. The plan is explicit (batches of at most
 *      PRODUCT_EXTRACTION_MAX_BATCH — the B6a flag, default 20), every batch
 *      is one transaction, and every exclusion carries a reason.
 *   2. Dry-run is the default everywhere. What a plan WOULD do is printable
 *      without a single write; applying is always an explicit act.
 *
 * What the revival does NOT do: delete or rewrite anything behind the
 * reprocess path. The path's own `skipActive` rule decides about running
 * work, and the extraction's one-group-one-reading coalescence absorbs any
 * overlap — this planner only batches and reports.
 */

import { eq, sql } from "drizzle-orm";
import { db, whatsappProductExtractionJobs } from "@workspace/db";
import { requestWhatsAppProductGroupsReview } from "./whatsapp-product-group-request.ts";
import type { GroupReopenResult } from "./whatsapp-product-group-reopen.ts";
import { resolveExtractionMaxBatch } from "./whatsapp-extraction-rate-limits.ts";

export type DeadJobRevivalCandidate = {
  jobId: string;
  workspaceId: string;
  messageId: string;
  status: string;
  deadLetterAt: Date | string | null;
  messageExists: boolean;
};

export type DeadJobRevivalExclusion = {
  jobId: string;
  messageId: string;
  reason: "not_closed_fail" | "message_missing" | "duplicate_message";
};

export type DeadJobRevivalPlan = {
  batches: Array<{ workspaceId: string; messageIds: string[] }>;
  excluded: DeadJobRevivalExclusion[];
  batchSize: number;
};

/**
 * Pure planning: eligible dead jobs into revival batches of at most
 * `batchSize` (the B6a flag), grouped per workspace. Jobs sharing a message
 * revive once — one product group is re-read from any of its members.
 */
export function planDeadJobRevival(
  candidates: readonly DeadJobRevivalCandidate[],
  options: { batchSize?: number } = {},
): DeadJobRevivalPlan {
  const batchSize = Math.max(
    1,
    options.batchSize ?? resolveExtractionMaxBatch(),
  );
  const excluded: DeadJobRevivalExclusion[] = [];
  const seenMessages = new Set<string>();
  const eligible: DeadJobRevivalCandidate[] = [];
  for (const candidate of candidates) {
    const key = `${candidate.workspaceId}\u0000${candidate.messageId}`;
    if (candidate.status !== "failed") {
      excluded.push({
        jobId: candidate.jobId,
        messageId: candidate.messageId,
        reason: "not_closed_fail",
      });
      continue;
    }
    if (!candidate.messageExists) {
      excluded.push({
        jobId: candidate.jobId,
        messageId: candidate.messageId,
        reason: "message_missing",
      });
      continue;
    }
    if (seenMessages.has(key)) {
      excluded.push({
        jobId: candidate.jobId,
        messageId: candidate.messageId,
        reason: "duplicate_message",
      });
      continue;
    }
    seenMessages.add(key);
    eligible.push(candidate);
  }
  const byWorkspace = new Map<string, string[]>();
  for (const candidate of eligible) {
    const list = byWorkspace.get(candidate.workspaceId) ?? [];
    list.push(candidate.messageId);
    byWorkspace.set(candidate.workspaceId, list);
  }
  const batches: DeadJobRevivalPlan["batches"] = [];
  for (const [workspaceId, messageIds] of byWorkspace) {
    for (let index = 0; index < messageIds.length; index += batchSize) {
      batches.push({
        workspaceId,
        messageIds: messageIds.slice(index, index + batchSize),
      });
    }
  }
  return { batches, excluded, batchSize };
}

/**
 * Read the dead-letter backlog WITHOUT modifying anything. The message
 * existence flag decides eligibility: a deleted message cannot be re-read
 * (and stays deleted — the deletion policy is a decision, not an obstacle).
 */
export async function loadDeadJobRevivalCandidates(): Promise<
  DeadJobRevivalCandidate[]
> {
  const rows = await db
    .select({
      jobId: whatsappProductExtractionJobs.id,
      workspaceId: whatsappProductExtractionJobs.workspaceId,
      messageId: whatsappProductExtractionJobs.messageId,
      status: whatsappProductExtractionJobs.status,
      deadLetterAt: whatsappProductExtractionJobs.deadLetterAt,
      messageExists: sql<boolean>`EXISTS (
        SELECT 1 FROM mena_whatsapp_messages m
        WHERE m.workspace_id = ${whatsappProductExtractionJobs.workspaceId}
          AND m.id = ${whatsappProductExtractionJobs.messageId}
      )`,
    })
    .from(whatsappProductExtractionJobs)
    .where(eq(whatsappProductExtractionJobs.status, "failed"));
  return rows.map((row) => ({
    ...row,
    // A raw EXISTS can surface as the string 't' on some drivers.
    messageExists:
      row.messageExists === true ||
      (row.messageExists as unknown as string) === "t",
  }));
}

export type DeadJobRevivalRunResult = {
  batchIndex: number;
  workspaceId: string;
  requested: number;
  results: GroupReopenResult[];
};

/**
 * Apply ONE planned batch through the approved reprocess path — one
 * transaction, each message its own single-member group (a product group is
 * re-read from any member; the extraction resolves the rest). The dead job
 * rows are REVIVED in place by that path (`requestGeneration` + 1,
 * `dead_letter_at` cleared); nothing is deleted or rewritten behind it, and
 * the path's own `skipActive` result is returned as-is.
 */
export async function reviveDeadJobBatch(
  batch: DeadJobRevivalPlan["batches"][number],
  batchIndex = 0,
): Promise<DeadJobRevivalRunResult> {
  const results = await requestWhatsAppProductGroupsReview(
    batch.workspaceId,
    batch.messageIds.map((messageId) => [messageId]),
  );
  return {
    batchIndex,
    workspaceId: batch.workspaceId,
    requested: batch.messageIds.length,
    results,
  };
}
