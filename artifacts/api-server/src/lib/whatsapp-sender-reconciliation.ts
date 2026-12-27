/**
 * whatsapp-sender-reconciliation.ts
 *
 * The periodic answer to "the registry learned something — did the rows hear it?"
 *
 * Attribution is not a moment, it is a state that goes stale. A history import
 * usually arrives while the LID↔phone pair is still unknown, so the row keeps
 * the only thing the payload carried: the number, in `sender_name`. The registry
 * learns that pair later, from a different message, and nothing went back to the
 * rows it would now resolve — 1,161 messages were recovered only because a
 * migration ran by hand, and 984 more had the identity while still displaying
 * the number.
 *
 * The importer now keeps a number only when nothing better exists, which makes
 * every unresolved row a *pending* attribution rather than a loss. This pass is
 * what settles them: it re-asks each group's own registry, exactly as the
 * importer does, and writes only what the registry actually says.
 *
 * Three rules, all of them the ones already applied by hand:
 * - only rows whose name is a bare 14–15 digit LID — a real name is never
 *   revisited, because the merchant's own words outrank the registry's;
 * - the identity and the name each come from the resolver, which returns `null`
 *   on ambiguity, and `null` means "leave the column alone", never "pick one";
 * - `sender_id` is only ever *filled*, never overwritten: a row that already has
 *   one keeps it even if the registry now disagrees, so a disagreement stays
 *   visible instead of being silently re-labelled.
 *
 * `updated_at` is not touched: this repairs an attribution, it is not a new
 * observation, and bumping it would let a three-week-old row outrank a fresh one
 * in every surface that sorts by recency.
 *
 * The planner is pure and the runner is thin, so the part that matters — which
 * rows move, and to what — is tested without a database.
 */

import { and, asc, inArray, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { menaWhatsAppMessages } from "@workspace/db/schema";
import { isWhatsAppNumericLid } from "./whatsapp-message-sender.ts";
import {
  resolveWhatsAppSenderByNumericLidIdentity,
  type WhatsAppNumericLidIdentity,
} from "./whatsapp-sender-registry.ts";
import {
  planWhatsAppSenderReconciliation,
  tupleKey,
  type SenderReconciliationRow,
} from "./whatsapp-sender-reconciliation-plan.ts";
import { isOptionalWhatsAppTableUnavailable } from "./whatsapp-content-association-logic.ts";
import { logger } from "./logger.ts";

export type SenderReconciliationResult = {
  scanned: number;
  attributed: number;
  renamed: number;
};

/** Rows per pass. The backlog this repairs is a handful of rows, not a table. */
export const WHATSAPP_SENDER_RECONCILIATION_LIMIT = 500;

let passRunning = false;

/**
 * Re-attribute stored messages from each group's registry.
 *
 * Bounded by `limit`, idempotent (a resolved row stops being a candidate), and
 * safe to run from several instances: two passes write the same values, and
 * neither touches a name that is no longer a LID.
 */
export async function reconcileWhatsAppSenderIdentities(input?: {
  limit?: number;
}): Promise<SenderReconciliationResult> {
  const limit = Math.max(
    1,
    Math.min(input?.limit ?? WHATSAPP_SENDER_RECONCILIATION_LIMIT, 5_000),
  );
  if (passRunning) return { scanned: 0, attributed: 0, renamed: 0 };
  passRunning = true;
  try {
    const numericName = sql`btrim(coalesce(${menaWhatsAppMessages.senderName}, '')) ~ '^[0-9]{14,15}$'`;
    let rows: SenderReconciliationRow[];
    try {
      rows = await db
        .select({
          id: menaWhatsAppMessages.id,
          workspaceId: menaWhatsAppMessages.workspaceId,
          instanceName: menaWhatsAppMessages.instanceName,
          groupId: menaWhatsAppMessages.groupId,
          senderId: menaWhatsAppMessages.senderId,
          senderName: menaWhatsAppMessages.senderName,
        })
        .from(menaWhatsAppMessages)
        .where(numericName)
        // Oldest first, so a pass that hits its bound still makes progress on the
        // rows that have waited longest.
        .orderBy(asc(menaWhatsAppMessages.createdAt))
        .limit(limit);
    } catch (error) {
      if (!isOptionalWhatsAppTableUnavailable(error)) throw error;
      return { scanned: 0, attributed: 0, renamed: 0 };
    }
    if (rows.length === 0) return { scanned: 0, attributed: 0, renamed: 0 };

    const identities = new Map<string, WhatsAppNumericLidIdentity | null>();
    for (const row of rows) {
      const lid = row.senderName?.trim() ?? "";
      if (!row.groupId || !isWhatsAppNumericLid(lid)) continue;
      const key = tupleKey({
        workspaceId: row.workspaceId,
        instanceName: row.instanceName,
        groupId: row.groupId,
        lid,
      });
      if (identities.has(key)) continue;
      identities.set(
        key,
        await resolveWhatsAppSenderByNumericLidIdentity({
          workspaceId: row.workspaceId,
          instanceName: row.instanceName,
          groupId: row.groupId,
          numericLid: lid,
        }),
      );
    }

    const actions = planWhatsAppSenderReconciliation(
      rows,
      (lookup) => identities.get(tupleKey(lookup)) ?? null,
    );

    let attributed = 0;
    let renamed = 0;
    for (const action of actions) {
      if (action.senderId && action.idsWithoutSenderId.length > 0) {
        const updated = await db
          .update(menaWhatsAppMessages)
          .set({ senderId: action.senderId })
          .where(
            and(
              inArray(menaWhatsAppMessages.id, action.idsWithoutSenderId),
              // Only rows that still have no identity: a concurrent import may
              // have written one between the read above and this update.
              sql`${menaWhatsAppMessages.senderId} is null`,
            ),
          )
          .returning({ id: menaWhatsAppMessages.id });
        attributed += updated.length;
      }
      if (action.senderName) {
        const updated = await db
          .update(menaWhatsAppMessages)
          .set({ senderName: action.senderName })
          .where(
            and(
              inArray(menaWhatsAppMessages.id, action.ids),
              // The row must still be named by the LID: a merchant rename in the
              // meantime is theirs, not ours to overwrite.
              numericName,
            ),
          )
          .returning({ id: menaWhatsAppMessages.id });
        renamed += updated.length;
      }
    }
    if (attributed || renamed) {
      logger.info(
        {
          scanned: rows.length,
          attributed,
          renamed,
          actions: actions.length,
        },
        "WHATSAPP_SENDER_IDENTITIES_RECONCILED",
      );
    }
    return { scanned: rows.length, attributed, renamed };
  } finally {
    passRunning = false;
  }
}
