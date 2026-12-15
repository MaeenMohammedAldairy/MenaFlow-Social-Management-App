import assert from "node:assert/strict";
import test from "node:test";
import {
  RESEND_COOLDOWN_MS,
  canResendAt,
  resendButtonLabel,
  resendSecondsRemaining,
} from "./resend-cooldown.ts";

test("a resend is allowed before anything was sent or when the deadline passed", () => {
  assert.equal(canResendAt(null, 1_000), true);
  const sent = 1_000_000;
  assert.equal(
    canResendAt(sent, sent),
    false,
    "the click that just sent must not re-arm",
  );
  assert.equal(canResendAt(sent, sent + RESEND_COOLDOWN_MS - 1), false);
  assert.equal(canResendAt(sent, sent + RESEND_COOLDOWN_MS), true);
});

test("a failed send leaves lastSentAt null so the merchant can retry at once", () => {
  // Nothing was delivered and the provider did not count the attempt, so the
  // cooldown must not be started by an error path.
  assert.equal(canResendAt(null, Date.now()), true);
});

test("a non-finite timestamp is treated as no cooldown instead of blocking forever", () => {
  assert.equal(canResendAt(Number.NaN, 5_000), true);
});

test("remaining seconds is whole, never negative, and matches the deadline", () => {
  const sent = 10_000;
  assert.equal(resendSecondsRemaining(sent, sent), 30);
  assert.equal(resendSecondsRemaining(sent, sent + 1_000), 29);
  assert.equal(resendSecondsRemaining(sent, sent + 29_500), 1);
  assert.equal(resendSecondsRemaining(sent, sent + RESEND_COOLDOWN_MS), 0);
  assert.equal(resendSecondsRemaining(sent, sent + 10 * RESEND_COOLDOWN_MS), 0);
  assert.equal(resendSecondsRemaining(null, 0), 0);
});

test("the countdown label is Arabic and falls back to the base label", () => {
  assert.equal(resendButtonLabel(0), "إرسال رمز جديد");
  assert.match(resendButtonLabel(12), /^إعادة الإرسال بعد 12 ثانية$/);
  assert.match(resendButtonLabel(1), /ثانية/);
});

test("a custom cooldown is honoured (password reset can be longer than sign-up)", () => {
  const sent = 0;
  assert.equal(canResendAt(sent, 59_999, 60_000), false);
  assert.equal(canResendAt(sent, 60_000, 60_000), true);
  assert.equal(resendSecondsRemaining(sent, 0, 60_000), 60);
});
