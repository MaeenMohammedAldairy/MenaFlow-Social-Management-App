import { isNetworkReadError } from "./user-error-message.ts";

export const WHATSAPP_GROUP_MESSAGES_PAGE_SIZE = 20;
export const WHATSAPP_GROUP_MESSAGES_CACHE_STALE_MS = 60_000;

// Only a cursor can safely change page size without skipping/repeating hits.
// Keep the retry inside the same cancellable query and never retry polling.
export async function loadWhatsAppMessagePage<T>(
  read: (limit: number) => Promise<T>,
  signal: AbortSignal,
  allowRetry: boolean,
): Promise<T> {
  try {
    return await read(WHATSAPP_GROUP_MESSAGES_PAGE_SIZE);
  } catch (error) {
    if (
      !allowRetry ||
      signal.aborted ||
      !(error instanceof Error) ||
      (error.name !== "TimeoutError" && !isNetworkReadError(error))
    ) {
      throw error;
    }
    return read(8);
  }
}

export type WhatsAppGroupMessagesCacheScope = {
  workspaceId: string | null;
  userId: string | null;
  connectionInstanceName?: string | null;
};

export type WhatsAppGroupMessagesCacheKeyInput =
  WhatsAppGroupMessagesCacheScope & {
    groupJid: string;
    page: number;
    q: string;
    filter: string;
    sender: string;
  };

/**
 * Keep group-message pages isolated by workspace, user, and WhatsApp connection.
 * Responses may contain signed media URLs, so this cache is in-memory only.
 */
export function whatsappGroupMessagesCacheOwnerScope(
  input: Pick<WhatsAppGroupMessagesCacheScope, "workspaceId" | "userId">,
) {
  return [
    "whatsappGroupMessages",
    input.workspaceId ?? "no-workspace",
    input.userId ?? "local",
  ] as const;
}

export function whatsappGroupMessagesCacheScope(
  input: WhatsAppGroupMessagesCacheScope,
) {
  return [
    ...whatsappGroupMessagesCacheOwnerScope(input),
    input.connectionInstanceName ?? "no-connection",
  ] as const;
}

export function whatsappGroupMessagesQueryFamilyKey(
  input: Omit<WhatsAppGroupMessagesCacheKeyInput, "page">,
) {
  return [
    ...whatsappGroupMessagesCacheScope(input),
    input.groupJid,
    input.q,
    input.filter,
    input.sender,
  ] as const;
}

export function whatsappGroupMessagesQueryKey(
  input: WhatsAppGroupMessagesCacheKeyInput,
) {
  return [...whatsappGroupMessagesQueryFamilyKey(input), input.page] as const;
}

export function isWhatsAppGroupMessagesCacheFresh(input: {
  dataUpdatedAt: number;
  isInvalidated: boolean;
  now?: number;
}): boolean {
  const age = (input.now ?? Date.now()) - input.dataUpdatedAt;
  return (
    input.dataUpdatedAt > 0 &&
    !input.isInvalidated &&
    age >= 0 &&
    age < WHATSAPP_GROUP_MESSAGES_CACHE_STALE_MS
  );
}

export function shouldReuseWhatsAppGroupMessagesCache(input: {
  hasData: boolean;
  isFetching: boolean;
  forceRefresh: boolean;
  dataUpdatedAt: number;
  isInvalidated: boolean;
  now?: number;
}): boolean {
  return (
    input.hasData &&
    !input.isFetching &&
    !input.forceRefresh &&
    isWhatsAppGroupMessagesCacheFresh(input)
  );
}

export function isDuplicateWhatsAppGroupMessagesRequest(input: {
  requestKey: string;
  requestSession: number;
  currentRequestKey: string | undefined;
  currentRequestSession: number | undefined;
  replaceCached: boolean;
}): boolean {
  return (
    !input.replaceCached &&
    input.currentRequestKey === input.requestKey &&
    input.currentRequestSession === input.requestSession
  );
}

export type WhatsAppGroupSyncCacheStamp = {
  status: string;
  lastSyncedAt: string | null;
};

export function didWhatsAppGroupSyncChange(
  previous: WhatsAppGroupSyncCacheStamp | undefined,
  current: WhatsAppGroupSyncCacheStamp,
): boolean {
  if (!previous) return false;
  return (
    (previous.status === "running" && current.status !== "running") ||
    previous.lastSyncedAt !== current.lastSyncedAt
  );
}

/**
 * Single canonical list of query-key prefixes that must stay consistent across
 * WhatsApp message aggregation, link suggestion decisions, bundle member
 * overrides, sender/automation changes, undo, and Convert to Product actions.
 */
export const WHATSAPP_WORKFLOW_SHARED_QUERY_KEYS = [
  ["/api/social/whatsapp/link-reviews"],
  ["/api/social/whatsapp/sync-status"],
  ["/api/social/whatsapp/senders"],
  ["whatsapp-product-extractions"],
  ["product-catalog"],
] as const;

export async function invalidateWhatsAppWorkflowCaches(
  queryClient: {
    invalidateQueries: (options: { queryKey: readonly unknown[] }) => Promise<unknown>;
  },
  options?: {
    messagesQueryKey?: readonly unknown[];
    includeSyncStatus?: boolean;
    includeSenders?: boolean;
    includeProducts?: boolean;
  },
): Promise<void> {
  const keys: Array<readonly unknown[]> = [
    ["/api/social/whatsapp/link-reviews"],
  ];
  if (options?.messagesQueryKey) {
    keys.push(options.messagesQueryKey);
  }
  if (options?.includeSyncStatus !== false) {
    keys.push(["/api/social/whatsapp/sync-status"]);
  }
  if (options?.includeSenders) {
    keys.push(["/api/social/whatsapp/senders"]);
  }
  if (options?.includeProducts !== false) {
    keys.push(["whatsapp-product-extractions"], ["product-catalog"], ["product-review-badge"]);
  }
  await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

