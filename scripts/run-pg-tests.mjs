import { spawnSync } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const strict = process.argv.includes("--ci");
const env = { ...process.env, MENAFLOW_REQUIRE_PG: "true" };
const flags = [
  "--experimental-strip-types",
  "--experimental-test-module-mocks",
  "--test",
];
function run(args, stdout = "inherit") {
  const result = spawnSync(process.execPath, args, {
    env,
    stdio: ["inherit", stdout, "inherit"],
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (!strict) {
  process.exitCode = run(flags);
} else {
  const dir = mkdtempSync(join(tmpdir(), "menaflow-tests-"));
  const tap = join(dir, "results.tap");
  env.NODE_ENV = "test";
  env.MENAFLOW_REQUIRE_BACKUP_DRILL = "true";
  env.MENAFLOW_TEST_FILES_LOG = join(dir, "files.log");
  writeFileSync(env.MENAFLOW_TEST_FILES_LOG, "");
  console.log(`Test reports: ${dir}`);
  const fd = openSync(tap, "w");
  try {
    process.exitCode = run(
      [...flags, "--test-reporter=./scripts/pg-tap-reporter.mjs"],
      fd,
    );
  } finally {
    closeSync(fd);
  }
  console.log(
    readFileSync(tap, "utf8").trimEnd().split("\n").slice(-9).join("\n"),
  );
  if (!process.exitCode)
    process.exitCode = run(["scripts/verify-pg-tap.mjs", tap]);
  if (!process.exitCode) rmSync(dir, { recursive: true, force: true });
}
