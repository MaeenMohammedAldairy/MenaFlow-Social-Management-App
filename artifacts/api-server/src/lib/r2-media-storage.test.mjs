import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";

import {
  r2CreateSignedGetUrl,
  r2DeleteObject,
  r2DeleteObjectsByPrefixes,
  r2HeadObject,
  r2PutObject,
  r2StorageConfig,
  r2StorageStatus,
  r2StreamObject,
} from "./r2-media-storage.ts";

const R2_ENV_KEYS = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
  "R2_ENDPOINT",
];

const TEST_ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
const TEST_ACCESS_KEY = "test-access-key";
const TEST_SECRET_KEY = "test-secret-access-key";

async function withR2Env(overrides, fn) {
  const saved = new Map(R2_ENV_KEYS.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  for (const key of R2_ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of R2_ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function completeEnv(extra = {}) {
  return {
    R2_ACCOUNT_ID: TEST_ACCOUNT_ID,
    R2_ACCESS_KEY_ID: TEST_ACCESS_KEY,
    R2_SECRET_ACCESS_KEY: TEST_SECRET_KEY,
    ...extra,
  };
}

function headerValue(init, name) {
  const headers = init?.headers ?? {};
  const key = Object.keys(headers).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase(),
  );
  return key ? headers[key] : undefined;
}

test("r2StorageStatus distinguishes absent, incomplete, invalid and configured", async () => {
  await withR2Env({}, async () => {
    assert.deepEqual(r2StorageStatus(), { present: false });
    assert.equal(r2StorageConfig(), null);
  });

  await withR2Env({ R2_ACCESS_KEY_ID: TEST_ACCESS_KEY }, async () => {
    assert.deepEqual(r2StorageStatus(), {
      present: true,
      configured: false,
      reason: "incomplete",
    });
    assert.throws(
      () => r2StorageConfig(),
      /R2_STORAGE_CONFIGURATION_INCOMPLETE/,
    );
  });

  await withR2Env(
    completeEnv({ R2_ACCOUNT_ID: "not-an-account-id" }),
    async () => {
      assert.deepEqual(r2StorageStatus(), {
        present: true,
        configured: false,
        reason: "invalid",
      });
      assert.throws(
        () => r2StorageConfig(),
        /R2_STORAGE_CONFIGURATION_INVALID/,
      );
    },
  );

  await withR2Env(
    completeEnv({ R2_ENDPOINT: "http://localhost:9000" }),
    async () => {
      assert.deepEqual(r2StorageStatus(), {
        present: true,
        configured: false,
        reason: "insecure",
      });
    },
  );

  await withR2Env(completeEnv(), async () => {
    assert.deepEqual(r2StorageStatus(), { present: true, configured: true });
    const config = r2StorageConfig();
    assert.equal(
      config.endpoint,
      `https://${TEST_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    );
    assert.equal(config.bucket, "whatsapp-media");
    assert.equal(config.region, "auto");
  });
});

test("r2PutObject sends a SigV4-signed PUT with the payload hash and maps HTTP errors", async () => {
  await withR2Env(completeEnv(), async () => {
    const config = r2StorageConfig();
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(null, { status: 200 });
    };

    const body = Buffer.from("fake-image-bytes");
    await r2PutObject(config, "ws/obj.jpg", body, "image/jpeg");

    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      `https://${TEST_ACCOUNT_ID}.r2.cloudflarestorage.com/whatsapp-media/ws/obj.jpg`,
    );
    assert.equal(calls[0].init.method, "PUT");
    assert.equal(calls[0].init.body, body);
    const authorization = headerValue(calls[0].init, "authorization");
    assert.match(
      authorization,
      /^AWS4-HMAC-SHA256 Credential=test-access-key\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
    assert.equal(
      headerValue(calls[0].init, "x-amz-content-sha256"),
      createHash("sha256").update(body).digest("hex"),
    );
    assert.equal(headerValue(calls[0].init, "content-type"), "image/jpeg");

    globalThis.fetch = async () => new Response("quota", { status: 402 });
    await assert.rejects(
      r2PutObject(config, "ws/obj.jpg", body, "image/jpeg"),
      /R2_STORAGE_UPLOAD_HTTP_402/,
    );
  });
});

function recomputePresignedSignature(objectPath, expiresInSeconds, now) {
  const iso = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const dateStamp = iso.slice(0, 8);
  const scope = `${dateStamp}/auto/s3/aws4_request`;
  const uri = `/whatsapp-media/${objectPath.split("/").map(encodeURIComponent).join("/")}`;
  const query = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${TEST_ACCESS_KEY}/${scope}`],
    ["X-Amz-Date", iso],
    ["X-Amz-Expires", String(expiresInSeconds)],
    ["X-Amz-SignedHeaders", "host"],
  ]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  // Pre-signed canonical requests use UNSIGNED-PAYLOAD: the payload hash is
  // not transmitted, so S3/R2 reconstruct it as such when verifying.
  const canonicalRequest = [
    "GET",
    uri,
    query,
    `host:${TEST_ACCOUNT_ID}.r2.cloudflarestorage.com\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    iso,
    scope,
    createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${TEST_SECRET_KEY}`, dateStamp), "auto"), "s3"),
    "aws4_request",
  );
  return createHmac("sha256", signingKey).update(stringToSign).digest("hex");
}

test("r2CreateSignedGetUrl mints a verifiable SigV4 presigned GET URL", async () => {
  await withR2Env(completeEnv(), async () => {
    const config = r2StorageConfig();
    const now = new Date("2026-12-23T01:00:00Z");
    const url = r2CreateSignedGetUrl(config, "ws/obj.jpg", 86_400, now);
    const parsed = new URL(url);
    assert.equal(parsed.host, `${TEST_ACCOUNT_ID}.r2.cloudflarestorage.com`);
    assert.equal(parsed.pathname, "/whatsapp-media/ws/obj.jpg");
    assert.equal(
      parsed.searchParams.get("X-Amz-Algorithm"),
      "AWS4-HMAC-SHA256",
    );
    assert.equal(parsed.searchParams.get("X-Amz-Expires"), "86400");
    assert.equal(parsed.searchParams.get("X-Amz-SignedHeaders"), "host");
    assert.match(
      parsed.searchParams.get("X-Amz-Credential"),
      /^test-access-key\/20261223\/auto\/s3\/aws4_request$/,
    );
    assert.equal(
      parsed.searchParams.get("X-Amz-Signature"),
      recomputePresignedSignature("ws/obj.jpg", 86_400, now),
    );
  });
});

test("r2HeadObject maps 200/404 and rejects other statuses", async () => {
  await withR2Env(completeEnv(), async () => {
    const config = r2StorageConfig();
    globalThis.fetch = async () => new Response(null, { status: 200 });
    assert.equal(await r2HeadObject(config, "ws/obj.jpg"), true);

    globalThis.fetch = async () => new Response(null, { status: 404 });
    assert.equal(await r2HeadObject(config, "ws/obj.jpg"), false);

    globalThis.fetch = async () => new Response(null, { status: 403 });
    await assert.rejects(
      r2HeadObject(config, "ws/obj.jpg"),
      /R2_STORAGE_CHECK_HTTP_403/,
    );
  });
});

test("r2StreamObject reports missing and unsatisfied ranges and streams bytes", async () => {
  await withR2Env(completeEnv(), async () => {
    const config = r2StorageConfig();

    globalThis.fetch = async () => new Response("nope", { status: 404 });
    assert.deepEqual(await r2StreamObject(config, "ws/obj.jpg"), {
      kind: "missing",
    });

    globalThis.fetch = async () =>
      new Response(null, {
        status: 416,
        headers: { "content-range": "bytes */12" },
      });
    assert.deepEqual(
      await r2StreamObject(config, "ws/obj.jpg", { range: "bytes 100-" }),
      { kind: "unsatisfied", contentRange: "bytes */12" },
    );

    globalThis.fetch = async () =>
      new Response(Buffer.from("image-bytes"), {
        status: 200,
        headers: { "content-length": "11" },
      });
    const result = await r2StreamObject(config, "ws/obj.jpg");
    assert.equal(result.kind, "object");
    assert.equal(result.contentLength, "11");
    const chunks = [];
    for await (const chunk of result.stream) chunks.push(Buffer.from(chunk));
    assert.equal(Buffer.concat(chunks).toString(), "image-bytes");

    globalThis.fetch = async () => new Response("quota", { status: 402 });
    await assert.rejects(
      r2StreamObject(config, "ws/obj.jpg"),
      /R2_STORAGE_READ_HTTP_402/,
    );
  });
});

test("r2DeleteObject treats 404 as already gone and maps other statuses", async () => {
  await withR2Env(completeEnv(), async () => {
    const config = r2StorageConfig();
    globalThis.fetch = async () => new Response(null, { status: 404 });
    await r2DeleteObject(config, "ws/obj.jpg");

    globalThis.fetch = async () => new Response(null, { status: 500 });
    await assert.rejects(
      r2DeleteObject(config, "ws/obj.jpg"),
      /R2_STORAGE_DELETE_HTTP_500/,
    );
  });
});

test("r2DeleteObjectsByPrefixes lists then bulk-deletes keys under each prefix", async () => {
  await withR2Env(completeEnv(), async () => {
    const config = r2StorageConfig();
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).includes("?delete")) {
        return new Response("<DeleteResult/>", {
          status: 200,
          headers: { "Content-Type": "application/xml" },
        });
      }
      return new Response(
        [
          "<ListBucketResult>",
          "<Contents><Key>ws1/objects/a.jpg</Key></Contents>",
          "<Contents><Key>ws1/objects/a.thumb.webp</Key></Contents>",
          "<IsTruncated>false</IsTruncated>",
          "</ListBucketResult>",
        ].join(""),
        { status: 200, headers: { "Content-Type": "application/xml" } },
      );
    };

    await r2DeleteObjectsByPrefixes(config, ["ws1"]);

    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /list-type=2/);
    assert.match(calls[0].url, /prefix=ws1%2F/);
    assert.equal(calls[1].init.method, "POST");
    assert.match(calls[1].url, /\?delete$/);
    assert.match(calls[1].init.body, /<Key>ws1\/objects\/a\.jpg<\/Key>/);
    assert.match(
      calls[1].init.body,
      /<Key>ws1\/objects\/a\.thumb\.webp<\/Key>/,
    );
    assert.ok(headerValue(calls[1].init, "content-md5"));

    // Empty listing: no bulk-delete call at all.
    calls.length = 0;
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(
        "<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>",
        {
          status: 200,
        },
      );
    };
    await r2DeleteObjectsByPrefixes(config, ["ws-empty"]);
    assert.equal(calls.length, 1);
  });
});
