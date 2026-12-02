import { randomUUID } from "node:crypto";
import { db, menaWhatsAppWebhookInbox as inbox } from "@workspace/db";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { logger } from "./logger.ts";
import { decryptSensitiveValue, encryptSensitiveValue } from "./meta-token-crypto.ts";
import { processAcceptedWhatsAppWebhookEvent } from "./whatsapp-sync.ts";
import {
  encodeWhatsAppWebhookDelivery,
  isWebhookInboxDeliveryExhausted,
  webhookInboxRetrySeconds,
  WEBHOOK_INBOX_LEASE_SECONDS,
  WEBHOOK_INBOX_MAX_ATTEMPTS,
  WEBHOOK_INBOX_RETENTION_DAYS,
} from "./whatsapp-webhook-inbox-policy.ts";

/** The HTTP handler may acknowledge only after this insert commits. */
export async function enqueueWhatsAppWebhookDelivery(body: unknown): Promise<boolean> {
  const { serialized, deliveryKey } = encodeWhatsAppWebhookDelivery(body);
  const [inserted] = await db.insert(inbox)
    .values({ deliveryKey, encryptedPayload: encryptSensitiveValue(serialized) })
    .onConflictDoNothing()
    .returning({ deliveryKey: inbox.deliveryKey });
  return Boolean(inserted);
}

async function claimWhatsAppWebhookDelivery(claimToken: string) {
  return db.transaction(async (tx) => {
    const [candidate] = await tx.select({ deliveryKey: inbox.deliveryKey }).from(inbox)
      .where(and(isNotNull(inbox.encryptedPayload), sql`${inbox.availableAt} <= now()`))
      .orderBy(asc(inbox.availableAt), asc(inbox.createdAt), asc(inbox.deliveryKey))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!candidate) return undefined;
    const [claimed] = await tx.update(inbox).set({
      claimToken,
      attempts: sql`${inbox.attempts} + 1`,
      availableAt: sql`now() + ${WEBHOOK_INBOX_LEASE_SECONDS} * interval '1 second'`,
    }).where(eq(inbox.deliveryKey, candidate.deliveryKey)).returning();
    return claimed;
  });
}

export async function processWhatsAppWebhookInbox(): Promise<void> {
  const deadline = Date.now() + 3_000;
  for (let i = 0; i < 20 && Date.now() < deadline; i += 1) {
    const token = randomUUID();
    const delivery = await claimWhatsAppWebhookDelivery(token);
    if (!delivery?.encryptedPayload) return;
    const ownsClaim = and(eq(inbox.deliveryKey, delivery.deliveryKey), eq(inbox.claimToken, token));
    try {
      const payload: unknown = JSON.parse(decryptSensitiveValue(delivery.encryptedPayload));
      await processAcceptedWhatsAppWebhookEvent(payload);
    } catch {
      // Provider payloads and query errors can contain message content. Never log them here.
      if (isWebhookInboxDeliveryExhausted(delivery.attempts)) {
        logger.error(
          {
            deliveryKey: delivery.deliveryKey,
            attempts: delivery.attempts,
            maxAttempts: WEBHOOK_INBOX_MAX_ATTEMPTS,
          },
          "WhatsApp inbox delivery exhausted retries; dropping payload",
        );
        await db
          .update(inbox)
          .set({ claimToken: null, encryptedPayload: null })
          .where(ownsClaim);
      } else {
        logger.warn(
          { deliveryKey: delivery.deliveryKey, attempts: delivery.attempts },
          "WhatsApp inbox delivery failed; retry scheduled",
        );
        await db.update(inbox).set({
          claimToken: null,
          availableAt: sql`now() + ${webhookInboxRetrySeconds(delivery.attempts)} * interval '1 second'`,
        }).where(ownsClaim);
      }
      continue;
    }
    // Keep the dedupe marker without retaining the content. If this write fails,
    // the lease expires and the existing message uniqueness rules handle replay.
    await db.update(inbox).set({ claimToken: null, encryptedPayload: null }).where(ownsClaim);
  }
}

export async function purgeExpiredWhatsAppWebhookDeliveries(): Promise<void> {
  const expired = db.select({ deliveryKey: inbox.deliveryKey }).from(inbox)
    .where(and(
      sql`${inbox.createdAt} < now() - ${WEBHOOK_INBOX_RETENTION_DAYS} * interval '1 day'`,
      sql`(${inbox.claimToken} is null or ${inbox.availableAt} <= now())`,
    ))
    .orderBy(asc(inbox.createdAt))
    .limit(1000);
  const result = await db.delete(inbox).where(sql`${inbox.deliveryKey} in (${expired}) and (${inbox.claimToken} is null or ${inbox.availableAt} <= now())`)
    .returning({ pending: sql<boolean>`${inbox.encryptedPayload} is not null` });
  const expiredPending = result.filter((row) => row.pending).length;
  if (expiredPending) logger.warn({ expiredPending }, "WhatsApp inbox deliveries expired before processing");
}
