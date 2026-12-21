import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";

async function loadWhatsAppGroups(connectionRow) {
  globalThis.__wagTest = { connectionRow };
  class EvolutionApiError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }
  globalThis.__wagTest.EvolutionApiError = EvolutionApiError;
  const stubs = {
    express: `export const Router = () => ({ get() {}, put() {}, post() {}, delete() {} });`,
    "drizzle-orm": `export const and = () => ({}), eq = () => ({});`,
    "@workspace/db": `
      const __row = globalThis.__wagTest.connectionRow;
      export const menaWhatsAppConnections = {}, menaWhatsAppGroupSelections = {};
      export const db = {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => (__row ? [__row] : []),
            }),
          }),
        }),
      };
    `,
    "../lib/owner-access": `export const requireOwnerId = () => "owner-1";`,
    "../lib/workspace-context": `export const requireWorkspace = (_q, _s, n) => n(); export const requestWorkspaceId = () => "ws-1";`,
    "../lib/whatsapp-groups": `export const EVOLUTION_GROUP_FETCH_TIMEOUT_MS = 1000; export const normalizeEvolutionGroups = (v) => v;`,
    "../lib/whatsapp-evolution": `export const EvolutionApiError = globalThis.__wagTest.EvolutionApiError; export const evolutionRequest = async () => [];`,
    "../lib/whatsapp-group-identity": `export const reconcileWhatsAppGroupDirectory = async () => {}; export const loadWhatsAppGroupTrustStatuses = async () => new Map();`,
    "./whatsapp-route-errors": `export const evolutionErrorResponse = () => {};`,
    "../lib/logger.ts": `export const logger = { info() {}, warn() {}, error() {} };`,
  };
  const result = await build({
    entryPoints: [new URL("./whatsapp-groups.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "wag-stub",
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
  delete globalThis.__wagTest;
  return mod;
}

test("the directory response carries the trust tri-state for the merchant", () => {
  // دليل الواجهة: the merchant sees WHY a group is discovered, verified or
  // rejected — the merge is pinned here so a refactor cannot silently drop it.
  const source = readFileSync(
    new URL("./whatsapp-groups.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /await loadWhatsAppGroupTrustStatuses\(\{/);
  assert.match(
    source,
    /\.\.\.\(trustByJid\.get\(group\.groupJid\) \?\? \{\}\)/,
  );
  assert.match(
    source,
    /groupJids: groups\.map\(\(group\) => group\.groupJid\)/,
  );
});

test("connectedWhatsAppForWorkspace rejects missing or disconnected connections and returns open ones", async () => {
  const missing = await loadWhatsAppGroups(null);
  await assert.rejects(
    missing.connectedWhatsAppForWorkspace("ws-1"),
    /WHATSAPP_CONNECTION_NOT_FOUND/,
  );

  const closed = await loadWhatsAppGroups({
    instanceName: "inst-1",
    status: "disconnected",
  });
  await assert.rejects(
    closed.connectedWhatsAppForWorkspace("ws-1"),
    /WHATSAPP_CONNECTION_NOT_OPEN/,
  );

  const open = await loadWhatsAppGroups({
    instanceName: "inst-1",
    status: "connected",
  });
  assert.equal(
    (await open.connectedWhatsAppForWorkspace("ws-1")).instanceName,
    "inst-1",
  );
});
