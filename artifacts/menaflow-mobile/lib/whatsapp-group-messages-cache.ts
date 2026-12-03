export const WHATSAPP_GROUP_MESSAGES_CACHE_STALE_MS = 60_000;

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
