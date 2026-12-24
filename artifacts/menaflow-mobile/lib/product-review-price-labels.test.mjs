import assert from "node:assert/strict";
import test from "node:test";
import {
  isPreferenceWorthyPriceLabel,
  normalizePriceLabelPreferences,
  PRICE_LABEL_MAX_LENGTH,
  serializePriceLabelPreferences,
  setPriceLabelPreference,
} from "./product-review-price-labels.ts";

test("labels that split one product into two prices get the preference link", () => {
  for (const label of [
    "شمال",
    "جنوب الرياض",
    "قديم",
    "جملة",
    "جملةه",
    "تجزئة",
    "سعودي",
    "مستورد",
  ]) {
    assert.equal(isPreferenceWorthyPriceLabel(label), true, label);
  }
});

test("packaging labels are no longer hidden by the heuristic", () => {
  // The inline regex used to drop these, so a merchant pricing by carton or by
  // half-kilo had no way to order the options.
  for (const label of ["كرتونة", "نصف كيلو", "دستة", "علبة", "كبير"]) {
    assert.equal(isPreferenceWorthyPriceLabel(label), true, label);
  }
});

test("a bare amount or an empty label never earns a link", () => {
  for (const label of ["", "   ", null, undefined, "250", "٢٥٠ ريال"]) {
    assert.equal(isPreferenceWorthyPriceLabel(label), false, String(label));
  }
  assert.equal(
    isPreferenceWorthyPriceLabel("شمال".repeat(PRICE_LABEL_MAX_LENGTH)),
    false,
  );
});

test("stored preferences survive garbage and round-trip cleanly", () => {
  assert.deepEqual(normalizePriceLabelPreferences(null), {});
  assert.deepEqual(normalizePriceLabelPreferences("not json"), {});
  assert.deepEqual(normalizePriceLabelPreferences("[1,2]"), {});
  assert.deepEqual(
    normalizePriceLabelPreferences(
      JSON.stringify({
        ws_1: " شمال ",
        ws_2: 7,
        "": "x",
        ws_3: "ل".repeat(PRICE_LABEL_MAX_LENGTH + 1),
      }),
    ),
    { ws_1: "شمال" },
  );

  const serialized = serializePriceLabelPreferences({
    ws_b: "شمال",
    ws_a: "جملة",
    broken: "   ",
  });
  assert.deepEqual(normalizePriceLabelPreferences(serialized), {
    ws_a: "جملة",
    ws_b: "شمال",
  });
});

test("choosing a label replaces it, and choosing it again removes it", () => {
  const first = setPriceLabelPreference({}, "ws_1", "شمال");
  assert.deepEqual(first, { ws_1: "شمال" });
  const replaced = setPriceLabelPreference(first, "ws_1", "جملة");
  assert.deepEqual(replaced, { ws_1: "جملة" });
  // The card sends an empty label when the merchant taps «إلغاء التفضيل».
  assert.deepEqual(setPriceLabelPreference(replaced, "ws_1", ""), {});
  // Nothing is stored for a scope that never had a preference.
  assert.deepEqual(setPriceLabelPreference({}, "", "شمال"), {});
});
