import { and, asc, eq, gt, lte, sql } from "drizzle-orm";
import {
  db,
  pushNotificationOutbox,
  workspaceSubscriptions,
} from "@workspace/db";
import { logger } from "./logger.ts";
import {
  isPushDeliveryConfigured,
  notifySubscriptionWarning,
} from "./push-notifications.ts";

/** Scan in keyset pages so one workspace that cannot enqueue cannot block others. */
export async function processTrialExpirationWarnings(): Promise<void> {
  if (!isPushDeliveryConfigured()) return;
  const now = new Date();
  const end = new Date(now.getTime() + 48 * 60 * 60 * 1000);
  let afterWorkspaceId: string | undefined;
  for (;;) {
    const candidates = await db
      .select({
        workspaceId: workspaceSubscriptions.workspaceId,
        trialEndsAt: workspaceSubscriptions.trialEndsAt,
      })
      .from(workspaceSubscriptions)
      .where(
        and(
          eq(workspaceSubscriptions.status, "trialing"),
          gt(workspaceSubscriptions.trialEndsAt, now),
          lte(workspaceSubscriptions.trialEndsAt, end),
          afterWorkspaceId === undefined
            ? undefined
            : gt(workspaceSubscriptions.workspaceId, afterWorkspaceId),
          sql`NOT EXISTS (SELECT 1 FROM ${pushNotificationOutbox} o
          WHERE o.workspace_id = ${workspaceSubscriptions.workspaceId}
          AND o.event_type = 'subscription_warning'
          AND o.dedupe_key = 'trial:' || floor(extract(epoch from ${workspaceSubscriptions.trialEndsAt}))::bigint::text)`,
        ),
      )
      .orderBy(asc(workspaceSubscriptions.workspaceId))
      .limit(100);
    if (!candidates.length) return;
    for (const candidate of candidates) {
      if (!candidate.trialEndsAt) continue;
      try {
        await notifySubscriptionWarning(candidate.workspaceId, {
          eventType: "subscription_warning",
          kind: "trial",
          trialEndEpoch: Math.floor(candidate.trialEndsAt.getTime() / 1000),
          at: now,
        });
      } catch (error) {
        logger.error({ error, workspaceId: candidate.workspaceId }, "Trial warning enqueue failed");
      }
    }
    afterWorkspaceId = candidates[candidates.length - 1].workspaceId;
    if (candidates.length < 100) return;
  }
}
