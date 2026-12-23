import { formatUserErrorMessage } from "./user-error-message.ts";

export type ApiErrorNotice = {
  kind: "unauthorized" | "forbidden" | "server";
  message?: string;
  queryKeyHash?: string;
  retry?: () => Promise<void>;
  signOutFailed?: boolean;
};

export const DEFAULT_SERVER_ERROR_MESSAGE =
  "حدث خطأ في الخادم. حاول مرة أخرى لاحقًا.";

export function apiErrorStatus(error: unknown): number | null {
  if (
    error instanceof Error &&
    error.name === "ApiError" &&
    "status" in error &&
    typeof error.status === "number"
  ) {
    return error.status;
  }
  return null;
}

export function apiErrorCode(error: unknown): string | null {
  if (
    error instanceof Error &&
    error.name === "ApiError" &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  return null;
}

/**
 * Builds the global floating notice for an API error, or returns `null` when
 * the error is handled locally by the screen / network-status tracker.
 *
 * When a query supplies `meta.suppressGlobalServerError = true` (because the
 * screen already renders its own Arabic error state and retry action, or it is
 * a secondary background health check), `5xx` errors stay inline instead of
 * raising a redundant global banner over healthy content.
 */
export function buildApiErrorNotice(
  error: unknown,
  options: {
    retry?: () => Promise<void>;
    queryKeyHash?: string;
    suppressServerError?: boolean;
  } = {},
): ApiErrorNotice | null {
  const status = apiErrorStatus(error);
  if (status === 401) {
    return { kind: "unauthorized" };
  }
  if (status === 403) {
    return { kind: "forbidden" };
  }
  if (error instanceof Error && error.name === "TimeoutError") {
    if (options.suppressServerError) return null;
    // Only reads have a retry callback. A timed-out write may have committed.
    return {
      kind: "server",
      message: options.retry
        ? "استغرق تحميل البيانات وقتًا طويلًا. تحقق من اتصالك وأعد المحاولة."
        : "انتهت مهلة الاتصال ولم نتأكد من إتمام العملية. تحقّق من النتيجة قبل تكرارها.",
      queryKeyHash: options.queryKeyHash,
      retry: options.retry,
    };
  }
  if (status !== null && status >= 500) {
    if (options.suppressServerError) {
      return null;
    }
    return {
      kind: "server",
      message: formatUserErrorMessage(error, DEFAULT_SERVER_ERROR_MESSAGE),
      queryKeyHash: options.queryKeyHash,
      retry: options.retry,
    };
  }
  return null;
}

/**
 * Decides the next `apiErrorNotice` state when any query or mutation succeeds.
 *
 * A transient `5xx` (such as a Render rolling deploy `502`/`503` or an upstream
 * gateway timeout) should clear automatically as soon as the server answers
 * cleanly again — while `401` (expired session) and `403` stay visible until
 * the user acts on them.
 */
export function resolveApiErrorNoticeOnSuccess(
  current: ApiErrorNotice | null,
): ApiErrorNotice | null {
  if (!current) return null;
  if (current.kind === "server") {
    return null;
  }
  return current;
}

export function apiErrorNoticeMessage(notice: ApiErrorNotice): string {
  if (notice.kind === "unauthorized") {
    return notice.signOutFailed
      ? "تعذر إنهاء الجلسة. تحقق من اتصالك ثم حاول تسجيل الدخول مجددًا."
      : "انتهت صلاحية الجلسة أو تعذر التحقق منها. سجّل الدخول مجددًا للمتابعة.";
  }
  if (notice.kind === "forbidden") {
    return "ليس لديك صلاحية لتنفيذ هذا الإجراء.";
  }
  return notice.message || DEFAULT_SERVER_ERROR_MESSAGE;
}
