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

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

function sourceFiles(directory) {
  const root = new URL(`../${directory}/`, import.meta.url).pathname;
  const found = [];
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|mjs)$/.test(name)) found.push(join(directory, path.slice(root.length)));
    }
  };
  walk(root);
  return found;
}

test("the image builds with the same pnpm CI uses", () => {
  const dockerfile = read("Dockerfile");
  const ci = read(".github/workflows/ci.yml");
  const ciPnpm = /version:\s*([0-9.]+)/.exec(ci)?.[1];
  const imagePnpm = /corepack prepare pnpm@([0-9.]+)/.exec(dockerfile)?.[1];
  assert.ok(ciPnpm, "CI does not pin a pnpm version");
  assert.equal(
    imagePnpm,
    ciPnpm,
    `Dockerfile pins pnpm ${imagePnpm} but CI pins ${ciPnpm}; a mismatch rewrites pnpm-lock.yaml inside the image`,
  );
});

test("the image runs what the repository builds, from the path the code resolves", () => {
  const dockerfile = read("Dockerfile");
  assert.match(dockerfile, /pnpm run typecheck/, "the image must type-check before bundling");
  assert.match(dockerfile, /--filter @workspace\/api-server run build/);
  // app.ts resolves the owner console as ../../owner-console/dist from dist/index.mjs.
  assert.match(dockerfile, /artifacts\/owner-console\/dist/);
  assert.match(dockerfile, /dist\/index\.mjs/);
  assert.match(dockerfile, /USER menaflow/, "the runtime must not be root");
});

test("the production env example only names variables the code reads", () => {
  const env = read(".env.production.example");
  // Every source file that reads configuration, not a hand-picked subset: the
  // point of this check is to catch a rename in a file nobody thought of.
  const code = sourceFiles("artifacts/api-server/src")
    .concat(["lib/db/src/index.ts", "scripts/db-backup.mjs", "artifacts/api-server/build.mjs"])
    .map(read)
    .join("\n");
  const names = [...env.matchAll(/^([A-Z_][A-Z0-9_]*)=/gm)].map((match) => match[1]);
  assert.ok(names.length >= 30, `only ${names.length} variables documented`);
  // Compose-only and client-only names are read by compose or the mobile build.
  const external = new Set([
    "API_PORT", "EVOLUTION_PORT", "EVOLUTION_IMAGE", "EVOLUTION_PUBLIC_URL",
    "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", "MENAFLOW_WORKER_LOCK_KEY",
  ]);
  const unknown = names.filter(
    (name) => !external.has(name) && !code.includes(name),
  );
  assert.deepEqual(unknown, [], "these variables are documented but no code reads them");
});

test("compose runs exactly one queue driver and no database it cannot reach", () => {
  const compose = read("compose.yml");
  const apiServices = [...compose.matchAll(/^\s{2}(\w+):\s*$/gm)]
    .map((match) => match[1])
    .filter((name) => name === "api");
  assert.equal(apiServices.length, 1, "one api service, never a replica: queues are in-process");
  assert.match(compose, /stop_grace_period/, "shutdown must be allowed to release the queue lock");
  // lib/db refuses non-Supabase hosts; a compose Postgres would pass health
  // checks and then fail every query, so it must not be offered.
  assert.doesNotMatch(compose, /image:\s*postgres:/, "the database is managed at Supabase");
  assert.match(
    compose,
    /127\.0\.0\.1:\$\{EVOLUTION_PORT/,
    "the WhatsApp bridge must not be published on all interfaces",
  );
  assert.match(compose, /evolution_instances:/, "Evolution state must live in a named volume");
});

test("every file the contract test reads is actually committed", () => {
  // Learned the expensive way on 2026-11-30: `.gitignore` ignored `.env*` with a
  // single `!.env.example` exception, so `.env.production.example` existed on the
  // author's machine, was never committed, and this file's own env check failed
  // in CI while passing locally. A template nobody can clone is not a template.
  const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n");
  for (const path of [
    "Dockerfile",
    "compose.yml",
    ".dockerignore",
    ".env.production.example",
    ".env.example",
    "scripts/db-backup.mjs",
    "vercel.json",
  ]) {
    assert.ok(tracked.includes(path), `${path} must be committed, not only present locally`);
  }
});

test("Vercel web config lives at the repository root and rewrites Clerk SSO callbacks", () => {
  const vercel = JSON.parse(read("vercel.json"));
  assert.equal("crons" in vercel, false, "queue scheduling runs inside api-server, not Vercel crons");
  assert.ok(
    Array.isArray(vercel.rewrites) &&
      vercel.rewrites.some(
        (rule) => rule.source === "/sso-callback" && rule.destination === "/",
      ),
    "root vercel.json must rewrite /sso-callback to / so Clerk OAuth callbacks do not 404",
  );
});

test("the database module still refuses hosts that have no storage story", () => {
  const db = read("lib/db/src/index.ts");
  assert.match(db, /supabase\\.co/);
  assert.match(db, /pooler\\.supabase\\.com/);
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
