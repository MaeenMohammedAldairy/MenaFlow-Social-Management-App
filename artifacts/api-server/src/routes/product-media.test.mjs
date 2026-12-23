import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import test from "node:test";
import { build } from "esbuild";

async function loadProductMediaRouter(
  stubs,
  routePath = "/social/products/public-media/:mediaId",
) {
  const routes = [];
  globalThis.__productMediaTest = {
    routes,
    ...stubs,
  };
  const stubMap = {
    express: `
      const __pm = globalThis.__productMediaTest;
      const router = () => ({
        get: (path, ...fns) => __pm.routes.push({ method: "GET", path, handler: fns.at(-1) }),
        post: (path, ...fns) => __pm.routes.push({ method: "POST", path, handler: fns.at(-1) }),
        delete: (path, ...fns) => __pm.routes.push({ method: "DELETE", path, handler: fns.at(-1) }),
      });
      const e = { raw: () => (_req, _res, next) => next?.() };
      export { router as Router };
      export default e;
    `,
    logger: `const __pm = globalThis.__productMediaTest; export const logger = { error: (...a) => __pm.errors?.push(a), warn: () => {}, info: () => {} };`,
    "meta-inbox-utils": `export const metaString = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);`,
    "public-media-url": `const __pm = globalThis.__productMediaTest; export const verifySignedMediaRequest = (...a) => __pm.verify(...a); export const signedProductMediaUrl = (...a) => __pm.signedProductMediaUrl(...a); export const signedMediaCacheMaxAgeSeconds=(variant)=>variant==="thumbnail"?21600:300;`,
    "whatsapp-media-storage": `
      const __pm = globalThis.__productMediaTest;
      export const createMediaJpeg = async (b) => (__pm.createMediaJpeg ? __pm.createMediaJpeg(b) : b);
      export const createSignedMediaUrl = (...a) => __pm.createSignedMediaUrl(...a);
      export const instagramJpegObjectPath = (p) => p.replace(/\\.[^/.]+$/, "") + ".ig.jpg";
      export const readMediaObject = (...a) => __pm.readMediaObject(...a);
      export const resolveWhatsAppMediaStorageRoot = () => "/tmp/nonexistent-product-media-root";
      export const storeMediaObject = (...a) => (__pm.storeMediaObject ? __pm.storeMediaObject(...a) : Promise.resolve("supabase"));
      export const thumbnailObjectPath = (p) => p + ".thumb";
    `,
    "owner-access": `export const requireOwnerId = () => "u1";`,
    "product-media-storage": `export const PRODUCT_MEDIA_TYPES = { "image/jpeg": { extension: "jpg" } }; export const storeProductMedia = async () => ({});`,
    "product-utils.ts": `
      const __pm = globalThis.__productMediaTest;
      export const parseProductMediaId = (id) => id === "valid-img" ? { mediaType: "image", extension: "jpg" } : null;
      export const productMediaInfo = (id, workspaceId) => __pm.productMediaInfo ? __pm.productMediaInfo(id, workspaceId) : (id === "valid-img" && workspaceId === "ws-1" ? { mediaType: "image", extension: "jpg", storagePath: "product-media/ws/valid.jpg" } : null);
      export const productMediaStoragePath = (id) => id === "valid-img" ? "product-media/ws/valid.jpg" : null;
    `,
    "workspace-context": `export const requireWorkspace = (_r, _s, n) => n?.(); export const requestWorkspaceId = () => "ws-1";`,
    "product-route-helpers": `export const mediaRequestOrigin = (req) => req?.get?.("host") ? req.protocol + "://" + req.get("host") : undefined; export const productMediaPreviews = async () => [];`,
  };

  try {
    const result = await build({
      entryPoints: [new URL("./product-media.ts", import.meta.url).pathname],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "product-media-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const tail = args.path.split("/").at(-1);
              const hit = stubMap[args.path]
                ? args.path
                : stubMap[tail]
                  ? tail
                  : null;
              return hit ? { path: hit, namespace: "pm-stub" } : undefined;
            });
            builder.onLoad({ filter: /.*/, namespace: "pm-stub" }, (args) => ({
              contents: stubMap[args.path],
              loader: "js",
            }));
          },
        },
      ],
    });
    await import(
      `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}#${Math.random()}`
    );
    return routes.find((r) => r.method === "GET" && r.path === routePath)
      ?.handler;
  } finally {
    delete globalThis.__productMediaTest;
  }
}

function makeMockStreamRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.headersSent = false;
  res.writableEnded = false;
  res.chunks = [];
  res.destroyedWith = null;
  res.setHeader = (k, v) => {
    res.headers[k.toLowerCase()] = v;
  };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (payload) => {
    res.headersSent = true;
    res.writableEnded = true;
    res.body = payload;
    return res;
  };
  res.send = (payload) => {
    res.headersSent = true;
    res.writableEnded = true;
    res.body = payload;
    return res;
  };
  res.write = (chunk) => {
    res.headersSent = true;
    res.chunks.push(Buffer.from(chunk));
    return true;
  };
  res.end = (chunk) => {
    res.headersSent = true;
    if (chunk) res.chunks.push(Buffer.from(chunk));
    res.writableEnded = true;
    res.emit("finish");
  };
  res.destroy = (err) => {
    res.destroyedWith = err ?? true;
    res.emit("close");
    return res;
  };
  return res;
}

test("authenticated product media URL refresh is workspace scoped and signs the requested variant", async () => {
  const signedCalls = [];
  const handler = await loadProductMediaRouter(
    {
      signedProductMediaUrl: (...args) => {
        signedCalls.push(args);
        return "https://media.example.test/fresh-thumbnail";
      },
      streamMediaObject: async () => ({ stream: Readable.from([]) }),
      readMediaObject: async () => Buffer.alloc(0),
      errors: [],
    },
    "/social/products/media/:mediaId/url",
  );
  const res = makeMockStreamRes();
  await handler(
    {
      params: { mediaId: "valid-img" },
      query: { variant: "thumbnail" },
      protocol: "https",
      get: (name) => (name === "host" ? "app.example.test" : undefined),
    },
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    url: "https://media.example.test/fresh-thumbnail",
  });
  assert.deepEqual(signedCalls, [
    ["valid-img", "thumbnail", "https://app.example.test"],
  ]);

  const outOfWorkspaceHandler = await loadProductMediaRouter(
    {
      productMediaInfo: () => null,
      signedProductMediaUrl: () => {
        throw new Error("must not sign a foreign workspace id");
      },
      streamMediaObject: async () => ({ stream: Readable.from([]) }),
      readMediaObject: async () => Buffer.alloc(0),
      errors: [],
    },
    "/social/products/media/:mediaId/url",
  );
  const outOfWorkspaceRes = makeMockStreamRes();
  await outOfWorkspaceHandler(
    { params: { mediaId: "valid-img" }, query: { variant: "thumbnail" } },
    outOfWorkspaceRes,
  );
  assert.equal(outOfWorkspaceRes.statusCode, 404);
  assert.equal(
    outOfWorkspaceRes.body?.error,
    "الوسيط غير موجود في مساحة العمل.",
  );
});

test("public product media streams via pipeline and maps Supabase 404 to 404 JSON", async (t) => {
  const prevSupabaseUrl = process.env.SUPABASE_URL;
  process.env.SUPABASE_URL = "https://proj.supabase.co";
  t.after(() => {
    if (prevSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevSupabaseUrl;
  });

  // 1. Forbidden when signature fails
  const badSigHandler = await loadProductMediaRouter({
    verify: () => false,
    createSignedMediaUrl: async () => {
      throw new Error("should-not-sign");
    },
    readMediaObject: async () => Buffer.alloc(0),
    errors: [],
  });
  const forbiddenRes = makeMockStreamRes();
  await badSigHandler(
    { params: { mediaId: "valid-img" }, query: {} },
    forbiddenRes,
  );
  assert.equal(forbiddenRes.statusCode, 403);

  // 2. Maps SUPABASE_STORAGE_READ_HTTP_404 cleanly to 404 JSON
  const notFoundHandler = await loadProductMediaRouter({
    verify: () => true,
    createSignedMediaUrl: async () => {
      throw new Error("SUPABASE_STORAGE_READ_HTTP_404");
    },
    readMediaObject: async () => Buffer.alloc(0),
    errors: [],
  });
  const notFoundRes = makeMockStreamRes();
  await notFoundHandler(
    { params: { mediaId: "valid-img" }, query: {} },
    notFoundRes,
  );
  assert.equal(notFoundRes.statusCode, 404);
  assert.equal(notFoundRes.body?.error, "ملف الوسائط غير متاح.");

  // 3. Redirects (302) directly to the Supabase signed URL with cache headers
  const redirectHandler = await loadProductMediaRouter({
    verify: () => true,
    createSignedMediaUrl: async (objectPath) => {
      assert.equal(objectPath, "product-media/ws/valid.jpg");
      return "https://example.supabase.co/storage/v1/object/sign/whatsapp-media/product-media/ws/valid.jpg?token=abc";
    },
    readMediaObject: async () => Buffer.alloc(0),
    errors: [],
  });
  const okRes = makeMockStreamRes();
  await redirectHandler({ params: { mediaId: "valid-img" }, query: {} }, okRes);
  assert.equal(okRes.statusCode, 302);
  assert.equal(okRes.headers["cross-origin-resource-policy"], "cross-origin");
  assert.equal(okRes.headers["cache-control"], "private, max-age=300");
  assert.equal(
    okRes.headers.location,
    "https://example.supabase.co/storage/v1/object/sign/whatsapp-media/product-media/ws/valid.jpg?token=abc",
  );
  assert.equal(okRes.writableEnded, true);
});

test("public product media caches derived instagram-jpeg objects and redirects cache hits", async () => {
  const prevUrl = process.env.SUPABASE_URL;
  process.env.SUPABASE_URL = "https://example.supabase.co";
  try {
    // Cache hit: 302 redirects to .ig.jpg without reading original or invoking sharp
    let originalReads = 0;
    let conversions = 0;
    const hitHandler = await loadProductMediaRouter({
      verify: () => true,
      createSignedMediaUrl: async (objectPath) => {
        assert.equal(objectPath, "product-media/ws/valid.ig.jpg");
        return "https://example.supabase.co/storage/v1/object/sign/whatsapp-media/product-media/ws/valid.ig.jpg?token=ig";
      },
      readMediaObject: async () => {
        originalReads += 1;
        return Buffer.from("orig");
      },
      createMediaJpeg: async (b) => {
        conversions += 1;
        return b;
      },
      errors: [],
    });
    const hitRes = makeMockStreamRes();
    await hitHandler(
      {
        params: { mediaId: "valid-img" },
        query: { variant: "instagram-jpeg" },
      },
      hitRes,
    );
    assert.equal(hitRes.statusCode, 302);
    assert.equal(
      hitRes.headers.location,
      "https://example.supabase.co/storage/v1/object/sign/whatsapp-media/product-media/ws/valid.ig.jpg?token=ig",
    );
    assert.equal(originalReads, 0);
    assert.equal(conversions, 0);

    // Cache miss: converts original, serves JPEG bytes, and writes .ig.jpg asynchronously
    const stored = [];
    const missHandler = await loadProductMediaRouter({
      verify: () => true,
      createSignedMediaUrl: async () => {
        throw new Error("SUPABASE_STORAGE_READ_HTTP_404");
      },
      readMediaObject: async () => Buffer.from("orig"),
      createMediaJpeg: async () => Buffer.from("converted"),
      storeMediaObject: async (p, b, ct) => {
        stored.push({ p, body: b.toString("utf8"), ct });
        return "supabase";
      },
      errors: [],
    });
    const missRes = makeMockStreamRes();
    await missHandler(
      {
        params: { mediaId: "valid-img" },
        query: { variant: "instagram-jpeg" },
      },
      missRes,
    );
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    assert.equal(missRes.statusCode, 200);
    assert.equal(missRes.headers["content-type"], "image/jpeg");
    assert.deepEqual(missRes.body, Buffer.from("converted"));
    assert.deepEqual(stored, [
      {
        p: "product-media/ws/valid.ig.jpg",
        body: "converted",
        ct: "image/jpeg",
      },
    ]);
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
  }
});
