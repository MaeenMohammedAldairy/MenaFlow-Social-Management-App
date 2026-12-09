/**
 * Sends a crash report to the API server, best effort.
 *
 * The error boundary screen mounts precisely because something is already
 * wrong; nothing in this module may make that worse. Every failure path —
 * missing configuration, offline device, slow server, invalid response — is
 * swallowed, and the request carries a hard 5s deadline.
 */

import Constants from "expo-constants";
import { Platform } from "react-native";
import {
  buildCrashReport,
  resolveCrashReportUrl,
  CRASH_REPORT_PATH,
} from "./crash-report.ts";

export async function reportCrash(
  error: unknown,
  componentStack?: string | null,
): Promise<void> {
  try {
    const origin = resolveCrashReportUrl(
      process.env.EXPO_PUBLIC_DOMAIN,
      __DEV__,
    );
    if (!origin) return;

    const body = buildCrashReport({
      error,
      componentStack,
      platform: Platform.OS,
      appVersion: Constants.expoConfig?.version ?? null,
      buildNumber: resolveBuildNumber(),
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      await fetch(`${origin}${CRASH_REPORT_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Best effort by contract: the crash screen must never crash on telemetry.
  }
}

function resolveBuildNumber(): string | null {
  try {
    if (Platform.OS === "ios") {
      return Constants.expoConfig?.ios?.buildNumber ?? null;
    }
    const versionCode = Constants.expoConfig?.android?.versionCode;
    return versionCode == null ? null : String(versionCode);
  } catch {
    return null;
  }
}
