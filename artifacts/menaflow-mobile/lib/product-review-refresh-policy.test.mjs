import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { shouldAutoRefreshReviewPages } from "./product-review-refresh-policy.ts";

test("automatic refresh pauses only after multiple pages are loaded", () => {
  assert.equal(shouldAutoRefreshReviewPages(undefined), true);
  assert.equal(shouldAutoRefreshReviewPages({ pages: [1] }), true);
  assert.equal(shouldAutoRefreshReviewPages({ pages: [1, 2] }), false);
});

test("failed refresh keeps loaded pages and cancellation reaches the query", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let fail = false;
  let aborted = false;
  const options = {
    queryKey: ["review"], initialPageParam: 0, staleTime: Infinity,
    getNextPageParam: (last) => last.next,
    queryFn: async ({ pageParam, signal }) => {
      if (fail === "wait") return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }, { once: true });
      });
      if (fail) throw new Error("temporary failure");
      return { id: pageParam, next: pageParam === 0 ? 1 : undefined };
    },
  };
  const observer = new InfiniteQueryObserver(client, options);
  const unsubscribe = observer.subscribe(() => {});
  try {
    await observer.refetch();
    await observer.fetchNextPage();
    const before = client.getQueryData(["review"]);
    assert.deepEqual(before.pages.map((p) => p.id), [0, 1]);
    fail = true;
    const result = await observer.refetch();
    assert.equal(result.isRefetchError, true);
    assert.deepEqual(client.getQueryData(["review"]), before);
    fail = "wait";
    const pending = observer.refetch();
    await Promise.resolve();
    await client.cancelQueries({ queryKey: ["review"] });
    await pending;
    assert.equal(aborted, true);
    assert.deepEqual(client.getQueryData(["review"]), before);
  } finally {
    unsubscribe();
    client.clear();
  }
});

test("review screen passes cancellation and guards automatic multi-page refresh", () => {
  const screen = readFileSync(new URL("../components/products/ProductCatalogScreen.tsx", import.meta.url), "utf8");
  const api = readFileSync(new URL("./product-catalog-api.ts", import.meta.url), "utf8");
  assert.match(screen, /queryFn: \(\{ pageParam, signal \}\)/);
  assert.match(screen, /offset: pageParam,\s*\}, \{ signal \}\)/);
  assert.match(screen, /refetchInterval: \(query\) => shouldAutoRefreshReviewPages\(query.state.data\)/);
  assert.match(screen, /cancelQueries\(\{ queryKey: extractionsKey, exact: true \}\)/);
  assert.match(screen, /extractions\.isRefetchError && extractions\.data !== undefined/);
  assert.match(api, /offset: query\.offset,\s*\}, options\)/);
});
