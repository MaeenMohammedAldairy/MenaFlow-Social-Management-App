import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Transport inbox + bounded dead-letter queue. Pending and dead-lettered
// deliveries retain ciphertext only until their respective retention windows
// expire; settled rows keep only the dedupe key.
export const menaWhatsAppWebhookInbox = pgTable("mena_whatsapp_webhook_inbox", {
  deliveryKey: text("delivery_key").primaryKey(),
  /** Evolution instance name (identifiers only), for workspace-scoped DLQ admin. */
  instanceName: text("instance_name"),
  encryptedPayload: text("encrypted_payload"),
  claimToken: text("claim_token"),
  attempts: integer("attempts").notNull().default(0),
  deadLetteredAt: timestamp("dead_lettered_at", { withTimezone: true }),
  lastError: text("last_error"),
  availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("mena_whatsapp_webhook_inbox_due_idx").on(table.availableAt, table.createdAt),
  index("mena_whatsapp_webhook_inbox_created_idx").on(table.createdAt),
  index("mena_whatsapp_webhook_inbox_dlq_instance_idx").on(
    table.instanceName,
    table.deadLetteredAt,
  ),
]);
