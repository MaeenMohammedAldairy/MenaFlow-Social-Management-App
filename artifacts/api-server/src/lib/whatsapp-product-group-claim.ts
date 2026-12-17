import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { db, menaWhatsAppMessages, whatsappProductExtractionJobs } from "@workspace/db";
import { whatsappProductJobClaimCondition } from "./whatsapp-product-job-claim.ts";

function isLockNotAvailableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const direct = (error as { code?: unknown }).code;
  if (direct === "55P03") return true;
  const cause = (error as { cause?: unknown }).cause;
  return (
    Boolean(cause && typeof cause === "object") &&
    (cause as { code?: unknown }).code === "55P03"
  );
}

/** Elect one active model caller for overlapping confirmed groups. Locks are
 * held only during this transaction, never across network/AI calls. All workers
 * must use this protocol; older deployments do not participate. */
export async function claimWhatsAppProductGroupExtraction(
  job: typeof whatsappProductExtractionJobs.$inferSelect,
  memberIds: readonly string[],
): Promise<"acquired" | "busy" | "lost"> {
  const members = [...new Set(memberIds)].sort();
  if (!members.length) return "lost";
  const releaseAsBusy = async (
    executor: Pick<typeof db, "update">,
    now: Date,
  ): Promise<"busy" | "lost"> => {
    const updated = await executor
      .update(whatsappProductExtractionJobs)
      .set({
        status: "pending",
        stage: "received",
        claimToken: null,
        deadLetterAt: null,
        attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
        nextRunAt: new Date(now.getTime() + 5_000),
        updatedAt: now,
      })
      .where(
        and(
          whatsappProductJobClaimCondition(job),
          eq(whatsappProductExtractionJobs.requestGeneration, job.requestGeneration),
        ),
      )
      .returning({ id: whatsappProductExtractionJobs.id });
    return updated.length ? "busy" : "lost";
  };

  try {
    return await db.transaction(async (tx) => {
      // Consistent ordering + NOWAIT makes overlapping (including newly merged)
      // bundles fail fast back to the queue instead of pinning a pool slot while
      // waiting on another worker's row lock.
      const locked = await tx.select({ id: menaWhatsAppMessages.id })
        .from(menaWhatsAppMessages).where(and(
          eq(menaWhatsAppMessages.workspaceId, job.workspaceId),
          inArray(menaWhatsAppMessages.id, members),
        )).orderBy(asc(menaWhatsAppMessages.id)).for("update", { noWait: true });
      if (locked.length !== members.length) return "lost";
      const [other] = await tx.select({ id: whatsappProductExtractionJobs.id })
        .from(whatsappProductExtractionJobs).where(and(
          eq(whatsappProductExtractionJobs.workspaceId, job.workspaceId),
          inArray(whatsappProductExtractionJobs.messageId, members),
          eq(whatsappProductExtractionJobs.status, "processing"),
          eq(whatsappProductExtractionJobs.stage, "extraction"),
          ne(whatsappProductExtractionJobs.id, job.id),
        )).limit(1);
      const now = new Date();
      if (other) return releaseAsBusy(tx, now);
      const updated = await tx.update(whatsappProductExtractionJobs).set({
        stage: "extraction", lastError: null, updatedAt: now,
      }).where(and(
        whatsappProductJobClaimCondition(job),
        eq(whatsappProductExtractionJobs.requestGeneration, job.requestGeneration),
      )).returning({ id: whatsappProductExtractionJobs.id });
      return updated.length ? "acquired" : "lost";
    });
  } catch (error) {
    if (!isLockNotAvailableError(error)) throw error;
    return releaseAsBusy(db, new Date());
  }
}
