import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Every environment variable the code reads must be documented in one of the
 * environment templates, or be on the explicit list below with a reason.
 *
 * Why this exists: about eighty variables are read by the code, and several
 * operator-facing switches (worker flags, `MENA_WORKER_RUN_ONCE`, the local-DB
 * escape hatch) had no template entry at all, so they were discovered by reading
 * source. A variable missing from the template is also a variable nobody reviews
 * before production.
 */
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const TEMPLATES = [".env.example", ".env.production.example"];

/**
 * Read by the code but deliberately not an operator setting. Each entry says why.
 * An entry that the code no longer reads fails the test, so this list cannot rot.
 */
const NOT_OPERATOR_SETTINGS = new Map([
  [
    "MENAFLOW_TEST_DATABASE_URL",
    "test harness: Postgres target for the integration suites",
  ],
  [
    "WHATSAPP_TEST_DATABASE_URL",
    "test harness: alternative name for the same target",
  ],
  [
    "MENAFLOW_TEST_PG_SOCKET",
    "test harness: Unix socket directory for local Postgres",
  ],
  ["MENAFLOW_TEST_FILES_LOG", "CI: records which PG test files ran"],
  ["EXPO_PORT", "mobile dev server port (scripts/dev.js)"],
  [
    "BASE_PATH",
    "mobile static export base path (scripts/build.js, server/serve.js)",
  ],
  [
    "EAS_BUILD_PROFILE",
    "EAS build profile name read by an Expo config plugin at build time",
  ],
  [
    "CLERK_PROXY_URL",
    "build-script input that is turned into EXPO_PUBLIC_CLERK_PROXY_URL",
  ],
  [
    "MENA_SKIP_OWNER_CONSOLE_BUILD",
    "build flag for the API bundle (artifacts/api-server/build.mjs)",
  ],
  ["PG_DUMP", "backup tool path for scripts/db-backup.mjs"],
  ["PG_RESTORE", "restore tool path for scripts/db-backup.mjs"],
  ["PSQL", "client path for the backup verification in scripts/db-backup.mjs"],
  [
    "WHATSAPP_GROUP_IDENTITY_ALLOW_APPLY",
    "one-off migration script guard; refused in production",
  ],
]);

const CODE_ROOTS = [
  "artifacts/api-server/src",
  "artifacts/api-server/scripts",
  "artifacts/api-server/build.mjs",
  "artifacts/menaflow-mobile/app",
  "artifacts/menaflow-mobile/components",
  "artifacts/menaflow-mobile/lib",
  "artifacts/menaflow-mobile/scripts",
  "artifacts/menaflow-mobile/server",
  "artifacts/menaflow-mobile/plugins",
  "artifacts/menaflow-mobile/metro.config.js",
  "artifacts/owner-console/src",
  "artifacts/owner-console/vite.config.ts",
  "lib",
  "scripts",
];

function filesUnder(relative) {
  const absolute = path.join(repoRoot, relative);
  const stat = statSync(absolute);
  if (stat.isFile()) return [absolute];
  return readdirSync(absolute).flatMap((entry) => {
    if (["node_modules", "dist", "generated", "test-support"].includes(entry)) {
      return [];
    }
    return filesUnder(path.join(relative, entry));
  });
}

function isSourceFile(file) {
  return (
    /\.(ts|tsx|mjs|js|cjs)$/.test(file) &&
    !/\.test\.(ts|tsx|mjs|js|cjs)$/.test(file)
  );
}

function readCodeEnvNames() {
  const names = new Set();
  for (const root of CODE_ROOTS) {
    for (const file of filesUnder(root)) {
      if (!isSourceFile(file)) continue;
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(
        /process\.env(?:\.|\[\s*["'])([A-Z][A-Z0-9_]*)/g,
      )) {
        names.add(match[1]);
      }
      // An injected `env: NodeJS.ProcessEnv = process.env` parameter is
      // invisible to the scan above: that is how
      // `PRODUCT_EXTRACTION_BUNDLE_SETTLE_MS` stayed undocumented while this
      // gate passed. Cover `env.NAME` / `environment["NAME"]` reads too.
      for (const match of source.matchAll(
        /(?:^|[^\w$.])(?:env|environment)(?:\.|\[\s*["'])([A-Z][A-Z0-9_]*)/g,
      )) {
        names.add(match[1]);
      }
    }
  }
  return names;
}

function readTemplateNames() {
  const names = new Set();
  for (const template of TEMPLATES) {
    const source = readFileSync(path.join(repoRoot, template), "utf8");
    for (const match of source.matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=/gm)) {
      names.add(match[1]);
    }
  }
  return names;
}

test("every environment variable the code reads is documented in a template", () => {
  const codeNames = readCodeEnvNames();
  const templateNames = readTemplateNames();
  const undocumented = [...codeNames]
    .filter(
      (name) => !templateNames.has(name) && !NOT_OPERATOR_SETTINGS.has(name),
    )
    .sort();
  assert.deepEqual(
    undocumented,
    [],
    `Read by the code but missing from ${TEMPLATES.join(" and ")}: ${undocumented.join(", ")}. ` +
      "Add a commented entry to the template, or justify it in NOT_OPERATOR_SETTINGS.",
  );
});

test("the not-an-operator-setting list only names variables the code still reads", () => {
  const codeNames = readCodeEnvNames();
  const stale = [...NOT_OPERATOR_SETTINGS.keys()].filter(
    (name) => !codeNames.has(name),
  );
  assert.deepEqual(stale, [], `Stale entries: ${stale.join(", ")}`);
});
