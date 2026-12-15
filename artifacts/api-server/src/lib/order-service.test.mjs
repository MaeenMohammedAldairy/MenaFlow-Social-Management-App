import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadOrderService({ txMock, notifyCalls }) {
  const table = (name) =>
    new Proxy(
      { __table: name },
      { get: (target, key) => target[key] ?? `${name}.${String(key)}` },
    );
  const tables = Object.fromEntries(
    [
      "menaMetaInboxItems",
      "menaOrderEvents",
      "menaOrderItems",
      "menaOrders",
      "menaWhatsAppConnections",
      "menaWhatsAppDirectMessages",
      "products",
    ].map((name) => [name, table(name)]),
  );
  globalThis.__orderServiceTest = {
    db: { transaction: (fn) => fn(txMock) },
    tables,
    notifyNewOrder: async (payload) => {
      notifyCalls.push(payload);
    },
  };
  const stubs = {
    "drizzle-orm": `export const and=(...a)=>a, eq=(...a)=>a, gt=(...a)=>a, inArray=(...a)=>a;`,
    "@workspace/db": `
      const f = globalThis.__orderServiceTest;
      export const db = f.db;
      export const {
        menaMetaInboxItems, menaOrderEvents, menaOrderItems, menaOrders,
        menaWhatsAppConnections, menaWhatsAppDirectMessages, products,
      } = f.tables;
    `,
    "push-notifications": `const __os = globalThis.__orderServiceTest; export const notifyNewOrder = (...a) => __os.notifyNewOrder(...a);`,
    "meta-order-messages": `export const formatMetaOrderAmount = (total, ccy) => total + " " + ccy;`,
    "order-validation": `
      export const calculateOrder = (items, selected) => {
        if (selected[0]?.availability === "out_of_stock") return { error: "PRODUCT_UNAVAILABLE" };
        return {
          order: {
            currency: "YER",
            total: "2000",
            items: items.map((i) => ({ productId: i.productId, productName: "Item", productSku: null, quantity: i.quantity, unitPrice: "1000", lineTotal: "2000" })),
          },
        };
      };
    `,
  };
  try {
    const result = await build({
      entryPoints: [new URL("./order-service.ts", import.meta.url).pathname],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "order-service-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const tail = args.path.split("/").at(-1);
              const hit = stubs[args.path]
                ? args.path
                : stubs[tail]
                  ? tail
                  : null;
              return hit ? { path: hit, namespace: "os-stub" } : undefined;
            });
            builder.onLoad({ filter: /.*/, namespace: "os-stub" }, (args) => ({
              contents: stubs[args.path],
              loader: "js",
            }));
          },
        },
      ],
    });
    return await import(
      `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}#${Math.random()}`
    );
  } finally {
    delete globalThis.__orderServiceTest;
  }
}

function baseInput() {
  return {
    clientRequestId: "req-1",
    customerName: "أحمد",
    customerPhone: "777000001",
    deliveryAddress: "صنعاء",
    notes: null,
    items: [{ productId: "prod-1", quantity: 2 }],
  };
}

test("createWorkspaceOrder suppresses duplicate notification on idempotency replay and notifies once on new order", async () => {
  const replayNotify = [];
  const replayService = await loadOrderService({
    notifyCalls: replayNotify,
    txMock: {
      select() {
        let tbl = "";
        const chain = {
          from: (t) => {
            tbl = t.__table;
            return chain;
          },
          where: () => chain,
          limit: () => chain,
          orderBy: () => chain,
          then: (resolve) => {
            if (tbl === "menaOrders")
              return resolve([
                {
                  id: "ord-existing",
                  customerName: "أحمد",
                  total: "2000",
                  currency: "YER",
                },
              ]);
            return resolve([]);
          },
        };
        return chain;
      },
    },
  });
  const replayResult = await replayService.createWorkspaceOrder(
    baseInput(),
    "u1",
    "ws1",
  );
  assert.equal(replayResult.order.id, "ord-existing");
  assert.equal(replayNotify.length, 0);

  // Missing product returns PRODUCT_NOT_FOUND
  const missingNotify = [];
  const missingService = await loadOrderService({
    notifyCalls: missingNotify,
    txMock: {
      select() {
        let tbl = "";
        const chain = {
          from: (t) => {
            tbl = t.__table;
            return chain;
          },
          where: () => chain,
          limit: () => chain,
          then: (resolve) => resolve(tbl === "products" ? [] : []),
        };
        return chain;
      },
    },
  });
  assert.deepEqual(
    await missingService.createWorkspaceOrder(baseInput(), "u1", "ws1"),
    { error: "PRODUCT_NOT_FOUND" },
  );

  // New order creates rows and fires notifyNewOrder post-commit
  const createdNotify = [];
  const createService = await loadOrderService({
    notifyCalls: createdNotify,
    txMock: {
      select() {
        let tbl = "";
        const chain = {
          from: (t) => {
            tbl = t.__table;
            return chain;
          },
          where: () => chain,
          limit: () => chain,
          then: (resolve) =>
            resolve(
              tbl === "products"
                ? [
                    {
                      id: "prod-1",
                      availability: "in_stock",
                      price: "1000",
                      currency: "YER",
                    },
                  ]
                : [],
            ),
        };
        return chain;
      },
      insert(tbl) {
        let inserted;
        const chain = {
          values: (v) => {
            inserted = v;
            return chain;
          },
          onConflictDoNothing: () => chain,
          returning: async () =>
            Array.isArray(inserted)
              ? inserted
              : [tbl.__table === "menaOrders" ? { ...inserted } : inserted],
        };
        return chain;
      },
    },
  });
  const createdResult = await createService.createWorkspaceOrder(
    baseInput(),
    "u1",
    "ws1",
  );
  assert.equal(createdResult.order.total, "2000");
  assert.equal(createdNotify.length, 1);
  assert.equal(createdNotify[0].totalLabel, "2000 YER");
});
