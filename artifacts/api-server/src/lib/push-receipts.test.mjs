import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadPushReceipts({ queryImpl }) {
  const logs = { warn: [], info: [] };
  globalThis.__pushReceiptsTest = {
    queryImpl,
    logs,
  };
  const stubs = {
    "@workspace/db": `
      const __st = globalThis.__pushReceiptsTest;
      export const pool = { query: (...args) => __st.queryImpl(...args) };
    `,
    "./logger.ts": `
      const __st = globalThis.__pushReceiptsTest;
      export const logger = {
        warn: (fields, msg) => __st.logs.warn.push({ fields, msg }),
        info: (fields, msg) => __st.logs.info.push({ fields, msg }),
        error: () => {},
      };
    `,
  };
  try {
    const result = await build({
      entryPoints: [new URL("./push-receipts.ts", import.meta.url).pathname],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "push-receipts-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const tail = args.path.split("/").at(-1);
              const tsCandidate = tail ? `./${tail}` : "";
              const hit = stubs[args.path]
                ? args.path
                : stubs[tsCandidate]
                  ? tsCandidate
                  : null;
              return hit ? { path: hit, namespace: "pr-stub" } : undefined;
            });
            builder.onLoad({ filter: /.*/, namespace: "pr-stub" }, (args) => ({
              contents: stubs[args.path],
              loader: "js",
            }));
          },
        },
      ],
    });
    const mod = await import(
      `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}#${Math.random()}`
    );
    return { mod, logs };
  } finally {
    delete globalThis.__pushReceiptsTest;
  }
}

test("processPushReceiptQueue returns 0 without querying when EXPO_PUSH_ACCESS_TOKEN is unset", async () => {
  const prev = process.env.EXPO_PUSH_ACCESS_TOKEN;
  delete process.env.EXPO_PUSH_ACCESS_TOKEN;
  let queries = 0;
  try {
    const { mod } = await loadPushReceipts({
      queryImpl: async () => {
        queries += 1;
        return { rows: [] };
      },
    });
    assert.equal(await mod.processPushReceiptQueue(), 0);
    assert.equal(queries, 0);
  } finally {
    if (prev !== undefined) process.env.EXPO_PUSH_ACCESS_TOKEN = prev;
  }
});

test("processPushReceiptQueue settles batches in O(1) queries, falls back to receipt.message, and logs errors without raw tokens", async () => {
  const prev = process.env.EXPO_PUSH_ACCESS_TOKEN;
  const origFetch = globalThis.fetch;
  process.env.EXPO_PUSH_ACCESS_TOKEN = "expo-token";
  const queries = [];
  const lease = new Date("2026-12-08T12:02:00.000Z");
  const claimedRows = [
    ...Array.from({ length: 20 }, (_, i) => ({
      ticket_id: `ok-${i}`,
      token: `ExponentPushToken[ok-${i}]`,
      created_at: new Date("2026-12-08T11:40:00.000Z"),
      lease_expires_at: lease,
    })),
    {
      ticket_id: "unreg-1",
      token: "ExponentPushToken[secret-dead-device]",
      created_at: new Date("2026-12-08T11:40:00.000Z"),
      lease_expires_at: lease,
    },
    {
      ticket_id: "msg-only-1",
      token: "ExponentPushToken[msg-only]",
      created_at: new Date("2026-12-08T11:40:00.000Z"),
      lease_expires_at: lease,
    },
    {
      ticket_id: "pending-1",
      token: "ExponentPushToken[pending]",
      created_at: new Date("2026-12-08T11:40:00.000Z"),
      lease_expires_at: lease,
    },
  ];

  globalThis.fetch = async () => {
    const data = {};
    for (let i = 0; i < 20; i += 1) data[`ok-${i}`] = { status: "ok" };
    data["unreg-1"] = {
      status: "error",
      message: "Device not registered",
      details: { error: "DeviceNotRegistered" },
    };
    data["msg-only-1"] = {
      status: "error",
      message: "Provider quota temporarily exceeded",
    };
    return new Response(JSON.stringify({ data }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const { mod, logs } = await loadPushReceipts({
      queryImpl: async (sql, params) => {
        queries.push({ sql, params });
        if (queries.length === 1) return { rows: claimedRows };
        if (sql.includes("disable_candidates"))
          return { rows: [{ id: "tok-1" }] };
        return { rows: [{ status: "pending" }] };
      },
    });

    assert.equal(await mod.processPushReceiptQueue(), 23);
    // 1 claim + 1 bulk settle/disable + 1 bulk pending/expired — NEVER 23 per-row queries
    assert.equal(queries.length, 3);

    const settleQuery = queries[1];
    assert.match(settleQuery.sql, /unnest\(/);
    assert.equal(settleQuery.params[0].length, 22);
    assert.equal(settleQuery.params[3][20], "DeviceNotRegistered");
    assert.equal(settleQuery.params[4][20], true);
    assert.equal(
      settleQuery.params[3][21],
      "Provider quota temporarily exceeded",
    );
    assert.equal(settleQuery.params[4][21], false);

    const pendingQuery = queries[2];
    assert.deepEqual(pendingQuery.params[0], ["pending-1"]);

    assert.equal(logs.warn.length, 1);
    assert.equal(logs.warn[0].fields.ok, 20);
    assert.equal(logs.warn[0].fields.errors, 2);
    assert.equal(logs.warn[0].fields.disabledTokens, 1);
    assert.ok(!JSON.stringify(logs.warn[0]).includes("secret-dead-device"));
  } finally {
    globalThis.fetch = origFetch;
    if (prev === undefined) delete process.env.EXPO_PUSH_ACCESS_TOKEN;
    else process.env.EXPO_PUSH_ACCESS_TOKEN = prev;
  }
});

test("processPushReceiptQueue honours 429 Retry-After via ExpoReceiptLookupError in one bulk release query", async () => {
  const prev = process.env.EXPO_PUSH_ACCESS_TOKEN;
  const origFetch = globalThis.fetch;
  process.env.EXPO_PUSH_ACCESS_TOKEN = "expo-token";
  const queries = [];
  const lease = new Date("2026-12-08T12:02:00.000Z");

  globalThis.fetch = async () =>
    new Response(JSON.stringify({ errors: [{ message: "rate limited" }] }), {
      status: 429,
      headers: {
        "content-type": "application/json",
        "retry-after": "180",
      },
    });

  try {
    const { mod, logs } = await loadPushReceipts({
      queryImpl: async (sql, params) => {
        queries.push({ sql, params });
        if (queries.length === 1) {
          return {
            rows: [
              {
                ticket_id: "t-1",
                token: "tok-1",
                created_at: new Date(),
                lease_expires_at: lease,
              },
              {
                ticket_id: "t-2",
                token: "tok-2",
                created_at: new Date(),
                lease_expires_at: lease,
              },
            ],
          };
        }
        return { rows: [] };
      },
    });

    assert.equal(await mod.processPushReceiptQueue(), 2);
    assert.equal(queries.length, 2);
    assert.match(queries[1].sql, /unnest\(/);
    assert.deepEqual(queries[1].params[0], ["t-1", "t-2"]);
    assert.equal(queries[1].params[2], "EXPO_RECEIPTS_RATE_LIMITED");
    assert.equal(queries[1].params[3], 180_000);
    assert.equal(logs.warn.length, 1);
  } finally {
    globalThis.fetch = origFetch;
    if (prev === undefined) delete process.env.EXPO_PUSH_ACCESS_TOKEN;
    else process.env.EXPO_PUSH_ACCESS_TOKEN = prev;
  }
});

test("purgeSettledPushReceipts deletes aged settled and expired receipts", async () => {
  const queries = [];
  const { mod } = await loadPushReceipts({
    queryImpl: async (sql, params) => {
      queries.push({ sql, params });
      return { rowCount: 4 };
    },
  });
  const deleted = await mod.purgeSettledPushReceipts(14);
  assert.equal(deleted, 4);
  assert.equal(queries.length, 1);
  assert.match(queries[0].sql, /DELETE FROM public\.mena_push_receipts/);
  assert.match(queries[0].sql, /status IN \('ok', 'error', 'expired'\)/);
  assert.ok(queries[0].params[0] instanceof Date);
});
