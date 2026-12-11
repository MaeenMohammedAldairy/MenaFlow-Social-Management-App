/**
 * auto-reply-decision.ts
 *
 * Records how the pipeline decided for each automatic reply, so the owner can
 * see the first-pass success rate and the correction/withheld rates instead
 * of a single "failed" pile.
 *
 * The `auto_reply_decision` column ships in migration
 * `20261211031130_auto_reply_decision.sql`. Until that migration is applied,
 * every write fails — and a "column does not exist" error disables telemetry
 * for the rest of the process (logged once) instead of spamming a warning per
 * job. A transient error (connection reset, lock timeout) only skips that one
 * write; the next job tries again. Telemetry must never be a reason a reply
 * fails to send.
 */
import { and, eq } from "drizzle-orm";
import {
  db,
  menaMetaAutoReplyJobs,
  menaWhatsAppAutoReplyEvents,
} from "@workspace/db";
import { logger } from "./logger.ts";
import type { AutoReplyPipelineDecision } from "./auto-reply-policy.ts";

export type { AutoReplyPipelineDecision };

let decisionColumnAvailable = true;

export async function recordAutoReplyDecision(input: {
  table: "meta" | "whatsapp";
  id: string;
  workspaceId: string;
  decision: AutoReplyPipelineDecision;
}): Promise<void> {
  if (!decisionColumnAvailable) return;
  try {
    if (input.table === "meta") {
      await db
        .update(menaMetaAutoReplyJobs)
        .set({ autoReplyDecision: input.decision })
        .where(
          and(
            eq(menaMetaAutoReplyJobs.id, input.id),
            eq(menaMetaAutoReplyJobs.workspaceId, input.workspaceId),
          ),
        );
    } else {
      await db
        .update(menaWhatsAppAutoReplyEvents)
        .set({ autoReplyDecision: input.decision })
        .where(
          and(
            eq(menaWhatsAppAutoReplyEvents.id, input.id),
            eq(menaWhatsAppAutoReplyEvents.workspaceId, input.workspaceId),
          ),
        );
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "DECISION_TELEMETRY_FAILED";
    // Postgres 42703: the column does not exist yet (pending migration).
    // That is the one error worth permanently disabling telemetry for;
    // anything else is transient and gets another chance on the next job.
    const columnMissing =
      message.includes("42703") ||
      (/auto_reply_decision/.test(message) && /exist/i.test(message));
    if (columnMissing) decisionColumnAvailable = false;
    logger.warn(
      { table: input.table, errorCode: message, columnMissing },
      columnMissing
        ? "auto_reply_decision column is unavailable — decision telemetry is disabled for this process (apply the pending migration)"
        : "auto_reply_decision telemetry write failed transiently",
    );
  }
}
