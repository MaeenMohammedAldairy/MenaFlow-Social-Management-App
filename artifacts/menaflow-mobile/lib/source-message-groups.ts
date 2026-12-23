import type {
  WhatsAppMessage,
  WhatsAppMessageMedia,
} from "@workspace/api-client-react";
import { describeWhatsAppAssociationReasonDetailAr } from "./whatsapp-link-review-copy.ts";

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

function albumGroupKey(albumId: string): string {
  return albumId.startsWith("album:") ? albumId : `album:${albumId}`;
}

function normalizeCandidateGroupKey(key: string): string {
  return key.startsWith("album:album:") ? key.slice("album:".length) : key;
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
    const key = albumId ? albumGroupKey(albumId) : `message:${entry.message.id}`;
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
  /** Server content identity shared by this card's messages, when unambiguous. */
  contentKey: string | null;
  /** How many times this content was posted (1 = posted once). */
  occurrenceCount: number;
  /** Later re-posts folded into this card, for the expanded list. */
  occurrences: Array<{ key: string; messageTimestamp: string | null }>;
  messages: WhatsAppMessage[];
  media: Array<{ message: WhatsAppMessage; item: WhatsAppMessageMedia }>;
  associationSuggestions: DisplayedWhatsAppAssociationSuggestion[];
  acceptedContentAssociations: NonNullable<WhatsAppMessage["acceptedContentAssociations"]>;
  mediaGroupId: string | null;
  contentBundleId: string | null;
  detachedFromBundleId: string | null;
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
  // A short caption or price is not necessarily a conversation. Prefer leaving
  // unknown text expanded to hiding an offer. This never changes eligibility.
  if (!trimmed || trimmed.length > 120 || /[\n\r\p{N}]/u.test(trimmed)) return false;
  return /[؟?]$/.test(trimmed) ||
    /^(?:بكم|كم السعر|كم سعره|هل متوفر|كيف اطلب|وين الموقع)(?:\s|$)/.test(trimmed) ||
    /^(?:متوفر[ةه]?|صباح (?:الخير|النور)|مساء (?:الخير|النور)|السلام عليكم(?: ورحمة الله وبركاته)?|وعليكم السلام|مرحبا|شكرا|شكرًا|تمام|تم|تم الحجز|تم الاستلام|نعم|لا)[!.،\s]*$/.test(trimmed);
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
  return describeWhatsAppAssociationReasonDetailAr(reason);
}

/** Resolve the actual WhatsApp message owning a displayed media item (even for
 * off-page `contentBundleMedia` entries attached to a bundle anchor message). */
export function resolveWhatsAppMediaOwnerMessageId(entry: {
  message: WhatsAppMessage;
  item: WhatsAppMessageMedia;
}): string {
  return entry.item.messageId ?? entry.message.id;
}

/** A bundle mutation moves whole messages, not individual attachment IDs. */
export function groupBundleMediaByOwner(entries: DisplayedWhatsAppMessageGroup["media"]) {
  const owners = new Map<string, { messageId: string; files: WhatsAppMessageMedia[] }>();
  for (const entry of entries) {
    const messageId = resolveWhatsAppMediaOwnerMessageId(entry);
    const owner = owners.get(messageId) ?? { messageId, files: [] };
    owner.files.push(entry.item);
    owners.set(messageId, owner);
  }
  return [...owners.values()];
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
    const albumId = confirmedAlbumId(message);
    const candidateGroupKey = albumId
      ? albumGroupKey(albumId)
      : `message:${message.id}`;
    const media = mediaByCandidateGroup.get(candidateGroupKey) ?? [];
    media.push(...message.media.map((item) => ({ message, item })));
    mediaByCandidateGroup.set(candidateGroupKey, media);
  }

  // Route each undecided suggestion to a single loaded message and collapse
  // mirrored undirected pairs across visible cards before grouping.
  const seenUndirectedSuggestionPairs = new Set<string>();
  const suggestionsByTargetMessage = new Map<
    string,
    NonNullable<WhatsAppMessage["associationSuggestions"]>[number][]
  >();
  for (const message of messages) {
    for (const suggestion of message.associationSuggestions ?? []) {
      if (
        suggestion.decision ||
        suggestion.sourceMessageId === suggestion.candidateMessageId
      ) continue;
      const sourceMsg = messagesById.get(suggestion.sourceMessageId);
      const sourceAlbumId = sourceMsg ? confirmedAlbumId(sourceMsg) : null;
      const sourceGroupKey = sourceAlbumId
        ? albumGroupKey(sourceAlbumId)
        : `message:${suggestion.sourceMessageId}`;
      const normalizedCandKey = normalizeCandidateGroupKey(
        suggestion.candidateGroupKey,
      );
      const undirectedGroupPair =
        sourceGroupKey <= normalizedCandKey
          ? `${sourceGroupKey}\u0000${normalizedCandKey}`
          : `${normalizedCandKey}\u0000${sourceGroupKey}`;
      if (seenUndirectedSuggestionPairs.has(undirectedGroupPair)) continue;
      seenUndirectedSuggestionPairs.add(undirectedGroupPair);
      const targetMessageId = messagesById.has(suggestion.sourceMessageId)
        ? suggestion.sourceMessageId
        : messagesById.has(suggestion.candidateMessageId)
          ? suggestion.candidateMessageId
          : message.id;
      const targetSuggestions =
        suggestionsByTargetMessage.get(targetMessageId) ?? [];
      targetSuggestions.push(suggestion);
      suggestionsByTargetMessage.set(targetMessageId, targetSuggestions);
    }
  }
  const displayMessages = messages.map((message) => ({
    ...message,
    associationSuggestions: suggestionsByTargetMessage.get(message.id) ?? [],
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
    const albumId = confirmedAlbumId(message);
    const key = message.contentBundleId ?? (albumId ?? message.id);
    const group = grouped.get(key) ?? { key, messages: [], media: [] };
    group.messages.push(message);
    group.media.push(...message.media.map((item) => ({ message, item })));
    group.media.push(
      ...(message.contentBundleMedia ?? []).map((item) => ({ message, item })),
    );
    grouped.set(key, group);
  }

  // Content-occurrence display grouping (strict plan Phase 4): re-posted
  // offers — groups whose messages carry the same server contentKey set —
  // render as ONE card anchored on the earliest occurrence. The anchor
  // keeps its own messages and media; later occurrences contribute only
  // their timestamps to the expanded "posted N times" list. (The server
  // already suppresses their competing suggestions — Phase 2 — so nothing
  // actionable is hidden.) Equality of the whole key set is required: an
  // album re-posted with one photo changed is different content and stays
  // its own card.
  const rawGroups = [...grouped.values()].map((group) => {
    const keys = new Set(
      group.messages
        .map((message) => message.contentKey)
        .filter((value): value is string => Boolean(value)),
    );
    const earliest = [...group.messages].sort(compareWhatsAppMessages)[0];
    return {
      group,
      keySet: [...keys].sort().join("\u0000"),
      contentKey: keys.size === 1 ? [...keys][0] : null,
      earliestTime: earliest
        ? messageTimestampValue(earliest)
        : Number.POSITIVE_INFINITY,
      earliestTimestamp:
        earliest?.messageTimestamp ?? earliest?.createdAt ?? null,
    };
  });
  const byKeySet = new Map<string, typeof rawGroups>();
  for (const item of rawGroups) {
    if (!item.keySet) continue;
    const list = byKeySet.get(item.keySet) ?? [];
    list.push(item);
    byKeySet.set(item.keySet, list);
  }
  const mergedAwayGroupKeys = new Set<string>();
  const occurrenceMetaByGroupKey = new Map<
    string,
    {
      occurrenceCount: number;
      occurrences: Array<{ key: string; messageTimestamp: string | null }>;
      contentKey: string | null;
    }
  >();
  for (const list of byKeySet.values()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort(
      (a, b) =>
        a.earliestTime - b.earliestTime ||
        a.group.key.localeCompare(b.group.key),
    );
    const [anchor, ...extras] = sorted;
    for (const extra of extras) mergedAwayGroupKeys.add(extra.group.key);
    occurrenceMetaByGroupKey.set(anchor.group.key, {
      occurrenceCount: sorted.length,
      occurrences: extras.map((extra) => ({
        key: extra.group.key,
        messageTimestamp: extra.earliestTimestamp,
      })),
      contentKey: anchor.contentKey,
    });
  }

  return rawGroups
    .filter((item) => !mergedAwayGroupKeys.has(item.group.key))
    .map((item): DisplayedWhatsAppMessageGroup => {
    const group = item.group;
    const occurrenceMeta = occurrenceMetaByGroupKey.get(group.key);
    const chronologicalMessages = [...group.messages].sort(compareWhatsAppMessages);
    group.media = sortWhatsAppMediaEntries(group.media);
    group.media = [...new Map(
      group.media.map((entry, index) => [
        entry.item.id ? `media:${entry.item.id}` : `entry:${index}`,
        entry,
      ]),
    ).values()];
    const cover = group.messages[0]?.bundleCoverMediaId;
    if (cover) group.media.sort((a,b)=>Number(b.item.id===cover)-Number(a.item.id===cover));
    const primary = group.messages[0]?.bundlePrimaryAdId;
    const displayOrder = primary ? [...chronologicalMessages].sort((a,b)=>Number(b.id===primary)-Number(a.id===primary)) : chronologicalMessages;
    const text = [...new Set(displayOrder.flatMap((message) =>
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
    const groupMessageIds = new Set(group.messages.map((message) => message.id));
    const confirmedAlbumIds = new Set(
      group.messages.flatMap((message) => {
        const albumId = confirmedAlbumId(message);
        return albumId ? [albumId] : [];
      }),
    );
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
    const displayedSuggestions = group.messages.flatMap((message) =>
      message.associationSuggestions ?? [],
    ).flatMap((suggestion) => {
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
      const normalizedCandKey = normalizeCandidateGroupKey(
        suggestion.candidateGroupKey,
      );
      const dedupKey = previewSide === "source"
        ? `source:${suggestion.sourceMessageId}`
        : `candidate:${normalizedCandKey}`;
      if (seenDisplaySuggestionKeys.has(dedupKey)) return [];
      seenDisplaySuggestionKeys.add(dedupKey);
      const candidateMedia =
        mediaByCandidateGroup.get(normalizedCandKey) ?? [];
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
      contentKey: occurrenceMeta?.contentKey ?? item.contentKey,
      occurrenceCount: occurrenceMeta?.occurrenceCount ?? 1,
      occurrences: occurrenceMeta?.occurrences ?? [],
      associationSuggestions: displayedSuggestions,
      acceptedContentAssociations: [...acceptedContentAssociations.values()],
      mediaGroupId:
        group.messages.map(confirmedAlbumId).find((albumId): albumId is string => albumId !== null) ?? null,
      contentBundleId:
        group.messages.find((message) => message.contentBundleId)?.contentBundleId ?? null,
      detachedFromBundleId:
        group.messages.find((message) => message.contentBundleId)
          ? null
          : group.messages.find((message) => message.detachedFromBundleId)
              ?.detachedFromBundleId ?? null,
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

export type SavedAssociationEndpoint = {
  messageId: string;
  groupKey: string;
  text: string | null;
  hasMedia: boolean;
  timestamp: string | null;
  albumId: string | null;
  albumPhotoCount: number;
  mediaItems: WhatsAppMessageMedia[];
  isEmptyAlbumContainer: boolean;
  photoOrdinal: number | null;
};

export type DisplayedSavedWhatsAppAssociation = {
  key: string;
  pairs: Array<{ firstMessageId: string; secondMessageId: string }>;
  primary: SavedAssociationEndpoint;
  secondary: SavedAssociationEndpoint;
};

function isStoredVisualMedia(item: WhatsAppMessageMedia): boolean {
  return (
    item.downloadStatus === "stored" &&
    Boolean(item.thumbnailUrl || item.url) &&
    (item.mediaType === "image" || item.mediaType === "video")
  );
}

function dedupeMediaItems(
  items: readonly WhatsAppMessageMedia[],
): WhatsAppMessageMedia[] {
  const seen = new Set<string>();
  const result: WhatsAppMessageMedia[] = [];
  for (const item of items) {
    const key = item.id || item.thumbnailUrl || item.url || "";
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

/**
 * Normalize raw accepted pairwise edges for card display:
 * - Always orient text -> media instead of lexicographical UUID order.
 * - Collapse redundant legacy edges between the same anchor and members of
 *   the same confirmed WhatsApp album (including empty `albumMessage` container
 *   rows) into one row whose `pairs` carries every underlying edge for undo.
 * - Attach stored thumbnails and 1-based ordinals for multi-photo loose links.
 */
export function groupSavedWhatsAppAssociations(
  group: Pick<
    DisplayedWhatsAppMessageGroup,
    "messages" | "media" | "acceptedContentAssociations"
  >,
): DisplayedSavedWhatsAppAssociation[] {
  if (group.acceptedContentAssociations.length === 0) return [];
  const messagesById = new Map(
    group.messages.map((message) => [message.id, message]),
  );
  const mediaByMessageId = new Map<string, WhatsAppMessageMedia[]>();
  const mediaByAlbumId = new Map<string, WhatsAppMessageMedia[]>();
  const albumMessageCountById = new Map<string, number>();
  const albumExpectedCountById = new Map<string, number>();
  const albumEarliestTimestampById = new Map<string, string>();

  for (const message of group.messages) {
    const albumId = confirmedAlbumId(message);
    if (!albumId) continue;
    const isContainer =
      !message.mediaAvailable &&
      !message.textBody?.trim() &&
      !message.caption?.trim() &&
      (message.messageType?.toLowerCase() === "albummessage" ||
        message.mediaGroupSource === "provider_album_container");
    if (!isContainer) {
      albumMessageCountById.set(
        albumId,
        (albumMessageCountById.get(albumId) ?? 0) + 1,
      );
    }
    if (
      typeof message.mediaGroupExpectedCount === "number" &&
      message.mediaGroupExpectedCount > 0
    ) {
      albumExpectedCountById.set(
        albumId,
        Math.max(
          albumExpectedCountById.get(albumId) ?? 0,
          message.mediaGroupExpectedCount,
        ),
      );
    }
    const ts = message.messageTimestamp ?? message.createdAt ?? null;
    if (ts) {
      const current = albumEarliestTimestampById.get(albumId);
      if (
        !current ||
        compareTimestampValues(timestampValue(ts), timestampValue(current)) < 0
      ) {
        albumEarliestTimestampById.set(albumId, ts);
      }
    }
  }

  for (const entry of group.media) {
    if (!isStoredVisualMedia(entry.item)) continue;
    const ownerId = resolveWhatsAppMediaOwnerMessageId(entry);
    const list = mediaByMessageId.get(ownerId) ?? [];
    list.push(entry.item);
    mediaByMessageId.set(ownerId, list);
    const ownerMsg = messagesById.get(ownerId) ?? entry.message;
    const albumId = confirmedAlbumId(ownerMsg);
    if (albumId) {
      const albList = mediaByAlbumId.get(albumId) ?? [];
      albList.push(entry.item);
      mediaByAlbumId.set(albumId, albList);
    }
  }

  const buildEndpoint = (
    messageId: string,
    rawText: string | null,
    rawHasMedia: boolean,
    rawTimestamp: string | null,
  ): SavedAssociationEndpoint => {
    const msg = messagesById.get(messageId);
    const albumId = msg ? confirmedAlbumId(msg) : null;
    const trimmedText = rawText?.trim() || null;
    const mediaItems = dedupeMediaItems(
      albumId
        ? (mediaByAlbumId.get(albumId) ?? [])
        : (mediaByMessageId.get(messageId) ?? []),
    );
    const albumPhotoCount = albumId
      ? Math.max(
          mediaItems.length,
          albumMessageCountById.get(albumId) ?? 0,
          albumExpectedCountById.get(albumId) ?? 0,
        )
      : 0;
    const isEmptyAlbumContainer = Boolean(
      !trimmedText &&
        !rawHasMedia &&
        mediaItems.length === 0 &&
        (msg?.messageType?.toLowerCase() === "albummessage" ||
          msg?.mediaGroupSource === "provider_album_container"),
    );
    return {
      messageId,
      groupKey: albumId ? albumGroupKey(albumId) : `message:${messageId}`,
      text: trimmedText,
      hasMedia: rawHasMedia || mediaItems.length > 0 || albumPhotoCount > 0,
      timestamp:
        (albumId ? albumEarliestTimestampById.get(albumId) : null) ??
        rawTimestamp,
      albumId,
      albumPhotoCount,
      mediaItems,
      isEmptyAlbumContainer,
      photoOrdinal: null,
    };
  };

  const mergedByKey = new Map<string, DisplayedSavedWhatsAppAssociation>();
  for (const association of group.acceptedContentAssociations) {
    const first = buildEndpoint(
      association.firstMessageId,
      association.firstText,
      association.firstHasMedia,
      association.firstTimestamp,
    );
    const second = buildEndpoint(
      association.secondMessageId,
      association.secondText,
      association.secondHasMedia,
      association.secondTimestamp,
    );
    // Orient text -> media consistently; otherwise chronological -> stable key.
    const firstHasText = Boolean(first.text);
    const secondHasText = Boolean(second.text);
    let primary = first;
    let secondary = second;
    if (!firstHasText && secondHasText) {
      primary = second;
      secondary = first;
    } else if (firstHasText === secondHasText) {
      const timeCmp = compareTimestampValues(
        timestampValue(first.timestamp),
        timestampValue(second.timestamp),
      );
      if (timeCmp > 0 || (timeCmp === 0 && first.groupKey > second.groupKey)) {
        primary = second;
        secondary = first;
      }
    }

    // Skip degenerate intra-album edges if any legacy row connects two members
    // of the exact same confirmed album.
    const undirectedKey =
      primary.groupKey <= secondary.groupKey
        ? `${primary.groupKey}\u0000${secondary.groupKey}`
        : `${secondary.groupKey}\u0000${primary.groupKey}`;
    const rawPair = {
      firstMessageId: association.firstMessageId,
      secondMessageId: association.secondMessageId,
    };
    const existing = mergedByKey.get(undirectedKey);
    if (!existing) {
      mergedByKey.set(undirectedKey, {
        key: undirectedKey,
        pairs: [rawPair],
        primary,
        secondary,
      });
      continue;
    }
    const pairAlreadyAdded = existing.pairs.some(
      (p) =>
        (p.firstMessageId === rawPair.firstMessageId &&
          p.secondMessageId === rawPair.secondMessageId) ||
        (p.firstMessageId === rawPair.secondMessageId &&
          p.secondMessageId === rawPair.firstMessageId),
    );
    if (!pairAlreadyAdded) {
      existing.pairs.push(rawPair);
    }
    // Prefer a real non-container representative with text/media when merging
    // an empty `albumMessage` edge with real album photo edges.
    const mergeEndpoint = (
      curr: SavedAssociationEndpoint,
      incoming: SavedAssociationEndpoint,
    ): SavedAssociationEndpoint => ({
      ...curr,
      messageId:
        curr.isEmptyAlbumContainer && !incoming.isEmptyAlbumContainer
          ? incoming.messageId
          : curr.messageId,
      text: curr.text ?? incoming.text,
      hasMedia: curr.hasMedia || incoming.hasMedia,
      albumPhotoCount: Math.max(curr.albumPhotoCount, incoming.albumPhotoCount),
      mediaItems: dedupeMediaItems([...curr.mediaItems, ...incoming.mediaItems]),
      isEmptyAlbumContainer:
        curr.isEmptyAlbumContainer && incoming.isEmptyAlbumContainer,
      timestamp:
        compareTimestampValues(
          timestampValue(incoming.timestamp),
          timestampValue(curr.timestamp),
        ) < 0
          ? incoming.timestamp
          : curr.timestamp,
    });
    if (existing.primary.groupKey === primary.groupKey) {
      existing.primary = mergeEndpoint(existing.primary, primary);
      existing.secondary = mergeEndpoint(existing.secondary, secondary);
    } else {
      existing.primary = mergeEndpoint(existing.primary, secondary);
      existing.secondary = mergeEndpoint(existing.secondary, primary);
    }
  }

  const results = [...mergedByKey.values()].sort(
    (left, right) =>
      compareTimestampValues(
        timestampValue(left.secondary.timestamp),
        timestampValue(right.secondary.timestamp),
      ) || left.key.localeCompare(right.key),
  );

  // Number loose (non-album) media-only secondary rows when >= 2 appear on the
  // same card so rows with identical relative timestamps remain distinguishable.
  const looseMediaRows = results.filter(
    (item) =>
      !item.secondary.text &&
      !item.secondary.albumId &&
      item.secondary.hasMedia,
  );
  if (looseMediaRows.length >= 2) {
    looseMediaRows.forEach((item, index) => {
      item.secondary = { ...item.secondary, photoOrdinal: index + 1 };
    });
  }

  return results;
}

// Promote only a single, self-contained price line. Never infer an amount
// from phone numbers or separate several offers from their descriptions.
export function splitWhatsAppPriceLine(text: string) {
  const lines = text.split(/\r?\n/);
  const prices = lines.filter((line) => /^\s*\*?(?:ال)?سعر(?=\s|:)/.test(line));
  const priceLine = prices[0]?.trim();
  if (prices.length !== 1 || !priceLine || priceLine.length > 64) {
    return { priceLine: null, description: text };
  }
  // Normalize only for matching; render the original digits and currency.
  const amount = priceLine
    .replace(/\*/g, "")
    .replace(/^(?:ال)?سعر\s*:?/, "")
    .trim()
    .replace(/[٠-٩۰-۹]/g, "0");
  if (
    !/^[$€£]?\s*\d+(?:[.,٬٫،]\d+)*(?:\s*(?:ريال(?: يمني| سعودي)?|دولار|ر\.ي|ر\.س|درهم|جنيه|USD|YER|SAR|[$€£]))?$/i.test(amount)
  ) {
    return { priceLine: null, description: text };
  }
  return {
    priceLine,
    description: lines.filter((line) => line !== prices[0]).join("\n").trim(),
  };
}
