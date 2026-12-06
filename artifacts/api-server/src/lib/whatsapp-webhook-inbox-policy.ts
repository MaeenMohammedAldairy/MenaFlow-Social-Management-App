import { createHash } from "node:crypto";

export const WEBHOOK_INBOX_LEASE_SECONDS = 120;
export const WEBHOOK_INBOX_RETENTION_DAYS = 7;
export const WEBHOOK_INBOX_MAX_ATTEMPTS = 8;
export const WEBHOOK_DLQ_DEFAULT_RETENTION_DAYS = 14;
export const WEBHOOK_DLQ_MAX_RETENTION_DAYS = 30;
export const WEBHOOK_DLQ_REPLAY_MAX_KEYS = 50;

export function isWebhookInboxDeliveryExhausted(attempts: number): boolean {
  return attempts >= WEBHOOK_INBOX_MAX_ATTEMPTS;
}

/**
 * How long an exhausted delivery keeps its encrypted payload for replay.
 * Bounded at 30 days so ciphertext never becomes a permanent message archive.
 */
export function resolveWebhookDlqRetentionDays(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.WHATSAPP_WEBHOOK_DLQ_RETENTION_DAYS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return WEBHOOK_DLQ_DEFAULT_RETENTION_DAYS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return WEBHOOK_DLQ_DEFAULT_RETENTION_DAYS;
  }
  return Math.min(WEBHOOK_DLQ_MAX_RETENTION_DAYS, parsed);
}

/** Identifier only: Evolution puts the instance name at top-level `instance`. */
export function extractWebhookInstanceName(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const candidate =
    (typeof record.instance === "string" && record.instance) ||
    (typeof record.instanceName === "string" && record.instanceName) ||
    (record.instance &&
    typeof record.instance === "object" &&
    typeof (record.instance as Record<string, unknown>).instanceName === "string"
      ? ((record.instance as Record<string, unknown>).instanceName as string)
      : "");
  const trimmed = candidate.trim();
  return trimmed ? trimmed.slice(0, 200) : null;
}

export type DeadLetterReplayInput =
  | { deliveryKeys: string[]; instanceName?: undefined }
  | { deliveryKeys?: undefined; instanceName: string };

export function parseDeadLetterReplayInput(
  value: unknown,
): DeadLetterReplayInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (Array.isArray(body.deliveryKeys)) {
    if (
      body.deliveryKeys.length < 1 ||
      body.deliveryKeys.length > WEBHOOK_DLQ_REPLAY_MAX_KEYS ||
      body.instanceName !== undefined
    ) {
      return null;
    }
    const keys = [...new Set(body.deliveryKeys)];
    if (
      keys.length !== body.deliveryKeys.length ||
      keys.some((key) => typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key))
    ) {
      return null;
    }
    return { deliveryKeys: keys as string[] };
  }
  if (
    typeof body.instanceName === "string" &&
    body.instanceName.trim().length > 0 &&
    body.instanceName.trim().length <= 200
  ) {
    return { instanceName: body.instanceName.trim() };
  }
  return null;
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
