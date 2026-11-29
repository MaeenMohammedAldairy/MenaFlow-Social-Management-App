import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { db, menaWhatsAppMessages, whatsappProductExtractionJobs } from "@workspace/db";
import { whatsappProductJobClaimCondition } from "./whatsapp-product-job-claim.ts";

/** Elect one active model caller for overlapping confirmed groups. Locks are
 * held only during this transaction, never across network/AI calls. All workers
 * must use this protocol; older deployments do not participate. */
export async function claimWhatsAppProductGroupExtraction(
  job: typeof whatsappProductExtractionJobs.$inferSelect,
  memberIds: readonly string[],
): Promise<"acquired" | "busy" | "lost"> {
  const members = [...new Set(memberIds)].sort();
  if (!members.length) return "lost";
  return db.transaction(async (tx) => {
    // Consistent ordering makes overlapping (including newly merged) bundles
    // serialize without holding a connection for the duration of an AI call.
    const locked = await tx.select({ id: menaWhatsAppMessages.id })
      .from(menaWhatsAppMessages).where(and(
        eq(menaWhatsAppMessages.workspaceId, job.workspaceId),
        inArray(menaWhatsAppMessages.id, members),
      )).orderBy(asc(menaWhatsAppMessages.id)).for("update");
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
    const updated = await tx.update(whatsappProductExtractionJobs).set(other ? {
      status: "pending", stage: "received", claimToken: null,
      attempts: sql`greatest(${whatsappProductExtractionJobs.attempts} - 1, 0)`,
      nextRunAt: new Date(now.getTime() + 5_000), updatedAt: now,
    } : {
      stage: "extraction", lastError: null, updatedAt: now,
    }).where(and(
      whatsappProductJobClaimCondition(job),
      eq(whatsappProductExtractionJobs.requestGeneration, job.requestGeneration),
    )).returning({ id: whatsappProductExtractionJobs.id });
    if (!updated.length) return "lost";
    return other ? "busy" : "acquired";
  });
}
