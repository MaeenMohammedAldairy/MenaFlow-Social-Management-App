import type { PostHogConfig, CaptureResult } from "posthog-js";
import { sanitizeScreenName } from "./analytics.ts";

export const WEB_ANALYTICS_CONSENT_KEY = "menaflow.web-analytics-consent.v1";
export const VERCEL_WEB_ANALYTICS_SRC = "/_vercel/insights/script.js";
export type WebAnalyticsConsent = "accepted" | "declined" | null;

export function removeVercelWebAnalyticsScript(
  doc: Pick<Document, "querySelectorAll"> | undefined = typeof document ===
  "undefined"
    ? undefined
    : document,
): number {
  if (!doc) return 0;
  const nodes = doc.querySelectorAll(
    `script[src="${VERCEL_WEB_ANALYTICS_SRC}"]`,
  );
  let removed = 0;
  for (const node of Array.from(nodes)) {
    node.remove();
    removed += 1;
  }
  return removed;
}

export function isVercelWebAnalyticsEnabled(
  raw: string | undefined = process.env.EXPO_PUBLIC_ENABLE_VERCEL_ANALYTICS,
): boolean {
  return raw?.trim().toLowerCase() === "true";
}

export function parseWebAnalyticsConsent(
  value: string | null,
): WebAnalyticsConsent {
  return value === "accepted" || value === "declined" ? value : null;
}

// Never send raw route segments, query strings, hash fragments or referrers.
export function analyticsPageUrl(origin: string, pathname: string): string {
  return `${origin}${sanitizeScreenName(pathname)}`;
}

/** Only event metadata needed by Web Analytics and Replay may leave the browser. */
export function filterWebAnalyticsEvent(
  event: CaptureResult,
): CaptureResult | null {
  if (event.event !== "$pageview" && event.event !== "$snapshot") return null;
  const keys =
    event.event === "$pageview"
      ? [
          "token",
          "distinct_id",
          "$session_id",
          "$window_id",
          "$lib",
          "$lib_version",
          "$current_url",
          "$geoip_disable",
          "$process_person_profile",
        ]
      : [
          "token",
          "distinct_id",
          "$session_id",
          "$window_id",
          "$lib",
          "$lib_version",
          "$snapshot_data",
          "$snapshot_bytes",
          "$snapshot_host",
          "$geoip_disable",
          "$process_person_profile",
        ];
  const properties: Record<string, unknown> = {};
  for (const key of keys) {
    if (event.properties[key] !== undefined)
      properties[key] = event.properties[key];
  }
  return {
    uuid: event.uuid,
    event: event.event,
    timestamp: event.timestamp,
    properties,
  };
}

export function webAnalyticsConfig(
  host: string,
  hasConsent: () => boolean,
): Partial<PostHogConfig> {
  return {
    api_host: host,
    persistence: "localStorage",
    opt_out_capturing_by_default: true,
    person_profiles: "never",
    save_referrer: false,
    save_campaign_params: false,
    advanced_disable_feature_flags: true,
    capture_pageview: false,
    capture_pageleave: false,
    autocapture: false,
    capture_performance: false,
    enable_recording_console_log: false,
    disable_surveys: true,
    disable_web_experiments: true,
    disable_session_recording: true,
    before_send: (event) =>
      hasConsent() ? filterWebAnalyticsEvent(event) : null,
    session_recording: {
      maskAllInputs: true,
      maskTextSelector: "*",
      maskAllElementAttributes: true,
      blockSelector:
        "img,svg,canvas,video,audio,iframe,select,input[type=file],style,link,object,embed,[contenteditable]",
      recordHeaders: false,
      recordBody: false,
      captureJsonLd: false,
      captureCanvas: { recordCanvas: false },
      recordCrossOriginIframes: false,
      inlineStylesheet: false,
      maskCapturedNetworkRequestFn: () => null,
    },
  };
}
