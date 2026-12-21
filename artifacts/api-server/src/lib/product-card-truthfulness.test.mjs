// ---------------------------------------------------------------------------
// Truthfulness of the product card, and what may leave the server for a model.
//
// Two promises, kept apart on purpose:
//
// 1. «لا نقص مخزون وهمي». Only a person or the tracked-stock math may put
//    `out_of_stock` on a card. An extraction copies what an AD said — and an
//    old ad saying «نفدت» is not the merchant's answer about today's shelf.
//    The auto-create path writes `unknown` instead and keeps the claim on the
//    suggestion as evidence; the review card asks, and the accept request
//    carries the merchant's tap (`answers.availability`), never the guess.
//
// 2. S4 — «لا تسريب بيانات حية للنموذج». Message and group identifiers are
//    platform handles: a provider message id can embed a phone number
//    (`true_9677…@c.us_…`), and a group JID names a private group. The model
//    sees short local ordinals and the merchant's own words — nothing else.
//    `toLocalProductExtractionSources` is the chokepoint; these tests pin its
//    behavior AND pin the exact field list of the JSON handed to the provider,
//    so an extra identifier cannot creep in beside it.
// ---------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (relative) => readFileSync(path.join(HERE, relative), "utf8");

const { automationSafeAvailability, toLocalProductExtractionSources } =
  await import("./product-extraction.ts");

/* ------------------------------------------------------------------ *
 * S4 — what the model is shown.
 * ------------------------------------------------------------------ */

test("S4: platform identifiers are ordinals to the model, not handles", () => {
  // Realistic provider shapes: a media-group id carrying a phone, a group JID,
  // and a provider message id carrying a phone — all three were candidates for
  // the model input at some point.
  const localized = toLocalProductExtractionSources([
    {
      id: "11111111-1111-1111-1111-111111111111",
      groupId: "false_96771234567@c.us_GKKKGHSUUF",
      messageTimestamp: "2026-12-17T10:00:00.000Z",
      replyToMessageId: null,
      text: "دواليب تخزين",
    },
    {
      id: "33333333-3333-3333-3333-333333333333",
      groupId: "false_96771234567@c.us_GKKKGHSUUF",
      messageTimestamp: "2026-12-17T10:01:00.000Z",
      replyToMessageId: "11111111-1111-1111-1111-111111111111",
      text: "مع ضمان",
    },
    {
      id: "44444444-4444-4444-4444-444444444444",
      groupId: "120363400000000000@g.us",
      messageTimestamp: "2026-12-17T10:02:00.000Z",
      replyToMessageId: "99999999-not-in-batch",
      text: "سعر صنعاء",
    },
  ]);

  const modelFacing = JSON.stringify(localized);
  // No platform handle, no phone, no UUID survives into what the model sees.
  assert.doesNotMatch(modelFacing, /@/);
  assert.doesNotMatch(modelFacing, /9677/);
  assert.doesNotMatch(modelFacing, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i);
  assert.doesNotMatch(modelFacing, /false_/);
  assert.doesNotMatch(modelFacing, /120363/);

  // The semantics survive: siblings sharing one raw key share a group ordinal,
  // and a reply inside the batch points at the ordinal of its target.
  assert.equal(localized[0].groupId, localized[1].groupId);
  assert.equal(localized[2].groupId, "2");
  assert.equal(localized[1].replyToMessageId, "1");
  // A reply whose target is NOT in the batch stays null — never a raw id.
  assert.equal(localized[2].replyToMessageId, null);
  assert.equal(localized[0].id, "1");
});

test("S4: the model input is exactly {id, groupId, time, replyToMessageId, text}", () => {
  const source = read("./product-extraction.ts");
  const at = source.indexOf("const input = JSON.stringify(");
  assert.ok(at > 0, "the model input block moved; update this guard");
  const block = source.slice(at, source.indexOf(");", at));
  for (const key of [
    "id: source.id",
    "groupId: source.groupId",
    "time: source.messageTimestamp",
    "replyToMessageId: source.replyToMessageId",
    "text: sanitizePostgresText",
  ]) {
    assert.ok(block.includes(key), `model input lost \`${key}\``);
  }
  // Nothing else is handed over: sender identity, instance names, workspace
  // ids and remote message ids must never appear as input keys.
  const keys = [...block.matchAll(/^\s{6}([A-Za-z]+):/gm)].map((m) => m[1]);
  assert.deepEqual(
    keys.sort(),
    ["groupId", "id", "replyToMessageId", "text", "time"].sort(),
  );
  // The localization chokepoint runs first.
  assert.match(
    source,
    /const localSources = toLocalProductExtractionSources\(sources\)/,
  );
});

test("S4: the vision fingerprint call sends images and a constant, not identifiers", () => {
  const source = read("./whatsapp-vision-grouping.ts");
  // The user turn is a constant — no request data is interpolated into it.
  assert.match(source, /user: WHATSAPP_IMAGE_FINGERPRINT_USER_TEXT/);
  const constant = source.match(
    /WHATSAPP_IMAGE_FINGERPRINT_USER_TEXT\s*=\s*`([^`]*)`|WHATSAPP_IMAGE_FINGERPRINT_USER_TEXT\s*=\s*"([^"]*)"/,
  );
  if (constant) {
    const value = constant[1] ?? constant[2] ?? "";
    assert.doesNotMatch(value, /\$\{/);
    assert.doesNotMatch(value, /@/);
  }
});

/* ------------------------------------------------------------------ *
 * «لا نقص مخزون وهمي» — who may say out_of_stock.
 * ------------------------------------------------------------------ */

test("automation never asserts out_of_stock; the merchant's words still land", () => {
  assert.equal(automationSafeAvailability("out_of_stock"), "unknown");
  assert.equal(automationSafeAvailability("in_stock"), "in_stock");
  assert.equal(automationSafeAvailability("preorder"), "preorder");
  assert.equal(automationSafeAvailability(null), "unknown");
  assert.equal(automationSafeAvailability(undefined), "unknown");
  // Anything the model hallucinated is not a state the card may carry.
  assert.equal(automationSafeAvailability("متوفّر جزئيا"), "unknown");

  // The auto-create input builder applies the rule — the extracted claim lives
  // on the suggestion's evidence, not on the product row.
  const source = read("./whatsapp-product-extraction.ts");
  assert.match(
    source,
    /availability: automationSafeAvailability\(candidate\.data\.availability\)/,
  );
  const builder = source.slice(
    source.indexOf("export function extractionProductInput"),
    source.indexOf("export function waitingAssociationNextRunAt"),
  );
  assert.ok(builder.length > 200, "the builder moved; update this guard");
  assert.doesNotMatch(
    builder,
    /availability: \(candidate\.data\.availability \?\?/,
    "the builder copies the extracted availability verbatim onto the product row",
  );
});

test("a draft never answers the catalog, and untracked stock never flips", () => {
  // The catalog's own words: active + verified only. A draft (auto-created or
  // accepted-then-unpublished) cannot tell a customer «غير متوفر».
  const catalog = read("./auto-reply-catalog.ts");
  assert.match(catalog, /eq\(products\.status, "active"\)/);
  assert.match(catalog, /isNotNull\(products\.verifiedAt\)/);
  // The tracked-zero flip is conditional on tracking; untracked returns null
  // quantity and is never read as a shortage.
  const lookup = read("./order-product-lookup.ts");
  assert.match(lookup, /if \(!product\?\.inventoryTracked\) return null/);
});
