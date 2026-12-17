import { randomUUID } from "node:crypto";
import {
  db,
  menaWhatsAppConnections,
  menaWhatsAppWebhookInbox as inbox,
} from "@workspace/db";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { logger } from "./logger.ts";
import { decryptSensitiveValue, encryptSensitiveValue } from "./meta-token-crypto.ts";
import { processSchemaGate, SCHEMA_GATE_RECHECK_MS } from "./schema-readiness.ts";
import { processAcceptedWhatsAppWebhookEvent } from "./whatsapp-sync.ts";
import {
  type DeadLetterReplayInput,
  encodeWhatsAppWebhookDelivery,
  extractWebhookInstanceName,
  isWebhookInboxDeliveryExhausted,
  resolveWebhookDlqRetentionDays,
  webhookInboxRetrySeconds,
  WEBHOOK_INBOX_LEASE_SECONDS,
  WEBHOOK_INBOX_MAX_ATTEMPTS,
  WEBHOOK_INBOX_RETENTION_DAYS,
} from "./whatsapp-webhook-inbox-policy.ts";

/** The HTTP handler may acknowledge only after this insert commits. */
export async function enqueueWhatsAppWebhookDelivery(body: unknown): Promise<boolean> {
  const { serialized, deliveryKey } = encodeWhatsAppWebhookDelivery(body);
  const instanceName = extractWebhookInstanceName(body);
  const [inserted] = await db.insert(inbox)
    .values({
      deliveryKey,
      instanceName,
      encryptedPayload: encryptSensitiveValue(serialized),
    })
    .onConflictDoNothing()
    .returning({ deliveryKey: inbox.deliveryKey });
  return Boolean(inserted);
}

async function claimWhatsAppWebhookDelivery(claimToken: string) {
  return db.transaction(async (tx) => {
    const [candidate] = await tx.select({ deliveryKey: inbox.deliveryKey }).from(inbox)
      .where(and(
        isNotNull(inbox.encryptedPayload),
        isNull(inbox.deadLetteredAt),
        sql`${inbox.availableAt} <= now()`,
      ))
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

export async function processWhatsAppWebhookInbox(): Promise<number> {
  let processed = 0;
  let verifiedReadyThisBatch = false;
  const deadline = Date.now() + 3_000;
  for (let i = 0; i < 20 && Date.now() < deadline; i += 1) {
    const token = randomUUID();
    const delivery = await claimWhatsAppWebhookDelivery(token);
    if (!delivery?.encryptedPayload) return processed;
    processed += 1;
    const ownsClaim = and(eq(inbox.deliveryKey, delivery.deliveryKey), eq(inbox.claimToken, token));
    try {
      const payload: unknown = JSON.parse(decryptSensitiveValue(delivery.encryptedPayload));
      await processAcceptedWhatsAppWebhookEvent(payload);
    } catch (error) {
      // Provider payloads and query errors can contain message content. Never log them here.
      // When the database is behind migrations (e.g. missing ON CONFLICT unique index,
      // SQLSTATE 42P10), delegate to the shared rate-limited schema gate (which never logs
      // payloads or query text), release the claim without burning an attempt or DLQ-ing,
      // and stop draining this batch until the gate re-probes ready. If the catalog probe
      // reports the schema IS ready, record that for the rest of this batch so a bug
      // raising 42P10 cannot trigger a catalog probe per row, and fall through to the
      // normal retry/DLQ path so an unrelated bug cannot spin forever.
      if (processSchemaGate.noteError(error)) {
        const schemaReady = verifiedReadyThisBatch
          ? true
          : await processSchemaGate.shouldRun();
        if (!schemaReady) {
          const deferSeconds = Math.max(1, Math.ceil(SCHEMA_GATE_RECHECK_MS / 1000));
          await db.update(inbox).set({
            claimToken: null,
            attempts: sql`greatest(${inbox.attempts} - 1, 0)`,
            availableAt: sql`now() + ${deferSeconds} * interval '1 second'`,
          }).where(ownsClaim);
          return processed - 1;
        }
        verifiedReadyThisBatch = true;
      }
      if (isWebhookInboxDeliveryExhausted(delivery.attempts)) {
        logger.error(
          {
            deliveryKey: delivery.deliveryKey,
            instanceName: delivery.instanceName,
            attempts: delivery.attempts,
            maxAttempts: WEBHOOK_INBOX_MAX_ATTEMPTS,
          },
          "WhatsApp inbox delivery exhausted retries; moved to dead-letter queue",
        );
        // Retain ciphertext for the bounded DLQ window so an operator can replay
        // after fixing the underlying failure instead of silently losing orders.
        await db
          .update(inbox)
          .set({
            claimToken: null,
            deadLetteredAt: new Date(),
            lastError: "WEBHOOK_DELIVERY_EXHAUSTED",
            availableAt: sql`now() + interval '100 years'`,
          })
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
    await db.update(inbox).set({
      claimToken: null,
      encryptedPayload: null,
      deadLetteredAt: null,
      lastError: null,
    }).where(ownsClaim);
  }
  return processed;
}

export async function purgeExpiredWhatsAppWebhookDeliveries(): Promise<void> {
  const dlqRetentionDays = resolveWebhookDlqRetentionDays();
  // 1) Strip ciphertext from dead-letter rows past the DLQ window (the dedupe
  //    marker stays until normal inbox retention removes it).
  const stripped = await db
    .update(inbox)
    .set({ encryptedPayload: null, claimToken: null })
    .where(and(
      isNotNull(inbox.deadLetteredAt),
      isNotNull(inbox.encryptedPayload),
      sql`${inbox.deadLetteredAt} < now() - ${dlqRetentionDays} * interval '1 day'`,
    ))
    .returning({ deliveryKey: inbox.deliveryKey });
  if (stripped.length > 0) {
    logger.warn(
      { expiredDeadLetters: stripped.length, dlqRetentionDays },
      "WhatsApp dead-letter payloads expired before replay; ciphertext purged",
    );
  }

  // 2) Remove settled rows (and stripped DLQ markers) past dedupe retention.
  const expired = db.select({ deliveryKey: inbox.deliveryKey }).from(inbox)
    .where(and(
      sql`${inbox.createdAt} < now() - ${WEBHOOK_INBOX_RETENTION_DAYS} * interval '1 day'`,
      isNull(inbox.encryptedPayload),
      or(isNull(inbox.claimToken), sql`${inbox.availableAt} <= now()`),
    ))
    .orderBy(asc(inbox.createdAt))
    .limit(1000);
  await db.delete(inbox).where(
    and(
      sql`${inbox.deliveryKey} in (${expired})`,
      isNull(inbox.encryptedPayload),
      or(isNull(inbox.claimToken), sql`${inbox.availableAt} <= now()`),
    ),
  );
}

async function workspaceInstanceNames(workspaceId: string): Promise<Set<string>> {
  const rows = await db
    .select({ instanceName: menaWhatsAppConnections.instanceName })
    .from(menaWhatsAppConnections)
    .where(eq(menaWhatsAppConnections.workspaceId, workspaceId));
  return new Set(rows.map((row) => row.instanceName));
}

export type WhatsAppDeadLetterSummary = {
  deliveryKey: string;
  instanceName: string | null;
  attempts: number;
  deadLetteredAt: Date;
  lastError: string | null;
  createdAt: Date;
  hasPayload: boolean;
};

/**
 * Metadata-only DLQ listing for a workspace. Never decrypts or returns message
 * bodies; rows with an unknown instance are omitted unless claimed by replay.
 */
export async function listWhatsAppDeadLetterDeliveries(
  workspaceId: string,
  options: { instanceName?: string; limit?: number } = {},
): Promise<WhatsAppDeadLetterSummary[]> {
  const owned = await workspaceInstanceNames(workspaceId);
  if (options.instanceName && !owned.has(options.instanceName)) return [];
  const instances = options.instanceName ? [options.instanceName] : [...owned];
  if (instances.length === 0) return [];
  const limit = Math.min(100, Math.max(1, options.limit ?? 50));
  return db
    .select({
      deliveryKey: inbox.deliveryKey,
      instanceName: inbox.instanceName,
      attempts: inbox.attempts,
      deadLetteredAt: inbox.deadLetteredAt,
      lastError: inbox.lastError,
      createdAt: inbox.createdAt,
      hasPayload: sql<boolean>`${inbox.encryptedPayload} is not null`,
    })
    .from(inbox)
    .where(
      and(
        isNotNull(inbox.deadLetteredAt),
        inArray(inbox.instanceName, instances),
      ),
    )
    .orderBy(desc(inbox.deadLetteredAt), asc(inbox.deliveryKey))
    .limit(limit) as Promise<WhatsAppDeadLetterSummary[]>;
}

/**
 * Re-queues dead-letter deliveries owned by this workspace. Replay by explicit
 * keys (up to 50) or by owned instance (up to 100). Idempotent: if a replayed
 * event was already partially ingested, message uniqueness rules dedupe it.
 */
export async function replayWhatsAppDeadLetterDeliveries(
  workspaceId: string,
  input: DeadLetterReplayInput,
): Promise<{ replayed: number; skipped: number }> {
  const owned = await workspaceInstanceNames(workspaceId);
  if (input.instanceName && !owned.has(input.instanceName)) {
    return { replayed: 0, skipped: 0 };
  }

  const scope = input.deliveryKeys
    ? inArray(inbox.deliveryKey, input.deliveryKeys)
    : input.instanceName
      ? eq(inbox.instanceName, input.instanceName)
      : inArray(inbox.instanceName, [...owned]);
  if (!input.deliveryKeys && !input.instanceName && owned.size === 0) {
    return { replayed: 0, skipped: 0 };
  }

  const candidates = await db
    .select({
      deliveryKey: inbox.deliveryKey,
      instanceName: inbox.instanceName,
      encryptedPayload: inbox.encryptedPayload,
      claimToken: inbox.claimToken,
      availableAt: inbox.availableAt,
    })
    .from(inbox)
    .where(and(isNotNull(inbox.deadLetteredAt), scope))
    .orderBy(asc(inbox.deadLetteredAt))
    .limit(input.deliveryKeys ? input.deliveryKeys.length : 100);

  const allowedKeys: string[] = [];
  let skipped = input.deliveryKeys ? input.deliveryKeys.length - candidates.length : 0;
  for (const row of candidates) {
    if (row.claimToken && row.availableAt > new Date()) {
      skipped += 1;
      continue;
    }
    let instance = row.instanceName;
    if (!instance && row.encryptedPayload) {
      try {
        const payload: unknown = JSON.parse(
          decryptSensitiveValue(row.encryptedPayload),
        );
        instance = extractWebhookInstanceName(payload);
      } catch {
        skipped += 1;
        continue;
      }
    }
    if (!instance || !owned.has(instance) || !row.encryptedPayload) {
      skipped += 1;
      continue;
    }
    allowedKeys.push(row.deliveryKey);
  }
  if (allowedKeys.length === 0) return { replayed: 0, skipped };

  const replayed = await db
    .update(inbox)
    .set({
      attempts: 0,
      deadLetteredAt: null,
      lastError: null,
      claimToken: null,
      availableAt: new Date(),
    })
    .where(
      and(
        inArray(inbox.deliveryKey, allowedKeys),
        isNotNull(inbox.deadLetteredAt),
        isNotNull(inbox.encryptedPayload),
      ),
    )
    .returning({ deliveryKey: inbox.deliveryKey });
  return {
    replayed: replayed.length,
    skipped: skipped + (allowedKeys.length - replayed.length),
  };
}
