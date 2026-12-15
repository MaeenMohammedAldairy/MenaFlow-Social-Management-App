import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCrashReport,
  resolveCrashReportUrl,
  CRASH_REPORT_PATH,
} from "./crash-report.ts";

test("an unset domain disables reporting in production but defaults locally", () => {
  assert.equal(resolveCrashReportUrl(undefined, false), null);
  assert.equal(resolveCrashReportUrl("", false), null);
  assert.equal(resolveCrashReportUrl("   ", false), null);
  assert.equal(resolveCrashReportUrl(undefined, true), "http://localhost:5000");
});

test("a bare host gets https, and production refuses plaintext", () => {
  assert.equal(
    resolveCrashReportUrl("api.example.com", false),
    "https://api.example.com",
  );
  assert.equal(resolveCrashReportUrl("http://api.example.com", false), null);
  assert.equal(
    resolveCrashReportUrl("http://localhost:5000", true),
    "http://localhost:5000",
  );
  assert.equal(
    resolveCrashReportUrl("https://api.example.com/some/path?q=1", false),
    "https://api.example.com",
  );
  assert.equal(resolveCrashReportUrl("not a url", false), null);
});

test("the payload carries the diagnostic code and bounded fields", () => {
  const report = buildCrashReport({
    error: new TypeError("boom"),
    componentStack: "\n    in Screen",
    platform: "android",
    appVersion: "1.4.2",
    buildNumber: "42",
  });
  assert.match(report.code, /^MF-[0-9A-Z]{1,20}$/);
  assert.equal(report.name, "TypeError");
  assert.equal(report.message, "boom");
  assert.equal(report.platform, "android");
  assert.equal(report.appVersion, "1.4.2");
  assert.equal(report.buildNumber, "42");
  assert.ok(report.componentStack?.includes("in Screen"));
});

test("a component stack longer than the bound is truncated", () => {
  const report = buildCrashReport({
    error: new Error("boom"),
    componentStack: "x".repeat(10_000),
  });
  assert.equal(report.componentStack?.length, 4000);
});

test("control characters are stripped from free-text fields", () => {
  const report = buildCrashReport({
    error: new Error("bad\x07\x1b[31m actor"),
    platform: "and\x00roid",
  });
  assert.equal(report.message, "bad actor");
  assert.equal(report.platform, "android");
});

test("the endpoint path is stable for both sides", () => {
  assert.equal(CRASH_REPORT_PATH, "/api/diagnostics/client-errors");
});
