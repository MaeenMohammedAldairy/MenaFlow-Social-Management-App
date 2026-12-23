import assert from "node:assert/strict";
import test from "node:test";
import { createSignedMediaUrl } from "./whatsapp-media-storage.ts";

test("createSignedMediaUrl signs via Supabase, caches results, maps 404/400, and rejects foreign origins", async () => {
  const originalEnv = {
    url: process.env.SUPABASE_URL,
    key: process.env.SUPABASE_SERVICE_ROLE_KEY,
    bucket: process.env.SUPABASE_STORAGE_BUCKET,
  };
  const originalFetch = globalThis.fetch;
  const calls = [];
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
  process.env.SUPABASE_STORAGE_BUCKET = "whatsapp-media";

  try {
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), method: init?.method, body: init?.body });
      if (String(url).includes("missing.jpg")) {
        return new Response("not found", { status: 400 });
      }
      if (String(url).includes("evil.jpg")) {
        return new Response(
          JSON.stringify({ signedURL: "https://attacker.example/evil.jpg" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          signedURL:
            "/object/sign/whatsapp-media/ws/obj.jpg?token=signed-token-1",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const first = await createSignedMediaUrl("ws/obj.jpg", 3600);
    const second = await createSignedMediaUrl("ws/obj.jpg", 3600);
    assert.equal(
      first,
      "https://example.supabase.co/storage/v1/object/sign/whatsapp-media/ws/obj.jpg?token=signed-token-1",
    );
    assert.equal(second, first);
    assert.equal(calls.length, 1, "second call must hit the in-memory cache");
    assert.equal(
      calls[0].url,
      "https://example.supabase.co/storage/v1/object/sign/whatsapp-media/ws/obj.jpg",
    );
    assert.equal(calls[0].method, "POST");
    assert.deepEqual(JSON.parse(calls[0].body), { expiresIn: 3600 });

    await assert.rejects(
      createSignedMediaUrl("ws/missing.jpg", 3600),
      /SUPABASE_STORAGE_READ_HTTP_400/,
    );
    await assert.rejects(
      createSignedMediaUrl("ws/evil.jpg", 3600),
      /SUPABASE_STORAGE_SIGN_ORIGIN_MISMATCH/,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnv.url === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalEnv.url;
    if (originalEnv.key === undefined) {
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    } else {
      process.env.SUPABASE_SERVICE_ROLE_KEY = originalEnv.key;
    }
    if (originalEnv.bucket === undefined) {
      delete process.env.SUPABASE_STORAGE_BUCKET;
    } else {
      process.env.SUPABASE_STORAGE_BUCKET = originalEnv.bucket;
    }
  }
});

test("thumbnailObjectPath and instagramJpegObjectPath handle extensionless paths without truncating", async () => {
  const { instagramJpegObjectPath, thumbnailObjectPath } =
    await import("./whatsapp-media-storage.ts");
  assert.equal(thumbnailObjectPath("ws/abc123.jpg"), "ws/abc123.thumb.webp");
  assert.equal(thumbnailObjectPath("ws/abc123"), "ws/abc123.thumb.webp");
  assert.equal(instagramJpegObjectPath("ws/abc123.png"), "ws/abc123.ig.jpg");
  assert.equal(instagramJpegObjectPath("ws/abc123"), "ws/abc123.ig.jpg");
});

test("readMediaObject aborts with MEDIA_OBJECT_TOO_LARGE when payload exceeds maxBytes", async () => {
  const { readMediaObject } = await import("./whatsapp-media-storage.ts");
  const originalEnv = {
    url: process.env.SUPABASE_URL,
    key: process.env.SUPABASE_SERVICE_ROLE_KEY,
    bucket: process.env.SUPABASE_STORAGE_BUCKET,
  };
  const originalFetch = globalThis.fetch;
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
  process.env.SUPABASE_STORAGE_BUCKET = "whatsapp-media";
  try {
    globalThis.fetch = async () =>
      new Response(new Uint8Array(64), {
        status: 200,
        headers: { "content-length": "64" },
      });
    await assert.rejects(
      readMediaObject("ws/big.bin", undefined, 32),
      /MEDIA_OBJECT_TOO_LARGE/,
    );
    const ok = await readMediaObject("ws/big.bin", undefined, 64);
    assert.equal(ok.length, 64);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnv.url === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalEnv.url;
    if (originalEnv.key === undefined) {
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    } else {
      process.env.SUPABASE_SERVICE_ROLE_KEY = originalEnv.key;
    }
    if (originalEnv.bucket === undefined) {
      delete process.env.SUPABASE_STORAGE_BUCKET;
    } else {
      process.env.SUPABASE_STORAGE_BUCKET = originalEnv.bucket;
    }
  }
});

// ---------------------------------------------------------------------------
// Dual-provider routing (R2 primary, Supabase fallback for legacy objects)
// ---------------------------------------------------------------------------

const DUAL_STORAGE_ENV_KEYS = [
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_STORAGE_BUCKET",
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
  "R2_ENDPOINT",
];
const DUAL_R2_ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
const DUAL_R2_ENV = {
  R2_ACCOUNT_ID: DUAL_R2_ACCOUNT_ID,
  R2_ACCESS_KEY_ID: "test-access-key",
  R2_SECRET_ACCESS_KEY: "test-secret-access-key",
};
const DUAL_SUPABASE_ENV = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test",
  SUPABASE_STORAGE_BUCKET: "whatsapp-media",
};

function isR2RequestUrl(value) {
  return (
    new URL(String(value)).hostname ===
    `${DUAL_R2_ACCOUNT_ID}.r2.cloudflarestorage.com`
  );
}

async function withDualStorageEnv(overrides, fetchImpl, fn) {
  const saved = new Map(
    DUAL_STORAGE_ENV_KEYS.map((key) => [key, process.env[key]]),
  );
  const originalFetch = globalThis.fetch;
  for (const key of DUAL_STORAGE_ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  globalThis.fetch = fetchImpl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of DUAL_STORAGE_ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("storeMediaObject writes to R2 and returns 'r2' when R2 is configured", async () => {
  const { storeMediaObject } = await import("./whatsapp-media-storage.ts");
  const calls = [];
  await withDualStorageEnv(
    { ...DUAL_SUPABASE_ENV, ...DUAL_R2_ENV },
    async (url, init) => {
      calls.push({ url: String(url), method: init?.method });
      return new Response(null, { status: 200 });
    },
    async () => {
      const provider = await storeMediaObject(
        "ws/r2-write.jpg",
        Buffer.from("bytes"),
        "image/jpeg",
      );
      assert.equal(provider, "r2");
    },
  );
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    `https://${DUAL_R2_ACCOUNT_ID}.r2.cloudflarestorage.com/whatsapp-media/ws/r2-write.jpg`,
  );
  assert.equal(calls[0].method, "PUT");
});

test("createSignedMediaUrl prefers an R2 presigned URL when the object is in R2", async () => {
  const calls = [];
  const url = await withDualStorageEnv(
    { ...DUAL_SUPABASE_ENV, ...DUAL_R2_ENV },
    async (reqUrl, init) => {
      calls.push({ url: String(reqUrl), method: init?.method });
      return new Response(null, { status: 200 });
    },
    () => createSignedMediaUrl("ws/r2-signed.jpg", 86_400),
  );
  assert.ok(
    url.startsWith(
      `https://${DUAL_R2_ACCOUNT_ID}.r2.cloudflarestorage.com/whatsapp-media/ws/r2-signed.jpg?`,
    ),
  );
  assert.match(url, /X-Amz-Signature=[0-9a-f]{64}/);
  assert.equal(
    calls.length,
    1,
    "only the R2 HEAD probe, no Supabase sign call",
  );
  assert.equal(calls[0].method, "HEAD");
});

test("createSignedMediaUrl falls back to Supabase signing for pre-switch objects", async () => {
  const calls = [];
  const url = await withDualStorageEnv(
    { ...DUAL_SUPABASE_ENV, ...DUAL_R2_ENV },
    async (reqUrl, init) => {
      calls.push({ url: String(reqUrl), method: init?.method });
      if (isR2RequestUrl(reqUrl)) {
        return new Response(null, { status: 404 });
      }
      return new Response(
        JSON.stringify({
          signedURL:
            "/object/sign/whatsapp-media/ws/r2-fallback.jpg?token=legacy",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
    () => createSignedMediaUrl("ws/r2-fallback.jpg", 3600),
  );
  assert.equal(
    url,
    "https://example.supabase.co/storage/v1/object/sign/whatsapp-media/ws/r2-fallback.jpg?token=legacy",
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, "HEAD");
  assert.equal(calls[1].method, "POST");
});

test("readMediaObject and hasMediaObject fall back to Supabase on an R2 miss", async () => {
  const { hasMediaObject, readMediaObject } =
    await import("./whatsapp-media-storage.ts");
  await withDualStorageEnv(
    { ...DUAL_SUPABASE_ENV, ...DUAL_R2_ENV },
    async (reqUrl, init) => {
      if (isR2RequestUrl(reqUrl)) {
        return new Response("missing", { status: 404 });
      }
      if (init?.method === "HEAD") return new Response(null, { status: 200 });
      return new Response(Buffer.from("legacy-bytes"), { status: 200 });
    },
    async () => {
      const bytes = await readMediaObject("ws/legacy-read.jpg");
      assert.equal(bytes.toString(), "legacy-bytes");
      assert.equal(await hasMediaObject("ws/legacy-read.jpg"), true);
    },
  );

  await withDualStorageEnv(
    { ...DUAL_SUPABASE_ENV, ...DUAL_R2_ENV },
    async () => new Response(null, { status: 404 }),
    async () => {
      assert.equal(await hasMediaObject("ws/nowhere.jpg"), false);
    },
  );
});

test("mediaStorageConfigurationStatus accepts complete R2 alone and rejects partial R2", async () => {
  const { mediaStorageConfigurationStatus } =
    await import("./whatsapp-media-storage.ts");
  const noopFetch = async () => new Response(null, { status: 200 });

  await withDualStorageEnv({ ...DUAL_R2_ENV }, noopFetch, async () => {
    assert.deepEqual(mediaStorageConfigurationStatus(), { configured: true });
  });

  await withDualStorageEnv(
    { ...DUAL_SUPABASE_ENV, R2_ACCESS_KEY_ID: "lonely-key" },
    noopFetch,
    async () => {
      assert.deepEqual(mediaStorageConfigurationStatus(), {
        configured: false,
        reason: "incomplete",
      });
    },
  );
});

test("signed URL, existence check, and read fall back to Supabase when the R2 probe fails", async () => {
  const { hasMediaObject, readMediaObject } =
    await import("./whatsapp-media-storage.ts");
  await withDualStorageEnv(
    { ...DUAL_SUPABASE_ENV, ...DUAL_R2_ENV },
    async (reqUrl, init) => {
      if (isR2RequestUrl(reqUrl)) {
        // E.g. a write-only token: every read probe is denied.
        return new Response("forbidden", { status: 403 });
      }
      if (init?.method === "HEAD") return new Response(null, { status: 200 });
      if (init?.method === "POST") {
        return new Response(
          JSON.stringify({
            signedURL:
              "/object/sign/whatsapp-media/ws/probe-fails.jpg?token=legacy",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(Buffer.from("legacy-bytes"), { status: 200 });
    },
    async () => {
      const url = await createSignedMediaUrl("ws/probe-fails.jpg", 3600);
      assert.equal(
        url,
        "https://example.supabase.co/storage/v1/object/sign/whatsapp-media/ws/probe-fails.jpg?token=legacy",
      );
      assert.equal(await hasMediaObject("ws/probe-fails.jpg"), true);
      const bytes = await readMediaObject("ws/probe-fails.jpg");
      assert.equal(bytes.toString(), "legacy-bytes");
    },
  );
});
