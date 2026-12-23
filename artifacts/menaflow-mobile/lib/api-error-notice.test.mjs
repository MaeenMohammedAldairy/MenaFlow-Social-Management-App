import assert from "node:assert/strict";
import test from "node:test";
import {
  apiErrorCode,
  apiErrorNoticeMessage,
  apiErrorStatus,
  buildApiErrorNotice,
  DEFAULT_SERVER_ERROR_MESSAGE,
  resolveApiErrorNoticeOnSuccess,
} from "./api-error-notice.ts";

function makeApiError(status, message, code) {
  const error = new Error(message);
  error.name = "ApiError";
  error.status = status;
  if (code) error.code = code;
  return error;
}

test("apiErrorStatus and apiErrorCode extract metadata from ApiError instances", () => {
  const err = makeApiError(
    502,
    "تعذّر التواصل مع خدمة واتساب حاليًا.",
    "EVOLUTION_UNAVAILABLE",
  );
  assert.equal(apiErrorStatus(err), 502);
  assert.equal(apiErrorCode(err), "EVOLUTION_UNAVAILABLE");
  assert.equal(apiErrorStatus(new Error("plain")), null);
  assert.equal(apiErrorCode(new Error("plain")), null);
});

test("buildApiErrorNotice preserves Arabic server messages on 5xx and falls back when English", () => {
  const arabicErr = makeApiError(
    504,
    "استغرق تحميل بيانات واتساب وقتًا أطول من المتوقع. حاول مرة أخرى بعد لحظات.",
  );
  const arabicNotice = buildApiErrorNotice(arabicErr, {
    queryKeyHash: '["q"]',
  });
  assert.equal(arabicNotice?.kind, "server");
  assert.equal(
    arabicNotice?.message,
    "استغرق تحميل بيانات واتساب وقتًا أطول من المتوقع. حاول مرة أخرى بعد لحظات.",
  );
  assert.equal(apiErrorNoticeMessage(arabicNotice), arabicNotice?.message);

  const gatewayErr = makeApiError(502, "Bad Gateway");
  const fallbackNotice = buildApiErrorNotice(gatewayErr);
  assert.equal(fallbackNotice?.kind, "server");
  assert.equal(fallbackNotice?.message, DEFAULT_SERVER_ERROR_MESSAGE);
  assert.equal(
    apiErrorNoticeMessage(fallbackNotice),
    DEFAULT_SERVER_ERROR_MESSAGE,
  );
});

test("buildApiErrorNotice suppresses global 5xx notice when handled locally, but never suppresses 401/403", () => {
  assert.equal(
    buildApiErrorNotice(makeApiError(503, "حدث خطأ في الخادم."), {
      suppressServerError: true,
    }),
    null,
  );
  assert.deepEqual(
    buildApiErrorNotice(makeApiError(401, "Unauthorized"), {
      suppressServerError: true,
    }),
    { kind: "unauthorized" },
  );
  assert.deepEqual(
    buildApiErrorNotice(makeApiError(403, "Forbidden"), {
      suppressServerError: true,
    }),
    { kind: "forbidden" },
  );
});

test("resolveApiErrorNoticeOnSuccess clears transient server notices when subsequent requests succeed", () => {
  assert.equal(
    resolveApiErrorNoticeOnSuccess({
      kind: "server",
      message: DEFAULT_SERVER_ERROR_MESSAGE,
    }),
    null,
  );
  // Session/permission notices must remain until user action.
  const unauthorized = { kind: "unauthorized" };
  assert.equal(resolveApiErrorNoticeOnSuccess(unauthorized), unauthorized);
  const forbidden = { kind: "forbidden" };
  assert.equal(resolveApiErrorNoticeOnSuccess(forbidden), forbidden);
  assert.equal(resolveApiErrorNoticeOnSuccess(null), null);
});

test("timeouts allow a read retry but warn against blindly repeating a write", () => {
  const timeout = Object.assign(new Error("Request timed out"), {
    name: "TimeoutError",
  });
  const retry = async () => {};
  const read = buildApiErrorNotice(timeout, { retry });
  assert.equal(read.retry, retry);
  assert.match(apiErrorNoticeMessage(read), /تحميل البيانات/);
  const write = buildApiErrorNotice(timeout);
  assert.equal(write.retry, undefined);
  assert.match(apiErrorNoticeMessage(write), /قبل تكرارها/);
  assert.equal(
    buildApiErrorNotice(timeout, { suppressServerError: true }),
    null,
  );
  assert.equal(
    buildApiErrorNotice(
      Object.assign(new Error("cancelled"), { name: "AbortError" }),
    ),
    null,
  );
});
