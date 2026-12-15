import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { logPoolErrors } from "./pool-error-logging.ts";

test("an idle pool client error is logged instead of crashing the process", () => {
  const pool = new EventEmitter();
  const logged = [];
  logPoolErrors(pool, {
    error: (obj, msg) => logged.push({ obj, msg }),
  });

  const failure = new Error(
    "terminating connection due to administrator command",
  );
  // With no listener this emit would throw and end the test process.
  assert.doesNotThrow(() => pool.emit("error", failure));

  assert.equal(logged.length, 1);
  assert.equal(logged[0].obj.err, failure);
  assert.match(logged[0].msg, /pool client failed while idle/);
});
