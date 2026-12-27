import assert from "node:assert/strict";
import test from "node:test";
import "./test-support/ts-extension-hooks.mjs";
import {
  ASSOCIATION_FALLBACK_SLA_MS,
  decideWhatsAppAssociationFallback,
} from "./whatsapp-association-fallback.ts";

const now = new Date("2026-12-26T12:00:00Z");
const hours = (n) => n * 60 * 60_000;
const days = (n) => hours(24 * n);
const startedAt = (msAgo) => new Date(now.getTime() - msAgo);

test("the fallback waits as long as the review SLA", () => {
  assert.equal(ASSOCIATION_FALLBACK_SLA_MS, hours(48));
});

test("a bundle inside the window keeps waiting", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(hours(47)),
    anchorMessageId: "anchor",
    members: [
      { id: "anchor", hasText: true },
      { id: "photo", hasText: false },
    ],
    textsAgree: true,
    now,
  });
  assert.deepEqual(decision, { action: "wait", reason: "not_settled" });
});

test("exactly at the SLA the bundle still waits, not at it", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(hours(48)),
    anchorMessageId: "anchor",
    members: [{ id: "anchor", hasText: true }],
    textsAgree: true,
    now,
  });
  assert.deepEqual(decision, { action: "wait", reason: "not_settled" });
});

test("a job with no age is treated as new, never as settled", () => {
  for (const createdAt of [null, undefined, "", "not-a-date"]) {
    const decision = decideWhatsAppAssociationFallback({
      jobCreatedAt: createdAt,
      anchorMessageId: "anchor",
      members: [{ id: "anchor", hasText: true }],
      textsAgree: true,
      now,
    });
    assert.deepEqual(decision, { action: "wait", reason: "not_settled" });
  }
});

test("agreeing texts are read together and every photo is excluded", () => {
  // A caption plus a price line: the shape of a normal ad, and exactly what the
  // conflict was not about. Dropping the price would lose the only number the
  // merchant cares about.
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(days(12)),
    anchorMessageId: "caption",
    members: [
      { id: "caption", hasText: true },
      { id: "price", hasText: true },
      { id: "photo-a", hasText: false },
      { id: "photo-b", hasText: false },
    ],
    textsAgree: true,
    now,
  });
  assert.deepEqual(decision, {
    action: "text-only",
    sourceMessageIds: ["caption", "price"],
    excludedMessageIds: ["photo-a", "photo-b"],
    waitedMs: days(12),
    cause: "association_sla_passed",
  });
});

test("disagreeing texts fall back to the anchor alone", () => {
  // Two halves of a disputed bundle: reading either with the other would be the
  // guess this module exists to avoid. The anchor is not a guess — it is the
  // message whose extraction was requested.
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(days(3)),
    anchorMessageId: "offer-a",
    members: [
      { id: "offer-a", hasText: true },
      { id: "offer-b", hasText: true },
    ],
    textsAgree: false,
    now,
  });
  assert.deepEqual(decision, {
    action: "text-only",
    sourceMessageIds: ["offer-a"],
    excludedMessageIds: ["offer-b"],
    waitedMs: days(3),
    cause: "association_sla_passed",
  });
});

test("disagreeing texts with no anchor text keep waiting", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(days(3)),
    anchorMessageId: "photo",
    members: [
      { id: "photo", hasText: false },
      { id: "offer-a", hasText: true },
      { id: "offer-b", hasText: true },
    ],
    textsAgree: false,
    now,
  });
  assert.deepEqual(decision, { action: "wait", reason: "texts_disputed" });
});

test("a photo-only anchor is read through the single agreeing text", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(days(3)),
    anchorMessageId: "photo-a",
    members: [
      { id: "photo-a", hasText: false },
      { id: "caption", hasText: true },
      { id: "photo-b", hasText: false },
    ],
    textsAgree: true,
    now,
  });
  assert.equal(decision.action, "text-only");
  assert.deepEqual(decision.sourceMessageIds, ["caption"]);
  assert.deepEqual(decision.excludedMessageIds, ["photo-a", "photo-b"]);
});

test("a bundle with no text at all is never read", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(days(3)),
    anchorMessageId: "anchor",
    members: [
      { id: "anchor", hasText: false },
      { id: "photo", hasText: false },
    ],
    textsAgree: true,
    now,
  });
  assert.deepEqual(decision, { action: "wait", reason: "no_undisputed_text" });
});

test("an empty member list is never read", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(days(3)),
    anchorMessageId: "anchor",
    members: [],
    textsAgree: true,
    now,
  });
  assert.deepEqual(decision, { action: "wait", reason: "no_undisputed_text" });
});

test("a repeated member id counts once, in the exclusion list too", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(days(3)),
    anchorMessageId: "anchor",
    members: [
      { id: "anchor", hasText: true },
      { id: "photo", hasText: false },
      { id: "photo", hasText: false },
      { id: "  ", hasText: true },
    ],
    textsAgree: true,
    now,
  });
  assert.equal(decision.action, "text-only");
  assert.deepEqual(decision.sourceMessageIds, ["anchor"]);
  assert.deepEqual(decision.excludedMessageIds, ["photo"]);
});

test("the caller may set a shorter SLA for a test", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(hours(2)),
    anchorMessageId: "anchor",
    members: [{ id: "anchor", hasText: true }],
    textsAgree: true,
    now,
    slaMs: hours(1),
  });
  assert.equal(decision.action, "text-only");
  assert.equal(decision.waitedMs, hours(2));
});
