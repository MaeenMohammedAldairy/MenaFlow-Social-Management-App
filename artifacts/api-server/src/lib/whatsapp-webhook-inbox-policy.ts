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

const WEBHOOK_CREDENTIAL_KEYS = new Set([
  "apikey",
  "authorization",
  "token",
  "secret",
]);

/** Transport-level envelope metadata that changes across webhook retries. */
const WEBHOOK_VOLATILE_ENVELOPE_KEYS = new Set([
  "date_time",
  "server_url",
  "destination",
  "dateTime",
  "serverUrl",
]);

function isWebhookCredentialKey(key: string): boolean {
  return WEBHOOK_CREDENTIAL_KEYS.has(key.toLowerCase().replace(/[-_]/g, ""));
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonicalizeWebhookValue(
  value: unknown,
  omitVolatileEnvelope: boolean,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) {
    throw new TypeError("Converting circular structure to JSON");
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => {
        if (item === undefined || typeof item === "function" || typeof item === "symbol") {
          return null;
        }
        return canonicalizeWebhookValue(item, omitVolatileEnvelope, depth + 1, seen);
      });
    }
    const record = value as Record<string, unknown>;
    const normalized: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort(compareCodeUnits)) {
      if (isWebhookCredentialKey(key)) continue;
      if (omitVolatileEnvelope && depth === 0 && WEBHOOK_VOLATILE_ENVELOPE_KEYS.has(key)) {
        continue;
      }
      const entry = record[key];
      if (entry === undefined || typeof entry === "function" || typeof entry === "symbol") {
        continue;
      }
      const canonical = canonicalizeWebhookValue(entry, omitVolatileEnvelope, depth + 1, seen);
      Object.defineProperty(normalized, key, {
        value: canonical,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return normalized;
  } finally {
    seen.delete(value);
  }
}

/**
 * Strip transport credentials recursively and emit canonical JSON.
 * Volatile envelope fields stay in `serialized` for diagnostics/replay, but are
 * excluded from `deliveryKey` so retried deliveries deduplicate reliably while
 * distinct message payloads or batch sizes remain distinct.
 */
export function encodeWhatsAppWebhookDelivery(body: unknown) {
  const sanitized = canonicalizeWebhookValue(body, false, 0, new WeakSet());
  const identity = canonicalizeWebhookValue(body, true, 0, new WeakSet());
  const serialized = JSON.stringify(sanitized ?? null);
  const identitySerialized = JSON.stringify(identity ?? null);
  return {
    serialized,
    deliveryKey: createHash("sha256").update(identitySerialized).digest("hex"),
  };
}

export function webhookInboxRetrySeconds(attempts: number): number {
  return Math.min(900, 5 * 2 ** Math.min(8, Math.max(0, attempts - 1)));
}
