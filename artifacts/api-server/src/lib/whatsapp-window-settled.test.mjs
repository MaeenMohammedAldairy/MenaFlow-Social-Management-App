/**
 * B5 — `window_settled` (approved decision #3, 2026-12-17): 90 minutes,
 * configurable. Its end is a review card — never an automatic link («بطاقة
 * مراجعة أبدًا لا ربط آلي»).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const {
  DEFAULT_WHATSAPP_WINDOW_SETTLED_MS,
  MAX_WHATSAPP_WINDOW_SETTLED_MS,
  resolveWhatsAppWindowSettledMs,
  resolveWhatsAppWindowSettledGate,
  isWhatsAppPairWindowSettled,
} = await import("./whatsapp-product-bundle-settle.ts?run=b5");

test("window_settled defaults to the approved 90 minutes and is configurable per env", () => {
  assert.equal(DEFAULT_WHATSAPP_WINDOW_SETTLED_MS, 90 * 60_000);
  assert.equal(resolveWhatsAppWindowSettledMs({}), 90 * 60_000);
  assert.equal(
    resolveWhatsAppWindowSettledMs({ WHATSAPP_WINDOW_SETTLED_MINUTES: "30" }),
    30 * 60_000,
  );
  // garbage falls back to the approved default; a runaway value is capped
  assert.equal(
    resolveWhatsAppWindowSettledMs({ WHATSAPP_WINDOW_SETTLED_MINUTES: "abc" }),
    90 * 60_000,
  );
  assert.equal(
    resolveWhatsAppWindowSettledMs({
      WHATSAPP_WINDOW_SETTLED_MINUTES: "99999",
    }),
    MAX_WHATSAPP_WINDOW_SETTLED_MS,
  );
});

test("the settle gate ages the offer from its oldest side and settles exactly at the horizon", () => {
  const arrivedAt = new Date("2026-12-18T10:00:00.000Z");
  const justBefore = new Date("2026-12-18T11:29:59.999Z");
  const atHorizon = new Date("2026-12-18T11:30:00.000Z");
  const open = resolveWhatsAppWindowSettledGate({
    oldestArrivedAt: arrivedAt,
    now: justBefore,
  });
  assert.equal(open.settled, false);
  assert.equal(open.settleAt.toISOString(), "2026-12-18T11:30:00.000Z");
  assert.equal(
    resolveWhatsAppWindowSettledGate({
      oldestArrivedAt: arrivedAt,
      now: atHorizon,
    }).settled,
    true,
  );
});

test("an arrival we cannot age is an active offer: the wait side keeps waiting", () => {
  const gate = resolveWhatsAppWindowSettledGate({ oldestArrivedAt: null });
  assert.equal(gate.settled, false);
  const gate2 = resolveWhatsAppWindowSettledGate({
    oldestArrivedAt: "not-a-date",
  });
  assert.equal(gate2.settled, false);
});

test("auto-link side: a pair is barred once either side is stale, and an unageable pair is never auto-linked", () => {
  const fresh = new Date().toISOString();
  const stale = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
  // both fresh → the window is open
  assert.equal(
    isWhatsAppPairWindowSettled({
      sourceArrivedAt: fresh,
      candidateArrivedAt: fresh,
    }),
    false,
  );
  // the clock runs from the oldest side: one stale side settles the pair
  assert.equal(
    isWhatsAppPairWindowSettled({
      sourceArrivedAt: fresh,
      candidateArrivedAt: stale,
    }),
    true,
  );
  // a pair whose age cannot be read could be settled — it goes to review
  assert.equal(
    isWhatsAppPairWindowSettled({
      sourceArrivedAt: fresh,
      candidateArrivedAt: null,
    }),
    true,
  );
});

test("both chokepoints carry the settle rule (source guard)", () => {
  const associations = readFileSync(
    new URL("./whatsapp-content-associations.ts", import.meta.url),
    "utf8",
  );
  assert.ok(
    associations.includes("isWhatsAppPairWindowSettled"),
    "auto-accept must bar settled pairs (review card, never auto-link)",
  );
  const extraction = readFileSync(
    new URL("./whatsapp-product-extraction.ts", import.meta.url),
    "utf8",
  );
  assert.ok(
    extraction.includes("resolveWhatsAppWindowSettledGate"),
    "the association wait must respect the settlement horizon",
  );
  assert.ok(
    extraction.includes("settleGate.settleAt"),
    "the waiting_association park may never overshoot the settle horizon",
  );
});
