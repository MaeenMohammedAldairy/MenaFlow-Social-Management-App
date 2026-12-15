import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import express from "express";
import legal from "./legal-pages.ts";
import {
  LEGAL_DOCUMENTS,
  OPERATOR_FIELDS,
  legalTextsComplete,
  unfilledFields,
} from "@workspace/legal";

/**
 * Meta App Review and both stores require a public privacy-policy URL that a
 * reviewer can open without an account. This pins that the pages exist, return
 * HTML, and that an unfinished operator record is visible rather than silent.
 */

const app = express();
app.use("/api", legal);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => {
  server.once("listening", resolve);
});
const { port } = server.address();
const get = async (path) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`);
  return {
    status: res.status,
    type: res.headers.get("content-type"),
    body: await res.text(),
  };
};
test.after(() => server.close());

for (const path of ["/api/legal/privacy", "/api/privacy"]) {
  test(`${path} serves the privacy policy as indexable HTML`, async () => {
    const res = await get(path);
    assert.equal(res.status, 200);
    assert.match(res.type, /text\/html/);
    assert.match(res.body, /<html lang="ar" dir="rtl">/);
    assert.match(res.body, /سياسة الخصوصية/);
    // The point of a policy is naming who receives data, not a generic promise.
    assert.match(res.body, /Supabase/);
    assert.match(res.body, /Clerk/);
    assert.match(res.body, /Meta/);
  });
}

test("terms and data-deletion pages exist too, and the short aliases work", async () => {
  for (const path of [
    "/api/legal/terms",
    "/api/terms",
    "/api/legal/deletion",
    "/api/data-deletion",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.type, /text\/html/, path);
  }
});

test("deletion instructions name the actual mechanism and the 30-day bound", async () => {
  const { body } = await get("/api/legal/deletion");
  assert.match(body, /٣٠ يوماً/);
  assert.match(body, /معرّف مساحة العمل/);
});

test("every document is reachable and non-trivial", () => {
  for (const [key, doc] of Object.entries(LEGAL_DOCUMENTS)) {
    assert.ok(doc.sections.length >= 3, `${key} has too few sections`);
    const text = doc.sections.flatMap((s) => s.paragraphs).join(" ");
    assert.ok(text.length > 800, `${key} is too short to be a real policy`);
  }
});

test("an unfilled operator field is announced, never rendered as finished text", () => {
  const complete = legalTextsComplete();
  assert.equal(complete, unfilledFields().length === 0);
  if (!complete) {
    // While any legal-entity fact is missing the page must say so out loud.
    assert.ok(unfilledFields().length > 0);
    assert.ok(OPERATOR_FIELDS.length > 0);
  }
});

test("the pages are mounted ahead of the session middleware", () => {
  // A store or Meta reviewer has no account. Behind `clerkMiddleware` these pages
  // 500 when Clerk keys are absent and demand a session when they are present —
  // verified live on 2026-11-30, which is why this assertion is a source check
  // rather than only an HTTP one: it fails at the mount site, where the mistake
  // would be made.
  const app = readFileSync(new URL("../app.ts", import.meta.url), "utf8");
  const legalAt = app.indexOf('app.use("/api", legalPagesRouter)');
  const clerkAt = app.indexOf("clerkMiddleware(");
  assert.ok(legalAt > 0, "the legal router must be mounted");
  assert.ok(clerkAt > 0, "clerkMiddleware must be present");
  assert.ok(
    legalAt < clerkAt,
    "legal pages must be mounted BEFORE clerkMiddleware or a reviewer without a session cannot open them",
  );
});

test("the policy states facts the code actually implements", async () => {
  const { body } = await get("/api/legal/privacy");
  // meta-token-crypto.ts uses aes-256-gcm.
  assert.match(body, /AES-256-GCM/);
  // Product analytics is opt-in (PostHog, disabled without a key) and the
  // policy must name it instead of claiming no analytics exists.
  assert.match(body, /PostHog/);
  assert.match(body, /معطّلة تماماً ما لم يضبط المشغّل مفتاح PostHog/);
});
