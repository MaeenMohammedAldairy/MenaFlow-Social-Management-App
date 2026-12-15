import assert from "node:assert/strict";
import test from "node:test";
import {
  MEDIA_ATTACHMENT_LIMIT,
  MEDIA_FILE_MAX_BYTES,
  mediaCapacityError,
  mediaSelectionOverflowMessage,
  pickedMediaMimeType,
  pickedMediaValidationError,
} from "./media-upload-policy.ts";

test("shared media limits and picker validation match server limits", () => {
  assert.equal(MEDIA_ATTACHMENT_LIMIT, 20);
  assert.equal(MEDIA_FILE_MAX_BYTES, 20 * 1024 * 1024);
  assert.match(mediaCapacityError(20), /20/);
  assert.equal(mediaCapacityError(19), null);
  assert.match(mediaSelectionOverflowMessage(3, 1), /وسيطًا إضافيًا/);
  assert.equal(
    pickedMediaValidationError({
      fileSize: MEDIA_FILE_MAX_BYTES + 1,
      mimeType: "image/jpeg",
    }),
    "حجم كل ملف يجب ألا يتجاوز 20 ميغابايت.",
  );
  assert.equal(pickedMediaValidationError({ mimeType: "image/jpeg" }), null);
  assert.equal(pickedMediaValidationError({ type: "video" }), null);
  assert.ok(pickedMediaValidationError({ type: "unknown" }));
  assert.equal(pickedMediaMimeType({ type: "video" }), "video/mp4");
});
