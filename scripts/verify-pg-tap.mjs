/**
 * Fails CI if a `MENAFLOW_REQUIRE_PG=true` TAP run skipped any PostgreSQL
 * integration test, failed any test, or omitted a PG-gated test file entirely.
 *
 * Non-PG skips (e.g. optional reviewed extraction fixtures that have not been
 * exported yet) are allowed; PostgreSQL skips are not.
 *
 * Usage: node scripts/verify-pg-tap.mjs /tmp/menaflow-tests.tap
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const tapPath = process.argv[2];
if (!tapPath) {
  console.error("Usage: node scripts/verify-pg-tap.mjs <tap-file>");
  process.exit(2);
}

const tap = readFileSync(tapPath, "utf8");
const lines = tap.split("\n");
const summary = (key) => {
  const matches = [...tap.matchAll(new RegExp(`^# ${key} (\\d+)$`, "gm"))];
  return matches.length > 0 ? Number(matches.at(-1)[1]) : null;
};

const failed = summary("fail");
const cancelled = summary("cancelled");
if (failed !== 0 || cancelled !== 0) {
  console.error(
    `::error::Expected 0 failed and 0 cancelled tests, got fail=${failed}, cancelled=${cancelled}.`,
  );
  process.exit(1);
}

const pgSkips = lines.filter(
  (line) =>
    /# SKIP\b/i.test(line) &&
    /MENAFLOW_TEST_DATABASE_URL|MENAFLOW_TEST_PG_SOCKET|WHATSAPP_TEST_DATABASE_URL|PostgreSQL integration|PGlite not installed/i.test(
      line,
    ),
);
if (pgSkips.length > 0) {
  console.error(
    "::error::PostgreSQL integration tests were skipped despite MENAFLOW_REQUIRE_PG=true:",
  );
  for (const line of pgSkips) console.error(`  ${line}`);
  process.exit(1);
}

const pgFiles = execFileSync("git", ["ls-files", "artifacts/**/*.test.mjs"], {
  encoding: "utf8",
})
  .split("\n")
  .filter(Boolean)
  .filter((file) => {
    if (file.endsWith(".postgres.test.mjs")) return true;
    return /\bpgTestOptions\b|\bresolvePgTestTarget\b/.test(
      readFileSync(file, "utf8"),
    );
  })
  .sort();

const filesLog = process.env.MENAFLOW_TEST_FILES_LOG;
if (!filesLog) {
  console.error(
    "::error::Set MENAFLOW_TEST_FILES_LOG to the executed-files log written by scripts/pg-tap-reporter.mjs.",
  );
  process.exit(2);
}
const executedFiles = new Set(
  readFileSync(filesLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((file) => path.relative(process.cwd(), file)),
);

const missing = pgFiles.filter((file) => !executedFiles.has(file));
if (missing.length > 0) {
  console.error(
    "::error::These PostgreSQL-gated test files were not executed:",
  );
  for (const file of missing) console.error(`  ${file}`);
  process.exit(1);
}

console.log(
  `Verified ${pgFiles.length} PostgreSQL test files ran with 0 failures (${summary("pass")} passed, ${summary("skipped")} non-PG skips).`,
);
