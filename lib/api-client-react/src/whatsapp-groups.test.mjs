/**
 * The sync trigger is the one request whose honest latency scales with the
 * merchant's selected groups: the server walks every group before it can
 * answer 202. The default read deadline fired first and the merchant was told
 * "تعذرت المزامنة" while the sync had already started server-side. The
 * trigger therefore arms its own longer deadline — still bounded, still
 * overridable by a caller that knows better.
 *
 * Bundled through esbuild with the generated client stubbed, the same way
 * `whatsapp-media-download.test.mjs` reaches modules whose import graph is not
 * plain-ESM resolvable.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadWhatsAppGroups() {
  const calls = [];
  globalThis.__waGroupsTest = { calls };
  const stubs = {
    "./generated/api": `
      const __g = globalThis.__waGroupsTest;
      export const triggerWhatsAppSync = async (body, options) => {
        __g.calls.push({ body, options });
        return { status: "started", groups: [] };
      };
      export const listWhatsAppGroupMessages = async () => ({ messages: [], total: 0 });
      export const getWhatsAppGroupSelections = async () => ({});
      export const getWhatsAppGroups = async () => ({});
      export const getWhatsAppSyncStatus = async () => ({});
      export const saveWhatsAppGroupSelections = async () => ({});
      export const updateWhatsAppSyncSettings = async () => ({});
    `,
  };
  try {
    const result = await build({
      entryPoints: [new URL("./whatsapp-groups.ts", import.meta.url).pathname],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "wa-groups-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const tail = args.path.split("/").at(-1);
              const hit = stubs[args.path]
                ? args.path
                : stubs[tail]
                  ? tail
                  : null;
              return hit
                ? { path: hit, namespace: "wa-groups-stub" }
                : undefined;
            });
            builder.onLoad(
              { filter: /.*/, namespace: "wa-groups-stub" },
              (args) => ({
                contents: stubs[args.path],
                loader: "js",
              }),
            );
          },
        },
      ],
    });
    const mod = await import(
      `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}#${Math.random()}`
    );
    return { mod, calls };
  } finally {
    delete globalThis.__waGroupsTest;
  }
}

test("the sync trigger arms its own deadline and lets callers override it", async () => {
  const { mod, calls } = await loadWhatsAppGroups();

  assert.equal(mod.WHATSAPP_SYNC_TRIGGER_TIMEOUT_MS, 60_000);

  await mod.triggerWhatsAppSyncNow(true, undefined, 500, "group-1@g.us");
  assert.equal(calls[0].options.timeoutMs, 60_000, "default deadline is armed");
  assert.deepEqual(calls[0].body, {
    includeHistory: true,
    historyLimit: 500,
    groupJid: "group-1@g.us",
  });

  await mod.triggerWhatsAppSyncNow(false, { timeoutMs: 5_000 });
  assert.equal(calls[1].options.timeoutMs, 5_000, "a caller deadline wins");
  assert.deepEqual(calls[1].body, { includeHistory: false });
});
