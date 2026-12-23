import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

/**
 * The deployment definition is code, and like code it rots silently.
 *
 * These checks exist because each failure below has a specific, expensive
 * consequence:
 *
 * - A pnpm version that is not CI's rewrites the lockfile inside the image and
 *   the build fails at `--frozen-lockfile` on the next deploy.
 * - A variable renamed in `.env.production.example` that the code no longer
 *   reads is a required value that never arrives — the server refuses to start
 *   and the operator fills in the wrong line.
 * - A compose file with two API replicas would run two queue drivers.
 * - A database port published on all interfaces exposes it to the internet.
 * - A backup script that writes to `/tmp` produces backups a restart erases.
 */

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

function sourceFiles(directory) {
  const root = new URL(`../${directory}/`, import.meta.url).pathname;
  const found = [];
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      if (name === "node_modules" || name === "dist") continue;
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx|mjs|js)$/.test(name) && !name.endsWith(".test.mjs")) {
        found.push(join(directory, path.slice(root.length)));
      }
    }
  };
  walk(root);
  return found;
}

test("the image, corepack and CI all build with the same pnpm", () => {
  const dockerfile = read("Dockerfile");
  const ci = read(".github/workflows/ci.yml");
  const pkg = JSON.parse(read("package.json"));
  const ciPnpm = /version:\s*([0-9.]+)/.exec(ci)?.[1];
  const imagePnpm = /corepack prepare pnpm@([0-9.]+)/.exec(dockerfile)?.[1];
  assert.ok(ciPnpm, "CI does not pin a pnpm version");
  assert.equal(
    imagePnpm,
    ciPnpm,
    `Dockerfile pins pnpm ${imagePnpm} but CI pins ${ciPnpm}; a mismatch rewrites pnpm-lock.yaml inside the image`,
  );
  assert.equal(
    pkg.packageManager,
    `pnpm@${ciPnpm}`,
    "corepack packageManager must match CI",
  );
});

test("workspace install policy never strips platform native binaries", () => {
  const workspace = read("pnpm-workspace.yaml");
  assert.doesNotMatch(
    workspace,
    /(?:esbuild|rollup|lightningcss|oxide)>[^\n]+:\s*["']?-["']?\s*$/gm,
    "overriding platform native packages to '-' breaks macOS/Windows installs",
  );
  const pkg = JSON.parse(read("package.json"));
  for (const dep of Object.keys(pkg.devDependencies ?? {})) {
    assert.doesNotMatch(
      dep,
      /^@(esbuild|rollup)\/.+-/,
      "host-specific native binary must not be forced at root",
    );
  }
});

test("no runtime or operational script reads undocumented .env2 files", () => {
  const files = [
    ...sourceFiles("artifacts/api-server"),
    ...sourceFiles("artifacts/menaflow-mobile/scripts"),
    ...sourceFiles("scripts"),
    "artifacts/api-server/package.json",
    "lib/db/src/index.ts",
    "lib/db/drizzle.config.ts",
  ];
  for (const file of files) {
    assert.ok(
      !read(file).includes(".env2"),
      `${file} still reads undocumented .env2`,
    );
  }
});

test("the image runs what the repository builds, from the path the code resolves", () => {
  const dockerfile = read("Dockerfile");
  assert.match(
    dockerfile,
    /pnpm run typecheck/,
    "the image must type-check before bundling",
  );
  assert.match(dockerfile, /--filter @workspace\/api-server run build/);
  // app.ts resolves the owner console as ../../owner-console/dist from dist/index.mjs.
  assert.match(dockerfile, /artifacts\/owner-console\/dist/);
  assert.match(dockerfile, /dist\/index\.mjs/);
  assert.match(
    dockerfile,
    /deploy --prod \/prod\/api/,
    "externalized native deps (sharp) must be pruned for runtime",
  );
  assert.match(
    dockerfile,
    /\/prod\/api\/node_modules \/app\/artifacts\/api-server\/node_modules/,
    "runtime must include pruned node_modules or sharp fails at boot",
  );
  assert.match(dockerfile, /USER menaflow/, "the runtime must not be root");
});

test("the production env example only names variables the code reads", () => {
  const env = read(".env.production.example");
  // Every source file that reads configuration, not a hand-picked subset: the
  // point of this check is to catch a rename in a file nobody thought of.
  const code = sourceFiles("artifacts/api-server/src")
    .concat([
      "lib/db/src/index.ts",
      "scripts/db-backup.mjs",
      "artifacts/api-server/build.mjs",
    ])
    .map(read)
    .join("\n");
  const names = [...env.matchAll(/^([A-Z_][A-Z0-9_]*)=/gm)].map(
    (match) => match[1],
  );
  assert.ok(names.length >= 30, `only ${names.length} variables documented`);
  // Compose-only and client-only names are read by compose or the mobile build.
  const external = new Set([
    "API_PORT",
    "EVOLUTION_PORT",
    "EVOLUTION_IMAGE",
    "EVOLUTION_DATABASE_URL",
    "EVOLUTION_PUBLIC_URL",
    "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY",
    "MENAFLOW_WORKER_LOCK_KEY",
  ]);
  const unknown = names.filter(
    (name) => !external.has(name) && !code.includes(name),
  );
  assert.deepEqual(
    unknown,
    [],
    "these variables are documented but no code reads them",
  );
});

test("compose runs exactly one queue driver and no database it cannot reach", () => {
  const compose = read("compose.yml");
  const apiServices = [...compose.matchAll(/^\s{2}(\w+):\s*$/gm)]
    .map((match) => match[1])
    .filter((name) => name === "api");
  assert.equal(
    apiServices.length,
    1,
    "one api service, never a replica: queues are in-process",
  );
  assert.match(
    compose,
    /stop_grace_period/,
    "shutdown must be allowed to release the queue lock",
  );
  // lib/db refuses non-Supabase hosts; a compose Postgres would pass health
  // checks and then fail every query, so it must not be offered.
  assert.doesNotMatch(
    compose,
    /image:\s*postgres:/,
    "the database is managed at Supabase",
  );
  assert.match(
    compose,
    /127\.0\.0\.1:\$\{EVOLUTION_PORT/,
    "the WhatsApp bridge must not be published on all interfaces",
  );
  assert.match(
    compose,
    /evolution_instances:/,
    "Evolution state must live in a named volume",
  );
  // Evolution's startup script exits for any other provider.
  assert.match(
    compose,
    /DATABASE_PROVIDER:\s*(?:postgresql|mysql)\s*$/m,
    "Evolution supports only PostgreSQL or MySQL",
  );
  assert.match(
    compose,
    /DATABASE_CONNECTION_URI:\s*\$\{EVOLUTION_DATABASE_URL:\?/,
    "Evolution needs a database of its own, not the application's",
  );
});

test("every file the contract test reads is actually committed", () => {
  // Learned the expensive way on 2026-11-30: `.gitignore` ignored `.env*` with a
  // single `!.env.example` exception, so `.env.production.example` existed on the
  // author's machine, was never committed, and this file's own env check failed
  // in CI while passing locally. A template nobody can clone is not a template.
  const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split(
    "\n",
  );
  for (const path of [
    "Dockerfile",
    "compose.yml",
    ".dockerignore",
    ".env.production.example",
    ".env.example",
    "scripts/db-backup.mjs",
    "vercel.json",
  ]) {
    assert.ok(
      tracked.includes(path),
      `${path} must be committed, not only present locally`,
    );
  }
});

test("Vercel web config lives at the repository root and never routes crons into the SPA shell", () => {
  const vercel = JSON.parse(read("vercel.json"));
  assert.ok(
    Array.isArray(vercel.rewrites) &&
      vercel.rewrites.some(
        (rule) => rule.source === "/sso-callback" && rule.destination === "/",
      ),
    "root vercel.json must rewrite /sso-callback to / so Clerk OAuth callbacks do not 404",
  );
  // Root vercel.json deploys only the static Expo web app; a cron for /api/* is
  // valid ONLY if /api/* is proxied to the external API before the SPA fallback.
  if (Array.isArray(vercel.crons) && vercel.crons.length > 0) {
    const apiRewriteIndex = vercel.rewrites.findIndex(
      (rule) =>
        rule.source.startsWith("/api/") && /^https:\/\//.test(rule.destination),
    );
    const spaFallbackIndex = vercel.rewrites.findIndex(
      (rule) => rule.destination === "/" && rule.source.includes(".*"),
    );
    assert.ok(
      apiRewriteIndex >= 0 &&
        (spaFallbackIndex < 0 || apiRewriteIndex < spaFallbackIndex),
      "Vercel crons targeting /api/internal/worker-tick require an /api/* HTTPS rewrite ahead of the SPA fallback",
    );
  }
});

test("the database module still refuses non-Supabase hosts outside tests and explicit local dev", () => {
  const connectionUrl = read("lib/db/src/connection-url.ts");
  const index = read("lib/db/src/index.ts");
  assert.match(connectionUrl, /supabase\\.co/);
  assert.match(connectionUrl, /pooler\\.supabase\\.com/);
  assert.match(
    connectionUrl,
    /MENA_ALLOW_LOCAL_DB must not be enabled in production/,
  );
  assert.match(index, /assertAllowedDatabaseUrl\(databaseUrl\)/);
});

test("the backup script refuses every way a backup can look successful while empty", () => {
  const script = read("scripts/db-backup.mjs");
  // No implicit destination: a container restart erases /tmp.
  assert.match(script, /MENA_BACKUP_DIR غير مضبوط/);
  // A dump is verified by content, not by existence.
  assert.match(script, /--list/);
  // Restoring over the source database is refused, not merely warned about.
  assert.match(script, /قاعدة الهدف هي نفسها قاعدة المصدر/);
});
