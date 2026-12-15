import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import {
  loadWhatsAppMessagePage,
  didWhatsAppGroupSyncChange,
  invalidateWhatsAppWorkflowCaches,
  isDuplicateWhatsAppGroupMessagesRequest,
  isWhatsAppGroupMessagesCacheFresh,
  shouldReuseWhatsAppGroupMessagesCache,
  whatsappGroupMessagesCacheOwnerScope,
  whatsappGroupMessagesCacheScope,
  whatsappGroupMessagesQueryFamilyKey,
  whatsappGroupMessagesQueryKey,
  WHATSAPP_GROUP_MESSAGES_CACHE_STALE_MS,
} from "./whatsapp-group-messages-cache.ts";

test("group message cache keys are scoped by workspace, user, connection, group, and filters", () => {
  const base = {
    workspaceId: "workspace-a",
    userId: "user-a",
    connectionInstanceName: "connection-a",
    groupJid: "group@g.us",
    page: 1,
    q: "shoe",
    filter: "all",
    sender: "all",
  };
  const key = whatsappGroupMessagesQueryKey(base);

  assert.deepEqual(key, [
    "whatsappGroupMessages",
    "workspace-a",
    "user-a",
    "connection-a",
    "group@g.us",
    "shoe",
    "all",
    "all",
    1,
  ]);
  const familyKey = whatsappGroupMessagesQueryFamilyKey(base);
  assert.deepEqual(familyKey, [
    "whatsappGroupMessages",
    "workspace-a",
    "user-a",
    "connection-a",
    "group@g.us",
    "shoe",
    "all",
    "all",
  ]);
  assert.deepEqual(
    whatsappGroupMessagesQueryFamilyKey({ ...base, page: 2 }),
    familyKey,
  );
  assert.notDeepEqual(
    key,
    whatsappGroupMessagesQueryKey({ ...base, workspaceId: "workspace-b" }),
  );
  assert.notDeepEqual(
    key,
    whatsappGroupMessagesQueryKey({
      ...base,
      connectionInstanceName: "connection-b",
    }),
  );
  for (const overrides of [
    { userId: "user-b" },
    { groupJid: "other@g.us" },
    { page: 2 },
    { q: "pants" },
    { filter: "media" },
    { sender: "other" },
  ]) {
    assert.notDeepEqual(
      key,
      whatsappGroupMessagesQueryKey({ ...base, ...overrides }),
    );
  }
  assert.deepEqual(whatsappGroupMessagesCacheScope(base), [
    "whatsappGroupMessages",
    "workspace-a",
    "user-a",
    "connection-a",
  ]);
  assert.deepEqual(whatsappGroupMessagesCacheOwnerScope(base), [
    "whatsappGroupMessages",
    "workspace-a",
    "user-a",
  ]);
});

test("invalidating a query family marks every page stale but keeps other filters isolated", async () => {
  const client = new QueryClient();
  const base = {
    workspaceId: "workspace-a",
    userId: "user-a",
    connectionInstanceName: "connection-a",
    groupJid: "group@g.us",
    q: "shoe",
    filter: "all",
    sender: "all",
  };
  const familyKey = whatsappGroupMessagesQueryFamilyKey(base);
  const pageOneKey = [...familyKey, 1];
  const pageTwoKey = [...familyKey, 2];
  const otherFilterKey = whatsappGroupMessagesQueryKey({
    ...base,
    filter: "media",
    page: 1,
  });
  client.setQueryData(pageOneKey, { page: 1 });
  client.setQueryData(pageTwoKey, { page: 2 });
  client.setQueryData(otherFilterKey, { page: 1, filter: "media" });

  await client.invalidateQueries({ queryKey: familyKey, refetchType: "none" });

  assert.equal(client.getQueryState(pageOneKey)?.isInvalidated, true);
  assert.equal(client.getQueryState(pageTwoKey)?.isInvalidated, true);
  assert.equal(client.getQueryState(otherFilterKey)?.isInvalidated, false);
  client.clear();
});

test("only recent, non-invalidated group message pages are reused without a fetch", () => {
  const now = 10_000_000;
  const freshTimestamp = now - WHATSAPP_GROUP_MESSAGES_CACHE_STALE_MS + 1;
  assert.equal(
    isWhatsAppGroupMessagesCacheFresh({
      dataUpdatedAt: freshTimestamp,
      isInvalidated: false,
      now,
    }),
    true,
  );
  assert.equal(
    shouldReuseWhatsAppGroupMessagesCache({
      hasData: true,
      isFetching: false,
      forceRefresh: false,
      dataUpdatedAt: freshTimestamp,
      isInvalidated: false,
      now,
    }),
    true,
  );
  for (const input of [
    {
      dataUpdatedAt: now - WHATSAPP_GROUP_MESSAGES_CACHE_STALE_MS,
      isInvalidated: false,
      now,
    },
    { dataUpdatedAt: now, isInvalidated: true, now },
    { dataUpdatedAt: 0, isInvalidated: false, now },
    { dataUpdatedAt: now + 1, isInvalidated: false, now },
  ]) {
    assert.equal(isWhatsAppGroupMessagesCacheFresh(input), false);
  }
  for (const overrides of [
    { hasData: false },
    { isFetching: true },
    { forceRefresh: true },
  ]) {
    assert.equal(
      shouldReuseWhatsAppGroupMessagesCache({
        hasData: true,
        isFetching: false,
        forceRefresh: false,
        dataUpdatedAt: freshTimestamp,
        isInvalidated: false,
        now,
        ...overrides,
      }),
      false,
    );
  }
});

test("a new dialog session does not deduplicate against its superseded request", () => {
  const request = {
    requestKey: "same-query",
    requestSession: 2,
    currentRequestKey: "same-query",
    currentRequestSession: 1,
    replaceCached: false,
  };
  assert.equal(isDuplicateWhatsAppGroupMessagesRequest(request), false);
  assert.equal(
    isDuplicateWhatsAppGroupMessagesRequest({
      ...request,
      currentRequestSession: 2,
    }),
    true,
  );
  assert.equal(
    isDuplicateWhatsAppGroupMessagesRequest({
      ...request,
      currentRequestSession: 2,
      replaceCached: true,
    }),
    false,
  );
});

test("sync completion invalidates group messages even if polling missed the running state", () => {
  assert.equal(
    didWhatsAppGroupSyncChange(
      { status: "running", lastSyncedAt: "2026-12-01T10:00:00Z" },
      { status: "completed", lastSyncedAt: "2026-12-01T10:00:00Z" },
    ),
    true,
  );
  assert.equal(
    didWhatsAppGroupSyncChange(
      { status: "idle", lastSyncedAt: "2026-12-01T10:00:00Z" },
      { status: "idle", lastSyncedAt: "2026-12-01T10:01:00Z" },
    ),
    true,
  );
  assert.equal(
    didWhatsAppGroupSyncChange(
      { status: "idle", lastSyncedAt: "2026-12-01T10:00:00Z" },
      { status: "idle", lastSyncedAt: "2026-12-01T10:00:00Z" },
    ),
    false,
  );
  assert.equal(
    didWhatsAppGroupSyncChange(undefined, {
      status: "completed",
      lastSyncedAt: "2026-12-01T10:01:00Z",
    }),
    false,
  );
});

test("React Query shares one in-flight fetch for an identical page key", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const queryKey = ["whatsappGroupMessages", "workspace-a", "group@g.us", 1];
  let calls = 0;
  let resolveRequest;
  const response = { groupJid: "group@g.us", page: 1, messages: [] };
  const queryFn = () => {
    calls += 1;
    return new Promise((resolve) => {
      resolveRequest = resolve;
    });
  };

  try {
    const first = client.fetchQuery({ queryKey, queryFn, staleTime: 0 });
    const second = client.fetchQuery({ queryKey, queryFn, staleTime: 0 });
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    assert.equal(calls, 1);

    resolveRequest(response);
    assert.deepEqual(await Promise.all([first, second]), [response, response]);
  } finally {
    client.clear();
  }
});

test("invalidateWhatsAppWorkflowCaches invalidates messages, link-reviews, sync-status, extractions, and catalog together", async () => {
  const seen = [];
  const fakeClient = {
    invalidateQueries: async ({ queryKey }) => {
      seen.push(queryKey);
    },
  };
  await invalidateWhatsAppWorkflowCaches(fakeClient, {
    messagesQueryKey: ["whatsapp-group-messages", "ws-1", "g@g.us"],
    includeSenders: true,
  });
  assert.deepEqual(seen, [
    ["/api/social/whatsapp/link-reviews"],
    ["whatsapp-group-messages", "ws-1", "g@g.us"],
    ["/api/social/whatsapp/sync-status"],
    ["/api/social/whatsapp/senders"],
    ["whatsapp-product-extractions"],
    ["product-catalog"],
    ["product-review-badge"],
  ]);
});

test("a timed-out cursor read retries once with fewer hits in the same query", async () => {
  const timeout = Object.assign(new Error("Request timed out"), {
    name: "TimeoutError",
  });
  const sizes = [];
  const controller = new AbortController();
  const page = { messages: [{ id: "1" }], nextCursor: "older" };
  const response = await loadWhatsAppMessagePage(
    async (limit) => {
      sizes.push(limit);
      if (sizes.length === 1) throw timeout;
      return page;
    },
    controller.signal,
    true,
  );
  assert.deepEqual(sizes, [20, 8]);
  assert.equal(response, page);
  let calls = 0;
  await assert.rejects(
    loadWhatsAppMessagePage(
      async () => {
        calls++;
        throw timeout;
      },
      controller.signal,
      true,
    ),
    timeout,
  );
  assert.equal(calls, 2);
});

test("no extra request for a cancelled query, poll, offset page or non-timeout error", async () => {
  for (const [name, allowRetry, cancel] of [
    ["TimeoutError", true, true],
    ["TimeoutError", false, false],
    ["AbortError", true, false],
    ["ApiError", true, false],
  ]) {
    const controller = new AbortController();
    const error = Object.assign(new Error("failed"), { name });
    let calls = 0;
    await assert.rejects(
      loadWhatsAppMessagePage(
        async () => {
          calls++;
          if (cancel) controller.abort();
          throw error;
        },
        controller.signal,
        allowRetry,
      ),
      error,
    );
    assert.equal(calls, 1);
  }
});

test("transient network loss retries a visible cursor read, not cancelled fetches", async () => {
  for (const message of [
    "Failed to fetch",
    "Network request failed",
    "Load failed",
  ]) {
    const sizes = [];
    const result = await loadWhatsAppMessagePage(
      async (limit) => {
        sizes.push(limit);
        if (sizes.length === 1) throw new TypeError(message);
        return "recovered";
      },
      new AbortController().signal,
      true,
    );
    assert.equal(result, "recovered");
    assert.deepEqual(sizes, [20, 8]);
  }
});
