/**
 * Pure helpers for the PostHog analytics pipeline.
 *
 * Split from `analytics-client.ts` (which owns the network call) so the
 * config rules, payload shape, and privacy sanitization are testable in
 * plain Node — no Expo, no React Native, no fetch. Mirrors the
 * `crash-report.ts` / `report-crash.ts` split.
 *
 * Privacy contract (enforced here, not by convention at call sites):
 * - Analytics is disabled unless the operator sets a project key. An unset
 *   key means no network call is ever made.
 * - Only the known screen and platform properties are sent.
 * - Screen names never carry dynamic IDs (see `sanitizeScreenName`).
 * - Unknown screen names are reduced to /other.
 */

export const POSTHOG_DEFAULT_HOST = "https://us.i.posthog.com";

/** Stable event names. Dashboards/funnels must use these, not ad-hoc strings. */
export const MenaFlowEvent = {
  SCREEN_VIEW: "screen_view",
  /*
   * The review queue is where the product's promise is kept or broken: a card
   * opened and answered is a draft saved, and a card opened and abandoned is the
   * number this whole screen should be judged by. Screen views alone could never
   * report either.
   */
  REVIEW_CARD_OPENED: "review_card_opened",
  REVIEW_APPROVED: "review_approved",
  REVIEW_DISMISSED: "review_dismissed",
  REVIEW_EDITOR_OPENED: "review_editor_opened",
} as const;

export type MenaFlowEventName =
  (typeof MenaFlowEvent)[keyof typeof MenaFlowEvent];

export type PostHogConfig = {
  enabled: true;
  key: string;
  host: string;
};

export type DisabledPostHogConfig = { enabled: false };

export type ResolvedPostHogConfig = PostHogConfig | DisabledPostHogConfig;

/**
 * Resolves PostHog config from env values. Fail-closed like the crash
 * reporter: a missing key disables analytics, and an invalid (non-HTTPS)
 * host disables it too rather than sending usage data to a guess.
 */
export function resolvePostHogConfig(input: {
  key?: string | null;
  host?: string | null;
}): ResolvedPostHogConfig {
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

// Never send unknown path segments: IDs can be short, human-readable, or PII.
const STATIC_SCREENS = new Set([
  "/",
  "/content",
  "/products",
  "/inbox",
  "/more",
  "/more/accounts",
  "/more/analytics",
  "/more/channels",
  "/more/orders",
  "/more/reports",
  "/more/settings",
  "/more/sources",
  "/account/profile",
  "/activities",
  "/compose",
  "/connect-accounts",
  "/inbox/reply-settings",
  "/inbox/whatsapp",
  "/legal/data-deletion",
  "/legal/privacy",
  "/legal/terms",
  "/oauth/meta",
  "/product-catalog",
  "/product-review",
  "/product/new",
  "/publishing-settings",
  "/setup",
  "/sso-callback",
  "/whatsapp-setup",
  "/sign-in",
  "/sign-up",
]);

export function sanitizeScreenName(
  pathname: string | null | undefined,
): string {
  const path = (pathname ?? "/").split(/[?#]/, 1)[0];
  if (STATIC_SCREENS.has(path)) return path;
  for (const prefix of ["/post/", "/product/", "/account/", "/inbox/"]) {
    if (
      path.startsWith(prefix) &&
      path.slice(prefix.length) &&
      !path.slice(prefix.length).includes("/")
    ) {
      return `${prefix}:id`;
    }
  }
  return "/other";
}

export type CapturePayload = {
  api_key: string;
  event: string;
  distinct_id: string;
  properties: Record<string, string | number | boolean>;
};

/** Builds the JSON body for `POST {host}/capture/`. Never throws. */
function baseProperties(input: {
  screen: string;
  platform: string;
}): Record<string, string | number | boolean> {
  return {
    screen: sanitizeScreenName(input.screen),
    platform: ["ios", "android", "web"].includes(input.platform)
      ? input.platform
      : "other",
    $lib: "menaflow-http",
    $geoip_disable: true,
  };
}

export function buildCapturePayload(input: {
  config: PostHogConfig;
  event: string;
  distinctId: string | null | undefined;
  screen: string;
  platform: string;
}): CapturePayload | null {
  const event = boundedString(input.event, 64);
  const distinctId = boundedString(input.distinctId, 200);
  if (!event || !distinctId) return null;
  return {
    api_key: input.config.key,
    event,
    distinct_id: distinctId,
    properties: baseProperties(input),
  };
}

/** The tabs a review event may name. Anything else is dropped, not sent. */
const REVIEW_TABS = new Set([
  "pending",
  "processed",
  "updates",
  "not_product",
  "dismissed",
]);

/** Why the editor was opened from a card. */
const REVIEW_EDITOR_REASONS = new Set(["blocked", "manual", "existing_draft"]);

/**
 * A review action, with a closed set of properties.
 *
 * The card's own text never travels: a product name, a price or a source
 * message is the merchant's data, and an analytics pipeline is not the place it
 * lives. Only the tab, the reason and a bounded count are sent.
 */
export function buildReviewCapturePayload(input: {
  config: PostHogConfig;
  event: string;
  distinctId: string | null | undefined;
  screen: string;
  platform: string;
  tab?: string | null;
  reason?: string | null;
  count?: number | null;
}): CapturePayload | null {
  const base = buildCapturePayload(input);
  if (!base) return null;
  const properties = base.properties;
  if (input.tab && REVIEW_TABS.has(input.tab)) properties.tab = input.tab;
  if (input.reason && REVIEW_EDITOR_REASONS.has(input.reason)) {
    properties.reason = input.reason;
  }
  if (
    typeof input.count === "number" &&
    Number.isInteger(input.count) &&
    input.count >= 0 &&
    input.count <= 50
  ) {
    properties.count = input.count;
  }
  return base;
}
