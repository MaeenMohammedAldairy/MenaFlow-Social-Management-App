/**
 * Server-side PostHog event capture, best effort.
 *
 * Uses the official PostHog HTTP capture API directly (no SDK dependency)
 * so the server stays dependency-light and the behavior is identical to
 * the mobile client (`artifacts/menaflow-mobile/lib/analytics.ts`).
 *
 * Contract:
 * - Disabled unless `POSTHOG_KEY` is set. No key = no network call.
 * - Never throws and never blocks the caller: `capturePostHogEvent` is
 *   fire-and-forget (`void capturePostHogEvent(...)`) at call sites.
 * - Only explicitly allowlisted properties are sent.
 */

export const POSTHOG_DEFAULT_HOST = "https://us.i.posthog.com";

/** Stable event names shared with the mobile client. */
export const MenaFlowEvent = {
  POST_PUBLISH_COMPLETED: "post_publish_completed",
  ORDER_CREATED: "order_created",
} as const;

export type MenaFlowEventName =
  (typeof MenaFlowEvent)[keyof typeof MenaFlowEvent];

export type PostHogServerConfig = {
  enabled: true;
  key: string;
  host: string;
};

export type ResolvedPostHogServerConfig =
  PostHogServerConfig | { enabled: false };

export function resolvePostHogServerConfig(input: {
  key?: string | null;
  host?: string | null;
}): ResolvedPostHogServerConfig {
  const key = input.key?.trim();
  if (!key) return { enabled: false };

  const rawHost = input.host?.trim();
  if (!rawHost) return { enabled: true, key, host: POSTHOG_DEFAULT_HOST };

  const withProtocol = /^https?:\/\//i.test(rawHost)
    ? rawHost
    : `https://${rawHost}`;
  try {
    const url = new URL(withProtocol);
    if (url.protocol !== "https:") return { enabled: false };
    return { enabled: true, key, host: url.origin };
  } catch {
    return { enabled: false };
  }
}

function boundedString(
  value: string | null | undefined,
  maxLength: number,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : null;
}

// A fixed allowlist, rather than a denylist that could miss sensitive fields.
export function sanitizePostHogProperties(
  properties: Record<string, unknown> | null | undefined,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!properties) return out;
  if (
    typeof properties.workspace_id === "string" &&
    /^[a-zA-Z0-9_-]{1,200}$/.test(properties.workspace_id)
  ) {
    out.workspace_id = properties.workspace_id;
  }
  for (const key of ["item_count", "channel_count"]) {
    const value = properties[key];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
      out[key] = value;
  }
  if (typeof properties.success === "boolean") out.success = properties.success;
  if (
    typeof properties.channels === "string" &&
    /^(facebook|instagram)(,(facebook|instagram))?$/.test(properties.channels)
  ) {
    out.channels = properties.channels;
  }
  return out;
}

export type PostHogCapturePayload = {
  api_key: string;
  event: string;
  distinct_id: string;
  properties: Record<string, string | number | boolean>;
};

export function buildPostHogCapturePayload(input: {
  config: PostHogServerConfig;
  event: string;
  distinctId: string | null | undefined;
  properties?: Record<string, unknown> | null;
}): PostHogCapturePayload | null {
  const event = boundedString(input.event, 64);
  const distinctId = boundedString(input.distinctId, 200);
  // Local-auth owner IDs can contain email addresses; never send them.
  if (!event || !distinctId || !/^user_[A-Za-z0-9]+$/.test(distinctId))
    return null;
  return {
    api_key: input.config.key,
    event,
    distinct_id: distinctId,
    properties: {
      ...sanitizePostHogProperties(input.properties),
      $lib: "menaflow-http",
      $geoip_disable: true,
    },
  };
}

function currentConfig(): ResolvedPostHogServerConfig {
  return resolvePostHogServerConfig({
    key: process.env.POSTHOG_KEY,
    host: process.env.POSTHOG_HOST,
  });
}

export function isPostHogEnabled(): boolean {
  return currentConfig().enabled;
}

/**
 * Captures one server event. Best effort by contract: resolves silently
 * on every failure path (disabled, offline, timeout, bad response).
 */
export async function capturePostHogEvent(
  event: MenaFlowEventName | string,
  distinctId: string | null | undefined,
  properties?: Record<string, unknown>,
): Promise<void> {
  try {
    const config = currentConfig();
    if (!config.enabled) return;
    const payload = buildPostHogCapturePayload({
      config,
      event,
      distinctId,
      properties,
    });
    if (!payload) return;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      await fetch(`${config.host}/capture/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Analytics must never break a publish or an order.
  }
}
