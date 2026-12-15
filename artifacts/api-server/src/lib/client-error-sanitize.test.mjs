import assert from "node:assert/strict";
import test from "node:test";
import {
  clientErrorReportDay,
  sanitizeClientErrorReport,
} from "./client-error-sanitize.ts";

const valid = {
  code: "MF-1A2B3",
  name: "TypeError",
  message: "Cannot read properties of undefined (reading 'map')",
  stack:
    "TypeError: Cannot read properties of undefined\n    at render (app/index.tsx:42:7)",
  componentStack: "in Screen\n    in Layout",
  platform: "android",
  appVersion: "1.4.2",
  buildNumber: "42",
};

test("a well-formed report passes through unchanged", () => {
  const report = sanitizeClientErrorReport(valid);
  assert.deepEqual(report, valid);
});

test("the code must match the mobile diagnostic shape", () => {
  assert.equal(
    sanitizeClientErrorReport({ ...valid, code: "MF-ABCDE" })?.code,
    "MF-ABCDE",
  );
  assert.equal(
    sanitizeClientErrorReport({ ...valid, code: "mf-abcde" })?.code,
    "MF-ABCDE",
  );
  assert.equal(sanitizeClientErrorReport({ ...valid, code: "hello" }), null);
  assert.equal(sanitizeClientErrorReport({ ...valid, code: "" }), null);
  assert.equal(sanitizeClientErrorReport({ ...valid, code: 42 }), null);
});

test("a missing or empty message is rejected", () => {
  assert.equal(sanitizeClientErrorReport({ ...valid, message: "" }), null);
  assert.equal(sanitizeClientErrorReport({ ...valid, message: "   " }), null);
  assert.equal(
    sanitizeClientErrorReport({ ...valid, message: undefined }),
    null,
  );
});

test("a missing name falls back to a generic Error", () => {
  const report = sanitizeClientErrorReport({ ...valid, name: "" });
  assert.equal(report?.name, "Error");
});

test("oversized fields are truncated, not rejected", () => {
  const report = sanitizeClientErrorReport({
    ...valid,
    message: "x".repeat(1000),
    stack: "y".repeat(10_000),
    componentStack: "z".repeat(10_000),
  });
  assert.equal(report?.message.length, 400);
  assert.equal(report?.stack?.length, 4000);
  assert.equal(report?.componentStack?.length, 4000);
});

test("control characters are stripped but newlines survive in the stack", () => {
  const report = sanitizeClientErrorReport({
    ...valid,
    message: "line one\x07\x1b[31m red\x1b[0m line two",
    stack: "a\nb\rc",
  });
  assert.equal(report?.message, "line one red line two");
  assert.equal(report?.stack, "a\nb\nc");
});

test("non-object bodies are rejected", () => {
  for (const body of [null, undefined, "crash", 42, [1, 2]]) {
    assert.equal(sanitizeClientErrorReport(body), null);
  }
});

test("optional fields may be absent", () => {
  const {
    stack,
    componentStack,
    platform,
    appVersion,
    buildNumber,
    ...minimal
  } = valid;
  const report = sanitizeClientErrorReport(minimal);
  assert.equal(report?.stack, null);
  assert.equal(report?.componentStack, null);
  assert.equal(report?.platform, null);
});

test("the report day is a UTC bucket", () => {
  assert.equal(
    clientErrorReportDay(new Date("2026-12-09T23:59:59Z")),
    "2026-12-09",
  );
  assert.equal(
    clientErrorReportDay(new Date("2026-12-09T00:00:01Z")),
    "2026-12-09",
  );
});
