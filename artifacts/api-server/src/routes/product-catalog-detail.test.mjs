import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

// Exercise the actual detail handler with Drizzle-style Date values and the
// real generated response schema, including publication history dates.
test("product detail validates the serialized response rather than Date objects", async () => {
  const now = new Date("2026-12-07T12:00:00Z");
  const product = {
    id: "p1",
    ownerId: "u1",
    workspaceId: "w1",
    sku: null,
    name: "Product",
    normalizedName: null,
    category: null,
    supplierId: null,
    preferredOfferId: null,
    supplier: null,
    preferredOffer: null,
    sourceTrust: "merchant",
    lastExtractionSuggestionId: null,
    updatedBy: null,
    updatedReason: null,
    aliases: [],
    description: "Description",
    price: "100",
    currency: "YER",
    costPrice: null,
    availability: "in_stock",
    inventoryTracked: false,
    stockOnHand: 0,
    stockReserved: 0,
    lowStockThreshold: 0,
    status: "draft",
    mediaUrls: [],
    verifiedAt: null,
    createdAt: now,
    updatedAt: now,
    postTextUpdatedAt: now,
    mediaPreviews: [],
    postIds: [],
    missingFields: [],
    missingFieldMessages: [],
    publicationBlockers: [],
    publicationBlockerMessages: [],
    publicationBlocked: false,
    advisoryFields: [],
    marginLabel: null,
    marginPercent: null,
    priceLabel: "100",
    publicationText: "Product",
  };
  const history = [
    {
      productId: "p1",
      channel: "facebook",
      accountId: "a1",
      permalink: null,
      createdAt: now,
      completedAt: now,
    },
  ];
  const handlers = [];
  const table = (name) =>
    new Proxy({ name }, { get: (target, key) => target[key] ?? key });
  const tables = Object.fromEntries(
    ["products", "productPosts", "productPublicationJobs", "posts"].map(
      (name) => [name, table(name)],
    ),
  );
  const query = () => {
    let selected;
    const chain = {
      from: (value) => {
        selected = value.name;
        return chain;
      },
      where: () => chain,
      limit: () => chain,
      orderBy: () => chain,
      then: (resolve, reject) =>
        Promise.resolve(
          selected === "products"
            ? [product]
            : selected === "productPublicationJobs"
              ? history
              : [],
        ).then(resolve, reject),
    };
    return chain;
  };
  globalThis.__catalogDetailTest = {
    handlers,
    tables,
    db: { select: query, selectDistinctOn: query },
  };
  const stubs = {
    express: `export const Router=()=>({get:(...args)=>globalThis.__catalogDetailTest.handlers.push(args)});`,
    "drizzle-orm": `export const and=()=>{},desc=()=>{},eq=()=>{},ilike=()=>{},inArray=()=>{},isNull=()=>{},lt=()=>{},ne=()=>{},or=()=>{},sql=()=>{};`,
    "@workspace/db": `const f=globalThis.__catalogDetailTest; export const db=f.db; export const {products,productPosts,productPublicationJobs,posts}=f.tables;`,
    "owner-access": `export const requireOwnerId=()=>"u1";`,
    "workspace-context": `export const requireWorkspace=()=>{},requestWorkspaceId=()=>"w1";`,
    "meta-inbox-utils": `export const metaString=x=>x;`,
    "product-catalog-query": `export const DEFAULT_UNPAGINATED_PRODUCT_CAP=100,encodeProductCatalogCursor=()=>{},parseProductCatalogQuery=()=>{};`,
    "product-route-helpers": `export const mediaUrls=()=>{},mediaRequestOrigin=()=>{},productMediaPreviews=()=>{},catalogProductResponse=async p=>p,catalogProductResponses=async ps=>ps;`,
  };
  try {
    const result = await build({
      entryPoints: [new URL("./product-catalog.ts", import.meta.url).pathname],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const key = args.path.split("/").at(-1);
              const name = stubs[args.path]
                ? args.path
                : stubs[key]
                  ? key
                  : null;
              return name ? { path: name, namespace: "fixture" } : undefined;
            });
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
              contents: stubs[args.path],
              loader: "js",
            }));
          },
        },
      ],
    });
    await import(
      `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
    );
    const route = handlers.find(([path]) => path instanceof RegExp);
    assert.ok(route);
    let response;
    await route.at(-1)(
      { params: ["p1"] },
      {
        json: (value) => {
          response = value;
        },
      },
    );
    assert.equal(response.product.createdAt, now.toISOString());
    assert.equal(response.product.postTextUpdatedAt, now.toISOString());
    assert.equal(
      response.product.publicationHistory[0].completedAt,
      now.toISOString(),
    );
  } finally {
    delete globalThis.__catalogDetailTest;
  }
});
