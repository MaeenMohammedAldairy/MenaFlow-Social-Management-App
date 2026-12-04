import type {
  WhatsAppMessage,
  WhatsAppMessageMedia,
} from "@workspace/api-client-react";

// Kept in sync with `whatsapp-media-failure-copy.ts` and the server policy by
// the drift tests; a local copy avoids pulling a runtime import into this
// pure grouping module (its unit tests run directly under Node).
const MEDIA_UPSTREAM_EXPIRED_REASON = "WHATSAPP_MEDIA_EXPIRED_UPSTREAM";
const MEDIA_UPSTREAM_EXPIRY_AGE_MS = 21 * 24 * 60 * 60 * 1000;

function timestampValue(value: string | null | undefined): number {
  if (!value) return Number.POSITIVE_INFINITY;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

function compareTimestampValues(left: number, right: number): number {
  if (left === right) return 0;
  if (!Number.isFinite(left)) return 1;
  if (!Number.isFinite(right)) return -1;
  return left - right;
}

function messageTimestampValue(message: WhatsAppMessage): number {
  const messageTimestamp = timestampValue(message.messageTimestamp);
  return Number.isFinite(messageTimestamp)
    ? messageTimestamp
    : timestampValue(message.createdAt);
}

function compareWhatsAppMessages(left: WhatsAppMessage, right: WhatsAppMessage): number {
  return compareTimestampValues(
    messageTimestampValue(left),
    messageTimestampValue(right),
  ) ||
    compareTimestampValues(
      timestampValue(left.createdAt),
      timestampValue(right.createdAt),
    ) ||
    left.id.localeCompare(right.id);
}

function compareOptionalIndexes(
  left: number | null | undefined,
  right: number | null | undefined,
): number {
  const leftKnown = typeof left === "number" && Number.isFinite(left);
  const rightKnown = typeof right === "number" && Number.isFinite(right);
  if (!leftKnown) return rightKnown ? 1 : 0;
  if (!rightKnown) return -1;
  return left - right;
}

function confirmedAlbumId(message: WhatsAppMessage): string | null {
  return message.mediaGroupId &&
    (message.mediaGroupSource === "protocol_association" ||
      message.mediaGroupSource === "provider_album_container")
    ? message.mediaGroupId
    : null;
}

type DisplayedMediaEntry = {
  message: WhatsAppMessage;
  item: WhatsAppMessageMedia;
};

/** Keep each album's protocol order intact, then order distinct media groups by time. */
function sortWhatsAppMediaEntries(entries: DisplayedMediaEntry[]): DisplayedMediaEntry[] {
  const groups = new Map<string, {
    key: string;
    albumId: string | null;
    firstMessage: WhatsAppMessage;
    entries: DisplayedMediaEntry[];
  }>();
  for (const entry of entries) {
    const albumId = confirmedAlbumId(entry.message);
    const key = albumId ? `album:${albumId}` : `message:${entry.message.id}`;
    const group = groups.get(key) ?? {
      key,
      albumId,
      firstMessage: entry.message,
      entries: [],
    };
    if (compareWhatsAppMessages(entry.message, group.firstMessage) < 0) {
      group.firstMessage = entry.message;
    }
    group.entries.push(entry);
    groups.set(key, group);
  }

  return [...groups.values()]
    .sort((left, right) =>
      compareWhatsAppMessages(left.firstMessage, right.firstMessage) ||
        left.key.localeCompare(right.key),
    )
    .flatMap((group) =>
      group.entries.sort((left, right) =>
        (group.albumId
          ? compareOptionalIndexes(
              left.message.mediaGroupIndex,
              right.message.mediaGroupIndex,
            )
          : 0) ||
        compareWhatsAppMessages(left.message, right.message) ||
        compareOptionalIndexes(left.item.mediaIndex, right.item.mediaIndex) ||
        (left.item.id ?? "").localeCompare(right.item.id ?? ""),
      ),
    );
}

function isExpiredMessageMediaFailure(message: WhatsAppMessage): boolean {
  if (message.mediaDownloadStatus !== "failed") return false;
  if (message.mediaDownloadError === MEDIA_UPSTREAM_EXPIRED_REASON) return true;
  const sentAt = message.messageTimestamp
    ? new Date(message.messageTimestamp).getTime()
    : Number.NaN;
  return Number.isFinite(sentAt) && Date.now() - sentAt > MEDIA_UPSTREAM_EXPIRY_AGE_MS;
}

function isExpiredMediaItem(item: WhatsAppMessageMedia, message: WhatsAppMessage): boolean {
  if (item.downloadStatus !== "failed") return false;
  const failureReason = item.failureReason ?? message.mediaDownloadError;
  if (failureReason === MEDIA_UPSTREAM_EXPIRED_REASON) return true;
  const sentAt = message.messageTimestamp
    ? new Date(message.messageTimestamp).getTime()
    : Number.NaN;
  return Number.isFinite(sentAt) && Date.now() - sentAt > MEDIA_UPSTREAM_EXPIRY_AGE_MS;
}

export type DisplayedWhatsAppMessageGroup = {
  key: string;
  messages: WhatsAppMessage[];
  media: Array<{ message: WhatsAppMessage; item: WhatsAppMessageMedia }>;
  associationSuggestions: DisplayedWhatsAppAssociationSuggestion[];
  acceptedContentAssociations: NonNullable<WhatsAppMessage["acceptedContentAssociations"]>;
  mediaGroupId: string | null;
  contentBundleId: string | null;
  text: string;
  expectedCount: number;
  expiredMediaCount: number;
  mediaExpired: boolean;
  mediaFailed: boolean;
  mediaPending: boolean;
  postId: string | null;
  postStatus: string | null;
  senderName: string;
  senderRole: "merchant" | "customer" | "unknown";
  messageTimestamp: string | null;
};

/** Sort cards newest-first without allowing a missing or malformed provider
 * timestamp to become NaN and silently preserve an arbitrary input order. */
export function sortDisplayedWhatsAppMessageGroupsByRecency(
  groups: readonly DisplayedWhatsAppMessageGroup[],
): DisplayedWhatsAppMessageGroup[] {
  const groupTime = (group: DisplayedWhatsAppMessageGroup): number => {
    const timestamp = timestampValue(group.messageTimestamp);
    if (Number.isFinite(timestamp)) return timestamp;
    const messageTimes = group.messages
      .map(messageTimestampValue)
      .filter(Number.isFinite);
    return messageTimes.length > 0 ? Math.min(...messageTimes) : Number.NaN;
  };

  return [...groups].sort((left, right) => {
    const leftTime = groupTime(left);
    const rightTime = groupTime(right);
    if (!Number.isFinite(leftTime)) {
      return Number.isFinite(rightTime) ? 1 : left.key.localeCompare(right.key);
    }
    if (!Number.isFinite(rightTime)) return -1;
    return rightTime - leftTime || left.key.localeCompare(right.key);
  });
}

export type DisplayedWhatsAppAssociationSuggestion =
  NonNullable<WhatsAppMessage["associationSuggestions"]>[number] & {
    candidateMedia: Array<{ message: WhatsAppMessage; item: WhatsAppMessageMedia }>;
    previewSide: "source" | "candidate";
    previewText: string | null;
    previewMedia: Array<{ message: WhatsAppMessage; item: WhatsAppMessageMedia }>;
  };

type ConvertibleWhatsAppGroup = Pick<
  DisplayedWhatsAppMessageGroup,
  "text" | "media" | "expectedCount" | "expiredMediaCount" | "mediaPending" | "mediaFailed"
> & Partial<Pick<DisplayedWhatsAppMessageGroup, "contentBundleId" | "mediaGroupId" | "messages">>;

/**
 * True when the API confirms this card is a single-member album with no text,
 * available media, or accepted content bundle. This mirrors the server's
 * targeted manual-queue guard while keeping albums with off-page siblings eligible.
 */
export function isEmptyAlbumContainerGroup(
  group: Pick<
    ConvertibleWhatsAppGroup,
    "text" | "media" | "contentBundleId" | "messages"
  >,
): boolean {
  if (group.text.trim() || group.media.length > 0 || group.contentBundleId) {
    return false;
  }
  const messages = group.messages ?? [];
  if (messages.length === 0) return false;
  const hasServerAlbumMembership = messages.every(
    (message) => message.mediaGroupMemberCount !== undefined &&
      message.mediaGroupMemberCount !== null,
  );
  if (hasServerAlbumMembership) {
    return messages.length === 1 &&
      messages[0]?.mediaGroupMemberCount === 1 &&
      Boolean(messages[0]?.mediaGroupId) &&
      (messages[0]?.mediaGroupSource === "protocol_association" ||
        messages[0]?.mediaGroupSource === "provider_album_container") &&
      !messages[0]?.mediaAvailable;
  }
  // Older API deployments may omit membership counts during a staggered
  // rollout. Preserve the legacy provider-container guard until the server
  // returns this metadata.
  return messages.every(
    (message) =>
      !message.mediaAvailable &&
      (message.mediaGroupSource === "provider_album_container" ||
        message.messageType?.toLowerCase() === "albummessage"),
  );
}

/** Individual photos can be requested too; the worker decides whether vision is
 * enabled and whether a pending/failed file can be read. */
export function canConvertWhatsAppMessageGroup(group: ConvertibleWhatsAppGroup): boolean {
  if (isEmptyAlbumContainerGroup(group)) return false;
  const hasImage = group.media.some(({ item, message }) =>
    item.mediaType === "image" && !isExpiredMediaItem(item, message),
  ) || (group.messages ?? []).some((message) =>
    message.mediaAvailable &&
    !isExpiredMessageMediaFailure(message) &&
    ["image", "imagemessage"].includes(message.messageType?.toLowerCase() ?? ""),
  );
  const hasUsableAlbumMedia = Boolean(group.mediaGroupId) && (
    group.media.some(({ item, message }) => !isExpiredMediaItem(item, message)) ||
    (group.messages ?? []).some((message) =>
      message.mediaAvailable && !isExpiredMessageMediaFailure(message),
    )
  );
  const visibleAlbumMembers = (group.messages ?? []).filter((message) =>
    confirmedAlbumId(message) === group.mediaGroupId,
  ).length;
  const hasUnloadedAlbumSibling = Boolean(group.mediaGroupId) &&
    (group.messages ?? []).some((message) =>
      confirmedAlbumId(message) === group.mediaGroupId &&
      typeof message.mediaGroupMemberCount === "number" &&
      message.mediaGroupMemberCount > visibleAlbumMembers,
    );
  return Boolean(
    group.text.trim() || group.contentBundleId || hasImage || hasUsableAlbumMedia ||
    hasUnloadedAlbumSibling,
  );
}

/** Tells the merchant why «إضافة إلى مراجعة المنتجات» is unavailable. */
export function whatsAppGroupConversionBlocker(group: ConvertibleWhatsAppGroup): string | null {
  if (isEmptyAlbumContainerGroup(group)) {
    return "هذه حاوية ألبوم فارغة بدون نص أو صور مرفقة.";
  }
  return canConvertWhatsAppMessageGroup(group)
    ? null
    : "لا يوجد نص أو صورة قابلة للمراجعة في هذه الرسالة.";
}

/**
 * Returns true only for short text-only chat replies from another participant
 * (e.g. "بكم؟" / "متوفر؟") so wholesale/supplier offers with photos or detailed
 * product lists are never compacted.
 */
export function isShortTextInquiry(
  group: Pick<
    DisplayedWhatsAppMessageGroup,
    | "senderRole"
    | "media"
    | "mediaExpired"
    | "mediaPending"
    | "mediaFailed"
    | "postId"
    | "contentBundleId"
    | "mediaGroupId"
    | "associationSuggestions"
    | "text"
  >,
): boolean {
  if (group.senderRole !== "customer") return false;
  if (group.media.length > 0 || group.mediaExpired || group.mediaPending || group.mediaFailed) return false;
  if (group.postId || group.contentBundleId || group.mediaGroupId) return false;
  if (group.associationSuggestions.length > 0) return false;
  const trimmed = group.text.trim();
  return trimmed.length > 0 && trimmed.length <= 120;
}

const LINKED_POST_STATUS_AR: Record<string, string> = {
  draft: "مسودة",
  review: "قيد المراجعة",
  pending_review: "قيد المراجعة",
  approved: "معتمد",
  scheduled: "مجدول",
  published: "منشور",
  failed: "تعذر النشر",
  archived: "مؤرشف",
};

export function translateLinkedPostStatusAr(status?: string | null): string {
  if (!status) return "قيد المراجعة";
  return LINKED_POST_STATUS_AR[status.toLowerCase()] ?? status;
}

export function describeAssociationReasonAr(reason?: string | null): string {
  if (!reason) return "أُرسلت هاتان الرسالتان متتابعتين وقد تخصان المنتج نفسه.";
  switch (reason) {
    case "adjacent_same_sender":
    case "nearby_same_sender":
      return "أُرسلت الرسالتان من نفس المرسل خلال وقت قصير وقد تخصان المنتج نفسه.";
    case "reply_reference":
    case "WHATSAPP_REPLY_REFERENCE":
      return "هذه الرسالة ردّ مباشر على الرسالة المرشحة.";
    case "caption_without_media":
    case "text_after_media":
      return "وصف نصي قريب من صور أُرسلت قبل لحظات.";
    case "WHATSAPP_ALBUM_REFERENCE":
      return "تنتمي هذه الرسالة إلى ألبوم أُرسل مسبقًا ضمن عرض واحد.";
    case "WHATSAPP_UNAMBIGUOUS_PRODUCT_ALBUM":
      return "ألبوم صور يخص هذا المنتج مباشرةً (نفس المرسل وخلال وقت قصير دون منتجات متداخلة).";
    case "WHATSAPP_PRODUCT_NAME_REFERENCE":
      return "تذكر هذه الرسالة الاسم نفسه الموجود في الرسالة المرشحة.";
    case "WHATSAPP_PRODUCT_CONTINUATION":
      return "هذه الرسالة تكملة لعرض سابق من نفس المرسل (مثل السعر أو التفاصيل اللاحقة).";
    case "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR":
      return "هذه الصور أو الألبوم تأتي بعد رسالة المنتج ضمن التسلسل نفسه.";
    case "WHATSAPP_MEDIA_SEQUENCE_REQUIRES_REVIEW":
      return "صور متتابعة من نفس المرسل — قد تخص هذا العرض، لكنها تحتاج قرارك.";
    case "WHATSAPP_PRODUCT_NAME_REQUIRES_REVIEW":
      return "تشابه اسم المنتج يحتاج قرارك — لن تُربط تلقائيًا.";
    case "WHATSAPP_REPLY_REFERENCE_REQUIRES_REVIEW":
      return "هذا الرد يشير إلى الرسالة المرشحة، لكن يلزم تأكيد ارتباطهما بالمنتج نفسه.";
    case "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW":
      return "أرسل المرسل الرسالتين خلال وقت متقارب، لكن هذا وحده لا يكفي لربطهما.";
    case "WHATSAPP_VISION_MATCH_REQUIRES_REVIEW":
      return "الصورة تشبه هذا الإعلان من محتواها، لكن الدليل غير حاسم — أكّد الارتباط أو ارفضه.";
    default:
      return "قد ترتبط هذه الرسالة بالوسائط أو النص المجاور ضمن عرض واحد.";
  }
}

/** Replace stale cross-page membership after a decision; normal paging merges. */
export function mergeLoadedWhatsAppMessages(
  current: readonly WhatsAppMessage[],
  incoming: readonly WhatsAppMessage[],
  replace: boolean,
): WhatsAppMessage[] {
  const messagesById = new Map(
    (replace ? [] : current).map((message) => [message.id, message]),
  );
  for (const message of incoming) messagesById.set(message.id, message);
  return [...messagesById.values()];
}

export function groupWhatsAppMessages(
  messages: WhatsAppMessage[],
): DisplayedWhatsAppMessageGroup[] {
  const messagesById = new Map(messages.map((message) => [message.id, message]));
  const mediaByCandidateGroup = new Map<
    string,
    Array<{ message: WhatsAppMessage; item: WhatsAppMessageMedia }>
  >();
  for (const message of messages) {
    const confirmedAlbum =
      Boolean(message.mediaGroupId) &&
      (message.mediaGroupSource === "protocol_association" ||
        message.mediaGroupSource === "provider_album_container");
    const candidateGroupKey = confirmedAlbum
      ? `album:${message.mediaGroupId}`
      : `message:${message.id}`;
    const media = mediaByCandidateGroup.get(candidateGroupKey) ?? [];
    media.push(...message.media.map((item) => ({ message, item })));
    mediaByCandidateGroup.set(candidateGroupKey, media);
  }

  const suggestionsByTargetMessage = new Map<
    string,
    Map<string, NonNullable<WhatsAppMessage["associationSuggestions"]>[number]>
  >();
  for (const message of messages) {
    for (const suggestion of message.associationSuggestions ?? []) {
      if (suggestion.decision) continue;
      const targetMessageId = messagesById.has(suggestion.sourceMessageId)
        ? suggestion.sourceMessageId
        : messagesById.has(suggestion.candidateMessageId)
          ? suggestion.candidateMessageId
          : message.id;
      const targetSuggestions =
        suggestionsByTargetMessage.get(targetMessageId) ?? new Map();
      targetSuggestions.set(
        `${suggestion.sourceMessageId}:${suggestion.candidateGroupKey}`,
        suggestion,
      );
      suggestionsByTargetMessage.set(targetMessageId, targetSuggestions);
    }
  }
  const displayMessages = messages.map((message) => ({
    ...message,
    associationSuggestions: [
      ...(suggestionsByTargetMessage.get(message.id)?.values() ?? []),
    ],
  }));

  // The server resolves album siblings and merchant decisions across pages.
  // Inferring a bundle from a neighbouring row here can undo a rejection or
  // choose one of two conflicting bundle identities arbitrarily.
  const grouped = new Map<string, {
    key: string;
    messages: WhatsAppMessage[];
    media: Array<{ message: WhatsAppMessage; item: WhatsAppMessageMedia }>;
  }>();
  for (const message of displayMessages) {
    const confirmedAlbum =
      Boolean(message.mediaGroupId) &&
      (message.mediaGroupSource === "protocol_association" ||
        message.mediaGroupSource === "provider_album_container");
    const key = message.contentBundleId ??
      (confirmedAlbum ? message.mediaGroupId! : message.id);
    const group = grouped.get(key) ?? { key, messages: [], media: [] };
    group.messages.push(message);
    group.media.push(...message.media.map((item) => ({ message, item })));
    group.media.push(
      ...(message.contentBundleMedia ?? []).map((item) => ({ message, item })),
    );
    grouped.set(key, group);
  }

  return [...grouped.values()].map((group): DisplayedWhatsAppMessageGroup => {
    const chronologicalMessages = [...group.messages].sort(compareWhatsAppMessages);
    group.media = sortWhatsAppMediaEntries(group.media);
    group.media = [...new Map(
      group.media.map((entry, index) => [
        entry.item.id ? `media:${entry.item.id}` : `entry:${index}`,
        entry,
      ]),
    ).values()];
    const text = [...new Set(chronologicalMessages.flatMap((message) =>
      [message.textBody, message.caption]
        .filter((value): value is string => Boolean(value?.trim()))
        .map((value) => value.trim()),
    ))].join("\n");
    const expectedCount = Math.max(
      0,
      ...group.messages.map((message) =>
        message.mediaGroupSource === "protocol_association" ||
        message.mediaGroupSource === "provider_album_container"
          ? message.mediaGroupExpectedCount ?? 0
          : 0,
      ),
    );
    const failedEntriesByMessage = new Map<string, number>();
    for (const { item, message } of group.media) {
      if (item.downloadStatus !== "failed") continue;
      failedEntriesByMessage.set(
        message.id,
        (failedEntriesByMessage.get(message.id) ?? 0) + 1,
      );
    }
    const expiredEntries = group.media.filter(({ item, message }) =>
      isExpiredMediaItem(item, message),
    );
    const expiredMessageFallbacks = group.messages.filter((message) =>
      message.mediaDownloadStatus === "failed" &&
      (failedEntriesByMessage.get(message.id) ?? 0) === 0 &&
      isExpiredMessageMediaFailure(message),
    );
    const expiredMediaCount = expiredEntries.length + expiredMessageFallbacks.length;
    const mediaExpired = expiredMediaCount > 0;
    const mediaFailed = group.media.some(({ item, message }) =>
      item.downloadStatus === "failed" && !isExpiredMediaItem(item, message),
    ) || group.messages.some((message) =>
      message.mediaDownloadStatus === "failed" &&
      (failedEntriesByMessage.get(message.id) ?? 0) === 0 &&
      !isExpiredMessageMediaFailure(message),
    );
    const mediaPending = group.media.some(({ item }) => item.downloadStatus === "pending") ||
      group.messages.some((message) => {
        if (!message.mediaAvailable || message.mediaDownloadStatus === "failed") return false;
        if (message.mediaDownloadStatus === "pending") return true;
        const itemRows = message.media ?? [];
        return !itemRows.some((item) => item.downloadStatus === "stored") &&
          !itemRows.some((item) => item.downloadStatus === "pending") &&
          !itemRows.some((item) => item.downloadStatus === "failed");
      });
    const postId = group.messages.find((message) => message.linkedPostId)?.linkedPostId ?? null;
    const first = group.messages[0];
    const earliestTimestampedMessage = chronologicalMessages.find((message) =>
      Number.isFinite(messageTimestampValue(message)),
    );
    const messageTimestamp = earliestTimestampedMessage
      ? Number.isFinite(timestampValue(earliestTimestampedMessage.messageTimestamp))
        ? earliestTimestampedMessage.messageTimestamp ?? null
        : earliestTimestampedMessage.createdAt ?? null
      : null;
    const suggestions = new Map<
      string,
      NonNullable<WhatsAppMessage["associationSuggestions"]>[number]
    >();
    const groupMessageIds = new Set(group.messages.map((message) => message.id));
    const confirmedAlbumIds = new Set(
      group.messages.flatMap((message) =>
        message.mediaGroupId &&
        (message.mediaGroupSource === "protocol_association" ||
          message.mediaGroupSource === "provider_album_container")
          ? [message.mediaGroupId]
          : [],
      ),
    );
    for (const message of group.messages) {
      for (const suggestion of message.associationSuggestions ?? []) {
        if (
          suggestion.decision ||
          suggestion.sourceMessageId === suggestion.candidateMessageId
        ) continue;
        suggestions.set(
          `${suggestion.sourceMessageId}:${suggestion.candidateGroupKey}`,
          suggestion,
        );
      }
    }
    const acceptedContentAssociations = new Map<
      string,
      NonNullable<WhatsAppMessage["acceptedContentAssociations"]>[number]
    >();
    for (const message of group.messages) {
      for (const association of message.acceptedContentAssociations ?? []) {
        const pair = [association.firstMessageId, association.secondMessageId]
          .sort()
          .join("\u0000");
        acceptedContentAssociations.set(pair, association);
      }
    }
    const seenDisplaySuggestionKeys = new Set<string>();
    const displayedSuggestions = [...suggestions.values()].flatMap((suggestion) => {
      const sourceIsDisplayed = groupMessageIds.has(suggestion.sourceMessageId);
      const candidateIsDisplayed = groupMessageIds.has(suggestion.candidateMessageId) ||
        Boolean(
          suggestion.candidateMediaGroupId &&
          confirmedAlbumIds.has(suggestion.candidateMediaGroupId),
        );
      // If both endpoints already render inside this same card, the proposed
      // link is self-referential from the merchant's point of view.
      if (sourceIsDisplayed && candidateIsDisplayed) return [];

      // The API attaches a cross-page proposal to whichever endpoint is loaded.
      // When that endpoint is the candidate, preview the off-page source instead
      // of repeating the current card's own text or media as its "candidate".
      const previewSide: "source" | "candidate" =
        candidateIsDisplayed && !sourceIsDisplayed ? "source" : "candidate";
      // When multiple photos inside the same card are matched to the same
      // external source offer, render that external proposal once per card.
      const dedupKey = previewSide === "source"
        ? `source:${suggestion.sourceMessageId}`
        : `candidate:${suggestion.candidateGroupKey}`;
      if (seenDisplaySuggestionKeys.has(dedupKey)) return [];
      seenDisplaySuggestionKeys.add(dedupKey);
      const candidateMedia =
        mediaByCandidateGroup.get(suggestion.candidateGroupKey) ?? [];
      return [{
        ...suggestion,
        candidateMedia,
        previewSide,
        previewText: previewSide === "source"
          ? suggestion.sourceText ?? null
          : suggestion.candidateText,
        previewMedia: previewSide === "source" ? [] : candidateMedia,
      }];
    });

    return {
      ...group,
      associationSuggestions: displayedSuggestions,
      acceptedContentAssociations: [...acceptedContentAssociations.values()],
      mediaGroupId: group.messages.find((message) =>
        (message.mediaGroupSource === "protocol_association" ||
          message.mediaGroupSource === "provider_album_container") &&
        message.mediaGroupId,
      )?.mediaGroupId ?? null,
      contentBundleId:
        group.messages.find((message) => message.contentBundleId)?.contentBundleId ?? null,
      text,
      expectedCount,
      expiredMediaCount,
      mediaExpired,
      mediaFailed,
      mediaPending,
      postId,
      postStatus: group.messages.find((message) => message.linkedPostStatus)?.linkedPostStatus ?? null,
      senderName: first.senderName || first.senderId || "مستخدم واتساب",
      senderRole: group.messages.some(
        (message) => message.fromMe === true,
      )
        ? "merchant"
        : group.messages.some((message) => message.senderId)
          ? "customer"
          : "unknown",
      messageTimestamp,
    };
  }).filter(
    (group) =>
      !(
        isEmptyAlbumContainerGroup(group) &&
        !group.postId &&
        group.associationSuggestions.length === 0
      ),
  );
}
