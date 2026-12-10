import { asRecord } from "./value-utils.ts";

function normalizeText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function nestedMessageWrappers(current: Record<string, unknown>): unknown[] {
  return [
    current.message,
    asRecord(current.ephemeralMessage)?.message,
    asRecord(current.viewOnceMessage)?.message,
    asRecord(current.viewOnceMessageV2)?.message,
    asRecord(current.viewOnceMessageV2Extension)?.message,
    asRecord(current.documentWithCaptionMessage)?.message,
    asRecord(current.editedMessage)?.message,
    asRecord(current.protocolMessage)?.editedMessage,
  ];
}

/** The typed message fields a decoded payload may nest its body in. */
const TYPED_MESSAGE_WRAPPERS = [
  "extendedTextMessage",
  "imageMessage",
  "videoMessage",
  "documentMessage",
  "audioMessage",
  "stickerMessage",
  "albumMessage",
] as const;

function collectMessageLayers(
  value: Record<string, unknown> | null,
): Record<string, unknown>[] {
  if (!value) return [];
  const layers: Record<string, unknown>[] = [value];
  const seen = new Set<Record<string, unknown>>();
  for (let cursor = 0; cursor < layers.length; cursor += 1) {
    const current = layers[cursor];
    if (!current || seen.has(current)) continue;
    seen.add(current);
    for (const wrapper of nestedMessageWrappers(current)) {
      const nested = asRecord(wrapper);
      if (nested && !seen.has(nested)) layers.push(nested);
    }
  }
  return layers;
}

export function extractWhatsAppTextFromMessage(
  value: Record<string, unknown> | null,
): string | null {
  if (!value) return null;
  const pending: Record<string, unknown>[] = [value];
  const seen = new Set<Record<string, unknown>>();
  const directText: string[] = [];
  const captions: string[] = [];

  for (let cursor = 0; cursor < pending.length; cursor += 1) {
    const current = pending[cursor];
    if (!current || seen.has(current)) continue;
    seen.add(current);

    const extendedText = asRecord(current.extendedTextMessage);
    for (const candidate of [
      current.conversation,
      current.text,
      extendedText?.text,
    ]) {
      const text = normalizeText(candidate);
      if (text) directText.push(text);
    }

    for (const candidate of [
      current.caption,
      asRecord(current.imageMessage)?.caption,
      asRecord(current.videoMessage)?.caption,
      asRecord(current.documentMessage)?.caption,
      asRecord(current.audioMessage)?.caption,
      asRecord(current.stickerMessage)?.text,
      asRecord(current.albumMessage)?.caption,
    ]) {
      const text = normalizeText(candidate);
      if (text) captions.push(text);
    }

    for (const wrapper of nestedMessageWrappers(current)) {
      const nested = asRecord(wrapper);
      if (nested) pending.push(nested);
    }

    const albumMessages = asRecord(current.albumMessage)?.messages;
    if (Array.isArray(albumMessages)) {
      for (const item of albumMessages) {
        const nested = asRecord(item);
        if (nested) pending.push(nested);
      }
    }
  }

  const texts = [...new Set(directText.length > 0 ? directText : captions)];
  return texts.length > 0 ? texts.join("\n") : null;
}

export function extractWhatsAppReplyToRemoteId(
  value: Record<string, unknown> | null,
): string | null {
  if (!value) return null;
  const directReply = normalizeText(value.replyTo);
  if (directReply) return directReply;

  for (const layer of collectMessageLayers(value)) {
    const contextCandidates: unknown[] = [
      layer.contextInfo,
      asRecord(layer.extendedTextMessage)?.contextInfo,
      asRecord(layer.imageMessage)?.contextInfo,
      asRecord(layer.videoMessage)?.contextInfo,
      asRecord(layer.documentMessage)?.contextInfo,
      asRecord(layer.audioMessage)?.contextInfo,
      asRecord(layer.stickerMessage)?.contextInfo,
      asRecord(layer.albumMessage)?.contextInfo,
      asRecord(layer.conversation)?.contextInfo,
    ];
    for (const candidate of contextCandidates) {
      const stanzaId = normalizeText(asRecord(candidate)?.stanzaId);
      if (stanzaId) return stanzaId;
    }
    // A quoted reply that the provider did not attach a `contextInfo` to: Baileys
    // and Evolution both carry the answered message under `quotedMessage` (or the
    // protocol name `quotedMessagePayload`), and some builds keep the stanza id
    // *inside* the quoted message rather than beside it. The old walk only read
    // `contextInfo`, so a reply shaped this way produced no link at all — and the
    // reply rule is the strongest evidence the association engine has.
    //
    // The quote may sit on the layer itself or on a typed message inside it
    // (`extendedTextMessage.quotedMessage`), so both are searched.
    const quoteHolders: unknown[] = [layer];
    for (const wrapper of TYPED_MESSAGE_WRAPPERS) {
      const inner = asRecord(layer[wrapper]);
      if (inner) quoteHolders.push(inner);
    }
    for (const holder of quoteHolders) {
      for (const quotedField of ["quotedMessage", "quotedMessagePayload"]) {
        const quoted = asRecord(asRecord(holder)?.[quotedField]);
        if (!quoted) continue;
        const direct = normalizeText(quoted.stanzaId);
        if (direct) return direct;
        const nestedContext = normalizeText(
          asRecord(quoted.contextInfo)?.stanzaId,
        );
        if (nestedContext) return nestedContext;
        // The quoted message may itself be the answered payload, so one level of
        // recursion reaches a stanza id inside its own context info.
        for (const inner of Object.values(quoted)) {
          const innerContext = asRecord(asRecord(inner)?.contextInfo);
          const stanzaId = normalizeText(innerContext?.stanzaId);
          if (stanzaId) return stanzaId;
        }
      }
    }
  }
  return null;
}

/**
 * Whether a payload carries a quoted reply at all, even when no stanza id could
 * be read from it.
 *
 * This exists to separate two facts that look identical in the database: «the
 * message is not a reply» and «the message is a reply, and the provider sent it
 * without a stanza id». The second one is a defect in what we read, and it was
 * invisible — every reply in production shows up as «not a reply», so the
 * strongest association rule could be silently dead and nothing would say so.
 */
export function hasWhatsAppQuotedReplyStructure(
  value: Record<string, unknown> | null,
): boolean {
  if (!value) return false;
  for (const layer of collectMessageLayers(value)) {
    // The quote may sit on the layer itself or on a typed message inside it.
    const holders: Record<string, unknown>[] = [layer];
    for (const wrapper of TYPED_MESSAGE_WRAPPERS) {
      const inner = asRecord(layer[wrapper]);
      if (inner) holders.push(inner);
    }
    for (const holder of holders) {
      const contextInfo = asRecord(holder.contextInfo);
      // Provider builds differ on where the quote lives: beside the message,
      // inside its context info, or as the answered payload itself.
      if (contextInfo?.stanzaId || contextInfo?.quotedMessage) return true;
      for (const quotedField of ["quotedMessage", "quotedMessagePayload"]) {
        const quoted = asRecord(holder[quotedField]);
        if (!quoted) continue;
        // The reply exists whether or not its target can be resolved. An
        // unresolvable one is the case worth reporting, not a reason to call
        // this «not a reply».
        return true;
      }
    }
  }
  return false;
}

export function isWhatsAppRevokeProtocolMessage(
  value: Record<string, unknown> | null,
): boolean {
  if (!value) return false;
  for (const layer of collectMessageLayers(value)) {
    const protocol = asRecord(layer.protocolMessage);
    if (!protocol) continue;
    if (
      protocol.type === 0 ||
      (typeof protocol.type === "string" &&
        protocol.type.trim().toUpperCase() === "REVOKE")
    ) {
      return true;
    }
  }
  return false;
}

export function extractWhatsAppWebhookMessageId(
  eventKey: Record<string, unknown> | null,
  eventPayload: Record<string, unknown> | null,
  candidateRecord: Record<string, unknown> | null,
): string | null {
  const protocolKey = collectMessageLayers(candidateRecord ?? eventPayload)
    .map((layer) => asRecord(asRecord(layer.protocolMessage)?.key))
    .find((key) => Boolean(normalizeText(key?.id)));
  const candidates = [
    protocolKey?.id,
    eventKey?.id,
    asRecord(candidateRecord?.key)?.id,
    eventPayload?.id,
    candidateRecord?.id,
  ];
  for (const candidate of candidates) {
    const id = normalizeText(candidate);
    if (id) return id;
  }
  return null;
}

function walkRecords(
  value: unknown,
  visit: (record: Record<string, unknown>) => void,
): void {
  const seen = new Set<object>();
  const pending: unknown[] = [value];

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    if (Array.isArray(current)) {
      pending.push(...current);
      continue;
    }
    const record = current as Record<string, unknown>;
    visit(record);
    pending.push(...Object.values(record));
  }
}

export type WhatsAppAlbumAssociation = {
  parentMessageId: string;
  parentRemoteJid: string | null;
  messageIndex: number | null;
};

function isMediaAlbumAssociationType(value: unknown): boolean {
  return (
    value === 1 ||
    (typeof value === "string" && value.toUpperCase() === "MEDIA_ALBUM")
  );
}

export function hasWhatsAppAlbumAssociation(value: unknown): boolean {
  let found = false;
  walkRecords(value, (record) => {
    if (
      isMediaAlbumAssociationType(
        asRecord(record.messageAssociation)?.associationType,
      )
    ) {
      found = true;
    }
  });
  return found;
}

export function extractWhatsAppAlbumAssociation(
  value: unknown,
): WhatsAppAlbumAssociation | null {
  let association: WhatsAppAlbumAssociation | null = null;
  walkRecords(value, (record) => {
    if (association) return;
    const messageAssociation = asRecord(record.messageAssociation);
    if (!messageAssociation) return;
    if (!isMediaAlbumAssociationType(messageAssociation.associationType))
      return;
    const parentKey = asRecord(messageAssociation.parentMessageKey);
    const parentMessageId = normalizeText(parentKey?.id);
    if (!parentMessageId) return;
    association = {
      parentMessageId,
      parentRemoteJid: normalizeRemoteJid(parentKey?.remoteJid),
      messageIndex:
        typeof messageAssociation.messageIndex === "number" &&
        Number.isInteger(messageAssociation.messageIndex) &&
        messageAssociation.messageIndex >= 0
          ? messageAssociation.messageIndex
          : null,
    };
  });
  return association;
}

export function isWhatsAppAlbumContainer(value: unknown): boolean {
  let found = false;
  walkRecords(value, (record) => {
    if (record.albumMessage && typeof record.albumMessage === "object")
      found = true;
  });
  return found;
}

export function extractWhatsAppWebhookBatch(
  value: unknown,
): Record<string, unknown>[] | null {
  const envelope = asRecord(value);
  if (!envelope) return null;
  const data = envelope.data;
  const dataRecord = asRecord(data);
  const batch = Array.isArray(data)
    ? data
    : Array.isArray(dataRecord?.messages)
      ? dataRecord.messages
      : Array.isArray(envelope.messages)
        ? envelope.messages
        : null;
  return batch
    ? batch
        .map(asRecord)
        .filter((item): item is Record<string, unknown> => item !== null)
    : null;
}

export function hasWhatsAppMessageContent(value: unknown): boolean {
  if (extractMediaItemsFromMessage(asRecord(value)).length > 0) return true;
  if (
    hasWhatsAppAlbumAssociation(value) ||
    isWhatsAppAlbumContainer(value) ||
    extractWhatsAppMediaGroupExpectedCount(value) !== null
  ) {
    return true;
  }
  let hasText = false;
  walkRecords(value, (record) => {
    if (hasText) return;
    hasText = ["conversation", "text", "caption"].some(
      (field) =>
        typeof record[field] === "string" &&
        Boolean((record[field] as string).trim()),
    );
  });
  return hasText;
}

export function normalizeRemoteJid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function getWhatsAppWebhookGroupJidCandidates(
  ...values: unknown[]
): string[] {
  return [
    ...new Set(
      values
        .map(normalizeRemoteJid)
        .filter((jid): jid is string => Boolean(jid)),
    ),
  ];
}

export function extractRemoteJidFromEnvelope(value: unknown): string | null {
  const seen = new Set<unknown>();

  function walk(node: unknown): string | null {
    if (node === null || node === undefined) return null;
    if (seen.has(node)) return null;
    seen.add(node);

    if (Array.isArray(node)) {
      for (const entry of node) {
        const remoteJid = walk(entry);
        if (remoteJid) return remoteJid;
      }
      return null;
    }

    const record = asRecord(node);
    if (!record) return null;

    for (const key of ["remoteJid", "groupJid", "chatJid", "remotejid"]) {
      const remoteJid = normalizeRemoteJid(record[key]);
      if (remoteJid && remoteJid.includes("@")) return remoteJid;
    }

    for (const nested of Object.values(record)) {
      const remoteJid = walk(nested);
      if (remoteJid) return remoteJid;
    }

    return null;
  }

  return walk(value);
}

export function extractRemoteMessageIdFromEnvelope(
  value: unknown,
): string | null {
  const envelope = asRecord(value);
  if (!envelope) return null;

  const key = asRecord(envelope.key);
  const message = asRecord(envelope.message) ?? asRecord(envelope.data);
  const candidates = [
    key?.id,
    envelope.id,
    message?.id,
    envelope.remoteMessageId,
    key?.remoteMessageId,
  ];

  for (const candidate of candidates) {
    const id = normalizeText(candidate);
    if (id) return id;
  }

  return null;
}

function normalizeMediaType(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) return "unknown";
  const normalized = value.trim().toLowerCase();
  if (normalized.startsWith("image/")) return "image";
  if (normalized.startsWith("video/")) return "video";
  if (normalized.startsWith("audio/")) return "audio";
  if (normalized.startsWith("application/")) return "document";
  return "media";
}

export function extractMediaDetailsFromMessage(
  message: Record<string, unknown> | null,
): {
  mediaType: string;
  mimeType: string | null;
  fileName: string | null;
  sizeBytes: number | null;
  mediaUrl: string | null;
  base64Data: string | null;
  sourceSha256: string | null;
  caption: string | null;
} | null {
  return extractMediaItemsFromMessage(message)[0] ?? null;
}

export type WhatsAppMediaDetails = {
  mediaType: string;
  mimeType: string | null;
  fileName: string | null;
  sizeBytes: number | null;
  mediaUrl: string | null;
  base64Data: string | null;
  sourceSha256: string | null;
  caption: string | null;
  sourceMessage: Record<string, unknown>;
};

export function extractMediaItemsFromMessage(
  message: Record<string, unknown> | null,
): WhatsAppMediaDetails[] {
  if (!message) return [];

  const layers = collectMessageLayers(message);
  const album =
    layers
      .map((layer) => asRecord(layer.albumMessage))
      .find((node): node is Record<string, unknown> => node !== null) ?? null;
  const albumItems = Array.isArray(album?.messages) ? album.messages : [];
  const sharedCaption =
    layers
      .map((layer) => normalizeText(layer.caption ?? layer.conversation))
      .find((text): text is string => text !== null) ??
    normalizeText(album?.caption);
  const sources =
    albumItems.length > 0
      ? albumItems
          .map(asRecord)
          .filter((item): item is Record<string, unknown> => item !== null)
      : [message];
  const output: WhatsAppMediaDetails[] = [];

  for (const source of sources) {
    const details = extractSingleMediaDetails(source);
    if (details) {
      output.push({
        ...details,
        caption: details.caption ?? sharedCaption,
        sourceMessage: source,
      });
    }
  }
  return output;
}

function extractSingleMediaDetails(
  message: Record<string, unknown>,
): Omit<WhatsAppMediaDetails, "sourceMessage"> | null {
  if (!message) return null;

  const layers = collectMessageLayers(message);
  const mediaNodes: unknown[] = [];
  for (const layer of layers) {
    mediaNodes.push(
      layer.imageMessage,
      layer.videoMessage,
      layer.audioMessage,
      layer.documentMessage,
      layer.stickerMessage,
      layer.pttMessage,
      layer.voiceMessage,
      layer.albumMessage,
      layer.mediaMessage,
    );
  }

  for (const node of mediaNodes) {
    const direct = asRecord(node);
    const candidate =
      direct &&
      (direct.imageMessage ||
        direct.videoMessage ||
        direct.audioMessage ||
        direct.documentMessage ||
        direct.stickerMessage ||
        direct.pttMessage ||
        direct.voiceMessage ||
        direct.albumMessage)
        ? asRecord(
            direct.imageMessage ??
              direct.videoMessage ??
              direct.audioMessage ??
              direct.documentMessage ??
              direct.stickerMessage ??
              direct.pttMessage ??
              direct.voiceMessage ??
              direct.albumMessage,
          )
        : direct;
    if (!candidate) continue;

    const mimeType =
      typeof candidate.mimetype === "string"
        ? candidate.mimetype
        : typeof candidate.mimeType === "string"
          ? candidate.mimeType
          : null;
    const fileName =
      typeof candidate.fileName === "string"
        ? candidate.fileName
        : typeof candidate.filename === "string"
          ? candidate.filename
          : null;
    const sizeBytes =
      typeof candidate.fileLength === "number"
        ? candidate.fileLength
        : typeof candidate.size === "number"
          ? candidate.size
          : null;
    const mediaUrl =
      typeof candidate.url === "string"
        ? candidate.url
        : typeof candidate.directPath === "string"
          ? candidate.directPath
          : null;
    const base64Data =
      typeof candidate.base64 === "string"
        ? candidate.base64
        : typeof candidate.data === "string"
          ? candidate.data
          : null;
    const sourceSha256 =
      typeof candidate.fileSha256 === "string"
        ? candidate.fileSha256
        : typeof candidate.file_sha256 === "string"
          ? candidate.file_sha256
          : null;
    if (!mimeType && !mediaUrl && !base64Data) continue;

    return {
      mediaType: normalizeMediaType(mimeType ?? ""),
      mimeType,
      fileName,
      sizeBytes,
      mediaUrl,
      base64Data,
      sourceSha256,
      caption:
        typeof candidate.caption === "string"
          ? candidate.caption.trim() || null
          : typeof message.caption === "string"
            ? message.caption.trim() || null
            : null,
    };
  }

  return null;
}

export function extractWhatsAppMediaGroupId(value: unknown): string | null {
  if (!asRecord(value)) return null;
  let marker: string | null = null;
  walkRecords(value, (record) => {
    if (marker) return;
    for (const field of [
      "mediaGroupId",
      "media_group_id",
      "albumId",
      "album_id",
      "groupedId",
      "grouped_id",
      "groupingKey",
      "grouping_key",
      "mediaGroupKey",
      "media_group_key",
    ]) {
      marker = normalizeText(record[field]);
      if (marker) return;
    }
  });
  if (marker) return marker;
  const association = extractWhatsAppAlbumAssociation(value);
  if (association) return `parent:${association.parentMessageId}`;
  return null;
}

export function extractWhatsAppMediaGroupExpectedCount(
  value: unknown,
): number | null {
  if (!asRecord(value)) return null;
  const countFields = [
    "mediaGroupExpectedCount",
    "expectedMediaCount",
    "mediaCount",
    "totalMediaCount",
    "itemCount",
    "totalItems",
  ];
  let expectedCount: number | null = null;
  walkRecords(value, (record) => {
    const association = asRecord(record.messageAssociation);
    const expectedImages =
      typeof association?.expectedImageCount === "number"
        ? association.expectedImageCount
        : 0;
    const expectedVideos =
      typeof association?.expectedVideoCount === "number"
        ? association.expectedVideoCount
        : 0;
    const associatedTotal = expectedImages + expectedVideos;
    if (Number.isInteger(associatedTotal) && associatedTotal > 0) {
      expectedCount = Math.max(
        expectedCount ?? 0,
        Math.min(associatedTotal, 100),
      );
      return;
    }
    for (const field of countFields) {
      const candidate = record[field];
      if (
        typeof candidate === "number" &&
        Number.isInteger(candidate) &&
        candidate > 0
      ) {
        expectedCount = Math.max(expectedCount ?? 0, Math.min(candidate, 100));
      }
    }
    const album = asRecord(record.albumMessage);
    if (!album) return;
    const containerImageCount =
      typeof album.expectedImageCount === "number"
        ? album.expectedImageCount
        : 0;
    const containerVideoCount =
      typeof album.expectedVideoCount === "number"
        ? album.expectedVideoCount
        : 0;
    const containerTotal = containerImageCount + containerVideoCount;
    if (Number.isInteger(containerTotal) && containerTotal > 0) {
      expectedCount = Math.max(
        expectedCount ?? 0,
        Math.min(containerTotal, 100),
      );
    }
    if (Array.isArray(album.messages) && album.messages.length > 0) {
      expectedCount = Math.max(
        expectedCount ?? 0,
        Math.min(album.messages.length, 100),
      );
    }
  });
  return expectedCount;
}

export function getWhatsAppRecordRemoteJids(record: unknown): {
  primary: string | null;
  alternates: string[];
} {
  const envelope = asRecord(record);
  const key = asRecord(envelope?.key);
  const data = asRecord(envelope?.data);
  const dataKey = asRecord(data?.key);
  const nestedMessage = asRecord(envelope?.message);

  const primary =
    normalizeRemoteJid(key?.remoteJid) ??
    normalizeRemoteJid(dataKey?.remoteJid) ??
    normalizeRemoteJid(envelope?.remoteJid) ??
    normalizeRemoteJid(nestedMessage?.remoteJid) ??
    normalizeRemoteJid(data?.remoteJid) ??
    normalizeRemoteJid(envelope?.chatJid) ??
    normalizeRemoteJid(data?.chatJid) ??
    normalizeRemoteJid(envelope?.groupJid) ??
    normalizeRemoteJid(data?.groupJid) ??
    null;

  const alternates = [
    ...new Set(
      [
        normalizeRemoteJid(key?.remoteJidAlt),
        normalizeRemoteJid(dataKey?.remoteJidAlt),
        normalizeRemoteJid(envelope?.remoteJidAlt),
        normalizeRemoteJid(nestedMessage?.remoteJidAlt),
        normalizeRemoteJid(data?.remoteJidAlt),
      ].filter((jid): jid is string => Boolean(jid)),
    ),
  ];

  return { primary, alternates };
}

export function filterHistoryRecordsForGroup(
  records: unknown[],
  groupJid: string,
): unknown[] {
  return records.filter((record) => {
    const { primary, alternates } = getWhatsAppRecordRemoteJids(record);
    return primary === groupJid || alternates.includes(groupJid);
  });
}

export function isSelectedWhatsAppGroupMessage(
  selectedGroupJids: readonly string[],
  groupJid: string,
  remoteJid: string | null,
): boolean {
  return (
    groupJid.endsWith("@g.us") &&
    remoteJid === groupJid &&
    selectedGroupJids.includes(groupJid)
  );
}

export function normalizeWhatsAppWebhookEventName(
  value: unknown,
): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/[.-]/g, "_").toUpperCase();
  return normalized || null;
}

export function isWhatsAppMessageWebhookEvent(
  eventName: string | null,
): boolean {
  return (
    eventName === "MESSAGES_UPSERT" ||
    eventName === "MESSAGES_SET" ||
    eventName === "MESSAGES_DELETE" ||
    eventName === "MESSAGES_UPDATE"
  );
}
