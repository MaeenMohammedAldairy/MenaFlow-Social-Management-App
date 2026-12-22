import { sql } from "drizzle-orm";

import { db } from "@workspace/db";

/**
 * The `unlinked_at` lifecycle stamp on `mena_whatsapp_connections`.
 *
 * Why this exists: the sources screen could only say "متصل" (connected) or
 * "جارٍ الإصلاح" (repairing). A connection the merchant had deliberately
 * unlinked therefore showed as permanently broken-and-being-repaired,
 * because nothing on the row distinguished "the merchant disconnected this"
 * from "the connection broke". `unlinked_at` is that distinction: stamped
 * when a disconnect is deliberate (the DELETE path) or provider-confirmed
 * (the reconcile sees the provider report `disconnected`), cleared when the
 * provider reports `connected` again.
 *
 * Why raw SQL behind a probe instead of a Drizzle column: the migration
 * (20261222014000_whatsapp_connection_unlinked_at.sql) is written and
 * verified locally but applies to the live project only with the release
 * that carries this batch (owner decision 2026-12-21). Declaring the column
 * in the Drizzle schema now would put `unlinked_at` into every full-row
 * select on this table and break them with 42703 until the migration lands.
 * So — following the `link_automation` precedent in
 * whatsapp-group-selection-save.ts — access goes through
 * information_schema-probed raw SQL and no-ops while the column is absent.
 * When the migration applies live, declare the column in
 * lib/db/src/schema/social.ts and this helper can retire.
 */

let columnPresent: boolean | null = null;
let lastNegativeProbeAt = 0;
const NEGATIVE_PROBE_TTL_MS = 60_000;

async function unlinkedAtColumnPresent(): Promise<boolean> {
  if (columnPresent === true) return true;
  if (
    columnPresent === false &&
    Date.now() - lastNegativeProbeAt < NEGATIVE_PROBE_TTL_MS
  ) {
    return false;
  }
  try {
    const result = await db.execute(sql`
      SELECT 1 AS present FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'mena_whatsapp_connections'
        AND column_name = 'unlinked_at'
    `);
    const rows = (result as unknown as { rows?: unknown[] }).rows ?? [];
    columnPresent = rows.length > 0;
  } catch {
    // A failed probe must never break connection handling; treat as absent
    // and retry on the negative TTL.
    columnPresent = false;
  }
  if (!columnPresent) lastNegativeProbeAt = Date.now();
  return columnPresent;
}

/** When this workspace's WhatsApp connection was last unlinked, if recorded. */
export async function getWhatsAppConnectionUnlinkedAt(
  workspaceId: string,
): Promise<Date | null> {
  if (!(await unlinkedAtColumnPresent())) return null;
  try {
    const result = await db.execute(sql`
      SELECT unlinked_at AS "unlinkedAt"
      FROM mena_whatsapp_connections
      WHERE workspace_id = ${workspaceId}
      LIMIT 1
    `);
    const rows =
      (result as unknown as { rows?: Array<{ unlinkedAt?: unknown }> }).rows ??
      [];
    const value = rows[0]?.unlinkedAt;
    if (value instanceof Date) return value;
    if (typeof value === "string" && value) {
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/** Record a deliberate/provider-confirmed unlink at `at`. No-op pre-migration. */
export async function stampWhatsAppConnectionUnlinkedAt(
  workspaceId: string,
  at: Date = new Date(),
): Promise<void> {
  if (!(await unlinkedAtColumnPresent())) return;
  try {
    await db.execute(sql`
      UPDATE mena_whatsapp_connections
      SET unlinked_at = ${at}
      WHERE workspace_id = ${workspaceId}
    `);
  } catch {
    // The stamp is display metadata; failing it must not fail the disconnect.
  }
}

/**
 * Stamp superseded history rows for one phone number.
 *
 * Re-linking the same number (typically from a new workspace, or after the
 * old row died disconnected) left every older row as a permanent
 * `disconnected` row with no `unlinked_at`, so the connections table read as
 * N simultaneous sessions for one number. Only rows already not active
 * (`disconnected`/`failed`) in OTHER workspaces are stamped — a workspace
 * legitimately sharing the number with an active row keeps its state, and
 * the stamp clears by itself if that workspace reconnects. Display metadata
 * only: failures are swallowed like the helpers above.
 */
export async function stampSupersededWhatsAppConnectionUnlinks(input: {
  phoneDigits: string;
  exceptWorkspaceId: string;
  at?: Date;
}): Promise<void> {
  const digits = input.phoneDigits.trim();
  if (!digits || !(await unlinkedAtColumnPresent())) return;
  try {
    await db.execute(sql`
      UPDATE mena_whatsapp_connections
      SET unlinked_at = ${input.at ?? new Date()}
      WHERE phone_digits = ${digits}
        AND workspace_id <> ${input.exceptWorkspaceId}
        AND status IN ('disconnected', 'failed')
        AND unlinked_at IS NULL
    `);
  } catch {
    // See stampWhatsAppConnectionUnlinkedAt.
  }
}

/** Clear the unlink stamp (the connection is live again). No-op pre-migration. */
export async function clearWhatsAppConnectionUnlinkedAt(
  workspaceId: string,
): Promise<void> {
  if (!(await unlinkedAtColumnPresent())) return;
  try {
    await db.execute(sql`
      UPDATE mena_whatsapp_connections
      SET unlinked_at = NULL
      WHERE workspace_id = ${workspaceId}
    `);
  } catch {
    // See stampWhatsAppConnectionUnlinkedAt.
  }
}
