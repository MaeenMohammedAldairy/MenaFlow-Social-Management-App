import type {
  WhatsAppMessage,
  WhatsAppMessageMedia,
} from "@workspace/api-client-react";

// Kept in sync with `whatsapp-media-failure-copy.ts` and the server policy by
// the drift tests; a local copy avoids pulling a runtime import into this
// pure grouping module (its unit tests run directly under Node).
const MEDIA_UPSTREAM_EXPIRED_REASON = "WHATSAPP_MEDIA_EXPIRED_UPSTREAM";
const MEDIA_UPSTREAM_EXPIRY_AGE_MS = 21 * 24 * 60 * 60 * 1000;

function isExpiredMediaItem(item: WhatsAppMessageMedia, message: WhatsAppMessage): boolean {
  if (item.downloadStatus !== "failed") return false;
  if (item.failureReason === MEDIA_UPSTREAM_EXPIRED_REASON) return true;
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

export type DisplayedWhatsAppAssociationSuggestion =
  NonNullable<WhatsAppMessage["associationSuggestions"]>[number] & {
    candidateMedia: Array<{ message: WhatsAppMessage; item: WhatsAppMessageMedia }>;
  };

export function canConvertWhatsAppMessageGroup(
  group: Pick<
    DisplayedWhatsAppMessageGroup,
    | "text"
    | "media"
    | "expectedCount"
    | "expiredMediaCount"
    | "mediaPending"
    | "mediaFailed"
  >,
): boolean {
  const storedCount = group.media.filter(
    ({ item }) => item.downloadStatus === "stored",
  ).length;
  return Boolean(
    group.text.trim() &&
      storedCount > 0 &&
      storedCount + group.expiredMediaCount === group.media.length &&
      group.expectedCount - group.expiredMediaCount <= storedCount &&
      !group.mediaPending &&
      !group.mediaFailed,
  );
}

/** Tells the merchant why «إضافة إلى مراجعة المنتجات» is unavailable. */
export function whatsAppGroupConversionBlocker(
  group: Pick<
    DisplayedWhatsAppMessageGroup,
    | "text"
    | "media"
    | "expectedCount"
    | "expiredMediaCount"
    | "mediaPending"
    | "mediaFailed"
  >,
): string | null {
  if (!group.text.trim()) {
    return "لا يوجد نص أو وصف في هذه الرسالة؛ أضف وصف المنتج قبل إرساله للمراجعة.";
  }
  if (group.mediaFailed) {
    return "تعذّر تنزيل بعض الوسائط؛ أعد محاولة التنزيل قبل الإرسال للمراجعة.";
  }
  if (group.mediaPending) {
    return "بعض الوسائط لا تزال قيد التنزيل؛ انتظر اكتمالها ثم أرسل الرسالة للمراجعة.";
  }
  const storedCount = group.media.filter(
    ({ item }) => item.downloadStatus === "stored",
  ).length;
  if (!storedCount) {
    return group.expiredMediaCount
      ? "انتهت صلاحية جميع وسائط هذه الرسالة لدى واتساب؛ أعد إرسالها قبل المراجعة."
      : "لا توجد وسائط محفوظة لهذه الرسالة؛ لا يمكن استخراج منتج منها.";
  }
  if (group.expectedCount - group.expiredMediaCount > storedCount) {
    return "بعض وسائط الرسالة غير محفوظة؛ أكمل تنزيلها قبل الإرسال للمراجعة.";
  }
  return null;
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

  return [...grouped.values()].map((group) => {
    group.media.sort((left, right) =>
      (left.message.mediaGroupIndex ?? Number.MAX_SAFE_INTEGER) -
        (right.message.mediaGroupIndex ?? Number.MAX_SAFE_INTEGER) ||
      new Date(left.message.messageTimestamp ?? left.message.createdAt ?? 0).getTime() -
        new Date(right.message.messageTimestamp ?? right.message.createdAt ?? 0).getTime() ||
      (left.item.mediaIndex ?? 0) - (right.item.mediaIndex ?? 0),
    );
    group.media = [...new Map(
      group.media.map((entry, index) => [
        entry.item.id ? `media:${entry.item.id}` : `entry:${index}`,
        entry,
      ]),
    ).values()];
    const text = [...new Set(group.messages.flatMap((message) =>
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
    const expiredEntries = group.media.filter(({ item, message }) =>
      isExpiredMediaItem(item, message),
    );
    const expiredMediaCount = expiredEntries.length;
    const messagesWithExpiredMedia = new Set(
      expiredEntries.map(({ message }) => message.id),
    );
    const mediaExpired = expiredMediaCount > 0;
    const mediaFailed = group.media.some(({ item, message }) =>
      item.downloadStatus === "failed" && !isExpiredMediaItem(item, message),
    ) || group.messages.some((message) =>
      message.mediaDownloadStatus === "failed" &&
      !messagesWithExpiredMedia.has(message.id),
    );
    const mediaPending = group.messages.some((message) =>
      message.mediaAvailable &&
      message.mediaDownloadStatus !== "failed" &&
      (message.mediaDownloadStatus === "pending" ||
        !message.media.some((item) => item.downloadStatus === "stored")),
    );
    const postId = group.messages.find((message) => message.linkedPostId)?.linkedPostId ?? null;
    const first = group.messages[0];
    const suggestions = new Map<
      string,
      NonNullable<WhatsAppMessage["associationSuggestions"]>[number]
    >();
    for (const message of group.messages) {
      for (const suggestion of message.associationSuggestions ?? []) {
        if (suggestion.decision) continue;
        suggestions.set(
          `${suggestion.sourceMessageId}:${suggestion.candidateGroupKey}`,
          suggestion,
        );
      }
    }

    return {
      ...group,
      associationSuggestions: [...suggestions.values()].map((suggestion) => ({
        ...suggestion,
        candidateMedia: mediaByCandidateGroup.get(suggestion.candidateGroupKey) ?? [],
      })),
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
        (message) => (message as { fromMe?: boolean }).fromMe === true,
      )
        ? "merchant"
        : group.messages.some((message) => message.senderId)
          ? "customer"
          : "unknown",
      messageTimestamp: group.messages
        .map((message) => message.messageTimestamp)
        .filter((value): value is string => Boolean(value))
        .sort()[0] ?? null,
    };
  });
}
