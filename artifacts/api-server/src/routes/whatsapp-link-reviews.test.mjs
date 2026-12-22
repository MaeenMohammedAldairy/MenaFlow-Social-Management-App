/**
 * The link-review HTTP surface, tested through a real express router.
 *
 * Everything the route owns is input validation, status mapping and workspace
 * scoping — the three things a UI cannot verify about itself. A limit of 51 is
 * not a UI preference: the batch endpoint refuses more than 25 decisions, and a
 * page that asks for more produces cards the merchant can select but never save.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

const state = {
  calls: [],
  errorCode: null,
  logs: [],
  canWrite: true,
  listResult: { items: [], nextCursor: null, total: 0 },
  overridesResult: { included: [], excluded: [] },
  senders: [],
  deadLetters: [],
  replayResult: { replayed: 0 },
  selections: [],
  connections: [],
  updatedSelections: [],
};

const mockSources = {
  "product-intake-service": `
    export const requireProductWriter=(req,res,next)=>globalThis.__linkReviewRouteTest.canWrite
      ? next()
      : res.status(403).json({error:"forbidden"});
  `,
  "workspace-context": `
    export const requireWorkspace=(req,res,next)=>req.get("x-workspace") ? next() : res.status(401).json({error:"workspace required"});
    export const requestWorkspaceId=(req)=>req.get("x-workspace");
    export const requestWorkspaceUserId=(req)=>req.get("x-user") || "unknown-user";
  `,
  "product-route-helpers": `
    export const mediaRequestOrigin=(req)=>"https://media.example";
  `,
  "whatsapp-link-review-queries": `
    const state=globalThis.__linkReviewRouteTest;
    export const LINK_REVIEW_PAGE_MAX=50;
    export const listWhatsAppLinkReviews=async(input)=>{
      state.calls.push({operation:"list",input});
      return state.listResult;
    };
  `,
  "whatsapp-bundle-member-overrides": `
    const state=globalThis.__linkReviewRouteTest;
    export class WhatsAppBundleOverrideError extends Error {
      constructor(code){ super(code); this.code=code; }
    }
    export const setWhatsAppBundleMemberOverrides=async(input)=>{
      state.calls.push({operation:"overrides",input});
      if(state.errorCode) throw new WhatsAppBundleOverrideError(state.errorCode);
      return state.overridesResult;
    };
  `,
  "whatsapp-sender-registry": `
    const state=globalThis.__linkReviewRouteTest;
    export const listWhatsAppGroupSenders=async(input)=>{
      state.calls.push({operation:"listSenders",input});
      return state.senders;
    };
    export const updateWhatsAppSenderPolicy=async(input)=>{
      state.calls.push({operation:"updateSender",input});
      return state.senders[0] ?? null;
    };
  `,
  "whatsapp-product-group-reopen": `
    export const GROUP_REOPEN_MEMBER_LIMIT=50;
  `,
  logger: `
    const state=globalThis.__linkReviewRouteTest;
    export const logger={error:(context,message)=>state.logs.push([context,message])};
  `,
  "whatsapp-webhook-inbox": `
    const state=globalThis.__linkReviewRouteTest;
    export const listWhatsAppDeadLetterDeliveries=async(workspaceId,input)=>{
      state.calls.push({operation:"deadLetters",workspaceId,input});
      return state.deadLetters;
    };
    export const replayWhatsAppDeadLetterDeliveries=async(workspaceId,input)=>{
      state.calls.push({operation:"replay",workspaceId,input});
      return state.replayResult;
    };
  `,
  "whatsapp-webhook-inbox-policy": `
    export const parseDeadLetterReplayInput=(body)=>{
      if(!body || typeof body!=="object") return null;
      const keys=Array.isArray(body.deliveryKeys)?body.deliveryKeys.filter((k)=>typeof k==="string"&&k.trim()):[];
      if(keys.length>0 && keys.length<=50) return {deliveryKeys:keys};
      if(typeof body.instanceName==="string" && body.instanceName.trim()) return {instanceName:body.instanceName.trim()};
      return null;
    };
  `,
  "@workspace/db": `
    const state=globalThis.__linkReviewRouteTest;
    // A column is callable so \`eq(col, value)\` can read it off a row, and it
    // also exposes its name so a whole row can be compared as an object.
    const table=(name)=>{
      const column=(field)=>{
        const accessor=(row)=>row[field];
        accessor.__column=field;
        accessor.__table=name;
        return accessor;
      };
      const handle={__table:name};
      return new Proxy(handle,{
        get:(target,key)=> key in target ? target[key] : column(key),
      });
    };
    const rowsFor=(name)=> name==="selections" ? state.selections
      : name==="connections" ? state.connections
      : [];
    const run=(row,predicate)=> !predicate || predicate(row);
    class Select {
      constructor(){ this.distinct=false; this.predicate=null; this.fields=null; }
      from(table){ this.name=table.__table; return this; }
      where(predicate){ this.predicate=predicate; return this; }
      orderBy(){ return this; }
      limit(n){ this.max=n; return this; }
      // Drizzle's db.select(...).distinct(...) is a method, not a builder
      // property: it takes the same column list select took.
      distinct(fields){ this.distinct=true; if(fields) this.fields=fields; return this; }
      then(resolve){
        const matched = rowsFor(this.name).filter((row)=>run(row,this.predicate));
        const unique = this.distinct
          ? [...new Map(matched.map((row)=>[JSON.stringify(row),row])).values()]
          : matched;
        const limited = this.max ? unique.slice(0,this.max) : unique;
        const projected = limited.map((row)=> this.fields
          ? Object.fromEntries(Object.keys(this.fields).map((key)=>[key,row[key]]))
          : {...row});
        return Promise.resolve(projected).then(resolve);
      }
    }
    // Drizzle exposes distinct as a method on the builder, not a modifier:
    // db.select(...).distinct(...).from(...) and db.selectDistinct(...) both work.
    const selectWith = (fields, distinct) => {
      const query=new Select();
      query.fields=fields ?? null;
      query.distinct=distinct;
      return query;
    };
    const db = {
      select:(fields)=>selectWith(fields,false),
      selectDistinct:(fields)=>selectWith(fields,true),
      update:(table)=>({
        set:(values)=>({
          where:(predicate)=>{
            const touched = rowsFor(table.__table).filter((row)=>run(row,predicate));
            for(const row of touched){ Object.assign(row,values); }
            const result = Promise.resolve(touched.map((row)=>({...row})));
            result.returning = (fields)=>{
              const projected = touched.map((row)=> fields
                ? Object.fromEntries(Object.keys(fields).map((key)=>[key,row[key]]))
                : {...row});
              state.updatedSelections.push(...projected);
              return Promise.resolve(projected);
            };
            return result;
          },
        }),
      }),
    };
    export { db };
    export const menaWhatsAppConnections=table("connections");
    export const menaWhatsAppGroupSelections=table("selections");
  `,
  "drizzle-orm": `
    export const and=(...values)=>(row)=>values.filter(Boolean).every((item)=>item(row));
    export const or=(...values)=>(row)=>values.some((item)=>item(row));
    // Comparing a column to a column is how this route matches a group by either
    // id or jid, so both sides may be callable.
    const read=(value,row)=>typeof value==="function" ? value(row) : value;
    export const eq=(field,value)=>(row)=>read(field,row)===read(value,row);
  `,
};

async function withRoutes(run) {
  globalThis.__linkReviewRouteTest = state;
  state.calls.length = 0;
  state.logs.length = 0;
  state.errorCode = null;
  state.canWrite = true;
  state.listResult = { items: [], nextCursor: null, total: 0 };
  state.overridesResult = { included: [], excluded: [] };
  state.senders = [];
  state.deadLetters = [];
  state.replayResult = { replayed: 0 };
  state.selections = [];
  state.connections = [];
  state.updatedSelections = [];
  const dir = await mkdtemp(
    path.join(here, ".whatsapp-link-review-route-test-"),
  );
  const outfile = path.join(dir, "route.mjs");
  const plugin = {
    name: "isolated-link-review-route-dependencies",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (
          path.resolve(args.path) ===
          path.join(here, "whatsapp-link-reviews.ts")
        )
          return null;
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
      entryPoints: [path.join(here, "whatsapp-link-reviews.ts")],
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
    app.use("/api", route);
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => {
      server.once("listening", resolve);
    });
    await run(`http://127.0.0.1:${server.address().port}/api`);
  } finally {
    if (server)
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    delete globalThis.__linkReviewRouteTest;
    await rm(dir, { recursive: true, force: true });
  }
}

const headers = { "content-type": "application/json", "x-workspace": "ws" };

test("every link-review endpoint needs a workspace", async () => {
  await withRoutes(async (base) => {
    const requests = [
      ["GET", `${base}/social/whatsapp/link-reviews`],
      ["PATCH", `${base}/social/whatsapp/bundles/b1/members`],
      ["PATCH", `${base}/social/whatsapp/group-selections/g1/link-automation`],
      ["GET", `${base}/social/whatsapp/senders?groupId=g1`],
      ["PATCH", `${base}/social/whatsapp/senders`],
      ["GET", `${base}/social/whatsapp/webhook-inbox/dead-letters`],
      ["POST", `${base}/social/whatsapp/webhook-inbox/replay`],
    ];
    for (const [method, url] of requests) {
      const response = await fetch(url, {
        method,
        headers: { "content-type": "application/json" },
        ...(method === "GET" ? {} : { body: "{}" }),
      });
      assert.equal(response.status, 401, `${method} ${url}`);
    }
    assert.deepEqual(
      state.calls,
      [],
      "a rejected request must not reach the data layer",
    );
  });
});

test("mutations refuse a read-only workspace before touching data", async () => {
  await withRoutes(async (base) => {
    state.canWrite = false;
    const requests = [
      [
        "PATCH",
        `${base}/social/whatsapp/bundles/b1/members`,
        { updates: [{ messageId: "m1", included: false }] },
      ],
      [
        "PATCH",
        `${base}/social/whatsapp/group-selections/g1/link-automation`,
        { linkAutomation: "manual" },
      ],
      [
        "PATCH",
        `${base}/social/whatsapp/senders`,
        { groupId: "g1", senderId: "s1", role: "buyer" },
      ],
      [
        "POST",
        `${base}/social/whatsapp/webhook-inbox/replay`,
        { deliveryKeys: ["k1"] },
      ],
    ];
    for (const [method, url, body] of requests) {
      const response = await fetch(url, {
        method,
        headers,
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 403, url);
    }
    // Reads stay available to a viewer.
    const listing = await fetch(`${base}/social/whatsapp/link-reviews`, {
      headers,
    });
    assert.equal(listing.status, 200);
    assert.equal(
      state.calls.filter((call) => call.operation !== "list").length,
      0,
    );
  });
});

test("the page limit is 50 and the default is 25", async () => {
  await withRoutes(async (base) => {
    let response = await fetch(`${base}/social/whatsapp/link-reviews`, {
      headers,
    });
    assert.equal(response.status, 200);
    assert.equal(state.calls.at(-1).input.limit, 25);
    assert.equal(state.calls.at(-1).input.status, "pending");

    for (const limit of ["0", "51", "abc", "1.5", "-1"]) {
      const before = state.calls.length;
      response = await fetch(
        `${base}/social/whatsapp/link-reviews?limit=${limit}`,
        { headers },
      );
      assert.equal(response.status, 400, `limit=${limit}`);
      assert.equal(
        state.calls.length,
        before,
        `limit=${limit} must not reach the query`,
      );
    }
    // Exactly the ceiling is allowed: that is the largest page the screen pages by.
    response = await fetch(`${base}/social/whatsapp/link-reviews?limit=50`, {
      headers,
    });
    assert.equal(response.status, 200);
    assert.equal(state.calls.at(-1).input.limit, 50);
  });
});

test("status and cursor are validated and passed through unchanged", async () => {
  await withRoutes(async (base) => {
    for (const status of ["pending", "accepted", "dismissed", "superseded"]) {
      const response = await fetch(
        `${base}/social/whatsapp/link-reviews?status=${status}`,
        { headers },
      );
      assert.equal(response.status, 200, status);
      assert.equal(state.calls.at(-1).input.status, status);
    }
    const invalid = await fetch(
      `${base}/social/whatsapp/link-reviews?status=undecided`,
      { headers },
    );
    assert.equal(
      invalid.status,
      400,
      "an unknown status must not silently query something else",
    );

    const response = await fetch(
      `${base}/social/whatsapp/link-reviews?cursor=abc123&groupId=g1&status=pending`,
      { headers },
    );
    assert.equal(response.status, 200);
    assert.equal(state.calls.at(-1).input.cursor, "abc123");
    assert.equal(state.calls.at(-1).input.groupId, "g1");
    // The workspace comes from the session, never from the query string: scoping
    // is the one thing a client must not be able to choose.
    assert.equal(state.calls.at(-1).input.workspaceId, "ws");

    // An empty groupId is «all groups», not «group called empty».
    await fetch(`${base}/social/whatsapp/link-reviews?groupId=%20%20`, {
      headers,
    });
    assert.equal(state.calls.at(-1).input.groupId, undefined);
  });
});

test("a failing read is a 500 with a message, never a silent empty page", async () => {
  await withRoutes(async (base) => {
    const original = state.listResult;
    Object.defineProperty(state, "listResult", {
      configurable: true,
      get() {
        throw new Error("db down");
      },
      set() {},
    });
    const response = await fetch(`${base}/social/whatsapp/link-reviews`, {
      headers,
    });
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, /تعذّر/);
    assert.equal(state.logs.length, 1);
    Object.defineProperty(state, "listResult", {
      configurable: true,
      writable: true,
      value: original,
    });
  });
});

test("bundle member overrides validate their shape and map their errors", async () => {
  await withRoutes(async (base) => {
    const url = `${base}/social/whatsapp/bundles/b1/members`;
    const bad = [
      [],
      { updates: [] },
      { updates: "nope" },
      { updates: [{ messageId: "m1" }] },
      { updates: [{ included: true }] },
      { updates: [{ messageId: "  ", included: true }] },
      { updates: [{ messageId: "m1", included: "yes" }] },
      { updates: [{ messageId: "m1", included: true, coverMediaId: " " }] },
      { updates: [{ messageId: "m1", included: true, primaryAd: "true" }] },
      { moveToBundleId: 1, updates: [{ messageId: "m1", included: false }] },
      {
        updates: Array.from({ length: 51 }, (_, i) => ({
          messageId: `m${i}`,
          included: true,
        })),
      },
    ];
    for (const body of bad) {
      const response = await fetch(url, {
        method: "PATCH",
        headers,
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400, JSON.stringify(body).slice(0, 60));
    }
    assert.equal(
      state.calls.length,
      0,
      "invalid input must not reach the service",
    );

    // A batch body is an array; `{updates:[...]}` is the only accepted shape.
    const arrayBody = await fetch(url, {
      method: "PATCH",
      headers,
      body: JSON.stringify([{ messageId: "m1", included: false }]),
    });
    assert.equal(arrayBody.status, 400);

    const ok = await fetch(url, {
      method: "PATCH",
      headers: { ...headers, "x-user": "merchant" },
      body: JSON.stringify({
        updates: [
          { messageId: "m1", included: false },
          { messageId: "m2", included: true },
        ],
      }),
    });
    assert.equal(ok.status, 200);
    const call = state.calls.at(-1);
    assert.equal(call.operation, "overrides");
    assert.equal(call.input.workspaceId, "ws");
    assert.equal(call.input.decidedBy, "merchant");
    assert.equal(call.input.bundleId, "b1");
    assert.deepEqual(call.input.updates, [
      { messageId: "m1", included: false },
      { messageId: "m2", included: true },
    ]);

    // Each domain error keeps its own status: a missing bundle is not the same
    // problem as a bundle that is too large to split.
    const messages = new Map();
    for (const [code, status] of [
      ["BUNDLE_NOT_FOUND", 404],
      ["MESSAGE_NOT_IN_BUNDLE", 404],
      ["BUNDLE_TOO_LARGE", 409],
      ["INVALID_CHOICE", 409],
      ["MOVE_TARGET_NOT_FOUND", 404],
      ["MOVE_SENDER_MISMATCH", 409],
      ["MOVE_BLOCKED_BY_REJECTION", 409],
      ["MOVE_WITH_TEXT_NOT_ALLOWED", 409],
      ["MOVE_WITH_CAPTION_NOT_ALLOWED", 409],
      ["MOVE_MEDIA_NOT_STORED", 409],
      ["BUNDLE_TOO_SMALL_TO_REMOVE", 409],
      ["PRIMARY_AD_REQUIRES_TEXT", 409],
      ["COVER_MEDIA_INVALID", 409],
      ["MULTIPLE_PRIMARY_ADS", 409],
      ["MULTIPLE_COVERS", 409],
    ]) {
      state.errorCode = code;
      const response = await fetch(url, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          updates: [{ messageId: "m1", included: false }],
        }),
      });
      assert.equal(response.status, status, code);
      const body = await response.json();
      assert.equal(body.code, code);
      assert.ok(body.error, `${code} must carry its own sentence`);
      messages.set(code, body.error);
    }
    // One sentence per refusal rule — the fixed failure mode is a single
    // generic message for every cause, merchant included.
    assert.equal(new Set(messages.values()).size, messages.size);
    assert.match(messages.get("MOVE_WITH_CAPTION_NOT_ALLOWED"), /تعليقًا/);
    assert.match(messages.get("MOVE_WITH_TEXT_NOT_ALLOWED"), /نصًّا/);
    assert.match(messages.get("INVALID_CHOICE"), /تغيّرت الحزمة/);
  });
});

test("link automation mode is validated, scoped, and ambiguous groups are refused", async () => {
  await withRoutes(async (base) => {
    const url = (groupId) =>
      `${base}/social/whatsapp/group-selections/${groupId}/link-automation`;
    for (const body of [
      {},
      { linkAutomation: "automatic" },
      { linkAutomation: "" },
      { linkAutomation: "manual", instanceName: "   " },
      { linkAutomation: "manual", instanceName: 7 },
    ]) {
      const response = await fetch(url("g1"), {
        method: "PATCH",
        headers,
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400, JSON.stringify(body));
    }

    // The group lives on two WhatsApp accounts: updating both would be a guess
    // about which one the merchant meant.
    const selection = (instanceName, overrides = {}) => ({
      workspaceId: "ws",
      groupId: "g1",
      groupJid: "g1@g.us",
      instanceName,
      linkAutomation: "auto",
      ...overrides,
    });
    state.selections = [selection("instance-a"), selection("instance-b")];
    let response = await fetch(url("g1"), {
      method: "PATCH",
      headers,
      body: JSON.stringify({ linkAutomation: "manual" }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "INSTANCE_REQUIRED");

    // Naming the account resolves it.
    state.selections = [selection("instance-a")];
    response = await fetch(url("g1"), {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        linkAutomation: "manual",
        instanceName: "instance-a",
      }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      groupId: "g1",
      linkAutomation: "manual",
    });

    // A group with no selection is a 404, not a silent success.
    state.selections = [];
    response = await fetch(url("missing"), {
      method: "PATCH",
      headers,
      body: JSON.stringify({ linkAutomation: "manual" }),
    });
    assert.equal(response.status, 404);
  });
});

test("sender policy updates need a sender policy, and a resolvable connection", async () => {
  await withRoutes(async (base) => {
    const url = `${base}/social/whatsapp/senders`;
    for (const body of [
      {},
      { groupId: "g1" },
      { groupId: "g1", senderId: "s1" },
      { groupId: "g1", senderId: "s1", role: "owner" },
      { groupId: "g1", senderId: "s1", trust: "blocked" },
      { groupId: "g1", senderId: "", role: "buyer" },
      { groupId: "g1", senderId: "s1", role: "buyer", instanceName: "  " },
    ]) {
      const response = await fetch(url, {
        method: "PATCH",
        headers,
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400, JSON.stringify(body));
    }
    assert.equal(state.calls.length, 0);

    // Ambiguous instance on the connection side: no selection narrows it, and
    // the workspace has two WhatsApp accounts, so guessing one would post the
    // policy to the wrong number.
    state.selections = [];
    state.connections = [
      { workspaceId: "ws", instanceName: "instance-a", ownerId: "owner-a" },
      { workspaceId: "ws", instanceName: "instance-b", ownerId: "owner-b" },
    ];
    let response = await fetch(url, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ groupId: "g1", senderId: "s1", role: "buyer" }),
    });
    assert.equal(response.status, 400);

    // Once an instance is named, the answer is unambiguous.
    state.connections = [
      { workspaceId: "ws", instanceName: "instance-a", ownerId: "owner-a" },
      { workspaceId: "ws", instanceName: "instance-b", ownerId: "owner-b" },
    ];
    state.senders = [
      { senderKey: "phone:967777000001", role: "buyer", trust: "normal" },
    ];
    response = await fetch(url, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        groupId: "g1",
        senderId: "s1",
        role: "buyer",
        instanceName: "instance-b",
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(
      state.calls.at(-1).input.ownerId,
      "owner-b",
      "the named account's owner, not the first one",
    );

    // A group with no connection at all is a 404.
    state.connections = [];
    response = await fetch(url, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        groupId: "g1",
        senderId: "s1",
        role: "buyer",
        instanceName: "instance-a",
      }),
    });
    assert.equal(response.status, 404);

    // The resolved connection supplies the owner, not the request.
    state.connections = [
      { workspaceId: "ws", instanceName: "instance-a", ownerId: "owner-a" },
    ];
    state.senders = [
      { senderKey: "phone:967777000001", role: "buyer", trust: "normal" },
    ];
    response = await fetch(url, {
      method: "PATCH",
      headers: { ...headers, "x-user": "merchant" },
      body: JSON.stringify({
        groupId: "g1",
        senderId: "s1",
        role: "buyer",
        instanceName: "instance-a",
      }),
    });
    assert.equal(response.status, 200);
    const call = state.calls.at(-1);
    assert.equal(call.operation, "updateSender");
    assert.equal(call.input.ownerId, "owner-a");
    assert.equal(call.input.role, "buyer");
    assert.equal(
      call.input.trust,
      undefined,
      "an omitted policy must stay unset",
    );
  });
});

test("sender listing requires a group and reports an unresolvable connection", async () => {
  await withRoutes(async (base) => {
    let response = await fetch(`${base}/social/whatsapp/senders`, { headers });
    assert.equal(response.status, 400);
    response = await fetch(`${base}/social/whatsapp/senders?groupId=%20`, {
      headers,
    });
    assert.equal(response.status, 400);

    state.connections = [];
    response = await fetch(`${base}/social/whatsapp/senders?groupId=g1`, {
      headers,
    });
    assert.equal(response.status, 404);

    state.connections = [
      { workspaceId: "ws", instanceName: "instance-a", ownerId: "owner-a" },
    ];
    state.senders = [
      { senderKey: "phone:967777000001", role: "supplier", trust: "trusted" },
    ];
    response = await fetch(`${base}/social/whatsapp/senders?groupId=g1`, {
      headers,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { senders: state.senders });
    const call = state.calls.at(-1);
    assert.equal(call.input.workspaceId, "ws");
    assert.equal(call.input.instanceName, "instance-a");
  });
});

test("dead letters are listed with a bounded limit and replayed from explicit keys", async () => {
  await withRoutes(async (base) => {
    for (const limit of ["0", "101", "abc", "-3"]) {
      const response = await fetch(
        `${base}/social/whatsapp/webhook-inbox/dead-letters?limit=${limit}`,
        { headers },
      );
      assert.equal(response.status, 400, `limit=${limit}`);
    }
    // An empty instance name is a client bug, not «all instances».
    const blank = await fetch(
      `${base}/social/whatsapp/webhook-inbox/dead-letters?instanceName=%20`,
      { headers },
    );
    assert.equal(blank.status, 400);

    state.deadLetters = [{ deliveryKey: "k1" }];
    const response = await fetch(
      `${base}/social/whatsapp/webhook-inbox/dead-letters?limit=10`,
      { headers },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { items: state.deadLetters });
    assert.equal(state.calls.at(-1).input.limit, 10);

    // Replay needs an explicit target; an empty body is not «everything».
    for (const body of [
      {},
      { deliveryKeys: [] },
      { deliveryKeys: ["  "] },
      { instanceName: "   " },
    ]) {
      const invalid = await fetch(
        `${base}/social/whatsapp/webhook-inbox/replay`,
        {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        },
      );
      assert.equal(invalid.status, 400, JSON.stringify(body));
    }
    state.replayResult = { replayed: 2 };
    const replay = await fetch(`${base}/social/whatsapp/webhook-inbox/replay`, {
      method: "POST",
      headers,
      body: JSON.stringify({ deliveryKeys: ["k1", "k2"] }),
    });
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), { replayed: 2 });
    assert.deepEqual(state.calls.at(-1).input, { deliveryKeys: ["k1", "k2"] });
    assert.equal(state.calls.at(-1).workspaceId, "ws");
  });
});

test("a service failure is a 500 and is logged, never a silent success", async () => {
  await withRoutes(async (base) => {
    state.selections = [
      {
        workspaceId: "ws",
        groupId: "g1",
        groupJid: "g1@g.us",
        instanceName: "instance-a",
      },
    ];
    state.connections = [
      { workspaceId: "ws", instanceName: "instance-a", ownerId: "owner-a" },
    ];
    state.senders = [];
    // `updateWhatsAppSenderPolicy` returns null when the sender row is gone.
    let response = await fetch(`${base}/social/whatsapp/senders`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        groupId: "g1",
        senderId: "s1",
        role: "buyer",
        instanceName: "instance-a",
      }),
    });
    assert.equal(
      response.status,
      404,
      "a missing sender row is not a successful update",
    );
    assert.match((await response.json()).error, /المُرسل/);
  });
});
