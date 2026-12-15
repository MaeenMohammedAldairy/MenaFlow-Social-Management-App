import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import serveModule from "./serve.js";

const {
  handleRequest,
  parseRequestUrl,
  resolveLandingUrls,
  resolveStaticFilePath,
} = serveModule;

function createMockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: "",
    writeHead(status, headers = {}) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(payload = "") {
      this.body = Buffer.isBuffer(payload)
        ? payload.toString("utf8")
        : String(payload);
    },
  };
}

test("resolveLandingUrls sanitizes hostile x-forwarded headers", () => {
  const urls = resolveLandingUrls(
    {
      "x-forwarded-proto": "javascript, https",
      "x-forwarded-host": 'evil.com"><script>alert(1)</script>',
      host: "valid.example.com",
    },
    "/",
  );
  assert.equal(urls.baseUrl, "https://localhost");
  assert.equal(urls.expsUrl, "exps://localhost/");

  const valid = resolveLandingUrls(
    {
      "x-forwarded-proto": "https, http",
      "x-forwarded-host": "app.menaflow.example:8443, proxy.internal",
    },
    "/app",
  );
  assert.equal(valid.baseUrl, "https://app.menaflow.example:8443");
  assert.equal(valid.expsUrl, "exps://app.menaflow.example:8443/app");
});

test("parseRequestUrl guards malformed Host headers and bad percent encoding", () => {
  assert.deepEqual(parseRequestUrl("/assets/app.js", undefined), {
    pathname: "/assets/app.js",
  });
  assert.deepEqual(parseRequestUrl("/assets/app.js", "bad host!!"), {
    pathname: "/assets/app.js",
  });
  assert.equal(parseRequestUrl("/%E0%A4%A", "localhost"), null);
});

test("resolveStaticFilePath blocks traversal and sibling-prefix escapes", () => {
  const root = "/tmp/static-build";
  assert.equal(resolveStaticFilePath("/", root), null);
  assert.equal(
    resolveStaticFilePath("/../etc/passwd", root),
    path.join(root, "etc/passwd"),
  );
  assert.equal(
    resolveStaticFilePath("../secret.txt", root),
    path.join(root, "secret.txt"),
  );
  assert.equal(
    resolveStaticFilePath("/assets/bundle.js", root),
    path.join(root, "assets/bundle.js"),
  );
});

test("handleRequest escapes HTML, rejects bad encoding with 400, and serves static assets & manifests", (t) => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "menaflow-serve-"));
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));

  mkdirSync(path.join(tempRoot, "ios"), { recursive: true });
  writeFileSync(
    path.join(tempRoot, "ios", "manifest.json"),
    '{"id":"ios-manifest"}',
  );
  writeFileSync(path.join(tempRoot, "app.js"), "console.log('ok');");

  const template =
    '<title>APP_NAME_PLACEHOLDER</title><a href="EXPS_URL_ATTRIBUTE_PLACEHOLDER">open</a><script>const d=EXPS_URL_JSON_PLACEHOLDER;</script>';

  const badUrlRes = createMockRes();
  handleRequest({ url: "/%E0%A4%A", headers: {} }, badUrlRes, {
    landingPageTemplate: template,
    appName: "MenaFlow",
    staticRoot: tempRoot,
    activeBasePath: "",
  });
  assert.equal(badUrlRes.statusCode, 400);

  const landingRes = createMockRes();
  handleRequest({ url: "/", headers: { host: "example.com" } }, landingRes, {
    landingPageTemplate: template,
    appName: "<MenaFlow & Co>",
    staticRoot: tempRoot,
    activeBasePath: "",
  });
  assert.equal(landingRes.statusCode, 200);
  assert.match(landingRes.body, /&lt;MenaFlow &amp; Co&gt;/);
  assert.match(landingRes.body, /exps:\/\/example\.com/);

  const manifestRes = createMockRes();
  handleRequest(
    {
      url: "/manifest",
      headers: { "expo-platform": "ios", host: "example.com" },
    },
    manifestRes,
    {
      landingPageTemplate: template,
      appName: "MenaFlow",
      staticRoot: tempRoot,
      activeBasePath: "",
    },
  );
  assert.equal(manifestRes.statusCode, 200);
  assert.equal(manifestRes.body, '{"id":"ios-manifest"}');

  const staticRes = createMockRes();
  handleRequest(
    { url: "/app.js", headers: { host: "example.com" } },
    staticRes,
    {
      landingPageTemplate: template,
      appName: "MenaFlow",
      staticRoot: tempRoot,
      activeBasePath: "",
    },
  );
  assert.equal(staticRes.statusCode, 200);
  assert.equal(
    staticRes.headers["content-type"],
    "application/javascript; charset=utf-8",
  );
});
