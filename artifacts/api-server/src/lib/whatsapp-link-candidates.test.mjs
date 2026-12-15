/**
 * What reaches the review queue, and what must never reach it.
 *
 * The pipeline proposes links; this module decides which of them become rows a
 * merchant is asked about. Getting it wrong in either direction is expensive:
 * a missing row is a caption that never finds its photo, and an extra row is a
 * question about something already answered — or worse, a second chance to link
 * a photo that already belongs to a different offer.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mock } from "node:test";

// Pure selection logic; the pool is only read by the persistence functions.
const table = (name) => ({ __table: name });
mock.module("@workspace/db", {
  namedExports: { db: {}, menaWhatsAppMessages: table("menaWhatsAppMessages") },
});
mock.module("@workspace/db/schema", {
  namedExports: {
    menaWhatsAppLinkCandidates: table("menaWhatsAppLinkCandidates"),
    menaWhatsAppContentAssociations: table("menaWhatsAppContentAssociations"),
    // Reached through the sender-registry import graph.
    menaWhatsAppMessages: table("menaWhatsAppMessages"),
    menaWhatsAppSenders: table("menaWhatsAppSenders"),
  },
});

const {
  toLinkCandidateRecord,
  selectLinkCandidatesToPersist,
  WHATSAPP_LINK_CANDIDATE_ENGINE_VERSION,
} = await import("./whatsapp-link-candidates.ts");
const { whatsappAssociationPairKey } =
  await import("./whatsapp-content-association-logic.ts");

const SENDER = "967777000001@s.whatsapp.net";

function message(overrides) {
  return {
    id: "m1",
    remoteMessageId: "r-m1",
    senderId: SENDER,
    textBody: null,
    caption: null,
    mediaAvailable: false,
    mediaGroupId: null,
    mediaGroupSource: null,
    messageTimestamp: "2026-12-09T10:00:00.000Z",
    createdAt: "2026-12-09T10:00:00.000Z",
    replyToRemoteId: null,
    mediaCount: 0,
    ...overrides,
  };
}

const text = (id, body = "ساعة NAVIFORCE 25000 ريال") =>
  message({ id, remoteMessageId: `r-${id}`, textBody: body });
const photo = (id, overrides = {}) =>
  message({
    id,
    remoteMessageId: `r-${id}`,
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    ...overrides,
  });
const albumPhoto = (id, albumId) =>
  photo(id, {
    mediaGroupId: albumId,
    mediaGroupSource: "protocol_association",
  });

function suggestion(overrides) {
  return {
    sourceMessageId: "text",
    candidateMessageId: "photo",
    // The pipeline names groups, not messages: `message:<id>` is what
    // `whatsAppSuggestionGroupKey` produces for a non-album message, and the
    // mirrored proposal below only collides with this one if it matches.
    candidateGroupKey: "message:photo",
    candidateMediaGroupId: null,
    sourceText: "ساعة NAVIFORCE 25000 ريال",
    candidateText: null,
    candidateMediaCount: 1,
    reason: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
    evidence: { rule: "proximity", confidence: 0.7, autoAcceptable: false },
    ...overrides,
  };
}

test("the engine version is pinned", () => {
  // Persisted rows carry it; a silent bump would make old evidence look current.
  assert.equal(WHATSAPP_LINK_CANDIDATE_ENGINE_VERSION, "v2");
});

test("a suggestion becomes one row describing what the merchant will see", () => {
  const row = toLinkCandidateRecord({
    suggestion: suggestion(),
    sourceMessage: text("text"),
    candidateMessage: photo("photo"),
  });
  assert.ok(row);
  assert.equal(row.candidateMessageId, "photo");
  assert.equal(row.reason, "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR");
  assert.equal(row.rule, "proximity");
  assert.equal(row.autoAcceptable, false);
  assert.equal(row.confidence, 0.7);
  assert.deepEqual(row.evidence.candidateMessageIds, ["photo"]);
});

test("confidence is clamped into the range the column and the UI expect", () => {
  for (const [input, expected] of [
    [1.4, 1],
    [-0.2, 0],
    [0.5, 0.5],
  ]) {
    const row = toLinkCandidateRecord({
      suggestion: suggestion({
        evidence: {
          rule: "proximity",
          confidence: input,
          autoAcceptable: false,
        },
      }),
      sourceMessage: text("text"),
      candidateMessage: photo("photo"),
    });
    assert.equal(row.confidence, expected, String(input));
  }
});

test("a cross-sender pair is refused even if the pipeline proposed it", () => {
  // Defence in depth: suggestions are generated per sender, but a bug upstream
  // must not be able to persist a link between two people.
  assert.equal(
    toLinkCandidateRecord({
      suggestion: suggestion(),
      sourceMessage: text("text"),
      candidateMessage: photo("photo", {
        senderId: "967777000002@s.whatsapp.net",
      }),
    }),
    null,
  );
});

test("an album reference is the album's business, not a review card", () => {
  assert.equal(
    toLinkCandidateRecord({
      suggestion: suggestion({ reason: "WHATSAPP_ALBUM_REFERENCE" }),
      sourceMessage: text("text"),
      candidateMessage: photo("photo"),
    }),
    null,
  );
});

test("two confirmed siblings of one album are never offered as a link", () => {
  const source = albumPhoto("album-a", "album-1");
  const candidate = albumPhoto("album-b", "album-1");
  assert.equal(
    toLinkCandidateRecord({
      suggestion: suggestion({
        sourceMessageId: "album-a",
        candidateMessageId: "album-b",
      }),
      sourceMessage: source,
      candidateMessage: candidate,
    }),
    null,
  );
  // Two photos in *different* albums are a real question and stay reviewable.
  const other = albumPhoto("album-c", "album-2");
  assert.ok(
    toLinkCandidateRecord({
      suggestion: suggestion({
        sourceMessageId: "album-a",
        candidateMessageId: "album-c",
      }),
      sourceMessage: source,
      candidateMessage: other,
    }),
  );
});

test("a known decision removes the pair from review", () => {
  const messages = new Map([
    ["text", text("text")],
    ["photo", photo("photo")],
  ]);
  const suggestions = new Map([["text", [suggestion()]]]);
  const base = {
    suggestionsByMessage: suggestions,
    messagesById: messages,
    decisions: new Map(),
  };
  const first = selectLinkCandidatesToPersist(base);
  assert.equal(first.length, 1);

  // Accepted already, by anyone: no question left to ask.
  for (const decision of ["accepted", "rejected", "dismissed"]) {
    assert.deepEqual(
      selectLinkCandidatesToPersist({
        ...base,
        decisions: new Map([
          [whatsappAssociationPairKey("text", "photo"), decision],
        ]),
      }),
      [],
      decision,
    );
  }
  // `decidedPairs` covers the same pair discovered from the other side.
  assert.deepEqual(
    selectLinkCandidatesToPersist({
      ...base,
      decidedPairs: new Set([whatsappAssociationPairKey("photo", "text")]),
    }),
    [],
  );
});

test("a photo already inside another bundle is not offered again", () => {
  // The photo was accepted into a text-bearing offer. Offering it to a second
  // text is exactly the double-claim that splits one product into two.
  const messages = new Map([
    ["text", text("text")],
    ["other-text", text("other-text")],
    ["photo", photo("photo")],
  ]);
  const decisions = new Map([
    [whatsappAssociationPairKey("other-text", "photo"), "accepted"],
  ]);
  const result = selectLinkCandidatesToPersist({
    suggestionsByMessage: new Map([["text", [suggestion()]]]),
    messagesById: messages,
    decisions,
  });
  assert.deepEqual(result, [], "a claimed photo must not be proposed again");
});

test("a rejection across a bundle blocks the whole pair, not one edge", () => {
  // The photo is one member of an album; the merchant already rejected a
  // different member of that same album against this text. The album is one
  // offer, so re-asking about its sibling is the same question twice.
  const messages = new Map([
    ["text", text("text")],
    ["photo", albumPhoto("photo", "album-1")],
    ["sibling", albumPhoto("sibling", "album-1")],
  ]);
  const decisions = new Map([
    [whatsappAssociationPairKey("text", "sibling"), "rejected"],
  ]);
  const result = selectLinkCandidatesToPersist({
    suggestionsByMessage: new Map([
      [
        "text",
        [
          suggestion({
            candidateMediaGroupId: "album-1",
            candidateGroupKey: "album:album-1",
          }),
        ],
      ],
    ]),
    messagesById: messages,
    decisions,
  });
  assert.deepEqual(result, []);
});

test("mirrored proposals collapse into one card, keeping the strongest evidence", () => {
  // Both directions can be proposed in one run: P -> T and T -> P. The merchant
  // must see one question, with the better reason on it.
  const messages = new Map([
    ["text", text("text")],
    ["photo", photo("photo")],
  ]);
  const strong = suggestion({
    sourceMessageId: "text",
    candidateMessageId: "photo",
    reason: "WHATSAPP_REPLY_REFERENCE",
    evidence: { rule: "reply", confidence: 0.95, autoAcceptable: true },
  });
  // The pipeline names a candidate by its group key, so the mirrored proposal
  // points at `message:text` — that is what makes the two collapse.
  const weak = suggestion({
    sourceMessageId: "photo",
    candidateMessageId: "text",
    candidateGroupKey: "message:text",
    reason: "WHATSAPP_MEDIA_SEQUENCE_REQUIRES_REVIEW",
    evidence: { rule: "proximity", confidence: 0.4, autoAcceptable: false },
  });
  const result = selectLinkCandidatesToPersist({
    suggestionsByMessage: new Map([
      ["text", [strong]],
      ["photo", [weak]],
    ]),
    messagesById: messages,
    decisions: new Map(),
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].row.reason, "WHATSAPP_REPLY_REFERENCE");
  assert.equal(result[0].row.rule, "reply");
});

test("a candidate whose message row is missing is skipped, not guessed", () => {
  const result = selectLinkCandidatesToPersist({
    suggestionsByMessage: new Map([["text", [suggestion()]]]),
    messagesById: new Map([["text", text("text")]]),
    decisions: new Map(),
  });
  assert.deepEqual(result, []);
});

test("an album candidate carries its whole membership for preview", () => {
  const messages = new Map([
    ["text", text("text")],
    ["a1", albumPhoto("a1", "album-1")],
    ["a2", albumPhoto("a2", "album-1")],
    // A metadata-only album container must not be counted as a photo.
    [
      "container",
      message({
        id: "container",
        remoteMessageId: "r-container",
        mediaGroupId: "album-1",
        mediaGroupSource: "protocol_association",
      }),
    ],
  ]);
  const row = toLinkCandidateRecord({
    suggestion: suggestion({
      candidateMessageId: "a1",
      candidateMediaGroupId: "album-1",
    }),
    sourceMessage: text("text"),
    candidateMessage: messages.get("a1"),
    allMessages: [...messages.values()],
  });
  assert.ok(row);
  assert.equal(row.candidateMediaGroupId, "album-1");
  assert.deepEqual(row.evidence.candidateMessageIds, ["a1", "a2"]);
  assert.match(row.candidateGroupKey, /^album:/);
});

test("feedback is conservative, needs 20 human labels, and moves at most 10 points", async () => {
  const { calibratedReviewConfidence: score } =
    await import("./whatsapp-link-candidates.ts");
  assert.equal(score(0.4, 19, 19), 0.4);
  assert.equal(score(0.4, 100, 100), 0.5);
  assert.equal(score(0.4, 0, 100), 0.3);
});
