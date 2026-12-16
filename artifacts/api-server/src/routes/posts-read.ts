import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  lte,
  lt,
  or,
  sql,
} from "drizzle-orm";
import {
  db,
  menaPostActivityEvents,
  menaPostMetricSnapshots,
  menaPostPublications,
  menaWhatsAppGroupSelections,
  posts,
} from "@workspace/db";

import { Router, type IRouter } from "express";
import { requireOwnerId } from "../lib/owner-access.ts";
import {
  requireWorkspace,
  requestWorkspaceId,
} from "../lib/workspace-context.ts";

import { subscribeToPostChanges } from "../lib/post-events.ts";
import { retainPostChangePoller } from "../lib/post-change-poller.ts";
import { postMetricsForPostIds } from "../lib/post-metrics.ts";
import { logger } from "../lib/logger.ts";
import { safePostHistoryDetails } from "../lib/post-history.ts";
import { isoOrNull } from "../lib/date-values.ts";
import {
  normalizePostReportSummary,
  parsePostReportRange,
  postReportCutoff,
} from "../lib/post-report-summary.ts";

const router: IRouter = Router();
import {
  normalizePostMediaUrls,
  toIso,
  workspaceMediaIds,
  responseForRow,
} from "./posts-domain.ts";

const POSTS_LIST_DEFAULT_LIMIT = 200;
const POSTS_LIST_MAX_LIMIT = 500;

function parseBoundedPostsLimit(raw: unknown): number {
  if (typeof raw !== "string" && typeof raw !== "number") {
    return POSTS_LIST_DEFAULT_LIMIT;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) return POSTS_LIST_DEFAULT_LIMIT;
  return Math.min(value, POSTS_LIST_MAX_LIMIT);
}

/**
 * Ceiling on the offset path, in rows.
 *
 * Deep offsets are the expensive kind of pagination: PostgreSQL walks and
 * discards every skipped row, so `offset=999999999` is a cheap way to load the
 * database. `/posts/page` is the cursor endpoint for deep navigation; this path
 * is capped at a shallow depth, and the cap is a named constant so the bound is
 * visible rather than implied. Ten thousand rows is twenty pages at the maximum
 * limit of 500 — past that, a client should be cursoring.
 */
const POSTS_MAX_OFFSET = 10_000;

function parsePostsOffset(raw: unknown): number {
  if (typeof raw !== "string" && typeof raw !== "number") return 0;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) return 0;
  return Math.min(value, POSTS_MAX_OFFSET);
}

router.get("/posts", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;

  try {
    const limit = parseBoundedPostsLimit(req.query.limit);
    const offset = parsePostsOffset(req.query.offset);
    const requestHost = req.get("host");
    const requestOrigin = requestHost
      ? `${req.protocol}://${requestHost}`
      : undefined;
    const [fetched, groupSelections] = await Promise.all([
      db
        .select()
        .from(posts)
        .where(eq(posts.workspaceId, workspaceId))
        .orderBy(desc(posts.createdAt))
        .limit(limit + 1)
        .offset(offset),
      db
        .select({
          groupJid: menaWhatsAppGroupSelections.groupJid,
          groupName: menaWhatsAppGroupSelections.groupName,
        })
        .from(menaWhatsAppGroupSelections)
        .where(eq(menaWhatsAppGroupSelections.workspaceId, workspaceId)),
    ]);
    const truncated = fetched.length > limit;
    const list = truncated ? fetched.slice(0, limit) : fetched;
    res.setHeader("X-Posts-Limit", String(limit));
    res.setHeader("X-Posts-Offset", String(offset));
    if (truncated) res.setHeader("X-Posts-Truncated", "true");
    const groupNames = new Map(
      groupSelections.map(({ groupJid, groupName }) => [groupJid, groupName]),
    );
    const allMediaIds = list.flatMap((row) =>
      normalizePostMediaUrls(row.mediaUrls),
    );
    const [authorizedMediaIds, metrics] = await Promise.all([
      workspaceMediaIds(workspaceId, allMediaIds),
      postMetricsForPostIds(list.map((row) => row.id)),
    ]);

    res.json(
      await Promise.all(
        list.map((row) =>
          responseForRow(
            row,
            workspaceId,
            row.sourceGroupJid ? groupNames.get(row.sourceGroupJid) : undefined,
            authorizedMediaIds,
            requestOrigin,
            metrics.get(row.id),
          ),
        ),
      ),
    );
  } catch (error) {
    logger.error({ error }, "Error fetching posts");
    res.status(500).json({ error: "تعذر تحميل المنشورات." });
  }
});

router.post("/posts/known-ids", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;
  const body =
    req.body && typeof req.body === "object" && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};
  if (
    !Array.isArray(body.ids) ||
    body.ids.length > 1000 ||
    body.ids.some(
      (id) => typeof id !== "string" || id.length === 0 || id.length > 150,
    )
  ) {
    res.status(400).json({ error: "قائمة معرّفات المنشورات غير صالحة." });
    return;
  }
  const ids = [...new Set(body.ids as string[])];
  if (ids.length === 0) {
    res.json({ ids: [] });
    return;
  }
  try {
    const rows = await db
      .select({ id: posts.id })
      .from(posts)
      .where(and(eq(posts.workspaceId, workspaceId), inArray(posts.id, ids)));
    res.json({ ids: rows.map((row) => row.id) });
  } catch (error) {
    logger.error({ error }, "Error checking cached post IDs");
    res.status(500).json({ error: "تعذر التحقق من المنشورات المحفوظة." });
  }
});

router.get("/posts/:id/analytics", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;
  const postId = typeof req.params.id === "string" ? req.params.id.trim() : "";
  if (!postId || postId.length > 150) {
    res.status(400).json({ error: "معرّف المنشور غير صالح." });
    return;
  }
  const parseDate = (value: unknown): Date | null | "invalid" => {
    if (value === undefined) return null;
    if (typeof value !== "string") return "invalid";
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? "invalid" : parsed;
  };
  const from = parseDate(req.query.from);
  const to = parseDate(req.query.to);
  const channel = req.query.channel;
  const accountId = req.query.accountId;
  if (
    from === "invalid" ||
    to === "invalid" ||
    (from && to && from > to) ||
    (channel !== undefined &&
      channel !== "facebook" &&
      channel !== "instagram") ||
    (accountId !== undefined &&
      (typeof accountId !== "string" ||
        accountId.length === 0 ||
        accountId.length > 150))
  ) {
    res.status(400).json({ error: "فترة أو نطاق التحليلات غير صالح." });
    return;
  }
  try {
    const [post] = await db
      .select({ id: posts.id })
      .from(posts)
      .where(and(eq(posts.id, postId), eq(posts.workspaceId, workspaceId)))
      .limit(1);
    if (!post) {
      res
        .status(404)
        .json({ error: "المنشور غير موجود في مساحة العمل الحالية." });
      return;
    }
    const publicationFilters = [
      eq(menaPostPublications.workspaceId, workspaceId),
      eq(menaPostPublications.postId, postId),
    ];
    if (channel === "facebook" || channel === "instagram") {
      publicationFilters.push(eq(menaPostPublications.channel, channel));
    }
    if (typeof accountId === "string") {
      publicationFilters.push(eq(menaPostPublications.accountId, accountId));
    }
    const publications = await db
      .select()
      .from(menaPostPublications)
      .where(and(...publicationFilters))
      .orderBy(
        asc(menaPostPublications.channel),
        asc(menaPostPublications.accountId),
      );
    if (publications.length === 0) {
      res.json({ postId, publications: [], truncated: false });
      return;
    }
    const snapshotFilters = [
      eq(menaPostMetricSnapshots.workspaceId, workspaceId),
      inArray(
        menaPostMetricSnapshots.publicationId,
        publications.map((publication) => publication.id),
      ),
    ];
    if (from)
      snapshotFilters.push(gte(menaPostMetricSnapshots.collectedAt, from));
    if (to) snapshotFilters.push(lte(menaPostMetricSnapshots.collectedAt, to));
    const snapshots = await db
      .select()
      .from(menaPostMetricSnapshots)
      .where(and(...snapshotFilters))
      .orderBy(
        asc(menaPostMetricSnapshots.collectedAt),
        asc(menaPostMetricSnapshots.metricName),
        asc(menaPostMetricSnapshots.publicationId),
      )
      .limit(5001);
    const truncated = snapshots.length > 5000;
    const snapshotPage = snapshots.slice(0, 5000);
    const byPublication = new Map<string, typeof snapshotPage>();
    for (const snapshot of snapshotPage) {
      const rows = byPublication.get(snapshot.publicationId) ?? [];
      rows.push(snapshot);
      byPublication.set(snapshot.publicationId, rows);
    }
    res.json({
      postId,
      truncated,
      publications: publications.map((publication) => ({
        id: publication.id,
        channel: publication.channel,
        accountId: publication.accountId,
        platformPostId: publication.platformPostId,
        permalinkUrl: publication.permalinkUrl,
        publishedAt: isoOrNull(publication.publishedAt),
        lastSyncedAt: isoOrNull(publication.lastSyncedAt),
        syncStatus: publication.syncStatus,
        // `collected_at` is NOT NULL, but a driver returning an unparseable
        // value must not crash the whole history response. Drop that single
        // point instead of serializing an invalid timestamp.
        metrics: (byPublication.get(publication.id) ?? []).flatMap(
          (snapshot) => {
            const collectedAt = isoOrNull(snapshot.collectedAt);
            return collectedAt === null
              ? []
              : [
                  {
                    name: snapshot.metricName,
                    value: snapshot.metricValue,
                    availability: snapshot.availability,
                    collectedAt,
                    sourceAt: isoOrNull(snapshot.sourceAt),
                    sourceMetricName: snapshot.sourceMetricName,
                    sourceMetadata: snapshot.sourceMetadata,
                  },
                ];
          },
        ),
      })),
    });
  } catch (error) {
    logger.error(
      { error, workspaceId, postId },
      "Error fetching post analytics history",
    );
    res.status(500).json({ error: "تعذّر تحميل سجل تحليلات المنشور." });
  }
});

router.get("/posts/report-summary", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;
  const range = parsePostReportRange(req.query.range);
  if (!range) {
    res.status(400).json({ error: "فترة التقرير غير صالحة." });
    return;
  }

  try {
    const cutoff = postReportCutoff(range);
    const filters = [eq(posts.workspaceId, workspaceId)];
    if (cutoff) {
      filters.push(
        sql`COALESCE(${posts.sourceMessageDate}, ${posts.createdAt}) >= ${cutoff}`,
      );
    }
    const [row] = await db
      .select({
        total: sql<number>`count(*)::int`,
        draft: sql<number>`count(*) filter (where ${posts.status} = 'draft')::int`,
        review: sql<number>`count(*) filter (where ${posts.status} = 'review')::int`,
        scheduled: sql<number>`count(*) filter (where ${posts.status} = 'scheduled')::int`,
        approved: sql<number>`count(*) filter (where ${posts.status} = 'approved')::int`,
        publishing: sql<number>`count(*) filter (where ${posts.status} = 'publishing')::int`,
        published: sql<number>`count(*) filter (where ${posts.status} = 'published')::int`,
        failed: sql<number>`count(*) filter (where ${posts.status} = 'failed')::int`,
        instagram: sql<number>`count(*) filter (where ${posts.channels} ? 'instagram')::int`,
        facebook: sql<number>`count(*) filter (where ${posts.channels} ? 'facebook')::int`,
        whatsapp: sql<number>`count(*) filter (where ${posts.channels} ? 'whatsapp')::int`,
      })
      .from(posts)
      .where(and(...filters));
    res.json(normalizePostReportSummary(row));
  } catch (error) {
    logger.error(
      { errorName: error instanceof Error ? error.name : "UnknownError" },
      "Failed to fetch post report summary",
    );
    res.status(500).json({ error: "تعذر تحميل ملخص التقارير." });
  }
});

router.get("/posts/page", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;

  const requestedLimit = Number(req.query.limit ?? 20);
  if (
    !Number.isInteger(requestedLimit) ||
    requestedLimit < 1 ||
    requestedLimit > 50
  ) {
    res.status(400).json({ error: "حجم الصفحة يجب أن يكون بين 1 و50." });
    return;
  }

  let cursor: { createdAt: Date; id: string } | null = null;
  if (typeof req.query.cursor === "string") {
    try {
      const value = JSON.parse(
        Buffer.from(req.query.cursor, "base64url").toString("utf8"),
      );
      if (
        !value ||
        typeof value.createdAt !== "string" ||
        typeof value.id !== "string" ||
        !value.id
      )
        throw new Error("INVALID_POST_CURSOR");
      const createdAt = new Date(value.createdAt);
      if (Number.isNaN(createdAt.getTime()))
        throw new Error("INVALID_POST_CURSOR");
      cursor = { createdAt, id: value.id };
    } catch {
      res.status(400).json({ error: "مؤشر الصفحة غير صالح." });
      return;
    }
  }

  try {
    const requestHost = req.get("host");
    const requestOrigin = requestHost
      ? `${req.protocol}://${requestHost}`
      : undefined;
    const filters = [eq(posts.workspaceId, workspaceId)];
    if (cursor) {
      const cursorFilter = or(
        lt(posts.createdAt, cursor.createdAt),
        and(eq(posts.createdAt, cursor.createdAt), lt(posts.id, cursor.id)),
      );
      if (cursorFilter) filters.push(cursorFilter);
    }
    const [rows, groupSelections] = await Promise.all([
      db
        .select()
        .from(posts)
        .where(and(...filters))
        .orderBy(desc(posts.createdAt), desc(posts.id))
        .limit(requestedLimit + 1),
      db
        .select({
          groupJid: menaWhatsAppGroupSelections.groupJid,
          groupName: menaWhatsAppGroupSelections.groupName,
        })
        .from(menaWhatsAppGroupSelections)
        .where(eq(menaWhatsAppGroupSelections.workspaceId, workspaceId)),
    ]);
    const hasMore = rows.length > requestedLimit;
    const pageRows = rows.slice(0, requestedLimit);
    const groupNames = new Map(
      groupSelections.map(({ groupJid, groupName }) => [groupJid, groupName]),
    );
    const mediaIds = pageRows.flatMap((row) =>
      normalizePostMediaUrls(row.mediaUrls),
    );
    const [authorizedMediaIds, metrics] = await Promise.all([
      workspaceMediaIds(workspaceId, mediaIds),
      postMetricsForPostIds(pageRows.map((row) => row.id)),
    ]);
    const items = await Promise.all(
      pageRows.map((row) =>
        responseForRow(
          row,
          workspaceId,
          row.sourceGroupJid ? groupNames.get(row.sourceGroupJid) : undefined,
          authorizedMediaIds,
          requestOrigin,
          metrics.get(row.id),
        ),
      ),
    );
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && lastRow
        ? Buffer.from(
            JSON.stringify({
              createdAt: toIso(lastRow.createdAt),
              id: lastRow.id,
            }),
          ).toString("base64url")
        : null;
    res.json({ items, nextCursor });
  } catch (error) {
    logger.error({ error }, "Error fetching posts page");
    res.status(500).json({ error: "تعذر تحميل المنشورات." });
  }
});

const MAX_SSE_CONNECTIONS_PER_WORKSPACE = 10;
const MAX_SSE_CONNECTIONS_GLOBAL = 500;
const sseConnectionsByWorkspace = new Map<string, number>();
let activeSseConnections = 0;

export function resetPostEventsCountersForTest(): void {
  sseConnectionsByWorkspace.clear();
  activeSseConnections = 0;
}

router.get("/posts/events", requireWorkspace, (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;

  const workspaceCount = sseConnectionsByWorkspace.get(workspaceId) ?? 0;
  if (
    workspaceCount >= MAX_SSE_CONNECTIONS_PER_WORKSPACE ||
    activeSseConnections >= MAX_SSE_CONNECTIONS_GLOBAL
  ) {
    res.status(429).json({
      error: "عدد اتصالات التحديث الفوري المفتوحة كبير جدًا. أغلق بعض النوافذ وحاول مجددًا.",
      code: "SSE_TOO_MANY_CONNECTIONS",
    });
    return;
  }
  activeSseConnections += 1;
  sseConnectionsByWorkspace.set(workspaceId, workspaceCount + 1);

  const safeWrite = (chunk: string) => {
    if (!res.writableEnded && !res.destroyed) {
      res.write(chunk);
    }
  };

  res.status(200);
  res.set({
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Content-Type": "text/event-stream",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  safeWrite("retry: 5000\n\n");
  const heartbeat = setInterval(() => {
    safeWrite(": keep-alive\n\n");
  }, 25_000);
  heartbeat.unref?.();
  const unsubscribeOwner = subscribeToPostChanges(ownerId, () => {
    safeWrite("event: posts_changed\ndata: {}\n\n");
  });
  const unsubscribeWorkspace = subscribeToPostChanges(workspaceId, () => {
    safeWrite("event: posts_changed\ndata: {}\n\n");
  });
  // `notifyPostsChanged` only reaches streams held by this process. A publish
  // that a worker — or another API instance — finished never gets here, so the
  // stream also watches the table while somebody is listening.
  const releasePoller = retainPostChangePoller();
  let closed = false;
  res.on("close", () => {
    if (closed) return;
    closed = true;
    activeSseConnections = Math.max(0, activeSseConnections - 1);
    const remaining = (sseConnectionsByWorkspace.get(workspaceId) ?? 1) - 1;
    if (remaining <= 0) sseConnectionsByWorkspace.delete(workspaceId);
    else sseConnectionsByWorkspace.set(workspaceId, remaining);
    clearInterval(heartbeat);
    unsubscribeOwner();
    unsubscribeWorkspace();
    releasePoller();
  });
});

router.get("/posts/:id/history", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;
  const postId = typeof req.params.id === "string" ? req.params.id.trim() : "";
  if (!postId || postId.length > 150) {
    res.status(400).json({ error: "معرّف المنشور غير صالح." });
    return;
  }
  try {
    const [post] = await db
      .select({ id: posts.id })
      .from(posts)
      .where(and(eq(posts.id, postId), eq(posts.workspaceId, workspaceId)))
      .limit(1);
    if (!post) {
      res
        .status(404)
        .json({ error: "المنشور غير موجود في مساحة العمل الحالية." });
      return;
    }
    const events = await db
      .select({
        id: menaPostActivityEvents.id,
        eventType: menaPostActivityEvents.eventType,
        channel: menaPostActivityEvents.channel,
        actorId: menaPostActivityEvents.actorId,
        occurredAt: menaPostActivityEvents.occurredAt,
        details: menaPostActivityEvents.details,
      })
      .from(menaPostActivityEvents)
      .where(
        and(
          eq(menaPostActivityEvents.workspaceId, workspaceId),
          eq(menaPostActivityEvents.postId, postId),
        ),
      )
      .orderBy(
        desc(menaPostActivityEvents.occurredAt),
        desc(menaPostActivityEvents.id),
      )
      .limit(100);
    res.json({
      postId,
      events: events.map((event) => ({
        ...event,
        occurredAt: toIso(event.occurredAt),
        details: safePostHistoryDetails(event.details),
      })),
    });
  } catch (error) {
    logger.error({ error, postId }, "Error fetching post history");
    res.status(500).json({ error: "تعذّر تحميل سجل المنشور." });
  }
});

router.get("/posts/:id", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;
  const postId = typeof req.params.id === "string" ? req.params.id.trim() : "";
  if (!postId || postId.length > 150) {
    res.status(400).json({ error: "معرّف المنشور غير صالح." });
    return;
  }

  try {
    const requestHost = req.get("host");
    const requestOrigin = requestHost
      ? `${req.protocol}://${requestHost}`
      : undefined;
    const [row] = await db
      .select()
      .from(posts)
      .where(and(eq(posts.id, postId), eq(posts.workspaceId, workspaceId)))
      .limit(1);
    if (!row) {
      res
        .status(404)
        .json({ error: "المنشور غير موجود في مساحة العمل الحالية." });
      return;
    }

    const allMediaIds = normalizePostMediaUrls(row.mediaUrls);
    const [authorizedMediaIds, metrics, groupSelection] = await Promise.all([
      workspaceMediaIds(workspaceId, allMediaIds),
      postMetricsForPostIds([row.id]),
      row.sourceGroupJid
        ? db
            .select({ groupName: menaWhatsAppGroupSelections.groupName })
            .from(menaWhatsAppGroupSelections)
            .where(
              and(
                eq(menaWhatsAppGroupSelections.workspaceId, workspaceId),
                eq(menaWhatsAppGroupSelections.groupJid, row.sourceGroupJid),
              ),
            )
            .limit(1)
            .then((rows) => rows[0]?.groupName)
        : Promise.resolve(undefined),
    ]);

    res.json(
      await responseForRow(
        row,
        workspaceId,
        groupSelection,
        authorizedMediaIds,
        requestOrigin,
        metrics.get(row.id),
      ),
    );
  } catch (error) {
    logger.error({ error, postId }, "Error fetching post");
    res.status(500).json({ error: "تعذر تحميل المنشور." });
  }
});

export default router;
