import { randomUUID } from "node:crypto";
import { and, desc, eq, gte } from "drizzle-orm";
import type { Request, RequestHandler, Response } from "express";
import {
  db,
  menaProductChanges,
  menaProductExtractionEvents,
} from "@workspace/db";
import { requestWorkspaceContext } from "./workspace-context.ts";
import { canWriteProducts, isLocalAuthDisabled } from "./owner-access.ts";
import { sanitizeJsonbValue } from "./product-extraction-reasons.ts";

/**
 * Product writes change what the auto-reply and order intake will tell
 * customers. Membership alone is too weak: `canWriteProducts` (owner, and the
 * as-yet unassigned `admin`) decides, while the existing local offline
 * development mode stays usable.
 */
export const requireProductWriter: RequestHandler = (req, res, next) => {
  const context = requestWorkspaceContext(req);
  if (!context) {
    res.status(401).json({ error: "WORKSPACE_CONTEXT_MISSING" });
    return;
  }
  if (isLocalAuthDisabled()) {
    next();
    return;
  }
  if (!canWriteProducts(context.role)) {
    res.status(403).json({ error: "يجب أن تكون مالك المساحة أو مديراً لتعديل المنتجات." });
    return;
  }
  next();
};

export function productWriterId(req: Request): string | null {
  return requestWorkspaceContext(req)?.userId ?? null;
}

export type RecordedChange = {
  workspaceId: string;
  productId: string;
  field: string;
  before: unknown;
  after: unknown;
  sourceType?: "manual" | "extraction" | "order" | "publication";
  sourceId?: string | null;
  actorId?: string | null;
};

export async function recordProductChanges(
  changes: readonly RecordedChange[],
): Promise<void> {
  if (!changes.length) return;
  await db.insert(menaProductChanges).values(
    changes.map((change) => ({
      id: randomUUID(),
      workspaceId: change.workspaceId,
      productId: change.productId,
      field: change.field,
      beforeValue: (change.before ?? null) as never,
      afterValue: (change.after ?? null) as never,
      sourceType: change.sourceType ?? "manual",
      sourceId: change.sourceId ?? null,
      actorId: change.actorId ?? null,
    })),
  );
}

/**
 * How often the same waiting transition may be recorded for the same job.
 *
 * A job waiting on media or association re-enters its waiting state on every
 * claim cycle, and each re-entry wrote an event: 70% of the live events table
 * was `WAITING_ASSOCIATION` repetitions saying nothing new. The first entry
 * into a wait is always recorded; repeats inside the window are the same
 * fact, so they are coalesced. Terminal and failure events are never
 * throttled.
 */
export const WAITING_EVENT_THROTTLE_MS = 6 * 60 * 60_000;

/**
 * Whether an event should be written, given when the same waiting event was
 * last recorded for the job (`null` = never). Only WAITING_* repeats inside
 * the window are coalesced; everything else always records.
 */
export function shouldRecordExtractionEvent(
  event: string,
  latestWaitingAtMs: number | null,
  nowMs: number,
): boolean {
  if (!event.startsWith("EXTRACTION_WAITING_")) return true;
  if (latestWaitingAtMs === null) return true;
  return nowMs - latestWaitingAtMs >= WAITING_EVENT_THROTTLE_MS;
}

export async function recordExtractionEvent(input: {
  workspaceId: string;
  event: string;
  jobId?: string | null;
  suggestionId?: string | null;
  context?: Record<string, unknown>;
}): Promise<void> {
  if (input.jobId && input.event.startsWith("EXTRACTION_WAITING_")) {
    try {
      const [latest] = await db
        .select({ createdAt: menaProductExtractionEvents.createdAt })
        .from(menaProductExtractionEvents)
        .where(
          and(
            eq(menaProductExtractionEvents.workspaceId, input.workspaceId),
            eq(menaProductExtractionEvents.jobId, input.jobId),
            eq(menaProductExtractionEvents.event, input.event),
            gte(
              menaProductExtractionEvents.createdAt,
              new Date(Date.now() - WAITING_EVENT_THROTTLE_MS),
            ),
          ),
        )
        .orderBy(desc(menaProductExtractionEvents.createdAt))
        .limit(1);
      if (
        shouldRecordExtractionEvent(
          input.event,
          latest ? latest.createdAt.getTime() : null,
          Date.now(),
        ) === false
      ) {
        return;
      }
    } catch {
      // The throttle is bookkeeping, not a gate: a failed lookup must never
      // lose the event itself.
    }
  }
  await db.insert(menaProductExtractionEvents).values({
    id: randomUUID(),
    workspaceId: input.workspaceId,
    jobId: input.jobId ?? null,
    suggestionId: input.suggestionId ?? null,
    event: input.event,
    context: sanitizeJsonbValue(input.context ?? {}) as never,
  });
}

/** Shared error response for cross-workspace or missing records. */
export function notFound(res: Response, message = "غير موجود"): void {
  res.status(404).json({ error: message });
}
