import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// The retention purge itself lives in `client-error-reports.ts`, which imports
// the database, so the dependency-free runner cannot import it. What is checked
// here is the part that can silently rot: that the worker is registered and
// driven, and that the window resolves to a bounded number of days.

test("crash-report retention is a registered, always-on worker", async () => {
  const source = await readFile(
    new URL("./app-workers.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /name: "client-error-report-retention"/,
    "the purge must be registered like every other queue",
  );
  assert.match(source, /run: purgeOldClientErrorReports/);
  assert.match(
    source,
    /name: "client-error-report-retention",[\s\S]*?enabled: \(\) => true/,
    "retention must not depend on any credential or flag",
  );
});

test("the retention window is bounded and defaults to 30 days", async () => {
  const source = await readFile(
    new URL("./client-error-reports.ts", import.meta.url),
    "utf8",
  );
  // A default of "keep everything" is the failure this window exists to prevent.
  assert.match(source, /DEFAULT_CLIENT_ERROR_REPORT_RETENTION_DAYS = 30/);
  assert.match(source, /MIN_CLIENT_ERROR_REPORT_RETENTION_DAYS = 1/);
  // `last_seen_at`, not `first_seen_at`: a signature still crashing today is
  // current evidence however old its first row is.
  assert.match(source, /lt\(clientErrorReports\.lastSeenAt, cutoff\)/);
  // A failed purge returns -1 rather than pretending it deleted zero rows.
  assert.match(source, /return -1;/);
});
