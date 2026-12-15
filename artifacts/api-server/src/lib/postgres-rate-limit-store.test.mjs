import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  PostgresRateLimitStore,
  isTransientDatabaseUnavailableError,
  purgeExpiredRateLimitCounters,
  resolveRateLimitStoreMode,
} from "./postgres-rate-limit-store.ts";

test("resolveRateLimitStoreMode defaults to postgres in production and memory otherwise", () => {
  assert.equal(
    resolveRateLimitStoreMode({ NODE_ENV: "production" }),
    "postgres",
  );
  assert.equal(
    resolveRateLimitStoreMode({ NODE_ENV: "development" }),
    "memory",
  );
  assert.equal(resolveRateLimitStoreMode({ NODE_ENV: "test" }), "memory");
  assert.equal(
    resolveRateLimitStoreMode({
      NODE_ENV: "production",
      MENA_RATE_LIMIT_STORE: "memory",
    }),
    "memory",
  );
  assert.equal(
    resolveRateLimitStoreMode({
      NODE_ENV: "development",
      MENA_RATE_LIMIT_STORE: "postgres",
    }),
    "postgres",
  );
  assert.throws(
    () => resolveRateLimitStoreMode({ MENA_RATE_LIMIT_STORE: "redis" }),
    /postgres or memory/,
  );
});

test("isTransientDatabaseUnavailableError recognises connection failures through cause chains", () => {
  assert.equal(
    isTransientDatabaseUnavailableError(
      Object.assign(new Error("down"), { code: "ECONNREFUSED" }),
    ),
    true,
  );
  assert.equal(
    isTransientDatabaseUnavailableError(
      new Error("Failed query", {
        cause: Object.assign(new Error("closed"), { code: "08006" }),
      }),
    ),
    true,
  );
  assert.equal(
    isTransientDatabaseUnavailableError(
      new Error("timeout exceeded when trying to connect"),
    ),
    true,
  );
  assert.equal(
    isTransientDatabaseUnavailableError(
      Object.assign(new Error("missing"), { code: "42P01" }),
    ),
    false,
  );
});

test("PostgresRateLimitStore hashes keys, validates windowMs, and implements Store get/increment/decrement/resetKey", async () => {
  const queries = [];
  const rowsByHash = new Map();
  const fakePool = {
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (sql.includes("INSERT INTO public.mena_rate_limit_counters")) {
        const [hash, windowMs] = params;
        const current = rowsByHash.get(hash);
        const hits = current ? current.hits + 1 : 1;
        const resetAt = current
          ? current.reset_at
          : new Date(Date.now() + windowMs);
        rowsByHash.set(hash, { hits, reset_at: resetAt });
        return { rows: [{ hits, reset_at: resetAt }] };
      }
      if (sql.includes("SELECT hits, reset_at")) {
        const row = rowsByHash.get(params[0]);
        return { rows: row ? [row] : [] };
      }
      if (sql.includes("UPDATE public.mena_rate_limit_counters")) {
        const row = rowsByHash.get(params[0]);
        if (row) row.hits = Math.max(row.hits - 1, 0);
        return { rows: [] };
      }
      if (sql.includes("WHERE key_hash = $1")) {
        rowsByHash.delete(params[0]);
        return { rows: [] };
      }
      if (
        sql.includes(
          "WHERE reset_at < statement_timestamp() - interval '1 hour'",
        )
      ) {
        return { rows: [{ key_hash: "expired-1" }], rowCount: 1 };
      }
      return { rows: [] };
    },
  };

  const store = new PostgresRateLimitStore(fakePool, "api");
  assert.equal(store.localKeys, false);
  assert.equal(store.prefix, "menaflow:api:");
  assert.throws(() => store.init({ windowMs: 0 }), /positive/);
  assert.throws(() => store.init({ windowMs: -10 }), /positive/);
  store.init({ windowMs: 60_000 });

  assert.equal(await store.get("203.0.113.10"), undefined);

  const expectedHash = createHash("sha256")
    .update("menaflow:api:")
    .update("203.0.113.10")
    .digest("hex");

  const first = await store.increment("203.0.113.10");
  assert.equal(first.totalHits, 1);
  assert.ok(first.resetTime instanceof Date);
  assert.ok(rowsByHash.has(expectedHash));
  assert.ok(!queries[1].params[0].includes("203.0.113.10"));

  const current = await store.get("203.0.113.10");
  assert.equal(current?.totalHits, 1);

  await store.decrement("203.0.113.10");
  assert.equal((await store.get("203.0.113.10"))?.totalHits, 0);

  await store.resetKey("203.0.113.10");
  assert.equal(await store.get("203.0.113.10"), undefined);

  const pruned = await store.pruneExpired(250);
  assert.equal(pruned, 1);
  assert.equal(await purgeExpiredRateLimitCounters(fakePool, 100), 1);
});

test("PostgresRateLimitStore propagates database errors to fail closed", async () => {
  const store = new PostgresRateLimitStore(
    {
      query: async () => {
        throw Object.assign(new Error("connection refused"), {
          code: "ECONNREFUSED",
        });
      },
    },
    "ai-content",
  );
  store.init({ windowMs: 60_000 });

  await assert.rejects(() => store.increment("user:1"), /connection refused/);
  await assert.rejects(() => store.get("user:1"), /connection refused/);
});
