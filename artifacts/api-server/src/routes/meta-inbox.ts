import { and, desc, eq, isNull, lt, max, or } from "drizzle-orm";
import { Router } from "express";
import {
  db,
  menaMetaAutoReplyJobs,
  menaMetaConnections,
  menaMetaInboxItems,
  menaMetaWebhookSubscriptions,
} from "@workspace/db";
import { metaConnectionAccessToken } from "../lib/meta-connection-token.ts";
import { getMetaGraphVersion } from "../lib/meta-graph-config";
import { metaString, metaWebhookCallbackUrl } from "../lib/meta-inbox-utils";
import { requireOwnerId } from "../lib/owner-access";
import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context";
import {
  encodeMetaInboxCursor,
  parseMetaInboxCursor,
} from "../lib/meta-inbox-pagination";
import { logger } from "../lib/logger.ts";

const router = Router();
const MAX_PROFILE_LOOKUPS_PER_REQUEST = 10;
const PROFILE_NOT_AVAILABLE_COOLDOWN_MS = 30 * 60_000;
const PROFILE_TRANSIENT_FAILURE_COOLDOWN_MS = 2 * 60_000;
const MAX_PROFILE_COOLDOWN_CACHE_ENTRIES = 2_000;

const profileLookupCooldownUntil = new Map<string, number>();

function profileLookupCacheKey(
  workspaceId: string,
  platform: "facebook" | "instagram",
  actorId: string,
): string {
  return `${workspaceId}:${platform}:${actorId}`;
}

export function shouldSkipActorProfileLookup(
  workspaceId: string,
  platform: "facebook" | "instagram",
  actorId: string,
  now = Date.now(),
): boolean {
  const key = profileLookupCacheKey(workspaceId, platform, actorId);
  const until = profileLookupCooldownUntil.get(key);
  if (until === undefined) return false;
  if (until <= now) {
    profileLookupCooldownUntil.delete(key);
    return false;
  }
  return true;
}

export function recordActorProfileLookupCooldown(
  workspaceId: string,
  platform: "facebook" | "instagram",
  actorId: string,
  cooldownMs: number,
  now = Date.now(),
): void {
  const key = profileLookupCacheKey(workspaceId, platform, actorId);
  profileLookupCooldownUntil.set(key, now + cooldownMs);
  if (profileLookupCooldownUntil.size > MAX_PROFILE_COOLDOWN_CACHE_ENTRIES) {
    for (const [entryKey, expiresAt] of profileLookupCooldownUntil) {
      if (expiresAt <= now) {
        profileLookupCooldownUntil.delete(entryKey);
      }
      if (
        profileLookupCooldownUntil.size <=
        MAX_PROFILE_COOLDOWN_CACHE_ENTRIES / 2
      ) {
        break;
      }
    }
    while (
      profileLookupCooldownUntil.size > MAX_PROFILE_COOLDOWN_CACHE_ENTRIES
    ) {
      const oldestKey = profileLookupCooldownUntil.keys().next().value;
      if (oldestKey === undefined) break;
      profileLookupCooldownUntil.delete(oldestKey);
    }
  }
}

export function clearActorProfileLookupCooldownForTest(): void {
  profileLookupCooldownUntil.clear();
}

async function resolveMissingActorNames(
  items: Array<{ item: typeof menaMetaInboxItems.$inferSelect }>,
  connection: typeof menaMetaConnections.$inferSelect | undefined,
  workspaceId: string,
): Promise<void> {
  if (!connection) return;

  const now = Date.now();
  const pending = new Map<
    string,
    { platform: "facebook" | "instagram"; actorId: string }
  >();
  for (const { item } of items) {
    if (
      !item.actorName &&
      item.actorId &&
      !shouldSkipActorProfileLookup(
        workspaceId,
        item.platform,
        item.actorId,
        now,
      )
    ) {
      pending.set(`${item.platform}:${item.actorId}`, {
        platform: item.platform,
        actorId: item.actorId,
      });
    }
    if (pending.size >= MAX_PROFILE_LOOKUPS_PER_REQUEST) break;
  }
  if (pending.size === 0) return;

  let accessToken: string;
  try {
    accessToken = await metaConnectionAccessToken(connection);
  } catch (error) {
    logger.warn(
      {
        workspaceId,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      "Unable to read Meta token for inbox participant names.",
    );
    return;
  }

  await Promise.all(
    [...pending.values()].map(async ({ platform, actorId }) => {
      const fields =
        platform === "facebook"
          ? "first_name,last_name"
          : "name,username";
      const url = new URL(
        `https://graph.facebook.com/${getMetaGraphVersion()}/${encodeURIComponent(actorId)}`,
      );
      url.searchParams.set("fields", fields);

      try {
        const response = await fetch(url, {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          signal: AbortSignal.timeout(3_000),
        });
        const profile: unknown = await response.json();
        if (!response.ok || !profile || typeof profile !== "object") {
          const cooldownMs =
            response.status === 400 ||
            response.status === 403 ||
            response.status === 404
              ? PROFILE_NOT_AVAILABLE_COOLDOWN_MS
              : PROFILE_TRANSIENT_FAILURE_COOLDOWN_MS;
          recordActorProfileLookupCooldown(
            workspaceId,
            platform,
            actorId,
            cooldownMs,
          );
          logger.warn(
            {
              platform,
              status: response.status,
            },
            "Meta did not return an inbox participant profile.",
          );
          return;
        }

        const profileRecord = profile as Record<string, unknown>;
        const name =
          platform === "facebook"
            ? [metaString(profileRecord.first_name), metaString(profileRecord.last_name)]
                .filter(Boolean)
                .join(" ") || metaString(profileRecord.name)
            : metaString(profileRecord.name) ?? metaString(profileRecord.username);
        if (!name) {
          recordActorProfileLookupCooldown(
            workspaceId,
            platform,
            actorId,
            PROFILE_NOT_AVAILABLE_COOLDOWN_MS,
          );
          return;
        }

        await db
          .update(menaMetaInboxItems)
          .set({ actorName: name })
          .where(
            and(
              eq(menaMetaInboxItems.workspaceId, workspaceId),
              eq(menaMetaInboxItems.platform, platform),
              eq(menaMetaInboxItems.actorId, actorId),
              isNull(menaMetaInboxItems.actorName),
            ),
          );
        for (const { item } of items) {
          if (item.platform === platform && item.actorId === actorId) {
            item.actorName = name;
          }
        }
      } catch (error) {
        recordActorProfileLookupCooldown(
          workspaceId,
          platform,
          actorId,
          PROFILE_TRANSIENT_FAILURE_COOLDOWN_MS,
        );
        logger.warn(
          {
            platform,
            error: error instanceof Error ? error.message : "Unknown error",
          },
          "Unable to resolve a Meta inbox participant name.",
        );
      }
    }),
  );
}

router.get("/social/meta-inbox", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;

  const platformValue = metaString(req.query.platform);
  const kindValue = metaString(req.query.kind);
  const personId = metaString(req.query.personId);
  const cursorValue = metaString(req.query.cursor);
  const rawLimit = metaString(req.query.limit) ?? "50";
  const limit = Number(rawLimit);
  if (
    (platformValue && platformValue !== "facebook" && platformValue !== "instagram") ||
    (kindValue && kindValue !== "message" && kindValue !== "comment") ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    res.status(400).json({ error: "مرشحات أو حجم صفحة صندوق الوارد غير صالح." });
    return;
  }
  const filters = [eq(menaMetaInboxItems.workspaceId, workspaceId)];
  if (platformValue === "facebook" || platformValue === "instagram") {
    filters.push(eq(menaMetaInboxItems.platform, platformValue));
  }
  if (kindValue === "message" || kindValue === "comment") {
    filters.push(eq(menaMetaInboxItems.kind, kindValue));
  }
  if (personId) {
    const personFilter = or(
      eq(menaMetaInboxItems.actorId, personId),
      and(
        isNull(menaMetaInboxItems.actorId),
        eq(menaMetaInboxItems.kind, "message"),
        eq(menaMetaInboxItems.conversationId, personId),
      ),
      and(
        isNull(menaMetaInboxItems.actorId),
        eq(menaMetaInboxItems.kind, "comment"),
        eq(menaMetaInboxItems.externalId, personId),
      ),
    );
    if (personFilter) filters.push(personFilter);
  }
  if (cursorValue) {
    try {
      const cursor = parseMetaInboxCursor(cursorValue);
      const cursorFilter = or(
        lt(menaMetaInboxItems.occurredAt, cursor.occurredAt),
        and(
          eq(menaMetaInboxItems.occurredAt, cursor.occurredAt),
          lt(menaMetaInboxItems.id, cursor.id),
        ),
      );
      if (cursorFilter) filters.push(cursorFilter);
    } catch {
      res.status(400).json({ error: "مؤشر صفحة صندوق الوارد غير صالح." });
      return;
    }
  }

  const [[lastEvent], [connection], subscriptions, rows] = await Promise.all([
    db
      .select({ lastEventAt: max(menaMetaInboxItems.occurredAt) })
      .from(menaMetaInboxItems)
      .where(eq(menaMetaInboxItems.workspaceId, workspaceId)),
    db
      .select()
      .from(menaMetaConnections)
      .where(eq(menaMetaConnections.workspaceId, workspaceId))
      .limit(1),
    db
      .select()
      .from(menaMetaWebhookSubscriptions)
      .where(eq(menaMetaWebhookSubscriptions.workspaceId, workspaceId)),
    db
      .select({
        item: menaMetaInboxItems,
        autoReplyStatus: menaMetaAutoReplyJobs.status,
        autoReplyErrorCode: menaMetaAutoReplyJobs.errorCode,
      })
      .from(menaMetaInboxItems)
      .leftJoin(
        menaMetaAutoReplyJobs,
        and(
          eq(menaMetaAutoReplyJobs.workspaceId, menaMetaInboxItems.workspaceId),
          eq(menaMetaAutoReplyJobs.inboxItemId, menaMetaInboxItems.id),
        ),
      )
      .where(and(...filters))
      .orderBy(desc(menaMetaInboxItems.occurredAt), desc(menaMetaInboxItems.id))
      .limit(limit + 1),
  ]);
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  await resolveMissingActorNames(items, connection, workspaceId);
  const lastItem = items.at(-1)?.item;
  res.json({
    webhook: {
      verificationConfigured: Boolean(
        process.env.MENA_META_WEBHOOK_VERIFY_TOKEN?.trim(),
      ),
      callbackUrl: metaWebhookCallbackUrl(
        process.env.MENA_PUBLIC_MEDIA_BASE_URL,
        process.env.MENA_FACEBOOK_REDIRECT_URI,
      ),
      lastEventAt: lastEvent?.lastEventAt?.toISOString() ?? null,
      accounts: {
        facebook: connection?.pageId ?? null,
        instagram: connection?.instagramUserId ?? null,
      },
      subscriptions: Object.fromEntries(
        subscriptions.map((subscription) => [
          subscription.platform,
          {
            accountId: subscription.accountId,
            subscribedAt: subscription.subscribedAt?.toISOString() ?? null,
            fields: subscription.subscribedFields,
            errorCode: subscription.lastErrorCode,
          },
        ]),
      ),
    },
    hasMore,
    nextCursor:
      hasMore && lastItem
        ? encodeMetaInboxCursor(lastItem.occurredAt, lastItem.id)
        : null,
    items: items.map(({ item, autoReplyStatus, autoReplyErrorCode }) => ({
      id: item.id,
      platform: item.platform,
      kind: item.kind,
      externalId: item.externalId,
      conversationId: item.conversationId,
      parentId: item.parentId,
      actorId: item.actorId,
      actorName: item.actorName,
      text: item.text,
      media: Array.isArray(item.metadata?.media) ? item.metadata.media : [],
      occurredAt: item.occurredAt.toISOString(),
      replyText: item.replyText,
      repliedAt: item.repliedAt?.toISOString() ?? null,
      replyStatus: item.replyStatus,
      autoReplyStatus,
      // Why the automatic reply stopped, so the app can explain it instead of
      // showing one generic "could not send" banner for every cause.
      autoReplyErrorCode,
      // A reply that failed the fact check and was saved for the merchant to
      // review instead of being sent. Cleared on any successful reply.
      autoReplyDraft: autoReplyDraftFromMetadata(item.metadata),
    })),
  });
});


type AutoReplyDraftValue = { text: string; code: string | null; at: string | null };

function autoReplyDraftFromMetadata(
  metadata: Record<string, unknown> | null | undefined,
): AutoReplyDraftValue | null {
  const raw = metadata?.["autoReplyDraft"];
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const text = typeof record.text === "string" ? record.text.trim() : "";
  if (!text || text.length > 4000) return null;
  return {
    text,
    code: typeof record.code === "string" ? record.code : null,
    at: typeof record.at === "string" ? record.at : null,
  };
}

export default router;
