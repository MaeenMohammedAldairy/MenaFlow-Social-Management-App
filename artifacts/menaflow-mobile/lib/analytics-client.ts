/**
 * Sends analytics events to PostHog, best effort.
 *
 * Mirrors `report-crash.ts`: analytics is an enhancement, never a
 * dependency. Every failure path — missing configuration, offline device,
 * slow server, invalid response — is swallowed, and the request carries a
 * hard 5s deadline. Nothing here may throw into the UI.
 */

import { Platform } from "react-native";
import {
  buildCapturePayload,
  buildReviewCapturePayload,
  type CapturePayload,
  MenaFlowEvent,
  resolvePostHogConfig,
  sanitizeScreenName,
} from "./analytics.ts";

function currentConfig() {
  return resolvePostHogConfig({
    key: process.env.EXPO_PUBLIC_POSTHOG_KEY,
    host: process.env.EXPO_PUBLIC_POSTHOG_HOST,
  });
}

/** One POST, with a hard deadline, and no failure that can reach the UI. */
async function capture(
  host: string,
  payload: CapturePayload,
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    await fetch(`${host}/capture/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
      referrerPolicy: "no-referrer",
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function trackScreenView(
  pathname: string | null | undefined,
  distinctId: string | null | undefined,
): Promise<void> {
  try {
    const config = currentConfig();
    if (!config.enabled) return;
    const payload = buildCapturePayload({
      config,
      event: MenaFlowEvent.SCREEN_VIEW,
      distinctId,
      screen: sanitizeScreenName(pathname),
      platform: Platform.OS,
    });
    if (!payload) return;
    await capture(config.host, payload);
  } catch {
    // Best effort by contract: analytics must never break the app.
  }
}

/**
 * A decision taken in the review queue.
 *
 * Same contract as the screen view: no key, no call; every failure swallowed.
 * Callers fire and forget — nothing in the queue waits on this.
 */
export async function trackReviewEvent(
  input: {
    event:
      | typeof MenaFlowEvent.REVIEW_CARD_OPENED
      | typeof MenaFlowEvent.REVIEW_APPROVED
      | typeof MenaFlowEvent.REVIEW_DISMISSED
      | typeof MenaFlowEvent.REVIEW_EDITOR_OPENED;
    screen?: string;
    tab?: string | null;
    reason?: string | null;
    count?: number | null;
  },
  distinctId: string | null | undefined,
): Promise<void> {
  try {
    const config = currentConfig();
    if (!config.enabled) return;
    const payload = buildReviewCapturePayload({
      config,
      event: input.event,
      distinctId,
      screen: input.screen ?? "/product-review",
      platform: Platform.OS,
      tab: input.tab ?? null,
      reason: input.reason ?? null,
      count: input.count ?? null,
    });
    if (!payload) return;
    await capture(config.host, payload);
  } catch {
    // Best effort by contract.
  }
}
