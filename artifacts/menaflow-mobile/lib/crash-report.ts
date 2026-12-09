/**
 * Pure helpers for the crash-report pipeline.
 *
 * Split from `report-crash.ts` (which owns the network call) so the URL rules
 * and the payload shape are testable in plain Node — no Expo, no React Native,
 * no fetch.
 */

import { describeError } from "./error-diagnostics.ts";

export const CRASH_REPORT_PATH = "/api/diagnostics/client-errors";
export const MAX_COMPONENT_STACK_LENGTH = 4000;

export type CrashReportPayload = {
  code: string;
  name: string;
  message: string;
  stack: string | null;
  componentStack: string | null;
  platform: string | null;
  appVersion: string | null;
  buildNumber: string | null;
};

function stripControlCharacters(value: string): string {
  // Keep newlines and tabs; everything else below 0x20 plus DEL goes, along
  // with CSI sequences (colour codes etc.) that have no business in a row.
  // eslint-disable-next-line no-control-regex
  const CSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
  // eslint-disable-next-line no-control-regex
  const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
  return value.replace(CSI, "").replace(CONTROL, "");
}

function bounded(value: string | null | undefined, maxLength: number) {
  if (typeof value !== "string") return null;
  const cleaned = stripControlCharacters(value).trim();
  if (!cleaned) return null;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

/**
 * Where crash reports may be sent. Mirrors the origin handling in
 * `app/_layout.tsx`: an unset domain in production means reporting is off
 * (better silent than leaking crash data to a guess), while development falls
 * back to the default local API the rest of the app uses.
 */
export function resolveCrashReportUrl(
  domain: string | null | undefined,
  isDev: boolean,
): string | null {
  const raw = domain?.trim();
  if (!raw) return isDev ? "http://localhost:5000" : null;
  const withProtocol = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withProtocol);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    // Never ship diagnostics to a plaintext origin outside development.
    if (!isDev && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Builds the JSON body for `POST /api/diagnostics/client-errors`. Bounds match
 * the server-side sanitizer; anything longer is truncated rather than dropped,
 * because a truncated stack still identifies the crash.
 */
export function buildCrashReport(input: {
  error: unknown;
  componentStack?: string | null;
  platform?: string | null;
  appVersion?: string | null;
  buildNumber?: string | null;
}): CrashReportPayload {
  const diagnostics = describeError(input.error);
  return {
    code: diagnostics.code,
    name: bounded(diagnostics.name, 80) ?? "Error",
    message: bounded(diagnostics.message, 400) ?? "خطأ بلا رسالة.",
    stack: bounded(diagnostics.stack, 4000),
    componentStack: bounded(input.componentStack, MAX_COMPONENT_STACK_LENGTH),
    platform: bounded(input.platform, 16),
    appVersion: bounded(input.appVersion, 64),
    buildNumber: bounded(input.buildNumber, 32),
  };
}
