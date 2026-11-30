import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Transport inbox, not a message archive. Only pending deliveries retain ciphertext.
export const menaWhatsAppWebhookInbox = pgTable("mena_whatsapp_webhook_inbox", {
  deliveryKey: text("delivery_key").primaryKey(),
  encryptedPayload: text("encrypted_payload"),
  claimToken: text("claim_token"),
  attempts: integer("attempts").notNull().default(0),
  availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("mena_whatsapp_webhook_inbox_due_idx").on(table.availableAt, table.createdAt),
  index("mena_whatsapp_webhook_inbox_created_idx").on(table.createdAt),
]);
