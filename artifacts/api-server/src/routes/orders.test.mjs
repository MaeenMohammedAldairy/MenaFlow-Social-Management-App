import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadOrdersRouter({
  summaryRow,
  orderRows,
  createOutcome,
  captures = [],
}) {
  const routes = [];
  const table = (name) =>
    new Proxy(
      { __table: name },
      { get: (t, k) => t[k] ?? `${name}.${String(k)}` },
    );
  const tables = Object.fromEntries(
    [
      "menaMetaInboxItems",
      "menaInventoryMovements",
      "menaOrderDeliveryEvents",
      "menaOrderEvents",
      "menaOrderItems",
      "menaOrders",
      "menaWhatsAppConnections",
      "products",
    ].map((n) => [n, table(n)]),
  );

  let selectIndex = 0;
  const db = {
    select: () => {
      let tbl = "";
      const currentCall = ++selectIndex;
      const chain = {
        from: (t) => {
          tbl = t.__table;
          return chain;
        },
        where: () => chain,
        orderBy: () => chain,
        limit: () => chain,
        then: (resolve) => {
          if (tbl === "menaOrders" && currentCall === 1) {
            return resolve([summaryRow]);
          }
          if (tbl === "menaOrders") return resolve(orderRows ?? []);
          return resolve([]);
        },
      };
      return chain;
    },
  };

  globalThis.__ordersRouteTest = {
    routes,
    db,
    tables,
    createOutcome,
    captures,
  };
  const stubs = {
    "posthog.ts": `const { captures } = globalThis.__ordersRouteTest;
      export const MenaFlowEvent = { ORDER_CREATED: "order_created" };
      export const capturePostHogEvent = (event) => captures.push(event);`,
    express: `const __or = globalThis.__ordersRouteTest; export const Router = () => ({
      get: (p, ...fns) => __or.routes.push({ method: "GET", path: p, handler: fns.at(-1) }),
      post: (p, ...fns) => __or.routes.push({ method: "POST", path: p, handler: fns.at(-1) }),
      patch: (p, ...fns) => __or.routes.push({ method: "PATCH", path: p, handler: fns.at(-1) }),
    });`,
    "drizzle-orm": `const op=(...a)=>a; export const and=op,desc=op,eq=op,ilike=op,inArray=op,lt=op,or=op,sql=op;`,
    "@workspace/db": `
      const __or = globalThis.__ordersRouteTest;
      export const db = __or.db;
      export const {
        menaMetaInboxItems, menaInventoryMovements, menaOrderDeliveryEvents,
        menaOrderEvents, menaOrderItems, menaOrders, menaWhatsAppConnections, products,
      } = __or.tables;
    `,
    "owner-access": `export const requireOwnerId = () => "u1";`,
    "workspace-context": `export const requireWorkspace = (_r, _s, n) => n?.(); export const requestWorkspaceId = () => "ws-1";`,
    "order-validation": `
      export const calculateOrder = () => ({ order: { currency: "YER", total: "100", items: [] } });
      export const canTransitionDeliveryStatus = () => true;
      export const canTransitionOrderStatus = () => true;
      export const parseDeliveryUpdate = () => ({ error: "INVALID" });
      export const parseCreateOrderInput = (b) => b?.valid ? b.parsed : null;
      export const parseOrderStatus = (s) => (["draft", "confirmed"].includes(s) ? s : null);
      export const planDeliveryOrderUpdate = () => ({});
    `,
    "order-inventory": `export const lockOrderProducts = async () => new Map(); export const applyOrderInventoryChanges = async () => ({ ok: true });`,
    "order-service": `const __or = globalThis.__ordersRouteTest; export const createWorkspaceOrder = async () => __or.createOutcome;`,
    "arabic-digits": `export const normalizeArabicDigits = (s) => s;`,
  };

  try {
    const result = await build({
      entryPoints: [new URL("./orders.ts", import.meta.url).pathname],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "orders-route-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const tail = args.path.split("/").at(-1);
              const hit = stubs[args.path]
                ? args.path
                : stubs[tail]
                  ? tail
                  : null;
              return hit ? { path: hit, namespace: "or-stub" } : undefined;
            });
            builder.onLoad({ filter: /.*/, namespace: "or-stub" }, (args) => ({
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
    return routes;
  } finally {
    delete globalThis.__ordersRouteTest;
  }
}

function makeRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
}

test("orders routes validate filters/cursors and map createWorkspaceOrder domain errors", async () => {
  const routes = await loadOrdersRouter({
    summaryRow: {
      total: 4,
      draft: 2,
      confirmed: 1,
      preparing: 1,
      shipped: 0,
      completed: 0,
      cancelled: 0,
      metaDrafts: 1,
      whatsappDrafts: 1,
    },
    orderRows: [
      {
        id: "ord-1",
        orderNumber: "MF-1",
        customerName: "Ali",
        customerPhone: "777",
        deliveryAddress: "Sanaa",
        notes: null,
        sourceMetaInboxItemId: null,
        sourcePlatform: null,
        sourceConversationId: null,
        sourceWhatsAppInstanceName: null,
        metaConfirmationStatus: null,
        metaConfirmationError: null,
        metaConfirmationSentAt: null,
        whatsappConfirmationStatus: null,
        whatsappConfirmationError: null,
        whatsappConfirmationSentAt: null,
        status: "draft",
        deliveryStatus: null,
        deliveryProvider: null,
        trackingNumber: null,
        deliveryFee: null,
        collectionStatus: null,
        collectedAmount: null,
        deliveredAt: null,
        currency: "YER",
        total: "100",
        createdAt: new Date("2026-12-08T10:00:00Z"),
        updatedAt: new Date("2026-12-08T10:00:00Z"),
      },
    ],
    createOutcome: { error: "INSUFFICIENT_STOCK" },
  });

  const summaryHandler = routes.find(
    (r) => r.method === "GET" && r.path === "/social/orders/summary",
  ).handler;
  const summaryRes = makeRes();
  await summaryHandler({}, summaryRes);
  assert.equal(summaryRes.body.draft, 2);

  const listHandler = routes.find(
    (r) => r.method === "GET" && r.path === "/social/orders",
  ).handler;
  const badCursorRes = makeRes();
  await listHandler(
    { query: { cursor: "not-valid-base64-json" } },
    badCursorRes,
  );
  assert.equal(badCursorRes.statusCode, 400);

  const badStatusRes = makeRes();
  await listHandler({ query: { status: "bogus" } }, badStatusRes);
  assert.equal(badStatusRes.statusCode, 400);

  const okListRes = makeRes();
  await listHandler({ query: {} }, okListRes);
  assert.equal(okListRes.statusCode, 200);
  assert.equal(okListRes.body.orders.length, 1);

  const createHandler = routes.find(
    (r) => r.method === "POST" && r.path === "/social/orders",
  ).handler;
  const badBodyRes = makeRes();
  await createHandler({ body: { valid: false } }, badBodyRes);
  assert.equal(badBodyRes.statusCode, 400);

  const stockConflictRes = makeRes();
  await createHandler({ body: { valid: true, parsed: {} } }, stockConflictRes);
  assert.equal(stockConflictRes.statusCode, 409);
});

test("order replays return the same payload without duplicating analytics", async () => {
  const captures = [];
  const createOutcome = {
    isNew: true,
    order: { id: "order-1" },
    items: [],
    events: [],
  };
  const routes = await loadOrdersRouter({ createOutcome, captures });
  const create = routes.find(
    (r) => r.method === "POST" && r.path === "/social/orders",
  ).handler;
  const req = { body: { valid: true, parsed: { clientRequestId: "retry" } } };
  const first = makeRes();
  const replay = makeRes();
  await create(req, first);
  createOutcome.isNew = false;
  await create(req, replay);
  assert.equal(first.statusCode, 201);
  assert.deepEqual(replay.body, first.body);
  assert.deepEqual(captures, ["order_created"]);
});
