import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Writable } from "node:stream";
import serveModule from "./serve.js";

const {
  handleRequest,
  parseRequestUrl,
  resolveLandingUrls,
  resolveStaticFilePath,
} = serveModule;

function createMockRes() {
  const chunks = [];
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      callback();
    },
  });
  stream.on("finish", () => {
    stream.body = Buffer.concat(chunks).toString("utf8");
    resolveDone();
  });
  stream.statusCode = 0;
  stream.headers = {};
  stream.headersSent = false;
  stream.body = "";
  stream.done = done;
  stream.writeHead = (status, headers = {}) => {
    stream.statusCode = status;
    stream.headers = headers;
    stream.headersSent = true;
  };
  return stream;
}

test("resolveLandingUrls ignores untrusted x-forwarded headers, uses the last hop when trusted, and enforces allowlists", () => {
  const untrusted = resolveLandingUrls(
    {
      "x-forwarded-proto": "http",
      "x-forwarded-host": "evil.example",
      host: "valid.example.com",
    },
    "/",
  );
  assert.equal(untrusted.baseUrl, "https://valid.example.com");
  assert.equal(untrusted.expsUrl, "exps://valid.example.com/");

  const trustedHostile = resolveLandingUrls(
    {
      "x-forwarded-proto": "javascript, https",
      "x-forwarded-host": 'evil.com"><script>alert(1)</script>',
      host: "valid.example.com",
    },
    "/",
    { trustForwarded: true },
  );
  assert.equal(trustedHostile.baseUrl, "https://localhost");

  const trustedValid = resolveLandingUrls(
    {
      "x-forwarded-proto": "http, https",
      "x-forwarded-host": "spoofed.example, app.menaflow.example:8443",
    },
    "/app",
    { allowedHosts: new Set(["app.menaflow.example:8443"]) },
  );
  assert.equal(trustedValid.baseUrl, "https://app.menaflow.example:8443");
  assert.equal(trustedValid.expsUrl, "exps://app.menaflow.example:8443/app");

  const blocked = resolveLandingUrls(
    { "x-forwarded-host": "other.example" },
    "/",
    { allowedHosts: new Set(["app.menaflow.example"]) },
  );
  assert.equal(blocked.baseUrl, "https://localhost");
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

test("handleRequest escapes HTML, rejects bad encoding with 400, blocks .map, and streams static assets & manifests", async (t) => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "menaflow-serve-"));
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));

  mkdirSync(path.join(tempRoot, "ios"), { recursive: true });
  writeFileSync(
    path.join(tempRoot, "ios", "manifest.json"),
    '{"id":"ios-manifest"}',
  );
  writeFileSync(path.join(tempRoot, "app.js"), "console.log('ok');");
  writeFileSync(path.join(tempRoot, "app.js.map"), "{}");

  const template =
    '<title>APP_NAME_PLACEHOLDER</title><a href="EXPS_URL_ATTRIBUTE_PLACEHOLDER">open</a><script>const d=EXPS_URL_JSON_PLACEHOLDER;</script>';

  const badUrlRes = createMockRes();
  handleRequest({ url: "/%E0%A4%A", headers: {} }, badUrlRes, {
    landingPageTemplate: template,
    appName: "MenaFlow",
    staticRoot: tempRoot,
    activeBasePath: "",
  });
  await badUrlRes.done;
  assert.equal(badUrlRes.statusCode, 400);

  const landingRes = createMockRes();
  handleRequest({ url: "/", headers: { host: "example.com" } }, landingRes, {
    landingPageTemplate: template,
    appName: "<MenaFlow & Co>",
    staticRoot: tempRoot,
    activeBasePath: "",
  });
  await landingRes.done;
  assert.equal(landingRes.statusCode, 200);
  assert.equal(landingRes.headers["x-content-type-options"], "nosniff");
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
  await manifestRes.done;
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
  await staticRes.done;
  assert.equal(staticRes.statusCode, 200);
  assert.equal(
    staticRes.headers["content-type"],
    "application/javascript; charset=utf-8",
  );
  assert.equal(staticRes.headers["x-content-type-options"], "nosniff");
  assert.equal(staticRes.headers["cache-control"], "public, max-age=3600");
  assert.equal(staticRes.body, "console.log('ok');");

  const mapRes = createMockRes();
  handleRequest(
    { url: "/app.js.map", headers: { host: "example.com" } },
    mapRes,
    {
      landingPageTemplate: template,
      appName: "MenaFlow",
      staticRoot: tempRoot,
      activeBasePath: "",
    },
  );
  await mapRes.done;
  assert.equal(mapRes.statusCode, 404);
});
