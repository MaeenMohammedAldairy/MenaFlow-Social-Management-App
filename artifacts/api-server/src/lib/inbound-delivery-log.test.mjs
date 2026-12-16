import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { build } from "esbuild";

test("fetchInboundWebhookAttempts places unattributed predicate outside the attribution AND", async (t) => {
  const capturedWhere = [];
  globalThis.__idlTest = { capturedWhere };
  t.after(() => delete globalThis.__idlTest);

  const stubs = {
    "drizzle-orm": `
      export const and = (...args) => ({ op: "and", args: args.filter(Boolean) });
      export const or = (...args) => ({ op: "or", args: args.filter(Boolean) });
      export const eq = (col, val) => ({ op: "eq", col, val });
      export const gte = (col, val) => ({ op: "gte", col, val });
      export const lt = (col, val) => ({ op: "lt", col, val });
      export const inArray = (col, val) => ({ op: "inArray", col, val });
      export const isNull = (col) => ({ op: "isNull", col });
      export const asc = (col) => col;
      export const desc = (col) => col;
    `,
    "@workspace/db": `
      const __st = globalThis.__idlTest;
      export const menaInboundWebhookEvents = {
        id: "id",
        platform: "platform",
        event: "event",
        deliveryConfirmed: "deliveryConfirmed",
        workspaceId: "workspaceId",
        instanceName: "instanceName",
        accountId: "accountId",
        context: "context",
        createdAt: "createdAt",
      };
      export const db = {
        select: () => ({
          from: () => ({
            where: (clause) => {
              __st.capturedWhere.push(clause);
              return { orderBy: () => ({ limit: async () => [] }) };
            },
          }),
        }),
      };
    `,
    "./logger.ts": `export const logger = { info() {}, warn() {}, error() {} };`,
  };

  const result = await build({
    entryPoints: [
      new URL("./inbound-delivery-log.ts", import.meta.url).pathname,
    ],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "idl-stub",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) =>
            stubs[args.path] ? { path: args.path, namespace: "stub" } : null,
          );
          b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubs[args.path],
            loader: "js",
          }));
        },
      },
    ],
  });
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}#${randomUUID()}`
  );

  await mod.fetchInboundWebhookAttempts({
    workspaceId: "ws-1",
    platforms: ["facebook"],
    includeUnattributed: false,
  });
  await mod.fetchInboundWebhookAttempts({
    workspaceId: "ws-1",
    platforms: ["facebook"],
    includeUnattributed: true,
  });

  const withoutUnattributed = capturedWhere[0];
  assert.equal(withoutUnattributed.args[1].op, "and");

  const withUnattributed = capturedWhere[1];
  const visibility = withUnattributed.args[1];
  assert.equal(visibility.op, "or");
  assert.deepEqual(visibility.args[1], {
    op: "and",
    args: [
      { op: "isNull", col: "platform" },
      { op: "isNull", col: "workspaceId" },
    ],
  });
});
