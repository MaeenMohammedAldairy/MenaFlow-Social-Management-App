import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";
import { acquireQueueDriverLock } from "./queue-driver-lock.ts";

test(
  "separate PostgreSQL sessions cannot hold the same driver lock",
  pgTestOptions({ timeout: 15000 }),
  async () => {
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgresql://configured-for-lock-test";
    const poolA = new pg.Pool(pgConnectionOptions());
    const poolB = new pg.Pool(pgConnectionOptions());
    const key = randomInt(1000000, 2000000000);
    let first;
    let second;
    try {
      first = await acquireQueueDriverLock({
        pool: poolA,
        key,
        keepAliveMs: 0,
      });
      assert.equal(first.ownsQueues, true);
      second = await acquireQueueDriverLock({
        pool: poolB,
        key,
        keepAliveMs: 0,
        quietHeldWarning: true,
      });
      assert.equal(second.heldByAnother, true);
      assert.equal(second.ownsQueues, false);
      await first.release();
      second = await acquireQueueDriverLock({
        pool: poolB,
        key,
        keepAliveMs: 0,
      });
      assert.equal(second.ownsQueues, true);
    } finally {
      await first?.release();
      await second?.release();
      await poolA.end();
      await poolB.end();
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  },
);
