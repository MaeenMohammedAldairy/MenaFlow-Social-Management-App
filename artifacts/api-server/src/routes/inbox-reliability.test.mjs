import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tables = [
  "menaWhatsAppConnections",
  "menaWhatsAppDirectMessages",
  "menaWhatsAppDirectMessageMedia",
  "menaWhatsAppAutoReplyEvents",
  "menaInboundWebhookEvents",
  "menaMetaInboxItems",
  "menaMetaAutoReplyJobs",
  "menaMetaConnections",
  "menaMetaWebhookSubscriptions",
];

const column = (field) => (row) => row[field];
const maxAgg = (field, asString = false) => ({ kind: "max", field, asString });
const countAgg = { kind: "count" };
const order = (field, descending) => ({ field, descending });

const sql = (parts, ...values) => {
  const joined = parts.join("?");
  if (joined.includes("count(*)")) return countAgg;
  if (joined.includes("max(")) return maxAgg(values[0], true);
  return () => null;
};

const operators = {
  eq: (field, value) => (row) => field(row) === value,
  ne: (field, value) => (row) => field(row) !== value,
  lt: (field, value) => (row) => field(row) != null && field(row) < value,
  gt: (field, value) => (row) => field(row) != null && field(row) > value,
  gte: (field, value) => (row) => field(row) != null && field(row) >= value,
  lte: (field, value) => (row) => field(row) != null && field(row) <= value,
  inArray: (field, values) => (row) => values.includes(field(row)),
  and:
    (...items) =>
    (row) =>
      items.filter(Boolean).every((item) => item(row)),
  or:
    (...items) =>
    (row) =>
      items.filter(Boolean).some((item) => item(row)),
  isNull: (field) => (row) => field(row) === null || field(row) === undefined,
  isNotNull: (field) => (row) =>
    field(row) !== null && field(row) !== undefined,
  desc: (field) => order(field, true),
  asc: (field) => order(field, false),
  max: maxAgg,
  sql,
};

function makeTable(name) {
  return new Proxy(
    { __name: name },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return column(String(prop));
      },
    },
  );
}

class SelectQuery {
  constructor(db, projection) {
    this.db = db;
    this.projection = projection;
  }
  from(table) {
    this.table = table.__name;
    return this;
  }
  leftJoin(table, onCondition) {
    this.join = { table: table.__name, onCondition };
    return this;
  }
  where(condition) {
    this.condition = condition;
    return this;
  }
  groupBy(field) {
    this.group = field;
    return this;
  }
  orderBy(...items) {
    this.orders = items;
    return this;
  }
  limit(value) {
    this.max = value;
    return this;
  }
  then(resolve, reject) {
    try {
      let rows = [...(this.db.rows[this.table] ?? [])];
      if (this.condition) {
        rows = rows.filter(this.condition);
      }
      if (this.group && this.projection) {
        const buckets = new Map();
        for (const row of rows) {
          const key = this.group(row);
          const list = buckets.get(key) ?? [];
          list.push(row);
          buckets.set(key, list);
        }
        const grouped = [...buckets.values()].map((list) => {
          const out = {};
          for (const [k, spec] of Object.entries(this.projection)) {
            if (spec && typeof spec === "object" && spec.kind === "count") {
              out[k] = list.length;
            } else {
              out[k] = spec(list[0]);
            }
          }
          return out;
        });
        resolve(grouped);
        return;
      }
      if (this.orders) {
        rows.sort((a, b) => {
          for (const { field, descending } of this.orders) {
            const left = field(a);
            const right = field(b);
            if (left == null && right == null) continue;
            if (left == null) return 1;
            if (right == null) return -1;
            const cmp = left < right ? -1 : left > right ? 1 : 0;
            if (cmp !== 0) return descending ? -cmp : cmp;
          }
          return 0;
        });
      }
      if (this.max != null) {
        rows = rows.slice(0, this.max);
      }
      if (
        this.projection &&
        Object.values(this.projection).some(
          (val) =>
            val &&
            typeof val === "object" &&
            (val.kind === "max" || val.kind === "count"),
        )
      ) {
        const result = {};
        for (const [key, spec] of Object.entries(this.projection)) {
          if (spec && typeof spec === "object" && spec.kind === "count") {
            result[key] = rows.length;
          } else if (spec && typeof spec === "object" && spec.kind === "max") {
            let best = null;
            for (const row of rows) {
              const value = spec.field(row);
              if (value != null && (best === null || value > best)) {
                best = value;
              }
            }
            result[key] =
              spec.asString && best instanceof Date ? best.toISOString() : best;
          } else {
            result[key] = rows[0] ? spec(rows[0]) : null;
          }
        }
        resolve([result]);
        return;
      }
      if (this.projection) {
        rows = rows.map((row) => {
          const joined = this.join
            ? ((this.db.rows[this.join.table] ?? []).find(
                (j) =>
                  j.inboxItemId === row.id && j.workspaceId === row.workspaceId,
              ) ?? null)
            : null;
          const out = {};
          for (const [key, spec] of Object.entries(this.projection)) {
            if (spec && spec.__name === this.table) {
              out[key] = row;
            } else if (this.join) {
              out[key] = joined ? spec(joined) : null;
            } else {
              out[key] = spec(row);
            }
          }
          return out;
        });
      }
      resolve(rows);
    } catch (error) {
      reject(error);
    }
  }
}

class UpdateQuery {
  constructor(db, table) {
    this.db = db;
    this.table = table.__name;
  }
  set(patch) {
    this.patch = patch;
    return this;
  }
  where(condition) {
    this.condition = condition;
    return this;
  }
  returning(projection) {
    this.projection = projection;
    return this;
  }
  then(resolve, reject) {
    try {
      const updated = [];
      for (const row of this.db.rows[this.table] ?? []) {
        if (!this.condition || this.condition(row)) {
          Object.assign(row, this.patch);
          updated.push(
            this.projection
              ? Object.fromEntries(
                  Object.entries(this.projection).map(([k, fn]) => [
                    k,
                    fn(row),
                  ]),
                )
              : { ...row },
          );
        }
      }
      resolve(updated);
    } catch (error) {
      reject(error);
    }
  }
}

function createMockDb(rows) {
  return {
    rows,
    select(projection) {
      return new SelectQuery(this, projection);
    },
    update(table) {
      return new UpdateQuery(this, table);
    },
  };
}

async function withBundledRoutes(options, run) {
  const tableObjects = Object.fromEntries(tables.map((t) => [t, makeTable(t)]));
  const state = {
    db: createMockDb(options.rows),
    tables: tableObjects,
    operators,
    evolutionMode: options.evolutionMode ?? "open",
    fetchCalls: [],
    fetchResponder: options.fetchResponder ?? null,
  };
  globalThis.__inboxRouteTest = state;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url.startsWith("https://graph.facebook.com/")) {
      state.fetchCalls.push(url);
      if (state.fetchResponder) {
        return state.fetchResponder(url, init);
      }
      return new Response(JSON.stringify({ error: { message: "blocked" } }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }
    return originalFetch(input, init);
  };

  const mockSources = {
    "drizzle-orm": `const x = globalThis.__inboxRouteTest.operators; export const { eq, ne, lt, gt, gte, lte, inArray, and, or, isNull, isNotNull, desc, asc, max, sql } = x;`,
    "@workspace/db": `const x = globalThis.__inboxRouteTest; export const db = x.db; export const { ${tables.join(", ")} } = x.tables;`,
    "owner-access": `export const requireOwnerId = (req, res) => req.get("x-user") || (res.status(401).json({ error: "unauthenticated" }), null);`,
    "workspace-context": `export const requestWorkspaceId = (req) => req.get("x-workspace"); export const requireWorkspace = (req, res, next) => req.get("x-workspace") ? next() : res.status(400).json({ error: "workspace required" });`,
    "whatsapp-evolution": `
      export class EvolutionApiError extends Error {
        constructor(statusCode, message) { super(message); this.statusCode = statusCode; }
      }
      export async function evolutionConnectionState() {
        const mode = globalThis.__inboxRouteTest.evolutionMode;
        if (mode === "502") throw new EvolutionApiError(502, "EVOLUTION_API_BAD_GATEWAY");
        if (mode === "404") throw new EvolutionApiError(404, "NOT_FOUND");
        return mode;
      }
      export function resolveWhatsAppWebhookSecret() { return "secret"; }
      export function whatsappWebhookUrl() { return "https://api.example.com/api/webhooks/whatsapp"; }
    `,
    "whatsapp-route-errors": `
      export function evolutionErrorResponse(res, err) {
        res.status(err.statusCode || 502).json({ error: err.message });
      }
    `,
    "whatsapp-direct-messages": `
      export const decryptWhatsAppDirectMessageValue = (val) => val.replace(/^enc:/, "");
      export const normalizeWhatsAppDirectJid = (v) => (typeof v === "string" && (v.endsWith("@s.whatsapp.net") || v.endsWith("@lid")) ? v : null);
      export const isWhatsAppDirectPhoneJid = (v) => v.endsWith("@s.whatsapp.net");
      export const normalizeWhatsAppDirectSenderName = (v) => (v && v.trim()) ? v.trim() : null;
      export const outboundWhatsAppDirectMessageValues = (v) => v;
      export const whatsappDirectConversationKeys = (ws, inst, jid) => [ws + ":" + inst + ":" + jid];
      export const whatsappDirectMessagePlaceholder = (type) => type === "image" ? "صورة مرفقة" : type === "audio" ? "رسالة صوتية" : "رسالة غير نصية";
    `,
    "whatsapp-direct-media": `
      export const serializeWhatsAppDirectAttachment = (row) => ({
        id: row.id,
        mediaIndex: row.mediaIndex,
        mediaType: row.mediaType,
        mimeType: row.mimeType,
        fileName: row.fileName,
        sizeBytes: row.sizeBytes,
        downloadStatus: row.downloadStatus,
        errorCode: row.errorCode,
        mediaUrl: "https://api.example.com/media/" + row.id,
      });
    `,
    "public-media-url": `
      export class PublicMediaUrlError extends Error {}
      export const signedWhatsAppMediaUrl = (id) => "https://api.example.com/media/" + id;
      export const signedMediaCacheMaxAgeSeconds = (variant) => variant === "thumbnail" ? 21600 : 300;
    `,
    "whatsapp-connection-reactivation": `export const mayReactivateWhatsAppConnection = async () => true;`,
    "whatsapp-auto-reply": `
      export const generateWhatsAppAutoReply = async () => "رد تجريبي";
      export const sendWhatsAppAutoReply = async () => "provider-1";
    `,
    "whatsapp-auto-reply-policy": `
      export const autoReplySettingsHash = (s) => JSON.stringify(s);
    `,
    "meta-auto-reply": `
      export const metaPostSearchText = (m) => m;
    `,
    "auto-reply-catalog": `
      export const resolveAutoReplyCatalogContext = async () => ({
        matchingProduct: null,
        catalogSummary: [],
        matchingProductCandidates: [],
        totalVerifiedProducts: 0,
        isNewArrivalsQuery: false,
      });
      export const toWhatsAppAutoReplyProductContext = (p) => p;
    `,
    "inbound-delivery-log": `
      export const fetchInboundWebhookAttempts = async () => [];
    `,
    "ai-route-error": `export const classifyAiRouteError = () => ({ status: 500, reason: "ERR", message: "err" });`,
    "meta-connection-token": `export const metaConnectionAccessToken = async () => "meta-token";`,
    "meta-graph-config": `export const getMetaGraphVersion = () => "v21.0";`,
    logger: `export const logger = { warn: () => {}, error: () => {}, info: () => {} };`,
  };

  const dir = await mkdtemp(path.join(here, ".inbox-route-test-"));
  const entryFile = path.join(dir, "entry.ts");
  const outFile = path.join(dir, "bundle.mjs");
  await writeFile(
    entryFile,
    `
      import directRouter from "./whatsapp-direct-inbox.ts";
      import autoReplyRouter from "./whatsapp-auto-replies.ts";
      import metaInboxRouter, { clearActorProfileLookupCooldownForTest } from "./meta-inbox.ts";
      export { directRouter, autoReplyRouter, metaInboxRouter, clearActorProfileLookupCooldownForTest };
    `,
  );

  const plugin = {
    name: "inbox-route-mocks",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (args.importer === entryFile && args.path.startsWith("./")) {
          return { path: path.join(here, args.path.slice(2)) };
        }
        const base = path.basename(args.path).replace(/\.ts$/, "");
        const hit = mockSources[args.path]
          ? args.path
          : mockSources[base]
            ? base
            : null;
        return hit ? { path: hit, namespace: "mock" } : null;
      });
      builder.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({
        contents: mockSources[args.path],
        loader: "js",
      }));
    },
  };

  let server;
  try {
    const built = await build({
      entryPoints: [entryFile],
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      packages: "external",
      outfile: outFile,
      plugins: [plugin],
      logLevel: "silent",
    });
    await writeFile(outFile, built.outputFiles[0].contents);
    const mod = await import(pathToFileURL(outFile).href);
    mod.clearActorProfileLookupCooldownForTest();

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.log = { warn: () => {}, error: () => {}, info: () => {} };
      next();
    });
    app.use("/api", mod.directRouter);
    app.use("/api", mod.autoReplyRouter);
    app.use("/api", mod.metaInboxRouter);

    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => {
      server.once("listening", resolve);
    });
    const { port } = server.address();
    await run(`http://127.0.0.1:${port}/api`, state);
  } finally {
    globalThis.fetch = originalFetch;
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    delete globalThis.__inboxRouteTest;
    await rm(dir, { recursive: true, force: true });
  }
}

test("workspace team member (non-owner) can read WhatsApp direct conversations and media-aware previews", async () => {
  const future = new Date(Date.now() + 86_400_000);
  const ts = new Date("2026-12-11T04:00:00Z");
  await withBundledRoutes(
    {
      rows: {
        menaWhatsAppConnections: [
          {
            ownerId: "owner-user-1",
            workspaceId: "ws-shared",
            instanceName: "inst-ws-shared",
            phoneNumber: "+967777000111",
            status: "connected",
            autoReplyEnabled: true,
            autoReplyLanguage: "ar",
            autoReplyTone: "friendly_professional",
            autoReplyInstructions: "",
          },
        ],
        menaWhatsAppDirectMessages: [
          {
            id: "msg-img-1",
            ownerId: "owner-user-1",
            workspaceId: "ws-shared",
            instanceName: "inst-ws-shared",
            remoteJidHash:
              "ws-shared:inst-ws-shared:967711223344@s.whatsapp.net",
            encryptedRemoteJid: "enc:967711223344@s.whatsapp.net",
            providerMessageId: "prov-1",
            senderName: "أحمد",
            direction: "inbound",
            status: "received",
            errorCode: null,
            encryptedTextBody: "enc:",
            messageTimestamp: ts,
            expiresAt: future,
            createdAt: ts,
          },
        ],
        menaWhatsAppDirectMessageMedia: [
          {
            id: "media-1",
            workspaceId: "ws-shared",
            instanceName: "inst-ws-shared",
            directMessageId: "msg-img-1",
            mediaIndex: 0,
            mediaType: "image",
            mimeType: "image/jpeg",
            fileName: null,
            sizeBytes: 1024,
            downloadStatus: "stored",
            errorCode: null,
          },
        ],
      },
    },
    async (baseUrl) => {
      const res = await fetch(
        `${baseUrl}/social/whatsapp/direct-conversations`,
        {
          headers: {
            "x-user": "teammate-user-2",
            "x-workspace": "ws-shared",
          },
        },
      );
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.conversations.length, 1);
      assert.equal(body.conversations[0].senderName, "أحمد");
      assert.equal(body.conversations[0].preview, "صورة مرفقة");

      const msgRes = await fetch(
        `${baseUrl}/social/whatsapp/direct-messages?remoteJid=${encodeURIComponent("967711223344@s.whatsapp.net")}`,
        {
          headers: {
            "x-user": "teammate-user-2",
            "x-workspace": "ws-shared",
          },
        },
      );
      assert.equal(msgRes.status, 200);
      const msgBody = await msgRes.json();
      assert.equal(msgBody.messages.length, 1);
      assert.equal(msgBody.messages[0].messageType, "unknown");
      assert.equal(msgBody.messages[0].attachments.length, 1);
      assert.equal(msgBody.messages[0].attachments[0].mediaType, "image");
    },
  );
});

test("GET /social/whatsapp/auto-reply-settings degrades gracefully when Evolution API returns 502 and works for workspace teammates", async () => {
  await withBundledRoutes(
    {
      evolutionMode: "502",
      rows: {
        menaWhatsAppConnections: [
          {
            ownerId: "owner-user-1",
            workspaceId: "ws-shared",
            instanceName: "inst-ws-shared",
            phoneNumber: "+967777000111",
            status: "connected",
            autoReplyEnabled: true,
            autoReplyLanguage: "ar",
            autoReplyTone: "concise",
            autoReplyInstructions: "اذكر السعر بوضوح",
          },
        ],
        menaWhatsAppDirectMessages: [],
        menaWhatsAppAutoReplyEvents: [],
        menaInboundWebhookEvents: [],
      },
    },
    async (baseUrl, state) => {
      const getRes = await fetch(
        `${baseUrl}/social/whatsapp/auto-reply-settings`,
        {
          headers: {
            "x-user": "teammate-user-2",
            "x-workspace": "ws-shared",
          },
        },
      );
      assert.equal(getRes.status, 200);
      const getBody = await getRes.json();
      assert.equal(getBody.connected, true);
      assert.equal(getBody.settings.enabled, true);
      assert.equal(getBody.settings.tone, "concise");

      // PUT still enforces live provider reachability so writes do not silently
      // enable settings against a broken session.
      const putRes = await fetch(
        `${baseUrl}/social/whatsapp/auto-reply-settings`,
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-user": "teammate-user-2",
            "x-workspace": "ws-shared",
          },
          body: JSON.stringify({
            enabled: false,
            language: "ar",
            tone: "concise",
            instructions: "",
          }),
        },
      );
      assert.equal(putRes.status, 502);

      // Once Evolution recovers, teammate can update the workspace settings.
      state.evolutionMode = "open";
      const putOkRes = await fetch(
        `${baseUrl}/social/whatsapp/auto-reply-settings`,
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-user": "teammate-user-2",
            "x-workspace": "ws-shared",
          },
          body: JSON.stringify({
            enabled: false,
            language: "ar",
            tone: "formal",
            instructions: "محدث من عضو الفريق",
          }),
        },
      );
      assert.equal(putOkRes.status, 200);
      const putOkBody = await putOkRes.json();
      assert.equal(putOkBody.tone, "formal");
    },
  );
});

test("GET /social/meta-inbox caches negative actor profile lookups so repeated polls do not hammer Graph API", async () => {
  const occurredAt = new Date("2026-12-11T05:00:00Z");
  await withBundledRoutes(
    {
      rows: {
        menaMetaConnections: [
          {
            id: "meta-conn-1",
            workspaceId: "ws-meta",
            platform: "instagram",
            accountId: "ig-1",
          },
        ],
        menaMetaWebhookSubscriptions: [],
        menaMetaAutoReplyJobs: [],
        menaMetaInboxItems: [
          {
            id: "inbox-1",
            ownerId: "owner-1",
            workspaceId: "ws-meta",
            platform: "instagram",
            kind: "message",
            externalId: "ext-1",
            threadId: "thread-1",
            postId: null,
            actorId: "unresolvable-ig-user",
            actorName: null,
            text: "بكم هذا المنتج؟",
            metadata: {},
            occurredAt,
            repliedAt: null,
            replyText: null,
            replyStatus: null,
            replyErrorCode: null,
          },
        ],
      },
    },
    async (baseUrl, state) => {
      const first = await fetch(`${baseUrl}/social/meta-inbox`, {
        headers: { "x-user": "owner-1", "x-workspace": "ws-meta" },
      });
      assert.equal(first.status, 200);
      assert.equal(state.fetchCalls.length, 1);

      const second = await fetch(`${baseUrl}/social/meta-inbox`, {
        headers: { "x-user": "owner-1", "x-workspace": "ws-meta" },
      });
      assert.equal(second.status, 200);
      assert.equal(
        state.fetchCalls.length,
        1,
        "Second poll within cooldown must skip Graph API call for 403 actor",
      );
    },
  );
});
