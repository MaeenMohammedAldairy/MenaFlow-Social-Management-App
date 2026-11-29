import { and, eq, isNull, type SQL } from "drizzle-orm";
import { whatsappProductExtractionJobs } from "@workspace/db";

/** Scope every worker write to the claim that started it. */
export function whatsappProductJobClaimCondition(
  job: Pick<typeof whatsappProductExtractionJobs.$inferSelect, "id" | "workspaceId" | "claimToken">,
): SQL {
  return and(
    eq(whatsappProductExtractionJobs.id, job.id),
    eq(whatsappProductExtractionJobs.workspaceId, job.workspaceId),
    job.claimToken
      ? and(
          eq(whatsappProductExtractionJobs.status, "processing"),
          eq(whatsappProductExtractionJobs.claimToken, job.claimToken),
        )
      : isNull(whatsappProductExtractionJobs.claimToken),
  )!;
}
