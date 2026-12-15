/**
 * Validation and normalization for crash reports arriving from the mobile
 * app's error boundary.
 *
 * The intake endpoint (`POST /api/diagnostics/client-errors`) is
 * unauthenticated by necessity: a crash can happen before sign-in completes.
 * That makes this module the only thing standing between the internet and the
 * `mena_client_error_reports` table, so every field is bounded, stripped of
 * control characters, and the report code has a strict shape. Pure on purpose
 * (no database, no HTTP) so the rules are testable in plain Node.
 */

export const MAX_NAME_LENGTH = 80;
export const MAX_MESSAGE_LENGTH = 400;
export const MAX_STACK_LENGTH = 4000;
export const MAX_COMPONENT_STACK_LENGTH = 4000;
export const MAX_PLATFORM_LENGTH = 16;
export const MAX_APP_VERSION_LENGTH = 64;
export const MAX_BUILD_NUMBER_LENGTH = 32;
export const MAX_CODE_LENGTH = 24;

/** The mobile generates `MF-` + 5 base-36 characters. Allow some headroom. */
const CODE_PATTERN = /^MF-[0-9A-Z]{1,20}$/;

export type ClientErrorReport = {
  code: string;
  name: string;
  message: string;
  stack: string | null;
  componentStack: string | null;
  platform: string | null;
  appVersion: string | null;
  buildNumber: string | null;
};

/** Strips control characters (except newlines and tabs) and stray CSI sequences. */
function stripUnsafeCharacters(value: string): string {
  return value
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    // CSI sequences (colours etc.) have no business in a diagnostic row.
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    // Everything below 0x20 except \n and \t, plus DEL.
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

function boundedText(
  value: unknown,
  maxLength: number,
): string | null {
  if (typeof value !== "string") return null;
  const cleaned = stripUnsafeCharacters(value).trim();
  if (!cleaned) return null;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

export function sanitizeClientErrorReport(
  body: unknown,
): ClientErrorReport | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const record = body as Record<string, unknown>;

  const codeRaw = boundedText(record.code, MAX_CODE_LENGTH)?.toUpperCase();
  if (!codeRaw || !CODE_PATTERN.test(codeRaw)) return null;

  const name = boundedText(record.name, MAX_NAME_LENGTH) ?? "Error";

  const message = boundedText(record.message, MAX_MESSAGE_LENGTH);
  if (!message) return null;

  return {
    code: codeRaw,
    name,
    message,
    // A stack is bounded exactly like any other text: `stripUnsafeCharacters`
    // keeps `\n`, so the frames survive, and the length cap is what keeps one
    // report from filling the row. A separate "multiline" helper would have
    // been the same function under a name that promised different behaviour.
    stack: boundedText(record.stack, MAX_STACK_LENGTH),
    componentStack: boundedText(
      record.componentStack,
      MAX_COMPONENT_STACK_LENGTH,
    ),
    platform: boundedText(record.platform, MAX_PLATFORM_LENGTH),
    appVersion: boundedText(record.appVersion, MAX_APP_VERSION_LENGTH),
    buildNumber: boundedText(record.buildNumber, MAX_BUILD_NUMBER_LENGTH),
  };
}

/** UTC day bucket used for the one-row-per-code-per-day deduplication. */
export function clientErrorReportDay(at: Date): string {
  const year = at.getUTCFullYear();
  const month = `${at.getUTCMonth() + 1}`.padStart(2, "0");
  const day = `${at.getUTCDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}
