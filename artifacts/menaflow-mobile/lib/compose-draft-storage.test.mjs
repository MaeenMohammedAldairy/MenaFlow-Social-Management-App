import assert from "node:assert/strict";
import test from "node:test";
import {
  composeDraftStorageKey,
  hasMeaningfulComposeDraft,
  parseSavedComposeDraft,
} from "./compose-draft-storage.ts";
import { normalizeArabicDigits } from "./formatting.ts";

test("scopes compose draft storage keys by workspace", () => {
  assert.equal(composeDraftStorageKey("ws-1"), "menaflow:compose-draft:ws-1");
  assert.equal(composeDraftStorageKey(null), "menaflow:compose-draft:default");
});

test("parses valid saved drafts and drops corrupt or empty payloads", () => {
  const valid = parseSavedComposeDraft(
    JSON.stringify({
      title: "عرض رمضان",
      body: "خصم 20%",
      idea: "",
      businessContext: "",
      tone: "promotional",
      selected: ["instagram"],
      media: [
        {
          id: "product-media-image-1",
          url: "https://media.example/preview",
          mediaType: "image",
        },
      ],
      scheduleOpen: true,
      scheduleDate: "2026-12-20",
      scheduleTime: "16:30",
      savedAt: "2026-12-01T10:00:00.000Z",
    }),
  );
  assert.ok(valid);
  assert.equal(valid.title, "عرض رمضان");
  assert.equal(valid.tone, "promotional");
  assert.deepEqual(valid.selected, ["instagram"]);
  assert.deepEqual(valid.media, [
    {
      id: "product-media-image-1",
      url: "https://media.example/preview",
      mediaType: "image",
    },
  ]);
  assert.equal(valid.scheduleOpen, true);
  assert.equal(valid.scheduleDate, "2026-12-20");
  assert.equal(valid.scheduleTime, "16:30");

  assert.equal(parseSavedComposeDraft("{bad json"), null);
  assert.equal(
    parseSavedComposeDraft(
      JSON.stringify({ title: "  ", body: "", idea: "", businessContext: "" }),
    ),
    null,
  );
  assert.equal(
    hasMeaningfulComposeDraft({
      title: "",
      body: "محتوى",
      idea: "",
      businessContext: "",
    }),
    true,
  );
});

test("normalizes Arabic-Indic digits in scheduled date and time strings", () => {
  assert.equal(normalizeArabicDigits("٢٠٢٦-١٢-٠٥").trim(), "2026-12-05");
  assert.equal(normalizeArabicDigits("١٤:٣٠").trim(), "14:30");
});
