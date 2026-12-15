import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "./schema/index.ts";
import { assertAllowedDatabaseUrl, parseDatabaseUrl } from "./connection-url.ts";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

if (!process.env.DATABASE_URL) {
  for (const f of [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../.env"),
    path.resolve(process.cwd(), "../../.env"),
    path.resolve(moduleDir, "../../../.env"),
    path.resolve(moduleDir, "../../../../.env"),
  ]) {
    try {
      process.loadEnvFile(f);
      if (process.env.DATABASE_URL) break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

const { Pool } = pg;

// Parsed through a helper rather than `new URL()` directly: a password with
// un-encoded special characters makes the bare constructor throw `ERR_INVALID_URL`
// whose error object echoes the whole connection string — i.e. the password —
// into the deployment log. The helper fails with guidance and without the secret.
const databaseUrl = parseDatabaseUrl(process.env.DATABASE_URL ?? "");
assertAllowedDatabaseUrl(databaseUrl);

function envPositiveInt(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

export const pool = new Pool({
  connectionString: databaseUrl.toString(),
  // Bounded pool: default to eight connections per replica so short advisory
  // locks or background worker passes do not starve HTTP requests, while still
  // leaving headroom for overlapping deploys under Supabase's session ceiling.
  max: envPositiveInt("DB_POOL_MAX") ?? 8,
  connectionTimeoutMillis: envPositiveInt("DB_CONNECTION_TIMEOUT_MS") ?? 10_000,
  idleTimeoutMillis: envPositiveInt("DB_IDLE_TIMEOUT_MS") ?? 30_000,
  statement_timeout: envPositiveInt("DB_STATEMENT_TIMEOUT_MS") ?? 30_000,
});
export const db = drizzle(pool, { schema });

export * from "./schema/index.ts";
