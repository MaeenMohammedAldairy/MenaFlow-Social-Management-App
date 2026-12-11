import assert from "node:assert/strict";
import test from "node:test";

// The mapper is pure and lives with the shared vocabulary, so this test needs no
// database (unlike the module that writes the column).
import { sentAutoReplyDecision } from "./auto-reply-policy.ts";

test("a sent reply records corrected/clarification and defaults everything else to grounded", () => {
  assert.equal(sentAutoReplyDecision("grounded"), "grounded");
  assert.equal(sentAutoReplyDecision("corrected"), "corrected");
  assert.equal(sentAutoReplyDecision("clarification"), "clarification");
  // `withheld` replies are recorded where they are parked, never as a send.
  assert.equal(sentAutoReplyDecision("withheld"), "grounded");
  assert.equal(sentAutoReplyDecision(null), "grounded");
  assert.equal(sentAutoReplyDecision(undefined), "grounded");
});
