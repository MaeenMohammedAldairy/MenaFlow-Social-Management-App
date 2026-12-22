/**
 * product-extraction-media-policy.ts
 *
 * Decides whether a product-extraction job may proceed past the media gate, must
 * wait, or can never proceed at all.
 *
 * The distinction that matters is between *waiting* and *terminal*, and the code
 * used to have only one bucket for both. A message whose media download failed
 * for good is written as `media_download_status = 'failed'`, and the download
 * worker's claim query selects **only** `pending` messages — so nothing ever
 * looks at a `failed` message again. A job parked in `waiting_media` for one
 * therefore never resumes, never exhausts its attempts, and never reaches a
 * state that shows it to the merchant as repairable. In production on
 * 2026-11-24 three jobs sat like that for twelve hours behind a
 * `pendingJobs.waitingMedia` count that looked like progress.
 *
 * The second failure mode is the mirror image: treating a dead download as a
 * reason to fail a job that never needed it. The live workspace holds a message
 * whose text is a complete offer — a name, a description, «سعر الطقم 3حبات 2300
 * ريال فقط» — sent with four photos. The message was imported twenty-four days
 * after it was sent, and WhatsApp no longer serves media that old, so all four
 * downloads gave up (`EVOLUTION_API_REQUEST_FAILED`, five attempts each). The
 * text was still perfectly extractable; a gate that fails the bundle because a
 * photo expired destroys the offer to keep a photograph it cannot get.
 *
 * So `terminal` is reserved for the one case where nothing readable remains: no
 * text anywhere in the bundle and no stored media. Retries live one level down
 * and are already handled — a retryable download error keeps the row `pending`
 * with a `next_attempt_at`, and only a non-retryable error or exhausted attempts
 * produce `failed` — so `failed` here is settled by construction, which is what
 * makes it safe to reason about.
 *
 * Pure on purpose: no database and no network, so the three outcomes are
 * testable and the caller decides what to write.
 */

/**
 * How long an album may sit in `waiting_media` with no media activity at all
 * before the extraction job stops waiting and reads what survived.
 *
 * The provider declares the album's expected count up front; siblings that
 * never arrive (Evolution breaks, upstream drops them, WhatsApp expires them)
 * previously parked the job forever: it never failed, never retried, and never
 * reached a state the merchant could act on. Sealing is deliberately narrow — it
 * only fires after ten minutes without a single media row being written for the
 * bundle, and never while any sibling's download is still genuinely in flight —
 * so a slow-but-alive download is never cut off. When it fires, the merchant
 * gets the offer they can see (with `media_state = "partial"`) instead of a
 * silent waiting_media that outlives the offer.
 */
export const WHATSAPP_ALBUM_SEAL_AFTER_MS = 10 * 60_000;

/** The subset of a source message the media gate reads. */
export type MediaGateMessage = {
  id: string;
  /**
   * Whether the message carries a non-empty `text_body` or `caption` — the same
   * pair the extractor reads. A bundle with text has something to extract even
   * when every photo in it is gone.
   */
  hasText: boolean;
  mediaAvailable: boolean;
  /** `mena_whatsapp_messages.media_download_status`. */
  mediaDownloadStatus: string | null;
  /**
   * Whether the vision extractor can inspect this message's media. Videos are
   * kept for display/relinking only, so `false` keeps them from blocking text
   * or photos and from failing a textless message as unrecoverable media.
   * Defaults to `true` for callers that do not distinguish media kinds.
   */
  visionReadable?: boolean;
};

/** Download statuses that the worker will never revisit automatically. */
export function isSettledWhatsAppMediaDownloadStatus(
  status: string | null | undefined,
): boolean {
  return (
    status === "stored" || status === "failed" || status === "not_required"
  );
}

/** True for WhatsApp video message/media types (including round PTV video notes). */
export function isWhatsAppVideoMessageType(
  value: string | null | undefined,
): boolean {
  const normalized = value?.trim().toLowerCase() ?? "";
  return (
    normalized === "video" ||
    normalized === "videomessage" ||
    normalized === "ptv" ||
    normalized === "ptvmessage"
  );
}

function isVideoMediaEntry(entry: {
  mediaType?: unknown;
  mimeType?: unknown;
}): boolean {
  if (
    typeof entry.mediaType === "string" &&
    isWhatsAppVideoMessageType(entry.mediaType)
  ) {
    return true;
  }
  return (
    typeof entry.mimeType === "string" &&
    entry.mimeType.trim().toLowerCase().startsWith("video/")
  );
}

/** True when a message carries only video attachments (no still image for vision). */
export function isWhatsAppVideoOnlyMedia(input: {
  messageType?: string | null;
  mediaRows?: ReadonlyArray<{
    mediaType?: string | null;
    mimeType?: string | null;
  }> | null;
  sourceMediaPayload?: unknown;
}): boolean {
  if (input.mediaRows && input.mediaRows.length > 0) {
    return input.mediaRows.every((row) => isVideoMediaEntry(row));
  }
  if (
    Array.isArray(input.sourceMediaPayload) &&
    input.sourceMediaPayload.length > 0
  ) {
    const records = input.sourceMediaPayload.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item && typeof item === "object" && !Array.isArray(item)),
    );
    if (records.length > 0) {
      return records.every((entry) => isVideoMediaEntry(entry));
    }
  }
  return isWhatsAppVideoMessageType(input.messageType);
}

export type WhatsAppMediaGateDecision =
  | {
      outcome: "ready";
      /**
       * Messages whose download gave up and were therefore left out. Non-empty
       * exactly when the job proceeds with less media than the bundle carried,
       * so the caller can say so in the log and the product can show the photo
       * as missing rather than as still on its way.
       */
      failedMediaSkipped: string[];
    }
  | {
      outcome: "waiting";
      reason: "WHATSAPP_MEDIA_DOWNLOAD_PENDING";
      /**
       * Downloads in the same bundle that already gave up. A wait is only
       * recoverable while something is still trying; the rows that stopped
       * trying need to be put back by the caller, or the in-flight one settles
       * and the dead one is missed forever — which is how six `waiting_media`
       * jobs sat there overnight in the live workspace.
       */
      failedMessageIds: string[];
    }
  | {
      outcome: "terminal";
      reason: "WHATSAPP_MEDIA_DOWNLOAD_FAILED";
      /** Messages whose download gave up, so the caller can reset them. */
      messageIds: string[];
    };

/**
 * Whether the bundle may be extracted now, must wait, or never can be.
 *
 * Order of questions, and why:
 *
 * 1. Is any download still in flight (`pending`, or a status this module does
 *    not recognise)? Then wait — it may still complete and bring its photo, and
 *    an unknown status must never fail a job, because failing is irreversible
 *    from the merchant's side while waiting is not.
 * 2. Everything has settled. Is there anything readable — text in any message,
 *    or media that did arrive? Then proceed, naming the downloads that gave up
 *    so the caller can log them.
 * 3. Nothing readable remains: no text and no stored media. Terminal, with the
 *    dead messages named so a manual re-queue can reset them.
 */
export function decideWhatsAppMediaGate(
  messages: readonly MediaGateMessage[],
): WhatsAppMediaGateDecision {
  const isVisionBlocking = (message: MediaGateMessage): boolean =>
    message.mediaAvailable && message.visionReadable !== false;

  const failed = [
    ...new Set(
      messages
        .filter(
          (message) =>
            message.mediaAvailable && message.mediaDownloadStatus === "failed",
        )
        .map((message) => message.id),
    ),
  ];

  const blockingFailed = [
    ...new Set(
      messages
        .filter(
          (message) =>
            isVisionBlocking(message) &&
            message.mediaDownloadStatus === "failed",
        )
        .map((message) => message.id),
    ),
  ];

  const inFlight = messages.some(
    (message) =>
      isVisionBlocking(message) &&
      !isSettledWhatsAppMediaDownloadStatus(message.mediaDownloadStatus),
  );
  if (inFlight) {
    return {
      outcome: "waiting",
      reason: "WHATSAPP_MEDIA_DOWNLOAD_PENDING",
      failedMessageIds: failed,
    };
  }

  const anythingReadable =
    messages.some((message) => message.hasText) ||
    messages.some(
      (message) =>
        isVisionBlocking(message) && message.mediaDownloadStatus === "stored",
    );
  if (!anythingReadable && blockingFailed.length > 0) {
    return {
      outcome: "terminal",
      reason: "WHATSAPP_MEDIA_DOWNLOAD_FAILED",
      messageIds: blockingFailed,
    };
  }

  return { outcome: "ready", failedMediaSkipped: failed };
}

/**
 * What the photos of an extracted group ended up doing, stored on the
 * suggestion. Without it, a text-only extraction and a full read of an album
 * look identical in the review queue — and the merchant cannot tell «the photos
 * had nothing to say» from «we never opened the photos».
 */
export type ProductExtractionMediaState =
  "not_applicable" | "included" | "partial" | "pending" | "lost";

export function decideWhatsAppExtractionMediaState(input: {
  /** Media rows the group carries, of any status. */
  sent: number;
  /** Rows whose file reached storage. */
  stored: number;
  /** Images actually sent to the model (the vision cap may hold some back). */
  used: number;
  /**
   * Stored sibling images of a confirmed same-product album that were
   * intentionally folded (sampled via representative photos and re-attached to
   * the extracted candidate). Folding covers them without dropping them.
   */
  folded?: number;
  /** Rows still downloading, which is the only state worth waiting for. */
  pending?: number;
  /**
   * Stored media that was not fully read — including a video represented only
   * by a thumbnail. Counted explicitly so `used` can include that thumbnail
   * without letting the group claim a complete read of the video itself.
   */
  unread?: number;
}): ProductExtractionMediaState {
  if (input.sent === 0) return "not_applicable";
  if (input.stored === 0) {
    return (input.pending ?? 0) > 0 ? "pending" : "lost";
  }
  if ((input.unread ?? 0) > 0) return "partial";
  // Attached or inferred siblings are not images the model actually read.
  if (input.stored < input.sent || input.used < input.stored) return "partial";
  return "included";
}

/**
 * One line for the merchant, in their language, about what happened to the
 * photos. A review card that says «the product has no image» without saying
 * whether the image was lost, still coming, or never existed sends the merchant
 * to look for a bug that is not in the product.
 */
export function productExtractionMediaStateMessage(
  state: ProductExtractionMediaState,
): string {
  switch (state) {
    case "not_applicable":
      return "لم تُقرأ صور في هذا التحليل، أو لا توجد صور للمجموعة.";
    case "included":
      return "قُرئت كل صور المجموعة مع النص.";
    case "partial":
      return "لم تُقرأ كل الصور؛ راجع الصور والنص وأكّد بيانات المنتج قبل الحفظ.";
    case "pending":
      return "التنزيل لم يكتمل بعد؛ ستُقرأ الصور تلقائيًا عند وصولها.";
    case "lost":
      return "لم تُحفظ صور المجموعة في التخزين، فلا يمكن قراءتها حاليًا.";
  }
}

/**
 * Whether a manual re-queue should also reset a message's media.
 *
 * Resetting is what turns "run extraction again" from a no-op into a repair: the
 * download worker only claims `pending`, so a `failed` message has to be put
 * back to `pending` by someone, and the merchant pressing the button is the only
 * signal that a human wants to spend another attempt on it.
 */
export function shouldResetMediaForRequeue(
  message: Pick<MediaGateMessage, "mediaAvailable" | "mediaDownloadStatus">,
): boolean {
  return message.mediaAvailable && message.mediaDownloadStatus === "failed";
}

/**
 * Why a bundle's photos ended at the state they did.
 *
 * `complete` is evidence: every photo the provider declared arrived and reached
 * storage on its own. `sealed_partial` is a deadline: the provider promised more
 * than it delivered and the group stopped moving, so the offer was read from
 * what survived. They used to collapse into the same `partial`/`lost` media
 * states, which meant «an album finished arriving» and «we gave up waiting»
 * looked identical on the review card. A merchant acting on the second is being
 * told the photos are complete when the system only knows that it stopped
 * waiting — a different fact with a different risk.
 */
export type ProductExtractionAlbumCompletion =
  | "complete"
  | "sealed_partial"
  /**
   * A member of the album was deleted upstream before its photos arrived, so the
   * declared count can never be met. Kept apart from `sealed_partial` because the
   * merchant's next step differs: a deadline says «we stopped waiting», a deletion
   * says «the sender took one back». Telling them apart is the difference between
   * «re-send it» and «the album is as whole as it will ever be».
   */
  | "sealed_member_deleted"
  | "awaiting_media"
  | "not_an_album"
  /**
   * The provider declared an album but one of its downloads gave up, so the
   * arrival count proves nothing either way. Keeping this separate from
   * `not_an_album` matters: «this was never an album» and «this album's photos
   * failed to download» need different words, and the second one is a repair.
   */
  | "unknown";

export type ProductExtractionAlbumEvidence = {
  /** Largest expected count the provider declared across confirmed album members. */
  expectedAlbumMedia: number;
  /** Photo rows of the bundle that reached storage. */
  storedMediaRows: number;
  /** A member of the bundle is still downloading (or waiting to). */
  mediaPending: boolean;
  /**
   * A declared album member's download gave up. Defaults to `false`; when set,
   * the arrival count proves neither completeness nor lateness, so the album is
   * reported `unknown` rather than being sealed as if the provider went quiet.
   */
  mediaFailed?: boolean;
  /**
   * A member of the album was deleted upstream. Defaults to `false`. A deletion is
   * final the way a deadline is final, and it is *known* rather than inferred: the
   * photos cannot arrive later, so waiting is pointless. It is still not
   * `complete` — the album is missing a photo the sender chose to withdraw — so
   * the album is sealed with what arrived and said to be partial.
   */
  albumMemberDeleted?: boolean;
  /** Time since the bundle's media last moved. */
  idleMs: number;
  /** Merged album-idle window: the seal fires at or after it. */
  sealAfterMs: number;
};

export function describeWhatsAppAlbumCompletion(
  input: ProductExtractionAlbumEvidence,
): ProductExtractionAlbumCompletion {
  if (input.expectedAlbumMedia <= 0) return "not_an_album";
  if (input.storedMediaRows >= input.expectedAlbumMedia) return "complete";
  // A failed download is a cause, not a deadline: «لم تنزل الصورة» and «انتظرنا
  // فلم تصل» lead the merchant to different actions.
  if (input.mediaFailed) return "unknown";
  // A deletion already proves the album is short, so waiting for the count to
  // clear would wait forever. It is checked before `mediaPending` for the same
  // reason: a remaining member still downloading can belong to the *next* album,
  // and the deleted one will never arrive whatever happens to it.
  if (input.albumMemberDeleted) return "sealed_member_deleted";
  // A live download is never sealed: the photos may still arrive.
  if (input.mediaPending) return "awaiting_media";
  return input.idleMs >= input.sealAfterMs
    ? "sealed_partial"
    : "awaiting_media";
}

/**
 * The review card's answer to «did I get every photo?», in Arabic. Each state
 * names a different next step, so the merchant is never told an album is whole
 * when only the deadline passed.
 */
export function productExtractionAlbumCompletionMessage(
  completion: ProductExtractionAlbumCompletion,
  counts?: { expected?: number; stored?: number } | null,
): string | null {
  switch (completion) {
    case "not_an_album":
      return null;
    case "complete":
      return "وصلت كل صور الألبوم إلى التخزين.";
    case "sealed_partial": {
      const stored = counts?.stored;
      const expected = counts?.expected;
      return typeof stored === "number" && typeof expected === "number"
        ? `لم يكتمل الألبوم خلال مهلة الانتظار: وصلت ${formatArabicCount(stored)} من ${formatArabicCount(expected)} صور، فرُوجع العرض بما وصل.`
        : "لم يكتمل الألبوم خلال مهلة الانتظار، فرُوجع العرض بما وصل.";
    }
    case "sealed_member_deleted": {
      // A deletion is not a deadline and must not be blamed on one: the merchant
      // did nothing wrong and there is nothing to wait for, so the copy says what
      // happened and what was kept.
      const stored = counts?.stored;
      const expected = counts?.expected;
      return typeof stored === "number" && typeof expected === "number"
        ? `حُذفت صورة من الألبوم من المصدر، فرُوجع العرض بـ${formatArabicCount(stored)} من ${formatArabicCount(expected)} صور.`
        : "حُذفت صورة من الألبوم من المصدر، فرُوجع العرض بالصور الباقية.";
    }
    case "awaiting_media":
      return "لا يزال الألبوم ينتظر بقية صوره؛ ستُقرأ تلقائيًا عند وصولها.";
    case "unknown":
      // A download gave up: the count proves nothing, and the fix is a retry of
      // the media, not waiting for WhatsApp to send more.
      return "تعذّر تنزيل بعض صور الألبوم؛ أعد إرسالها من واتساب أو أعد المحاولة قبل اعتماد المنتج.";
  }
}

function formatArabicCount(value: number): string {
  return new Intl.NumberFormat("ar-EG-u-nu-latn").format(value);
}

/** The evidence tuple the extraction worker already has, in one shape. */
export function whatsAppAlbumEvidenceFrom(input: {
  expectedAlbumMedia: number;
  storedMediaRows: number;
  mediaPending: boolean;
  mediaFailed?: boolean;
  albumMemberDeleted?: boolean;
  idleMs: number;
  sealAfterMs?: number;
}): ProductExtractionAlbumEvidence {
  return {
    expectedAlbumMedia: input.expectedAlbumMedia,
    storedMediaRows: input.storedMediaRows,
    mediaPending: input.mediaPending,
    mediaFailed: input.mediaFailed ?? false,
    albumMemberDeleted: input.albumMemberDeleted ?? false,
    idleMs: input.idleMs,
    sealAfterMs: input.sealAfterMs ?? WHATSAPP_ALBUM_SEAL_AFTER_MS,
  };
}
