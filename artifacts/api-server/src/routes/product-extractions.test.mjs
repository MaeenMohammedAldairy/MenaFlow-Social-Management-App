import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { workspaceMediaKey, productMediaStoragePath } from "../lib/product-utils.ts";
import { applyMigrationsToSchema, pgConnectionOptions, pgTestOptions } from "../lib/test-support/pg-test-harness.mjs";
import { build } from "esbuild";
import express from "express";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Bundle the actual routes and isolate auth, DB and the queue. PostgreSQL
// transaction/worker tests separately exercise the real implementations.
const here = path.dirname(fileURLToPath(import.meta.url));
const names = ["menaWhatsAppGroups", "menaWhatsAppMessageMedia", "menaInventoryMovements", "menaProductChanges", "menaProductChangeProposals", "menaProductExtractionEvents", "menaProductMatchCandidates", "menaWhatsAppMessages", "productExtractionSources", "productExtractionSuggestions", "products", "whatsappProductExtractionJobs", "workspaces"];
const tables = Object.fromEntries(names.map((name) => [name, new Proxy({ table: name }, { get: (target, key) => key === "table" ? target.table : (row) => row[key] })]));
const fixture = { tables, rows: {}, bundle: null, queue: [], requests: [], queueError: null };
const op = {
  eq: (field, value) => (row) => field(row) === (typeof value === "function" ? value(row) : value),
  ne: (field, value) => (row) => field(row) !== value,
  gt: (field, value) => (row) => field(row) > value,
  inArray: (field, values) => (row) => values.includes(field(row)),
  and: (...values) => (row) => values.filter(Boolean).every((item) => item(row)),
};
const sql = () => () => true;
class Query {
  from(table) { this.table = table.table; return this; }
  where(predicate) { this.predicate = predicate; return this; }
  limit(value) { this.max = value; return this; }
  for() { return this; }
  innerJoin() { throw new Error("fixture does not use grouped historical joins"); }
  then(resolve, reject) {
    const rows = (fixture.rows[this.table] ?? []).filter(this.predicate ?? (() => true));
    return Promise.resolve(rows.slice(0, this.max ?? rows.length)).then(resolve, reject);
  }
}
const mockedDb = {
  select: () => new Query(),
  transaction: async (callback) => callback(fixture.db),
  insert: (table) => ({ values: (value) => ({ returning: async () => {
    fixture.inserted.push({ table: table.table, value }); return [value];
  } }) }),
  update: (table) => ({ set: (value) => ({ where: async (predicate) => {
    for (const row of fixture.rows[table.table] ?? []) if (predicate(row)) Object.assign(row, value);
  } }) }),
};
const stubs = {
  "drizzle-orm": `const x=globalThis.__productRouteFixture.op; export const {and,eq,ne,gt,inArray,sql}=x; export const exists=()=>()=>true,isNotNull=()=>{},asc=()=>{},desc=()=>{},gte=()=>{},notInArray=()=>{};`,
  "@workspace/db": `const x=globalThis.__productRouteFixture; export const db=x.db; export const {${names.join(",")}}=x.tables;`,
  "meta-inbox-utils": `export const metaString=x=>typeof x==='string'?x.trim():'';`,
  "product-source-media": `export const resolveWhatsAppSourceMediaIds=async input=>{const x=globalThis.__productRouteFixture; x.sourceInput=input; return x.sources.filter(id=>!input.candidateMediaIds || input.candidateMediaIds.includes(id));};`,
  "product-review-media": `export const existingWorkspaceProductMediaIds=async()=>{const x=globalThis.__productRouteFixture;if(x.uploadError)throw Error("storage unavailable");return new Set(x.uploads);}; export const selectedReviewMedia=(ids,sources,uploads)=>ids.every(id=>sources.includes(id)||uploads.has(id))?[...new Set(ids)]:null;`,
  "owner-access": `export const requireOwnerId=(req,res)=>req.get('x-owner')?req.get('x-owner'):(res.status(401).json({error:'owner required'}),false); export const requestOwnerId=req=>req.get('x-owner');`,
  "workspace-context": `export const requestWorkspaceId=req=>req.get('x-workspace'); export const requireWorkspace=(req,res,next)=>req.get('x-workspace')?next():res.status(401).json({error:'workspace required'});`,
  "whatsapp-product-extraction": `const x=globalThis.__productRouteFixture; export const queueUnprocessedWhatsAppProductMessages=async(w,id,_intent,onGroups)=>{x.queue.push({w,id}); if(x.queueError)throw Error(x.queueError); onGroups?.([id[0]]); return 1;}; export const whatsappProductBundleMemberIds=async(w,id)=>{x.lookups.push({w,id}); return x.bundle;};`,
  "whatsapp-product-group": `const x=globalThis.__productRouteFixture; export const resolveProductGroup=async(w,id)=>{x.lookups.push({w,id}); return x.bundle;};`,
  "whatsapp-product-group-request": `const x=globalThis.__productRouteFixture; export const requestWhatsAppProductGroupReview=async(w,ids)=>{x.requests.push({w,ids}); return x.requestResult;};`,
  "whatsapp-product-group-reopen": `export const GROUP_REOPEN_MEMBER_LIMIT=50; export const ACTIVE_GROUP_REPROCESS_STATUSES=["pending","processing","waiting_media","waiting_association"];`,
  "extraction-quota-policy": `export const QUOTA_EXHAUSTED_REASON_PREFIX='quota'; export const estimateExtractionQuota=()=>null;`,
  "subscriptions": `export const getSubscriptionOverview=async()=>{throw Error('skip quota')};`,
  "product-utils": `export const normalizedProductName=x=>x;`,
  "product-intake-policy": `export const buildChangeDiff=()=>{};`,
  "product-intake-service": `export const recordExtractionEvent=async()=>{},recordProductChanges=async()=>{},requireProductWriter=(req,res,next)=>req.get('x-writer')?next():res.status(403).json({error:'writer required'});`,
  "product-extraction-reasons": `export const extractionReasonMessage=()=>{};`,
  "product-extraction-media-policy": `export const productExtractionMediaStateMessage=()=>{};`,
  "product-route-helpers": `export const mediaUrls=()=>{},mediaRequestOrigin=()=>{},productMediaUrl=()=>{},catalogProductResponse=async x=>x;`,
  "logger": `export const logger={warn(){},error(){},info(){}};`,
};

async function withRoutes(run, options = {}) {
  fixture.db = options.db ?? mockedDb; fixture.tables = options.tables ?? tables; fixture.storageRoot = options.storageRoot;
  const activeStubs = { ...stubs };
  if (options.realDatabase) {
    for (const key of ["drizzle-orm", "product-source-media", "product-review-media", "product-utils"]) delete activeStubs[key];
    activeStubs["whatsapp-media-storage"] = `export const hasMediaObject=async()=>{throw Error("remote storage not expected")}; export const resolveWhatsAppMediaStorageRoot=()=>globalThis.__productRouteFixture.storageRoot;`;
  }
  fixture.rows = {}; fixture.bundle = null; fixture.queue = []; fixture.requests = []; fixture.lookups = []; fixture.queueError = null; fixture.sources = []; fixture.uploads = []; fixture.inserted = []; fixture.sourceInput = null; fixture.uploadError = false; fixture.errors = [];
  fixture.requestResult = { reopened: 1, deferred: 0, created: 0, rulesetVersion: "v2" };
  fixture.op = { ...op, sql };
  globalThis.__productRouteFixture = fixture;
  const dir = await mkdtemp(path.join(here, ".product-route-test-"));
  let server;
  try {
    const output = path.join(dir, "route.mjs");
    const built = await build({ entryPoints: [path.join(here, "product-extractions.ts")], bundle: true, write: false, format: "esm", platform: "node", packages: "external", outfile: output, logLevel: "silent", plugins: [{ name: "stubs", setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        const base = path.basename(args.path).replace(/\.ts$/, "");
        const key = activeStubs[args.path] ? args.path : activeStubs[base] ? base : null;
        return key ? { path: key, namespace: "stub" } : null;
      });
      builder.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({ contents: activeStubs[args.path], loader: "js" }));
    } }] });
    await writeFile(output, built.outputFiles[0].contents);
    const app = express(); app.use(express.json()); app.use("/api", (await import(pathToFileURL(output).href)).default);
    app.use((error, _req, res, _next) => { fixture.errors.push(error); res.status(500).json({ error: "internal error" }); });
    server = app.listen(0, "127.0.0.1"); await new Promise((resolve) => {server.once("listening", resolve)});
    const url = `http://127.0.0.1:${server.address().port}/api`;
    await run(url);
  } finally {
    if (server) await new Promise((resolve) => {server.close(resolve)});
    delete globalThis.__productRouteFixture;
    await rm(dir, { recursive: true, force: true });
  }
}
const post = (url, body, headers = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-workspace": "ws", "x-owner": "owner", "x-writer": "yes", ...headers }, body: JSON.stringify(body) });

test("source-specific review rejects blank and repeated message IDs", async () => {
  await withRoutes(async (url) => {
    for (const query of ["sourceMessageId=%20", "sourceMessageId=a&sourceMessageId=b"]) {
      const response = await fetch(`${url}/social/products/whatsapp-extractions?${query}`, {
        headers: { "x-workspace": "ws", "x-owner": "owner" },
      });
      assert.equal(response.status, 400);
      assert.deepEqual(fixture.lookups, []);
    }
  });
});

test("manual queue API validates inputs and reports group conflicts", async () => {
  await withRoutes(async (url) => {
    let response = await post(`${url}/social/products/extract-whatsapp`, { messageId: " " });
    assert.equal(response.status, 400); assert.equal(fixture.queue.length, 0);
    response = await post(`${url}/social/products/extract-whatsapp`, { messageId: " msg " });
    assert.equal(response.status, 202); assert.deepEqual(fixture.queue, [{ w: "ws", id: "msg" }]);
    response = await post(`${url}/social/products/extract-whatsapp`, { messageIds: [" a ", "a", "b"] });
    assert.equal(response.status, 202);
    assert.deepEqual(fixture.queue.at(-1), { w: "ws", id: ["a", "b"] });
    assert.deepEqual((await response.json()).groupSourceMessageIds, ["a"]);
    for (const invalid of [{ messageIds: [] }, { messageIds: [" "] }, { messageIds: ["a"], messageId: "a" }, { messageIds: Array(201).fill("a") }]) {
      const before = fixture.queue.length;
      response = await post(`${url}/social/products/extract-whatsapp`, invalid);
      assert.equal(response.status, 400);
      assert.equal(fixture.queue.length, before);
    }
    for (const code of ["WHATSAPP_PRODUCT_GROUP_TOO_LARGE", "WHATSAPP_CONTENT_ASSOCIATION_ALBUM_CONFLICT", "WHATSAPP_ASSOCIATED_MESSAGE_UNAVAILABLE"]) {
      fixture.queueError = code;
      response = await post(`${url}/social/products/extract-whatsapp`, { messageId: "msg" });
      assert.equal(response.status, 409); assert.equal((await response.json()).code, code);
    }
    response = await post(`${url}/social/products/extract-whatsapp`, { messageId: "msg" }, { "x-owner": "" });
    assert.equal(response.status, 401);
    const count = fixture.queue.length;
    response = await post(`${url}/social/products/extract-whatsapp`, { messageId: "msg" }, { "x-writer": "" });
    assert.equal(response.status, 403);
    assert.equal(fixture.queue.length, count, "read-only workspace roles must not spend AI quota");
  });
});

test("reprocess API uses current confirmed members, scopes reads and rejects active or divergent groups", async () => {
  await withRoutes(async (url) => {
    fixture.rows.productExtractionSuggestions = [{ id: "suggestion", workspaceId: "ws", groupKey: null }];
    fixture.rows.productExtractionSources = [{ workspaceId: "ws", suggestionId: "suggestion", messageId: "caption" }, { workspaceId: "other", suggestionId: "suggestion", messageId: "foreign" }];
    fixture.bundle = { memberIds: ["caption", "new-photo"], conflict: false };
    let response = await post(`${url}/social/products/whatsapp-extractions/suggestion/reprocess`, {});
    assert.equal(response.status, 202); assert.deepEqual(fixture.requests, [{ w: "ws", ids: ["caption", "new-photo"] }]);
    assert.deepEqual(fixture.lookups, [{ w: "ws", id: "caption" }]);
    fixture.requests = [];
    response = await post(`${url}/social/products/whatsapp-extractions/suggestion/reprocess`, {}, { "x-workspace": "other" });
    assert.equal(response.status, 404); assert.equal(fixture.requests.length, 0);
    fixture.bundle.conflict = true;
    response = await post(`${url}/social/products/whatsapp-extractions/suggestion/reprocess`, {});
    assert.equal(response.status, 409); assert.equal(fixture.requests.length, 0);
    fixture.bundle = { memberIds: ["new-photo"], conflict: false };
    response = await post(`${url}/social/products/whatsapp-extractions/suggestion/reprocess`, {});
    assert.equal(response.status, 409); assert.equal(fixture.requests.length, 0);
    fixture.bundle = { memberIds: ["caption", ...Array.from({ length: 50 }, (_, i) => `m${i}`)], conflict: false };
    response = await post(`${url}/social/products/whatsapp-extractions/suggestion/reprocess`, {});
    assert.equal(response.status, 422); assert.equal((await response.json()).code, "WHATSAPP_PRODUCT_GROUP_TOO_LARGE");
    fixture.bundle = { memberIds: ["caption", "new-photo"], conflict: false };
    fixture.requestResult = { reopened: 0, deferred: 0, created: 0, rulesetVersion: "v2" };
    response = await post(`${url}/social/products/whatsapp-extractions/suggestion/reprocess`, {});
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "WHATSAPP_REPROCESS_NO_ELIGIBLE_SOURCES");
    fixture.requestResult.activeStatus = "waiting_media";
    response = await post(`${url}/social/products/whatsapp-extractions/suggestion/reprocess`, {});
    assert.equal(response.status, 409);
    assert.equal((await response.json()).status, "waiting_media");
    fixture.requests = [];
    fixture.rows.whatsappProductExtractionJobs = [{ workspaceId: "ws", messageId: "new-photo", status: "processing" }];
    response = await post(`${url}/social/products/whatsapp-extractions/suggestion/reprocess`, {});
    assert.equal(response.status, 409); assert.equal(fixture.requests.length, 0);
    assert.equal((await response.json()).code, "WHATSAPP_REPROCESS_ALREADY_ACTIVE");
    response = await post(`${url}/social/products/whatsapp-extractions/suggestion/reprocess`, {}, { "x-writer": "" });
    assert.equal(response.status, 403);
  });
});

test("draft approval preserves legacy sources and supports explicit authorized media selection", async () => {
  await withRoutes(async (url) => {
    const suggestion = () => ({ id: "s", workspaceId: "ws", status: "review", classification: "product", extractedData: { name: "name", price: "10", currency: "YER", priceStatus: "ambiguous", rawPriceText: "about 10" } });
    const endpoint = `${url}/social/products/whatsapp-extractions/s/create-draft`;
    const product = { name: "name", price: "10", currency: "YER", status: "draft", availability: "unknown", mediaUrls: ["upload", "source-b"] };
    fixture.sources = ["source-a", "source-b"]; fixture.uploads = ["upload"];
    fixture.rows.productExtractionSuggestions = [suggestion()];
    let response = await post(endpoint, { product });
    assert.equal(response.status, 201);
    let result = (await response.json()).product;
    assert.deepEqual(result.mediaUrls, ["source-a", "source-b"]);
    assert.equal(result.priceStatus, "ambiguous");
    assert.equal(fixture.sourceInput.transaction, fixture.db);

    fixture.rows.productExtractionSuggestions = [suggestion()];
    response = await post(endpoint, { product: { ...product, price: "15" }, useProvidedMedia: true });
    assert.equal(response.status, 201);
    result = (await response.json()).product;
    assert.deepEqual(result.mediaUrls, ["upload", "source-b"]);
    assert.equal(result.priceStatus, null); assert.equal(result.rawPriceText, null);
    assert.deepEqual(fixture.sourceInput.candidateMediaIds, ["upload", "source-b"]);

    fixture.rows.productExtractionSuggestions = [suggestion()];
    response = await post(endpoint, { product: { ...product, mediaUrls: [] }, useProvidedMedia: true });
    assert.equal(response.status, 201); assert.deepEqual((await response.json()).product.mediaUrls, []);
    fixture.rows.productExtractionSuggestions = [suggestion()];
    const before = fixture.inserted.length;
    response = await post(endpoint, { product: { ...product, mediaUrls: ["foreign-source"] }, useProvidedMedia: true });
    assert.equal(response.status, 422); assert.equal(fixture.inserted.length, before);
    response = await post(endpoint, { product: { ...product, mediaUrls: ["forged-upload"] }, useProvidedMedia: true });
    assert.equal(response.status, 422); assert.equal(fixture.inserted.length, before);

    fixture.rows.productExtractionSuggestions = [{ ...suggestion(), extractedData: { name: "name", price: "2500", currency: null, priceStatus: "unquoted", rawPriceText: "2500" } }];
    response = await post(endpoint, {});
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /عملة/);
    assert.equal(fixture.inserted.length, before);
    const afterPriceDraft = fixture.inserted.length;

    // A merchant must be told that this card was superseded while it was open.
    fixture.rows.productExtractionSuggestions = [{ ...suggestion(), status: "superseded" }];
    response = await post(endpoint, { product });
    assert.equal(response.status, 409); assert.match((await response.json()).error, /تغيّر الاقتراح/);
    assert.equal(fixture.inserted.length, afterPriceDraft);

    // A successful approval remains idempotent even if storage becomes unavailable.
    fixture.rows.productExtractionSuggestions = [{ ...suggestion(), status: "draft_created", productId: "existing" }];
    fixture.rows.products = [{ id: "existing", workspaceId: "ws" }]; fixture.uploadError = true;
    response = await post(endpoint, { product, useProvidedMedia: true });
    assert.equal(response.status, 201); assert.equal((await response.json()).product.id, "existing");
    assert.equal(fixture.inserted.length, afterPriceDraft);
  });
});

test("an advertisement with sizes creates one draft per chosen size", async () => {
  await withRoutes(async (url) => {
    const suggestion = () => ({
      id: "s", workspaceId: "ws", status: "review", classification: "product", senderRole: "merchant",
      extractedData: {
        name: "دواليب تخزين ملابس الاطفال", price: null, currency: "YER", priceStatus: "ambiguous",
        variants: [
          { label: "6 فتحات", price: "9000", rawPriceText: "9000", quote: "ابو 6 خانات ب 9000 رياال" },
          { label: "8 فتحات", price: "10500", rawPriceText: "10500", quote: "ابو 8 خانات 10500 ريال" },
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
      body.products.map((product) => [product.name, product.price, product.currency, product.priceStatus, product.rawPriceText, product.status, product.verifiedAt]),
      [
        ["دواليب تخزين ملابس الاطفال — 8 فتحات", "10500", "YER", "confirmed", "10500", "draft", null],
        ["دواليب تخزين ملابس الاطفال — 6 فتحات", "9000", "YER", "confirmed", "9000", "draft", null],
      ],
    );
    assert.equal(body.product.id, body.products[0].id);
    assert.deepEqual(body.products.map((product) => product.mediaUrls), [["source-a"], ["source-a"]]);
    const suggestionRow = fixture.rows.productExtractionSuggestions[0];
    assert.equal(suggestionRow.status, "draft_created");
    assert.equal(suggestionRow.productId, body.products[0].id);
    assert.deepEqual(suggestionRow.extractedData.createdProductIds, body.products.map((product) => product.id));

    // A repeat returns the sizes already created, in the order they were made.
    fixture.rows.products = body.products.map((product) => ({ ...product, workspaceId: "ws" }));
    const inserted = fixture.inserted.length;
    response = await post(endpoint, { variants: ["6 فتحات"] });
    assert.equal(response.status, 201);
    assert.deepEqual((await response.json()).products.map((product) => product.id), body.products.map((product) => product.id));
    assert.equal(fixture.inserted.length, inserted);

    // A size without a confirmed currency needs the merchant's answer, for every
    // size, before anything is written.
    fixture.rows.productExtractionSuggestions = [{ ...suggestion(), extractedData: { ...suggestion().extractedData, currency: null } }];
    response = await post(endpoint, { variants: ["6 فتحات", "8 فتحات"] });
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /عملة/);
    assert.equal(fixture.inserted.length, inserted);
  });
});

test("approval HTTP with PostgreSQL uses scoped sources, stored uploads and price constraints", pgTestOptions({ timeout: 30000 }), async () => {
  const schemaName = `approval_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client(pgConnectionOptions());
  await admin.connect();
  const pool = new pg.Pool(pgConnectionOptions({ options: `-c search_path=${schemaName}` }));
  const temp = await mkdtemp(path.join(here, ".approval-pg-test-"));
  const oldUrl = process.env.SUPABASE_URL, oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    // Replay the real supabase/migrations/ chain rather than a hand-built subset,
    // so every NOT NULL, foreign key, CHECK and trigger is enforced.
    await applyMigrationsToSchema(admin, schemaName);
    const bundle = await build({ entryPoints: [path.resolve("lib/db/src/schema/index.ts")], bundle: true, packages: "external", platform: "node", format: "esm", write: false, logLevel: "silent" });
    const schemaFile = path.join(temp, "schema.mjs"); await writeFile(schemaFile, bundle.outputFiles[0].contents);
    const schema = await import(pathToFileURL(schemaFile).href);
    await pool.query(`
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
        ('s1-other','other-owner','other','sk-other','gk-other','test-model','review','product','{"name":"Other","price":"10","currency":"YER"}','merchant');
      INSERT INTO mena_product_extraction_sources (workspace_id, suggestion_id, message_id) VALUES
      ('ws','s1','m1'),('ws','s2','m1'),('ws','s3','m1'),('ws','s4','m1'),('ws','s5','m1'),('other','s1-other','m2');`
    ).catch(async (error) => {
      if (/mena_product_extraction_sources/.test(error.message) && /foreign key/.test(error.message)) {
        throw error;
      }
      throw error;
    });
    const uploaded = `product-media-image-${workspaceMediaKey("ws")}-${randomUUID()}-jpg`;
    const file = path.join(temp, productMediaStoragePath(uploaded));
    await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, "stored test object");
    const body = { name: "Watch", price: "15", currency: "YER", availability: "unknown", status: "draft", mediaUrls: [uploaded, "source-b"] };
    await withRoutes(async (url) => {
      const endpoint = (id) => `${url}/social/products/whatsapp-extractions/${id}/create-draft`;
      let response = await post(endpoint("s1"), { product: { ...body, mediaUrls: ["foreign"] }, useProvidedMedia: true });
      assert.equal(response.status, 422);
      response = await post(endpoint("s1"), { product: { ...body, mediaUrls: ["pending"] }, useProvidedMedia: true });
      assert.equal(response.status, 422);
      response = await post(endpoint("s1"), { product: { ...body, mediaUrls: [`product-media-image-${workspaceMediaKey("ws")}-${randomUUID()}-jpg`] }, useProvidedMedia: true });
      assert.equal(response.status, 422);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM mena_products")).rows[0].n, 0);
      response = await post(endpoint("s1"), { product: body, useProvidedMedia: true });
      assert.equal(response.status, 201); const first = (await response.json()).product;
      assert.deepEqual(first.mediaUrls, [uploaded, "source-b"]); assert.equal(first.priceStatus, null); assert.equal(first.rawPriceText, null);
      response = await post(endpoint("s1"), { product: body, useProvidedMedia: true });
      assert.equal(response.status, 201); assert.equal((await response.json()).product.id, first.id);
      response = await post(endpoint("s2"), { product: body });
      assert.equal(response.status, 201); assert.deepEqual((await response.json()).product.mediaUrls, ["source-a", "source-b"]);
      response = await post(endpoint("s3"), {});
      assert.equal(response.status, 422); assert.match((await response.json()).error, /عملة/);
      const rows = (await pool.query("SELECT id, price, currency FROM mena_products")).rows;
      assert.equal(rows.length, 2); assert.ok(rows.every((row) => row.price === "15.00" && row.currency === "YER"));
      response = await post(endpoint("s3"), { product: body, useProvidedMedia: true }, { "x-workspace": "other" });
      assert.equal(response.status, 404);
      // Concurrent approvals of one suggestion serialize on its row and return
      // the same product, rather than creating duplicate catalog rows.
      const pair = await Promise.all([
        post(endpoint("s4"), { product: body, useProvidedMedia: true }),
        post(endpoint("s4"), { product: body, useProvidedMedia: true }),
      ]);
      assert.deepEqual(pair.map((item) => item.status), [201, 201]);
      const pairProducts = await Promise.all(pair.map(async (item) => (await item.json()).product));
      assert.equal(pairProducts[0].id, pairProducts[1].id);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM mena_products")).rows[0].n, 3);

      await pool.query(`CREATE FUNCTION fail_suggestion_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated suggestion persistence failure'; END $$;
        CREATE TRIGGER fail_suggestion_update BEFORE UPDATE ON mena_product_extraction_suggestions FOR EACH ROW EXECUTE FUNCTION fail_suggestion_update()`);
      response = await post(endpoint("s5"), { product: body, useProvidedMedia: true });
      assert.equal(response.status, 500);
      assert.match(String(fixture.errors.at(-1)?.cause?.message), /simulated suggestion persistence failure/);
      const afterFailure = (await pool.query("SELECT status, product_id FROM mena_product_extraction_suggestions WHERE id = 's5'")).rows[0];
      assert.deepEqual(afterFailure, { status: "review", product_id: null });
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM mena_products")).rows[0].n, 3);
    }, { db: drizzle(pool), tables: schema, storageRoot: temp, realDatabase: true });
  } finally {
    if (oldUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = oldUrl;
    if (oldKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = oldKey;
    await pool.end(); await admin.query(`DROP SCHEMA "${schemaName}" CASCADE`); await admin.end();
    await rm(temp, { recursive: true, force: true });
  }
});

test("multi-size draft creation validates the full requested media union and never bleeds unauthorized photos", async () => {
  await withRoutes(async (url) => {
    fixture.sources = ["source-a", "source-b"];
    fixture.uploads = ["upload-1"];
    fixture.rows.productExtractionSuggestions = [{
      id: "s", workspaceId: "ws", status: "review", classification: "product", senderRole: "merchant",
      extractedData: {
        name: "خزانة ملابس", price: null, currency: "YER", priceStatus: "ambiguous",
        variants: [
          { label: "6 فتحات", price: "9000", rawPriceText: "9000", quote: "6 خانات ب9000" },
          { label: "8 فتحات", price: "10500", rawPriceText: "10500", quote: "8 خانات ب10500" },
        ],
      },
    }];
    const endpoint = `${url}/social/products/whatsapp-extractions/s/create-draft`;
    const baseProduct = {
      name: "خزانة ملابس", price: "9000", currency: "YER", status: "draft", availability: "in_stock",
    };

    // Any foreign media ID in an explicit selection rejects the whole batch atomically.
    let response = await post(endpoint, {
      variants: ["6 فتحات", "8 فتحات"],
      useProvidedMedia: true,
      product: { ...baseProduct, mediaUrls: ["source-a", "foreign-photo"] },
    });
    assert.notEqual(response.status, 201);
    assert.equal(fixture.inserted.length, 0, "no size draft may be created when media validation fails");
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
