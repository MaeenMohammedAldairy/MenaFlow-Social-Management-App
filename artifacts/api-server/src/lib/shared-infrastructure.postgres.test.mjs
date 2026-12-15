import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { mock, test } from "node:test";
import pg from "pg";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";
import {
  PostgresRateLimitStore,
  purgeExpiredRateLimitCounters,
} from "./postgres-rate-limit-store.ts";

test(
  "shared counters and Expo receipts persist across database sessions",
  pgTestOptions({ timeout: 20000 }),
  async (t) => {
    const database = `infra_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
    const options = pgConnectionOptions();
    if (options.connectionString) {
      const url = new URL(options.connectionString);
      url.pathname = `/${database}`;
      options.connectionString = url.toString();
    } else options.database = database;
    const poolA = new pg.Pool(options);
    const poolB = new pg.Pool(options);
    const previous = process.env.EXPO_PUSH_ACCESS_TOKEN;
    const mocks = [];
    let lookupFails = false;
    let receiptData = {
      a: { status: "error", details: { error: "DeviceNotRegistered" } },
      b: { status: "error", details: { error: "DeviceNotRegistered" } },
      m: { status: "error", message: "Message exceeded provider limit" },
    };
    try {
      await poolA.query(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF; IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF; END $$;
      CREATE TABLE public.mena_push_notification_outbox (id text PRIMARY KEY);
      CREATE TABLE public.mena_push_notification_tokens (id text PRIMARY KEY, token text, enabled boolean, last_seen_at timestamptz, updated_at timestamptz);
      INSERT INTO public.mena_push_notification_outbox VALUES ('job');
      INSERT INTO public.mena_push_notification_tokens VALUES ('old', 'old-token', true, now() - interval '1 day', now()), ('new', 'new-token', true, now() + interval '1 day', now());`);
      for (const name of [
        "20261208220000_shared_rate_limit_counters.sql",
        "20261208221000_expo_push_receipts.sql",
      ]) {
        await poolA.query(
          await readFile(
            new URL(`../../../../supabase/migrations/${name}`, import.meta.url),
            "utf8",
          ),
        );
      }
      await t.test(
        "two store instances use atomic shared counters and isolated namespaces",
        async () => {
          const a = new PostgresRateLimitStore(poolA, "api");
          const b = new PostgresRateLimitStore(poolB, "api");
          const c = new PostgresRateLimitStore(poolB, "ai");
          a.init({ windowMs: 60000 });
          b.init({ windowMs: 60000 });
          c.init({ windowMs: 60000 });
          const results = await Promise.all(
            Array.from({ length: 20 }, (_, i) =>
              (i % 2 ? a : b).increment("sensitive-ip"),
            ),
          );
          assert.deepEqual(
            results.map((x) => x.totalHits).sort((x, y) => x - y),
            Array.from({ length: 20 }, (_, i) => i + 1),
          );
          assert.equal((await c.increment("sensitive-ip")).totalHits, 1);
          assert.equal((await a.get("sensitive-ip"))?.totalHits, 20);
          assert.equal(
            (
              await poolA.query(
                "SELECT count(*)::int AS n FROM mena_rate_limit_counters WHERE key_hash LIKE '%sensitive-ip%'",
              )
            ).rows[0].n,
            0,
          );
          await b.resetKey("sensitive-ip");
          assert.equal(await a.get("sensitive-ip"), undefined);
          assert.equal((await a.increment("sensitive-ip")).totalHits, 1);
          await poolA.query(
            "INSERT INTO public.mena_rate_limit_counters (key_hash, hits, reset_at) VALUES ('stale-hash', 5, now() - interval '2 hours')",
          );
          assert.equal(await purgeExpiredRateLimitCounters(poolA), 1);
        },
      );
      await t.test(
        "receipt lookup disables stale tokens but not newly re-registered ones",
        async () => {
          await poolA.query(`INSERT INTO public.mena_push_receipts (ticket_id, notification_id, token, next_run_at)
        VALUES ('a','job','old-token',now()-interval '1 minute'), ('b','job','new-token',now()-interval '1 minute'), ('c','job','old-token',now()-interval '1 minute'), ('m','job','new-token',now()-interval '1 minute')`);
          mocks.push(
            mock.module("@workspace/db", { namedExports: { pool: poolA } }),
          );
          mocks.push(
            mock.module("./expo-push-client.ts", {
              namedExports: {
                MAX_RECEIPTS_PER_REQUEST: 1000,
                ExpoReceiptLookupError: class extends Error {},
                fetchPushReceipts: async () => {
                  if (lookupFails) throw new Error("network");
                  return receiptData;
                },
              },
            }),
          );
          process.env.EXPO_PUSH_ACCESS_TOKEN = "test";
          const { processPushReceiptQueue } =
            await import("./push-receipts.ts");
          assert.equal(await processPushReceiptQueue(), 4);
          const rows = (
            await poolA.query(
              "SELECT ticket_id, status, last_error, lease_expires_at FROM mena_push_receipts ORDER BY ticket_id",
            )
          ).rows;
          assert.deepEqual(
            rows.map((r) => r.status),
            ["error", "error", "pending", "error"],
          );
          assert.equal(rows[3].last_error, "Message exceeded provider limit");
          assert.ok(rows.every((r) => r.lease_expires_at === null));
          const tokens = (
            await poolA.query(
              "SELECT id, enabled FROM mena_push_notification_tokens ORDER BY id",
            )
          ).rows;
          assert.deepEqual(tokens, [
            { id: "new", enabled: true },
            { id: "old", enabled: false },
          ]);
          assert.equal(await processPushReceiptQueue(), 0);
          await poolA.query(
            "UPDATE mena_push_receipts SET created_at=now()-interval '25 hours', next_run_at=now()-interval '1 minute' WHERE ticket_id='c'",
          );
          lookupFails = true;
          assert.equal(await processPushReceiptQueue(), 1);
          assert.equal(
            (
              await poolA.query(
                "SELECT status FROM mena_push_receipts WHERE ticket_id='c'",
              )
            ).rows[0].status,
            "expired",
          );
          await poolA.query(
            "INSERT INTO mena_push_receipts (ticket_id, notification_id, token, next_run_at) VALUES ('d','job','old-token',now()-interval '1 minute')",
          );
          lookupFails = false;
          receiptData = { d: { status: "ok" } };
          assert.equal(await processPushReceiptQueue(), 1);
          assert.equal(
            (
              await poolA.query(
                "SELECT status FROM mena_push_receipts WHERE ticket_id='d'",
              )
            ).rows[0].status,
            "ok",
          );
        },
      );
    } finally {
      for (const item of mocks) item.restore();
      if (previous === undefined) delete process.env.EXPO_PUSH_ACCESS_TOKEN;
      else process.env.EXPO_PUSH_ACCESS_TOKEN = previous;
      await poolA.end();
      await poolB.end();
      // pg.Pool.end releases idle clients asynchronously; allow socket close before DROP.
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });
      await admin.query(`DROP DATABASE "${database}"`);
      await admin.end();
    }
  },
);
