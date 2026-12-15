import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadMediaDownloadWorker({
  pendingDirectMedia,
  messageRow,
  connectionRow,
  evolutionImpl,
  filterResult,
  thumbnailError,
}) {
  const ops = { stored: [], updates: [] };
  const table = (name) =>
    new Proxy(
      { __table: name },
      { get: (t, k) => t[k] ?? `${name}.${String(k)}` },
    );
  const tables = Object.fromEntries(
    [
      "menaWhatsAppConnections",
      "menaWhatsAppDirectMessageMedia",
      "menaWhatsAppMessageMedia",
      "menaWhatsAppMessages",
    ].map((n) => [n, table(n)]),
  );

  let directSelectCalls = 0;
  const db = {
    select: () => {
      let tbl = "";
      const chain = {
        from: (t) => {
          tbl = t.__table;
          return chain;
        },
        where: () => chain,
        orderBy: () => chain,
        limit: () => chain,
        then: (resolve) => {
          if (tbl === "menaWhatsAppDirectMessageMedia") {
            directSelectCalls += 1;
            return resolve(
              directSelectCalls === 1 ? (pendingDirectMedia ?? []) : [],
            );
          }
          if (tbl === "menaWhatsAppMessages")
            return resolve(messageRow ? [messageRow] : []);
          if (tbl === "menaWhatsAppMessageMedia") return resolve([]);
          if (tbl === "menaWhatsAppConnections")
            return resolve(connectionRow ? [connectionRow] : []);
          return resolve([]);
        },
      };
      return chain;
    },
    update: (tbl) => ({
      set: (values) => {
        ops.updates.push({ table: tbl.__table, values });
        return {
          where: () => ({
            returning: async () =>
              tbl.__table === "menaWhatsAppDirectMessageMedia" &&
              values.downloadAttempts !== undefined
                ? [{ downloadAttempts: 1 }]
                : [{ id: "row-1" }],
            then: (resolve) => resolve(undefined),
          }),
        };
      },
    }),
  };

  globalThis.__waMediaTest = {
    db,
    tables,
    ops,
    evolutionImpl,
    filterResult,
    thumbnailError,
  };
  const stubs = {
    "drizzle-orm": `const op=(...a)=>a; export const and=op,eq=op,isNull=op,isNotNull=op,like=op,asc=op,gt=op,lte=op,ne=op,notExists=op,notLike=op,or=op,sql=op;`,
    "@workspace/db": `
      const __wm = globalThis.__waMediaTest;
      export const db = __wm.db;
      export const { menaWhatsAppConnections, menaWhatsAppDirectMessageMedia, menaWhatsAppMessageMedia, menaWhatsAppMessages } = __wm.tables;
    `,
    "whatsapp-message-scope": `export const extractMediaItemsFromMessage = () => [{
      mediaIndex: 0,
      mediaType: "image",
      mimeType: "image/jpeg",
      fileName: "photo.jpg",
      sizeBytes: 10,
      sha256: null,
      rawPayload: { key: { id: "prov-1" }, message: { imageMessage: { mimetype: "image/jpeg" } } },
    }];`,
    "whatsapp-evolution": `const __wm = globalThis.__waMediaTest; export const evolutionRequest = (...a) => __wm.evolutionImpl(...a);`,
    "whatsapp-sync-options": `const __wm = globalThis.__waMediaTest; export const filterWhatsAppMediaItems = (items) => __wm.filterResult ?? items;`,
    "workspace-record-access": `export const assertWorkspaceContext = async () => true;`,
    "whatsapp-media-expiry-policy.ts": `
      export const mediaDownloadAttemptLimit = () => 5;
      export const mediaDownloadFailureReason = ({ errorCode }) => errorCode;
      export const messageAgeMs = () => 1000;
    `,
    "whatsapp-media-storage": `
      const __wm = globalThis.__waMediaTest;
      export const createMediaThumbnail = async (b) => {
        if (__wm.thumbnailError) throw __wm.thumbnailError;
        return b;
      };
      export const hasMediaObject = async () => false;
      export const readMediaObject = async () => Buffer.alloc(0);
      export const resolveWhatsAppMediaStorageRoot = () => "/tmp/wa-media-test";
      export const storeMediaObject = async (p, b, ct) => { __wm.ops.stored.push({ p, size: b.length, ct }); return "supabase"; };
      export const thumbnailObjectPath = (p) => p + ".thumb";
    `,
    "whatsapp-product-extraction": `export const requeueWhatsAppProductBundle = async () => {};`,
    "value-utils.ts": `export const asRecord = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : null);`,
    "logger.ts": `export const logger = { error: () => {}, warn: () => {}, info: () => {} };`,
    "whatsapp-thumbnail-policy.ts": `
      export const THUMBNAIL_LEASE_MS = 60_000;
      export const THUMBNAIL_MAX_ATTEMPTS = 3;
      export const thumbnailErrorCode = () => "THUMB_ERR";
      export const thumbnailNextState = () => ({ status: "failed", nextAttemptAt: null });
    `,
  };

  try {
    const result = await build({
      entryPoints: [
        new URL("./whatsapp-media-download.ts", import.meta.url).pathname,
      ],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "wa-media-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const tail = args.path.split("/").at(-1);
              const hit = stubs[args.path]
                ? args.path
                : stubs[tail]
                  ? tail
                  : null;
              return hit ? { path: hit, namespace: "wm-stub" } : undefined;
            });
            builder.onLoad({ filter: /.*/, namespace: "wm-stub" }, (args) => ({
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
    return { mod, ops };
  } finally {
    delete globalThis.__waMediaTest;
  }
}

test("whatsapp-media-download stores valid direct media and schedules retry on transient Evolution errors", async () => {
  const directMedia = {
    id: "dm-media-1",
    ownerId: "u1",
    workspaceId: "ws-1",
    instanceName: "inst-1",
    providerMessageId: "prov-1",
    remoteJid: "967770000001@s.whatsapp.net",
    remoteJidHash: "hash-1",
    directMessageId: "dm-msg-1",
    mediaIndex: 0,
    mediaType: "image",
    mimeType: "image/jpeg",
    sourceMetadata: {
      sourceMessage: { imageMessage: { mimetype: "image/jpeg" } },
      messageKey: { id: "prov-1", remoteJid: "967770000001@s.whatsapp.net" },
    },
    downloadAttempts: 0,
    downloadStatus: "pending",
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  // 1. Successful direct media download stores payload & marks stored
  const okWorker = await loadMediaDownloadWorker({
    pendingDirectMedia: [directMedia],
    evolutionImpl: async () => ({
      base64: Buffer.from("jpeg-bytes").toString("base64"),
      mimetype: "image/jpeg",
    }),
  });
  const okCount = await okWorker.mod.processWhatsAppDirectMediaDownloadQueue();
  assert.equal(okCount, 1);
  assert.equal(okWorker.ops.stored.length, 2);
  assert.equal(okWorker.ops.stored[0].ct, "image/jpeg");
  assert.equal(okWorker.ops.stored[1].ct, "image/webp");
  assert.equal(okWorker.ops.stored[1].p, `${okWorker.ops.stored[0].p}.thumb`);
  assert.ok(
    okWorker.ops.updates.some(
      (u) =>
        u.table === "menaWhatsAppDirectMessageMedia" &&
        u.values.downloadStatus === "stored" &&
        u.values.thumbnailPath === `${okWorker.ops.stored[0].p}.thumb`,
    ),
  );

  // 1b. Inline thumbnail failure does not fail the original media download
  const thumbFailWorker = await loadMediaDownloadWorker({
    pendingDirectMedia: [directMedia],
    thumbnailError: new Error("SHARP_CORRUPT"),
    evolutionImpl: async () => ({
      base64: Buffer.from("jpeg-bytes").toString("base64"),
      mimetype: "image/jpeg",
    }),
  });
  assert.equal(
    await thumbFailWorker.mod.processWhatsAppDirectMediaDownloadQueue(),
    1,
  );
  assert.equal(thumbFailWorker.ops.stored.length, 1);
  assert.ok(
    thumbFailWorker.ops.updates.some(
      (u) =>
        u.table === "menaWhatsAppDirectMessageMedia" &&
        u.values.downloadStatus === "stored" &&
        u.values.thumbnailPath === null,
    ),
  );

  // 2. Transient timeout leaves status "pending" with a future nextAttemptAt
  const retryWorker = await loadMediaDownloadWorker({
    pendingDirectMedia: [directMedia],
    evolutionImpl: async () => {
      throw new Error("EVOLUTION_API_TIMEOUT");
    },
  });
  const retryCount =
    await retryWorker.mod.processWhatsAppDirectMediaDownloadQueue();
  assert.equal(retryCount, 0);
  const claimUpdate = retryWorker.ops.updates.find(
    (u) =>
      u.table === "menaWhatsAppDirectMessageMedia" &&
      u.values.downloadAttempts !== undefined,
  );
  assert.ok(claimUpdate);
  assert.ok(claimUpdate.values.nextAttemptAt.getTime() > Date.now());
  const retryUpdate = retryWorker.ops.updates.find(
    (u) =>
      u.table === "menaWhatsAppDirectMessageMedia" &&
      u.values.downloadStatus === "pending" &&
      u.values.lastError !== undefined &&
      u.values.nextAttemptAt instanceof Date,
  );
  assert.ok(retryUpdate);
  assert.ok(retryUpdate.values.nextAttemptAt.getTime() > Date.now());

  // 3. An exhausted pending row becomes terminal instead of blocking the
  // oldest-first queue forever after a worker crash.
  const exhaustedWorker = await loadMediaDownloadWorker({
    pendingDirectMedia: [{ ...directMedia, downloadAttempts: 5 }],
    evolutionImpl: async () => ({}),
  });
  assert.equal(
    await exhaustedWorker.mod.processWhatsAppDirectMediaDownloadQueue(),
    0,
  );
  assert.ok(
    exhaustedWorker.ops.updates.some(
      (u) =>
        u.table === "menaWhatsAppDirectMessageMedia" &&
        u.values.downloadStatus === "failed" &&
        u.values.lastError === "MEDIA_DOWNLOAD_ATTEMPTS_EXHAUSTED",
    ),
  );

  // 4. Filtered-out group message media marks message "not_required"
  const filteredWorker = await loadMediaDownloadWorker({
    messageRow: {
      id: "msg-1",
      ownerId: "u1",
      workspaceId: "ws-1",
      instanceName: "inst-1",
      groupId: "grp-1",
      mediaAvailable: true,
      mediaDownloadStatus: "pending",
      sourceMediaPayload: [{ mediaType: "video" }],
    },
    connectionRow: {
      syncMessagesEnabled: true,
      syncImagesEnabled: true,
      syncVideosEnabled: false,
    },
    filterResult: [],
    evolutionImpl: async () => ({}),
  });
  const resolved = await filteredWorker.mod.retryWhatsAppMediaDownload({
    id: "msg-1",
    ownerId: "u1",
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "grp-1",
  });
  assert.equal(resolved, true);
  assert.ok(
    filteredWorker.ops.updates.some(
      (u) =>
        u.table === "menaWhatsAppMessages" &&
        u.values.mediaDownloadStatus === "not_required",
    ),
  );
});

test("retry storage outages, never expired or permanently forbidden attachments", async () => {
  const { mod } = await loadMediaDownloadWorker({});
  assert.equal(
    mod.isRetryableMediaError("SUPABASE_STORAGE_UPLOAD_HTTP_503"),
    true,
  );
  assert.equal(
    mod.isRetryableMediaError("SUPABASE_STORAGE_UPLOAD_HTTP_403"),
    false,
  );
  assert.equal(
    mod.isRetryableMediaError("WHATSAPP_MEDIA_EXPIRED_UPSTREAM"),
    false,
  );
});

test("live media gets the first three starts while history retains six of 24 seats", async () => {
  const { mod } = await loadMediaDownloadWorker({});
  const oldest = Array.from({ length: 24 }, (_, i) => ({ id: `old-${i}` }));
  const live = Array.from({ length: 30 }, (_, i) => ({ id: `live-${i}` }));
  const batch = mod.prioritizeMediaBatch(oldest, live);
  assert.equal(batch.length, 24);
  assert.deepEqual(batch.slice(0, 4), [...live.slice(0, 3), oldest[0]]);
  assert.deepEqual(
    batch.filter((m) => m.id.startsWith("old")),
    oldest.slice(0, 6),
  );
  assert.deepEqual(mod.prioritizeMediaBatch(oldest, []), oldest);
  const overlap = mod.prioritizeMediaBatch(oldest, [oldest[2], live[0]]);
  assert.equal(new Set(overlap.map((m) => m.id)).size, 24);
});
