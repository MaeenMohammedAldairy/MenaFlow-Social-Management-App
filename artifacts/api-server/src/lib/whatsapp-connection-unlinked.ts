import { sql } from "drizzle-orm";

import { db } from "@workspace/db";

/**
 * Marks history rows superseded by a new link of the same phone number.
 *
 * `unlinked_at` means "only an explicit connect may bring this row back" (see
 * whatsapp-connection-reactivation.ts). The routes write it together with the
 * status they change; this module only covers OTHER workspaces' rows. It stays
 * raw SQL behind a probe because it also reads the generated `phone_digits`
 * column and must no-op against a database missing either.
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

/**
 * Stamp superseded history rows for one phone number.
 *
 * Re-linking the same number (typically from a new workspace, or after the
 * old row died disconnected) left every older row as a permanent
 * `disconnected` row with no `unlinked_at`, free to follow the new session.
 * Only rows already not active (`disconnected`/`failed`) in OTHER workspaces
 * are stamped — a workspace legitimately sharing the number with an active
 * row keeps its state, and the stamp clears when that workspace connects
 * again. Best effort: reactivation checks ownership on its own, so a failure
 * here must not fail the pairing.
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
    // Best effort, see above.
  }
}
