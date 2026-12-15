import assert from "node:assert/strict";
import test from "node:test";
import {
  UNEXPECTED_SIGN_IN_STATUS_MESSAGE,
  requiresSecondFactor,
  signInOutcome,
} from "./sign-in-outcome.ts";

test("a complete sign-in activates the session", () => {
  assert.deepEqual(signInOutcome("complete"), { kind: "finalize" });
});

test("needs_new_password routes to the new-password step instead of an error", () => {
  // The regression this module exists for: Clerk returns this for a breached
  // or externally-reset password, and the screen used to answer "try again"
  // for a password that could never work again.
  assert.deepEqual(signInOutcome("needs_new_password"), {
    kind: "set-new-password",
  });
});

test("both second-factor statuses show the code field", () => {
  assert.deepEqual(signInOutcome("needs_second_factor"), {
    kind: "second-factor",
  });
  assert.deepEqual(signInOutcome("needs_client_trust"), {
    kind: "second-factor",
  });
  assert.equal(requiresSecondFactor("needs_second_factor"), true);
  assert.equal(requiresSecondFactor("needs_client_trust"), true);
});

test("a restarted attempt (needs_first_factor) is not an error", () => {
  assert.deepEqual(signInOutcome("needs_first_factor"), { kind: "ignore" });
});

test("empty and abandoned statuses are ignored, not reported as failures", () => {
  for (const status of [null, undefined, "", "abandoned"]) {
    assert.deepEqual(signInOutcome(status), { kind: "ignore" }, String(status));
  }
});

test("an unknown status gets the one generic message", () => {
  const outcome = signInOutcome("needs_something_new");
  assert.equal(outcome.kind, "error");
  assert.equal(outcome.message, UNEXPECTED_SIGN_IN_STATUS_MESSAGE);
});

test("requiresSecondFactor is false for every non-second-factor status", () => {
  for (const status of [
    "complete",
    "needs_new_password",
    "needs_first_factor",
    "",
    null,
  ]) {
    assert.equal(requiresSecondFactor(status), false, String(status));
  }
});
