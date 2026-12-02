import assert from "node:assert/strict";
import test from "node:test";
import {
  isMetaOrderIntent,
  parseMetaOrderPhone,
  parseMetaOrderQuantity,
} from "./order-intake-parsing.ts";

test("detects regional Arabic order intent phrases including reservation verbs", () => {
  assert.equal(isMetaOrderIntent("أبغا أحجز عطر العود"), true);
  assert.equal(isMetaOrderIntent("بشتري هذا المنتج"), true);
  assert.equal(isMetaOrderIntent("بغيت أطلب سماعة"), true);
  assert.equal(isMetaOrderIntent("كم السعر لو سمحت؟"), false);
});

test("parses plural Arabic unit quantities, dual nouns, and Arabic-Indic digits", () => {
  assert.equal(parseMetaOrderQuantity("أريد 3 حبات", false), 3);
  assert.equal(parseMetaOrderQuantity("أريد ٣ حبات", false), 3);
  assert.equal(parseMetaOrderQuantity("أبغى 5 قطع", false), 5);
  assert.equal(parseMetaOrderQuantity("أريد حبتين لو سمحت", false), 2);
  assert.equal(parseMetaOrderQuantity("2 حبة", true), 2);
  assert.equal(parseMetaOrderQuantity("٣ حبات", true), 3);
  assert.equal(parseMetaOrderQuantity("حبة", true), 1);
  assert.equal(parseMetaOrderQuantity("ثلاثة", true), 3);
  assert.equal(parseMetaOrderQuantity("أربع", true), 4);
  assert.equal(parseMetaOrderQuantity("0 حبات", true), null);
});

test("extracts WhatsApp-labeled and Arabic-Indic phone numbers cleanly", () => {
  assert.equal(
    parseMetaOrderPhone("شارع 60، رقم الواتس ٧٧٧ ١٢٣ ٤٥٦"),
    "777123456",
  );
  assert.equal(
    parseMetaOrderPhone("واتساب: +967 777-123-456"),
    "+967777123456",
  );
});
