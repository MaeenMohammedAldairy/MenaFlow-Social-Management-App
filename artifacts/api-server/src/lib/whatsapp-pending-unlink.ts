import {
  and,
  desc,
  eq,
  gt,
  isNull,
  or,
  inArray,
  notInArray,
  sql,
} from "drizzle-orm";

import { db, menaWhatsAppConnections } from "@workspace/db";

import { logger } from "./logger.ts";
import { EvolutionApiError, evolutionRequest } from "./whatsapp-evolution.ts";
import {
  ACTIVE_WHATSAPP_CONNECTION_STATUSES,
  whatsappPhoneLockKey,
} from "./whatsapp-phone-ownership.ts";

/** How long after an unlink a session left at the provider is looked for. */
const RETRY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ROWS_PER_RUN = 50;

/**
 * Deletes provider sessions whose workspace unlinked while Evolution was down
 * or refused the delete. Until then MenaFlow ignores the session, but the
 * device stays listed on the merchant's phone.
 *
 * Nothing records that a delete is owed, so every recent unlink is tried; the
 * provider answers 404 for the ones already gone. An instance another row still
 * uses is never touched, and the phone lock keeps a new pairing of the same
 * number, which reuses the instance name, from being deleted midway.
 */
export async function finishPendingWhatsAppUnlinks(
  now: Date = new Date(),
): Promise<number> {
  const active = [...ACTIVE_WHATSAPP_CONNECTION_STATUSES];
  const candidates = await db
    .select({
      instanceName: menaWhatsAppConnections.instanceName,
      phoneDigits: menaWhatsAppConnections.phoneDigits,
    })
    .from(menaWhatsAppConnections)
    .where(
      and(
        notInArray(menaWhatsAppConnections.status, active),
        gt(
          menaWhatsAppConnections.unlinkedAt,
          new Date(now.getTime() - RETRY_WINDOW_MS),
        ),
      ),
    )
    .orderBy(desc(menaWhatsAppConnections.unlinkedAt))
    .limit(MAX_ROWS_PER_RUN);

  let deleted = 0;
  const tried = new Set<string>();
  for (const { instanceName, phoneDigits } of candidates) {
    if (!phoneDigits || tried.has(instanceName)) continue;
    tried.add(instanceName);
    try {
      const removed = await db.transaction(async (tx) => {
        const lock = await tx.execute(
          sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${whatsappPhoneLockKey(phoneDigits)}, 0)) AS acquired`,
        );
        if (lock.rows[0]?.acquired !== true) return false;
        const [inUse] = await tx
          .select({ workspaceId: menaWhatsAppConnections.workspaceId })
          .from(menaWhatsAppConnections)
          .where(
            and(
              eq(menaWhatsAppConnections.instanceName, instanceName),
              or(
                inArray(menaWhatsAppConnections.status, active),
                // A brief provider drop, not an unlink; it recovers by itself.
                and(
                  eq(menaWhatsAppConnections.status, "disconnected"),
                  isNull(menaWhatsAppConnections.unlinkedAt),
                ),
              ),
            ),
          )
          .limit(1);
        if (inUse) return false;
        await evolutionRequest(
          `instance/delete/${encodeURIComponent(instanceName)}`,
          { method: "DELETE" },
        );
        return true;
      });
      if (removed) {
        deleted += 1;
        logger.info({ instanceName }, "WHATSAPP_PENDING_UNLINK_FINISHED");
      }
    } catch (error) {
      if (!(error instanceof EvolutionApiError)) throw error;
      if (error.statusCode === 404) continue;
      logger.warn(
        { instanceName, statusCode: error.statusCode, code: error.message },
        "WHATSAPP_PENDING_UNLINK_FAILED",
      );
      // A refusal concerns this instance only; anything else means the provider
      // itself is unusable, and the next run starts over.
      if (error.statusCode !== 400) break;
    }
  }
  return deleted;
}
