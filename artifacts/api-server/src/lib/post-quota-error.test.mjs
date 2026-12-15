import test from "node:test";
import assert from "node:assert/strict";
import { isPostQuotaError } from "./post-quota-error.ts";
test("recognizes wrapped trigger denials without mistaking other failures", () => {
  assert.equal(
    isPostQuotaError(
      new Error("query failed", {
        cause: new Error("SUBSCRIPTION_LIMIT_REACHED:posts"),
      }),
    ),
    true,
  );
  assert.equal(
    isPostQuotaError(new Error("SUBSCRIPTION_LIMIT_REACHED:ai")),
    false,
  );
  const cyclic = {};
  cyclic.cause = cyclic;
  assert.equal(isPostQuotaError(cyclic), false);
});
