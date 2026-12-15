/**
 * Which pending link suggestions may a merchant be shown?
 *
 * `isActivePendingLinkCandidate` is the single eligibility predicate shared by
 * the queue (`listWhatsAppLinkReviews`) and the paged loader. Two read paths
 * with two different predicates is how a card appears in the queue and 404s when
 * tapped, or how a deleted message stays reviewable forever. So every rule lives
 * here once, and is tested once.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mock } from "node:test";

// The module reads the pool at import time; the predicate is pure. Two exports
// have to exist for the import graph to load — the pool itself and the table
// handle the sender registry reads policies from — but neither is queried here.
const table = (name) => ({ __table: name });
mock.module("@workspace/db", {
  namedExports: {
    db: {},
    menaProductExtractionEvents: table("menaProductExtractionEvents"),
    menaWhatsAppGroups: table("menaWhatsAppGroups"),
    menaWhatsAppGroupSelections: table("menaWhatsAppGroupSelections"),
    menaWhatsAppLinkCandidates: table("menaWhatsAppLinkCandidates"),
    menaWhatsAppMessageMedia: table("menaWhatsAppMessageMedia"),
    menaWhatsAppMessages: table("menaWhatsAppMessages"),
  },
});
mock.module("@workspace/db/schema", {
  namedExports: {
    menaWhatsAppMessages: {},
    menaWhatsAppSenders: { __table: "menaWhatsAppSenders" },
  },
});

const { isActivePendingLinkCandidate, LINK_REVIEW_PAGE_MAX } =
  await import("./whatsapp-link-review-queries.ts");

/** Two received messages from the same supplier, linked by a text->photo rule. */
function candidate(overrides = {}) {
  return {
    sourceMessageId: "text-1",
    candidateMessageId: "photo-1",
    reason: "MEDIA_FOLLOWS",
    source: {
      senderId: "967777000001@s.whatsapp.net",
      messageStatus: "received",
    },
    candidate: {
      senderId: "967777000001@s.whatsapp.net",
      messageStatus: "received",
    },
    ...overrides,
  };
}

test("an ordinary text-and-photo pair from one supplier is reviewable", () => {
  assert.equal(isActivePendingLinkCandidate(candidate()), true);
});

test("manual mode removes the suggestion from review entirely", () => {
  // A merchant who chose manual linking asked not to be shown guesses.
  assert.equal(
    isActivePendingLinkCandidate(candidate({ linkAutomation: "manual" })),
    false,
  );
  // Any other mode (or none) leaves the queue alone.
  for (const mode of ["auto", null, undefined]) {
    assert.equal(
      isActivePendingLinkCandidate(candidate({ linkAutomation: mode })),
      true,
    );
  }
});

test("a message is never offered as its own link", () => {
  assert.equal(
    isActivePendingLinkCandidate(
      candidate({ sourceMessageId: "same", candidateMessageId: "same" }),
    ),
    false,
  );
});

test("album siblings are handled by the album, not by a review card", () => {
  // A confirmed-album reference names a group, not one photo. It is claimed by
  // the album path — asking the merchant to approve «this photo belongs to that
  // album» for every sibling is the noise this predicate exists to remove.
  assert.equal(
    isActivePendingLinkCandidate(
      candidate({ reason: "WHATSAPP_ALBUM_REFERENCE" }),
    ),
    false,
  );
  // Every other rule still reaches review.
  for (const reason of [
    "WHATSAPP_REPLY_REFERENCE",
    "WHATSAPP_PRODUCT_NAME_REFERENCE",
    "WHATSAPP_MEDIA_SEQUENCE_REQUIRES_REVIEW",
    "WHATSAPP_VISION_MATCH_REQUIRES_REVIEW",
  ]) {
    assert.equal(
      isActivePendingLinkCandidate(candidate({ reason })),
      true,
      reason,
    );
  }
});

test("a message that is not received is not reviewable", () => {
  // Deleted, edited or otherwise withdrawn: the merchant cannot act on it, and
  // a decision on a message that no longer exists blocks the bundle forever.
  for (const status of [
    "deleted",
    "edited",
    "failed",
    "pending",
    null,
    undefined,
  ]) {
    assert.equal(
      isActivePendingLinkCandidate(
        candidate({ source: { senderId: "a", messageStatus: status } }),
      ),
      false,
      `source ${String(status)}`,
    );
    assert.equal(
      isActivePendingLinkCandidate(
        candidate({ candidate: { senderId: "a", messageStatus: status } }),
      ),
      false,
      `candidate ${String(status)}`,
    );
  }
});

test("a missing endpoint row fails closed", () => {
  // The row was read from the DB; if it is gone, the card cannot be rendered and
  // must not be offered.
  assert.equal(
    isActivePendingLinkCandidate(candidate({ source: null })),
    false,
  );
  assert.equal(
    isActivePendingLinkCandidate(candidate({ candidate: undefined })),
    false,
  );
});

test("two different people are never linked to each other", () => {
  assert.equal(
    isActivePendingLinkCandidate(
      candidate({
        source: {
          senderId: "967777000001@s.whatsapp.net",
          messageStatus: "received",
        },
        candidate: {
          senderId: "967777000002@s.whatsapp.net",
          messageStatus: "received",
        },
      }),
    ),
    false,
  );
});

test("the same person under two spellings still counts as one sender", () => {
  // Phone JID on one message, LID on the other: the alias map is what proves
  // they are the same human, and without it the pair looks cross-sender.
  const alias = new Map([["lid:184920173645", "phone:967777000001"]]);
  const pair = candidate({
    source: {
      senderId: "967777000001@s.whatsapp.net",
      messageStatus: "received",
    },
    candidate: { senderId: "184920173645@lid", messageStatus: "received" },
  });
  assert.equal(
    isActivePendingLinkCandidate(pair),
    false,
    "unknown alias is not proof",
  );
  assert.equal(
    isActivePendingLinkCandidate({ ...pair, senderAliases: alias }),
    true,
    "a known alias proves one sender",
  );
});

test("a buyer or muted sender is never auto-suggested for linking", () => {
  const policies = new Map([
    [
      "phone:967777000001",
      { senderKey: "phone:967777000001", role: "buyer", trust: "normal" },
    ],
    [
      "phone:967777000002",
      { senderKey: "phone:967777000002", role: "supplier", trust: "muted" },
    ],
  ]);
  // The buyer's own message blocks the pair whichever side it is on.
  assert.equal(
    isActivePendingLinkCandidate(
      candidate({
        source: {
          senderId: "967777000001@s.whatsapp.net",
          messageStatus: "received",
        },
        candidate: {
          senderId: "967777000001@s.whatsapp.net",
          messageStatus: "received",
        },
        senderPolicies: policies,
      }),
    ),
    false,
  );
  assert.equal(
    isActivePendingLinkCandidate(
      candidate({
        source: {
          senderId: "967777000002@s.whatsapp.net",
          messageStatus: "received",
        },
        candidate: {
          senderId: "967777000002@s.whatsapp.net",
          messageStatus: "received",
        },
        senderPolicies: policies,
      }),
    ),
    false,
  );
  // An unpoliced sender is not blocked: absence of a rule is not suspicion.
  assert.equal(
    isActivePendingLinkCandidate(
      candidate({
        source: {
          senderId: "967777000009@s.whatsapp.net",
          messageStatus: "received",
        },
        candidate: {
          senderId: "967777000009@s.whatsapp.net",
          messageStatus: "received",
        },
        senderPolicies: policies,
      }),
    ),
    true,
  );
});

test("the page ceiling is the batch ceiling", () => {
  // 50 is the largest page the review screen asks for; the request batching in
  // the modal is capped at 25 decisions. Both are limits a test can pin.
  assert.equal(LINK_REVIEW_PAGE_MAX, 50);
});

test("a legacy remote OCR-only match is not shown, but an explicit conflict stays reviewable", () => {
  const evidence = {
    gapMs: -48746000,
    visionScore: 2,
    matchedWords: ["essential", "oil"],
  };
  const row = candidate({
    reason: "WHATSAPP_VISION_MATCH_REQUIRES_REVIEW",
    evidence,
  });
  assert.equal(isActivePendingLinkCandidate(row), false);
  assert.equal(
    isActivePendingLinkCandidate({
      ...row,
      evidence: { ...evidence, note: "mixed_album" },
    }),
    true,
  );
});
