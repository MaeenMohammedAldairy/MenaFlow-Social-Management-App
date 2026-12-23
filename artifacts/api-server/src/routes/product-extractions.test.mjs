import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  workspaceMediaKey,
  productMediaStoragePath,
} from "../lib/product-utils.ts";
import {
  applyMigrationsToSchema,
  pgConnectionOptions,
  pgTestOptions,
} from "../lib/test-support/pg-test-harness.mjs";
import { build } from "esbuild";
import express from "express";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The reprocess endpoint carries the B6a «3 في 15 دقيقة» rate limit (approved
// decision #4). This file presses reprocess many times to cover its branches,
// so it opts out of the limit explicitly — the limit itself is pinned in
// whatsapp-extraction-rate-limits.test.mjs and its load behaviour is measured
// in whatsapp-extraction-load.postgres.test.mjs.
process.env.PRODUCT_EXTRACTION_MANUAL_REPROCESS_LIMIT = "1000";

// Bundle the actual routes and isolate auth, DB and the queue. PostgreSQL
// transaction/worker tests separately exercise the real implementations.
const here = path.dirname(fileURLToPath(import.meta.url));
const names = [
  "menaWhatsAppGroups",
  "menaWhatsAppLinkCandidates",
  "menaWhatsAppMessageMedia",
  "menaInventoryMovements",
  "menaProductChanges",
  "menaProductChangeProposals",
  "menaProductExtractionEvents",
  "menaProductMatchCandidates",
  "menaProductSuppliers",
  "menaProductSupplierOffers",
  "menaWhatsAppMessages",
  "productExtractionSources",
  "productExtractionSuggestions",
  "products",
  "whatsappProductExtractionJobs",
  "workspaces",
];
const tables = Object.fromEntries(
  names.map((name) => [
    name,
    new Proxy(
      { table: name },
      {
        get: (target, key) =>
          key === "table" ? target.table : (row) => row[key],
      },
    ),
  ]),
);
const fixture = {
  tables,
  rows: {},
  bundle: null,
  queue: [],
  requests: [],
  queueError: null,
};
const op = {
  eq: (field, value) => (row) =>
    field(row) === (typeof value === "function" ? value(row) : value),
  ne: (field, value) => (row) => field(row) !== value,
  gt: (field, value) => (row) => field(row) > value,
  inArray: (field, values) => (row) => values.includes(field(row)),
  and:
    (...values) =>
    (row) =>
      values.filter(Boolean).every((item) => item(row)),
  or:
    (...values) =>
    (row) =>
      values.filter(Boolean).some((item) => item(row)),
};
const sql =
  (_strings, ...values) =>
  (row) =>
    typeof values[0] === "function" ? values[0](row) : true;
class Query {
  from(table) {
    this.table = table.table;
    return this;
  }
  where(predicate) {
    this.predicate = predicate;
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
  orderBy() {
    return this;
  }
  for() {
    return this;
  }
  // The list endpoint aggregates counts in SQL. The fixture returns whole rows,
  // so grouping is a no-op and `summarizeProductExtractionSuggestions` reads a
  // missing `total` as zero — which is exactly what a client should see when no
  // counted rows came back.
  groupBy() {
    return this;
  }
  // Joins are not emulated: every fixture row is flat, so a join would have to
  // merge two tables by hand. Returning `this` keeps the source query's shape
  // (`.from(...).innerJoin(...).where(...)`) while the `where` clause — which the
  // fixture does understand — decides the rows. A test that needs real joins
  // belongs in the PostgreSQL suite, not here.
  innerJoin() {
    return this;
  }
  leftJoin() {
    return this;
  }
  then(resolve, reject) {
    const rows = (fixture.rows[this.table] ?? []).filter(
      this.predicate ?? (() => true),
    );
    const start = this.start ?? 0;
    return Promise.resolve(
      rows.slice(start, start + (this.max ?? rows.length)),
    ).then(resolve, reject);
  }
}
const mockedDb = {
  select: () => new Query(),
  transaction: async (callback) => {
    const rows = structuredClone(fixture.rows);
    const inserted = structuredClone(fixture.inserted);
    try {
      return await callback(fixture.db);
    } catch (error) {
      fixture.rows = rows;
      fixture.inserted = inserted;
      throw error;
    }
  },
  insert: (table) => ({
    values: (value) => ({
      returning: async () => {
        fixture.inserted.push({ table: table.table, value });
        return [value];
      },
      then: (resolve, reject) => {
        fixture.inserted.push({ table: table.table, value });
        return Promise.resolve().then(resolve, reject);
      },
    }),
  }),
  update: (table) => ({
    set: (value) => ({
      where: (predicate) => {
        const updated = [];
        for (const row of fixture.rows[table.table] ?? []) {
          if (!predicate(row)) continue;
          const patch = Object.fromEntries(
            Object.entries(value).map(([key, val]) => [
              key,
              typeof val === "function" ? val(row) : val,
            ]),
          );
          Object.assign(row, patch);
          updated.push(row);
        }
        const result = Promise.resolve();
        result.returning = async () => updated;
        return result;
      },
    }),
  }),
};
const stubs = {
  "drizzle-orm": `const x=globalThis.__productRouteFixture.op; export const {and,or,eq,ne,gt,inArray,sql}=x; export const exists=()=>()=>true,isNotNull=()=>()=>true,asc=()=>{},desc=()=>{},gte=()=>()=>true,notInArray=(field,values)=>row=>!values.includes(field(row));`,
  "@workspace/db": `const x=globalThis.__productRouteFixture; export const db=x.db; export const pool=x.pool; export const {${names.join(",")}}=x.tables;`,
  "meta-inbox-utils": `export const metaString=x=>typeof x==='string'?x.trim():'';`,
  "product-source-media": `export const resolveWhatsAppSourceMediaIds=async input=>{const x=globalThis.__productRouteFixture; x.sourceInput=input; return x.sources.filter(id=>!input.candidateMediaIds || input.candidateMediaIds.includes(id));};`,
  "product-review-media": `export const existingWorkspaceProductMediaIds=async()=>{const x=globalThis.__productRouteFixture;if(x.uploadError)throw Error("storage unavailable");return new Set(x.uploads);}; export const selectedReviewMedia=(ids,sources,uploads)=>ids.every(id=>sources.includes(id)||uploads.has(id))?[...new Set(ids)]:null;`,
  "owner-access": `export const requireOwnerId=(req,res)=>req.get('x-owner')?req.get('x-owner'):(res.status(401).json({error:'owner required'}),false); export const requestOwnerId=req=>req.get('x-owner');`,
  "workspace-context": `export const requestWorkspaceId=req=>req.get('x-workspace'); export const requireWorkspace=(req,res,next)=>req.get('x-workspace')?next():res.status(401).json({error:'workspace required'});`,
  "whatsapp-product-extraction": `const x=globalThis.__productRouteFixture; export const queueUnprocessedWhatsAppProductMessages=async(w,id,_intent,onGroups)=>{x.queue.push({w,id}); if(x.queueError)throw Error(x.queueError); onGroups?.([id[0]]); return 1;}; export const whatsappProductBundleMemberIds=async(w,id)=>{x.lookups.push({w,id}); return x.bundle;};`,
  "whatsapp-product-group": `const x=globalThis.__productRouteFixture; export const resolveProductGroup=async(w,id)=>{x.lookups.push({w,id}); return x.bundle;}; export const resolveProductGroups=async(w,ids)=>new Map([...new Set(ids)].map(id=>{x.lookups.push({w,id}); return [id,x.bundle];}));`,
  "whatsapp-product-group-request": `const x=globalThis.__productRouteFixture; export const requestWhatsAppProductGroupReview=async(w,ids)=>{x.requests.push({w,ids}); return x.requestResult;};`,
  "whatsapp-product-group-reopen": `export const GROUP_REOPEN_MEMBER_LIMIT=50; export const ACTIVE_GROUP_REPROCESS_STATUSES=["pending","processing","waiting_media","waiting_association"];`,
  "extraction-quota-policy": `export const QUOTA_EXHAUSTED_REASON_PREFIX='quota'; export const estimateExtractionQuota=()=>null;`,
  subscriptions: `export const getSubscriptionOverview=async()=>{throw Error('skip quota')};`,
  "product-utils": `export const normalizedProductName=x=>x;`,
  "product-intake-policy": `
    export const buildChangeDiff=()=>{};
    export const computeExtractionConfidence=({data={},evidence={},senderRole="unknown",currencyDerivedFromCountry=false,vision=false,generatedSku=false}={})=>{
      const weights=[["name",0.35],["price",0.2],["currency",0.1],["availability",0.1],["description",0.1],["aliases",0.05]];
      let score=0;
      for (const [field,weight] of weights) {
        const value=data[field];
        const present=Array.isArray(value)?value.length>0:Boolean(value);
        if (!present) continue;
        const ev=evidence[field];
        score+=weight*(typeof ev==="string"&&ev.trim()?1:0.45);
      }
      score+=senderRole==="merchant"?0.05:senderRole==="unknown"?-0.1:-0.25;
      if (currencyDerivedFromCountry) score-=0.1;
      if (vision) score-=0.15;
      if (generatedSku) score-=0.02;
      return Math.min(1,Math.max(0,score));
    };
    export const isCalibratedCompleteExtraction=({data={},evidence={},modelConfidence={},serverConfidence=0,fieldReview={}}={})=>{
      const fields=["name","description","price","currency","availability"];
      if (!fields.every(f=>typeof data[f]==="string"?Boolean(data[f].trim()):Boolean(data[f]))) return false;
      if (!fields.every(f=>typeof evidence[f]==="string"&&Boolean(evidence[f].trim()))) return false;
      if (data.priceStatus!=="confirmed") return false;
      if (data.unverifiedVariants===true) return false;
      return fields.every(f=>{
        if (fieldReview?.[f]===true) return true;
        if (fieldReview?.[f]===false) return false;
        const model=typeof modelConfidence[f]==="number"&&Number.isFinite(modelConfidence[f])?modelConfidence[f]:0;
        return model>=0.85||(serverConfidence>=0.85&&model>=0.6);
      });
    };
  `,
  "product-intake-service": `export const recordExtractionEvent=async()=>{},recordProductChanges=async()=>{},requireProductWriter=(req,res,next)=>req.get('x-writer')?next():res.status(403).json({error:'writer required'});`,
  "product-extraction-reasons": `export const extractionReasonMessage=()=>{};`,
  "product-extraction-media-policy": `export const productExtractionMediaStateMessage=(state)=>state==='partial'?'لم تُقرأ كل الصور':state==='included'?'قُرئت كل الصور':null,productExtractionAlbumCompletionMessage=(completion,counts)=>completion==='sealed_partial'?'لم يكتمل الألبوم خلال مهلة الانتظار'+(counts&&typeof counts.expected==='number'&&typeof counts.stored==='number'?\`: وصلت \${counts.stored} من \${counts.expected}\`:''):completion==='complete'?'وصلت كل صور الألبوم':null;`,
  "product-route-helpers": `export const mediaUrls=()=>{},mediaRequestOrigin=()=>{},productMediaUrl=()=>{},catalogProductResponse=async x=>x;`,
  "metered-ai-provider": `export const aiProviderCooldownSnapshot=()=>({openai:{coolingDown:false,remainingMs:0,lastReason:null,failureStreak:0},gemini:{coolingDown:false,remainingMs:0,lastReason:null,failureStreak:0}});`,
  logger: `const x=globalThis.__productRouteFixture; export const logger={warn(){},error(e){x.errors.push(String(e&&e.stack||e))},info(){}};`,
};

async function withRoutes(run, options = {}) {
  fixture.db = options.db ?? mockedDb;
  fixture.tables = options.tables ?? tables;
  fixture.storageRoot = options.storageRoot;
  const activeStubs = { ...stubs };
  if (options.realDatabase) {
    for (const key of [
      "drizzle-orm",
      "product-source-media",
      "product-review-media",
      "product-utils",
    ])
      delete activeStubs[key];
    activeStubs["whatsapp-media-storage"] =
      `export const hasMediaObject=async()=>{throw Error("remote storage not expected")}; export const resolveWhatsAppMediaStorageRoot=()=>globalThis.__productRouteFixture.storageRoot;`;
  }
  fixture.rows = {};
  fixture.bundle = null;
  fixture.queue = [];
  fixture.requests = [];
  fixture.lookups = [];
  fixture.queueError = null;
  fixture.sources = [];
  fixture.uploads = [];
  fixture.inserted = [];
  fixture.sourceInput = null;
  fixture.uploadError = false;
  fixture.errors = [];
  fixture.requestResult = {
    reopened: 1,
    deferred: 0,
    created: 0,
    rulesetVersion: "v2",
  };
  fixture.op = { ...op, sql };
  globalThis.__productRouteFixture = fixture;
  const dir = await mkdtemp(path.join(here, ".product-route-test-"));
  let server;
  try {
    const output = path.join(dir, "route.mjs");
    const built = await build({
      entryPoints: [path.join(here, "product-extractions.ts")],
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      packages: "external",
      outfile: output,
      logLevel: "silent",
      plugins: [
        {
          name: "stubs",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const base = path.basename(args.path).replace(/\.ts$/, "");
              const key = activeStubs[args.path]
                ? args.path
                : activeStubs[base]
                  ? base
                  : null;
              return key ? { path: key, namespace: "stub" } : null;
            });
            builder.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
              contents: activeStubs[args.path],
              loader: "js",
            }));
          },
        },
      ],
    });
    await writeFile(output, built.outputFiles[0].contents);
    const app = express();
    app.use(express.json());
    app.use("/api", (await import(pathToFileURL(output).href)).default);
    app.use((error, _req, res, _next) => {
      fixture.errors.push(error);
      res.status(500).json({ error: "internal error" });
    });
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => {
      server.once("listening", resolve);
    });
    const url = `http://127.0.0.1:${server.address().port}/api`;
    await run(url);
  } finally {
    if (server)
      await new Promise((resolve) => {
        server.close(resolve);
      });
    delete globalThis.__productRouteFixture;
    await rm(dir, { recursive: true, force: true });
  }
}
const post = (url, body, headers = {}) =>
  fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-workspace": "ws",
      "x-owner": "owner",
      "x-writer": "yes",
      ...headers,
    },
    body: JSON.stringify(body),
  });

test("stale proposal acceptance rolls back without overwriting newer product values", async () => {
  await withRoutes(async (url) => {
    const proposal = {
      id: "proposal",
      workspaceId: "ws",
      status: "proposed",
      productId: "product",
      suggestionId: "suggestion",
      diff: { name: { before: "Original", after: "Suggested" } },
    };
    fixture.rows.menaProductChangeProposals = [proposal];
    fixture.rows.products = [
      { id: "product", workspaceId: "ws", name: "Newer" },
    ];
    fixture.rows.productExtractionSuggestions = [
      { id: "suggestion", workspaceId: "ws", status: "update_proposed" },
    ];
    const endpoint = `${url}/social/products/change-proposals/proposal/decide`;
    const stale = await post(endpoint, { decision: "accepted" });
    assert.equal(stale.status, 409);
    assert.match((await stale.json()).error, /تغيّر المنتج/);
    assert.equal(fixture.rows.products[0].name, "Newer");
    assert.equal(fixture.rows.menaProductChangeProposals[0].status, "proposed");
    assert.equal(
      fixture.rows.productExtractionSuggestions[0].status,
      "update_proposed",
    );
    assert.equal(fixture.inserted.length, 0);
    const rejected = await post(endpoint, { decision: "rejected" });
    assert.equal(rejected.status, 200);
    assert.equal(fixture.rows.products[0].name, "Newer");
    assert.equal(fixture.rows.menaProductChangeProposals[0].status, "rejected");
  });
});

test("a current proposal applies and records its reviewed values", async () => {
  await withRoutes(async (url) => {
    const oldVerifiedAt = new Date("2026-12-02T04:12:05.000Z");
    fixture.rows.menaProductChangeProposals = [
      {
        id: "proposal",
        workspaceId: "ws",
        status: "proposed",
        productId: "product",
        suggestionId: "suggestion",
        diff: { name: { before: "Original", after: "Suggested" } },
      },
    ];
    fixture.rows.products = [
      {
        id: "product",
        workspaceId: "ws",
        name: "Original",
        status: "active",
        verifiedAt: oldVerifiedAt,
      },
    ];
    fixture.rows.productExtractionSuggestions = [
      { id: "suggestion", workspaceId: "ws", status: "update_proposed" },
    ];
    const response = await post(
      `${url}/social/products/change-proposals/proposal/decide`,
      { decision: "accepted" },
    );
    assert.equal(response.status, 200);
    assert.equal(fixture.rows.products[0].name, "Suggested");
    assert.ok(fixture.rows.products[0].verifiedAt instanceof Date);
    assert.ok(
      fixture.rows.products[0].verifiedAt.getTime() > oldVerifiedAt.getTime(),
    );
    assert.equal(fixture.rows.menaProductChangeProposals[0].status, "accepted");
    const changes = fixture.inserted.find(
      (entry) => entry.table === "menaProductChanges",
    ).value;
    assert.equal(changes[0].beforeValue, "Original");
    assert.equal(changes[0].afterValue, "Suggested");
  });
});

test("accepting a proposal on a draft product does not stamp verifiedAt", async () => {
  await withRoutes(async (url) => {
    fixture.rows.menaProductChangeProposals = [
      {
        id: "proposal-draft",
        workspaceId: "ws",
        status: "proposed",
        productId: "product-draft",
        suggestionId: "suggestion-draft",
        diff: { name: { before: "Draft", after: "Updated Draft" } },
      },
    ];
    fixture.rows.products = [
      {
        id: "product-draft",
        workspaceId: "ws",
        name: "Draft",
        status: "draft",
        verifiedAt: null,
      },
    ];
    fixture.rows.productExtractionSuggestions = [
      { id: "suggestion-draft", workspaceId: "ws", status: "update_proposed" },
    ];
    const response = await post(
      `${url}/social/products/change-proposals/proposal-draft/decide`,
      { decision: "accepted" },
    );
    assert.equal(response.status, 200);
    assert.equal(fixture.rows.products[0].name, "Updated Draft");
    assert.equal(fixture.rows.products[0].verifiedAt, null);
  });
});

test("proposal pages are workspace-scoped and status-filtered beyond the first page", async () => {
  await withRoutes(async (url) => {
    fixture.rows.menaProductChangeProposals = [
      ...Array.from({ length: 55 }, (_, i) => ({
        id: `p${i}`,
        workspaceId: "ws",
        status: "proposed",
        productId: "product",
        suggestionId: "suggestion",
        diff: {},
        createdAt: new Date().toISOString(),
        decidedAt: null,
      })),
      {
        id: "accepted",
        workspaceId: "ws",
        status: "accepted",
        productId: "product",
        suggestionId: "suggestion",
        diff: {},
        createdAt: new Date().toISOString(),
        decidedAt: null,
      },
      {
        id: "foreign",
        workspaceId: "other",
        status: "proposed",
        productId: "product",
        suggestionId: "suggestion",
        diff: {},
        createdAt: new Date().toISOString(),
        decidedAt: null,
      },
    ];
    fixture.rows.products = [{ id: "product", workspaceId: "ws", name: "P" }];
    fixture.rows.productExtractionSuggestions = [
      {
        id: "suggestion",
        workspaceId: "ws",
        evidence: {},
        senderRole: "merchant",
      },
    ];
    const headers = { "x-workspace": "ws", "x-owner": "owner" };
    const get = async (query) => {
      const response = await fetch(
        `${url}/social/products/change-proposals?${query}`,
        { headers },
      );
      assert.equal(response.status, 200);
      return response.json();
    };
    const first = await get("status=proposed&limit=50&offset=0");
    assert.equal(first.proposals.length, 50);
    assert.equal(first.nextOffset, 50);
    const second = await get("status=proposed&limit=50&offset=50");
    assert.equal(second.proposals.length, 5);
    assert.equal(second.nextOffset, null);
    assert.ok(second.proposals.every((proposal) => proposal.id !== "foreign"));
    const accepted = await get("status=accepted&limit=50");
    assert.deepEqual(
      accepted.proposals.map((proposal) => proposal.id),
      ["accepted"],
    );
    const invalid = await fetch(
      `${url}/social/products/change-proposals?limit=101`,
      { headers },
    );
    assert.equal(invalid.status, 400);
  });
});

test("dismiss and restore preserve duplicate status and workspace boundaries", async () => {
  await withRoutes(async (url) => {
    const row = {
      id: "dup",
      workspaceId: "ws",
      status: "possible_duplicate",
      classification: "product",
      groupKey: "g",
      version: 1,
      productId: null,
      dismissedFromStatus: null,
    };
    fixture.rows.productExtractionSuggestions = [row];
    const endpoint = (action) =>
      `${url}/social/products/whatsapp-extractions/dup/${action}`;
    let result = await post(
      endpoint("dismiss"),
      {},
      { "x-workspace": "other" },
    );
    assert.equal(result.status, 404);
    result = await post(endpoint("dismiss"), {});
    assert.equal(result.status, 200);
    assert.equal(row.status, "dismissed");
    assert.equal(row.dismissedFromStatus, "possible_duplicate");
    result = await post(endpoint("restore"), {}, { "x-workspace": "other" });
    assert.equal(result.status, 404);
    result = await post(endpoint("restore"), {});
    assert.equal(result.status, 200);
    assert.equal(row.status, "possible_duplicate");
    assert.equal(row.dismissedFromStatus, null);
    result = await post(endpoint("dismiss"), {});
    assert.equal(result.status, 200);
    fixture.rows.productExtractionSuggestions.push({
      id: "newer",
      workspaceId: "ws",
      groupKey: "g",
      version: 2,
    });
    result = await post(endpoint("restore"), {});
    assert.equal(result.status, 409);
    assert.equal(row.status, "dismissed");
  });
});

test("source-specific review rejects blank and repeated message IDs", async () => {
  await withRoutes(async (url) => {
    for (const query of [
      "sourceMessageId=%20",
      "sourceMessageId=a&sourceMessageId=b",
    ]) {
      const response = await fetch(
        `${url}/social/products/whatsapp-extractions?${query}`,
        {
          headers: { "x-workspace": "ws", "x-owner": "owner" },
        },
      );
      assert.equal(response.status, 400);
      assert.deepEqual(fixture.lookups, []);
    }
  });
});

test("the list names the accepted bundle behind a suggestion so its card can split it", async () => {
  await withRoutes(async (url) => {
    fixture.rows.productExtractionSuggestions = [
      {
        id: "s1",
        workspaceId: "ws",
        status: "review",
        classification: "product",
        groupKey: "g1",
        version: 1,
        senderRole: "merchant",
        supplierId: null,
        matchedProductId: null,
        mediaState: null,
        extractedData: {},
        evidence: {},
        createdAt: new Date(),
      },
    ];
    fixture.rows.productExtractionSources = [
      {
        workspaceId: "ws",
        suggestionId: "s1",
        messageId: "m1",
        textBody: "عرض",
        caption: null,
        senderId: "sender",
        senderName: "متجر",
        groupId: "group",
        instanceName: "instance",
        groupName: null,
        messageTimestamp: new Date(),
        cover: null,
      },
      {
        workspaceId: "ws",
        suggestionId: "s1",
        messageId: "m2",
        textBody: null,
        caption: null,
        senderId: "sender",
        senderName: "متجر",
        groupId: "group",
        instanceName: "instance",
        groupName: null,
        messageTimestamp: new Date(),
        cover: null,
      },
    ];
    const headers = { "x-workspace": "ws", "x-owner": "owner" };
    const list = async () => {
      const response = await fetch(
        `${url}/social/products/whatsapp-extractions`,
        { headers },
      );
      assert.equal(response.status, 200);
      return response.json();
    };
    // No accepted bundle covers the group: nothing to split.
    fixture.bundle = null;
    let body = await list();
    assert.equal(body.suggestions[0].bundleId, null);
    assert.deepEqual(body.suggestions[0].bundleMemberIds, []);
    // An accepted bundle covers it: the card gets its identity and members.
    fixture.bundle = {
      bundleId: "bundle-1",
      memberIds: ["m1", "m2"],
      conflict: false,
    };
    body = await list();
    assert.equal(body.suggestions[0].bundleId, "bundle-1");
    assert.deepEqual(body.suggestions[0].bundleMemberIds, ["m1", "m2"]);
    assert.ok(fixture.lookups.some((l) => l.w === "ws" && l.id === "m1"));
  });
});

test("manual queue API validates inputs and reports group conflicts", async () => {
  await withRoutes(async (url) => {
    let response = await post(`${url}/social/products/extract-whatsapp`, {
      messageId: " ",
    });
    assert.equal(response.status, 400);
    assert.equal(fixture.queue.length, 0);
    response = await post(`${url}/social/products/extract-whatsapp`, {
      messageId: " msg ",
    });
    assert.equal(response.status, 202);
    assert.deepEqual(fixture.queue, [{ w: "ws", id: "msg" }]);
    response = await post(`${url}/social/products/extract-whatsapp`, {
      messageIds: [" a ", "a", "b"],
    });
    assert.equal(response.status, 202);
    assert.deepEqual(fixture.queue.at(-1), { w: "ws", id: ["a", "b"] });
    assert.deepEqual((await response.json()).groupSourceMessageIds, ["a"]);
    for (const invalid of [
      { messageIds: [] },
      { messageIds: [" "] },
      { messageIds: ["a"], messageId: "a" },
      { messageIds: Array(201).fill("a") },
    ]) {
      const before = fixture.queue.length;
      response = await post(`${url}/social/products/extract-whatsapp`, invalid);
      assert.equal(response.status, 400);
      assert.equal(fixture.queue.length, before);
    }
    for (const code of [
      "WHATSAPP_PRODUCT_GROUP_TOO_LARGE",
      "WHATSAPP_CONTENT_ASSOCIATION_ALBUM_CONFLICT",
      "WHATSAPP_ASSOCIATED_MESSAGE_UNAVAILABLE",
    ]) {
      fixture.queueError = code;
      response = await post(`${url}/social/products/extract-whatsapp`, {
        messageId: "msg",
      });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).code, code);
    }
    response = await post(
      `${url}/social/products/extract-whatsapp`,
      { messageId: "msg" },
      { "x-owner": "" },
    );
    assert.equal(response.status, 401);
    const count = fixture.queue.length;
    response = await post(
      `${url}/social/products/extract-whatsapp`,
      { messageId: "msg" },
      { "x-writer": "" },
    );
    assert.equal(response.status, 403);
    assert.equal(
      fixture.queue.length,
      count,
      "read-only workspace roles must not spend AI quota",
    );
  });
});

test("reprocess API uses current confirmed members, scopes reads and rejects active or divergent groups", async () => {
  await withRoutes(async (url) => {
    fixture.rows.productExtractionSuggestions = [
      { id: "suggestion", workspaceId: "ws", groupKey: null },
    ];
    fixture.rows.productExtractionSources = [
      { workspaceId: "ws", suggestionId: "suggestion", messageId: "caption" },
      {
        workspaceId: "other",
        suggestionId: "suggestion",
        messageId: "foreign",
      },
    ];
    fixture.bundle = { memberIds: ["caption", "new-photo"], conflict: false };
    let response = await post(
      `${url}/social/products/whatsapp-extractions/suggestion/reprocess`,
      {},
    );
    assert.equal(response.status, 202);
    assert.deepEqual(fixture.requests, [
      { w: "ws", ids: ["caption", "new-photo"] },
    ]);
    assert.deepEqual(fixture.lookups, [{ w: "ws", id: "caption" }]);
    fixture.requests = [];
    response = await post(
      `${url}/social/products/whatsapp-extractions/suggestion/reprocess`,
      {},
      { "x-workspace": "other" },
    );
    assert.equal(response.status, 404);
    assert.equal(fixture.requests.length, 0);
    fixture.bundle.conflict = true;
    response = await post(
      `${url}/social/products/whatsapp-extractions/suggestion/reprocess`,
      {},
    );
    assert.equal(response.status, 409);
    assert.equal(fixture.requests.length, 0);
    fixture.bundle = { memberIds: ["new-photo"], conflict: false };
    response = await post(
      `${url}/social/products/whatsapp-extractions/suggestion/reprocess`,
      {},
    );
    assert.equal(response.status, 409);
    assert.equal(fixture.requests.length, 0);
    fixture.bundle = {
      memberIds: ["caption", ...Array.from({ length: 50 }, (_, i) => `m${i}`)],
      conflict: false,
    };
    response = await post(
      `${url}/social/products/whatsapp-extractions/suggestion/reprocess`,
      {},
    );
    assert.equal(response.status, 422);
    assert.equal(
      (await response.json()).code,
      "WHATSAPP_PRODUCT_GROUP_TOO_LARGE",
    );
    fixture.bundle = { memberIds: ["caption", "new-photo"], conflict: false };
    fixture.requestResult = {
      reopened: 0,
      deferred: 0,
      created: 0,
      rulesetVersion: "v2",
    };
    response = await post(
      `${url}/social/products/whatsapp-extractions/suggestion/reprocess`,
      {},
    );
    assert.equal(response.status, 409);
    assert.equal(
      (await response.json()).code,
      "WHATSAPP_REPROCESS_NO_ELIGIBLE_SOURCES",
    );
    fixture.requestResult.activeStatus = "waiting_media";
    response = await post(
      `${url}/social/products/whatsapp-extractions/suggestion/reprocess`,
      {},
    );
    assert.equal(response.status, 409);
    assert.equal((await response.json()).status, "waiting_media");
    fixture.requests = [];
    fixture.rows.whatsappProductExtractionJobs = [
      { workspaceId: "ws", messageId: "new-photo", status: "processing" },
    ];
    response = await post(
      `${url}/social/products/whatsapp-extractions/suggestion/reprocess`,
      {},
    );
    assert.equal(response.status, 409);
    assert.equal(fixture.requests.length, 0);
    assert.equal(
      (await response.json()).code,
      "WHATSAPP_REPROCESS_ALREADY_ACTIVE",
    );
    response = await post(
      `${url}/social/products/whatsapp-extractions/suggestion/reprocess`,
      {},
      { "x-writer": "" },
    );
    assert.equal(response.status, 403);
  });
});

test("draft approval preserves legacy sources and supports explicit authorized media selection", async () => {
  await withRoutes(async (url) => {
    const suggestion = () => ({
      id: "s",
      workspaceId: "ws",
      status: "review",
      classification: "product",
      extractedData: {
        name: "name",
        price: "10",
        currency: "YER",
        priceStatus: "ambiguous",
        rawPriceText: "about 10",
      },
    });
    const endpoint = `${url}/social/products/whatsapp-extractions/s/create-draft`;
    const product = {
      name: "name",
      price: "10",
      currency: "YER",
      status: "draft",
      availability: "unknown",
      mediaUrls: ["upload", "source-b"],
    };
    fixture.sources = ["source-a", "source-b"];
    fixture.uploads = ["upload"];
    fixture.rows.productExtractionSuggestions = [suggestion()];
    let response = await post(endpoint, { product });
    assert.equal(response.status, 201);
    let result = (await response.json()).product;
    assert.deepEqual(result.mediaUrls, ["source-a", "source-b"]);
    assert.equal(result.priceStatus, "ambiguous");
    assert.equal(fixture.sourceInput.transaction, fixture.db);

    fixture.rows.productExtractionSuggestions = [suggestion()];
    response = await post(endpoint, {
      product: { ...product, price: "15" },
      useProvidedMedia: true,
    });
    assert.equal(response.status, 201);
    result = (await response.json()).product;
    assert.deepEqual(result.mediaUrls, ["upload", "source-b"]);
    assert.equal(result.priceStatus, null);
    assert.equal(result.rawPriceText, null);
    assert.deepEqual(fixture.sourceInput.candidateMediaIds, [
      "upload",
      "source-b",
    ]);

    fixture.rows.productExtractionSuggestions = [suggestion()];
    response = await post(endpoint, {
      product: { ...product, mediaUrls: [] },
      useProvidedMedia: true,
    });
    assert.equal(response.status, 201);
    assert.deepEqual((await response.json()).product.mediaUrls, []);
    fixture.rows.productExtractionSuggestions = [suggestion()];
    const before = fixture.inserted.length;
    response = await post(endpoint, {
      product: { ...product, mediaUrls: ["foreign-source"] },
      useProvidedMedia: true,
    });
    assert.equal(response.status, 422);
    assert.equal(fixture.inserted.length, before);
    response = await post(endpoint, {
      product: { ...product, mediaUrls: ["forged-upload"] },
      useProvidedMedia: true,
    });
    assert.equal(response.status, 422);
    assert.equal(fixture.inserted.length, before);

    fixture.rows.productExtractionSuggestions = [
      {
        ...suggestion(),
        extractedData: {
          name: "name",
          price: "2500",
          currency: null,
          priceStatus: "unquoted",
          rawPriceText: "2500",
        },
      },
    ];
    response = await post(endpoint, {});
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /عملة/);
    assert.equal(fixture.inserted.length, before);
    const afterPriceDraft = fixture.inserted.length;

    // A merchant must be told that this card was superseded while it was open.
    fixture.rows.productExtractionSuggestions = [
      { ...suggestion(), status: "superseded" },
    ];
    response = await post(endpoint, { product });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /تغيّر الاقتراح/);
    assert.equal(fixture.inserted.length, afterPriceDraft);

    // A successful approval remains idempotent even if storage becomes unavailable.
    fixture.rows.productExtractionSuggestions = [
      { ...suggestion(), status: "draft_created", productId: "existing" },
    ];
    fixture.rows.products = [{ id: "existing", workspaceId: "ws" }];
    fixture.uploadError = true;
    response = await post(endpoint, { product, useProvidedMedia: true });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).product.id, "existing");
    assert.equal(fixture.inserted.length, afterPriceDraft);
  });
});

test("an advertisement with sizes creates one draft per chosen size", async () => {
  await withRoutes(async (url) => {
    const suggestion = () => ({
      id: "s",
      workspaceId: "ws",
      status: "review",
      classification: "product",
      senderRole: "merchant",
      extractedData: {
        name: "دواليب تخزين ملابس الاطفال",
        price: null,
        currency: "YER",
        priceStatus: "ambiguous",
        variants: [
          {
            label: "6 فتحات",
            price: "9000",
            rawPriceText: "9000",
            quote: "ابو 6 خانات ب 9000 رياال",
          },
          {
            label: "8 فتحات",
            price: "10500",
            rawPriceText: "10500",
            quote: "ابو 8 خانات 10500 ريال",
          },
        ],
      },
    });
    const endpoint = `${url}/social/products/whatsapp-extractions/s/create-draft`;
    fixture.sources = ["source-a"];
    fixture.rows.productExtractionSuggestions = [suggestion()];

    // No size named: the server asks which one instead of picking a price.
    let response = await post(endpoint, {});
    assert.equal(response.status, 409);
    let body = await response.json();
    assert.equal(body.code, "VARIANT_REQUIRED");
    assert.deepEqual(body.variants, [
      { label: "6 فتحات", price: "9000" },
      { label: "8 فتحات", price: "10500" },
    ]);
    assert.equal(fixture.inserted.length, 0);

    // A size the advertisement does not list, and a list that is not labels.
    response = await post(endpoint, { variants: ["10 فتحات"] });
    assert.equal(response.status, 422);
    response = await post(endpoint, { variants: [7] });
    assert.equal(response.status, 400);
    assert.equal(fixture.inserted.length, 0);

    // Both sizes in one transaction: each with its own price, both drafts.
    response = await post(endpoint, { variants: ["8 فتحات", "6 فتحات"] });
    assert.equal(response.status, 201);
    body = await response.json();
    assert.deepEqual(
      body.products.map((product) => [
        product.name,
        product.price,
        product.currency,
        product.priceStatus,
        product.rawPriceText,
        product.status,
        product.verifiedAt,
      ]),
      [
        [
          "دواليب تخزين ملابس الاطفال — 8 فتحات",
          "10500",
          "YER",
          "confirmed",
          "10500",
          "draft",
          null,
        ],
        [
          "دواليب تخزين ملابس الاطفال — 6 فتحات",
          "9000",
          "YER",
          "confirmed",
          "9000",
          "draft",
          null,
        ],
      ],
    );
    assert.equal(body.product.id, body.products[0].id);
    assert.deepEqual(
      body.products.map((product) => product.mediaUrls),
      [["source-a"], ["source-a"]],
    );
    const suggestionRow = fixture.rows.productExtractionSuggestions[0];
    assert.equal(suggestionRow.status, "draft_created");
    assert.equal(suggestionRow.productId, body.products[0].id);
    assert.deepEqual(
      suggestionRow.extractedData.createdProductIds,
      body.products.map((product) => product.id),
    );

    // A repeat returns the sizes already created, in the order they were made.
    fixture.rows.products = body.products.map((product) => ({
      ...product,
      workspaceId: "ws",
    }));
    const inserted = fixture.inserted.length;
    response = await post(endpoint, { variants: ["6 فتحات"] });
    assert.equal(response.status, 201);
    assert.deepEqual(
      (await response.json()).products.map((product) => product.id),
      body.products.map((product) => product.id),
    );
    assert.equal(fixture.inserted.length, inserted);

    // A size without a confirmed currency needs the merchant's answer, for every
    // size, before anything is written.
    fixture.rows.productExtractionSuggestions = [
      {
        ...suggestion(),
        extractedData: { ...suggestion().extractedData, currency: null },
      },
    ];
    response = await post(endpoint, { variants: ["6 فتحات", "8 فتحات"] });
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /عملة/);
    assert.equal(fixture.inserted.length, inserted);
  });
});

test("a sealed album is explained as a deadline, not as an incomplete reading", async () => {
  await withRoutes(async (url) => {
    const base = {
      workspaceId: "ws",
      status: "review",
      classification: "product",
      senderRole: "customer",
      aiModel: "test",
      itemIndex: 1,
      version: 1,
      mediaState: "partial",
      sources: [],
    };
    const data = (album_completion, vision) => ({
      name: "ساعة",
      description: "وصف",
      price: "10",
      currency: "YER",
      availability: "in_stock",
      sku: null,
      aliases: [],
      album_completion,
      ...(vision ? { vision_images: vision } : {}),
    });
    fixture.rows.productExtractionSuggestions = [
      {
        ...base,
        id: "sealed",
        groupKey: "g-sealed",
        extractedData: data("sealed_partial", { sent: 5, stored: 3, used: 3 }),
      },
      {
        ...base,
        id: "whole",
        groupKey: "g-whole",
        mediaState: "included",
        extractedData: data("complete", { sent: 4, stored: 4, used: 4 }),
      },
      // A row written before album completion existed must not invent a verdict.
      {
        ...base,
        id: "legacy",
        groupKey: "g-legacy",
        extractedData: data(undefined),
      },
    ];
    const response = await fetch(
      `${url}/social/products/whatsapp-extractions`,
      {
        headers: { "x-workspace": "ws", "x-owner": "owner" },
      },
    );
    assert.equal(response.status, 200, JSON.stringify(fixture.errors));
    const body = await response.json();
    const byId = Object.fromEntries(
      body.suggestions.map((row) => [row.id, row]),
    );

    assert.equal(byId.sealed.albumCompletion, "sealed_partial");
    // The counts come from the stored vision row, so the sentence reports what
    // actually arrived rather than a number the card guessed.
    assert.match(byId.sealed.albumCompletionMessage, /3/);
    assert.match(byId.sealed.albumCompletionMessage, /5/);
    assert.match(byId.sealed.albumCompletionMessage, /مهلة الانتظار/);
    // The generic photo sentence stays separate: one talks about arrival, the
    // other about whether the model read what arrived.
    assert.notEqual(
      byId.sealed.albumCompletionMessage,
      byId.sealed.mediaStateMessage,
    );
    // `partial` even though every stored photo was read — the point is that 2
    // declared photos never arrived, and the card already knows it.
    assert.equal(byId.sealed.mediaState, "partial");

    assert.equal(byId.whole.albumCompletion, "complete");
    // A whole album has no warning to give the merchant.
    assert.equal(byId.whole.albumCompletionMessage, null);

    assert.equal(byId.legacy.albumCompletion, null);
    assert.equal(byId.legacy.albumCompletionMessage, null);
  });
});

test(
  "approval HTTP with PostgreSQL uses scoped sources, stored uploads and price constraints",
  pgTestOptions({ timeout: 30000 }),
  async () => {
    const schemaName = `approval_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${schemaName}` }),
    );
    const temp = await mkdtemp(path.join(here, ".approval-pg-test-"));
    const oldUrl = process.env.SUPABASE_URL,
      oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      // Replay the real supabase/migrations/ chain rather than a hand-built subset,
      // so every NOT NULL, foreign key, CHECK and trigger is enforced.
      await applyMigrationsToSchema(admin, schemaName);
      const bundle = await build({
        entryPoints: [path.resolve("lib/db/src/schema/index.ts")],
        bundle: true,
        packages: "external",
        platform: "node",
        format: "esm",
        write: false,
        logLevel: "silent",
      });
      const schemaFile = path.join(temp, "schema.mjs");
      await writeFile(schemaFile, bundle.outputFiles[0].contents);
      const schema = await import(pathToFileURL(schemaFile).href);
      await pool
        .query(
          `
      INSERT INTO mena_workspaces (id, name, created_by) VALUES ('ws', 'Test WS', 'owner'), ('other', 'Other WS', 'other-owner');
      INSERT INTO mena_whatsapp_connections (owner_id, workspace_id, instance_name) VALUES ('owner', 'ws', 'i'), ('other-owner', 'other', 'i');
      INSERT INTO mena_whatsapp_groups (id, workspace_id, owner_id, instance_name, name) VALUES ('g-ws', 'ws', 'owner', 'i', 'Group'), ('g-other', 'other', 'other-owner', 'i', 'Other Group');
      INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_timestamp, created_at) VALUES
        ('m1','owner','ws','i','g-ws','g@g.us','r1','image',now(),now()),
        ('m2','other-owner','other','i','g-other','g@g.us','r2','image',now(),now());
      INSERT INTO mena_whatsapp_message_media (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_id, media_index, media_type, storage_key, storage_path, download_status, created_at) VALUES
        ('source-a','owner','ws','i','g-ws','g@g.us','m1',0,'image','k/source-a','p/source-a','stored',now()),
        ('source-b','owner','ws','i','g-ws','g@g.us','m1',1,'image','k/source-b','p/source-b','stored',now()),
        ('foreign','other-owner','other','i','g-other','g@g.us','m2',0,'image','k/foreign','p/foreign','stored',now()),
        ('pending','owner','ws','i','g-ws','g@g.us','m1',2,'image','k/pending','p/pending','pending',now());
      INSERT INTO mena_product_extraction_suggestions (id, owner_id, workspace_id, source_key, group_key, ai_model, status, classification, extracted_data, sender_role) VALUES
        ('s1','owner','ws','sk1','gk1','test-model','review','product','{"name":"Watch","price":"10","currency":"YER","priceStatus":"confirmed","rawPriceText":"10 YER"}','merchant'),
        ('s2','owner','ws','sk2','gk2','test-model','review','product','{"name":"Watch","price":"10","currency":"YER"}','merchant'),
        ('s3','owner','ws','sk3','gk3','test-model','review','product','{"name":"Watch","price":"2500","currency":null}','merchant'),
        ('s4','owner','ws','sk4','gk4','test-model','review','product','{"name":"Watch","price":"10","currency":"YER"}','merchant'),
        ('s5','owner','ws','sk5','gk5','test-model','review','product','{"name":"Watch","price":"10","currency":"YER"}','merchant'),
        ('s6','owner','ws','sk6','gk6','test-model','possible_duplicate','product','{"name":"Watch","price":"10","currency":"YER"}','merchant'),
        ('s1-other','other-owner','other','sk-other','gk-other','test-model','review','product','{"name":"Other","price":"10","currency":"YER"}','merchant');
      INSERT INTO mena_product_extraction_sources (workspace_id, suggestion_id, message_id) VALUES
      ('ws','s1','m1'),('ws','s2','m1'),('ws','s3','m1'),('ws','s4','m1'),('ws','s5','m1'),('other','s1-other','m2');`,
        )
        .catch(async (error) => {
          if (
            /mena_product_extraction_sources/.test(error.message) &&
            /foreign key/.test(error.message)
          ) {
            throw error;
          }
          throw error;
        });
      const uploaded = `product-media-image-${workspaceMediaKey("ws")}-${randomUUID()}-jpg`;
      const file = path.join(temp, productMediaStoragePath(uploaded));
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "stored test object");
      const body = {
        name: "Watch",
        price: "15",
        currency: "YER",
        availability: "unknown",
        status: "draft",
        mediaUrls: [uploaded, "source-b"],
      };
      await withRoutes(
        async (url) => {
          const endpoint = (id) =>
            `${url}/social/products/whatsapp-extractions/${id}/create-draft`;
          await pool.query(`UPDATE mena_product_extraction_suggestions SET
        extracted_data = '{"name":"Watch","price":"10","currency":"YER","priceStatus":"confirmed","availability":"in_stock","vision_images":{"sent":6,"stored":6,"used":4,"folded":2}}'::jsonb,
        evidence = '{"availability":"غير متوفرة"}'::jsonb, media_state='included', prompt_version='v6'
        WHERE id='s5';
        INSERT INTO mena_whatsapp_product_extraction_jobs (id, owner_id, workspace_id, message_id, status, stage, attempts, reason_code, last_error)
        VALUES ('metrics-job','owner','ws','m1','failed','extraction',5,'FAILED_MODEL_RESPONSE','PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE'),
          ('metrics-other','other-owner','other','m2','failed','extraction',5,'FAILED_MODEL_RESPONSE','PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE');`);
          const metrics = await fetch(
            `${url}/social/products/extraction-metrics`,
            { headers: { "x-workspace": "ws", "x-owner": "owner" } },
          );
          assert.equal(metrics.status, 200);
          assert.equal((await metrics.json()).sharedSourceEvidenceFailures, 1);
          const listing = await fetch(
            `${url}/social/products/whatsapp-extractions`,
            { headers: { "x-workspace": "ws", "x-owner": "owner" } },
          );
          assert.equal(listing.status, 200);
          const review = (await listing.json()).suggestions.find(
            (item) => item.id === "s5",
          );
          assert.equal(review.extractedData.availability, null);
          assert.equal(review.mediaState, "partial");
          assert.ok(
            review.reviewReasons.some(
              (reason) => reason.code === "vision_unverified",
            ),
          );
          assert.equal(review.canQuickApprove, false);
          let response = await post(endpoint("s1"), {
            product: { ...body, mediaUrls: ["foreign"] },
            useProvidedMedia: true,
          });
          assert.equal(response.status, 422);
          response = await post(endpoint("s1"), {
            product: { ...body, mediaUrls: ["pending"] },
            useProvidedMedia: true,
          });
          assert.equal(response.status, 422);
          response = await post(endpoint("s1"), {
            product: {
              ...body,
              mediaUrls: [
                `product-media-image-${workspaceMediaKey("ws")}-${randomUUID()}-jpg`,
              ],
            },
            useProvidedMedia: true,
          });
          assert.equal(response.status, 422);
          assert.equal(
            (await pool.query("SELECT count(*)::int AS n FROM mena_products"))
              .rows[0].n,
            0,
          );
          response = await post(endpoint("s1"), {
            product: body,
            useProvidedMedia: true,
          });
          assert.equal(response.status, 201);
          const first = (await response.json()).product;
          assert.deepEqual(first.mediaUrls, [uploaded, "source-b"]);
          assert.equal(first.priceStatus, null);
          assert.equal(first.rawPriceText, null);
          response = await post(endpoint("s1"), {
            product: body,
            useProvidedMedia: true,
          });
          assert.equal(response.status, 201);
          assert.equal((await response.json()).product.id, first.id);
          response = await post(endpoint("s2"), { product: body });
          assert.equal(response.status, 201);
          assert.deepEqual((await response.json()).product.mediaUrls, [
            "source-a",
            "source-b",
          ]);
          response = await post(endpoint("s3"), {});
          assert.equal(response.status, 422);
          assert.match((await response.json()).error, /عملة/);
          const rows = (
            await pool.query("SELECT id, price, currency FROM mena_products")
          ).rows;
          assert.equal(rows.length, 2);
          assert.ok(
            rows.every(
              (row) => row.price === "15.00" && row.currency === "YER",
            ),
          );
          response = await post(
            endpoint("s3"),
            { product: body, useProvidedMedia: true },
            { "x-workspace": "other" },
          );
          assert.equal(response.status, 404);
          // Concurrent approvals of one suggestion serialize on its row and return
          // the same product, rather than creating duplicate catalog rows.
          const pair = await Promise.all([
            post(endpoint("s4"), { product: body, useProvidedMedia: true }),
            post(endpoint("s4"), { product: body, useProvidedMedia: true }),
          ]);
          assert.deepEqual(
            pair.map((item) => item.status),
            [201, 201],
          );
          const pairProducts = await Promise.all(
            pair.map(async (item) => (await item.json()).product),
          );
          assert.equal(pairProducts[0].id, pairProducts[1].id);
          assert.equal(
            (await pool.query("SELECT count(*)::int AS n FROM mena_products"))
              .rows[0].n,
            3,
          );

          // Dismissal and recovery preserve the duplicate safeguard and workspace scope.
          response = await post(
            `${url}/social/products/whatsapp-extractions/s6/dismiss`,
            {},
            { "x-workspace": "other" },
          );
          assert.equal(response.status, 404);
          response = await post(
            `${url}/social/products/whatsapp-extractions/s6/dismiss`,
            {},
          );
          assert.equal(response.status, 200);
          assert.deepEqual(
            (
              await pool.query(
                "SELECT status, dismissed_from_status FROM mena_product_extraction_suggestions WHERE id = 's6'",
              )
            ).rows[0],
            {
              status: "dismissed",
              dismissed_from_status: "possible_duplicate",
            },
          );
          response = await post(
            `${url}/social/products/whatsapp-extractions/s6/restore`,
            {},
          );
          assert.equal(response.status, 200);
          assert.deepEqual(
            (
              await pool.query(
                "SELECT status, dismissed_from_status FROM mena_product_extraction_suggestions WHERE id = 's6'",
              )
            ).rows[0],
            { status: "possible_duplicate", dismissed_from_status: null },
          );
          response = await post(endpoint("s6"), {
            product: body,
            useProvidedMedia: true,
          });
          assert.notEqual(
            response.status,
            201,
            "restored duplicate still requires an override reason",
          );

          await pool.query(`CREATE FUNCTION fail_suggestion_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated suggestion persistence failure'; END $$;
        CREATE TRIGGER fail_suggestion_update BEFORE UPDATE ON mena_product_extraction_suggestions FOR EACH ROW EXECUTE FUNCTION fail_suggestion_update()`);
          response = await post(endpoint("s5"), {
            product: body,
            useProvidedMedia: true,
          });
          assert.equal(response.status, 500);
          assert.match(
            String(fixture.errors.at(-1)?.cause?.message),
            /simulated suggestion persistence failure/,
          );
          const afterFailure = (
            await pool.query(
              "SELECT status, product_id FROM mena_product_extraction_suggestions WHERE id = 's5'",
            )
          ).rows[0];
          assert.deepEqual(afterFailure, {
            status: "review",
            product_id: null,
          });
          assert.equal(
            (await pool.query("SELECT count(*)::int AS n FROM mena_products"))
              .rows[0].n,
            3,
          );
        },
        {
          db: drizzle(pool),
          tables: schema,
          storageRoot: temp,
          realDatabase: true,
        },
      );
    } finally {
      if (oldUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = oldUrl;
      if (oldKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = oldKey;
      await pool.end();
      await admin.query(`DROP SCHEMA "${schemaName}" CASCADE`);
      await admin.end();
      await rm(temp, { recursive: true, force: true });
    }
  },
);

test("multi-size draft creation validates the full requested media union and never bleeds unauthorized photos", async () => {
  await withRoutes(async (url) => {
    fixture.sources = ["source-a", "source-b"];
    fixture.uploads = ["upload-1"];
    fixture.rows.productExtractionSuggestions = [
      {
        id: "s",
        workspaceId: "ws",
        status: "review",
        classification: "product",
        senderRole: "merchant",
        extractedData: {
          name: "خزانة ملابس",
          price: null,
          currency: "YER",
          priceStatus: "ambiguous",
          variants: [
            {
              label: "6 فتحات",
              price: "9000",
              rawPriceText: "9000",
              quote: "6 خانات ب9000",
            },
            {
              label: "8 فتحات",
              price: "10500",
              rawPriceText: "10500",
              quote: "8 خانات ب10500",
            },
          ],
        },
      },
    ];
    const endpoint = `${url}/social/products/whatsapp-extractions/s/create-draft`;
    const baseProduct = {
      name: "خزانة ملابس",
      price: "9000",
      currency: "YER",
      status: "draft",
      availability: "in_stock",
    };

    // Any foreign media ID in an explicit selection rejects the whole batch atomically.
    let response = await post(endpoint, {
      variants: ["6 فتحات", "8 فتحات"],
      useProvidedMedia: true,
      product: { ...baseProduct, mediaUrls: ["source-a", "foreign-photo"] },
    });
    assert.notEqual(response.status, 201);
    assert.equal(
      fixture.inserted.length,
      0,
      "no size draft may be created when media validation fails",
    );
    assert.deepEqual(
      fixture.sourceInput.candidateMediaIds,
      ["source-a", "foreign-photo"],
      "share-lock lookup receives the full union of requested media",
    );

    // Valid mixed source + merchant-upload subset applies cleanly to every chosen size.
    response = await post(endpoint, {
      variants: ["8 فتحات", "6 فتحات"],
      useProvidedMedia: true,
      product: { ...baseProduct, mediaUrls: ["upload-1", "source-b"] },
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.products.length, 2);
    for (const product of body.products) {
      assert.deepEqual(product.mediaUrls, ["upload-1", "source-b"]);
    }
  });
});

test("legacy contradictions and image readings require the editor; unsafe stored variant prices cannot be selected", async () => {
  await withRoutes(async (url) => {
    const endpoint = `${url}/social/products/whatsapp-extractions/s/create-draft`;
    const base = {
      id: "s",
      workspaceId: "ws",
      status: "review",
      classification: "product",
      senderRole: "merchant",
      extractedData: {
        name: "حقيبة",
        price: "125",
        currency: "SAR",
        priceStatus: "confirmed",
        availability: "in_stock",
      },
      evidence: { availability: "غير متوفرة" },
    };
    fixture.rows.productExtractionSuggestions = [structuredClone(base)];
    let response = await post(endpoint, {});
    assert.equal(response.status, 422);
    assert.equal((await response.json()).code, "REVIEW_REQUIRED");
    assert.equal(fixture.inserted.length, 0);

    fixture.rows.productExtractionSuggestions = [
      {
        ...structuredClone(base),
        evidence: { availability: "متوفرة" },
        extractedData: { ...base.extractedData, vision_images: { used: 1 } },
      },
    ];
    response = await post(endpoint, {});
    assert.equal(response.status, 422);
    assert.equal((await response.json()).code, "REVIEW_REQUIRED");

    fixture.rows.productExtractionSuggestions = [
      {
        ...structuredClone(base),
        extractedData: {
          ...base.extractedData,
          availability: null,
          variants: [
            {
              label: "6 فتحات",
              price: "10500",
              quote: "8 فتحات بسعر 10500 ريال",
            },
            {
              label: "8 فتحات",
              price: "9000",
              quote: "6 فتحات بسعر 9000 ريال",
            },
          ],
        },
      },
    ];
    response = await post(endpoint, { variants: ["6 فتحات"] });
    assert.equal(response.status, 422);
    assert.equal(fixture.inserted.length, 0);
    response = await post(endpoint, {});
    assert.equal(response.status, 422);
    assert.equal((await response.json()).code, "VARIANT_UNVERIFIED");

    // A merchant can still explicitly correct the offer in the editor.
    response = await post(endpoint, {
      product: {
        name: "حقيبة",
        price: "9000",
        currency: "SAR",
        availability: "out_of_stock",
        mediaUrls: [],
      },
      useProvidedMedia: true,
    });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).product.availability, "out_of_stock");
  });
});
