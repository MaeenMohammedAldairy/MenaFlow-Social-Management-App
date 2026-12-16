import assert from "node:assert/strict";
import test from "node:test";
import {
  allowedClerkProxyHosts,
  clerkProxyMiddleware,
  getClerkClientIp,
  getClerkProxyHost,
  resolveClerkPublishableKey,
} from "./clerkProxyMiddleware.ts";

test("getClerkProxyHost trusts the edge proxy's last x-forwarded-host hop, not the client's first hop", () => {
  assert.equal(
    getClerkProxyHost({
      headers: {
        "x-forwarded-host": "attacker.example, menaflow.example",
        host: "internal:3000",
      },
    }),
    "menaflow.example",
  );
  assert.equal(
    getClerkProxyHost({ headers: { host: "MenaFlow.Example.:443" } }),
    "menaflow.example",
  );
  assert.equal(
    getClerkProxyHost({
      headers: { "x-forwarded-host": "evil.com@menaflow.example" },
    }),
    undefined,
  );
});

test("allowedClerkProxyHosts derives hosts only from configured HTTPS origins", () => {
  const hosts = allowedClerkProxyHosts({
    MENA_CORS_ORIGINS:
      "https://app.menaflow.example,http://insecure.example,bad",
    MENA_PUBLIC_MEDIA_BASE_URL: "https://api.menaflow.example:443/",
    MENA_CLERK_PROXY_HOSTS: "menaflow.example, evil.com@x",
  });
  assert.deepEqual([...hosts].sort(), [
    "api.menaflow.example",
    "app.menaflow.example",
    "menaflow.example",
  ]);
});

test("production Clerk proxy rejects unallowed hosts with 403 before proxying", async () => {
  const previous = {
    NODE_ENV: process.env.NODE_ENV,
    CLERK_SECRET_KEY: process.env.CLERK_SECRET_KEY,
    MENA_CORS_ORIGINS: process.env.MENA_CORS_ORIGINS,
    MENA_PUBLIC_MEDIA_BASE_URL: process.env.MENA_PUBLIC_MEDIA_BASE_URL,
    MENA_CLERK_PROXY_HOSTS: process.env.MENA_CLERK_PROXY_HOSTS,
  };
  process.env.NODE_ENV = "production";
  process.env.CLERK_SECRET_KEY = "sk_test_dummy";
  process.env.MENA_CORS_ORIGINS = "https://app.menaflow.example";
  delete process.env.MENA_PUBLIC_MEDIA_BASE_URL;
  delete process.env.MENA_CLERK_PROXY_HOSTS;
  try {
    const handler = clerkProxyMiddleware();
    const invoke = (headers) =>
      new Promise((resolve) => {
        const res = {
          statusCode: 200,
          body: null,
          status(code) {
            this.statusCode = code;
            return this;
          },
          json(payload) {
            this.body = payload;
            resolve({
              statusCode: this.statusCode,
              body: this.body,
              nextCalled: false,
            });
            return this;
          },
        };
        handler({ headers }, res, () => resolve({ nextCalled: true }));
      });

    const forged = await invoke({
      "x-forwarded-host": "attacker.example, attacker.example",
      host: "attacker.example",
    });
    assert.equal(forged.statusCode, 403);
    assert.equal(forged.body.error, "CLERK_PROXY_HOST_NOT_ALLOWED");
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("production Clerk proxy fails closed when no allowed host is configured", async () => {
  const previous = {
    NODE_ENV: process.env.NODE_ENV,
    CLERK_SECRET_KEY: process.env.CLERK_SECRET_KEY,
    MENA_CORS_ORIGINS: process.env.MENA_CORS_ORIGINS,
    MENA_PUBLIC_MEDIA_BASE_URL: process.env.MENA_PUBLIC_MEDIA_BASE_URL,
    MENA_CLERK_PROXY_HOSTS: process.env.MENA_CLERK_PROXY_HOSTS,
  };
  process.env.NODE_ENV = "production";
  process.env.CLERK_SECRET_KEY = "sk_test_dummy";
  process.env.MENA_CORS_ORIGINS = "";
  delete process.env.MENA_PUBLIC_MEDIA_BASE_URL;
  delete process.env.MENA_CLERK_PROXY_HOSTS;
  try {
    const handler = clerkProxyMiddleware();
    let result;
    handler(
      { headers: { host: "app.menaflow.example" } },
      {
        status(code) {
          result = { statusCode: code };
          return this;
        },
        json(payload) {
          result.body = payload;
        },
      },
      () => {
        result = { nextCalled: true };
      },
    );
    assert.deepEqual(result, {
      statusCode: 503,
      body: { error: "CLERK_PROXY_ALLOWED_HOSTS_MISSING" },
    });
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("getClerkClientIp forwards the edge proxy's last x-forwarded-for hop, not the client's first", () => {
  assert.equal(
    getClerkClientIp({
      headers: { "x-forwarded-for": "10.9.9.9, 198.51.100.7" },
      socket: { remoteAddress: "10.0.0.2" },
    }),
    "198.51.100.7",
  );
  assert.equal(
    getClerkClientIp({
      headers: { "x-forwarded-for": ["10.9.9.9", "198.51.100.7"] },
      socket: { remoteAddress: "10.0.0.2" },
    }),
    "198.51.100.7",
  );
  assert.equal(
    getClerkClientIp({ headers: {}, socket: { remoteAddress: "10.0.0.2" } }),
    "10.0.0.2",
  );
  assert.equal(
    getClerkClientIp({
      headers: { "x-forwarded-for": "198.51.100.7" },
      ip: "203.0.113.9",
      socket: { remoteAddress: "10.0.0.2" },
    }),
    "203.0.113.9",
  );
  assert.equal(
    getClerkClientIp({
      headers: { "x-forwarded-for": "198.51.100.7" },
      socket: { remoteAddress: "10.0.0.2" },
      app: { get: () => false },
    }),
    "10.0.0.2",
  );
  assert.equal(
    getClerkProxyHost({
      headers: {
        "x-forwarded-host": "spoofed.example",
        host: "direct.example",
      },
      app: { get: () => false },
    }),
    "direct.example",
  );
});

test("resolveClerkPublishableKey rejects empty or unallowlisted hosts and returns fallback", () => {
  const liveFallback = "pk_live_Y2xlcmsubWVuYWZsb3cuZXhhbXBsZSQ";
  const allowlist = new Set(["app.menaflow.example"]);
  assert.equal(
    resolveClerkPublishableKey({ headers: {} }, undefined),
    undefined,
  );
  assert.equal(
    resolveClerkPublishableKey({ headers: {} }, "pk_test_abc", {}, allowlist),
    "pk_test_abc",
  );
  assert.equal(
    resolveClerkPublishableKey({ headers: {} }, liveFallback, {}, allowlist),
    liveFallback,
  );
  assert.equal(
    resolveClerkPublishableKey(
      { headers: { host: "evil.example" } },
      liveFallback,
      {},
      allowlist,
    ),
    liveFallback,
  );
  const derived = resolveClerkPublishableKey(
    { headers: { host: "app.menaflow.example" } },
    liveFallback,
    {},
    allowlist,
  );
  assert.ok(derived?.startsWith("pk_live_"));
  assert.notEqual(derived, liveFallback);
});
