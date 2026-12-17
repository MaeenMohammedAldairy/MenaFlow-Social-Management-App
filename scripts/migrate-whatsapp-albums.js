/**
 * Legacy one-off WhatsApp album backfill (superseded by supabase/migrations/).
 *
 * Kept for operators upgrading a pre-2026-10-21 database only. All schema DDL
 * for current deployments belongs in `supabase/migrations/` — do not add new
 * schema changes here.
 *
 * Usage:
 *   pnpm run db:migrate:whatsapp-albums -- --report   # read-only candidate count
 *   pnpm run db:migrate:whatsapp-albums -- --apply    # apply inside one transaction
 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertAllowedDatabaseUrl,
  parseDatabaseUrl,
} from "../lib/db/src/connection-url.ts";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2];
if (!["--report", "--apply"].includes(mode)) {
  throw new Error("Usage: node scripts/migrate-whatsapp-albums.js --report|--apply");
}

try {
  process.loadEnvFile(path.resolve(scriptDir, "../.env"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const databaseUrl = parseDatabaseUrl(process.env.DATABASE_URL ?? "");
assertAllowedDatabaseUrl(databaseUrl);

const { Client } = createRequire(path.resolve(scriptDir, "../lib/db/package.json"))("pg");

const ALBUM_CANDIDATE_WHERE = `
  media_group_expected_count IS NOT NULL
  OR lower(coalesce(message_type, '')) LIKE '%album%'
  OR media_group_id IN (
    SELECT media_group_id
    FROM public.mena_whatsapp_messages
    WHERE media_group_id IS NOT NULL
    GROUP BY media_group_id
    HAVING count(*) > 1
  )
`;

async function main() {
  const client = new Client({ connectionString: databaseUrl.toString() });
  await client.connect();
  try {
    const tables = await client.query(
      "SELECT to_regclass('public.mena_whatsapp_messages') AS messages, to_regclass('public.mena_whatsapp_message_media') AS media",
    );
    if (!tables.rows[0]?.messages || !tables.rows[0]?.media) {
      throw new Error("WhatsApp message tables do not exist; run the base database migration first.");
    }

    if (mode === "--report") {
      const [candidates, alreadyFlagged, hasAlbumColumn] = await Promise.all([
        client.query(
          `SELECT COUNT(*)::int AS count FROM public.mena_whatsapp_messages WHERE ${ALBUM_CANDIDATE_WHERE}`,
        ),
        client.query(
          `SELECT COUNT(*)::int AS count FROM public.mena_whatsapp_messages WHERE media_group_is_album = TRUE`,
        ).catch(() => ({ rows: [{ count: null }] })),
        client.query(
          `SELECT COUNT(*)::int AS count FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'mena_whatsapp_messages' AND column_name = 'media_group_is_album'`,
        ),
      ]);
      console.log(JSON.stringify({
        albumColumnsPresent: hasAlbumColumn.rows[0].count === 1,
        albumCandidates: candidates.rows[0].count,
        alreadyFlaggedAsAlbum: alreadyFlagged.rows[0].count,
      }, null, 2));
      return;
    }

    await client.query("BEGIN");
    await client.query(`
      ALTER TABLE public.mena_whatsapp_messages
        ADD COLUMN IF NOT EXISTS media_group_id TEXT,
        ADD COLUMN IF NOT EXISTS media_group_is_album BOOLEAN NOT NULL DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS media_group_expected_count INTEGER,
        ADD COLUMN IF NOT EXISTS media_group_index INTEGER,
        ADD COLUMN IF NOT EXISTS media_download_status TEXT NOT NULL DEFAULT 'not_required',
        ADD COLUMN IF NOT EXISTS media_download_error TEXT,
        ADD COLUMN IF NOT EXISTS source_media_payload JSONB
    `);
    await client.query(`
      ALTER TABLE public.mena_whatsapp_message_media
        ADD COLUMN IF NOT EXISTS media_index INTEGER NOT NULL DEFAULT 0
    `);
    const updated = await client.query(`
      UPDATE public.mena_whatsapp_messages AS message
      SET media_group_is_album = TRUE
      WHERE message.media_group_is_album = FALSE
        AND (
          message.media_group_expected_count IS NOT NULL
          OR lower(coalesce(message.message_type, '')) LIKE '%album%'
          OR message.media_group_id IN (
            SELECT media_group_id
            FROM public.mena_whatsapp_messages
            WHERE media_group_id IS NOT NULL
            GROUP BY media_group_id
            HAVING count(*) > 1
          )
        )
    `);
    // Never recreate the legacy owner-scoped unique index on workspace-scoped
    // databases: H4-a replaced it with workspace-scoped unique indexes in
    // `supabase/migrations/` and dropped the legacy index in Contract.
    const schemaScope = await client.query(`
      SELECT
        EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'mena_whatsapp_message_media'
            AND column_name = 'workspace_id'
        ) AS has_workspace_id,
        to_regclass('public.mena_whatsapp_message_media_ws_inst_jid_msg_idx_type_key') IS NOT NULL
          AS has_workspace_index
    `);
    const isWorkspaceScoped =
      Boolean(schemaScope.rows[0]?.has_workspace_id) ||
      Boolean(schemaScope.rows[0]?.has_workspace_index);
    if (!isWorkspaceScoped) {
      await client.query(`
        ALTER TABLE public.mena_whatsapp_message_media
          DROP CONSTRAINT IF EXISTS mena_whatsapp_message_media_owner_id_instance_name_group_jid_message_id_media_type_key
      `);
      await client.query(`
        ALTER TABLE public.mena_whatsapp_message_media
          DROP CONSTRAINT IF EXISTS mena_whatsapp_message_media_owner_id_instance_name_group_ji_key
      `);
      await client.query("DROP INDEX IF EXISTS public.mena_whatsapp_message_media_unique_key");
      await client.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS mena_whatsapp_message_media_unique_key
          ON public.mena_whatsapp_message_media (
            owner_id, instance_name, group_jid, message_id, media_index, media_type
          )
      `);
    }
    await client.query("COMMIT");
    console.log(
      `WhatsApp album backfill completed; ${updated.rowCount} existing message row(s) flagged as albums` +
        (isWorkspaceScoped
          ? " (skipped legacy owner-scoped media unique index DDL on workspace-scoped schema)."
          : "."),
    );
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("WhatsApp album migration failed:", error.message);
  process.exitCode = 1;
});
