import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The real route and association grouper are bundled; authentication, storage,
// and the database are replaced so no real tenant data can be touched.
const here = path.dirname(fileURLToPath(import.meta.url));
const tables = [
  "menaWhatsAppConnections",
  "menaWhatsAppGroupJids",
  "menaWhatsAppGroups",
  "menaWhatsAppGroupSelections",
  "menaWhatsAppMessageMedia",
  "menaWhatsAppMessages",
  "menaWhatsAppContentAssociations",
  "whatsappProductExtractionJobs",
  "productExtractionSources",
  "productExtractionSuggestions",
  "posts",
  "menaWhatsAppSenders",
  "menaWhatsAppLinkCandidates",
  "menaWhatsAppBundleMemberOverrides",
  "menaProductExtractionEvents",
];
const column = (field) => (row) => row[field];
const count = Symbol("count");
const order = (field, descending) => ({ field, descending });
const proximityConflictNotes = new Set([
  "price_conflict",
  "model_conflict",
  "category_conflict",
  "vision_conflict",
  "mixed_album",
  "separate_offers",
]);
const sql = (parts, ...values) => {
  if (parts.join("?").includes("jsonb_typeof"))
    return (row) => {
      const evidence = values[1](row);
      return (
        values[0](row) !== "proximity" ||
        (Boolean(evidence?.note) &&
          proximityConflictNotes.has(evidence.note)) ||
        Math.abs(evidence?.gapMs ?? 0) <= values.at(-1)
      );
    };
  if (parts[0].includes("date_trunc")) return values[0];
  if (parts.join("?").includes("::timestamptz") && values.length === 3)
    return [new Date(values[0]), new Date(values[1]), values[2]];
  if (values.length === 4 && Array.isArray(values[3]))
    return (row) => {
      for (let i = 0; i < 3; i++) {
        const left = values[i](row),
          right = values[3][i];
        if (left < right || left > right)
          return parts.join("").includes("<") ? left < right : left > right;
      }
      return false;
    };
  if (parts.join("?").includes("count(*)")) return count;
  if (parts.join("?").includes("coalesce"))
    return (row) => values[0](row) ?? values[1](row);
  throw new Error(`unexpected SQL in GET: ${parts.join("?")}`);
};
const operators = {
  eq: (field, value) => (row) => field(row) === value,
  lt: (field, value) => (row) => field(row) != null && field(row) < value,
  inArray: (field, values) => (row) => values.includes(field(row)),
  notInArray: (field, values) => (row) => !values.includes(field(row)),
  ilike: (field, pattern) => (row) => {
    const raw = field(row);
    if (typeof raw !== "string") return false;
    const needle = String(pattern)
      .replace(/^%|%$/g, "")
      .replace(/\\([%_\\])/g, "$1")
      .toLowerCase();
    return raw.toLowerCase().includes(needle);
  },
  like: (field, pattern) => (row) => {
    const raw = field(row);
    if (typeof raw !== "string") return false;
    const prefix = String(pattern).replace(/%$/, "");
    return raw.startsWith(prefix);
  },
  and:
    (...items) =>
    (row) =>
      items.filter(Boolean).every((item) => item(row)),
  or:
    (...items) =>
    (row) =>
      items.filter(Boolean).some((item) => item(row)),
  gte: (field, value) => (row) => field(row) >= value,
  lte: (field, value) => (row) => field(row) <= value,
  asc: (field) => order(field, false),
  desc: (field) => order(field, true),
  ne: (field, value) => (row) => field(row) !== value,
  isNotNull: (field) => (row) =>
    field(row) !== null && field(row) !== undefined,
  isNull: (field) => (row) => field(row) === null || field(row) === undefined,
  not: (item) => (row) => !item(row),
  sql,
};

class Query {
  constructor(db, projection) {
    this.db = db;
    this.projection = projection;
  }
  from(table) {
    this.table = table.__name;
    return this;
  }
  where(condition) {
    this.condition = condition;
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
  offset(value) {
    this.start = value;
    return this;
  }
  groupBy(field) {
    this.group = field;
    return this;
  }
  then(resolve, reject) {
    try {
      this.db.reads.push(this.table);
      if (this.table === "menaWhatsAppMessages")
        this.db.messageProjections.push(this.projection);
      let rows = [...(this.db.rows[this.table] ?? [])].filter(
        this.condition ?? (() => true),
      );
      if (this.orders)
        rows.sort((a, b) => {
          for (const { field, descending } of this.orders) {
            const left = field(a),
              right = field(b);
            if (left == null || right == null) {
              if (left === right) continue;
              const nullsFirst = descending;
              return left == null ? (nullsFirst ? -1 : 1) : nullsFirst ? 1 : -1;
            }
            const result = left < right ? -1 : left > right ? 1 : 0;
            if (result) return descending ? -result : result;
          }
          return 0;
        });
      if (this.group) {
        const groups = new Map();
        for (const row of rows) {
          const key = this.group(row);
          const bucket = groups.get(key) ?? [];
          bucket.push(row);
          groups.set(key, bucket);
        }
        rows = [...groups.values()].map((items) =>
          Object.fromEntries(
            Object.entries(this.projection).map(([key, field]) => [
              key,
              field === count ? items.length : field(items[0]),
            ]),
          ),
        );
      } else if (
        this.projection &&
        Object.values(this.projection).includes(count)
      ) {
        rows = [{ count: rows.length }];
      } else {
        rows = rows.slice(
          this.start ?? 0,
          this.max == null ? undefined : (this.start ?? 0) + this.max,
        );
        if (this.projection)
          rows = rows.map((row) =>
            Object.fromEntries(
              Object.entries(this.projection).map(([key, field]) => [
                key,
                field(row),
              ]),
            ),
          );
      }
      return Promise.resolve(rows).then(resolve, reject);
    } catch (error) {
      return Promise.reject(error).then(resolve, reject);
    }
  }
}

const fakeTables = Object.fromEntries(
  tables.map((name) => [
    name,
    new Proxy(
      { __name: name },
      {
        get: (target, key) => (key === "__name" ? target.__name : column(key)),
      },
    ),
  ]),
);
const fixture = { operators, tables: fakeTables, errors: [] };
function dbFor(rows) {
  const db = { rows, reads: [], messageProjections: [], writes: 0 };
  db.select = (projection) => new Query(db, projection);
  for (const operation of ["insert", "update", "delete", "transaction"])
    db[operation] = () => {
      db.writes++;
      throw new Error(`unexpected ${operation} in GET`);
    };
  return db;
}

const mockSources = {
  "drizzle-orm": `const x=globalThis.__whatsappRouteTest.operators; export const {eq,lt,inArray,notInArray,ilike,like,and,or,gte,lte,asc,desc,sql,isNotNull,isNull,not,ne}=x;`,
  "@workspace/db": `const x=globalThis.__whatsappRouteTest; export const db=x.db; export const {${tables.join(",")}}=x.tables;`,
  "@workspace/db/schema": `const x=globalThis.__whatsappRouteTest; export const {${tables.join(",")}}=x.tables;`,
  "owner-access": `export const requireOwnerId=()=>"owner";`,
  "workspace-context": `export const requestWorkspaceId=(req)=>req.get("x-workspace"); export const requireWorkspace=(req,res,next)=>req.get("x-workspace") ? next() : res.status(401).json({error:"workspace required"});`,
  "public-media-url": `export class PublicMediaUrlError extends Error {} export const signedWhatsAppMediaUrl=(id)=>"https://media.example/"+id; export const hasReadyWhatsAppThumbnail=(p)=>Boolean(p && p!=="failed" && p!=="unavailable"); export const resolveSignedWhatsAppMediaUrl=(id)=>({url:"https://media.example/"+id,accessError:null}); export const verifySignedMediaRequest=()=>true; export const signedMediaCacheMaxAgeSeconds=(variant)=>variant==="thumbnail"?21600:300;`,
  "whatsapp-media-storage": `export const resolveWhatsAppMediaStorageRoot=()=>"/tmp"; export const assertMediaObjectPath=()=>{}; export const createMediaJpeg=(b)=>globalThis.__whatsappRouteTest.createMediaJpeg?globalThis.__whatsappRouteTest.createMediaJpeg(b):b; export const createSignedMediaUrl=(...args)=>globalThis.__whatsappRouteTest.createSignedMediaUrl(...args); export const instagramJpegObjectPath=(p)=>p.replace(/\\.[^/.]+$/,"")+".ig.jpg"; export const hasMediaObject=()=>{}; export const readMediaObject=(...args)=>globalThis.__whatsappRouteTest.readMediaObject?globalThis.__whatsappRouteTest.readMediaObject(...args):undefined; export const storeMediaObject=(...args)=>globalThis.__whatsappRouteTest.storeMediaObject?globalThis.__whatsappRouteTest.storeMediaObject(...args):Promise.resolve("supabase");`,
  "whatsapp-direct-media-serving": `export const findStoredDirectAttachmentForServing=()=>null;`,
  "whatsapp-product-group-reopen": `export const GROUP_REOPEN_MEMBER_LIMIT=50; export const reopenWhatsAppProductExtractionGroup=()=>{throw new Error("GET must not reopen jobs")};`,
  logger: `export const logger={error:(context,message)=>globalThis.__whatsappRouteTest.errors.push([context.error?.stack ?? context,message]),warn:()=>{},info:()=>{}};`,
};

function rowsForScenario() {
  const workspaceId = "workspace-a",
    instanceName = "instance-a",
    groupId = "group-a",
    groupJid = "group@g.us";
  const time = Date.parse("2026-10-27T00:00:00Z");
  const message = (id, offset, extra = {}) => ({
    id,
    workspaceId,
    instanceName,
    groupId,
    groupJid,
    remoteMessageId: `remote-${id}`,
    senderId: "seller",
    senderName: "Seller",
    fromMe: false,
    messageType: "imageMessage",
    textBody: null,
    caption: null,
    mediaAvailable: true,
    mediaGroupId: "album-a",
    mediaGroupSource: "protocol_association",
    mediaGroupIndex: offset,
    mediaGroupExpectedCount: 2,
    mediaDownloadStatus: "stored",
    mediaDownloadError: null,
    messageStatus: "received",
    source: "webhook",
    replyToRemoteId: null,
    messageTimestamp: new Date(time + offset * 1000),
    createdAt: new Date(time + offset * 1000),
    ...extra,
  });
  const photoA = message("photo-a", 1, {
    mediaGroupSource: "provider_album_container",
  });
  const photoB = message("photo-b", 2);
  const caption = message("caption", 0, {
    mediaAvailable: false,
    mediaGroupId: null,
    mediaGroupSource: null,
    textBody: "وصف المنتج",
  });
  const foreign = message("foreign-photo", 3, { workspaceId: "workspace-b" });
  const media = (id, messageId, extra = {}) => ({
    id,
    workspaceId,
    instanceName,
    groupId,
    messageId,
    mediaIndex: 0,
    mediaType: "image",
    fileName: null,
    mimeType: "image/jpeg",
    sizeBytes: 100,
    storageKey: id,
    downloadStatus: "stored",
    failureReason: null,
    thumbnailPath: null,
    createdAt: new Date(time),
    ...extra,
  });
  return {
    menaWhatsAppConnections: [{ workspaceId, instanceName }],
    menaWhatsAppGroups: [
      { id: groupId, workspaceId, instanceName, kind: "group", name: "Group" },
    ],
    menaWhatsAppGroupSelections: [
      {
        id: "selection",
        workspaceId,
        instanceName,
        groupId,
        groupJid,
        groupName: "Group",
        selected: true,
      },
    ],
    menaWhatsAppMessages: [caption, photoA, photoB, foreign],
    menaWhatsAppMessageMedia: [
      media("media-a", "photo-a"),
      media("media-b", "photo-b"),
      media("foreign-media", "foreign-photo", { workspaceId: "workspace-b" }),
    ],
    menaWhatsAppContentAssociations: [
      {
        workspaceId,
        instanceName,
        groupId,
        leftMessageId: "caption",
        rightMessageId: "photo-a",
        decision: "accepted",
        contentBundleId: "bundle-a",
        createdAt: new Date(time),
      },
    ],
    posts: [
      {
        id: "post-a",
        workspaceId,
        sourceType: "whatsapp",
        sourceGroupJid: groupJid,
        sourceMessageId: "bundle-a",
        status: "draft",
      },
    ],
  };
}

async function withRoute(rows, run) {
  fixture.db = dbFor(rows);
  fixture.errors = [];
  globalThis.__whatsappRouteTest = fixture;
  const dir = await mkdtemp(path.join(here, ".whatsapp-route-test-"));
  const outfile = path.join(dir, "route.mjs");
  const plugin = {
    name: "isolated-route-dependencies",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        const base = path.basename(args.path).replace(/\.ts$/, "");
        const name = mockSources[args.path]
          ? args.path
          : mockSources[base]
            ? base
            : null;
        return name ? { path: name, namespace: "mock" } : null;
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
      entryPoints: [path.join(here, "whatsapp-messages.ts")],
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
    app.use("/api", route);
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => {
      server.once("listening", resolve);
    });
    const { port } = server.address();
    await run(
      `http://127.0.0.1:${port}/api/social/whatsapp/groups/group%40g.us/messages?limit=1`,
      fixture.db,
    );
  } finally {
    if (server)
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    delete globalThis.__whatsappRouteTest;
    await rm(dir, { recursive: true, force: true });
  }
}

test("group GET expands an accepted album bundle across pages without writes or cross-workspace media", async () => {
  await withRoute(rowsForScenario(), async (url, db) => {
    const response = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.equal(body.totalCount, 3);
    assert.equal(body.hasNextPage, true);
    assert.equal(body.messages[0].id, "photo-b");
    assert.equal(body.messages[0].fromMe, false);
    assert.equal(body.messages[0].mediaGroupMemberCount, 2);
    assert.equal(body.messages[0].contentBundleId, "bundle-a");
    assert.equal(body.messages[0].linkedPostId, "post-a");
    assert.deepEqual(
      body.messages[0].contentBundleMedia.map((item) => item.id).sort(),
      ["media-a", "media-b"],
    );
    assert.deepEqual(
      body.messages[0].acceptedContentAssociations.map((item) => ({
        firstMessageId: item.firstMessageId,
        secondMessageId: item.secondMessageId,
        firstText: item.firstText,
        secondHasMedia: item.secondHasMedia,
      })),
      [
        {
          firstMessageId: "caption",
          secondMessageId: "photo-a",
          firstText: "وصف المنتج",
          secondHasMedia: true,
        },
      ],
    );
    assert.equal(db.writes, 0);
    assert.equal(
      db.reads.filter((table) => table === "menaWhatsAppContentAssociations")
        .length,
      1,
    );
  });
});

test("group GET reads persisted vision review suggestions onto the visible album card", async () => {
  const rows = rowsForScenario();
  rows.menaWhatsAppContentAssociations = [];
  rows.posts = [];
  rows.menaWhatsAppLinkCandidates = [
    {
      id: "cand-vision-1",
      workspaceId: "workspace-a",
      instanceName: "instance-a",
      groupId: "group-a",
      sourceMessageId: "caption",
      candidateMessageId: "photo-a",
      candidateGroupKey: "album:album-a",
      candidateMediaGroupId: "album-a",
      reason: "WHATSAPP_VISION_MATCH_REQUIRES_REVIEW",
      rule: "vision",
      confidence: 0.7,
      autoAcceptable: false,
      evidence: {
        rule: "vision",
        candidateMediaCount: 2,
        candidateMessageIds: ["photo-a", "photo-b"],
      },
      status: "pending",
      engineVersion: "v2",
      updatedAt: new Date("2026-10-27T00:01:00Z"),
    },
  ];

  await withRoute(rows, async (url) => {
    const response = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.equal(body.messages[0].id, "photo-b");
    const suggestion = body.messages[0].associationSuggestions.find(
      (item) => item.reason === "WHATSAPP_VISION_MATCH_REQUIRES_REVIEW",
    );
    assert.ok(suggestion);
    assert.equal(suggestion.sourceMessageId, "caption");
    assert.equal(suggestion.candidateMessageId, "photo-a");
    assert.equal(suggestion.candidateMediaCount, 2);
    assert.equal(suggestion.decision, null);
  });
});

test("group GET carries off-page source text so the visible candidate does not preview itself", async () => {
  const rows = rowsForScenario();
  const baseTime = Date.parse("2026-10-27T00:00:00Z");
  const textMessage = (id, offset, textBody) => ({
    id,
    workspaceId: "workspace-a",
    instanceName: "instance-a",
    groupId: "group-a",
    groupJid: "group@g.us",
    remoteMessageId: `remote-${id}`,
    senderId: "seller",
    senderName: "Seller",
    fromMe: true,
    messageType: "conversation",
    textBody,
    caption: null,
    mediaAvailable: false,
    mediaGroupId: null,
    mediaGroupSource: null,
    mediaGroupIndex: null,
    mediaGroupExpectedCount: null,
    mediaDownloadStatus: "not_required",
    mediaDownloadError: null,
    messageStatus: "received",
    source: "webhook",
    replyToRemoteId: null,
    messageTimestamp: new Date(baseTime + offset),
    createdAt: new Date(baseTime + offset),
  });
  // Page 1 shows an unlabelled photo; its product text anchor is off-page (older).
  rows.menaWhatsAppMessages = [
    textMessage("source-text", 0, "Galaxy projector model X500"),
    {
      ...textMessage("visible-candidate", 1000, null),
      mediaAvailable: true,
      messageType: "imageMessage",
    },
  ];
  rows.menaWhatsAppMessageMedia = [
    {
      ...rowsForScenario().menaWhatsAppMessageMedia[0],
      id: "media-visible-candidate",
      messageId: "visible-candidate",
      downloadStatus: "stored",
    },
  ];
  rows.menaWhatsAppLinkCandidates = [
    {
      id: "cand-offpage-1",
      workspaceId: "workspace-a",
      instanceName: "instance-a",
      groupId: "group-a",
      sourceMessageId: "source-text",
      candidateMessageId: "visible-candidate",
      candidateGroupKey: "message:visible-candidate",
      candidateMediaGroupId: null,
      reason: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
      rule: "proximity",
      confidence: 0.75,
      autoAcceptable: false,
      evidence: { rule: "proximity", candidateMediaCount: 1 },
      status: "pending",
      engineVersion: "v2",
      updatedAt: new Date(baseTime + 2000),
    },
    {
      // Legacy mirrored duplicate row in storage must collapse to one suggestion.
      id: "cand-offpage-1-mirror",
      workspaceId: "workspace-a",
      instanceName: "instance-a",
      groupId: "group-a",
      sourceMessageId: "visible-candidate",
      candidateMessageId: "source-text",
      candidateGroupKey: "message:source-text",
      candidateMediaGroupId: null,
      reason: "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW",
      rule: "proximity",
      confidence: 0.4,
      autoAcceptable: false,
      evidence: { rule: "proximity", candidateMediaCount: 0 },
      status: "pending",
      engineVersion: "v2",
      updatedAt: new Date(baseTime + 1500),
    },
  ];
  rows.menaWhatsAppContentAssociations = [];
  rows.posts = [];

  await withRoute(rows, async (url) => {
    const response = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.equal(body.messages.length, 1);
    assert.equal(body.messages[0].id, "visible-candidate");
    assert.equal(body.messages[0].associationSuggestions.length, 1);
    assert.equal(
      body.messages[0].associationSuggestions[0].sourceText,
      "Galaxy projector model X500",
    );
    assert.notEqual(
      body.messages[0].associationSuggestions[0].sourceMessageId,
      body.messages[0].associationSuggestions[0].candidateMessageId,
    );
  });
});

test("group GET never suggests linking to a deleted message", async () => {
  const rows = rowsForScenario();
  const baseTime = Date.parse("2026-10-27T00:00:00Z");
  const source = {
    ...rows.menaWhatsAppMessages.find((row) => row.id === "caption"),
    id: "live-product-text",
    remoteMessageId: "remote-live-product-text",
    textBody: "Samsung Galaxy S25 Ultra 256GB بسعر 300 ريال سعودي",
    messageTimestamp: new Date(baseTime),
    createdAt: new Date(baseTime),
    messageStatus: "received",
  };
  const deletedMedia = {
    ...source,
    id: "deleted-photo",
    remoteMessageId: "remote-deleted-photo",
    textBody: null,
    mediaAvailable: true,
    mediaGroupId: null,
    mediaGroupSource: null,
    messageTimestamp: new Date(baseTime + 1000),
    createdAt: new Date(baseTime + 1000),
    messageStatus: "deleted",
  };
  rows.menaWhatsAppMessages = [source, deletedMedia];
  rows.menaWhatsAppMessageMedia = [
    {
      ...rows.menaWhatsAppMessageMedia[0],
      id: "deleted-media",
      messageId: deletedMedia.id,
    },
  ];
  rows.menaWhatsAppLinkCandidates = [
    {
      id: "cand-deleted-1",
      workspaceId: "workspace-a",
      instanceName: "instance-a",
      groupId: "group-a",
      sourceMessageId: "live-product-text",
      candidateMessageId: "deleted-photo",
      candidateGroupKey: "message:deleted-photo",
      candidateMediaGroupId: null,
      reason: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
      rule: "proximity",
      confidence: 0.7,
      autoAcceptable: false,
      evidence: { rule: "proximity", candidateMediaCount: 1 },
      status: "pending",
      engineVersion: "v2",
      updatedAt: new Date(baseTime + 2000),
    },
  ];
  rows.menaWhatsAppContentAssociations = [];
  rows.posts = [];

  await withRoute(rows, async (url) => {
    const endpoint = url.replace(/\?.*$/, "");
    const response = await fetch(`${endpoint}?limit=10`, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.deepEqual(body.messages.map((message) => message.id).sort(), [
      "deleted-photo",
      "live-product-text",
    ]);
    assert.ok(
      body.messages.every(
        (message) => message.associationSuggestions.length === 0,
      ),
    );
  });
});

test("group GET loads same-sender reply peers across distant pages and vetoes cross-sender buyer replies", async () => {
  const rows = rowsForScenario();
  const template = rows.menaWhatsAppMessages.find(
    (row) => row.id === "caption",
  );
  const oldTime = new Date("2026-10-26T00:00:00.000Z");
  const recentTime = new Date("2026-10-27T00:00:00.000Z");
  const oldOffer = {
    ...template,
    id: "old-offer",
    remoteMessageId: "remote-old-offer",
    senderId: "seller",
    fromMe: true,
    messageType: "conversation",
    textBody: "ساعة NAVIFORCE بسعر 250 ريال",
    caption: null,
    mediaAvailable: false,
    mediaGroupId: null,
    mediaGroupSource: null,
    messageTimestamp: oldTime,
    createdAt: oldTime,
    replyToRemoteId: null,
  };
  const recentPhoto = {
    ...template,
    id: "recent-photo",
    remoteMessageId: "remote-recent-photo",
    senderId: "seller",
    fromMe: true,
    textBody: null,
    caption: null,
    mediaAvailable: true,
    mediaGroupId: null,
    mediaGroupSource: null,
    messageTimestamp: recentTime,
    createdAt: recentTime,
    replyToRemoteId: "remote-old-offer",
  };
  rows.menaWhatsAppMessages = [oldOffer, recentPhoto];
  rows.menaWhatsAppMessageMedia = [
    {
      ...rows.menaWhatsAppMessageMedia[0],
      id: "media-recent-photo",
      messageId: recentPhoto.id,
    },
  ];
  rows.menaWhatsAppLinkCandidates = [
    {
      id: "cand-reply-1",
      workspaceId: "workspace-a",
      instanceName: "instance-a",
      groupId: "group-a",
      sourceMessageId: "old-offer",
      candidateMessageId: "recent-photo",
      candidateGroupKey: "message:recent-photo",
      candidateMediaGroupId: null,
      reason: "WHATSAPP_REPLY_REFERENCE",
      rule: "reply",
      confidence: 0.95,
      autoAcceptable: true,
      evidence: { rule: "reply", candidateMediaCount: 1 },
      status: "pending",
      engineVersion: "v2",
      updatedAt: recentTime,
    },
  ];
  rows.menaWhatsAppContentAssociations = [];
  rows.posts = [];

  await withRoute(rows, async (baseUrl) => {
    const endpoint = baseUrl.replace(/\?.*$/, "");
    for (const page of [1, 2]) {
      const response = await fetch(`${endpoint}?page=${page}&limit=1`, {
        headers: { "x-workspace": "workspace-a" },
      });
      assert.equal(response.status, 200, JSON.stringify(fixture.errors));
      const body = await response.json();
      assert.equal(body.messages.length, 1);
      assert.equal(body.messages[0].associationSuggestions.length, 1);
      assert.deepEqual(
        {
          source: body.messages[0].associationSuggestions[0].sourceMessageId,
          candidate:
            body.messages[0].associationSuggestions[0].candidateMessageId,
          reason: body.messages[0].associationSuggestions[0].reason,
        },
        {
          source: "old-offer",
          candidate: "recent-photo",
          reason: "WHATSAPP_REPLY_REFERENCE",
        },
      );
    }

    // Cross-sender veto (grouping audit): a buyer's photo replying to the
    // seller's offer is a review/payment artifact, never an auto-linkable
    // WHATSAPP_REPLY_REFERENCE product edge.
    rows.menaWhatsAppMessages = [
      oldOffer,
      { ...recentPhoto, senderId: "buyer", fromMe: false },
    ];
    const crossSenderRes = await fetch(`${endpoint}?page=1&limit=1`, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(crossSenderRes.status, 200);
    const crossSenderBody = await crossSenderRes.json();
    assert.deepEqual(crossSenderBody.messages[0].associationSuggestions, []);
  });
});

test("group GET sorts null provider timestamps by createdAt before paginating", async () => {
  const rows = rowsForScenario();
  const base = rows.menaWhatsAppMessages.find((row) => row.id === "caption");
  rows.menaWhatsAppMessages = [
    {
      ...base,
      id: "missing-provider-time",
      remoteMessageId: "remote-missing-provider-time",
      textBody: null,
      messageTimestamp: null,
      createdAt: new Date("2026-10-27T00:00:10.000Z"),
    },
    {
      ...base,
      id: "valid-provider-time",
      remoteMessageId: "remote-valid-provider-time",
      textBody: null,
      messageTimestamp: new Date("2026-10-27T00:00:20.000Z"),
      createdAt: new Date("2026-10-27T00:00:30.000Z"),
    },
  ];
  rows.menaWhatsAppMessageMedia = [];
  rows.menaWhatsAppContentAssociations = [];
  rows.posts = [];

  await withRoute(rows, async (url) => {
    const response = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.equal(body.messages[0].id, "valid-provider-time");
  });
});

test("group GET keeps ascending pagination chronological through timestamp ties", async () => {
  const rows = rowsForScenario();
  const base = rows.menaWhatsAppMessages.find((row) => row.id === "caption");
  const messageTimestamp = new Date("2026-10-27T00:00:00.000Z");
  const createdAt = new Date("2026-10-27T00:00:01.000Z");
  rows.menaWhatsAppMessages = [
    {
      ...base,
      id: "z-same-time",
      remoteMessageId: "remote-z-same-time",
      messageTimestamp,
      createdAt,
    },
    {
      ...base,
      id: "a-same-time",
      remoteMessageId: "remote-a-same-time",
      messageTimestamp,
      createdAt,
    },
    {
      ...base,
      id: "later-created",
      remoteMessageId: "remote-later-created",
      messageTimestamp,
      createdAt: new Date("2026-10-27T00:00:02.000Z"),
    },
  ];
  rows.menaWhatsAppMessageMedia = [];
  rows.menaWhatsAppContentAssociations = [];
  rows.posts = [];

  await withRoute(rows, async (url) => {
    const endpoint = url.replace(/\?.*$/, "");
    const response = await fetch(`${endpoint}?sort=asc&limit=1`, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.equal(body.messages[0].id, "a-same-time");
  });
});

test("group GET compares the full off-page bundle and ignores other workspaces", async () => {
  const rows = rowsForScenario();
  rows.productExtractionSources = [
    { workspaceId: "workspace-a", messageId: "caption", suggestionId: "old" },
    {
      workspaceId: "workspace-b",
      messageId: "caption",
      suggestionId: "foreign",
    },
  ];
  rows.productExtractionSuggestions = [
    {
      id: "old",
      workspaceId: "workspace-a",
      createdAt: new Date("2026-10-28"),
      extractedData: { analyzed_message_ids: ["caption", "photo-a"] },
    },
    {
      id: "foreign",
      workspaceId: "workspace-b",
      createdAt: new Date("2026-10-29"),
      extractedData: {
        analyzed_message_ids: ["caption", "photo-a", "photo-b"],
      },
    },
  ];
  rows.whatsappProductExtractionJobs = [
    {
      workspaceId: "workspace-a",
      messageId: "caption",
      status: "waiting_media",
      lastError: null,
      updatedAt: new Date("2026-10-29"),
    },
    {
      workspaceId: "workspace-b",
      messageId: "photo-b",
      status: "processing",
      lastError: null,
      updatedAt: new Date("2026-10-29"),
    },
  ];
  await withRoute(rows, async (url, db) => {
    const response = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.equal(body.messages[0].id, "photo-b");
    assert.equal(body.messages[0].extractionCoverage, "changed");
    assert.equal(body.messages[0].extractionJobStatus, "waiting_media");
    assert.equal(db.writes, 0);
  });
});

test("group GET reports the latest no-readable-text outcome across pages, scoped to the workspace", async () => {
  const rows = rowsForScenario();
  rows.whatsappProductExtractionJobs = [
    {
      workspaceId: "workspace-a",
      messageId: "caption",
      status: "complete",
      lastError: "PRODUCT_TEXT_REQUIRED",
      updatedAt: new Date("2026-10-29"),
    },
    {
      workspaceId: "workspace-b",
      messageId: "photo-b",
      status: "processing",
      lastError: null,
      updatedAt: new Date("2026-10-30"),
    },
  ];
  await withRoute(rows, async (url) => {
    const response = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    const message = (await response.json()).messages[0];
    assert.equal(message.extractionJobStatus, null);
    assert.equal(message.extractionJobOutcome, "needs_text");
  });
});

test("group GET distinguishes a current snapshot from legacy unknown coverage", async () => {
  const rows = rowsForScenario();
  rows.productExtractionSources = [
    { workspaceId: "workspace-a", messageId: "caption", suggestionId: "s" },
  ];
  const suggestion = {
    id: "s",
    workspaceId: "workspace-a",
    createdAt: new Date("2026-10-28"),
    extractedData: { analyzed_message_ids: ["caption", "photo-a", "photo-b"] },
  };
  rows.productExtractionSuggestions = [suggestion];
  await withRoute(rows, async (url) => {
    const current = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(
      (await current.json()).messages[0].extractionCoverage,
      "current",
    );
    suggestion.extractedData = {};
    const legacy = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(
      (await legacy.json()).messages[0].extractionCoverage,
      "unknown",
    );
  });
});

test("group GET does not attach a rejected album sibling", async () => {
  const rows = rowsForScenario();
  rows.menaWhatsAppContentAssociations.push({
    workspaceId: "workspace-a",
    instanceName: "instance-a",
    groupId: "group-a",
    leftMessageId: "caption",
    rightMessageId: "photo-b",
    decision: "rejected",
    contentBundleId: null,
    createdAt: new Date(),
  });
  await withRoute(rows, async (url, db) => {
    const response = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.equal(body.messages[0].id, "photo-b");
    assert.equal(body.messages[0].contentBundleId, null);
    assert.deepEqual(body.messages[0].contentBundleMedia, []);
    assert.equal(db.writes, 0);
  });
});

test("a text-only page does not inherit media from another accepted bundle in the same album", async () => {
  const rows = rowsForScenario();
  const caption = rows.menaWhatsAppMessages.find((row) => row.id === "caption");
  caption.messageTimestamp = new Date("2026-10-27T00:00:10Z");
  caption.createdAt = caption.messageTimestamp;
  rows.menaWhatsAppMessages.push({
    ...caption,
    id: "other-caption",
    remoteMessageId: "remote-other",
    messageTimestamp: new Date("2026-10-26T23:59:59Z"),
  });
  rows.menaWhatsAppContentAssociations.push({
    workspaceId: "workspace-a",
    instanceName: "instance-a",
    groupId: "group-a",
    leftMessageId: "other-caption",
    rightMessageId: "photo-b",
    decision: "accepted",
    contentBundleId: "bundle-b",
    createdAt: new Date(),
  });
  await withRoute(rows, async (url, db) => {
    const response = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.equal(body.messages[0].id, "caption");
    assert.equal(body.messages[0].contentBundleId, "bundle-a");
    assert.deepEqual(
      body.messages[0].contentBundleMedia.map((item) => item.id),
      ["media-a"],
    );
    assert.equal(
      db.reads.filter((table) => table === "menaWhatsAppContentAssociations")
        .length,
      1,
    );
    assert.equal(db.writes, 0);
  });
});

test("a text page excludes a rejected off-page album sibling", async () => {
  const rows = rowsForScenario();
  const caption = rows.menaWhatsAppMessages.find((row) => row.id === "caption");
  caption.messageTimestamp = new Date("2026-10-27T00:00:10Z");
  caption.createdAt = caption.messageTimestamp;
  rows.menaWhatsAppContentAssociations.push({
    workspaceId: "workspace-a",
    instanceName: "instance-a",
    groupId: "group-a",
    leftMessageId: "caption",
    rightMessageId: "photo-b",
    decision: "rejected",
    contentBundleId: null,
    createdAt: new Date(),
  });
  await withRoute(rows, async (url, db) => {
    const response = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.equal(body.messages[0].id, "caption");
    assert.deepEqual(
      body.messages[0].contentBundleMedia.map((item) => item.id),
      ["media-a"],
    );
    assert.equal(db.writes, 0);
  });
});

test("an album member retains its own accepted bundle when another member has a competing bundle", async () => {
  const rows = rowsForScenario();
  const caption = rows.menaWhatsAppMessages.find((row) => row.id === "caption");
  rows.menaWhatsAppMessages.push({
    ...caption,
    id: "other-caption",
    remoteMessageId: "remote-other",
    messageTimestamp: new Date("2026-10-26T23:59:59Z"),
  });
  rows.menaWhatsAppContentAssociations.push({
    workspaceId: "workspace-a",
    instanceName: "instance-a",
    groupId: "group-a",
    leftMessageId: "other-caption",
    rightMessageId: "photo-b",
    decision: "accepted",
    contentBundleId: "bundle-b",
    createdAt: new Date(),
  });
  await withRoute(rows, async (url, db) => {
    const response = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.equal(body.messages[0].id, "photo-b");
    assert.equal(body.messages[0].contentBundleId, "bundle-b");
    assert.deepEqual(
      body.messages[0].contentBundleMedia.map((item) => item.id),
      ["media-b"],
    );
    assert.equal(db.writes, 0);
  });
});

// Production's largest observed album has 13 protocol members. This fixture
// contains no production identifiers, messages, or media.
test("group GET expands a 13-member protocol album across single-message pages", async () => {
  const rows = rowsForScenario();
  const template = rows.menaWhatsAppMessages.find(
    (row) => row.id === "photo-a",
  );
  const mediaTemplate = rows.menaWhatsAppMessageMedia.find(
    (row) => row.id === "media-a",
  );
  template.mediaGroupSource = "protocol_association";
  template.mediaGroupExpectedCount = 13;
  rows.menaWhatsAppMessages.find(
    (row) => row.id === "photo-b",
  ).mediaGroupExpectedCount = 13;
  for (let index = 3; index <= 13; index++) {
    const id = `photo-${index}`;
    rows.menaWhatsAppMessages.push({
      ...template,
      id,
      remoteMessageId: `remote-${id}`,
      mediaGroupIndex: index,
      messageTimestamp: new Date(
        template.messageTimestamp.getTime() + index * 1000,
      ),
    });
    rows.menaWhatsAppMessageMedia.push({
      ...mediaTemplate,
      id: `media-${index}`,
      messageId: id,
    });
  }
  await withRoute(rows, async (url, db) => {
    const response = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.equal(body.totalCount, 14);
    assert.equal(body.messages[0].id, "photo-13");
    assert.equal(body.messages[0].contentBundleId, "bundle-a");
    assert.equal(body.messages[0].contentBundleMedia.length, 13);
    assert.equal(
      db.reads.filter((table) => table === "menaWhatsAppContentAssociations")
        .length,
      1,
    );
    assert.equal(db.writes, 0);
  });
});

test("group GET suggests only stored media while keeping expired media separate from pending and other failures", async () => {
  const rows = rowsForScenario();
  const template = rows.menaWhatsAppMessages.find(
    (row) => row.id === "photo-a",
  );
  const time = Date.parse("2026-12-02T04:00:00Z");
  const makeMessage = (id, offset, overrides = {}) => ({
    ...template,
    id,
    remoteMessageId: `remote-${id}`,
    mediaGroupId: null,
    mediaGroupSource: null,
    mediaGroupIndex: null,
    mediaGroupExpectedCount: null,
    messageTimestamp: new Date(time + offset * 1000),
    createdAt: new Date(time + offset * 1000),
    textBody: null,
    caption: null,
    mediaAvailable: false,
    mediaDownloadStatus: "not_required",
    mediaDownloadError: null,
    messageType: "conversation",
    ...overrides,
  });
  rows.menaWhatsAppMessages = [
    makeMessage("offer-text", 0, {
      textBody: "Samsung Galaxy S25 Ultra 256GB بسعر 300 ريال",
    }),
    makeMessage("expired-photo", 1, {
      mediaAvailable: true,
      mediaDownloadStatus: "failed",
      mediaDownloadError: "MEDIA_DOWNLOAD_FAILED_REQUIRES_REVIEW",
      messageType: "imageMessage",
    }),
    makeMessage("pending-photo", 2, {
      mediaAvailable: true,
      mediaDownloadStatus: "pending",
      messageType: "imageMessage",
    }),
    makeMessage("retryable-photo", 3, {
      mediaAvailable: true,
      mediaDownloadStatus: "failed",
      messageType: "imageMessage",
    }),
    makeMessage("stored-photo", 4, {
      mediaAvailable: true,
      mediaDownloadStatus: "stored",
      messageType: "imageMessage",
    }),
  ];
  const makeMedia = (id, messageId, downloadStatus, failureReason = null) => ({
    id,
    workspaceId: "workspace-a",
    instanceName: "instance-a",
    groupId: "group-a",
    messageId,
    mediaIndex: 0,
    mediaType: "image",
    storageKey: id,
    downloadStatus,
    failureReason,
    createdAt: new Date(time),
  });
  rows.menaWhatsAppMessageMedia = [
    makeMedia(
      "expired-media",
      "expired-photo",
      "failed",
      "WHATSAPP_MEDIA_EXPIRED_UPSTREAM",
    ),
    makeMedia("pending-media", "pending-photo", "pending"),
    makeMedia(
      "retryable-media",
      "retryable-photo",
      "failed",
      "EVOLUTION_API_REQUEST_FAILED",
    ),
    makeMedia("stored-media", "stored-photo", "stored"),
  ];
  rows.menaWhatsAppLinkCandidates = [
    {
      id: "cand-stored-1",
      workspaceId: "workspace-a",
      instanceName: "instance-a",
      groupId: "group-a",
      sourceMessageId: "offer-text",
      candidateMessageId: "stored-photo",
      candidateGroupKey: "message:stored-photo",
      candidateMediaGroupId: null,
      reason: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
      rule: "proximity",
      confidence: 0.75,
      autoAcceptable: false,
      evidence: { rule: "proximity", candidateMediaCount: 1 },
      status: "pending",
      engineVersion: "v2",
      updatedAt: new Date(time + 5000),
    },
  ];
  rows.menaWhatsAppContentAssociations = [];

  await withRoute(rows, async (url, db) => {
    const response = await fetch(url.replace("limit=1", "limit=10"), {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    const offer = body.messages.find((message) => message.id === "offer-text");
    const suggestions = offer.associationSuggestions;
    assert.ok(
      suggestions.some((item) => item.candidateMessageId === "stored-photo"),
    );
    assert.equal(
      suggestions.find((item) => item.candidateMessageId === "stored-photo")
        .candidateMediaCount,
      1,
    );
    assert.ok(
      !suggestions.some((item) =>
        ["expired-photo", "pending-photo", "retryable-photo"].includes(
          item.candidateMessageId,
        ),
      ),
    );
    assert.equal(db.writes, 0);
  });
});

test("group issues include pending extraction jobs paused by canonical and legacy quota markers", async () => {
  const rows = rowsForScenario();
  const source = rows.menaWhatsAppMessages[0];
  const pausedIds = [
    "paused-reason-code",
    "paused-legacy-marker",
    "paused-quota-code",
  ];
  rows.menaWhatsAppMessages.push(
    ...pausedIds.map((id, index) => ({
      ...source,
      id,
      remoteMessageId: `remote-${id}`,
      messageTimestamp: new Date(`2026-10-27T03:0${index}:00Z`),
      createdAt: new Date(`2026-10-27T03:0${index}:00Z`),
    })),
  );
  rows.whatsappProductExtractionJobs = [
    {
      id: "job-paused-reason-code",
      workspaceId: "workspace-a",
      messageId: "paused-reason-code",
      status: "pending",
      reasonCode: "PAUSED_AI_QUOTA",
      lastError: "SUBSCRIPTION_LIMIT_REACHED:aiGenerations",
    },
    {
      id: "job-paused-legacy-marker",
      workspaceId: "workspace-a",
      messageId: "paused-legacy-marker",
      status: "pending",
      reasonCode: null,
      lastError: "PAUSED_AI_QUOTA",
    },
    {
      id: "job-paused-quota-code",
      workspaceId: "workspace-a",
      messageId: "paused-quota-code",
      status: "pending",
      reasonCode: null,
      lastError: "SUBSCRIPTION_LIMIT_REACHED:aiGenerations",
    },
  ];

  await withRoute(rows, async (url) => {
    const endpoint = url.replace("?limit=1", "?limit=20");
    const response = await fetch(`${endpoint}&filter=issues`, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.deepEqual(
      body.messages.map((message) => message.id).sort(),
      pausedIds.sort(),
    );
  });
});

test("group GET supports server-side search (q), sender origin, and category filter params", async () => {
  const rows = rowsForScenario();
  const base = rows.menaWhatsAppMessages.find((row) => row.id === "caption");
  rows.menaWhatsAppMessages.push(
    {
      ...base,
      id: "supplier-oud",
      remoteMessageId: "remote-supplier-oud",
      fromMe: false,
      senderName: "أبو طارق — مورّد",
      textBody: "عرض المورّد: طقم عود فاخر بسعر الجملة",
      mediaAvailable: true,
      mediaDownloadStatus: "failed",
      messageTimestamp: new Date("2026-10-27T01:00:00Z"),
    },
    {
      ...base,
      id: "merchant-watch",
      remoteMessageId: "remote-merchant-watch",
      fromMe: true,
      senderName: "إدارة المتجر",
      textBody: "ساعة كاسيو ستانلس أصلية",
      mediaAvailable: true,
      mediaDownloadStatus: "stored",
      messageTimestamp: new Date("2026-10-27T02:00:00Z"),
    },
  );
  rows.posts.push({
    id: "post-watch-1",
    workspaceId: "workspace-a",
    sourceType: "whatsapp",
    sourceGroupJid: "group@g.us",
    sourceMessageId: "merchant-watch",
    status: "published",
  });
  rows.whatsappProductExtractionJobs = [
    {
      id: "job-failed-1",
      workspaceId: "workspace-a",
      messageId: "caption",
      status: "failed",
      updatedAt: new Date("2026-10-27T02:05:00Z"),
    },
  ];

  await withRoute(rows, async (baseUrl, db) => {
    const endpoint = baseUrl.replace(/\?.*$/, "");

    const searchRes = await fetch(
      `${endpoint}?limit=20&q=${encodeURIComponent("عود")}`,
      {
        headers: { "x-workspace": "workspace-a" },
      },
    );
    assert.equal(searchRes.status, 200);
    const searchBody = await searchRes.json();
    assert.deepEqual(
      searchBody.messages.map((m) => m.id),
      ["supplier-oud"],
    );

    const senderRes = await fetch(`${endpoint}?limit=20&sender=merchant`, {
      headers: { "x-workspace": "workspace-a" },
    });
    const senderBody = await senderRes.json();
    assert.ok(senderBody.messages.every((m) => m.fromMe === true));
    assert.ok(senderBody.messages.some((m) => m.id === "merchant-watch"));

    const issuesRes = await fetch(`${endpoint}?limit=20&filter=issues`, {
      headers: { "x-workspace": "workspace-a" },
    });
    const issuesBody = await issuesRes.json();
    assert.deepEqual(issuesBody.messages.map((m) => m.id).sort(), [
      "caption",
      "supplier-oud",
    ]);

    const processedRes = await fetch(`${endpoint}?limit=20&filter=processed`, {
      headers: { "x-workspace": "workspace-a" },
    });
    const processedBody = await processedRes.json();
    assert.deepEqual(
      processedBody.messages.map((m) => m.id),
      ["merchant-watch"],
    );

    const actionableRes = await fetch(
      `${endpoint}?limit=20&filter=actionable`,
      {
        headers: { "x-workspace": "workspace-a" },
      },
    );
    const actionableBody = await actionableRes.json();
    assert.ok(!actionableBody.messages.some((m) => m.id === "merchant-watch"));
    assert.ok(actionableBody.messages.some((m) => m.id === "supplier-oud"));
    assert.equal(db.writes, 0);
  });
});

test("group GET serves messages for a child announcement group whose parent community is selected", async () => {
  const rows = rowsForScenario();
  const communityId = "community-1";
  const childGroupId = "child-announce-1";
  const childGroupJid = "announce-child@g.us";
  rows.menaWhatsAppGroups.push(
    {
      id: communityId,
      workspaceId: "workspace-a",
      instanceName: "instance-a",
      kind: "community",
      name: "مجتمع التاجر",
      parentGroupId: null,
    },
    {
      id: childGroupId,
      workspaceId: "workspace-a",
      instanceName: "instance-a",
      kind: "announcement_group",
      name: "إعلانات المجتمع",
      parentGroupId: communityId,
    },
  );
  rows.menaWhatsAppGroupJids = [
    {
      workspaceId: "workspace-a",
      instanceName: "instance-a",
      groupId: childGroupId,
      groupJid: childGroupJid,
    },
  ];
  rows.menaWhatsAppGroupSelections.push({
    id: "selection-community",
    workspaceId: "workspace-a",
    instanceName: "instance-a",
    groupId: communityId,
    groupJid: "community@g.us",
    groupName: "مجتمع التاجر",
    selected: true,
  });
  rows.menaWhatsAppMessages.push({
    ...rows.menaWhatsAppMessages[0],
    id: "child-msg-1",
    groupId: childGroupId,
    groupJid: childGroupJid,
    remoteMessageId: "remote-child-msg-1",
    textBody: "إعلان جديد من المجتمع",
    mediaGroupId: null,
    mediaGroupSource: null,
    mediaAvailable: false,
  });

  await withRoute(rows, async (baseUrl, db) => {
    const childUrl = baseUrl.replace(
      "group%40g.us/messages?limit=1",
      `${encodeURIComponent(childGroupJid)}/messages?limit=20`,
    );
    const response = await fetch(childUrl, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.equal(body.groupName, "إعلانات المجتمع");
    assert.deepEqual(
      body.messages.map((m) => m.id),
      ["child-msg-1"],
    );
    assert.equal(db.writes, 0);
  });
});

test("group GET hides persisted link suggestions when linkAutomation is manual", async () => {
  const rows = rowsForScenario();
  rows.menaWhatsAppGroupSelections[0].linkAutomation = "manual";
  rows.menaWhatsAppContentAssociations = [];
  rows.posts = [];
  rows.menaWhatsAppLinkCandidates = [
    {
      id: "cand-manual-1",
      workspaceId: "workspace-a",
      instanceName: "instance-a",
      groupId: "group-a",
      sourceMessageId: "caption",
      candidateMessageId: "photo-a",
      candidateGroupKey: "album:album-a",
      candidateMediaGroupId: "album-a",
      reason: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
      rule: "proximity",
      confidence: 0.7,
      autoAcceptable: false,
      evidence: { rule: "proximity", candidateMediaCount: 2 },
      status: "pending",
      engineVersion: "v2",
      updatedAt: new Date("2026-10-27T00:01:00Z"),
    },
  ];
  await withRoute(rows, async (url, db) => {
    const response = await fetch(url, {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.deepEqual(body.messages[0].associationSuggestions, []);
    assert.equal(
      db.reads.filter((t) => t === "menaWhatsAppLinkCandidates").length,
      0,
    );
  });
});

test("group GET excludes a photo detached by bundle member override (A7)", async () => {
  const rows = rowsForScenario();
  rows.menaWhatsAppBundleMemberOverrides = [
    {
      workspaceId: "workspace-a",
      bundleId: "bundle-a",
      messageId: "photo-b",
      included: false,
    },
  ];
  await withRoute(rows, async (url, db) => {
    const response = await fetch(url.replace("limit=1", "limit=10"), {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    const photoB = body.messages.find((m) => m.id === "photo-b");
    const caption = body.messages.find((m) => m.id === "caption");
    const photoA = body.messages.find((m) => m.id === "photo-a");
    assert.equal(photoB.contentBundleId, null);
    assert.equal(photoB.detachedFromBundleId, "bundle-a");
    assert.deepEqual(photoB.contentBundleMedia, []);
    assert.equal(caption.contentBundleId, "bundle-a");
    assert.equal(caption.detachedFromBundleId, null);
    assert.equal(photoA.contentBundleId, "bundle-a");
    assert.equal(photoA.detachedFromBundleId, null);
    assert.deepEqual(
      body.messages.flatMap((m) => m.contentBundleMedia.map((item) => item.id)),
      ["media-a"],
    );
    assert.deepEqual(
      body.messages.flatMap((m) =>
        m.contentBundleMedia.map((item) => item.messageId),
      ),
      ["photo-a"],
    );
    assert.equal(db.writes, 0);
  });
});

test("group GET suppresses persisted pending link suggestions for buyer or muted senders", async () => {
  const rows = rowsForScenario();
  rows.menaWhatsAppContentAssociations = [];
  rows.menaWhatsAppContentBundles = [];
  rows.menaWhatsAppLinkCandidates = [
    {
      id: "cand-muted",
      workspaceId: "workspace-a",
      ownerId: "owner-a",
      instanceName: "instance-a",
      groupId: "group-1",
      sourceMessageId: "caption",
      candidateMessageId: "photo-a",
      candidateGroupKey: "message:photo-a",
      candidateMediaGroupId: null,
      reason: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
      evidence: { candidateMediaCount: 1 },
      status: "pending",
      engineVersion: "v2",
      updatedAt: new Date("2026-10-27T00:01:00Z"),
    },
  ];
  rows.menaWhatsAppSenders = [
    {
      id: "sender-1",
      workspaceId: "workspace-a",
      ownerId: "owner-a",
      instanceName: "instance-a",
      groupId: "group-1",
      senderKey: "phone:967700000001",
      phoneDigits: "967700000001",
      lidId: null,
      displayName: "مشتري",
      role: "buyer",
      trust: "normal",
      productMessageCount: 0,
      lastSeenAt: new Date("2026-10-27T00:01:00Z"),
    },
  ];
  for (const m of rows.menaWhatsAppMessages) {
    m.senderId = "phone:967700000001";
  }
  await withRoute(rows, async (url) => {
    const response = await fetch(url.replace("limit=1", "limit=10"), {
      headers: { "x-workspace": "workspace-a" },
    });
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    assert.deepEqual(
      body.messages.flatMap((m) => m.associationSuggestions),
      [],
    );
  });
});

test("cursor pages keep confirmed card context separate and survive insertions and timestamp ties", async () => {
  const rows = rowsForScenario();
  const [caption, a, b] = rows.menaWhatsAppMessages;
  a.messageTimestamp = b.messageTimestamp;
  a.createdAt = b.createdAt;
  await withRoute(rows, async (url, db) => {
    const get = (cursor, extra = "") =>
      fetch(`${url}&cursor=${cursor}${extra}`, {
        headers: { "x-workspace": "workspace-a" },
      });
    const response = await get("start");
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const first = await response.json();
    assert.deepEqual(
      first.messages.map((m) => m.id),
      [b.id],
    );
    assert.deepEqual(first.contextMessages.map((m) => m.id).sort(), [
      caption.id,
      a.id,
    ]);
    assert.ok(db.messageProjections.length >= 2);
    assert.ok(
      db.messageProjections.every(
        (fields) => fields && !("sourceMediaPayload" in fields),
      ),
      "neither page hits nor off-page album context should read provider payloads",
    );
    assert.equal(first.totalCount, 3);
    rows.menaWhatsAppMessages.push({
      ...b,
      id: "new",
      messageTimestamp: new Date(+b.messageTimestamp + 1000),
      mediaGroupId: null,
    });
    const second = await (await get(first.nextCursor)).json();
    assert.deepEqual(
      second.messages.map((m) => m.id),
      [a.id],
    );
    assert.equal(second.totalCount, 2);
    const last = await (await get(second.nextCursor)).json();
    assert.deepEqual(
      last.messages.map((m) => m.id),
      [caption.id],
    );
    assert.equal(last.totalCount, 1);
    assert.equal(last.nextCursor, null);
    assert.equal(last.hasNextPage, false);
    assert.equal((await get(first.nextCursor, "&senderId=seller")).status, 400);
    assert.equal(
      (await get(first.nextCursor, "&additionalFilters=image,failed")).status,
      400,
    );
    for (const invalid of [
      "links_pending",
      "failed,text,offers",
      "bogus",
      "image&additionalFilters=video",
    ]) {
      assert.equal(
        (await get("start", "&additionalFilters=" + invalid)).status,
        400,
      );
    }
    assert.equal((await get("invalid")).status, 400);
    assert.equal((await get("start", "&until=invalid")).status, 400);
    assert.equal(db.writes, 0);
  });
});

test(
  "cancelled media stops the upstream signing request; 404 and storage errors map accurately",
  { timeout: 10000 },
  async () => {
    const { get } = await import("node:http");
    await withRoute(rowsForScenario(), async (url, db) => {
      const record = {
        id: "img",
        storageProvider: "supabase",
        storagePath: "objects/img",
        mimeType: "image/jpeg",
        mediaType: "image",
      };
      db.select = () => ({
        from() {
          return this;
        },
        innerJoin() {
          return this;
        },
        where() {
          return this;
        },
        limit: async () => [{ media: record }],
      });
      const endpoint = new URL("/api/social/whatsapp/public-media/img", url);
      let started;
      const pending = new Promise((resolve) => {
        started = resolve;
      });
      let stopped;
      const aborted = new Promise((resolve) => {
        stopped = resolve;
      });
      fixture.createSignedMediaUrl = (_path, _ttl, signal) =>
        new Promise((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              stopped();
              reject(signal.reason);
            },
            { once: true },
          );
          started();
        });
      const request = get(endpoint);
      request.on("error", () => {});
      await pending;
      request.destroy();
      await aborted;

      const signedUrl =
        "https://example.supabase.co/storage/v1/object/sign/whatsapp-media/objects/img?token=t1";
      fixture.createSignedMediaUrl = async () => signedUrl;
      const redirectRes = await fetch(endpoint, { redirect: "manual" });
      assert.equal(redirectRes.status, 302);
      assert.equal(redirectRes.headers.get("location"), signedUrl);
      assert.equal(
        redirectRes.headers.get("cache-control"),
        "private, max-age=300",
      );
      assert.equal(
        redirectRes.headers.get("cross-origin-resource-policy"),
        "cross-origin",
      );

      fixture.createSignedMediaUrl = async () => {
        throw new Error("SUPABASE_STORAGE_READ_HTTP_404");
      };
      assert.equal((await fetch(endpoint, { redirect: "manual" })).status, 404);
      assert.deepEqual(fixture.errors, []);

      fixture.createSignedMediaUrl = async () => {
        throw new Error("STORAGE_DOWN");
      };
      assert.equal((await fetch(endpoint, { redirect: "manual" })).status, 500);
      assert.equal(fixture.errors.length, 1);
      assert.match(fixture.errors[0][0], /STORAGE_DOWN/);
      delete fixture.createSignedMediaUrl;
    });
  },
);

test("WhatsApp public-media caches derived instagram-jpeg objects and redirects cache hits", async () => {
  await withRoute(rowsForScenario(), async (url, db) => {
    const record = {
      id: "img-ig",
      storageProvider: "supabase",
      storagePath: "objects/img.png",
      mimeType: "image/png",
      mediaType: "image",
    };
    db.select = () => ({
      from() {
        return this;
      },
      innerJoin() {
        return this;
      },
      where() {
        return this;
      },
      limit: async () => [{ media: record }],
    });
    const endpoint = new URL(
      "/api/social/whatsapp/public-media/img-ig?variant=instagram-jpeg",
      url,
    );

    const requestedPaths = [];
    const stored = [];
    let origReads = 0;
    fixture.createSignedMediaUrl = async (p) => {
      requestedPaths.push(p);
      throw new Error("SUPABASE_STORAGE_READ_HTTP_404");
    };
    fixture.readMediaObject = async () => {
      origReads += 1;
      return Buffer.from("png");
    };
    fixture.createMediaJpeg = async () => Buffer.from("ig-jpeg");
    fixture.storeMediaObject = async (p, b, ct) => {
      stored.push({ p, body: b.toString("utf8"), ct });
      return "supabase";
    };
    try {
      const miss = await fetch(endpoint, { redirect: "manual" });
      assert.equal(miss.status, 200);
      assert.equal(miss.headers.get("content-type"), "image/jpeg");
      assert.equal(await miss.text(), "ig-jpeg");
      assert.deepEqual(requestedPaths, ["objects/img.ig.jpg"]);
      assert.equal(origReads, 1);
      assert.deepEqual(stored, [
        { p: "objects/img.ig.jpg", body: "ig-jpeg", ct: "image/jpeg" },
      ]);

      // Second request hits cache and 302 redirects without calling readMediaObject or sharp
      const igSignedUrl =
        "https://example.supabase.co/storage/v1/object/sign/whatsapp-media/objects/img.ig.jpg?token=ig";
      fixture.createSignedMediaUrl = async (p) => {
        assert.equal(p, "objects/img.ig.jpg");
        return igSignedUrl;
      };
      const hit = await fetch(endpoint, { redirect: "manual" });
      assert.equal(hit.status, 302);
      assert.equal(hit.headers.get("location"), igSignedUrl);
      assert.equal(origReads, 1);
    } finally {
      delete fixture.createSignedMediaUrl;
      delete fixture.readMediaObject;
      delete fixture.createMediaJpeg;
      delete fixture.storeMediaObject;
    }
  });
});

test("numbered pagination is capped at a shallow offset; deep navigation uses the cursor", async () => {
  // The page number is the cheap attack on this endpoint: `offset` is walked
  // and discarded row by row, so ten million pages at a limit of 50 is an
  // offset of five hundred million rows. The cursor is the tool for depth;
  // the numbered path must stay shallow, and `page` must be derived from the
  // offset ceiling so the two cannot disagree.
  const source = await readFile(
    new URL("./whatsapp-messages.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /WHATSAPP_MESSAGES_MAX_OFFSET = 10_000/);
  assert.match(
    source,
    /Math\.floor\(WHATSAPP_MESSAGES_MAX_OFFSET \/ limit\) \+ 1/,
  );
  assert.match(source, /const page = Math\.min\(/);
  assert.doesNotMatch(
    source,
    /10_000_000/,
    "the old unbounded page ceiling is gone",
  );
});
