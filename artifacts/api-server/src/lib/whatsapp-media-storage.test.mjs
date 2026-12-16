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
