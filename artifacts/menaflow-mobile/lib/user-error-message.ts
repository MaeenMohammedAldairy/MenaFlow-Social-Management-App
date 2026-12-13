/**
 * Ensures user-visible error notices always stay in clear Arabic instead of
 * surfacing raw English runtime/network strings such as "Failed to fetch",
 * "Network request failed", or stack-like technical messages.
 */
const ARABIC_CHAR_RE = /[\u0600-\u06FF]/;
const TIMEOUT_RE = /timeout|timed out/i;
const NETWORK_RE = /failed to fetch|fetch failed|network request failed|load failed|networkerror|err_network/i;

export function isNetworkReadError(error: unknown): boolean {
  return error instanceof Error && error.name !== "AbortError" &&
    error.name !== "ApiError" && NETWORK_RE.test(error.message);
}

export function formatUserErrorMessage(
  error: unknown,
  fallback: string,
): string {
  const raw =
    error instanceof Error
      ? error.message.trim()
      : typeof error === "string"
        ? error.trim()
        : "";

  if (
    (error instanceof Error && error.name === "TimeoutError") ||
    (!ARABIC_CHAR_RE.test(raw) && TIMEOUT_RE.test(raw))
  ) {
    return "انتهت مهلة الاتصال بالخادم. أعد المحاولة بعد لحظات.";
  }

  if ((error instanceof Error && error.name === "AbortError") ||
      (!ARABIC_CHAR_RE.test(raw) && /\babort(?:ed)?\b/i.test(raw))) {
    return "انقطع الطلب قبل اكتماله. أعد المحاولة.";
  }

  if (!ARABIC_CHAR_RE.test(raw) && NETWORK_RE.test(raw)) {
    return "تعذّر الاتصال بالخادم. تحقق من اتصالك بالإنترنت ثم أعد المحاولة.";
  }

  if (raw.length > 0 && ARABIC_CHAR_RE.test(raw)) {
    return raw;
  }

  return fallback;
}
