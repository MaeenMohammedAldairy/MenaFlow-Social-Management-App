/**
 * When may a photo be linked to an ad without asking?
 *
 * `auto` writes the edge; `review` shows a card; `orphan` leaves the photo
 * alone. Getting this wrong in the permissive direction links a competitor's
 * photo to a product, and in the cautious direction leaves a supplier's own
 * photo unread. The scoring is pure, so every rule is checked here directly
 * instead of being inferred from a pipeline run.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  VISION_AUTO_LINK_MAX_AFTER_MS,
  VISION_LEXICAL_AUTO_LINK_MAX_AFTER_MS,
  VISION_MATCH_MIN_MARGIN,
  VISION_MATCH_MIN_SCORE,
  VISION_STRONG_LEXICAL_AUTO_LINK_MAX_MS,
  matchWhatsAppImagesToTexts,
  visionAutoLinkWithinWindow,
} from "./whatsapp-vision-matching.ts";

const SENDER = "967777000001@s.whatsapp.net";
const MINUTE = 60_000;
const T0 = Date.parse("2026-12-09T10:00:00.000Z");

function fingerprint(overrides = {}) {
  return {
    brand: null,
    model: null,
    visibleText: "",
    category: "",
    colors: [],
    isLogoOnly: false,
    isProduct: true,
    ...overrides,
  };
}

function text(id, body, overrides = {}) {
  return { id, text: body, timestampMs: T0, senderId: SENDER, ...overrides };
}

function image(id, overrides = {}) {
  return {
    id,
    timestampMs: T0,
    fingerprint: fingerprint(),
    senderId: SENDER,
    ...overrides,
  };
}

function only(decisions) {
  assert.equal(decisions.length, 1, "expected exactly one decision");
  return decisions[0];
}

test("a screenshot that is not a product is an orphan, never a link", () => {
  const decision = only(
    matchWhatsAppImagesToTexts(
      [text("ad", "مشط كهربائي للشعر 15000 ريال")],
      [image("shot", { fingerprint: fingerprint({ isProduct: false }) })],
    ),
  );
  assert.equal(decision.decision, "orphan");
  assert.equal(decision.note, "not_product");
  assert.equal(decision.textId, null);
  // Nothing is even suggested for review: a price list is not a product photo.
  assert.equal(decision.score, 0);
});

test("a photo of another sender is never matched to this sender's ad", () => {
  const decision = only(
    matchWhatsAppImagesToTexts(
      [text("ad", "مشط كهربائي للشعر 15000 ريال")],
      [
        image("photo", {
          senderId: "967777000002@s.whatsapp.net",
          fingerprint: fingerprint({
            visibleText: "مشط",
            category: "مشط كهربائي",
          }),
        }),
      ],
    ),
  );
  assert.equal(decision.decision, "orphan");
  assert.equal(decision.note, "different_sender");
});

test("a printed brand without corroboration is review-only even inside the wide window", () => {
  const decision = only(
    matchWhatsAppImagesToTexts(
      [
        text("ad", "جهاز dSP للعناية بالشعر بسعر 250 ريال", {
          timestampMs: T0,
        }),
      ],
      [
        image("photo", {
          timestampMs: T0 + VISION_AUTO_LINK_MAX_AFTER_MS - MINUTE,
          fingerprint: fingerprint({ brand: "dSP", visibleText: "dSP" }),
        }),
      ],
    ),
  );
  assert.equal(decision.decision, "review");
  assert.equal(decision.note, "brand_only");
  assert.ok(decision.identity >= 3);
});

test("past the wide window the same brand becomes a review card", () => {
  const decision = only(
    matchWhatsAppImagesToTexts(
      [
        text("ad", "جهاز dSP للعناية بالشعر بسعر 250 ريال", {
          timestampMs: T0,
        }),
      ],
      [
        image("photo", {
          timestampMs: T0 + VISION_AUTO_LINK_MAX_AFTER_MS + MINUTE,
          fingerprint: fingerprint({ brand: "dSP", visibleText: "dSP" }),
        }),
      ],
    ),
  );
  // Still matched — the evidence is real — but a two-hour-old photo is a
  // question for the merchant, not a silent link.
  assert.equal(decision.decision, "review");
  assert.equal(decision.textId, "ad");
});

test("lexical overlap alone only links quickly and only within one posting turn", () => {
  const words = fingerprint({
    visibleText: "مشط كهربائي",
    category: "مشط شعر",
  });
  const ad = "مشط كهربائي للشعر 15000 ريال";
  // Posted right after the ad: same turn, safe to link.
  assert.equal(
    only(
      matchWhatsAppImagesToTexts(
        [text("ad", ad)],
        [image("p", { fingerprint: words })],
      ),
    ).decision,
    "auto",
  );
  // Same evidence, but ten minutes later: outside the lexical window. No brand
  // was printed, so the wide two-hour window does not apply — the system asks
  // rather than assuming this photo belongs to that ad.
  const late = only(
    matchWhatsAppImagesToTexts(
      [text("ad", ad)],
      [
        image("p", {
          timestampMs: T0 + VISION_LEXICAL_AUTO_LINK_MAX_AFTER_MS + MINUTE,
          fingerprint: words,
        }),
      ],
    ),
  );
  assert.equal(late.decision, "review");
  assert.equal(late.textId, "ad");
  // The lexical window is deliberately much narrower than the identity window.
  assert.ok(
    VISION_LEXICAL_AUTO_LINK_MAX_AFTER_MS < VISION_AUTO_LINK_MAX_AFTER_MS,
  );
});

test("two equally good ads are a question, never a guess", () => {
  // Two ads from the same supplier carry the same printed brand and score the
  // same. Writing an edge to either would be a coin toss presented to the
  // merchant as a fact, so the margin rule turns it into a question.
  const decision = only(
    matchWhatsAppImagesToTexts(
      [
        text("ad-a", "جهاز dSP للعناية بالشعر 250 ريال"),
        text("ad-b", "جهاز dSP آخر للعناية بالشعر 300 ريال"),
      ],
      [
        image("photo", {
          fingerprint: fingerprint({ brand: "dSP", visibleText: "dSP" }),
        }),
      ],
    ),
  );
  assert.equal(
    decision.decision,
    "review",
    "an unclear winner is never auto-linked",
  );
  // The near-tie is visible in the numbers, which is what the log and the card read.
  assert.ok(decision.score - decision.runnerUpScore < VISION_MATCH_MIN_MARGIN);
  assert.equal(decision.runnerUpTextId !== null, true);
});

test("a clearly better ad still auto-links when a weaker one exists", () => {
  // Same shape as the tie above, but the winning ad also prints the model: the
  // margin is now wide enough to write the edge without asking.
  const decision = only(
    matchWhatsAppImagesToTexts(
      [
        text("ad-a", "جهاز dSP موديل G-10028 للعناية بالشعر 250 ريال"),
        text("ad-b", "جهاز dSP آخر للعناية بالشعر 300 ريال"),
      ],
      [
        image("photo", {
          fingerprint: fingerprint({
            brand: "dSP",
            model: "G-10028",
            visibleText: "dSP G-10028",
          }),
        }),
      ],
    ),
  );
  assert.equal(decision.decision, "auto");
  assert.equal(decision.textId, "ad-a");
  assert.ok(decision.score - decision.runnerUpScore >= VISION_MATCH_MIN_MARGIN);
});

test("a photo below the minimum score is left alone and named", () => {
  const decision = only(
    matchWhatsAppImagesToTexts(
      [text("ad", "قهوة عربية فاخرة 50 ريال")],
      [
        image("photo", {
          timestampMs: T0 + 3 * 60 * MINUTE,
          fingerprint: fingerprint({ visibleText: "مشط", category: "مشط" }),
        }),
      ],
    ),
  );
  assert.equal(decision.decision, "orphan");
  assert.ok(decision.score < VISION_MATCH_MIN_SCORE);
  // The closest ad is still reported, for the log — not as a link.
  assert.equal(decision.closestTextId, "ad");
  assert.equal(decision.textId, null);
});

test("a photo with no candidate text is an orphan with no note", () => {
  const decision = only(
    matchWhatsAppImagesToTexts(
      [],
      [image("photo", { fingerprint: fingerprint({ visibleText: "x" }) })],
    ),
  );
  assert.equal(decision.decision, "orphan");
  assert.equal(decision.note, null);
  assert.equal(decision.closestTextId, null);
});

test("words used across one supplier's batch stop counting as evidence", () => {
  // «كهربائي» appears in three of the sender's ads, so it describes the batch,
  // not the product: a photo carrying only that word must not match any of them.
  const ads = [
    text("a1", "مشط كهربائي للشعر 100"),
    text("a2", "فرشاة كهربائية للشعر 200"),
    text("a3", "مكواة كهربائية للشعر 300"),
  ];
  const decision = only(
    matchWhatsAppImagesToTexts(ads, [
      image("photo", {
        fingerprint: fingerprint({
          visibleText: "كهربائي",
          category: "كهربائي",
        }),
      }),
    ]),
  );
  assert.equal(
    decision.decision,
    "orphan",
    "a batch word is not a product identity",
  );
});

test("every decision is shaped the same way, so a caller never reads undefined", () => {
  const decisions = matchWhatsAppImagesToTexts(
    [text("ad", "مشط كهربائي 15000 ريال")],
    [
      image("product", {
        fingerprint: fingerprint({
          visibleText: "مشط كهربائي",
          category: "مشط",
        }),
      }),
      image("shot", { fingerprint: fingerprint({ isProduct: false }) }),
    ],
  );
  assert.equal(decisions.length, 2);
  for (const decision of decisions) {
    for (const key of [
      "imageId",
      "textId",
      "closestTextId",
      "decision",
      "score",
      "runnerUpTextId",
      "runnerUpScore",
      "identity",
      "lexical",
      "time",
      "matchedWords",
    ]) {
      assert.ok(key in decision, `${decision.imageId} is missing ${key}`);
    }
    assert.ok(["auto", "review", "orphan"].includes(decision.decision));
    assert.ok(Array.isArray(decision.matchedWords));
  }
});

test("generic essential oil OCR cannot suggest a distant perfume for a humidifier", () => {
  const match = only(
    matchWhatsAppImagesToTexts(
      [text("ad", "عطر Essential Oil بسعر 4000 ريال")],
      [
        image("img", {
          timestampMs: T0 - 48746000,
          fingerprint: fingerprint({
            category: "مرطب هواء",
            visibleText: "Essential Oil",
          }),
        }),
      ],
    ),
  );
  assert.equal(match.decision, "orphan");
  assert.equal(match.textId, null);
});

test("conflicting product types veto a printed model; a nearer ad vetoes weak identity", () => {
  const conflict = only(
    matchWhatsAppImagesToTexts(
      [text("ad", "خلاط SOKANY SK-7000")],
      [
        image("p", {
          fingerprint: fingerprint({
            category: "مكواة",
            brand: "SOKANY",
            model: "SK-7000",
          }),
        }),
      ],
    ),
  );
  assert.equal(conflict.decision, "review");
  assert.equal(conflict.note, "category_conflict");
  const near = only(
    matchWhatsAppImagesToTexts(
      [
        text("old", "خلاط SOKANY"),
        text("new", "فرامة لحم 4000 ريال", { timestampMs: T0 + 19 * MINUTE }),
      ],
      [
        image("p", {
          timestampMs: T0 + 20 * MINUTE,
          fingerprint: fingerprint({ category: "خلاط", brand: "SOKANY" }),
        }),
      ],
    ),
  );
  assert.equal(near.decision, "review");
  assert.equal(near.note, "nearer_offer");
});

test("a printed code cannot override a tent/oven mismatch or a distant ad", () => {
  const match = (category, gap) =>
    only(
      matchWhatsAppImagesToTexts(
        [text("ad", "فرن كهربائي موديل DSP-450 بسعر 15000 ريال")],
        [
          image("photo", {
            timestampMs: T0 + gap,
            fingerprint: fingerprint({
              category,
              model: "DSP-450",
              visibleText: "DSP-450",
            }),
          }),
        ],
      ),
    );
  assert.equal(match("خيمة", 1000).note, "category_conflict");
  assert.equal(match("فرن", 10 * MINUTE).decision, "auto");
  assert.equal(match("فرن", 10 * MINUTE + 1).decision, "review");
});

test("a photo posted six minutes before a strong matching ad auto-links, and guarded reviews emit an explicit note", () => {
  const before = only(
    matchWhatsAppImagesToTexts(
      [text("ad", "خلاط كهربائي سوكاني مطحنة بهارات بسعر 14000 ريال")],
      [
        image("photo", {
          timestampMs: T0 - 6 * MINUTE,
          fingerprint: fingerprint({
            category: "خلاط",
            brand: "Sokany",
            visibleText: "خلاط مطحنة بهارات سوكاني",
          }),
        }),
      ],
    ),
  );
  assert.equal(before.decision, "auto");

  const tooEarly = only(
    matchWhatsAppImagesToTexts(
      [text("ad", "خلاط كهربائي مطحنة بهارات بسعر 14000 ريال")],
      [
        image("photo", {
          timestampMs: T0 - 12 * MINUTE,
          fingerprint: fingerprint({
            category: "خلاط",
            visibleText: "خلاط مطحنة بهارات",
          }),
        }),
      ],
    ),
  );
  assert.equal(tooEarly.decision, "review");
  assert.equal(tooEarly.note, "time_gap");

  const tied = only(
    matchWhatsAppImagesToTexts(
      [
        text("ad1", "خلاط DSP موديل KM-100 بسعر 12000 ريال"),
        text("ad2", "خلاط DSP موديل KM-100 بسعر 13000 ريال"),
      ],
      [
        image("photo", {
          timestampMs: T0 + MINUTE,
          fingerprint: fingerprint({
            category: "خلاط",
            brand: "DSP",
            model: "KM-100",
            visibleText: "DSP KM-100",
          }),
        }),
      ],
    ),
  );
  assert.equal(tied.decision, "review");
  assert.equal(tied.note, "ambiguous_match");

  const weak = only(
    matchWhatsAppImagesToTexts(
      [text("ad", "سخان مياه فوري بسعر 8000 ريال")],
      [
        image("photo", {
          timestampMs: T0 + MINUTE,
          fingerprint: fingerprint({
            category: "سخان",
            visibleText: "سخان",
          }),
        }),
      ],
    ),
  );
  assert.equal(weak.decision, "review");
  assert.equal(weak.note, "weak_match");
});

const minutes = (count) => count * 60_000;

test("a weak lexical overlap keeps the ten-minute posting turn", () => {
  // Two shared words are a start, not a link: a photo may not claim an ad from
  // an hour ago on them alone.
  for (const gap of [minutes(9), minutes(-9)]) {
    assert.equal(
      visionAutoLinkWithinWindow({
        gapMs: gap,
        hasPrintedIdentity: false,
        categoryMatch: true,
        lexical: 2,
      }),
      true,
    );
    assert.equal(
      visionAutoLinkWithinWindow({
        gapMs: gap > 0 ? minutes(12) : minutes(-12),
        hasPrintedIdentity: false,
        categoryMatch: true,
        lexical: 2,
      }),
      false,
    );
  }
  // A category match without the full word ceiling never earns the wider reach.
  assert.equal(
    visionAutoLinkWithinWindow({
      gapMs: minutes(20),
      hasPrintedIdentity: false,
      categoryMatch: true,
      lexical: 2,
    }),
    false,
  );
  // Nor does the full ceiling without the category.
  assert.equal(
    visionAutoLinkWithinWindow({
      gapMs: minutes(20),
      hasPrintedIdentity: false,
      categoryMatch: false,
      lexical: 3,
    }),
    false,
  );
});

test("a strong lexical overlap reaches thirty minutes in both directions", () => {
  // The live workspace's time_gap cards cluster between ten and fifteen
  // minutes, photos before the ad as often as after it.
  for (const gap of [
    minutes(-11.4),
    minutes(11.4),
    minutes(-29),
    minutes(29),
  ]) {
    assert.equal(
      visionAutoLinkWithinWindow({
        gapMs: gap,
        hasPrintedIdentity: false,
        categoryMatch: true,
        lexical: 3,
      }),
      true,
      `expected a link at ${gap / 60_000} minutes`,
    );
  }
  for (const gap of [minutes(-31), minutes(31)]) {
    assert.equal(
      visionAutoLinkWithinWindow({
        gapMs: gap,
        hasPrintedIdentity: false,
        categoryMatch: true,
        lexical: 3,
      }),
      false,
      "the wider reach still has an end",
    );
  }
  assert.equal(VISION_STRONG_LEXICAL_AUTO_LINK_MAX_MS, minutes(30));
});

test("a printed identity keeps its own, wider window and ignores lexical strength", () => {
  // The identity path is unchanged: a shared brand or model code is evidence on
  // its own, and a photo an hour after its ad is still that ad.
  assert.equal(
    visionAutoLinkWithinWindow({
      gapMs: minutes(90),
      hasPrintedIdentity: true,
      categoryMatch: false,
      lexical: 0,
    }),
    true,
  );
  assert.equal(
    visionAutoLinkWithinWindow({
      gapMs: VISION_AUTO_LINK_MAX_AFTER_MS + 1,
      hasPrintedIdentity: true,
      categoryMatch: true,
      lexical: 3,
    }),
    false,
  );
  assert.equal(
    visionAutoLinkWithinWindow({
      gapMs: Number.NaN,
      hasPrintedIdentity: true,
      categoryMatch: true,
      lexical: 3,
    }),
    false,
    "an unknown timestamp is never a link",
  );
});
