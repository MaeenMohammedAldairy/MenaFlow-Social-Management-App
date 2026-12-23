import assert from "node:assert/strict";
import test from "node:test";

import {
  computeWhatsAppContentKey,
  normalizeWhatsAppContentText,
} from "./whatsapp-content-identity.ts";
import { summarizeWhatsAppAssociationMediaRows } from "./whatsapp-association-media-summary.ts";

const NOW = new Date("2026-12-08T10:00:00.000Z");

test("the same stored images re-posted resolve to one content key", () => {
  const first = computeWhatsAppContentKey({
    imageSha256s: ["B".repeat(64), "a".repeat(64)],
  });
  const repost = computeWhatsAppContentKey({
    imageSha256s: ["a".repeat(64), "b".repeat(64), "a".repeat(64)],
  });
  assert.ok(first);
  assert.equal(first, repost);
});

test("different photos never share a key, even with identical words", () => {
  const text = "قاعدة ثلاجة عمودين بسعر 4000 ريال";
  const a = computeWhatsAppContentKey({
    text,
    imageSha256s: ["a".repeat(64)],
  });
  const b = computeWhatsAppContentKey({
    text,
    imageSha256s: ["b".repeat(64)],
  });
  assert.notEqual(a, b);
});

test("identical strong text re-posted resolves to one content key", () => {
  const first = computeWhatsAppContentKey({
    text: "قاعدة ثلاجة عمودين بسعر ٤٠٠٠ ريال",
  });
  const repost = computeWhatsAppContentKey({
    text: "قاعدة  ثلاجة عمودين بسعر 4000 ريال،،",
  });
  assert.ok(first);
  assert.equal(first, repost);
});

test("short or empty text alone has no identity", () => {
  assert.equal(computeWhatsAppContentKey({ text: "تمام" }), null);
  assert.equal(computeWhatsAppContentKey({ text: "وصل جديد" }), null);
  assert.equal(computeWhatsAppContentKey({ text: null }), null);
  assert.equal(computeWhatsAppContentKey({}), null);
  assert.equal(computeWhatsAppContentKey({ imageSha256s: [] }), null);
});

test("a one-word caption change does not split identical photos", () => {
  const a = computeWhatsAppContentKey({
    text: "جديد",
    imageSha256s: ["c".repeat(64)],
  });
  const b = computeWhatsAppContentKey({
    text: "وصل",
    imageSha256s: ["c".repeat(64)],
  });
  assert.equal(a, b);
});

test("normalization folds digits, diacritics and decorative elongation", () => {
  assert.equal(
    normalizeWhatsAppContentText("سجاد مطبخ ٣ ألوان"),
    normalizeWhatsAppContentText("سجاد مطبخ 3 الوان"),
  );
  assert.equal(
    normalizeWhatsAppContentText("نووووت سامسونج"),
    normalizeWhatsAppContentText("نوت سامسونج"),
  );
});

test("media summary collects stored image fingerprints only", () => {
  const summary = summarizeWhatsAppAssociationMediaRows(
    [
      { downloadStatus: "stored", mediaType: "image", sha256: "B".repeat(64) },
      { downloadStatus: "stored", mediaType: "image", sha256: "a".repeat(64) },
      { downloadStatus: "stored", mediaType: "image", sha256: "a".repeat(64) },
      { downloadStatus: "stored", mediaType: "video", sha256: "d".repeat(64) },
      { downloadStatus: "pending", mediaType: "image", sha256: "e".repeat(64) },
      { downloadStatus: "failed", mediaType: "image", sha256: "f".repeat(64) },
    ],
    NOW,
    NOW,
  );
  assert.deepEqual(summary.imageSha256s, ["a".repeat(64), "b".repeat(64)]);
});
