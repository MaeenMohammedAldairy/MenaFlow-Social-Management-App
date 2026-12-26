import assert from "node:assert/strict";
import test from "node:test";
import "./test-support/ts-extension-hooks.mjs";
import {
  ASSOCIATION_FALLBACK_SLA_MS,
  decideWhatsAppAssociationFallback,
} from "./whatsapp-association-fallback.ts";

const now = new Date("2026-12-26T12:00:00Z");
const hours = (n) => n * 60 * 60_000;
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
    now,
  });
  assert.deepEqual(decision, { action: "wait", reason: "not_settled" });
});

test("exactly at the SLA the bundle still waits, not at it", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(hours(48)),
    anchorMessageId: "anchor",
    members: [{ id: "anchor", hasText: true }],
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
      now,
    });
    assert.deepEqual(decision, { action: "wait", reason: "not_settled" });
  }
});

test("past the SLA the anchor's own text is read and the photos are excluded", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(hours(24 * 12)),
    anchorMessageId: "anchor",
    members: [
      { id: "anchor", hasText: true },
      { id: "photo-a", hasText: false },
      { id: "photo-b", hasText: false },
    ],
    now,
  });
  assert.deepEqual(decision, {
    action: "text-only",
    sourceMessageId: "anchor",
    excludedMessageIds: ["photo-a", "photo-b"],
    waitedMs: hours(24 * 12),
    cause: "association_sla_passed",
  });
});

test("the anchor wins over a sibling that also carries text", () => {
  // Two captions and no preference would be a guess; the anchor is not a guess —
  // it is the message whose extraction the merchant asked for.
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(hours(72)),
    anchorMessageId: "anchor",
    members: [
      { id: "sibling", hasText: true },
      { id: "anchor", hasText: true },
    ],
    now,
  });
  assert.equal(decision.action, "text-only");
  assert.equal(decision.sourceMessageId, "anchor");
  assert.deepEqual(decision.excludedMessageIds, ["sibling"]);
});

test("a photo-only anchor may be read through the single text in the bundle", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(hours(72)),
    anchorMessageId: "anchor",
    members: [
      { id: "anchor", hasText: false },
      { id: "caption", hasText: true },
      { id: "photo", hasText: false },
    ],
    now,
  });
  assert.equal(decision.action, "text-only");
  assert.equal(decision.sourceMessageId, "caption");
  assert.deepEqual(decision.excludedMessageIds, ["anchor", "photo"]);
});

test("two texts and no anchor is the case that must keep waiting", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(hours(72)),
    anchorMessageId: null,
    members: [
      { id: "offer-a", hasText: true },
      { id: "offer-b", hasText: true },
    ],
    now,
  });
  assert.deepEqual(decision, { action: "wait", reason: "no_undisputed_text" });
});

test("a bundle with no text at all is never read", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(hours(72)),
    anchorMessageId: "anchor",
    members: [
      { id: "anchor", hasText: false },
      { id: "photo", hasText: false },
    ],
    now,
  });
  assert.deepEqual(decision, { action: "wait", reason: "no_undisputed_text" });
});

test("an empty member list is never read", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(hours(72)),
    anchorMessageId: "anchor",
    members: [],
    now,
  });
  assert.deepEqual(decision, { action: "wait", reason: "no_undisputed_text" });
});

test("a repeated member id counts once, in the exclusion list too", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(hours(72)),
    anchorMessageId: "anchor",
    members: [
      { id: "anchor", hasText: true },
      { id: "photo", hasText: false },
      { id: "photo", hasText: false },
      { id: "  ", hasText: true },
    ],
    now,
  });
  assert.equal(decision.action, "text-only");
  assert.deepEqual(decision.excludedMessageIds, ["photo"]);
});

test("a duplicate text without an anchor still counts as one undisputed text", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(hours(72)),
    anchorMessageId: null,
    members: [
      { id: "only", hasText: true },
      { id: "only", hasText: true },
    ],
    now,
  });
  assert.equal(decision.action, "text-only");
  assert.equal(decision.sourceMessageId, "only");
  assert.deepEqual(decision.excludedMessageIds, []);
});

test("the caller may set a shorter SLA for a test", () => {
  const decision = decideWhatsAppAssociationFallback({
    jobCreatedAt: startedAt(hours(2)),
    anchorMessageId: "anchor",
    members: [{ id: "anchor", hasText: true }],
    now,
    slaMs: hours(1),
  });
  assert.equal(decision.action, "text-only");
  assert.equal(decision.waitedMs, hours(2));
});
