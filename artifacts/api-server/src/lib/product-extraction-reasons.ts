/**
 * product-extraction-reasons.ts
 *
 * Why an extraction job ended the way it did.
 *
 * Before this, a job could finish as `complete` with no error and no
 * suggestion — which is exactly what hid two merchant messages that carried a
 * price: their jobs ended silently because a sibling message in the same
 * bundle had already been processed. `last_error` can only say something went
 * wrong, so "nothing to do" and "we dropped your message" looked identical.
 *
 * Every terminal transition of a job must now name one of these codes, and the
 * code is what the API, the metrics and the merchant-facing copy read.
 *
 * Pure: no database, no side effects.
 */

export const EXTRACTION_REASON_CODES = [
  /** Suggestions were written (or deliberately none: every source was read). */
  "RECORDED",
  /** The message is deleted, or no longer in a state to extract from. */
  "SKIPPED_MESSAGE_UNRECEIVABLE",
  /**
   * The bundle's sources are already covered by an existing suggestion at this
   * version, so there is nothing new to read.
   */
  "SKIPPED_ALREADY_COVERED",
  /** A source message of the bundle could not be loaded. */
  "FAILED_ASSOCIATED_MESSAGE_UNAVAILABLE",
  /**
   * The photo arrived inside a protocol album association whose parent key was
   * missing or unreadable, so it belongs to no album this system can name. It used
   * to be stored with `messageType = albumMediaUnresolved` and nothing else — a
   * value written in one place and read in none, so the merchant was told nothing
   * and the photo could never be grouped by any later pass. Naming it as a reason
   * is what puts it in front of a person instead of leaving it to rot quietly.
   */
  "SKIPPED_ALBUM_MEDIA_ORPHANED",
  /** Nothing readable yet: a photo whose download is still running. */
  "WAITING_MEDIA",
  /** A download gave up for good, and nothing else in the bundle is readable. */
  "FAILED_MEDIA_UNRECOVERABLE",
  /**
   * Nothing in the bundle is readable because WhatsApp no longer serves the
   * media, and there is no text either — the message arrived long after its own
   * photos expired upstream, so nothing was ever requested for it. Distinct from
   * `FAILED_MEDIA_UNRECOVERABLE`, which says something of ours gave up: this is a
   * fact about the message's age, not a fault, and counting the two together
   * turned 133 expired imports into "one hundred and thirty-six machine faults".
   * Nothing was spent and nothing is repairable, so the job completes rather than
   * failing: a failure is a row a human can revive, and this one is finished.
   */
  "SKIPPED_MEDIA_EXPIRED",
  /** A readable offer exists but some of its photos are gone forever. */
  "RECORDED_MEDIA_PARTIAL",
  /**
   * The bundle's photos that should describe the offer cannot be agreed on, so
   * the offer was read from its undisputed text alone and the photos were left
   * out (see `whatsapp-association-fallback.ts`). Distinct from
   * `RECORDED_MEDIA_PARTIAL`, which says a photo is *gone*: here every photo
   * still exists and none of them was read, because reading one would have meant
   * choosing which half of a conflicting bundle is the product. The association
   * question is still open — that is what the card in the review queue is for.
   */
  "RECORDED_ASSOCIATION_PENDING",
  /**
   * The bundle was a confirmed album and every photo the provider declared
   * arrived. Distinct from `RECORDED` so «album finished arriving» is evidence,
   * not an assumption.
   */
  "RECORDED_ALBUM_COMPLETE",
  /**
   * The same album never finished arriving; after the idle seal the offer was
   * read from the photos that did. This is a deadline, not a lost photo.
   */
  "RECORDED_ALBUM_SEALED_PARTIAL",
  /**
   * A member of the album was deleted upstream before its photo arrived. Unlike
   * the deadline above, nothing was waited for in vain: the photo is gone by the
   * sender's own action, and no retry of ours brings it back. Named separately so
   * the review card stops saying «مهلة الانتظار» about a deletion.
   */
  "RECORDED_ALBUM_MEMBER_DELETED",
  /**
   * The album was read from what arrived *after* a member's download gave up, so
   * the count proves nothing: photos may be missing because we could not fetch
   * them. Kept apart from the two seals above because the repair is a retry of
   * the media, not a decision about the offer — and apart from
   * `FAILED_MEDIA_UNRECOVERABLE`, which means nothing arrived at all.
   */
  "RECORDED_ALBUM_MEDIA_UNKNOWN",
  /** The bundle needs a merchant decision about which messages belong together. */
  "WAITING_ASSOCIATION",
  /**
   * The group grew after an earlier version was stored, so the whole group was
   * re-extracted instead of dropping the newcomer.
   */
  "REEXTRACTED_GROUP_GROWN",
  /** No text and no readable image: there is nothing for any model to read. */
  "NEEDS_TEXT",
  /** The AI provider rejected the answer twice; the job stays retryable. */
  "FAILED_MODEL_RESPONSE",
  /** The workspace's AI quota is exhausted; the queue is parked, not failed. */
  "PAUSED_AI_QUOTA",
  /** Storing the suggestion failed; the reason is kept verbatim in last_error. */
  "FAILED_PERSISTENCE",
] as const;

export type ExtractionReasonCode = (typeof EXTRACTION_REASON_CODES)[number];

const REASON_SET = new Set<string>(EXTRACTION_REASON_CODES);

export function isExtractionReasonCode(value: unknown): value is ExtractionReasonCode {
  return typeof value === "string" && REASON_SET.has(value);
}

/**
 * The job statuses that end a run, and so must carry a reason.
 *
 * `pending`/`processing` are transitions inside a run; everything else is a
 * conclusion a human or a metric will read.
 */
export function requiresReasonForTransition(input: {
  status?: string | null;
}): boolean {
  return (
    input.status === "complete" ||
    input.status === "failed" ||
    input.status === "waiting_media" ||
    input.status === "waiting_association" ||
    input.status === "review"
  );
}

/**
 * The reason for a terminal transition.
 *
 * Throws on a missing or unknown code: silence is what made the silent skips
 * invisible, so an unlabelled conclusion is a bug in the caller, not something
 * to tolerate at runtime.
 */
export function extractionReasonFor(input: {
  status: string;
  reason?: string | null;
}): ExtractionReasonCode {
  if (!requiresReasonForTransition(input)) return "RECORDED";
  if (!isExtractionReasonCode(input.reason)) {
    throw new Error(
      `PRODUCT_EXTRACTION_REASON_MISSING:${input.status}:${String(input.reason ?? "null")}`,
    );
  }
  return input.reason;
}

/** Remove NUL bytes and unpaired UTF-16 surrogates so PostgreSQL UTF-8/JSONB accepts the text. */
export function sanitizePostgresText(value: string): string {
  return value
    .replaceAll("\u0000", "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
}

const UNSAFE_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type JsonbSanitizeStats = {
  droppedUnsafeKeys: number;
  renamedCollisions: number;
  strippedTextCount: number;
  nonFiniteNumbers: number;
};

export function createJsonbSanitizeStats(): JsonbSanitizeStats {
  return {
    droppedUnsafeKeys: 0,
    renamedCollisions: 0,
    strippedTextCount: 0,
    nonFiniteNumbers: 0,
  };
}

function nextCollisionKey(target: Record<string, unknown>, base: string): string {
  let suffix = 1;
  while (Object.hasOwn(target, `${base}__dup_${suffix}`)) {
    suffix += 1;
  }
  return `${base}__dup_${suffix}`;
}

function defineDataProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Recursively sanitize a JSONB payload without mutating prototypes or silently
 * overwriting colliding keys:
 * - Strips NUL bytes and unpaired UTF-16 surrogates from strings and keys.
 * - Drops `__proto__`, `constructor`, and `prototype` keys (even after cleanup).
 * - On key collision after cleanup, keeps an already-clean exact key under its
 *   original name (regardless of property order) and preserves colliding values
 *   under deterministic `${key}__dup_N` suffixes.
 * - Converts non-finite numbers and invalid Dates to `null`, omits `undefined`,
 *   and breaks reference cycles with `null`.
 */
export function sanitizeJsonbValue<T>(value: T, stats?: JsonbSanitizeStats): T {
  const seen = new WeakSet<object>();
  const visit = (current: unknown): unknown => {
    if (typeof current === "string") {
      const clean = sanitizePostgresText(current);
      if (stats && clean !== current) stats.strippedTextCount += 1;
      return clean;
    }
    if (typeof current === "number") {
      if (Number.isFinite(current)) return current;
      if (stats) stats.nonFiniteNumbers += 1;
      return null;
    }
    if (current === null || typeof current === "boolean") return current;
    if (current instanceof Date) {
      return Number.isFinite(current.getTime()) ? current.toISOString() : null;
    }
    if (typeof current !== "object") return undefined;
    if (seen.has(current)) return null;
    seen.add(current);
    try {
      if (Array.isArray(current)) {
        return current.map((item) => {
          const cleaned = visit(item);
          return cleaned === undefined ? null : cleaned;
        });
      }
      const output: Record<string, unknown> = {};
      const dirtyKeys = new Set<string>();
      for (const [key, entry] of Object.entries(current)) {
        const cleaned = visit(entry);
        if (cleaned === undefined) continue;
        const cleanKey = sanitizePostgresText(key);
        const isDirty = cleanKey !== key;
        if (stats && isDirty) stats.strippedTextCount += 1;
        if (UNSAFE_JSON_KEYS.has(cleanKey)) {
          if (stats) stats.droppedUnsafeKeys += 1;
          continue;
        }
        if (Object.hasOwn(output, cleanKey)) {
          if (stats) stats.renamedCollisions += 1;
          if (!isDirty && dirtyKeys.has(cleanKey)) {
            const movedKey = nextCollisionKey(output, cleanKey);
            defineDataProperty(output, movedKey, output[cleanKey]);
            defineDataProperty(output, cleanKey, cleaned);
            dirtyKeys.delete(cleanKey);
          } else {
            const targetKey = nextCollisionKey(output, cleanKey);
            defineDataProperty(output, targetKey, cleaned);
          }
        } else {
          defineDataProperty(output, cleanKey, cleaned);
          if (isDirty) dirtyKeys.add(cleanKey);
        }
      }
      return output;
    } finally {
      seen.delete(current);
    }
  };
  return visit(value) as T;
}

/**
 * Sanitize a `Record<string, number>` confidence map so stored JSONB entries
 * strictly match the TypeScript/schema numeric contract (`[0, 1]` finite only):
 * invalid entries are omitted (not stored as `null` or fake `0`) and counted.
 */
export function sanitizeConfidenceRecord(
  input: Record<string, unknown>,
  stats?: JsonbSanitizeStats,
): Record<string, number> {
  const output: Record<string, number> = {};
  for (const [key, value] of Object.entries(input)) {
    const cleanKey = sanitizePostgresText(key);
    if (UNSAFE_JSON_KEYS.has(cleanKey)) {
      if (stats) stats.droppedUnsafeKeys += 1;
      continue;
    }
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      if (stats) stats.nonFiniteNumbers += 1;
      continue;
    }
    const targetKey = Object.hasOwn(output, cleanKey)
      ? nextCollisionKey(output, cleanKey)
      : cleanKey;
    if (stats && targetKey !== cleanKey) stats.renamedCollisions += 1;
    defineDataProperty(output, targetKey, Object.is(value, -0) ? 0 : value);
  }
  return output;
}

/**
 * Validate a `[0, 1]` match score for `numeric(5, 4)` without silently turning
 * `NaN`, `Infinity`, or out-of-range numbers into misleading valid scores.
 */
export function normalizeMatchScore(value: unknown): {
  formatted: string | null;
  invalid: boolean;
  reason?: "non_finite" | "out_of_range";
} {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { formatted: null, invalid: true, reason: "non_finite" };
  }
  if (value < 0 || value > 1) {
    return { formatted: null, invalid: true, reason: "out_of_range" };
  }
  const rounded = Number(value.toFixed(4));
  return { formatted: Object.is(rounded, -0) ? "0" : String(rounded), invalid: false };
}

/** Format a numeric column value safely with `Number.isFinite` and optional clamping. */
export function formatFiniteNumeric(
  value: unknown,
  options: { fallback?: string; min?: number; max?: number; scale?: number } = {},
): string {
  const fallback = options.fallback ?? "0";
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  let bounded = value;
  if (typeof options.min === "number" && Number.isFinite(options.min)) {
    bounded = Math.max(options.min, bounded);
  }
  if (typeof options.max === "number" && Number.isFinite(options.max)) {
    bounded = Math.min(options.max, bounded);
  }
  const rounded =
    typeof options.scale === "number" && Number.isInteger(options.scale) && options.scale >= 0
      ? Number(bounded.toFixed(options.scale))
      : bounded;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

/** Avoid persisting SQL and bound message data from Drizzle's query errors. */
export function safeExtractionFailureMessage(error: unknown): string {
  if (!(error instanceof Error)) return "PRODUCT_EXTRACTION_FAILED";
  if (!error.message.startsWith("Failed query:")) return error.message;
  const cause = error.cause;
  const code = cause && typeof cause === "object" && "code" in cause
    ? cause.code
    : "code" in error
      ? error.code
      : null;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)
    ? `DATABASE_ERROR:${code}`
    : "DATABASE_ERROR";
}

/** Report only fixed, allowlisted metadata; neither SQL nor bound values are safe to log. */
export function extractionDatabaseDiagnostic(error: unknown): {
  operation: string | null;
  table: string | null;
  inputType: string | null;
} | null {
  if (!(error instanceof Error) || !error.message.startsWith("Failed query:")) return null;
  const query = "query" in error && typeof error.query === "string" ? error.query : "";
  const verb = /^\s*(select|insert|update|delete)\b/i.exec(query)?.[1]?.toLowerCase();
  const operation = verb ?? null;
  const knownTables = [
    "mena_whatsapp_messages", "mena_whatsapp_message_media",
    "mena_whatsapp_image_fingerprints", "mena_whatsapp_content_associations",
    "mena_whatsapp_product_extraction_jobs", "mena_product_extraction_suggestions",
    "mena_product_extraction_sources", "mena_product_match_candidates", "mena_products",
    "mena_product_extraction_events",
    "mena_workspace_subscriptions", "mena_workspace_subscription_usage",
  ];
  // Return an allowlisted constant, never a substring from SQL or parameters.
  const table = knownTables.find((name) =>
    new RegExp(`\\b(?:from|join|update|into)\\s+(?:"public"\\.)?"?${name}"?(?=\\s|\\(|$)`, "i").test(query),
  ) ?? null;
  const cause = error.cause;
  const message = cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string"
    ? cause.message
    : "";
  const types = [
    "integer", "bigint", "numeric", "boolean", "uuid",
    "jsonb", "json", "double precision", "real",
    "timestamp with time zone", "timestamp without time zone", "timestamp", "date",
  ];
  let inputType = types.find((type) => message.startsWith(`invalid input syntax for type ${type}:`)) ?? null;
  if (!inputType) {
    if (
      message.startsWith("unsupported Unicode escape sequence") ||
      message.startsWith("Unicode escape values cannot be used")
    ) {
      inputType = "unicode_escape";
    } else if (message.startsWith("invalid byte sequence for encoding")) {
      inputType = "encoding";
    }
  }
  return { operation, table, inputType };
}

/** Maps an existing `last_error` value onto a reason code, for old rows. */
export function reasonCodeFromLastError(lastError: string | null | undefined): ExtractionReasonCode {
  if (!lastError) return "RECORDED";
  if (lastError === "PRODUCT_TEXT_REQUIRED") return "NEEDS_TEXT";
  if (lastError === "WHATSAPP_MEDIA_DOWNLOAD_PENDING") return "WAITING_MEDIA";
  if (lastError === "WHATSAPP_MEDIA_DOWNLOAD_FAILED") return "FAILED_MEDIA_UNRECOVERABLE";
  if (lastError.startsWith("WHATSAPP_CONTENT_ASSOCIATION")) return "WAITING_ASSOCIATION";
  if (lastError === "WHATSAPP_ASSOCIATED_MESSAGE_UNAVAILABLE") {
    return "FAILED_ASSOCIATED_MESSAGE_UNAVAILABLE";
  }
  if (lastError.startsWith("PRODUCT_EXTRACTION_")) return "FAILED_MODEL_RESPONSE";
  // Stored photos existed but every vision read failed, and the retry ladder
  // is spent. Terminal like a download that gave up — the repair is the same
  // (fix the read path, then re-run) — while `last_error` keeps the failure
  // kind so a storage outage never masquerades as a model refusal.
  if (lastError.startsWith("PRODUCT_VISION_MEDIA_READ_FAILED")) {
    return "FAILED_MEDIA_UNRECOVERABLE";
  }
  // A provider that refused the request is not a database that refused a write.
  // Twelve extraction jobs in the live workspace were labelled `FAILED_PERSISTENCE`
  // for exactly this reason, and the label sent somebody looking at SQL while the
  // truth was in the request body.
  if (
    lastError.startsWith("PRODUCT_VISION_") ||
    lastError.startsWith("GEMINI_") ||
    lastError.startsWith("OPENAI_") ||
    lastError.startsWith("AI_PROVIDER_") ||
    lastError.startsWith("MISSING_OPENAI_KEY") ||
    lastError.startsWith("MISSING_GEMINI_KEY")
  ) {
    return "FAILED_MODEL_RESPONSE";
  }
  if (lastError.startsWith("Failed query:") || lastError.startsWith("update \"")) {
    return "FAILED_PERSISTENCE";
  }
  return "FAILED_PERSISTENCE";
}

/** Arabic copy for operators and the review screen. */
const REASON_MESSAGES: Record<ExtractionReasonCode, string> = {
  RECORDED: "تم تسجيل الاقتراحات.",
  SKIPPED_MESSAGE_UNRECEIVABLE: "الرسالة محذوفة أو لم تعد قابلة للاستخراج.",
  SKIPPED_ALREADY_COVERED: "كل رسائل هذه المجموعة استُخرجت سابقًا.",
  FAILED_ASSOCIATED_MESSAGE_UNAVAILABLE: "إحدى رسائل المجموعة المرتبطة غير متوفرة.",
  SKIPPED_ALBUM_MEDIA_ORPHANED:
    "وصلت صورة ضمن ألبوم تعذّر تحديد صاحبه، فلم تُربط بأي منتج.",
  WAITING_MEDIA: "بانتظار تنزيل الصور المرفقة.",
  FAILED_MEDIA_UNRECOVERABLE: "الصور لم تعد متاحة في واتساب ولا يوجد نص يُقرأ.",
  SKIPPED_MEDIA_EXPIRED:
    "صور الرسالة أقدم من نافذة خدمة واتساب، ولا نص فيها يُقرأ.",
  RECORDED_MEDIA_PARTIAL: "سُجِّل المنتج مع صور ناقصة.",
  RECORDED_ASSOCIATION_PENDING:
    "سُجِّل العرض من نصِّه وحده، ولم تُقرأ الصور لأنها بانتظار قرارك.",
  RECORDED_ALBUM_COMPLETE: "اكتمل الألبوم ووصلت كل صوره قبل القراءة.",
  RECORDED_ALBUM_SEALED_PARTIAL:
    "لم يكتمل الألبوم بعد مهلة الانتظار؛ قُرئ العرض بالصور التي وصلت.",
  RECORDED_ALBUM_MEMBER_DELETED:
    "حُذفت صورة من الألبوم من المصدر قبل وصولها؛ قُرئ العرض بالصور الباقية.",
  RECORDED_ALBUM_MEDIA_UNKNOWN:
    "تعذّر تنزيل بعض صور الألبوم؛ قُرئ العرض بما وصل، ويُستحسن إعادة المحاولة.",
  WAITING_ASSOCIATION: "يحتاج ربط الرسائل بمنتج واحد إلى قرار التاجر.",
  REEXTRACTED_GROUP_GROWN: "أُعيد الاستخراج بعد انضمام رسالة جديدة للمجموعة.",
  NEEDS_TEXT: "لا نص ولا صورة مقروءة في هذه الرسالة.",
  FAILED_MODEL_RESPONSE: "رفض مزوّد النموذج الطلب أو أعاد إجابة غير قابلة للتحليل.",
  PAUSED_AI_QUOTA: "الطابور متوقف مؤقتًا لاستنفاد حصة الذكاء الاصطناعي.",
  FAILED_PERSISTENCE: "فشل حفظ الاقتراح في قاعدة البيانات.",
};

export function extractionReasonMessage(code: ExtractionReasonCode): string {
  return REASON_MESSAGES[code];
}

/**
 * The event name recorded for a terminal transition, so `mena_product_extraction_events`
 * shows failures and drops instead of only successes.
 */
export function extractionEventForReason(code: ExtractionReasonCode): string {
  switch (code) {
    case "RECORDED":
    case "RECORDED_MEDIA_PARTIAL":
    case "RECORDED_ASSOCIATION_PENDING":
    case "RECORDED_ALBUM_COMPLETE":
    case "RECORDED_ALBUM_SEALED_PARTIAL":
    case "RECORDED_ALBUM_MEMBER_DELETED":
    case "RECORDED_ALBUM_MEDIA_UNKNOWN":
    case "REEXTRACTED_GROUP_GROWN":
      return "EXTRACTION_SUCCEEDED";
    case "WAITING_MEDIA":
      return "EXTRACTION_WAITING_MEDIA";
    case "WAITING_ASSOCIATION":
      return "EXTRACTION_WAITING_ASSOCIATION";
    case "NEEDS_TEXT":
      return "EXTRACTION_NEEDS_TEXT";
    case "SKIPPED_ALREADY_COVERED":
    case "SKIPPED_ALBUM_MEDIA_ORPHANED":
    case "SKIPPED_MEDIA_EXPIRED":
      return "EXTRACTION_SKIPPED";
    case "SKIPPED_MESSAGE_UNRECEIVABLE":
      return "EXTRACTION_SKIPPED";
    case "FAILED_MEDIA_UNRECOVERABLE":
      return "EXTRACTION_MEDIA_LOST";
    case "FAILED_MODEL_RESPONSE":
    case "FAILED_PERSISTENCE":
    case "FAILED_ASSOCIATED_MESSAGE_UNAVAILABLE":
      return "EXTRACTION_FAILED";
    case "PAUSED_AI_QUOTA":
      return "EXTRACTION_PAUSED";
  }
}
