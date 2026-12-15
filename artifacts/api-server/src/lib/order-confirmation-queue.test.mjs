import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadOrderQueueModule() {
  const counts = { updates: 0, transactions: 0 };
  globalThis.__orderQueueCounts = counts;
  const stubs = {
    "@workspace/db": `
      const table = (name) => new Proxy({ __table: name }, { get: (t, k) => t[k] ?? name + "." + String(k) });
      export const menaOrders = table("menaOrders");
      export const db = {
        update: () => ({
          set: () => ({
            where: async () => { globalThis.__orderQueueCounts.updates += 1; },
          }),
        }),
        transaction: async (fn) => {
          globalThis.__orderQueueCounts.transactions += 1;
          const tx = {
            select: () => {
              const chain = {
                from: () => chain,
                where: () => chain,
                orderBy: () => chain,
                limit: () => chain,
                for: async () => [],
              };
              return chain;
            },
          };
          return fn(tx);
        },
      };
    `,
    "./order-confirmation-policy": `
      export const ORDER_CONFIRMATION_MAX_ATTEMPTS = 3;
      export const confirmationAttemptsExhausted = (n) => n >= 3;
    `,
    "order-confirmation-policy": `
      export const ORDER_CONFIRMATION_MAX_ATTEMPTS = 3;
      export const confirmationAttemptsExhausted = (n) => n >= 3;
    `,
  };
  const result = await build({
    entryPoints: [
      new URL("./order-confirmation-queue.ts", import.meta.url).pathname,
    ],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "order-q-stub",
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, (args) => {
            const tail = args.path.split("/").at(-1);
            const hit = stubs[args.path]
              ? args.path
              : stubs[tail]
                ? tail
                : null;
            return hit ? { path: hit, namespace: "oq-stub" } : undefined;
          });
          builder.onLoad({ filter: /.*/, namespace: "oq-stub" }, (args) => ({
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
  return { mod, counts };
}

test("claimNextOrderConfirmation throttles staleSweeps while still claiming every tick", async () => {
  const { mod, counts } = await loadOrderQueueModule();
  const queue = {
    columns: {
      status: "s",
      attempts: "a",
      leaseExpiresAt: "l",
      nextRunAt: "n",
    },
    patches: {
      sweep: () => ({}),
      exhausted: () => ({}),
      claim: () => ({}),
    },
    leaseMs: 60_000,
    orderBy: "asc",
    staleSweeps: [
      { from: "sending", to: "unknown", error: "UNKNOWN" },
      {
        from: "processing",
        to: "failed",
        error: "FAILED",
        exhaustedOnly: true,
      },
    ],
    process: async () => {},
  };

  const t0 = new Date("2026-12-15T10:00:00.000Z");
  await mod.claimNextOrderConfirmation(queue, t0);
  assert.equal(counts.updates, 2);
  assert.equal(counts.transactions, 1);

  await mod.claimNextOrderConfirmation(queue, new Date(t0.getTime() + 10_000));
  assert.equal(counts.updates, 2, "sweeps must be throttled inside 30s");
  assert.equal(counts.transactions, 2, "claim must still run every tick");

  await mod.claimNextOrderConfirmation(queue, new Date(t0.getTime() + 30_000));
  assert.equal(counts.updates, 4, "sweeps must run again after 30s");
  assert.equal(counts.transactions, 3);

  await mod.claimNextOrderConfirmation(queue, new Date(t0.getTime() + 5_000));
  assert.equal(counts.updates, 6, "clock going backwards must trigger sweep");
  assert.equal(counts.transactions, 4);
});
