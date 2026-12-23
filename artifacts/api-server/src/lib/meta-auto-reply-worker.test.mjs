import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadMetaWorker({
  item,
  connection,
  settings,
  sendReply,
  generateReply,
}) {
  const events = { updates: [], released: [], completed: [], markedJobs: [] };
  let claimedOnce = false;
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
      "productPosts",
      "productPublicationJobs",
      "products",
      "menaWhatsAppMessageMedia",
      "posts",
      "menaWhatsAppAutoReplyEvents",
      "pushNotificationOutbox",
      "pushNotificationTokens",
      "workspaceMembers",
    ].map((n) => [n, table(n)]),
  );

  const jobRow = {
    id: "job-1",
    workspaceId: "ws-1",
    inboxItemId: item.id,
    status: "processing",
    attempts: 1,
    leaseExpiresAt: new Date(Date.now() + 60_000),
  };

  const db = {
    select: () => {
      let tbl = "";
      const chain = {
        _forUpdate: false,
        from: (t) => {
          tbl = t.__table;
          return chain;
        },
        innerJoin: () => chain,
        where: () => chain,
        orderBy: () => chain,
        limit: () => chain,
        for: () => {
          chain._forUpdate = true;
          return chain;
        },
        then: (resolve) => {
          if (tbl === "menaMetaInboxItems") return resolve([item]);
          if (tbl === "menaMetaConnections") return resolve([connection]);
          if (tbl === "menaMetaAutoReplySettings") return resolve([settings]);
          if (tbl === "menaMetaAutoReplyJobs") {
            // The claim query uses SELECT ... FOR UPDATE; count/superseded checks do not.
            if (chain._forUpdate) return resolve([jobRow]);
            return resolve([]);
          }
          return resolve([]);
        },
      };
      return chain;
    },
    update: (tbl) => ({
      set: (values) => {
        events.updates.push({ table: tbl.__table, values });
        if (tbl.__table === "menaMetaAutoReplyJobs") {
          events.markedJobs.push(values);
        }
        return {
          where: (condition) => {
            events.updates.at(-1).condition = condition;
            return {
              returning: async () => {
                if (!claimedOnce && values.status === "processing") {
                  claimedOnce = true;
                  return [jobRow];
                }
                return [{ id: jobRow.id }];
              },
              then: (resolve) => resolve(undefined),
            };
          },
        };
      },
    }),
    transaction: async (fn) => fn(db),
  };

  globalThis.__metaWorkerTest = {
    db,
    tables,
    events,
    sendReply,
    generateReply,
  };
  const stubs = {
    "drizzle-orm": `const op=(...a)=>a; export const and=op,asc=op,desc=op,eq=op,gt=op,inArray=op,isNotNull=op,lt=op,lte=op,or=op,sql=op,notInArray=op,isNull=op,gte=op,ne=op;`,
    "@workspace/db": `
      const __mw = globalThis.__metaWorkerTest;
      export const db = __mw.db;
      export const pool = { query: async () => ({ rows: [] }) };
      export const {
        menaMetaAutoReplyJobs, menaMetaAutoReplySettings, menaMetaConnections,
        menaMetaInboxItems, productPosts, productPublicationJobs, products,
        menaWhatsAppMessageMedia, posts, menaWhatsAppAutoReplyEvents,
        pushNotificationOutbox, pushNotificationTokens, workspaceMembers,
      } = __mw.tables;
    `,
    "meta-inbound-recovery.ts": `export const recoverMetaInboundScheduling = async () => {};`,
    "meta-auto-reply": `
      const __mw = globalThis.__metaWorkerTest;
      export const generateMetaAutoReply = (...a) => __mw.generateReply(...a);
      export const generateMetaAutoReplyDecision = async (...a) => {
        const r = await __mw.generateReply(...a);
        if (r && typeof r === 'object' && 'decision' in r) return r;
        const text = typeof r === 'string' ? r : (r?.reply ?? r?.text ?? '');
        return { text, decision: 'grounded', verification: { safe: true, reason: null, code: null } };
      };
      export const metaPostSearchTerms = () => [];
      export const metaAutoReplyEnabled = () => true;
      export const metaBusinessInfoRequested = () => false;
      export const metaPostSearchText = (t) => t ?? "";
      export const requestedMetaProductImages = () => false;
      export const resolveMetaAutoReplyProductMatch = () => ({ product: null, tiedCandidates: [] });
      export const retryMetaAutoReplyGeneration = () => false;
      export const metaAutoReplyLimitPauseMs = () => 60_000;
      export const buildMetaAutoReplyConversationContext = () => [];
      export const hasPreviousMetaAutoReplyInteraction = () => false;
      export const matchMetaAutoReplyProductFromPublishedPost = () => null;
      export const metaAutoReplyHourlyLimit = () => 50;
    `,
    "auto-reply-catalog": `
      export const loadAutoReplyProductCandidates = async () => [];
      export const resolveAutoReplyCatalogContext = async () => ({
        matchingProduct: null, matchingProductCandidates: [], catalogSummary: [],
        totalVerifiedProducts: 0, isBrowseQuery: false, isNewArrivalsQuery: false,
      });
      export const toCatalogSummaryItems = () => [];
      export const toMetaAutoReplyProductContext = () => null;
    `,
    "auto-reply-policy": `export const autoReplyLoopGuardCode = "LOOP_GUARD"; export const autoReplySupersededCode = "SUPERSEDED"; export const sentAutoReplyDecision = (decision) => decision === "corrected" || decision === "clarification" ? decision : "grounded";`,
    "auto-reply-decision": `export const recordAutoReplyDecision = async () => {};`,
    "push-notifications": `export const notifyAutoReplyDraft = async () => {}; export const notifyCustomerMessage = async () => {};`,
    "auto-reply-failure": `export const planAutoReplyFailure = (_e, attempts, max) => ({ kind: attempts >= max ? "fail" : "retry", status: "failed", errorCode: "REPLY_ERROR", nextRunAt: new Date() });`,
    "meta-order-messages": `export const formatMetaOrderDraftReply = () => "draft";`,
    "meta-order-intake": `export const processMetaOrderIntake = async () => ({ matched: false });`,
    "public-media-url": `export const signedWhatsAppMediaUrl = () => "https://media.example/1.jpg"; export const signedProductMediaUrl = () => "https://media.example/p.jpg"; export const signedMediaCacheMaxAgeSeconds=(variant)=>variant==="thumbnail"?21600:300;`,
    "product-utils.ts": `export const workspaceMediaKey = () => "wskey";`,
    "meta-inbox-graph": `
      const __mw = globalThis.__metaWorkerTest;
      export class MetaInboxGraphError extends Error {
        constructor(msg, opts = {}) { super(msg); this.status = opts.status; this.code = opts.code; this.networkFailure = opts.networkFailure ?? false; }
      }
      export const getMetaPublishedPosts = async () => [];
      export const metaPageAccessToken = async () => ({ accessToken: "page-tok", rotatedCiphertext: null });
      export const getMetaPageBusinessInfo = async () => null;
      export const sendMetaInboxReply = (...a) => __mw.sendReply(...a);
    `,
    "meta-oauth": `
      export const metaAutoReplyPermission = () => "pages_messaging";
      export const missingMetaIntegrationPermissions = () => [];
    `,
    logger: `export const logger = { error: () => {}, warn: () => {}, info: () => {} };`,
    "meta-inbox-reply-reservation": `
      const __mw = globalThis.__metaWorkerTest;
      export const reserveMetaInboxReply = async () => "reserved";
      export const completeMetaInboxReply = async (...a) => { __mw.events.completed.push(a); return true; };
      export const releaseMetaInboxReplyReservation = async (_w, _id, status) => { __mw.events.released.push(status); };
    `,
  };

  try {
    const result = await build({
      entryPoints: [
        new URL("./meta-auto-reply-worker.ts", import.meta.url).pathname,
      ],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "meta-worker-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const tail = args.path.split("/").at(-1);
              const hit = stubs[args.path]
                ? args.path
                : stubs[tail]
                  ? tail
                  : null;
              return hit ? { path: hit, namespace: "mw-stub" } : undefined;
            });
            builder.onLoad({ filter: /.*/, namespace: "mw-stub" }, (args) => ({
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
    return { mod, events };
  } finally {
    delete globalThis.__metaWorkerTest;
  }
}

test("meta-auto-reply-worker skips stale 24h windows, preserves unknown send states, and completes valid sends", async () => {
  const baseConnection = {
    workspaceId: "ws-1",
    pageId: "page-1",
    instagramUserId: null,
    grantedPermissions: ["pages_messaging"],
    authorizationVerifiedAt: new Date(),
    accessTokenExpiresAt: new Date(Date.now() + 86_400_000),
    encryptedPageAccessToken: "enc",
  };
  const baseSettings = { workspaceId: "ws-1", enabled: true };

  // 1. Expired >24h message skips cleanly without calling AI or Graph send
  let aiCalled = 0;
  const expired = await loadMetaWorker({
    item: {
      id: "inbox-old",
      workspaceId: "ws-1",
      platform: "facebook",
      kind: "message",
      conversationId: "conv-1",
      parentId: "page-1",
      actorId: "cust-1",
      text: "كم السعر؟",
      replyText: null,
      occurredAt: new Date(Date.now() - 25 * 3600 * 1000),
      createdAt: new Date(Date.now() - 25 * 3600 * 1000),
    },
    connection: baseConnection,
    settings: baseSettings,
    generateReply: async () => {
      aiCalled += 1;
      return { reply: "x" };
    },
    sendReply: async () => ({ message_id: "m1" }),
  });
  await expired.mod.processMetaAutoReplyQueue(1);
  assert.equal(aiCalled, 0);
  assert.ok(
    expired.events.markedJobs.some(
      (j) =>
        j.status === "skipped" && j.errorCode === "META_MESSAGE_WINDOW_EXPIRED",
    ),
  );

  // 2. Network error after send starts locks reservation as "unknown" (never "available")
  const uncertain = await loadMetaWorker({
    item: {
      id: "inbox-net",
      workspaceId: "ws-1",
      platform: "facebook",
      kind: "message",
      conversationId: "conv-1",
      parentId: "page-1",
      actorId: "cust-1",
      text: "هل متوفر؟",
      replyText: null,
      occurredAt: new Date(),
      createdAt: new Date(),
    },
    connection: baseConnection,
    settings: baseSettings,
    generateReply: async () => "نعم متوفر!",
    sendReply: async () => {
      const err = new Error("META_NETWORK_ERROR");
      err.networkFailure = true;
      // Force the worker's catch via status/generic send failure branch
      throw err;
    },
  });
  await uncertain.mod.processMetaAutoReplyQueue(1);
  assert.deepEqual(uncertain.events.released, ["unknown"]);
  assert.ok(
    uncertain.events.markedJobs.some(
      (j) =>
        j.status === "unknown" && j.errorCode === "META_SEND_RESULT_UNKNOWN",
    ),
  );

  // A generation failure before reservation must not unlock a manual reply.
  const valid = {
    item: {
      id: "inbox-ok",
      workspaceId: "ws-1",
      platform: "facebook",
      kind: "message",
      conversationId: "conv-1",
      parentId: "page-1",
      actorId: "cust-1",
      text: "أهلاً",
      replyText: null,
      occurredAt: new Date(),
      createdAt: new Date(),
    },
    connection: baseConnection,
    settings: baseSettings,
  };
  const failed = await loadMetaWorker({
    ...valid,
    generateReply: async () => {
      throw new Error("generation failed");
    },
    sendReply: async () => assert.fail("unexpected send"),
  });
  await failed.mod.processMetaAutoReplyQueue(1);
  assert.deepEqual(failed.events.released, []);
  const retry = failed.events.updates.findLast(
    (entry) => entry.values.status === "queued",
  );
  assert.deepEqual(retry.condition, [
    ["menaMetaAutoReplyJobs.id", "job-1"],
    ["menaMetaAutoReplyJobs.workspaceId", "ws-1"],
    ["menaMetaAutoReplyJobs.attempts", 1],
    ["menaMetaAutoReplyJobs.status", "processing"],
  ]);

  const ok = await loadMetaWorker({
    ...valid,
    generateReply: async () => "أهلاً بك!",
    sendReply: async () => ({ message_id: "mid.123" }),
  });
  await ok.mod.processMetaAutoReplyQueue(1);
  assert.equal(ok.events.completed.length, 1);
  assert.deepEqual(
    ok.events.updates.findLast((entry) => entry.values.status === "sent")
      .condition,
    [
      ["menaMetaAutoReplyJobs.id", "job-1"],
      ["menaMetaAutoReplyJobs.workspaceId", "ws-1"],
      ["menaMetaAutoReplyJobs.attempts", 1],
      ["menaMetaAutoReplyJobs.status", "sending"],
    ],
  );
  assert.ok(ok.events.markedJobs.some((j) => j.status === "sent"));
});
