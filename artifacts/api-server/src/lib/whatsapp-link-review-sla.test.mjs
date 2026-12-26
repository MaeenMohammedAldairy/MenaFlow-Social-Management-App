import assert from "node:assert/strict";
import test from "node:test";
import "./test-support/ts-extension-hooks.mjs";
import {
  LINK_REVIEW_WAITING_SLA_MS,
  isLinkReviewOverdue,
  linkReviewOverdueCutoff,
  linkReviewWaitedMs,
} from "./whatsapp-link-review-sla.ts";

const now = new Date("2026-12-26T12:00:00Z");
const hours = (n) => n * 60 * 60_000;

test("the review SLA is two days", () => {
  assert.equal(LINK_REVIEW_WAITING_SLA_MS, hours(48));
});

test("a card becomes overdue only after the window, not at it", () => {
  assert.equal(
    isLinkReviewOverdue(new Date(now.getTime() - hours(47)), now),
    false,
  );
  assert.equal(
    isLinkReviewOverdue(new Date(now.getTime() - hours(48)), now),
    false,
    "exactly at the SLA the card is still on time",
  );
  assert.equal(
    isLinkReviewOverdue(new Date(now.getTime() - hours(48) - 1), now),
    true,
  );
  // The live inbox: 300 of 311 pending cards are older than two days.
  assert.equal(
    isLinkReviewOverdue(new Date(now.getTime() - hours(24 * 11)), now),
    true,
  );
});

test("an unknown or skewed age is never reported as old", () => {
  // A missing field is ignorance, not age — the same rule the media expiry
  // policy uses before refusing a download.
  for (const value of [null, undefined, "", "not-a-date"]) {
    assert.equal(linkReviewWaitedMs(value, now), null);
    assert.equal(isLinkReviewOverdue(value, now), false);
  }
  assert.equal(
    linkReviewWaitedMs(new Date(now.getTime() + hours(3)), now),
    0,
    "a future timestamp is a card that just arrived, not a negative wait",
  );
  assert.equal(
    isLinkReviewOverdue(new Date(now.getTime() + hours(3)), now),
    false,
  );
});

test("the cutoff is the SLA before now, so SQL and the helper agree", () => {
  const cutoff = linkReviewOverdueCutoff(now);
  assert.equal(cutoff.getTime(), now.getTime() - LINK_REVIEW_WAITING_SLA_MS);
  // A card written exactly at the cutoff is not overdue; one millisecond
  // earlier is. The summary query uses `< cutoff`, which is that same boundary.
  assert.equal(isLinkReviewOverdue(cutoff, now), false);
  assert.equal(isLinkReviewOverdue(new Date(cutoff.getTime() - 1), now), true);
});

test("string timestamps are read the same way as dates", () => {
  const iso = new Date(now.getTime() - hours(30)).toISOString();
  assert.equal(linkReviewWaitedMs(iso, now), hours(30));
  assert.equal(isLinkReviewOverdue(iso, now), false);
  assert.equal(
    linkReviewWaitedMs(new Date(now.getTime() - hours(30)), now),
    linkReviewWaitedMs(iso, now),
  );
});
