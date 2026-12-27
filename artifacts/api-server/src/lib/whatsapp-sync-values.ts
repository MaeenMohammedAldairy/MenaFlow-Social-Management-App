/**
 * whatsapp-sync-values.ts
 *
 * Two value readers the sync engine needs on every page of a history import.
 *
 * They live here because `whatsapp-sync.ts` is at its file-length ceiling: a
 * cursor parser that refuses to guess and an array reader that refuses to throw
 * on a field Evolution sometimes sends as a string.
 */

import { parseWhatsAppHistoryTimestamp } from "./whatsapp-history.ts";

/**
 * The cursor a caller asked to resume from.
 *
 * An unreadable cursor raises instead of silently restarting from the top: a
 * full re-import is expensive and looks like new messages, while a clear error
 * is answered by the client that sent the cursor.
 */
export function persistedWhatsAppCursor(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  const cursor = parseWhatsAppHistoryTimestamp(value);
  if (!cursor) throw new Error("WHATSAPP_SYNC_CURSOR_INVALID");
  return cursor;
}

/** A list-shaped payload field, whatever the provider sent instead of a list. */
export function arrayFromUnknown(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
