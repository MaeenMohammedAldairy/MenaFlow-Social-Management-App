import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadMediaDownloadWorker({
  pendingDirectMedia,
  reusableDirectMedia,
  messageRow,
  connectionRow,
  evolutionImpl,
  filterResult,
  extractedMedia,
  thumbnailError,
  hasMedia = false,
  enforceMessagePredicate = false,
  beforeMessageUpdate,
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
            if (directSelectCalls === 1)
              return resolve(pendingDirectMedia ?? []);
            return resolve(reusableDirectMedia ? [reusableDirectMedia] : []);
          }
          if (tbl === "menaWhatsAppMessages")
            return resolve(messageRow ? [{ ...messageRow }] : []);
          if (tbl === "menaWhatsAppMessageMedia") return resolve([]);
          if (tbl === "menaWhatsAppConnections")
            return resolve(connectionRow ? [connectionRow] : []);
          return resolve([]);
        },
      };
      return chain;
    },
    update: (tbl) => ({
      set: (values) => ({
        where: (predicate) => {
          const run = async () => {
            if (tbl.__table === "menaWhatsAppMessages" && beforeMessageUpdate) {
              await beforeMessageUpdate(messageRow);
            }
            ops.updates.push({ table: tbl.__table, values, predicate });
            if (
              tbl.__table === "menaWhatsAppDirectMessageMedia" &&
              values.downloadAttempts !== undefined
            ) {
              return [{ downloadAttempts: 1 }];
            }
            if (
              tbl.__table === "menaWhatsAppMessages" &&
              enforceMessagePredicate
            ) {
              const evalPred = (p) => {
                if (!p) return true;
                if (p.op === "and") return p.args.every(evalPred);
                if (p.op === "eq") {
                  const key = String(p.args[0]).split(".").at(-1);
                  return messageRow?.[key] === p.args[1];
                }
                if (p.op === "ne") {
                  const key = String(p.args[0]).split(".").at(-1);
                  return messageRow?.[key] !== p.args[1];
                }
                throw new Error(`Unsupported test predicate op: ${p.op}`);
              };
              if (!messageRow || !evalPred(predicate)) return [];
              Object.assign(messageRow, values);
              return [{ id: messageRow.id }];
            }
            return [{ id: "row-1" }];
          };
          return {
            returning: () => run(),
            then: (resolve, reject) =>
              run().then(() => resolve(undefined), reject),
          };
        },
      }),
    }),
  };

  globalThis.__waMediaTest = {
    db,
    tables,
    ops,
    evolutionImpl,
    filterResult,
    extractedMedia,
    thumbnailError,
    hasMedia,
  };
  const stubs = {
    "drizzle-orm": `const tagged=(op)=>(...args)=>({op,args}); const op=(...a)=>a; export const and=tagged("and"),eq=tagged("eq"),ne=tagged("ne"),isNull=op,isNotNull=op,like=op,asc=op,gt=op,gte=op,lt=op,lte=op,notExists=op,notLike=op,or=op,sql=op;`,
    "@workspace/db": `
      const __wm = globalThis.__waMediaTest;
      export const db = __wm.db;
      export const { menaWhatsAppConnections, menaWhatsAppDirectMessageMedia, menaWhatsAppMessageMedia, menaWhatsAppMessages } = __wm.tables;
    `,
    "whatsapp-message-scope": `const __wm = globalThis.__waMediaTest; export const extractMediaItemsFromMessage = () => __wm.extractedMedia ?? [{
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
      export const FAILED_MEDIA_REVIVAL_COOLDOWN_MS = 6 * 60 * 60_000;
      export const MEDIA_UPSTREAM_EXPIRY_AGE_MS = 21 * 24 * 60 * 60 * 1000;
      export const shouldReviveFailedMedia = () => false;
      export const mediaDownloadRetryAt = (attempt, now = new Date()) => new Date(now.getTime() + Math.min(15 * 60_000, 30_000 * 2 ** Math.max(0, (Number.isFinite(attempt) ? attempt : 0) - 1)));
      export const MEDIA_STORAGE_QUOTA_RETRY_DELAY_MS = 6 * 60 * 60_000;
      export const isStorageQuotaUploadError = (code) => code?.trim() === "SUPABASE_STORAGE_UPLOAD_HTTP_402";
      export const mediaStorageQuotaRetryAt = (now = new Date()) => new Date(now.getTime() + MEDIA_STORAGE_QUOTA_RETRY_DELAY_MS);
      const __waUrgencyTime = (v) => v instanceof Date ? v.getTime() : v ? new Date(v).getTime() : null;
      export const sortWhatsAppMediaByUrgency = (rows) => [...rows].sort((a, b) => {
        const aSent = __waUrgencyTime(a.messageTimestamp), bSent = __waUrgencyTime(b.messageTimestamp);
        if (aSent !== null && bSent !== null && aSent !== bSent) return aSent - bSent;
        if (aSent !== null && bSent === null) return -1;
        if (aSent === null && bSent !== null) return 1;
        const aTouched = __waUrgencyTime(a.updatedAt) ?? __waUrgencyTime(a.createdAt);
        const bTouched = __waUrgencyTime(b.updatedAt) ?? __waUrgencyTime(b.createdAt);
        if (aTouched !== null && bTouched !== null && aTouched !== bTouched) return aTouched - bTouched;
        if (aTouched !== null && bTouched === null) return -1;
        if (aTouched === null && bTouched !== null) return 1;
        return 0;
      });
    `,
    "whatsapp-media-storage": `
      const __wm = globalThis.__waMediaTest;
      export const createMediaThumbnail = async (b) => {
        if (__wm.thumbnailError) throw __wm.thumbnailError;
        return b;
      };
      export const hasMediaObject = async () => Boolean(__wm.hasMedia);
      export const readMediaObject = async () => Buffer.alloc(0);
      export const resolveWhatsAppMediaStorageRoot = () => "/tmp/wa-media-test";
      export const storeMediaObject = async (p, b, ct) => { __wm.ops.stored.push({ p, size: b.length, ct }); return "supabase"; };
      export const thumbnailObjectPath = (p) => p + ".thumb";
    `,
    "whatsapp-product-extraction": `const __wm = globalThis.__waMediaTest; export const requeueWhatsAppProductBundle = async (wsId, msgId) => { __wm.ops.requeued = __wm.ops.requeued ?? []; __wm.ops.requeued.push({ wsId, msgId }); };`,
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
      footer: { js: "export { mediaBuffer };" },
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
      base64: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString(
        "base64",
      ),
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
      base64: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString(
        "base64",
      ),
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
        u.values.mediaAvailable === false &&
        u.values.mediaDownloadStatus === "not_required" &&
        u.values.sourceMediaPayload === null,
    ),
  );
  assert.deepEqual(filteredWorker.ops.requeued, [
    { wsId: "ws-1", msgId: "msg-1" },
  ]);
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

test("enforces media MIME allowlist and blocks unsupported types permanently without fetching", async () => {
  const { mod } = await loadMediaDownloadWorker({});
  for (const allowed of [
    "image/jpeg",
    "IMAGE/PNG; charset=binary",
    "image/webp",
    "video/mp4",
    "video/quicktime",
  ]) {
    assert.equal(mod.isAllowedWhatsAppMediaMimeType(allowed), true, allowed);
  }
  for (const blocked of [
    "image/svg+xml",
    "application/pdf",
    "application/octet-stream",
    "audio/ogg",
    "text/html",
    "",
    null,
    undefined,
  ]) {
    assert.equal(
      mod.isAllowedWhatsAppMediaMimeType(blocked),
      false,
      String(blocked),
    );
  }
  assert.equal(
    mod.isRetryableMediaError("WHATSAPP_MEDIA_UNSUPPORTED_MIME_TYPE"),
    false,
  );
  assert.equal(
    mod.isRetryableMediaError("WHATSAPP_MEDIA_UNSUPPORTED_TYPE"),
    false,
  );

  const baseDirect = {
    id: "dm-blocked",
    ownerId: "u1",
    workspaceId: "ws-1",
    instanceName: "inst-1",
    providerMessageId: "prov-blocked",
    remoteJid: "967770000001@s.whatsapp.net",
    remoteJidHash: "hash-1",
    directMessageId: "dm-msg-1",
    mediaIndex: 0,
    mediaType: "image",
    mimeType: "image/svg+xml",
    sourceMetadata: {
      sourceMessage: { imageMessage: { mimetype: "image/svg+xml" } },
      messageKey: {
        id: "prov-blocked",
        remoteJid: "967770000001@s.whatsapp.net",
      },
    },
    downloadAttempts: 0,
    downloadStatus: "pending",
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  // Disallowed advertised MIME is rejected before calling Evolution or storing.
  let fetchCalls = 0;
  const svgWorker = await loadMediaDownloadWorker({
    pendingDirectMedia: [baseDirect],
    extractedMedia: [
      {
        mediaIndex: 0,
        mediaType: "image",
        mimeType: "image/svg+xml",
        fileName: "x.svg",
        sizeBytes: 10,
        sourceSha256: null,
        base64Data: null,
        mediaUrl: "/x.svg",
        caption: null,
        sourceMessage: baseDirect.sourceMetadata.sourceMessage,
      },
    ],
    evolutionImpl: async () => {
      fetchCalls += 1;
      return {
        base64: Buffer.from("<svg/>").toString("base64"),
        mimetype: "image/svg+xml",
      };
    },
  });
  await svgWorker.mod.processWhatsAppDirectMediaDownloadQueue();
  assert.equal(fetchCalls, 0);
  assert.equal(svgWorker.ops.stored.length, 0);

  // Sticker carrying image/webp is rejected as unsupported media type even though image/webp is allowlisted.
  const stickerWorker = await loadMediaDownloadWorker({
    pendingDirectMedia: [
      {
        ...baseDirect,
        id: "dm-sticker",
        mediaType: "sticker",
        mimeType: "image/webp",
      },
    ],
    extractedMedia: [
      {
        mediaIndex: 0,
        mediaType: "sticker",
        mimeType: "image/webp",
        fileName: null,
        sizeBytes: 10,
        sourceSha256: null,
        base64Data: null,
        mediaUrl: "/s.webp",
        caption: null,
        sourceMessage: { stickerMessage: { mimetype: "image/webp" } },
      },
    ],
    evolutionImpl: async () => {
      fetchCalls += 1;
      return {
        base64: Buffer.from("webp").toString("base64"),
        mimetype: "image/webp",
      };
    },
  });
  await stickerWorker.mod.processWhatsAppDirectMediaDownloadQueue();
  assert.equal(fetchCalls, 0);
  assert.equal(stickerWorker.ops.stored.length, 0);

  // When advertised MIME is missing, a downloaded payload with disallowed MIME is rejected before storing.
  const sniffedWorker = await loadMediaDownloadWorker({
    pendingDirectMedia: [
      { ...baseDirect, id: "dm-bin", mediaType: "image", mimeType: null },
    ],
    extractedMedia: [
      {
        mediaIndex: 0,
        mediaType: "image",
        mimeType: null,
        fileName: "payload.bin",
        sizeBytes: 10,
        sourceSha256: null,
        base64Data: null,
        mediaUrl: "/p.bin",
        caption: null,
        sourceMessage: { imageMessage: {} },
      },
    ],
    evolutionImpl: async () => {
      fetchCalls += 1;
      return {
        base64: Buffer.from("binary").toString("base64"),
        mimetype: "application/octet-stream",
      };
    },
  });
  await sniffedWorker.mod.processWhatsAppDirectMediaDownloadQueue();
  assert.equal(fetchCalls, 1);
  assert.equal(sniffedWorker.ops.stored.length, 0);
  assert.ok(
    sniffedWorker.ops.updates.some(
      (u) =>
        u.table === "menaWhatsAppDirectMessageMedia" &&
        u.values.downloadStatus === "failed" &&
        u.values.lastError === "WHATSAPP_MEDIA_UNSUPPORTED_MIME_TYPE",
    ),
  );

  // Direct Inbox allows audio/ogg and application/pdf (with matching magic bytes, no thumbnail).
  assert.equal(
    mod.isAllowedWhatsAppMediaMimeType(
      "audio/ogg; codecs=opus",
      "audio",
      "direct",
    ),
    true,
  );
  assert.equal(
    mod.isAllowedWhatsAppMediaMimeType("application/pdf", "document", "direct"),
    true,
  );
  // Group scope rejects audio/pdf; mediaType must also match mimeType.
  assert.equal(
    mod.isAllowedWhatsAppMediaMimeType("audio/ogg", "audio", "group"),
    false,
  );
  assert.equal(
    mod.isAllowedWhatsAppMediaMimeType("application/pdf", "document", "group"),
    false,
  );
  assert.equal(
    mod.isAllowedWhatsAppMediaMimeType("video/mp4", "image", "direct"),
    false,
  );
  assert.equal(
    mod.isAllowedWhatsAppMediaMimeType("image/jpeg", "document", "direct"),
    false,
  );

  const pdfWorker = await loadMediaDownloadWorker({
    pendingDirectMedia: [
      {
        ...baseDirect,
        id: "dm-pdf",
        mediaType: "document",
        mimeType: "application/pdf",
      },
    ],
    extractedMedia: [
      {
        mediaIndex: 0,
        mediaType: "document",
        mimeType: "application/pdf",
        fileName: "catalog.pdf",
        sizeBytes: 9,
        sourceSha256: null,
        base64Data: null,
        mediaUrl: "/catalog.pdf",
        caption: null,
        sourceMessage: { documentMessage: { mimetype: "application/pdf" } },
      },
    ],
    evolutionImpl: async () => ({
      base64: Buffer.from("%PDF-1.7\n").toString("base64"),
      mimetype: "application/pdf",
    }),
  });
  await pdfWorker.mod.processWhatsAppDirectMediaDownloadQueue();
  assert.equal(pdfWorker.ops.stored.length, 1);
  assert.equal(pdfWorker.ops.stored[0].ct, "application/pdf");

  const audioWorker = await loadMediaDownloadWorker({
    pendingDirectMedia: [
      {
        ...baseDirect,
        id: "dm-audio",
        mediaType: "audio",
        mimeType: "audio/ogg",
      },
    ],
    extractedMedia: [
      {
        mediaIndex: 0,
        mediaType: "audio",
        mimeType: "audio/ogg",
        fileName: "voice.ogg",
        sizeBytes: 8,
        sourceSha256: null,
        base64Data: null,
        mediaUrl: "/voice.ogg",
        caption: null,
        sourceMessage: { audioMessage: { mimetype: "audio/ogg" } },
      },
    ],
    evolutionImpl: async () => ({
      base64: Buffer.from("OggS\x00\x02\x00\x00").toString("base64"),
      mimetype: "audio/ogg; codecs=opus",
    }),
  });
  await audioWorker.mod.processWhatsAppDirectMediaDownloadQueue();
  assert.equal(audioWorker.ops.stored.length, 1);
  assert.equal(audioWorker.ops.stored[0].ct, "audio/ogg");

  // Spoofed magic bytes (claiming image/jpeg while sending HTML/PDF bytes) are rejected.
  const spoofWorker = await loadMediaDownloadWorker({
    pendingDirectMedia: [
      {
        ...baseDirect,
        id: "dm-spoof",
        mediaType: "image",
        mimeType: "image/jpeg",
      },
    ],
    extractedMedia: [
      {
        mediaIndex: 0,
        mediaType: "image",
        mimeType: "image/jpeg",
        fileName: "fake.jpg",
        sizeBytes: 9,
        sourceSha256: null,
        base64Data: null,
        mediaUrl: "/fake.jpg",
        caption: null,
        sourceMessage: { imageMessage: { mimetype: "image/jpeg" } },
      },
    ],
    evolutionImpl: async () => ({
      base64: Buffer.from("%PDF-1.7\n").toString("base64"),
      mimetype: "image/jpeg",
    }),
  });
  await spoofWorker.mod.processWhatsAppDirectMediaDownloadQueue();
  assert.equal(spoofWorker.ops.stored.length, 0);
  assert.ok(
    spoofWorker.ops.updates.some(
      (u) =>
        u.table === "menaWhatsAppDirectMessageMedia" &&
        u.values.lastError === "WHATSAPP_MEDIA_SIGNATURE_MISMATCH",
    ),
  );

  // Reusable media with a mismatched MIME type is ignored and re-fetched instead of blindly reused.
  const realJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const realJpegHashB64 = createHash("sha256")
    .update(realJpeg)
    .digest("base64");
  let reuseFetches = 0;
  const reuseWorker = await loadMediaDownloadWorker({
    pendingDirectMedia: [
      {
        ...baseDirect,
        id: "dm-reuse",
        mediaType: "image",
        mimeType: "image/jpeg",
      },
    ],
    reusableDirectMedia: {
      storagePath: "ws-1/old.svg",
      storageProvider: "supabase",
      mimeType: "image/svg+xml",
      sizeBytes: realJpeg.length,
      sha256: createHash("sha256").update(realJpeg).digest("hex"),
      thumbnailPath: null,
    },
    hasMedia: true,
    extractedMedia: [
      {
        mediaIndex: 0,
        mediaType: "image",
        mimeType: "image/jpeg",
        fileName: "real.jpg",
        sizeBytes: realJpeg.length,
        sourceSha256: realJpegHashB64,
        base64Data: null,
        mediaUrl: "/real.jpg",
        caption: null,
        sourceMessage: { imageMessage: { mimetype: "image/jpeg" } },
      },
    ],
    evolutionImpl: async () => {
      reuseFetches += 1;
      return {
        base64: realJpeg.toString("base64"),
        mimetype: "image/jpeg",
      };
    },
  });
  await reuseWorker.mod.processWhatsAppDirectMediaDownloadQueue();
  assert.equal(reuseFetches, 1);
  assert.equal(reuseWorker.ops.stored[0].ct, "image/jpeg");

  // Valid reusable media with matching MIME is reused without fetching Evolution.
  let validReuseFetches = 0;
  const validReuseWorker = await loadMediaDownloadWorker({
    pendingDirectMedia: [
      {
        ...baseDirect,
        id: "dm-reuse-ok",
        mediaType: "image",
        mimeType: "image/jpeg",
      },
    ],
    reusableDirectMedia: {
      storagePath: "ws-1/good.jpeg",
      storageProvider: "supabase",
      mimeType: "image/jpeg",
      sizeBytes: 6,
      sha256: "b".repeat(64),
      thumbnailPath: "ws-1/good.jpeg.thumb",
    },
    hasMedia: true,
    extractedMedia: [
      {
        mediaIndex: 0,
        mediaType: "image",
        mimeType: "image/jpeg",
        fileName: "good.jpg",
        sizeBytes: 6,
        sourceSha256: Buffer.alloc(32, 0xbb).toString("base64"),
        base64Data: null,
        mediaUrl: "/good.jpg",
        caption: null,
        sourceMessage: { imageMessage: { mimetype: "image/jpeg" } },
      },
    ],
    evolutionImpl: async () => {
      validReuseFetches += 1;
      return { base64: "", mimetype: "image/jpeg" };
    },
  });
  await validReuseWorker.mod.processWhatsAppDirectMediaDownloadQueue();
  assert.equal(validReuseFetches, 0);
  assert.equal(validReuseWorker.ops.stored.length, 0);
  assert.ok(
    validReuseWorker.ops.updates.some(
      (u) =>
        u.table === "menaWhatsAppDirectMessageMedia" &&
        u.values.downloadStatus === "stored" &&
        u.values.storagePath === "ws-1/good.jpeg",
    ),
  );
});

test("M1-2: selected.length === 0 guards not_required update with pending & non-deleted WHERE and only requeues on actual transition", async () => {
  const baseMsg = (overrides = {}) => ({
    id: "msg-m1-2",
    ownerId: "u1",
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "grp-1",
    messageStatus: "received",
    mediaAvailable: true,
    mediaDownloadStatus: "pending",
    sourceMediaPayload: [{ mediaType: "video" }],
    ...overrides,
  });
  const callArg = {
    id: "msg-m1-2",
    ownerId: "u1",
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "grp-1",
  };
  const conn = {
    syncMessagesEnabled: true,
    syncImagesEnabled: true,
    syncVideosEnabled: false,
  };

  // 1. pending -> not_required transitions and requeues bundle once.
  const pendingRow = baseMsg();
  const pendingWorker = await loadMediaDownloadWorker({
    messageRow: pendingRow,
    connectionRow: conn,
    filterResult: [],
    enforceMessagePredicate: true,
    evolutionImpl: async () => ({}),
  });
  assert.equal(
    await pendingWorker.mod.retryWhatsAppMediaDownload(callArg),
    true,
  );
  assert.equal(pendingRow.mediaDownloadStatus, "not_required");
  assert.equal(pendingRow.mediaAvailable, false);
  assert.equal(pendingRow.sourceMediaPayload, null);
  assert.deepEqual(pendingWorker.ops.requeued, [
    { wsId: "ws-1", msgId: "msg-m1-2" },
  ]);

  // 2. stored stays stored (no overwrite, no requeue).
  const storedRow = baseMsg({ mediaDownloadStatus: "stored" });
  const storedWorker = await loadMediaDownloadWorker({
    messageRow: storedRow,
    connectionRow: conn,
    filterResult: [],
    enforceMessagePredicate: true,
    evolutionImpl: async () => ({}),
  });
  assert.equal(
    await storedWorker.mod.retryWhatsAppMediaDownload(callArg),
    false,
  );
  assert.equal(storedRow.mediaDownloadStatus, "stored");
  assert.equal(storedRow.mediaAvailable, true);
  assert.equal(storedWorker.ops.requeued, undefined);

  // 3. deleted stays deleted (exits early, no update, no requeue).
  const deletedRow = baseMsg({ messageStatus: "deleted" });
  const deletedWorker = await loadMediaDownloadWorker({
    messageRow: deletedRow,
    connectionRow: conn,
    filterResult: [],
    enforceMessagePredicate: true,
    evolutionImpl: async () => ({}),
  });
  assert.equal(
    await deletedWorker.mod.retryWhatsAppMediaDownload(callArg),
    false,
  );
  assert.equal(deletedRow.messageStatus, "deleted");
  assert.equal(deletedWorker.ops.updates.length, 0);
  assert.equal(deletedWorker.ops.requeued, undefined);

  // 4. Concurrent status changes before UPDATE (pending -> stored / deleted / failed) do not overwrite or requeue.
  for (const mutate of [
    (row) => {
      row.mediaDownloadStatus = "stored";
    },
    (row) => {
      row.messageStatus = "deleted";
    },
    (row) => {
      row.mediaDownloadStatus = "failed";
    },
  ]) {
    const raceRow = baseMsg();
    const expectedStatus = () => {
      const copy = baseMsg();
      mutate(copy);
      return copy;
    };
    const raceWorker = await loadMediaDownloadWorker({
      messageRow: raceRow,
      connectionRow: conn,
      filterResult: [],
      enforceMessagePredicate: true,
      beforeMessageUpdate: (row) => mutate(row),
      evolutionImpl: async () => ({}),
    });
    const ok = await raceWorker.mod.retryWhatsAppMediaDownload(callArg);
    const exp = expectedStatus();
    assert.equal(ok, false);
    assert.equal(raceRow.mediaDownloadStatus, exp.mediaDownloadStatus);
    assert.equal(raceRow.messageStatus, exp.messageStatus);
    assert.equal(raceRow.mediaAvailable, true);
    assert.equal(raceWorker.ops.requeued, undefined);
  }

  // 5. Two concurrent workers racing on the same pending row: only one transitions and requeues (mocked atomic UPDATE RETURNING).
  const sharedRow = baseMsg();
  let arrived = 0;
  let release;
  const barrier = new Promise((resolve) => {
    release = resolve;
  });
  const concurrentWorker = await loadMediaDownloadWorker({
    messageRow: sharedRow,
    connectionRow: conn,
    filterResult: [],
    enforceMessagePredicate: true,
    beforeMessageUpdate: async () => {
      arrived += 1;
      if (arrived === 2) release();
      await barrier;
    },
    evolutionImpl: async () => ({}),
  });
  const [a, b] = await Promise.all([
    concurrentWorker.mod.retryWhatsAppMediaDownload(callArg),
    concurrentWorker.mod.retryWhatsAppMediaDownload(callArg),
  ]);
  assert.equal(Number(a) + Number(b), 1);
  assert.equal(sharedRow.mediaDownloadStatus, "not_required");
  assert.deepEqual(concurrentWorker.ops.requeued, [
    { wsId: "ws-1", msgId: "msg-m1-2" },
  ]);
});

test("media decoding limits actual bytes even with absent metadata and wrapped Base64", async () => {
  const { mod } = await loadMediaDownloadWorker({});
  const max = 20 * 1024 * 1024;
  const prefix = "A".repeat(Math.floor(max / 3) * 4);
  const limit = /WHATSAPP_MEDIA_SIZE_LIMIT_EXCEEDED/;
  assert.throws(
    () => mod.mediaBuffer({ data: { base64: prefix + "AAAA" } }),
    limit,
  );
  assert.throws(() => mod.mediaBuffer({ base64: prefix + "\nAAAA" }), limit);
  assert.throws(
    () =>
      mod.mediaBuffer({
        buffer: {
          type: "Buffer",
          data: new Proxy([], {
            get: (_, key) => (key === "length" ? max + 1 : undefined),
          }),
        },
      }),
    limit,
  );
  const exact = mod.mediaBuffer({
    base64: "data:image/jpeg;base64," + prefix + "\r\nAAE=",
  });
  assert.equal(exact.length, max);
  assert.equal(exact.at(-1), 1);
});
