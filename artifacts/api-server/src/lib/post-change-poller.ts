/**
 * post-change-poller.ts
 *
 * Makes `GET /posts/events` see changes made by other processes.
 *
 * `post-events.ts` is an in-process registry: `notifyPostsChanged` reaches the
 * event-stream connections held by *this* Node process and no others. The
 * scheduled-posts worker, the approved-posts worker and the publish-recovery
 * worker all change posts without a request, and on a deployment with more than
 * one API instance — or a separate worker service — those changes happened on a
 * different process from the one holding the merchant's stream. The app kept
 * showing "publishing" until someone pulled to refresh.
 *
 * Two ways to cross that gap were considered. PostgreSQL `LISTEN`/`NOTIFY` needs
 * a permanently checked-out session, and this server's pool is five connections
 * per replica behind a Supabase pooler whose transaction mode does not deliver
 * `LISTEN` at all. Polling costs one small aggregate per interval and works
 * through any pooler, so that is what this does.
 *
 * The detector is `(count, max(updated_at))` per owner and workspace. Inserts and
 * updates move `max(updated_at)` — every write path sets it — and deletes move
 * the count, so no change to the table can leave both untouched. The first read
 * is a baseline and notifies nobody; only differences from the previous read do.
 *
 * The poller runs only while at least one event stream is open, so an instance
 * nobody is watching spends nothing.
 */

import { inArray, or, sql } from "drizzle-orm";
import { db, posts } from "@workspace/db";
import { logger } from "./logger.ts";
import {
  activePostChangeListenerKeys,
  notifyPostsChanged,
} from "./post-events.ts";

export const POST_CHANGE_POLL_INTERVAL_MS = 5_000;

export type PostChangeSnapshot = {
  ownerId: string;
  workspaceId: string;
  total: number;
  /** ISO instant of the newest `updated_at` in the group; `""` for an empty group. */
  latest: string;
};

function groupKey(snapshot: PostChangeSnapshot): string {
  return `${snapshot.ownerId}\u0000${snapshot.workspaceId}`;
}

/**
 * The owner and workspace keys whose posts changed between two reads.
 *
 * `previous` is `null` for the baseline read, which reports nothing: a stream
 * that has just connected has nothing to catch up on. A group that disappeared
 * entirely (its last post was deleted) counts as changed.
 */
export function diffPostChangeSnapshots(
  previous: ReadonlyMap<string, PostChangeSnapshot> | null,
  next: readonly PostChangeSnapshot[],
): string[] {
  if (previous === null) return [];
  const changed = new Set<string>();
  const seen = new Set<string>();
  for (const snapshot of next) {
    const key = groupKey(snapshot);
    seen.add(key);
    const before = previous.get(key);
    if (
      before &&
      before.total === snapshot.total &&
      before.latest === snapshot.latest
    ) {
      continue;
    }
    changed.add(snapshot.ownerId);
    changed.add(snapshot.workspaceId);
  }
  for (const key of previous.keys()) {
    if (seen.has(key)) continue;
    const before = previous.get(key)!;
    changed.add(before.ownerId);
    changed.add(before.workspaceId);
  }
  return [...changed];
}

export async function readPostChangeSnapshots(
  watchedKeys?: readonly string[],
): Promise<PostChangeSnapshot[]> {
  if (watchedKeys !== undefined && watchedKeys.length === 0) return [];
  const baseQuery = db
    .select({
      ownerId: posts.ownerId,
      workspaceId: posts.workspaceId,
      total: sql<number>`count(*)::int`,
      latest: sql<Date | null>`max(${posts.updatedAt})`,
    })
    .from(posts);
  const filteredQuery =
    watchedKeys !== undefined
      ? baseQuery.where(
          or(
            inArray(posts.workspaceId, [...watchedKeys]),
            inArray(posts.ownerId, [...watchedKeys]),
          ),
        )
      : baseQuery;
  const rows = await filteredQuery.groupBy(posts.ownerId, posts.workspaceId);
  return rows.map((row) => ({
    ownerId: row.ownerId,
    workspaceId: row.workspaceId,
    total: Number(row.total),
    latest:
      row.latest instanceof Date
        ? row.latest.toISOString()
        : row.latest
          ? String(row.latest)
          : "",
  }));
}

export type PostChangePoller = { stop: () => void };

/**
 * Start polling. `read` and `notify` are injectable so the loop's behaviour can
 * be tested without a database or an event stream.
 */
export function startPostChangePoller(
  options: {
    intervalMs?: number;
    read?: (watchedKeys?: readonly string[]) => Promise<PostChangeSnapshot[]>;
    notify?: (key: string) => void;
    getWatchedKeys?: () => readonly string[];
  } = {},
): PostChangePoller {
  const intervalMs = options.intervalMs ?? POST_CHANGE_POLL_INTERVAL_MS;
  const read = options.read ?? readPostChangeSnapshots;
  const notify = options.notify ?? notifyPostsChanged;
  const getWatchedKeys =
    options.getWatchedKeys ??
    (options.read ? undefined : activePostChangeListenerKeys);
  let previous: Map<string, PostChangeSnapshot> | null = null;
  let previousWatched: Set<string> | null = null;
  let running = false;
  let stopped = false;

  const tick = async () => {
    // A slow read must not stack up behind itself.
    if (running || stopped) return;
    running = true;
    try {
      const currentWatched = getWatchedKeys
        ? [...new Set(getWatchedKeys())]
        : null;
      if (currentWatched !== null && currentWatched.length === 0) {
        previous = null;
        previousWatched = null;
        return;
      }
      const snapshots =
        currentWatched !== null ? await read(currentWatched) : await read();
      const watchedSet = currentWatched !== null ? new Set(currentWatched) : null;
      let changed: string[] = [];
      if (previous !== null) {
        if (watchedSet !== null && previousWatched !== null) {
          // Only compare groups watched across both ticks so newly opened or
          // recently closed streams establish/drop baselines silently.
          const comparablePrevious = new Map<string, PostChangeSnapshot>();
          for (const [key, entry] of previous.entries()) {
            if (watchedSet.has(entry.ownerId) || watchedSet.has(entry.workspaceId)) {
              comparablePrevious.set(key, entry);
            }
          }
          const comparableSnapshots = snapshots.filter(
            (entry) =>
              previousWatched!.has(entry.ownerId) ||
              previousWatched!.has(entry.workspaceId),
          );
          changed = diffPostChangeSnapshots(
            comparablePrevious,
            comparableSnapshots,
          );
        } else {
          changed = diffPostChangeSnapshots(previous, snapshots);
        }
      }
      previous = new Map(
        snapshots.map((snapshot) => [groupKey(snapshot), snapshot]),
      );
      previousWatched = watchedSet;
      for (const key of changed) notify(key);
    } catch (error) {
      // A failed read changes nothing: the next tick compares against the last
      // good snapshot, so a change that happened meanwhile is still noticed.
      logger.warn({ err: error }, "Post change poll failed");
    } finally {
      running = false;
    }
  };

  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  // Nothing here should keep a process alive on its own.
  timer.unref?.();

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

let shared: { poller: PostChangePoller; streams: number } | null = null;

/**
 * Keep one poller alive for as long as at least one event stream is open.
 * Returns the release function for that stream.
 */
export function retainPostChangePoller(): () => void {
  if (!shared) shared = { poller: startPostChangePoller(), streams: 0 };
  shared.streams += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (!shared) return;
    shared.streams -= 1;
    if (shared.streams <= 0) {
      shared.poller.stop();
      shared = null;
    }
  };
}
