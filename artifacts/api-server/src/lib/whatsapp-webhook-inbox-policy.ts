import { createHash } from "node:crypto";

export const WEBHOOK_INBOX_LEASE_SECONDS = 120;
export const WEBHOOK_INBOX_RETENTION_DAYS = 7;
export const WEBHOOK_INBOX_MAX_ATTEMPTS = 8;

export function isWebhookInboxDeliveryExhausted(attempts: number): boolean {
  return attempts >= WEBHOOK_INBOX_MAX_ATTEMPTS;
}

/** Do not persist transport credentials. Keep differing message/album payloads distinct. */
export function encodeWhatsAppWebhookDelivery(body: unknown) {
  const payload = body && typeof body === "object" && !Array.isArray(body)
    ? Object.fromEntries(Object.entries(body).filter(([key]) =>
        !["apikey", "authorization", "token", "secret"].includes(key.toLowerCase().replace(/[-_]/g, "")),
      ))
    : body;
  const serialized = JSON.stringify(payload ?? null);
  return {
    serialized,
    deliveryKey: createHash("sha256").update(serialized).digest("hex"),
  };
}

export function webhookInboxRetrySeconds(attempts: number): number {
  return Math.min(900, 5 * 2 ** Math.min(8, Math.max(0, attempts - 1)));
}
