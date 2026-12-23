import assert from "node:assert/strict";
import test from "node:test";
import {
  PublicMediaUrlError,
  resolvePublicMediaBaseUrl,
  signedProductMediaUrl,
  signedWhatsAppMediaUrl,
  verifySignedMediaRequest,
} from "./public-media-url.ts";

test("uses the configured public media origin before the app domain", () => {
  assert.equal(
    resolvePublicMediaBaseUrl({
      configuredBase: "https://media.example.com/api",
      expoPublicDomain: "app.example.com",
    }),
    "https://media.example.com",
  );
});

test("uses a loopback request origin for local media previews even with a stale public URL", () => {
  assert.equal(
    resolvePublicMediaBaseUrl({
      configuredBase: "https://expired-tunnel.example.com",
      requestOrigin: "http://localhost:5000",
    }),
    "http://localhost:5000",
  );
  assert.equal(
    resolvePublicMediaBaseUrl({
      configuredBase: "https://expired-tunnel.example.com",
      requestOrigin: "http://127.0.0.1:8081",
    }),
    "http://127.0.0.1:8081",
  );
});

test("ignores non-loopback or malformed request origins", () => {
  assert.equal(
    resolvePublicMediaBaseUrl({
      configuredBase: "https://media.example.com",
      requestOrigin: "https://attacker.example",
    }),
    "https://media.example.com",
  );
  assert.equal(
    resolvePublicMediaBaseUrl({
      configuredBase: "https://media.example.com",
      requestOrigin: "not a URL",
    }),
    "https://media.example.com",
  );
});

test("uses the public Expo application domain as a fallback", () => {
  assert.equal(
    resolvePublicMediaBaseUrl({
      expoPublicDomain: "app.example.com",
    }),
    "https://app.example.com",
  );
});

test("returns no origin when no publicly reachable host is configured", () => {
  assert.equal(resolvePublicMediaBaseUrl({}), null);
  assert.equal(resolvePublicMediaBaseUrl({ configuredBase: "  " }), null);
  assert.equal(
    resolvePublicMediaBaseUrl({ expoPublicDomain: "localhost:5000" }),
    null,
  );
});

test("does not use app-domain fallbacks when production disallows them", () => {
  assert.equal(
    resolvePublicMediaBaseUrl({
      expoPublicDomain: "app.example.com",
      allowDeploymentFallbacks: false,
    }),
    null,
  );
});

test("falls back to a public HTTPS request origin only when nothing is configured", () => {
  assert.equal(
    resolvePublicMediaBaseUrl({ requestOrigin: "https://api.example.com" }),
    "https://api.example.com",
  );
  assert.equal(
    resolvePublicMediaBaseUrl({
      requestOrigin: "https://api.example.com",
      allowDeploymentFallbacks: false,
    }),
    "https://api.example.com",
  );
  // Plain-HTTP and credentialed public origins are never accepted.
  assert.equal(
    resolvePublicMediaBaseUrl({ requestOrigin: "http://api.example.com" }),
    null,
  );
  assert.equal(
    resolvePublicMediaBaseUrl({
      requestOrigin: "https://user:pass@api.example.com",
    }),
    null,
  );
  // A configured base still wins over the request origin.
  assert.equal(
    resolvePublicMediaBaseUrl({
      configuredBase: "https://media.example.com",
      requestOrigin: "https://api.example.com",
    }),
    "https://media.example.com",
  );
});

test("signed URL minting falls back to the request origin in production when no base is configured", () => {
  const original = {
    key: process.env.ENCRYPTION_KEY,
    base: process.env.MENA_PUBLIC_MEDIA_BASE_URL,
    nodeEnv: process.env.NODE_ENV,
  };
  try {
    process.env.ENCRYPTION_KEY = "signed-media-url-test-key";
    delete process.env.MENA_PUBLIC_MEDIA_BASE_URL;
    delete process.env.NODE_ENV;

    const url = new URL(
      signedWhatsAppMediaUrl(
        "media-fallback",
        false,
        "original",
        "https://api.example.com",
      ),
    );
    assert.equal(url.host, "api.example.com");
    assert.equal(
      verifySignedMediaRequest(
        "media-fallback",
        url.searchParams.get("expires"),
        url.searchParams.get("signature"),
      ),
      true,
    );
    // A plain-HTTP public request origin cannot mint URLs in production.
    assert.throws(
      () =>
        signedWhatsAppMediaUrl(
          "media-fallback",
          false,
          "original",
          "http://api.example.com",
        ),
      (error) =>
        error instanceof PublicMediaUrlError &&
        error.reason === "PUBLIC_MEDIA_BASE_URL_REQUIRED",
    );
  } finally {
    if (original.key === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = original.key;
    if (original.base === undefined) {
      delete process.env.MENA_PUBLIC_MEDIA_BASE_URL;
    } else {
      process.env.MENA_PUBLIC_MEDIA_BASE_URL = original.base;
    }
    if (original.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = original.nodeEnv;
  }
});

test("rejects malformed configured public media origins", () => {
  assert.throws(
    () => resolvePublicMediaBaseUrl({ configuredBase: "not a valid origin" }),
    (error) =>
      error instanceof PublicMediaUrlError &&
      error.reason === "PUBLIC_MEDIA_BASE_URL_INVALID",
  );
});

test("rejects insecure public origins and credentials embedded in the URL", () => {
  assert.throws(
    () =>
      resolvePublicMediaBaseUrl({ configuredBase: "ftp://media.example.com" }),
    (error) =>
      error instanceof PublicMediaUrlError &&
      error.reason === "PUBLIC_MEDIA_BASE_URL_INVALID",
  );
  assert.throws(
    () =>
      resolvePublicMediaBaseUrl({
        configuredBase: "https://user:pass@media.example.com",
      }),
    (error) =>
      error instanceof PublicMediaUrlError &&
      error.reason === "PUBLIC_MEDIA_BASE_URL_INVALID",
  );
});

test("a signed media URL verifies only for its own id, variant and unexpired window", () => {
  // The public-media routes serve bytes to anyone holding the URL — Meta's
  // scraper and webviews cannot carry the merchant's session — so the HMAC is
  // the whole gate. It must cover everything that selects what is served.
  const original = {
    key: process.env.ENCRYPTION_KEY,
    base: process.env.MENA_PUBLIC_MEDIA_BASE_URL,
    nodeEnv: process.env.NODE_ENV,
  };
  try {
    process.env.ENCRYPTION_KEY = "signed-media-url-test-key";
    process.env.MENA_PUBLIC_MEDIA_BASE_URL = "https://media.example.com";
    delete process.env.NODE_ENV;

    const url = new URL(signedWhatsAppMediaUrl("media-1"));
    const expires = url.searchParams.get("expires");
    const signature = url.searchParams.get("signature");
    assert.equal(url.pathname, "/api/social/whatsapp/public-media/media-1");
    assert.ok(expires && signature);
    assert.equal(verifySignedMediaRequest("media-1", expires, signature), true);

    // Another id under the same signature is refused.
    assert.equal(
      verifySignedMediaRequest("media-2", expires, signature),
      false,
    );
    // A thumbnail requested with an original's signature is refused.
    assert.equal(
      verifySignedMediaRequest("media-1", expires, signature, "thumbnail"),
      false,
    );
    // A lapsed expiry is refused even with a valid signature.
    assert.equal(
      verifySignedMediaRequest(
        "media-1",
        String(Math.floor(Date.now() / 1000) - 1),
        signature,
      ),
      false,
    );
    assert.equal(
      verifySignedMediaRequest("media-1", "not-a-number", signature),
      false,
    );

    // Each variant is signed for itself.
    const thumbnail = new URL(
      signedWhatsAppMediaUrl("media-1", false, "thumbnail"),
    );
    assert.equal(thumbnail.searchParams.get("variant"), "thumbnail");
    assert.equal(
      verifySignedMediaRequest(
        "media-1",
        thumbnail.searchParams.get("expires"),
        thumbnail.searchParams.get("signature"),
        "thumbnail",
      ),
      true,
    );

    // The product variant uses a domain-separated HMAC scope ("product") so a
    // product URL signature cannot verify on WhatsApp and vice versa.
    const product = new URL(signedProductMediaUrl("media-1", "thumbnail"));
    assert.equal(product.pathname, "/api/social/products/public-media/media-1");
    assert.equal(
      verifySignedMediaRequest(
        "media-1",
        product.searchParams.get("expires"),
        product.searchParams.get("signature"),
        "thumbnail",
        "product",
      ),
      true,
    );
    assert.equal(
      verifySignedMediaRequest(
        "media-1",
        product.searchParams.get("expires"),
        product.searchParams.get("signature"),
        "thumbnail",
        "whatsapp",
      ),
      false,
    );
    assert.equal(
      verifySignedMediaRequest(
        "media-1",
        thumbnail.searchParams.get("expires"),
        thumbnail.searchParams.get("signature"),
        "thumbnail",
        "product",
      ),
      false,
    );
  } finally {
    if (original.key === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = original.key;
    if (original.base === undefined)
      delete process.env.MENA_PUBLIC_MEDIA_BASE_URL;
    else process.env.MENA_PUBLIC_MEDIA_BASE_URL = original.base;
    if (original.nodeEnv !== undefined) process.env.NODE_ENV = original.nodeEnv;
  }
});

test("signed media verification accepts signatures from ENCRYPTION_KEY_PREVIOUS during key rotation", () => {
  const original = {
    key: process.env.ENCRYPTION_KEY,
    previous: process.env.ENCRYPTION_KEY_PREVIOUS,
    base: process.env.MENA_PUBLIC_MEDIA_BASE_URL,
    nodeEnv: process.env.NODE_ENV,
  };
  try {
    process.env.MENA_PUBLIC_MEDIA_BASE_URL = "https://media.example.com";
    delete process.env.NODE_ENV;
    process.env.ENCRYPTION_KEY = "old-encryption-key-during-rotation";
    delete process.env.ENCRYPTION_KEY_PREVIOUS;

    const url = new URL(
      signedWhatsAppMediaUrl("media-rotate", false, "thumbnail"),
    );
    const expires = url.searchParams.get("expires");
    const signature = url.searchParams.get("signature");
    assert.ok(expires && signature);

    // Rotate to a new key while keeping the previous key configured.
    process.env.ENCRYPTION_KEY = "new-encryption-key-after-rotation";
    process.env.ENCRYPTION_KEY_PREVIOUS = "old-encryption-key-during-rotation";
    assert.equal(
      verifySignedMediaRequest("media-rotate", expires, signature, "thumbnail"),
      true,
    );

    // Removing the previous key invalidates signatures created under it.
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    assert.equal(
      verifySignedMediaRequest("media-rotate", expires, signature, "thumbnail"),
      false,
    );
  } finally {
    if (original.key === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = original.key;
    if (original.previous === undefined)
      delete process.env.ENCRYPTION_KEY_PREVIOUS;
    else process.env.ENCRYPTION_KEY_PREVIOUS = original.previous;
    if (original.base === undefined)
      delete process.env.MENA_PUBLIC_MEDIA_BASE_URL;
    else process.env.MENA_PUBLIC_MEDIA_BASE_URL = original.base;
    if (original.nodeEnv !== undefined) process.env.NODE_ENV = original.nodeEnv;
  }
});

test("signed media URLs stay identical inside their bucket: originals 30m/60m TTL, thumbnails 6h/24h TTL", () => {
  const original = {
    key: process.env.ENCRYPTION_KEY,
    base: process.env.MENA_PUBLIC_MEDIA_BASE_URL,
    nodeEnv: process.env.NODE_ENV,
    now: Date.now,
  };
  try {
    process.env.ENCRYPTION_KEY = "bucket-test-key";
    process.env.MENA_PUBLIC_MEDIA_BASE_URL = "https://media.example.com";
    delete process.env.NODE_ENV;

    const baseSec = 1_800_000_000;
    // Originals keep the short policy: 30-minute buckets, 60–90 minute TTL.
    Date.now = () => (baseSec + 10) * 1000;
    const originalFirst = signedWhatsAppMediaUrl(
      "media-cache",
      false,
      "original",
    );
    const originalExpires = Number(
      new URL(originalFirst).searchParams.get("expires"),
    );
    assert.ok(originalExpires - (baseSec + 10) >= 3600);
    assert.ok(originalExpires - (baseSec + 10) <= 5400);
    Date.now = () => (baseSec + 1810) * 1000;
    assert.notEqual(
      signedWhatsAppMediaUrl("media-cache", false, "original"),
      originalFirst,
    );

    // Thumbnails live a day in 6-hour buckets so client disk caches keep
    // hitting the same URL instead of re-downloading previews hourly.
    Date.now = () => (baseSec + 10) * 1000;
    const first = signedWhatsAppMediaUrl("media-cache", false, "thumbnail");
    const firstExpires = Number(new URL(first).searchParams.get("expires"));
    assert.ok(firstExpires - (baseSec + 10) >= 86_400);
    assert.ok(firstExpires - (baseSec + 10) <= 86_400 + 21_600);

    Date.now = () => (baseSec + 1700) * 1000;
    const second = signedWhatsAppMediaUrl("media-cache", false, "thumbnail");
    assert.equal(second, first);

    // baseSec sits 7200s into its 6h bucket, so the next bucket starts at +14400.
    Date.now = () => (baseSec + 14_410) * 1000;
    const third = signedWhatsAppMediaUrl("media-cache", false, "thumbnail");
    assert.notEqual(third, first);
    assert.equal(
      Number(new URL(third).searchParams.get("expires")),
      firstExpires + 21_600,
    );
  } finally {
    Date.now = original.now;
    if (original.key === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = original.key;
    if (original.base === undefined)
      delete process.env.MENA_PUBLIC_MEDIA_BASE_URL;
    else process.env.MENA_PUBLIC_MEDIA_BASE_URL = original.base;
    if (original.nodeEnv !== undefined) process.env.NODE_ENV = original.nodeEnv;
  }
});
