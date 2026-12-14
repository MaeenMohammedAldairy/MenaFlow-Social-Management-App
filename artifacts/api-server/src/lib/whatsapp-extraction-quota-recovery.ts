import { and, asc, eq, gt, or, sql } from "drizzle-orm";
import {
  db,
  whatsappProductExtractionJobs,
  workspaceSubscriptionUsage,
  workspaceSubscriptions,
} from "@workspace/db";
import { entitlementsForRow, type SubscriptionRow } from "./entitlements.ts";
import { QUOTA_EXHAUSTED_REASON_PREFIX } from "./extraction-quota-policy.ts";

function pendingQuotaPause(workspaceId: string, now: Date) {
  return and(
    eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
    eq(whatsappProductExtractionJobs.status, "pending"),
    gt(whatsappProductExtractionJobs.nextRunAt, now),
    or(
      eq(whatsappProductExtractionJobs.reasonCode, "PAUSED_AI_QUOTA"),
      sql`${whatsappProductExtractionJobs.lastError} like ${`${QUOTA_EXHAUSTED_REASON_PREFIX}%`}`,
    ),
  );
}

/** Caller holds the subscription row lock, as do the meter and plan changes. */
export async function recoverExtractionQuotaPause(
  transaction: Pick<typeof db, "select" | "update">,
  workspaceId: string,
  subscription: SubscriptionRow,
  now: Date,
): Promise<boolean> {
  const entitlements = entitlementsForRow(subscription, now);
  const [usage] = await transaction.select({ used: workspaceSubscriptionUsage.aiGenerations })
    .from(workspaceSubscriptionUsage)
    .where(and(
      eq(workspaceSubscriptionUsage.workspaceId, workspaceId),
      eq(workspaceSubscriptionUsage.periodKey, entitlements.periodKey),
    )).limit(1);
  if ((usage?.used ?? 0) >= entitlements.plan.limits.aiGenerations) return false;

  // Do not reset processing, terminal, unrelated, or already-due jobs. Preserve
  // unrelated errors on jobs paused as a side effect of another job's refusal.
  await transaction.update(whatsappProductExtractionJobs).set({
    nextRunAt: now,
    reasonCode: sql`case when ${whatsappProductExtractionJobs.reasonCode} = 'PAUSED_AI_QUOTA' then null else ${whatsappProductExtractionJobs.reasonCode} end`,
    lastError: sql`case when ${whatsappProductExtractionJobs.lastError} like ${`${QUOTA_EXHAUSTED_REASON_PREFIX}%`} then null else ${whatsappProductExtractionJobs.lastError} end`,
    updatedAt: now,
  }).where(pendingQuotaPause(workspaceId, now));
  return true;
}

/** Recheck a stored pause without spending an AI call. The meter remains
 * authoritative when a resumed job actually runs. This periodic recheck also
 * repairs an old in-flight denial that lands after a plan change. */
export async function hasActiveExtractionQuotaPause(
  workspaceId: string,
  now = new Date(),
): Promise<boolean> {
  const [paused] = await db.select({ id: whatsappProductExtractionJobs.id })
    .from(whatsappProductExtractionJobs).where(pendingQuotaPause(workspaceId, now)).limit(1);
  if (!paused) return false;

  return db.transaction(async (transaction) => {
    const [subscription] = await transaction.select().from(workspaceSubscriptions)
      .where(eq(workspaceSubscriptions.workspaceId, workspaceId)).for("update").limit(1);
    if (!subscription) return true;
    return !(await recoverExtractionQuotaPause(transaction, workspaceId, subscription, now));
  });
}

// Also revisit pauses for workspaces without selected groups. A bounded,
// rotating scan closes the race where an old in-flight refusal is written
// after the plan-change transaction has already recovered pending jobs.
let recoveryCursor: string | undefined;
let nextRecoveryScan = 0;
export async function recoverStaleExtractionQuotaPauses(now = new Date()): Promise<void> {
  if (now.getTime() < nextRecoveryScan) return;
  nextRecoveryScan = now.getTime() + 60_000;
  const page = async (after?: string) => db.selectDistinct({ workspaceId: whatsappProductExtractionJobs.workspaceId })
    .from(whatsappProductExtractionJobs)
    .where(and(
      eq(whatsappProductExtractionJobs.status, "pending"),
      gt(whatsappProductExtractionJobs.nextRunAt, now),
      or(
        eq(whatsappProductExtractionJobs.reasonCode, "PAUSED_AI_QUOTA"),
        sql`${whatsappProductExtractionJobs.lastError} like ${`${QUOTA_EXHAUSTED_REASON_PREFIX}%`}`,
      ),
      after ? gt(whatsappProductExtractionJobs.workspaceId, after) : undefined,
    )).orderBy(asc(whatsappProductExtractionJobs.workspaceId)).limit(20);
  let rows = await page(recoveryCursor);
  if (recoveryCursor && rows.length === 0) rows = await page();
  recoveryCursor = rows.at(-1)?.workspaceId;
  for (const row of rows) await hasActiveExtractionQuotaPause(row.workspaceId, now);
}
