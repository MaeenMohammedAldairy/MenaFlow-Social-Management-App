import assert from "node:assert/strict";
import test from "node:test";
import { formatUserErrorMessage } from "./user-error-message.ts";

test("preserves intentional Arabic error messages from the API", () => {
  const msg = formatUserErrorMessage(
    new Error("لم يعد هذا المنشور قابلاً للتعديل."),
    "تعذر حفظ التعديل.",
  );
  assert.equal(msg, "لم يعد هذا المنشور قابلاً للتعديل.");
});

test("replaces raw English network errors with clear Arabic copy", () => {
  assert.equal(
    formatUserErrorMessage(new Error("Failed to fetch"), "تعذر الإرسال."),
    "تعذّر الاتصال بالخادم. تحقق من اتصالك بالإنترنت ثم أعد المحاولة.",
  );
  assert.equal(
    formatUserErrorMessage(
      new TypeError("Network request failed"),
      "تعذر الإرسال.",
    ),
    "تعذّر الاتصال بالخادم. تحقق من اتصالك بالإنترنت ثم أعد المحاولة.",
  );
});

test("replaces TimeoutError and timeout strings with Arabic timeout copy", () => {
  const timeoutError = new Error("Request aborted");
  timeoutError.name = "TimeoutError";
  assert.equal(
    formatUserErrorMessage(timeoutError, "تعذر الإرسال."),
    "انتهت مهلة الاتصال بالخادم. أعد المحاولة بعد لحظات.",
  );
  assert.equal(
    formatUserErrorMessage(
      new Error("The operation timed out"),
      "تعذر الإرسال.",
    ),
    "انتهت مهلة الاتصال بالخادم. أعد المحاولة بعد لحظات.",
  );
});

test("falls back to caller-provided Arabic copy for non-Arabic technical errors", () => {
  assert.equal(
    formatUserErrorMessage(
      new Error("Unexpected token '<' in JSON at position 0"),
      "تعذر حفظ المنشور.",
    ),
    "تعذر حفظ المنشور.",
  );
  assert.equal(
    formatUserErrorMessage(null, "تعذر حفظ المنشور."),
    "تعذر حفظ المنشور.",
  );
});

test("an early abort is not reported as an expired server deadline", () => {
  const error = Object.assign(new Error("Request aborted"), {
    name: "AbortError",
  });
  assert.equal(
    formatUserErrorMessage(error, "خطأ"),
    "انقطع الطلب قبل اكتماله. أعد المحاولة.",
  );
});
