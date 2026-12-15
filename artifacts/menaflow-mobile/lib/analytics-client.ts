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

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      await fetch(`${config.host}/capture/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
        referrerPolicy: "no-referrer",
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Best effort by contract: analytics must never break the app.
  }
}
