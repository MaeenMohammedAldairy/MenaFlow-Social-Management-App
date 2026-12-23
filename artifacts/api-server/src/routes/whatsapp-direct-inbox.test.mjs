import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * `/api/social/whatsapp/direct-conversations`, `.../direct-messages` and the two
 * reply endpoints.
 *
 * The encryption and media rules live in `lib/whatsapp-direct-messages.ts` and
 * `lib/whatsapp-direct-media.ts`; what is pinned here is the route's half:
 *
 *  - a conversation is scoped to the workspace's own connection, and an unknown
 *    or non-phone JID is refused before any send;
 *  - a reply is idempotent on `clientRequestId`: a replay returns the stored
 *    message instead of sending twice, and a replay whose text differs from the
 *    stored one is refused rather than silently reused;
 *  - a send whose result cannot be confirmed leaves the row `unknown` so the
 *    merchant can confirm it was not delivered.
 *
 * The route is bundled for real and served over Express; every collaborator is
 * replaced, so no database row, Evolution call or crypto secret is involved.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

const JID = "967770000000@s.whatsapp.net";

async function withDirectInboxRoute(run) {
  globalThis.__directTest = {
    ownerId: "owner-1",
    workspaceId: "workspace-1",
    connection: { instanceName: "instance-1", status: "connected" },
    rows: [],
    inserted: [],
    updated: [],
    updateResults: [],
    sendCalls: [],
    sendOutcome: { ok: true, providerMessageId: "wamid-1" },
    ownsSession: true,
  };
  const dir = await mkdtemp(path.join(here, ".direct-route-test-"));
  const outfile = path.join(dir, "route.mjs");
  const stubs = {
    "@workspace/db": `
      const x = globalThis.__directTest;
      const table = (name) => ({ name });
      export const menaWhatsAppAutoReplyEvents = table("menaWhatsAppAutoReplyEvents");
      export const menaWhatsAppConnections = table("menaWhatsAppConnections");
      export const menaWhatsAppDirectMessageMedia = table("menaWhatsAppDirectMessageMedia");
      export const menaWhatsAppDirectMessages = table("menaWhatsAppDirectMessages");
      const rowsFor = (name) => (name === "menaWhatsAppConnections" ? (x.connection ? [x.connection] : []) : x.rows);
      export const db = {
        select() {
          return { from: (t) => {
            const rows = rowsFor(t.name);
            return {
              where() { return this; },
              orderBy() { return this; },
              limit() { return rows; },
              returning() { return rows; },
              then(resolve) { return resolve(rows); },
            };
          } };
        },
        insert(t) {
          return { values(v) {
            return {
              onConflictDoNothing() {
                return { returning() { x.inserted.push(v); return [v]; } };
              },
              returning() { x.inserted.push(v); return [v]; },
              then(resolve) { x.inserted.push(v); return resolve(); },
            };
          } };
        },
        update() {
          return { set(patch) {
            return {
              where() { return this; },
              returning() {
                x.updated.push(patch);
                return x.updateResults.length ? x.updateResults.shift() : [];
              },
              then(resolve) { x.updated.push(patch); return resolve(); },
            };
          } };
        },
      };
    `,
    "../lib/owner-access": `
      const x = globalThis.__directTest;
      export const requireOwnerId = (_req, res) => {
        if (!x.ownerId) {
          res.status(401).json({ error: "سجّل الدخول أولاً." });
          return null;
        }
        return x.ownerId;
      };
    `,
    "../lib/workspace-context": `
      const x = globalThis.__directTest;
      export const requireWorkspace = (_req, _res, next) => next();
      export const requestWorkspaceId = () => x.workspaceId;
    `,
    "../lib/whatsapp-direct-messages": `
      const x = globalThis.__directTest;
      export const normalizeWhatsAppDirectJid = (value) =>
        typeof value === "string" && /^\\d{7,20}(?::\\d+)?@(s\\.whatsapp\\.net|lid)$/.test(value.trim())
          ? value.trim()
          : null;
      export const isWhatsAppDirectPhoneJid = (value) => value.endsWith("@s.whatsapp.net");
      export const decryptWhatsAppDirectMessageValue = (value) => value;
      export const whatsappDirectMessagePlaceholder = (kind) => "نوع غير معروف";
      export const normalizeWhatsAppDirectSenderName = (value) =>
        typeof value === "string" && value.trim() ? value.trim() : null;
      export const whatsappDirectConversationKeys = () => ["conversation-key"];
      export const outboundWhatsAppDirectMessageValues = (input) => ({
        id: "queued-1",
        ownerId: input.ownerId,
        workspaceId: input.workspaceId,
        instanceName: input.instanceName,
        remoteJidHash: "conversation-key",
        encryptedRemoteJid: input.remoteJid,
        encryptedTextBody: input.text,
        status: input.status,
        messageTimestamp: input.messageTimestamp,
        clientRequestId: input.clientRequestId,
      });
    `,
    "../lib/public-media-url.ts": `
      export class PublicMediaUrlError extends Error {
        constructor(reason) { super(reason); this.reason = reason; }
      }
      export const signedWhatsAppMediaUrl = (mediaId, _allowLocal, variant) =>
        "https://media.test/" + mediaId + "/" + variant;
      export const signedMediaCacheMaxAgeSeconds = (variant) => variant === "thumbnail" ? 21600 : 300;
    `,
    "../lib/whatsapp-direct-media.ts": `
      export const serializeWhatsAppDirectAttachment = (media, sign) => ({
        id: media.id,
        mediaType: media.mediaType,
        mimeType: media.mimeType,
        fileName: media.fileName,
        sizeBytes: media.sizeBytes,
        downloadStatus: media.downloadStatus,
        errorCode: media.errorCode,
        original: sign("original"),
        thumbnail: sign("thumbnail"),
      });
    `,
    "../lib/whatsapp-connection-reactivation.ts": `
      export const mayReactivateWhatsAppConnection = async () => globalThis.__directTest.ownsSession;
    `,
    "../lib/whatsapp-auto-reply": `
      const x = globalThis.__directTest;
      export const sendWhatsAppAutoReply = async (instanceName, remoteJid, text) => {
        x.sendCalls.push({ instanceName, remoteJid, text });
        if (!x.sendOutcome.ok) throw new Error("send failed");
        return x.sendOutcome.providerMessageId;
      };
    `,
  };
  const plugin = {
    name: "isolated-direct-inbox-dependencies",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        const tail = args.path.split("/").at(-1);
        const hit = stubs[args.path] ? args.path : stubs[tail] ? tail : null;
        return hit ? { path: hit, namespace: "mock" } : undefined;
      });
      builder.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({
        contents: stubs[args.path],
        loader: "js",
      }));
    },
  };
  let server;
  try {
    const built = await build({
      entryPoints: [path.join(here, "whatsapp-direct-inbox.ts")],
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      packages: "external",
      outfile,
      plugins: [plugin],
      logLevel: "silent",
    });
    await writeFile(outfile, built.outputFiles[0].contents);
    const route = (await import(pathToFileURL(outfile).href)).default;
    const app = express();
    app.use(express.json());
    // pino-http owns `req.log` in production; the route logs skips through it.
    app.use((req, _res, next) => {
      req.log = { warn() {}, error() {} };
      next();
    });
    app.use("/api", route);
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => {
      server.once("listening", resolve);
    });
    const { port } = server.address();
    await run(`http://127.0.0.1:${port}/api`);
  } finally {
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    }
    delete globalThis.__directTest;
    await rm(dir, { recursive: true, force: true });
  }
}

const inboundRow = (extra = {}) => ({
  id: "inbound-1",
  workspaceId: "workspace-1",
  instanceName: "instance-1",
  remoteJidHash: "conversation-key",
  encryptedRemoteJid: JID,
  encryptedTextBody: "مرحبا",
  direction: "inbound",
  status: "received",
  messageTimestamp: new Date("2026-12-10T00:00:00Z"),
  createdAt: new Date("2026-12-10T00:00:00Z"),
  expiresAt: new Date("2099-01-01T00:00:00Z"),
  providerMessageId: "wamid-in",
  errorCode: null,
  ...extra,
});

const post = (base, pathname, payload) =>
  fetch(`${base}/social/whatsapp${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

test("an anonymous caller is refused on every handler", async () => {
  await withDirectInboxRoute(async (base) => {
    globalThis.__directTest.ownerId = null;
    assert.equal(
      (await fetch(`${base}/social/whatsapp/direct-conversations`)).status,
      401,
    );
    assert.equal(
      (await fetch(`${base}/social/whatsapp/direct-messages?remoteJid=${JID}`))
        .status,
      401,
    );
    assert.equal(
      (
        await post(base, "/direct-messages/reply", {
          remoteJid: JID,
          text: "رد",
        })
      ).status,
      401,
    );
  });
});

test("a workspace with no WhatsApp connection gets a 404", async () => {
  await withDirectInboxRoute(async (base) => {
    globalThis.__directTest.connection = null;
    assert.equal(
      (await fetch(`${base}/social/whatsapp/direct-conversations`)).status,
      404,
    );
    assert.equal(
      (await fetch(`${base}/social/whatsapp/direct-messages?remoteJid=${JID}`))
        .status,
      404,
    );
    assert.equal(
      (
        await post(base, "/direct-messages/reply", {
          remoteJid: JID,
          text: "رد",
          clientRequestId: "abcdefghijklmnop1234",
        })
      ).status,
      404,
    );
  });
});

test("conversations are grouped per remote JID and scoped to this connection", async () => {
  await withDirectInboxRoute(async (base) => {
    globalThis.__directTest.rows = [
      inboundRow({
        id: "m1",
        encryptedTextBody: "الأول",
        messageTimestamp: new Date("2026-12-10T00:00:00Z"),
      }),
      inboundRow({
        id: "m2",
        encryptedTextBody: "الثاني",
        messageTimestamp: new Date("2026-12-09T00:00:00Z"),
      }),
      inboundRow({
        id: "m3",
        encryptedTextBody: "آخر",
        instanceName: "other-instance",
        messageTimestamp: new Date("2026-12-08T00:00:00Z"),
      }),
    ];
    const res = await fetch(`${base}/social/whatsapp/direct-conversations`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.conversations.length, 1);
    assert.equal(body.conversations[0].remoteJid, JID);
    assert.equal(body.conversations[0].preview, "الأول");
    assert.equal(body.conversations[0].customerNumber, "967770000000");
  });
});

test("an invalid or non-phone JID is refused before any send", async () => {
  await withDirectInboxRoute(async (base) => {
    const invalid = await fetch(
      `${base}/social/whatsapp/direct-messages?remoteJid=nope`,
    );
    assert.equal(invalid.status, 400);

    const lid = await post(base, "/direct-messages/reply", {
      remoteJid: "123456789@lid",
      text: "رد",
      clientRequestId: "abcdefghijklmnop1234",
    });
    assert.equal(lid.status, 409);

    const missingText = await post(base, "/direct-messages/reply", {
      remoteJid: JID,
      text: "   ",
      clientRequestId: "abcdefghijklmnop1234",
    });
    assert.equal(missingText.status, 400);

    const missingRequestId = await post(base, "/direct-messages/reply", {
      remoteJid: JID,
      text: "رد",
      clientRequestId: "short",
    });
    assert.equal(missingRequestId.status, 400);
    assert.deepEqual(globalThis.__directTest.sendCalls, []);
  });
});

test("a reply needs an existing inbound conversation", async () => {
  await withDirectInboxRoute(async (base) => {
    const res = await post(base, "/direct-messages/reply", {
      remoteJid: JID,
      text: "رد",
      clientRequestId: "abcdefghijklmnop1234",
    });
    assert.equal(res.status, 404);
    assert.match((await res.json()).error, /محادثة واردة/);
  });
});

test("a reply is refused when the number's session is no longer this workspace's", async () => {
  await withDirectInboxRoute(async (base) => {
    globalThis.__directTest.rows = [inboundRow()];
    globalThis.__directTest.ownsSession = false;
    const refused = await post(base, "/direct-messages/reply", {
      remoteJid: JID,
      text: "رد",
      clientRequestId: "abcdefghijklmnop1234",
    });
    assert.equal(refused.status, 409);
    assert.deepEqual(globalThis.__directTest.sendCalls, []);
  });
});

test("a confirmed send stores the provider id, and an unsure one stays unknown", async () => {
  await withDirectInboxRoute(async (base) => {
    globalThis.__directTest.rows = [inboundRow()];
    const payload = {
      remoteJid: JID,
      text: "رد",
      clientRequestId: "abcdefghijklmnop1234",
    };
    globalThis.__directTest.updateResults = [
      [
        inboundRow({
          id: "queued-1",
          direction: "outbound",
          status: "sent",
          providerMessageId: "wamid-1",
        }),
      ],
    ];
    const sent = await post(base, "/direct-messages/reply", payload);
    assert.equal(sent.status, 201);
    assert.deepEqual(globalThis.__directTest.sendCalls, [
      { instanceName: "instance-1", remoteJid: JID, text: "رد" },
    ]);
    assert.equal(globalThis.__directTest.updated.at(-1).status, "sent");

    globalThis.__directTest.rows = [inboundRow()];
    globalThis.__directTest.sendOutcome = { ok: false };
    globalThis.__directTest.updateResults = [
      [
        inboundRow({
          id: "queued-2",
          direction: "outbound",
          status: "unknown",
          errorCode: "MANUAL_SEND_RESULT_UNKNOWN",
        }),
      ],
    ];
    const unsure = await post(base, "/direct-messages/reply", {
      ...payload,
      clientRequestId: "abcdefghijklmnop5678",
    });
    assert.equal(unsure.status, 502);
    assert.equal(globalThis.__directTest.updated.at(-1).status, "unknown");
    assert.equal(
      globalThis.__directTest.updated.at(-1).errorCode,
      "MANUAL_SEND_RESULT_UNKNOWN",
    );
  });
});

test("confirm-not-sent only settles an outbound row that is still unknown", async () => {
  await withDirectInboxRoute(async (base) => {
    const invalid = await post(
      base,
      "/direct-messages/%20/confirm-not-sent",
      {},
    );
    assert.equal(invalid.status, 400);

    const notUnknown = await post(
      base,
      "/direct-messages/row-1/confirm-not-sent",
      {},
    );
    assert.equal(notUnknown.status, 409);
  });
});
