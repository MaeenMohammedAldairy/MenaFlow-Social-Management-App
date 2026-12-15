import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadMetaWebhookRouter({
  sigValid,
  connections,
  parsedEvents,
  scheduleResult,
}) {
  const routes = [];
  const ops = {
    inserted: [],
    notifications: [],
    updatedItems: 0,
    deliveryLogs: [],
  };
  const table = (name) =>
    new Proxy(
      { __table: name },
      { get: (t, k) => t[k] ?? `${name}.${String(k)}` },
    );
  const tables = Object.fromEntries(
    [
      "menaMetaAutoReplyJobs",
      "menaMetaAutoReplySettings",
      "menaMetaConnections",
      "menaMetaInboxItems",
    ].map((n) => [n, table(n)]),
  );

  const db = {
    select: () => {
      let tbl = "";
      const chain = {
        from: (t) => {
          tbl = t.__table;
          return chain;
        },
        where: () => chain,
        limit: () => chain,
        then: (resolve) => {
          if (tbl === "menaMetaConnections") return resolve(connections ?? []);
          if (tbl === "menaMetaInboxItems") {
            return resolve(
              (parsedEvents ?? []).map((e, i) => ({
                id: `item-${i}`,
                workspaceId: "ws-1",
                platform: "facebook",
                kind: e.kind ?? "message",
                conversationId: e.conversationId ?? "conv-1",
                actorId: "cust-1",
                actorName: "Buyer",
                text: e.text ?? "hi",
              })),
            );
          }
          if (tbl === "menaMetaAutoReplySettings")
            return resolve([{ workspaceId: "ws-1", enabled: true }]);
          return resolve([]);
        },
      };
      return chain;
    },
    transaction: async (fn) => fn(db),
    insert: (tbl) => ({
      values: (rows) => {
        if (tbl.__table === "menaMetaInboxItems") ops.inserted.push(...rows);
        return {
          onConflictDoNothing: () => ({
            returning: async () =>
              tbl.__table === "menaMetaInboxItems"
                ? rows.map((r) => ({
                    id: r.id,
                    workspaceId: r.workspaceId,
                    platform: r.platform,
                    kind: r.kind,
                    conversationId: r.conversationId,
                    actorId: r.actorId,
                    actorName: r.actorName,
                    text: r.text,
                  }))
                : rows.map((r) => ({ inboxItemId: r.inboxItemId })),
          }),
        };
      },
    }),
    update: () => ({
      set: () => ({
        where: async () => {
          ops.updatedItems += 1;
        },
      }),
    }),
  };
  // One array shared by the stubs and the caller, so a test can assert the
  // order in which the answer and the follow-up work happened.
  const order = [];
  globalThis.__metaWebhookTest = {
    routes,
    db,
    tables,
    ops,
    sigValid,
    parsedEvents,
    scheduleResult,
    order,
  };
  const stubs = {
    express: `const __mw = globalThis.__metaWebhookTest; export const Router = () => ({
      get: (p, ...fns) => __mw.routes.push({ method: "GET", path: p, handler: fns.at(-1) }),
      post: (p, ...fns) => __mw.routes.push({ method: "POST", path: p, handler: fns.at(-1) }),
    });`,
    "drizzle-orm": `const op=(...a)=>a; export const and=op,eq=op,inArray=op,isNull=op;`,
    "@workspace/db": `
      const __mw = globalThis.__metaWebhookTest;
      export const db = __mw.db;
      export const { menaMetaAutoReplyJobs, menaMetaAutoReplySettings, menaMetaConnections, menaMetaInboxItems } = __mw.tables;
    `,
    "auto-reply-policy": `export const autoReplyNextRunAt = () => new Date();`,
    "meta-inbound-ingestion": `
      const __mw = globalThis.__metaWebhookTest;
      export const metaInboundNotifications = (inserted, queuedItemIds) =>
        inserted.map((item) => ({ item, awaitingReply: !queuedItemIds.includes(item.id) }));
      export const scheduleMetaAutoReplies = async (opts) => {
        __mw.order.push("schedule");
        if (__mw.scheduleResult) {
          return typeof __mw.scheduleResult === "function"
            ? __mw.scheduleResult(opts)
            : __mw.scheduleResult;
        }
        await opts.getSettings();
        return { queuedItemIds: opts.items.map((i) => i.id), reason: "queued" };
      };
    `,
    "push-notifications": `const __mw = globalThis.__metaWebhookTest; export const notifyCustomerMessage = async (p) => { __mw.order.push("notify"); __mw.ops.notifications.push(p); };`,
    "meta-webhook": `
      const __mw = globalThis.__metaWebhookTest;
      export const parseMetaWebhookEvents = () => __mw.parsedEvents ?? [];
      export const resolveUniqueMetaConnection = (rows) => (rows.length === 1 ? rows[0] : null);
      export const verifyMetaWebhookSignature = (body, sig, secret) =>
        typeof __mw.sigValid === "function" ? __mw.sigValid(body, sig, secret) : Boolean(__mw.sigValid);
    `,
    "meta-inbox-utils": `export const metaString = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);`,
    "inbound-webhook-diagnostics": `
      export const describeMetaInboundOutcome = (event) => ({ event, deliveryConfirmed: event !== "REJECTED_SIGNATURE" });
      export const logInboundWebhookOutcome = () => {};
    `,
    "inbound-delivery-log": `const __mw = globalThis.__metaWebhookTest; export const recordInboundWebhookAttempt = async (e) => { __mw.ops.deliveryLogs.push(e); };`,
    "logger.ts": `export const logger = { error: () => {}, warn: () => {}, info: () => {} };`,
  };

  try {
    const result = await build({
      entryPoints: [new URL("./meta-webhook.ts", import.meta.url).pathname],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "meta-webhook-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const tail = args.path.split("/").at(-1);
              const hit = stubs[args.path]
                ? args.path
                : stubs[tail]
                  ? tail
                  : null;
              return hit ? { path: hit, namespace: "mwh-stub" } : undefined;
            });
            builder.onLoad({ filter: /.*/, namespace: "mwh-stub" }, (args) => ({
              contents: stubs[args.path],
              loader: "js",
            }));
          },
        },
      ],
    });
    await import(
      `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}#${Math.random()}`
    );
    return { routes, ops, order };
  } finally {
    delete globalThis.__metaWebhookTest;
  }
}

/**
 * A response double. `ordered`, when given, records the moment the answer went
 * out, so a test can prove the order: respond first, then the automation
 * follow-up.
 */
function makeRes(ordered = []) {
  return {
    statusCode: 200,
    contentType: "",
    body: undefined,
    status(c) {
      this.statusCode = c;
      return this;
    },
    type(t) {
      this.contentType = t;
      return this;
    },
    send(b) {
      this.body = b;
      return this;
    },
    json(b) {
      this.body = b;
      ordered.push("respond");
      return this;
    },
  };
}

test("meta-webhook verifies subscriptions and guards POST signature, JSON, and ingestion flow", async (t) => {
  const prevVerify = process.env.MENA_META_WEBHOOK_VERIFY_TOKEN;
  const prevSecret = process.env.FACEBOOK_APP_SECRET;
  t.after(() => {
    if (prevVerify === undefined)
      delete process.env.MENA_META_WEBHOOK_VERIFY_TOKEN;
    else process.env.MENA_META_WEBHOOK_VERIFY_TOKEN = prevVerify;
    if (prevSecret === undefined) delete process.env.FACEBOOK_APP_SECRET;
    else process.env.FACEBOOK_APP_SECRET = prevSecret;
  });

  const { routes, ops } = await loadMetaWebhookRouter({
    sigValid: (raw, header, secret) =>
      Boolean(secret) &&
      header ===
        `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`,
    connections: [{ ownerId: "u1", workspaceId: "ws-1" }],
    parsedEvents: [
      {
        externalId: "ext-1",
        kind: "message",
        platform: "facebook",
        conversationId: "c1",
        actorId: "a1",
        actorName: "Ali",
        text: "Hi",
        media: [],
      },
    ],
  });
  const getHandler = routes.find((r) => r.method === "GET").handler;
  const postHandler = routes.find((r) => r.method === "POST").handler;

  // GET 503 when verify token missing, 403 mismatch, 200 match
  delete process.env.MENA_META_WEBHOOK_VERIFY_TOKEN;
  const res503 = makeRes();
  getHandler({ query: {} }, res503);
  assert.equal(res503.statusCode, 503);

  process.env.MENA_META_WEBHOOK_VERIFY_TOKEN = "verify-secret";
  const res403 = makeRes();
  getHandler(
    {
      query: {
        "hub.mode": "subscribe",
        "hub.verify_token": "wrong",
        "hub.challenge": "123",
      },
    },
    res403,
  );
  assert.equal(res403.statusCode, 403);

  const res200Get = makeRes();
  getHandler(
    {
      query: {
        "hub.mode": "subscribe",
        "hub.verify_token": "verify-secret",
        "hub.challenge": "chal-9",
      },
    },
    res200Get,
  );
  assert.equal(res200Get.statusCode, 200);
  assert.equal(res200Get.body, "chal-9");

  // POST 401 on bad signature, 400 on malformed JSON, 200 on valid signed payload
  process.env.FACEBOOK_APP_SECRET = "fb-secret";
  const res401 = makeRes();
  await postHandler(
    { body: Buffer.from("{}"), get: () => "sha256=bad" },
    res401,
  );
  assert.equal(res401.statusCode, 401);

  const badJson = Buffer.from("{bad");
  const badJsonSig = `sha256=${createHmac("sha256", "fb-secret").update(badJson).digest("hex")}`;
  const res400 = makeRes();
  await postHandler({ body: badJson, get: () => badJsonSig }, res400);
  assert.equal(res400.statusCode, 400);

  const validBody = Buffer.from(
    JSON.stringify({ object: "page", entry: [{ id: "page-1" }] }),
  );
  const validSig = `sha256=${createHmac("sha256", "fb-secret").update(validBody).digest("hex")}`;
  const res200Post = makeRes();
  await postHandler({ body: validBody, get: () => validSig }, res200Post);
  assert.equal(res200Post.statusCode, 200);
  assert.deepEqual(res200Post.body, { received: true });
  assert.equal(ops.inserted.length, 1);
  assert.equal(ops.notifications.length, 1);
  assert.equal(ops.updatedItems, 1);
});

test("meta-webhook answers before it schedules or notifies, so a burst cannot time Meta out", async (t) => {
  const prevSecret = process.env.FACEBOOK_APP_SECRET;
  t.after(() => {
    if (prevSecret === undefined) delete process.env.FACEBOOK_APP_SECRET;
    else process.env.FACEBOOK_APP_SECRET = prevSecret;
  });
  process.env.FACEBOOK_APP_SECRET = "fb-secret";

  const { routes, ops, order } = await loadMetaWebhookRouter({
    sigValid: (raw, header, secret) =>
      Boolean(secret) &&
      header ===
        `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`,
    connections: [{ ownerId: "u1", workspaceId: "ws-1" }],
    parsedEvents: [
      {
        externalId: "ext-1",
        kind: "message",
        platform: "facebook",
        conversationId: "c1",
        actorId: "a1",
        actorName: "Ali",
        text: "Hi",
        media: [],
      },
      {
        externalId: "ext-2",
        kind: "message",
        platform: "facebook",
        conversationId: "c1",
        actorId: "a1",
        actorName: "Ali",
        text: "Again",
        media: [],
      },
    ],
  });
  const postHandler = routes.find((r) => r.method === "POST").handler;

  const body = Buffer.from(
    JSON.stringify({ object: "page", entry: [{ id: "page-1" }] }),
  );
  const sig = `sha256=${createHmac("sha256", "fb-secret").update(body).digest("hex")}`;
  const res = makeRes(order);
  await postHandler({ body, get: () => sig }, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { received: true });
  // The answer left first; the automation follow-up ran after it, not before.
  assert.deepEqual(order, ["respond", "schedule", "notify", "notify"]);
  assert.equal(ops.inserted.length, 2);
  assert.equal(ops.notifications.length, 2);
  assert.equal(ops.updatedItems, 1);
});

test("meta-webhook still answers 200 when the automation follow-up throws", async (t) => {
  const prevSecret = process.env.FACEBOOK_APP_SECRET;
  t.after(() => {
    if (prevSecret === undefined) delete process.env.FACEBOOK_APP_SECRET;
    else process.env.FACEBOOK_APP_SECRET = prevSecret;
  });
  process.env.FACEBOOK_APP_SECRET = "fb-secret";

  const { routes, ops } = await loadMetaWebhookRouter({
    sigValid: (raw, header, secret) =>
      Boolean(secret) &&
      header ===
        `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`,
    connections: [{ ownerId: "u1", workspaceId: "ws-1" }],
    parsedEvents: [
      {
        externalId: "ext-1",
        kind: "message",
        platform: "facebook",
        conversationId: "c1",
        actorId: "a1",
        actorName: "Ali",
        text: "Hi",
        media: [],
      },
    ],
    scheduleResult: () => {
      throw new Error("META_AUTO_REPLY_QUEUE_FAILED");
    },
  });
  // `loadMetaWebhookRouter` clears the fixture in its `finally`; the captured
  // `ops` stays valid for the assertions below.
  const postHandler = routes.find((r) => r.method === "POST").handler;

  const body = Buffer.from(
    JSON.stringify({ object: "page", entry: [{ id: "page-1" }] }),
  );
  const sig = `sha256=${createHmac("sha256", "fb-secret").update(body).digest("hex")}`;
  const res = makeRes();
  await postHandler({ body, get: () => sig }, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { received: true });
  // The customer message is stored even though the reply queue failed; the
  // `autoReplySchedulingPending` flag is what the worker recovers from.
  assert.equal(ops.inserted.length, 1);
  assert.equal(ops.notifications.length, 0);
});
