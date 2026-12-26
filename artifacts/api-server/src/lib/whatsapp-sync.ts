import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import {
  db,
  menaWhatsAppConnections,
  menaWhatsAppAutoReplyEvents,
  menaWhatsAppDirectMessages,
  menaWhatsAppGroups,
  menaWhatsAppGroupJids,
  menaWhatsAppGroupSelections,
  menaWhatsAppMessages,
  menaWhatsAppSyncStates,
  whatsappProductExtractionJobs,
} from "@workspace/db";
import { randomUUID } from "node:crypto";
import { ensureSyncState, refreshEditedMessageJob } from "./whatsapp-sync-state.ts";
import { storeWhatsAppDirectMediaForMessage } from "./whatsapp-direct-media-store.ts";
import { stripInlineMediaData } from "./whatsapp-direct-media.ts";
import {
  isEmptyWhatsAppAlbumContainer,
  buildInitialWhatsAppProductExtractionJobValues,
  resolveProductBundleSettleMs,
  resolveWhatsAppAlbumSettleMs,
} from "./whatsapp-product-bundle-settle.ts";

import {
  extractMediaItemsFromMessage,
  extractWhatsAppTextFromMessage,
  extractWhatsAppAlbumAssociation,
  hasWhatsAppAlbumAssociation,
  extractWhatsAppMediaGroupId,
  extractWhatsAppMediaGroupExpectedCount,
  extractWhatsAppReplyToRemoteId,
  extractWhatsAppWebhookBatch,
  extractWhatsAppWebhookMessageId,
  getWhatsAppRecordRemoteJids, providerEditTime,
  getWhatsAppWebhookGroupJidCandidates,
  hasWhatsAppMessageContent,
  isWhatsAppAlbumContainer,
  isWhatsAppRevokeProtocolMessage,
  filterHistoryRecordsForGroup,
  isWhatsAppMessageWebhookEvent,
  normalizeWhatsAppWebhookEventName,
  normalizeRemoteJid,
} from "../lib/whatsapp-message-scope";
import {
  isWhatsAppCustomerOptedOut,
  recordWhatsAppConsent,
  whatsAppConsentActionForMessage,
  withWhatsAppAutomationConsent,
} from "../lib/whatsapp-opt-out";
import {
  whatsAppOptOutLock,
  whatsAppOptOutStore,
} from "../lib/whatsapp-opt-out-store";
import {
  createHeartbeat,
  createRunDeadline,
  resolveSyncHeartbeatMs,
  resolveSyncRunBudgetMs,
} from "../lib/sync-run-control";
import {
  shouldQueueWhatsAppAutoReply,
  whatsAppAutoReplyHourlyLimit,
  whatsAppAutoReplyMaxAgeMs,
  whatsAppAutoReplyQuotaPauseMs,
  whatsAppAutoReplyWindowExpiredCode,
} from "../lib/whatsapp-auto-reply-policy";
import {
  autoReplyLoopGuardCode,
  autoReplyNextRunAt,
  autoReplySupersededCode,
  sentAutoReplyDecision,
  type AutoReplyPipelineDecision,
} from "../lib/auto-reply-policy";
import {
  planAutoReplyFailure,
  whatsAppAutoReplyErrorCode,
} from "../lib/auto-reply-failure";
import {
  describeWhatsAppAutoReplySkip,
  describeWhatsAppInboundOutcome,
  logInboundWebhookOutcome,
  type InboundWebhookOutcome,
} from "../lib/inbound-webhook-diagnostics";
import { recordInboundWebhookAttempt } from "../lib/inbound-delivery-log";
import { isActiveWhatsAppConnectionStatus } from "../lib/whatsapp-phone-ownership.ts";
import { mayReactivateWhatsAppConnection } from "../lib/whatsapp-connection-reactivation.ts";
import { processWhatsAppOrderIntake } from "../lib/whatsapp-order-intake";
import {
  resolveWhatsAppAlbumSource,
  whatsappAlbumId,
} from "../lib/whatsapp-albums";
import {
  isConfirmedWhatsAppMediaGroupSource,
  resolveWhatsAppMediaGroupSource,
} from "../lib/whatsapp-album-relations";
import { whatsappAlbumUpsertValues } from "./whatsapp-album-upsert.ts";
import { EvolutionApiError, evolutionRequest } from "../lib/whatsapp-evolution";
import {
  buildWhatsAppHistoryQuery,
  extractWhatsAppHistoryRecords,
  filterWhatsAppHistoryFrom,
  getWhatsAppHistoryMessageId,
  getWhatsAppHistoryTimestamp,
  sortWhatsAppHistoryChronologically,
  isWhatsAppHistoryPageBeforeCursor,
  isWhatsAppHistoryCandidate,
  isWhatsAppHistoryFilterIgnored,
  parseWhatsAppHistoryTimestamp,
  resolveWhatsAppHistorySyncMode,
} from "../lib/whatsapp-history";
import {
  isExpiredWhatsAppMediaFailure,
  PRESERVED_MEDIA_DOWNLOAD_ERRORS,
  upfrontWhatsAppMediaDownloadState,
} from "../lib/whatsapp-media-expiry-policy";
import {
  filterWhatsAppMediaItems,
  shouldSyncWhatsAppMessage,
} from "../lib/whatsapp-sync-options";
import { recordAutoReplyDecision } from "./auto-reply-decision";
import {
  generateWhatsAppAutoReplyDecision,
  sendWhatsAppAutoReply,
} from "../lib/whatsapp-auto-reply";
import {
  metaPostSearchText,
  retryMetaAutoReplyGeneration,
} from "../lib/meta-auto-reply";
import {
  resolveAutoReplyCatalogContext,
  toWhatsAppAutoReplyProductContext,
} from "../lib/auto-reply-catalog";
import { isDirectIncomingWhatsAppMessage } from "../lib/whatsapp-auto-reply-policy";
import { notifyAutoReplyDraft, notifyCustomerMessage } from "./push-notifications";
import {
  buildWhatsAppDirectMessageContext,
  decryptWhatsAppDirectMessageValue,
  encryptWhatsAppDirectMessageValue,
  isWhatsAppDirectPhoneJid,
  outboundWhatsAppDirectMessageValues,
  normalizeWhatsAppDirectMessageText,
  redactWhatsAppPrivateData,
  classifyWhatsAppDirectMessage,
  whatsappDirectSenderNameFromPayload,
  selectWhatsAppDirectJid,
  whatsappDirectConversationKeys,
  whatsappDirectMessageExpiry,
  whatsappDirectMessagePlaceholder,
} from "../lib/whatsapp-direct-messages";
import { asRecord, queryString } from "./value-utils.ts";
import { resolveMessageSenderId } from "./whatsapp-message-sender.ts";
import {
  recordWhatsAppSenderObservation,
  resolveWhatsAppSenderByNumericLid,
} from "./whatsapp-sender-registry.ts";
import * as waDelete from "./whatsapp-message-deletion";
import type { WhatsAppDeleteRequeueBatch } from "./whatsapp-message-deletion";
import { logger } from "./logger.ts";

// Re-exported for the sync route: the per-group gate lives in its own module so
// it can be exercised without importing the whole history engine.
import {
  WHATSAPP_SYNC_STALE_THRESHOLD_MS,
  cancelActiveWhatsAppSyncsOnShutdown,
  cancelStaleWhatsAppSyncs,
  historyImportFailureCode,
  isWhatsAppAutoSyncEnabled,
  isWhatsAppSyncShutdownRequested,
  touchWhatsAppSyncStatesHeartbeat,
  trackActiveWhatsAppSyncStates,
  updateSyncState,
} from "./whatsapp-sync-lifecycle.ts";

export {
  ensureSyncState,
  WHATSAPP_SYNC_STALE_THRESHOLD_MS,
  cancelActiveWhatsAppSyncsOnShutdown,
  cancelStaleWhatsAppSyncs,
  touchWhatsAppSyncStatesHeartbeat,
  trackActiveWhatsAppSyncStates,
  updateSyncState,
};

export const DEFAULT_WHATSAPP_HISTORY_IMPORT_LIMIT = 500;
export const MAX_WHATSAPP_HISTORY_IMPORT_LIMIT = 10_000;
const whatsappAutoReplyLeaseMs = 60_000;

function persistedWhatsAppCursor(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  const cursor = parseWhatsAppHistoryTimestamp(value);
  if (!cursor) throw new Error("WHATSAPP_SYNC_CURSOR_INVALID");
  return cursor;
}

function arrayFromUnknown(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

async function persistImportedMessage(
  workspaceId: string,
  instanceName: string,
  groupJid: string,
  groupId: string,
  payload: Record<string, unknown>,
  prefetchedConnection?: typeof menaWhatsAppConnections.$inferSelect,
  archive?: {media: boolean; automation: boolean},
  options?: { requireSelection?: boolean },
): Promise<{
  imported: boolean;
  selected?: boolean;
  messageId?: string;
  relatedMessageIds?: string[];
  reason?: string;
}> {
  const connection =
    prefetchedConnection ??
    (
      await db
        .select()
        .from(menaWhatsAppConnections)
        .where(
          and(
            eq(menaWhatsAppConnections.workspaceId, workspaceId),
            eq(menaWhatsAppConnections.instanceName, instanceName),
          ),
        )
        .limit(1)
    )[0];
  if (!connection)
    return { imported: false, reason: "WHATSAPP_CONNECTION_NOT_FOUND" };
  const ownerId = connection.ownerId;
  const key = asRecord(payload.key);
  const { primary: payloadRemoteJid, alternates: alternateRemoteJids } =
    getWhatsAppRecordRemoteJids(payload);

  if (!payloadRemoteJid) {
    return { imported: false, reason: "GROUP_JID_MISSING" };
  }
  if (
    payloadRemoteJid !== groupJid &&
    !alternateRemoteJids.includes(groupJid)
  ) {
    return { imported: false, reason: "GROUP_JID_MISMATCH" };
  }

  const nestedMessage = asRecord(payload.message);
  const extractedRemoteMessageId =
    typeof key?.id === "string"
      ? key.id
      : typeof payload.id === "string"
        ? payload.id
        : typeof nestedMessage?.id === "string"
          ? nestedMessage.id
          : null;
  const remoteMessageId = extractedRemoteMessageId ?? "";
  if (!remoteMessageId)
    return { imported: false, reason: "MESSAGE_ID_MISSING" };

  const message = nestedMessage ?? payload;
  const extractedTextBody = extractWhatsAppTextFromMessage(
    message as Record<string, unknown> | null,
  );
  const extractedMediaItems = extractMediaItemsFromMessage(
    message as Record<string, unknown> | null,
  );
  const mediaItems = archive && !archive.media ? [] : filterWhatsAppMediaItems(extractedMediaItems, {
    syncMessagesEnabled: connection.syncMessagesEnabled,
    syncImagesEnabled: connection.syncImagesEnabled,
    syncVideosEnabled: connection.syncVideosEnabled,
  });
  const albumAssociation = extractWhatsAppAlbumAssociation(payload);
  const hasAlbumAssociation = hasWhatsAppAlbumAssociation(payload);
  const mediaGroupMarker = extractWhatsAppMediaGroupId(payload);
  const advertisedMediaCount = extractWhatsAppMediaGroupExpectedCount(payload);
  const hasAlbumStructure = Boolean(
    isWhatsAppAlbumContainer(message) ||
      hasAlbumAssociation ||
      mediaGroupMarker !== null ||
      advertisedMediaCount !== null,
  );
  if (
    !shouldSyncWhatsAppMessage(
      connection.syncMessagesEnabled,
      Boolean(extractedTextBody),
      extractedMediaItems.length > 0,
      mediaItems.length,
      hasAlbumStructure,
    )
  ) {
    return { imported: false, reason: "WHATSAPP_SYNC_TYPE_DISABLED" };
  }
  const textBody = connection.syncMessagesEnabled ? extractedTextBody : null;
  const mediaDetails = mediaItems[0] ?? null;
  const missingAlbumParentKey = hasAlbumAssociation && !albumAssociation;
  const fromBusiness = key?.fromMe === true || payload.fromMe === true;
  // Always pass the linked line's phone: companion-device posts from the
  // merchant sometimes arrive with fromMe=false but carry the same phone JID.
  const businessPhone = connection.phoneNumber ?? null;
  const senderName =
    typeof payload.pushName === "string"
      ? payload.pushName
      : typeof payload.senderName === "string"
        ? payload.senderName
        : null;
  // Evolution's `chat/findMessages` omits `key.participant` on history rows and
  // places the raw 14–15 digit LID in `pushName`. Resolve it strictly through
  // this group's sender registry to an unambiguous `phone:<digits>` (or `lid:`).
  const senderId =
    resolveMessageSenderId(
      {
        fromMe: fromBusiness,
        participant: key?.participant ?? payload.participant,
        participantAlt: key?.participantAlt ?? payload.participantAlt,
        senderPn: key?.senderPn ?? payload.senderPn,
        sender: payload.sender,
      },
      businessPhone,
    ) ??
    (!fromBusiness && groupId && senderName
      ? await resolveWhatsAppSenderByNumericLid({
          workspaceId,
          instanceName,
          groupId,
          numericLid: senderName,
        })
      : null);
  const messageType = missingAlbumParentKey
    ? "albumMediaUnresolved"
    : typeof payload.messageType === "string"
      ? payload.messageType
      : mediaItems.length > 0
        ? mediaDetails.mediaType
        : extractedMediaItems.length > 0
          ? extractedMediaItems[0]!.mediaType
          : isWhatsAppAlbumContainer(message)
          ? "albumMessage"
          : textBody
            ? "text"
            : "unknown";
  const explicitMessageTimestamp =
    [
      payload.timestamp,
      payload.messageTimestamp,
      payload.t,
      message.timestamp,
      message.messageTimestamp,
      message.t,
    ]
      .map(parseWhatsAppHistoryTimestamp)
      .find((timestamp): timestamp is Date => timestamp !== null) ?? null;
  const messageTimestamp = explicitMessageTimestamp ?? new Date();
  // Decided before anything is queued: a message already past WhatsApp's
  // serving window is imported terminal instead of `pending`, so the download
  // worker never spends an attempt (and a queue slot) on media that is gone.
  // See `upfrontWhatsAppMediaDownloadState`.
  const mediaDownload = upfrontWhatsAppMediaDownloadState({
    hasMedia: mediaItems.length > 0,
    messageTimestamp,
  });

  const caption = connection.syncMessagesEnabled
    ? (extractedMediaItems.map((item) => item.caption).find((item) => Boolean(item)) ??
      mediaItems.map((item) => item.caption).find((item) => Boolean(item)) ??
      textBody ??
      (typeof payload.caption === "string" ? payload.caption : null))
    : null;
  if (
    albumAssociation?.parentRemoteJid &&
    albumAssociation.parentRemoteJid !== groupJid
  ) {
    return { imported: false, reason: "ALBUM_PARENT_GROUP_MISMATCH" };
  }
  const isProviderAlbumContainer =
    isWhatsAppAlbumContainer(message) ||
    (messageType.toLowerCase().includes("album") &&
      advertisedMediaCount !== null);
  const albumSource = resolveWhatsAppAlbumSource({
    ownerId,
    instanceName,
    groupJid,
    remoteMessageId,
    mediaItemCount: mediaItems.length,
    mediaGroupMarker,
    advertisedMediaCount,
    isAlbumContainer: isProviderAlbumContainer,
    association: albumAssociation,
  });
  const mediaGroupSource = missingAlbumParentKey
    ? null
    : resolveWhatsAppMediaGroupSource({
        hasValidProtocolAssociation: albumAssociation !== null,
        isProviderAlbumContainer,
      });
  // `mediaGroupMarker` is deliberately absent: it is whatever the client put in a
  // grouped-id-shaped field, and nothing verifies it. Letting it light this flag
  // made a row claim album membership that no confirmed source describes. The
  // three that remain are the ones the rest of the system trusts.
  const mediaGroupIsAlbum = Boolean(
    hasAlbumAssociation ||
    isWhatsAppAlbumContainer(message) ||
    advertisedMediaCount !== null,
  );
  if (
    mediaItems.length > 0 ||
    hasAlbumAssociation ||
    albumSource.mediaGroupExpectedCount !== null
  ) {
    logger.info(
      {
        source: payload.source === "webhook" ? "webhook" : "history",
        mediaTypes: [...new Set(mediaItems.map((item) => item.mediaType))],
        observedMediaCount: mediaItems.length,
        expectedMediaCount: albumSource.mediaGroupExpectedCount,
        mediaAlbumAssociation: hasAlbumAssociation,
        parentMessageKeyPresent: Boolean(albumAssociation),
        messageIndex: albumAssociation?.messageIndex ?? null,
        groupKeyResolved: Boolean(albumSource.mediaGroupId),
        albumContainer: isWhatsAppAlbumContainer(message),
        hasCaptionOrText: Boolean(textBody || caption),
        mediaDownloadStatus: mediaDownload.mediaDownloadStatus,
        mediaExpiredUpFront: mediaDownload.mediaDownloadError !== null,
      },
      "WhatsApp message sync metadata received",
    );
  }
  const sourceMediaPayload = mediaItems.map((item, mediaIndex) => {
    const sourceMessageKey = asRecord(item.sourceMessage.key) ?? {};
    return {
      mediaIndex,
      mediaType: item.mediaType,
      mimeType: item.mimeType,
      fileName: item.fileName,
      sizeBytes: item.sizeBytes,
      caption: item.caption,
      messageKey: {
        ...key,
        ...sourceMessageKey,
        id: sourceMessageKey.id ?? remoteMessageId,
        remoteJid: sourceMessageKey.remoteJid ?? groupJid,
      },
      sourceMessage: stripInlineMediaData(item.sourceMessage),
    };
  });
  const row = {
    id: randomUUID(),
    ownerId,
    workspaceId: connection.workspaceId,
    instanceName,
    groupJid,
    groupId,
    providerRemoteJid: payloadRemoteJid,
    providerRemoteJidAlt: alternateRemoteJids[0] ?? null,
    remoteMessageId,
    senderId,
    senderName,
    fromMe: fromBusiness,
    messageType,
    textBody: textBody ?? null,
    caption,
    mediaAvailable: mediaItems.length > 0,
    mediaGroupId: missingAlbumParentKey ? null : albumSource.mediaGroupId,
    mediaGroupIsAlbum,
    mediaGroupSource,
    mediaGroupExpectedCount: albumSource.mediaGroupExpectedCount,
    mediaGroupIndex: albumSource.mediaGroupIndex,
    mediaDownloadStatus: mediaDownload.mediaDownloadStatus,
    mediaDownloadError: mediaDownload.mediaDownloadError,
    sourceMediaPayload:
      mediaItems.length > 0 && (!archive || archive.media) ? sourceMediaPayload : null,
    messageStatus:
      payload.messageStatus === "deleted" || payload.status === "deleted"
        ? "deleted"
        : "received",
    source:
      payload.source && typeof payload.source === "string"
        ? payload.source
        : "import",
    providerEditedAt: payload.source === "webhook" ? providerEditTime(message, remoteMessageId) : null,
    messageTimestamp,
    replyToRemoteId: extractWhatsAppReplyToRemoteId(payload),
    updatedAt: new Date(),
  };

  let sourceSelected = false;
  let groupNotSelected = false;
  const relatedMessageIds = new Set<string>();
  const savedMessage = await db.transaction(async (transaction) => {
    const [targetGroup] = await transaction
      .select({ parentGroupId: menaWhatsAppGroups.parentGroupId })
      .from(menaWhatsAppGroups)
      .where(
        and(
          eq(menaWhatsAppGroups.id, groupId),
          eq(menaWhatsAppGroups.workspaceId, workspaceId),
          eq(menaWhatsAppGroups.instanceName, instanceName),
        ),
      )
      .limit(1)
      .for("share");
    if (!targetGroup) return null;

    const selectableGroupIds = [groupId, targetGroup.parentGroupId].filter(
      (id): id is string => Boolean(id),
    );
    const selections = await transaction
      .select({
        id: menaWhatsAppGroupSelections.id,
        productAutoExtract: menaWhatsAppGroupSelections.productAutoExtract,
      })
      .from(menaWhatsAppGroupSelections)
      .where(
        and(
          eq(menaWhatsAppGroupSelections.workspaceId, workspaceId),
          eq(menaWhatsAppGroupSelections.instanceName, instanceName),
          eq(menaWhatsAppGroupSelections.selected, true),
          inArray(menaWhatsAppGroupSelections.groupId, selectableGroupIds),
        ),
      )
      .for("share");
    // Selection gate: archive imports and live webhook ingestion persist
    // only for groups the merchant selected — fetching other groups' traffic
    // is the merchant-visible defect this replaces the old retain-first rule
    // for. An explicit per-group history sync (the merchant pressing sync)
    // keeps the dormant-media behaviour below until selection; selection
    // later wakes that media and backfills extraction.
    sourceSelected = selections.length > 0;
    if (!sourceSelected && (archive || options?.requireSelection)) {
      groupNotSelected = true;
      return null;
    }
    const shouldAutoExtractProducts =
      row.source !== "archive" && sourceSelected &&
      selections.some((selection) => selection.productAutoExtract);

    let effectiveRow = row;
    if (effectiveRow.messageStatus === "deleted") {
      effectiveRow = {
        ...effectiveRow,
        mediaAvailable: false,
        mediaDownloadStatus: "not_required",
        mediaDownloadError: null,
        sourceMediaPayload: null,
      };
    } else if (!sourceSelected && mediaItems.length > 0) {
      // Dormant until the merchant selects the group: nothing is queued, so the
      // expiry reason (which was decided for a queue entry) does not apply yet.
      effectiveRow = {
        ...effectiveRow,
        mediaDownloadStatus: "not_required",
        mediaDownloadError: null,
      };
    }

    if (
      !effectiveRow.mediaGroupId &&
      mediaItems.length === 0 &&
      !missingAlbumParentKey
    ) {
      const parentGroupId = whatsappAlbumId({
        ownerId,
        instanceName,
        groupJid,
        parentMessageId: remoteMessageId,
      });
      const [associatedMedia] = await transaction
        .select({
          mediaGroupId: menaWhatsAppMessages.mediaGroupId,
          mediaGroupExpectedCount: menaWhatsAppMessages.mediaGroupExpectedCount,
        })
        .from(menaWhatsAppMessages)
        .where(
          and(
            eq(menaWhatsAppMessages.workspaceId, workspaceId),
            eq(menaWhatsAppMessages.instanceName, instanceName),
            eq(menaWhatsAppMessages.groupId, groupId),
            eq(menaWhatsAppMessages.mediaGroupId, parentGroupId),
            eq(menaWhatsAppMessages.mediaGroupSource, "protocol_association"),
          ),
        )
        .limit(1);
      if (associatedMedia) {
        effectiveRow = {
          ...effectiveRow,
          mediaGroupId: associatedMedia.mediaGroupId,
          mediaGroupIsAlbum: true,
          mediaGroupSource: "protocol_association",
          mediaGroupExpectedCount:
            Math.max(
              effectiveRow.mediaGroupExpectedCount ?? 0,
              associatedMedia.mediaGroupExpectedCount ?? 0,
            ) || null,
        };
      }
    }

    if (shouldAutoExtractProducts && effectiveRow.source === "webhook" && effectiveRow.messageStatus === "received")
      await refreshEditedMessageJob(transaction, effectiveRow);
    const [saved] = await transaction
      .insert(menaWhatsAppMessages)
      .values(effectiveRow)
      .onConflictDoUpdate({
        target: [
          menaWhatsAppMessages.workspaceId,
          menaWhatsAppMessages.instanceName,
          menaWhatsAppMessages.groupId,
          menaWhatsAppMessages.remoteMessageId,
        ],
        setWhere: and(eq(menaWhatsAppMessages.workspaceId, workspaceId),
          sql`(excluded.provider_edited_at IS NULL OR ${menaWhatsAppMessages.providerEditedAt} IS NULL
            OR excluded.provider_edited_at > ${menaWhatsAppMessages.providerEditedAt})`),
        set: {
          ...waDelete.preserveColumnsOnDeletedWhatsAppMessage({
            providerEditedAt: sql`coalesce(excluded.provider_edited_at, ${menaWhatsAppMessages.providerEditedAt})`,
            senderId:
              effectiveRow.senderId ?? sql`${menaWhatsAppMessages.senderId}`,
            senderName:
              effectiveRow.senderName ?? sql`${menaWhatsAppMessages.senderName}`,
            fromMe: effectiveRow.fromMe || sql`${menaWhatsAppMessages.fromMe}`,
            messageType:
              effectiveRow.messageType === "unknown"
                ? sql`${menaWhatsAppMessages.messageType}`
                : effectiveRow.messageType,
            textBody: waDelete.whatsappUpsertText(menaWhatsAppMessages.textBody, effectiveRow.textBody, effectiveRow.source),
            caption: waDelete.whatsappUpsertText(menaWhatsAppMessages.caption, effectiveRow.caption, effectiveRow.source),
            ...whatsappAlbumUpsertValues(menaWhatsAppMessages, effectiveRow),
            source: sql`CASE
              WHEN ${menaWhatsAppMessages.source} = 'archive' THEN 'archive'
              WHEN ${menaWhatsAppMessages.source} = 'webhook' AND ${effectiveRow.source} <> 'archive' THEN 'webhook'
              ELSE ${effectiveRow.source}
            END`,
            providerRemoteJid:
              effectiveRow.providerRemoteJid ??
              sql`${menaWhatsAppMessages.providerRemoteJid}`,
            providerRemoteJidAlt:
              effectiveRow.providerRemoteJidAlt ??
              sql`${menaWhatsAppMessages.providerRemoteJidAlt}`,
            messageTimestamp:
              explicitMessageTimestamp ??
              sql`${menaWhatsAppMessages.messageTimestamp}`,
            replyToRemoteId:
              effectiveRow.replyToRemoteId ??
              sql`${menaWhatsAppMessages.replyToRemoteId}`,
            updatedAt: effectiveRow.updatedAt,
          }),
          mediaGroupIsAlbum: sql`CASE
            WHEN ${menaWhatsAppMessages.messageStatus} = 'deleted' THEN ${menaWhatsAppMessages.mediaGroupIsAlbum}
            ELSE ${menaWhatsAppMessages.mediaGroupIsAlbum} OR ${effectiveRow.mediaGroupIsAlbum}
          END`,
          ...waDelete.buildWhatsAppMessageUpsertMediaSet(
            effectiveRow,
            PRESERVED_MEDIA_DOWNLOAD_ERRORS,
          ),
        },
      })
      .returning({
        id: menaWhatsAppMessages.id,
        source: menaWhatsAppMessages.source,
        mediaGroupId: menaWhatsAppMessages.mediaGroupId,
        mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
        mediaDownloadStatus: menaWhatsAppMessages.mediaDownloadStatus,
        messageStatus: menaWhatsAppMessages.messageStatus,
      });
    if (!saved) return null;
    await recordWhatsAppSenderObservation(
      {
      workspaceId,
      ownerId,
      instanceName,
      groupId,
      fromMe: fromBusiness,
      participant: key?.participant ?? payload.participant,
      participantAlt: key?.participantAlt ?? payload.participantAlt,
      senderPn: key?.senderPn ?? payload.senderPn,
      sender: payload.sender,
      businessPhone,
      displayName: senderName,
      seenAt: effectiveRow.messageTimestamp ?? effectiveRow.updatedAt,
      },
      transaction,
    );
    // A duplicate webhook is not an explicit retry request. The download
    // worker accepts retryable failed rows below their existing attempt cap;
    // keep terminal errors, attempts and active retry deadlines intact.
    if (
      saved &&
      effectiveRow.mediaGroupId &&
      saved.mediaGroupId !== effectiveRow.mediaGroupId &&
      isConfirmedWhatsAppMediaGroupSource(saved.mediaGroupSource)
    ) {
      logger.warn(
        { workspaceId, groupId, messageId: saved.id },
        "WHATSAPP_ALBUM_IDENTITY_CONFLICT",
      );
    }
    if (
      saved &&
      saved.messageStatus === "received" &&
      albumAssociation &&
      albumSource.mediaGroupId &&
      saved.mediaGroupId === albumSource.mediaGroupId
    ) {
      const [parent] = await transaction
        .update(menaWhatsAppMessages)
        .set({
          ...whatsappAlbumUpsertValues(menaWhatsAppMessages, {
            mediaGroupId: albumSource.mediaGroupId,
            mediaGroupSource: "protocol_association",
            mediaGroupExpectedCount: albumSource.mediaGroupExpectedCount,
            mediaGroupIndex: null,
          }),
          mediaGroupIsAlbum: true,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(menaWhatsAppMessages.workspaceId, workspaceId),
            eq(menaWhatsAppMessages.instanceName, instanceName),
            eq(menaWhatsAppMessages.groupId, groupId),
            ne(menaWhatsAppMessages.messageStatus, "deleted"),
            // Do not overwrite another confirmed parent identity on replay.
            or(
              isNull(menaWhatsAppMessages.mediaGroupSource),
              isNull(menaWhatsAppMessages.mediaGroupId),
              eq(menaWhatsAppMessages.mediaGroupId, albumSource.mediaGroupId),
            ),
            eq(
              menaWhatsAppMessages.remoteMessageId,
              albumAssociation.parentMessageId,
            ),
          ),
        )
        .returning({ id: menaWhatsAppMessages.id });
      if (parent) {
        relatedMessageIds.add(parent.id);
      }
    }
    // M1 trust gate (B1a): product extraction additionally requires the group
    // to be `verified`. A `discovered` or `rejected` group keeps its messages
    // and media inventory (zero data loss) but must not wake the extraction
    // pipeline — no jobs, therefore no AI calls and no auto-linking. The
    // selection gate above stays as the merchant's per-group switch; this gate
    // is the provenance lock in front of it. Feature-detected like
    // `link_automation` above: before the M1 migration lands (rolling deploy),
    // there is no trust column yet and pre-M1 behaviour is preserved — which
    // matches the grandfathering decision, since every pre-M1 row is verified.
    const groupStatusColumn = await transaction.execute(sql`
      SELECT 1 AS present FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'mena_whatsapp_group_jids'
        AND column_name = 'status'
    `);
    const hasGroupStatusColumn =
      ((groupStatusColumn as unknown as { rows?: unknown[] }).rows?.length ??
        0) > 0;
    let groupVerified = true;
    if (hasGroupStatusColumn) {
      const [groupStatusRow] = await transaction
        .select({ status: menaWhatsAppGroupJids.status })
        .from(menaWhatsAppGroupJids)
        .where(
          and(
            eq(menaWhatsAppGroupJids.workspaceId, workspaceId),
            eq(menaWhatsAppGroupJids.instanceName, instanceName),
            eq(menaWhatsAppGroupJids.groupId, groupId),
          ),
        )
        .limit(1);
      groupVerified = groupStatusRow?.status === "verified";
    }
    if (
      saved && saved.source !== "archive" &&
      saved.messageStatus === "received" &&
      groupVerified &&
      shouldAutoExtractProducts &&
      !isEmptyWhatsAppAlbumContainer(effectiveRow)
    ) {
      const hasText = Boolean(
        effectiveRow.textBody?.trim() || effectiveRow.caption?.trim(),
      );
      const hasMedia = Boolean(effectiveRow.mediaAvailable);
      if (hasText || hasMedia) {
        await transaction
          .insert(whatsappProductExtractionJobs)
          .values(
            buildInitialWhatsAppProductExtractionJobValues({
              ownerId,
              workspaceId,
              messageId: saved.id,
              intent: "automatic",
              now: new Date(),
              messageTimestamp: effectiveRow.messageTimestamp,
              hasText,
              mediaAvailable: hasMedia,
              mediaGroupId: effectiveRow.mediaGroupId,
              mediaGroupSource: effectiveRow.mediaGroupSource,
              settleMs: resolveProductBundleSettleMs(),
              albumSettleMs: resolveWhatsAppAlbumSettleMs(),
            }),
          )
          .onConflictDoNothing();
      }
    }
    return saved ?? null;
  });

  if (!savedMessage) {
    return {
      imported: false,
      reason: groupNotSelected ? "GROUP_NOT_SELECTED" : sourceSelected ? "STALE_EDIT" : "GROUP_NOT_FOUND",
    };
  }

  return {
    imported: true,
    selected: sourceSelected,
    messageId: savedMessage.id,
    relatedMessageIds: [...relatedMessageIds],
  };
}

// Cap for the fallback scan used when an Evolution deployment ignores the
// remoteJid filter (50 pages × 100 records per sync run per group).
const WHATSAPP_HISTORY_SCAN_PAGE_CAP = 50;

/**
 * Per-batch shared page cache used when the upstream Evolution instance
 * ignores the remoteJid filter. Because an unfiltered scan returns records
 * from every chat in the same order regardless of which group was queried,
 * sharing those pages across groups in a sync batch avoids N×50 duplicate
 * Evolution requests.
 */
export type WhatsAppHistorySharedScanCache = {
  filterIgnored: boolean;
  pagePromises: Map<number, Promise<unknown[]>>;
};

export function createWhatsAppHistorySharedScanCache(): WhatsAppHistorySharedScanCache {
  return {
    filterIgnored: false,
    pagePromises: new Map(),
  };
}

/** Cooperative controls for a history scan: a liveness beat and a stop check. */
type WhatsAppHistoryFetchControls = {
  /** Called after every page; the caller uses it to prove the run is alive. */
  onPage?: (info: {
    page: number;
    recordCount: number;
  }) => void | Promise<void>;
  /** Returning false stops the scan and keeps whatever was collected. */
  shouldContinue?: () => boolean;
  /** Optional predicate so non-importable records do not consume `maxNewMessages`. */
  isRecordImportable?: (record: unknown) => boolean;
  /** Optional shared cache across groups in the same sync batch. */
  sharedScanCache?: WhatsAppHistorySharedScanCache;
};

async function fetchHistoryForGroup(
  instanceName: string,
  groupJid: string,
  pageSize = 100,
  beforeCursor?: Date,
  maxNewMessages?: number,
  fullyPersistedMessageIds: ReadonlySet<string> = new Set(),
  controls: WhatsAppHistoryFetchControls = {},
): Promise<{
  records: unknown[];
  budgetReached: boolean;
  scanCapReached: boolean;
}> {
  const matchingRecords = new Map<string, unknown>();
  let budgetReached = false;
  let scanCapReached = false;
  let receivedRecordCount = 0;
  let newMessageCount = 0;
  const sharedScanCache = controls.sharedScanCache;
  // When the upstream Evolution deployment ignores the remoteJid filter it
  // returns other chats' messages; the per-record group filter below still
  // keeps only this group's records (checking both JID fields), so one
  // bounded scan replaces both filtered passes. The scan briefly holds
  // unrelated chats of the same merchant in memory — unavoidable while the
  // upstream filter is broken, hence the page cap.
  let filterIgnored = Boolean(sharedScanCache?.filterIgnored);
  let scannedPages = 0;
  const jidFields = filterIgnored
    ? (["remoteJid"] as const)
    : (["remoteJid", "remoteJidAlt"] as const);
  for (const jidField of jidFields) {
    if (budgetReached) break;
    if (filterIgnored && jidField !== "remoteJid") break;
    if (maxNewMessages !== undefined && newMessageCount >= maxNewMessages) {
      break;
    }
    const seenPageRecordIds = new Set<string>();
    const passPages = new Map<number, unknown[]>();
    for (let page = 1; page <= 1000; page += 1) {
      // Checked before the request, not after: a run that is out of budget must
      // not start another 30-second page fetch. What was already collected is
      // kept, and the next sync continues from the advanced cursor.
      if (controls.shouldContinue && !controls.shouldContinue()) {
        budgetReached = true;
        break;
      }
      let records: unknown[];
      if (filterIgnored && sharedScanCache) {
        let pagePromise = sharedScanCache.pagePromises.get(page);
        if (!pagePromise) {
          pagePromise = (async () => {
            const response = await evolutionRequest(
              `chat/findMessages/${encodeURIComponent(instanceName)}`,
              {
                method: "POST",
                body: JSON.stringify(
                  buildWhatsAppHistoryQuery(
                    groupJid,
                    pageSize,
                    "remoteJid",
                    page,
                  ),
                ),
              },
              30_000,
            );
            const extracted = extractWhatsAppHistoryRecords(response);
            if (!extracted) {
              throw new Error("EVOLUTION_HISTORY_INVALID_RESPONSE");
            }
            return extracted;
          })();
          sharedScanCache.pagePromises.set(page, pagePromise);
        }
        try {
          records = await pagePromise;
        } catch (error) {
          if (sharedScanCache.pagePromises.get(page) === pagePromise) {
            sharedScanCache.pagePromises.delete(page);
          }
          throw error;
        }
      } else {
        const response = await evolutionRequest(
          `chat/findMessages/${encodeURIComponent(instanceName)}`,
          {
            method: "POST",
            body: JSON.stringify(
              buildWhatsAppHistoryQuery(groupJid, pageSize, jidField, page),
            ),
          },
          30_000,
        );
        const extracted = extractWhatsAppHistoryRecords(response);
        if (!extracted) {
          throw new Error("EVOLUTION_HISTORY_INVALID_RESPONSE");
        }
        records = extracted;
        passPages.set(page, records);
      }
      receivedRecordCount += records.length;
      if (controls.onPage) {
        await controls.onPage({ page, recordCount: records.length });
      }
      const pageRecordIds = records.map((record) => {
        const envelope = asRecord(record);
        const key = asRecord(envelope?.key);
        return typeof key?.id === "string"
          ? `${String(key.fromMe)}:${key.id}`
          : JSON.stringify(record);
      });
      const newPageRecordIds = pageRecordIds.filter(
        (recordId) => !seenPageRecordIds.has(recordId),
      );
      for (const recordId of newPageRecordIds) {
        seenPageRecordIds.add(recordId);
      }
      if (records.length >= pageSize && newPageRecordIds.length === 0) {
        if (!filterIgnored) {
          throw new Error("EVOLUTION_HISTORY_PAGINATION_STALLED");
        }
        break;
      }
      const matching = filterHistoryRecordsForGroup(records, groupJid);
      if (
        !filterIgnored &&
        isWhatsAppHistoryFilterIgnored(records.length, matching.length)
      ) {
        filterIgnored = true;
        scannedPages = page - 1;
        if (sharedScanCache) {
          sharedScanCache.filterIgnored = true;
          for (const [cachedPage, cachedRecords] of passPages.entries()) {
            if (!sharedScanCache.pagePromises.has(cachedPage)) {
              sharedScanCache.pagePromises.set(
                cachedPage,
                Promise.resolve(cachedRecords),
              );
            }
          }
        }
        logger.warn(
          { instanceName, groupJid, detectedOnPage: page },
          "WHATSAPP_HISTORY_FILTER_IGNORED_FALLING_BACK_TO_SCAN",
        );
      }
      if (filterIgnored) {
        scannedPages += 1;
      }
      const scanPageCapReached =
        filterIgnored && scannedPages >= WHATSAPP_HISTORY_SCAN_PAGE_CAP;
      const scanPastCursor =
        filterIgnored &&
        beforeCursor !== undefined &&
        isWhatsAppHistoryPageBeforeCursor(records, beforeCursor);
      if (scanPageCapReached) {
        scanCapReached = true;
        logger.warn(
          { instanceName, groupJid, scannedPages },
          "WHATSAPP_HISTORY_SCAN_PAGE_CAP_REACHED",
        );
      }
      if (
        !filterIgnored &&
        beforeCursor &&
        isWhatsAppHistoryPageBeforeCursor(matching, beforeCursor)
      ) {
        break;
      }
      for (const record of matching) {
        const envelope = asRecord(record);
        const key = asRecord(envelope?.key);
        const recordId =
          typeof key?.id === "string"
            ? `${String(key.fromMe)}:${key.id}`
            : JSON.stringify(record);
        const isNewRecord = !matchingRecords.has(recordId);
        matchingRecords.set(recordId, record);
        if (
          isNewRecord &&
          isWhatsAppHistoryCandidate(record, fullyPersistedMessageIds) &&
          (!controls.isRecordImportable || controls.isRecordImportable(record))
        ) {
          newMessageCount += 1;
        }
        if (maxNewMessages !== undefined && newMessageCount >= maxNewMessages) {
          break;
        }
      }
      if (maxNewMessages !== undefined && newMessageCount >= maxNewMessages) {
        break;
      }
      if (scanPastCursor || scanPageCapReached) break;
      if (records.length < pageSize) break;
      if (page === 1000) {
        throw new Error("EVOLUTION_HISTORY_PAGINATION_LIMIT");
      }
    }
  }
  if (
    !filterIgnored &&
    !budgetReached &&
    receivedRecordCount > 0 &&
    matchingRecords.size === 0
  ) {
    throw new Error("EVOLUTION_HISTORY_GROUP_MISMATCH");
  }
  if (budgetReached) {
    logger.warn(
      {
        instanceName,
        groupJid,
        receivedRecordCount,
        matchedRecordCount: matchingRecords.size,
      },
      "WHATSAPP_HISTORY_RUN_BUDGET_REACHED",
    );
  }
  return {
    records: [...matchingRecords.values()],
    budgetReached,
    scanCapReached,
  };
}

export async function syncGroupHistory(
  workspaceId: string,
  instanceName: string,
  groupJid: string,
  _groupName: string,
  groupId: string,
  includeHistory = true,
  respectAutoSync = false,
  historyLimit = DEFAULT_WHATSAPP_HISTORY_IMPORT_LIMIT,
  options: {
    sharedScanCache?: WhatsAppHistorySharedScanCache;
    archive?: { since: Date; until: Date; media: boolean; automation: boolean };
  } = {},
): Promise<{
  imported: number;
  skipped: number;
  failed: number;
  status: string;
}> {
  const [connection] = await db
    .select()
    .from(menaWhatsAppConnections)
    .where(
      and(
        eq(menaWhatsAppConnections.workspaceId, workspaceId),
        eq(menaWhatsAppConnections.instanceName, instanceName),
      ),
    )
    .limit(1);
  // An unlinked row's instance name may carry another account's session now;
  // its history is not this workspace's to read.
  if (!connection || !(await mayReactivateWhatsAppConnection(connection))) {
    return { imported: 0, skipped: 0, failed: 0, status: "cancelled" };
  }
  const syncState = await ensureSyncState(
    workspaceId,
    instanceName,
    groupJid,
    groupId,
    connection,
  );
  const [latestMessage] = await db
    .select({
      messageTimestamp: sql<Date | null>`max(${menaWhatsAppMessages.messageTimestamp})`,
    })
    .from(menaWhatsAppMessages)
    .where(
      and(
        eq(menaWhatsAppMessages.workspaceId, workspaceId),
        eq(menaWhatsAppMessages.instanceName, instanceName),
        eq(menaWhatsAppMessages.groupId, groupId),
      ),
    );
  const latestMessageCursor = persistedWhatsAppCursor(
    latestMessage?.messageTimestamp,
  );
  // A newer webhook or a successful insert after a failed one is not proof
  // that history was imported up to that timestamp. The trigger resets counts,
  // so use the saved checkpoint rather than relying on failedCount.
  const checkpoint = persistedWhatsAppCursor(syncState.lastCursor);
  const persistedCursor =
    checkpoint && latestMessageCursor && checkpoint < latestMessageCursor
      ? checkpoint
      : latestMessageCursor ?? checkpoint;
  const syncMode = resolveWhatsAppHistorySyncMode({
    includeHistory,
    persistedCursor,
    historyLimit,
  });
  const effectiveIncludeHistory = syncMode.effectiveIncludeHistory;
  const archive = options.archive;
  const historyCursor = archive?.since ?? syncMode.historyCursor;
  const existingMessages = await db
    .select({
      remoteMessageId: menaWhatsAppMessages.remoteMessageId,
      mediaDownloadStatus: menaWhatsAppMessages.mediaDownloadStatus,
      mediaDownloadError: menaWhatsAppMessages.mediaDownloadError,
      messageTimestamp: menaWhatsAppMessages.messageTimestamp,
    })
    .from(menaWhatsAppMessages)
    .where(
      and(
        eq(menaWhatsAppMessages.workspaceId, workspaceId),
        eq(menaWhatsAppMessages.instanceName, instanceName),
        eq(menaWhatsAppMessages.groupId, groupId),
        ...(effectiveIncludeHistory || !historyCursor
          ? []
          : [
              or(
                gte(menaWhatsAppMessages.messageTimestamp, historyCursor),
                isNull(menaWhatsAppMessages.messageTimestamp),
              ),
            ]),
      ),
    );
  const nowForExpiryCheck = new Date();
  const fullyPersistedMessageIds = new Set(
    existingMessages
      .filter((message) => {
        if (archive) return true; // resume by unseen remote id; media retries have their own queue
        if (
          message.mediaDownloadStatus !== "pending" &&
          message.mediaDownloadStatus !== "failed"
        ) {
          return true;
        }
        // Permanently expired upstream media cannot be recovered by re-importing
        // the message; treat it as settled so subsequent sync runs do not waste
        // historyLimit slots or churn download queues on dead media.
        if (
          message.mediaDownloadStatus === "failed" &&
          isExpiredWhatsAppMediaFailure({
            downloadStatus: message.mediaDownloadStatus,
            failureReason: message.mediaDownloadError,
            messageTimestamp: message.messageTimestamp,
            now: nowForExpiryCheck,
          })
        ) {
          return true;
        }
        return false;
      })
      .map((message) => message.remoteMessageId),
  );
  const releaseActiveSyncState = trackActiveWhatsAppSyncStates([syncState.id]);
  const stats = { imported: 0, skipped: 0, failed: 0, status: "running" };
  const runStartedAt = Date.now();
  const runDeadline = createRunDeadline(resolveSyncRunBudgetMs());
  const heartbeat = createHeartbeat(resolveSyncHeartbeatMs());
  let historyBudgetReached = false;
  let historyScanCapReached = false;
  let fetchedHistoryCount = 0;
  let alreadyPersistedCount = 0;
  const logSyncResult = (fetchedCount: number) => {
    logger.info(
      {
        workspaceId,
        instanceName,
        groupJid,
        status: stats.status,
        fetchedCount,
        alreadyPersistedCount,
        importedCount: stats.imported,
        skippedCount: stats.skipped,
        failedCount: stats.failed,
        historyBudgetReached,
        historyScanCapReached,
        durationMs: Date.now() - runStartedAt,
      },
      "WhatsApp historical sync completed",
    );
  };
  let nextCancelCheck = 0;
  let cancelRequested = false;
  const checkCancellation = async () => {
    if (Date.now() < nextCancelCheck || !syncState.startedAt) return;
    nextCancelCheck = Date.now() + 1000;
    const [state] = await db.select({ lastError: menaWhatsAppSyncStates.lastError })
      .from(menaWhatsAppSyncStates).where(and(
        eq(menaWhatsAppSyncStates.workspaceId, workspaceId),
        eq(menaWhatsAppSyncStates.instanceName, instanceName),
        eq(menaWhatsAppSyncStates.groupId, groupId),
        eq(menaWhatsAppSyncStates.startedAt, syncState.startedAt),
      )).limit(1);
    cancelRequested ||= state?.lastError === "CANCEL_REQUESTED";
  };
  const cancelIfStopped = async (): Promise<boolean> => {
    await checkCancellation();
    if (cancelRequested) {
      stats.status = "cancelled";
      await updateSyncState(workspaceId, instanceName, groupJid, groupId, {
        status: "cancelled", completedAt: new Date(), lastError: null,
        importedCount: stats.imported, skippedCount: stats.skipped, failedCount: stats.failed,
      });
      return true;
    }
    if (
      !respectAutoSync ||
      (await isWhatsAppAutoSyncEnabled(workspaceId, instanceName))
    ) {
      return false;
    }
    stats.status = "cancelled";
    await updateSyncState(workspaceId, instanceName, groupJid, groupId, {
      status: "cancelled",
      completedAt: new Date(),
    });
    return true;
  };
  const isRecordImportable = (record: unknown): boolean => {
    if (archive) {
      const time = getWhatsAppHistoryTimestamp(record);
      if (!time || time < archive.since || time > archive.until) return false;
    }
    const envelope = asRecord(record);
    if (!envelope) return false;
    const message = asRecord(envelope.message) ?? envelope;
    if (isWhatsAppRevokeProtocolMessage(message)) return false;
    const textBody = extractWhatsAppTextFromMessage(message);
    const extractedMedia = extractMediaItemsFromMessage(message);
    const filteredMedia = archive && !archive.media ? [] : filterWhatsAppMediaItems(extractedMedia, {
      syncMessagesEnabled: connection.syncMessagesEnabled,
      syncImagesEnabled: connection.syncImagesEnabled,
      syncVideosEnabled: connection.syncVideosEnabled,
    });
    // Same distinction as the sync path: a client-supplied marker is not album
    // structure. Keeping it here would let an unverified field decide whether a
    // message is imported at all, which is a larger effect than a wrong column.
    const hasAlbumStructure = Boolean(
      isWhatsAppAlbumContainer(message) ||
        hasWhatsAppAlbumAssociation(envelope) ||
        extractWhatsAppMediaGroupExpectedCount(envelope) !== null,
    );
    return shouldSyncWhatsAppMessage(
      connection.syncMessagesEnabled,
      Boolean(textBody),
      extractedMedia.length > 0,
      filteredMedia.length,
      hasAlbumStructure,
    );
  };

  try {
    await updateSyncState(workspaceId, instanceName, groupJid, groupId, {
      status: "running",
      startedAt: syncState.startedAt ?? new Date(),
    });

    if (await cancelIfStopped()) return stats;
    if (isWhatsAppSyncShutdownRequested()) {
      stats.status = "cancelled";
      await updateSyncState(workspaceId, instanceName, groupJid, groupId, {
        status: "cancelled",
        completedAt: new Date(),
      });
      return stats;
    }

    const history = await fetchHistoryForGroup(
      instanceName,
      groupJid,
      100,
      historyCursor,
      syncMode.maxNewMessages,
      fullyPersistedMessageIds,
      {
        shouldContinue: () =>
          !cancelRequested &&
          !runDeadline.expired() &&
          !isWhatsAppSyncShutdownRequested(),
        isRecordImportable,
        sharedScanCache: options.sharedScanCache,
        // The fetch phase can run for minutes without touching the database,
        // and stale-run cancellation in another process only looks at
        // updated_at. Beating once per interval keeps a live run alive without
        // writing on every page.
        onPage: async () => {
          await checkCancellation();
          if (!heartbeat.due()) return;
          heartbeat.beat();
          await updateSyncState(workspaceId, instanceName, groupJid, groupId, {
            status: "running",
          });
        },
      },
    );
    const historyRevokedIds = archive ? new Set<string>() : waDelete.collectWhatsAppHistoryRevokeTargetIds(history.records);
    let messages = archive ? history.records.filter(isRecordImportable) : history.records;
    nextCancelCheck = 0;
    historyBudgetReached = history.budgetReached;
    historyScanCapReached = history.scanCapReached;
    fetchedHistoryCount = messages.length;
    if (!effectiveIncludeHistory && historyCursor) {
      messages = filterWhatsAppHistoryFrom(messages, historyCursor);
    }
    // Catch up to rows already saved by webhooks only after a complete scan.
    const canCatchUp = !effectiveIncludeHistory && !archive && !historyBudgetReached && !historyScanCapReached;
    const catchUp = canCatchUp && latestMessageCursor && persistedCursor && latestMessageCursor > persistedCursor
      ? existingMessages.find((row) => row.messageTimestamp?.getTime() === latestMessageCursor.getTime() &&
          fullyPersistedMessageIds.has(row.remoteMessageId))
      : undefined;
    const candidateMessageCount = messages.length;
    messages = sortWhatsAppHistoryChronologically(
      messages.filter((message) => {
        const messageId = getWhatsAppHistoryMessageId(message);
        return !messageId || !fullyPersistedMessageIds.has(messageId);
      }),
    );
    alreadyPersistedCount = candidateMessageCount - messages.length;
    if (await cancelIfStopped()) return stats;
    if (isWhatsAppSyncShutdownRequested()) {
      stats.status = "cancelled";
      await updateSyncState(workspaceId, instanceName, groupJid, groupId, {
        status: "cancelled",
        completedAt: new Date(),
      });
      return stats;
    }
    if (messages.length === 0) {
      await waDelete.applyWhatsAppHistoryRevokes({ workspaceId, ownerId: connection.ownerId, instanceName, groupId, groupJid, revokedIds: historyRevokedIds });
      stats.status =
        historyBudgetReached || historyScanCapReached
          ? "partial"
          : effectiveIncludeHistory && fetchedHistoryCount === 0
            ? "empty"
            : "complete";
      await updateSyncState(workspaceId, instanceName, groupJid, groupId, {
        status: stats.status,
        lastSyncedAt: new Date(),
        ...(catchUp?.messageTimestamp && { lastCursor: catchUp.messageTimestamp.toISOString(), lastMessageId: catchUp.remoteMessageId }),
        importedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        lastError:
          stats.status === "empty"
            ? "EVOLUTION_HISTORY_EMPTY"
            : historyBudgetReached
              ? "WHATSAPP_HISTORY_RUN_BUDGET_REACHED"
              : historyScanCapReached
                ? "WHATSAPP_HISTORY_SCAN_CAP_REACHED"
                : null,
        completedAt: new Date(),
      });
      logSyncResult(fetchedHistoryCount);
      return stats;
    }

    let firstFailureCode: string | null = null;
    let latestCursor = persistedCursor;
    let latestMessageId = syncState.lastMessageId;
    const cursorUpdates = () => latestCursor
      ? { lastCursor: latestCursor.toISOString(), lastMessageId: latestMessageId }
      : {};
    for (const [index, message] of messages.entries()) {
      if (await cancelIfStopped()) return stats;
      if (isWhatsAppSyncShutdownRequested()) {
        stats.status = "cancelled";
        await updateSyncState(workspaceId, instanceName, groupJid, groupId, {
          status: "cancelled",
          ...cursorUpdates(),
          importedCount: stats.imported,
          skippedCount: stats.skipped,
          failedCount: stats.failed,
          completedAt: new Date(),
        });
        return stats;
      }
      if (runDeadline.expired()) {
        historyBudgetReached = true;
        break;
      }
      const candidate = asRecord(message);
      if (!candidate || waDelete.isWhatsAppHistoryRevokeRecord(candidate)) {
        stats.skipped += 1;
      } else {
        const messageTimestamp = getWhatsAppHistoryTimestamp(candidate);
        try {
          const result = await persistImportedMessage(
            workspaceId, instanceName, groupJid, groupId,
            waDelete.prepareWhatsAppHistoryImportPayload(candidate, getWhatsAppHistoryMessageId(candidate), historyRevokedIds, archive),
            connection, archive,
          );
          if (result.imported) {
            stats.imported += 1;
            if (
              stats.failed === 0 &&
              messageTimestamp &&
              (!latestCursor ||
                messageTimestamp.getTime() >= latestCursor.getTime())
            ) {
              latestCursor = messageTimestamp;
              latestMessageId = getWhatsAppHistoryMessageId(candidate);
            }
          } else {
            stats.skipped += 1;
            if (result.reason === "WHATSAPP_CONNECTION_NOT_FOUND") {
              stats.status = "cancelled";
              await updateSyncState(
                workspaceId,
                instanceName,
                groupJid,
                groupId,
                {
                  status: "cancelled",
                  importedCount: stats.imported,
                  skippedCount: stats.skipped,
                  failedCount: stats.failed,
                  completedAt: new Date(),
                },
              );
              return stats;
            }
            if (result.reason === "GROUP_JID_MISMATCH") {
              await updateSyncState(
                workspaceId,
                instanceName,
                groupJid,
                groupId,
                {
                  status: "failed",
                  lastError: `Ignored message from a different remoteJid than ${groupJid}`,
                  completedAt: new Date(),
                },
              );
              stats.status = "failed";
              return stats;
            }
          }
        } catch (error) {
          // Keep importing later messages, but never checkpoint past a gap.
          // On the initial run there may be no earlier successful message.
          if (!latestCursor && messageTimestamp) {
            latestCursor = messageTimestamp;
            latestMessageId = null;
          }
          // Persist the first gap before later commits can advance max(timestamp).
          // If this write fails, stop rather than leave an unrecoverable gap.
          if (stats.failed === 0 && latestCursor && !archive) {
            await updateSyncState(workspaceId, instanceName, groupJid, groupId, cursorUpdates());
          }
          stats.failed += 1;
          const failureCode = historyImportFailureCode(error);
          firstFailureCode ??= failureCode;
          logger.error(
            {
              workspaceId,
              instanceName,
              groupJid,
              failureCode,
            },
            "WhatsApp historical message import failed",
          );
        }
      }
      if ((index + 1) % 10 === 0 || index === messages.length - 1) {
        await updateSyncState(workspaceId, instanceName, groupJid, groupId, {
          status: "running",
          importedCount: stats.imported,
          skippedCount: stats.skipped,
          failedCount: stats.failed,
        });
      }
    }

    await waDelete.applyWhatsAppHistoryRevokes({ workspaceId, ownerId: connection.ownerId, instanceName, groupId, groupJid, revokedIds: historyRevokedIds });
    nextCancelCheck = 0;
    if (await cancelIfStopped()) return stats;

    const status =
      stats.failed > 0 ||
      historyBudgetReached ||
      historyScanCapReached ||
      (stats.imported === 0 && stats.skipped > 0)
        ? "partial"
        : "complete";
    if (status === "complete" && catchUp?.messageTimestamp &&
        (!latestCursor || catchUp.messageTimestamp > latestCursor)) {
      latestCursor = catchUp.messageTimestamp;
      latestMessageId = catchUp.remoteMessageId;
    }
    await updateSyncState(workspaceId, instanceName, groupJid, groupId, {
      status,
      lastSyncedAt: new Date(),
      ...cursorUpdates(),
      importedCount: stats.imported,
      skippedCount: stats.skipped,
      failedCount: stats.failed,
      lastError:
        stats.failed > 0
          ? (firstFailureCode ?? "WHATSAPP_MESSAGE_IMPORT_FAILED")
          : historyBudgetReached
            ? // Not a fault: the run stopped on its budget and the next sync
            // continues from the cursor this one advanced.
              "WHATSAPP_HISTORY_RUN_BUDGET_REACHED"
            : historyScanCapReached
              ? "WHATSAPP_HISTORY_SCAN_CAP_REACHED"
              : stats.imported === 0 && stats.skipped > 0
                ? "EVOLUTION_HISTORY_MESSAGES_SKIPPED"
                : null,
      completedAt: new Date(),
    });
    stats.status = status;
    logSyncResult(fetchedHistoryCount);
    return stats;
  } catch (error) {
    if (await cancelIfStopped()) return stats;

    const message =
      error instanceof Error ? error.message : "History import failed";
    await updateSyncState(workspaceId, instanceName, groupJid, groupId, {
      status: "failed",
      lastSyncedAt: new Date(),
      importedCount: stats.imported,
      skippedCount: stats.skipped,
      failedCount: stats.failed + 1,
      lastError: message,
      completedAt: new Date(),
    });
    stats.status = "failed";
    logger.error(
      {
        workspaceId,
        instanceName,
        groupJid,
        reason: message,
        durationMs: Date.now() - runStartedAt,
      },
      "WhatsApp historical sync failed",
    );
    return stats;
  } finally {
    releaseActiveSyncState();
  }
}

async function processWhatsAppAutoReplyAsync(input: {
  claimId: string;
  attempts: number;
  connection: typeof menaWhatsAppConnections.$inferSelect;
  instanceName: string;
  remoteJid: string;
  remoteJidHash: string;
  remoteMessageId: string;
  messageTimestamp: Date;
  customerMessage: string;
}): Promise<void> {
  let sendStarted = false;
  // Both replies — the order-intake text and the generated one — leave through
  // the same sequence, which used to be written out twice: mark the event
  // `sending` (so a crash from here on is read as "may have landed"), send,
  // record the outbound message in the conversation, settle the event as sent.
  const deliverReply = async (
    text: string,
    decision: Exclude<AutoReplyPipelineDecision, "withheld"> = "grounded",
  ): Promise<void> => {
    const bodyText = text.trim();
    // Never call the provider with an empty message — the generated reply
    // should already be non-empty by this point, but a redaction/finalize
    // accident must degrade to a stopped event, never to a blank send.
    if (!bodyText) {
      await stopWhatsAppAutoReplyEvent({
        claimId: input.claimId,
        workspaceId: input.connection.workspaceId,
        attempts: input.attempts,
        errorCode: "EMPTY_REPLY_TEXT",
      });
      return;
    }
    // Final gate immediately before the provider call. The webhook persists a
    // STOP without taking this lock, so a consent change that lands while the
    // reply was being generated is still seen here and cancels the send.
    if (
      await isWhatsAppCustomerOptedOut({
        store: whatsAppOptOutStore,
        workspaceId: input.connection.workspaceId,
        customerId: input.remoteJidHash,
      })
    ) {
      await stopWhatsAppAutoReplyEvent({
        claimId: input.claimId,
        workspaceId: input.connection.workspaceId,
        attempts: input.attempts,
        errorCode: "CUSTOMER_OPTED_OUT",
      });
      return;
    }
    // A worker can lose its lease while waiting for the consent lock or AI.
    // Only the still-current attempt may transition to sending.
    const [enabled] = await db
      .select({ autoReplyEnabled: menaWhatsAppConnections.autoReplyEnabled })
      .from(menaWhatsAppConnections)
      .where(
        eq(menaWhatsAppConnections.workspaceId, input.connection.workspaceId),
      )
      .limit(1);
    if (!enabled?.autoReplyEnabled) {
      await db
        .update(menaWhatsAppAutoReplyEvents)
        .set({
          status: "failed",
          errorCode: "AUTO_REPLY_DISABLED",
          leaseExpiresAt: null,
          completedAt: new Date(),
        })
        .where(
          and(
            eq(menaWhatsAppAutoReplyEvents.id, input.claimId),
            eq(
              menaWhatsAppAutoReplyEvents.workspaceId,
              input.connection.workspaceId,
            ),
            eq(menaWhatsAppAutoReplyEvents.status, "processing"),
            eq(menaWhatsAppAutoReplyEvents.attempts, input.attempts),
          ),
        );
      return;
    }
    // Re-check the superseded/ceiling guards right before the send as well —
    // the model may have thought for seconds and a newer message may have
    // arrived since the pre-generation check.
    if (
      await chatHasNewerWaitingWhatsAppAutoReply({
        workspaceId: input.connection.workspaceId,
        instanceName: input.instanceName,
        remoteJidHashes: whatsappDirectConversationKeys(
          input.connection.workspaceId,
          input.instanceName,
          input.remoteJid,
        ),
        claimId: input.claimId,
        messageTimestamp: input.messageTimestamp,
      })
    ) {
      await stopWhatsAppAutoReplyEvent({
        claimId: input.claimId,
        workspaceId: input.connection.workspaceId,
        attempts: input.attempts,
        errorCode: autoReplySupersededCode,
      });
      return;
    }
    if (
      (await countRecentWhatsAppAutoReplies({
        workspaceId: input.connection.workspaceId,
        instanceName: input.instanceName,
        remoteJidHash: input.remoteJidHash,
      })) >= whatsAppAutoReplyHourlyLimit()
    ) {
      await stopWhatsAppAutoReplyEvent({
        claimId: input.claimId,
        workspaceId: input.connection.workspaceId,
        attempts: input.attempts,
        errorCode: autoReplyLoopGuardCode,
      });
      return;
    }
    const [sending] = await db
      .update(menaWhatsAppAutoReplyEvents)
      .set({
        status: "sending",
        leaseExpiresAt: new Date(Date.now() + whatsappAutoReplyLeaseMs),
      })
      .where(
        and(
          eq(menaWhatsAppAutoReplyEvents.id, input.claimId),
          eq(
            menaWhatsAppAutoReplyEvents.workspaceId,
            input.connection.workspaceId,
          ),
          eq(menaWhatsAppAutoReplyEvents.status, "processing"),
          eq(menaWhatsAppAutoReplyEvents.attempts, input.attempts),
          gt(menaWhatsAppAutoReplyEvents.leaseExpiresAt, new Date()),
        ),
      )
      .returning({ id: menaWhatsAppAutoReplyEvents.id });
    if (!sending) return;
    sendStarted = true;
    const replyMessageId = await sendWhatsAppAutoReply(
      input.instanceName,
      input.remoteJid,
      bodyText,
    );
    const sentAt = new Date();
    await db
      .insert(menaWhatsAppDirectMessages)
      .values(
        outboundWhatsAppDirectMessageValues({
          ownerId: input.connection.ownerId,
          workspaceId: input.connection.workspaceId,
          instanceName: input.instanceName,
          remoteJid: input.remoteJid,
          text: bodyText,
          status: "sent",
          messageTimestamp: sentAt,
          providerMessageId: replyMessageId,
        }),
      )
      .onConflictDoNothing();
    await db
      .update(menaWhatsAppAutoReplyEvents)
      .set({
        status: "sent",
        replyMessageId,
        leaseExpiresAt: null,
        completedAt: new Date(),
      })
      .where(
        and(
          eq(menaWhatsAppAutoReplyEvents.id, input.claimId),
          eq(menaWhatsAppAutoReplyEvents.status, "sending"),
          eq(menaWhatsAppAutoReplyEvents.attempts, input.attempts),
          eq(
            menaWhatsAppAutoReplyEvents.workspaceId,
            input.connection.workspaceId,
          ),
        ),
      );
    await recordAutoReplyDecision({
      table: "whatsapp",
      id: input.claimId,
      workspaceId: input.connection.workspaceId,
      decision,
    });
  };
  try {
    if (!isWhatsAppDirectPhoneJid(input.remoteJid)) {
      await stopWhatsAppAutoReplyEvent({
        claimId: input.claimId,
        workspaceId: input.connection.workspaceId,
        attempts: input.attempts,
        errorCode: "WHATSAPP_RECIPIENT_PHONE_REQUIRED",
      });
      return;
    }
    // Re-check the toggle before generating/sending so a merchant who disabled
    // auto replies while the job was pending never gets a reply sent.
    const [latestConnection] = await db
      .select({
        autoReplyEnabled: menaWhatsAppConnections.autoReplyEnabled,
        autoReplyLanguage: menaWhatsAppConnections.autoReplyLanguage,
        autoReplyTone: menaWhatsAppConnections.autoReplyTone,
        autoReplyInstructions: menaWhatsAppConnections.autoReplyInstructions,
      })
      .from(menaWhatsAppConnections)
      .where(
        eq(menaWhatsAppConnections.workspaceId, input.connection.workspaceId),
      )
      .limit(1);

    if (!latestConnection?.autoReplyEnabled) {
      await stopWhatsAppAutoReplyEvent({
        claimId: input.claimId,
        workspaceId: input.connection.workspaceId,
        attempts: input.attempts,
        errorCode: "AUTO_REPLY_DISABLED",
      });
      return;
    }
    // WhatsApp has no messaging window like Meta, so a delayed queue could
    // answer a message from yesterday. Beyond the limit a human takes over.
    if (
      Date.now() - input.messageTimestamp.getTime() >
      whatsAppAutoReplyMaxAgeMs()
    ) {
      await stopWhatsAppAutoReplyEvent({
        claimId: input.claimId,
        workspaceId: input.connection.workspaceId,
        attempts: input.attempts,
        errorCode: whatsAppAutoReplyWindowExpiredCode,
      });
      return;
    }
    if (
      (await countRecentWhatsAppAutoReplies({
        workspaceId: input.connection.workspaceId,
        instanceName: input.instanceName,
        remoteJidHash: input.remoteJidHash,
      })) >= whatsAppAutoReplyHourlyLimit()
    ) {
      await stopWhatsAppAutoReplyEvent({
        claimId: input.claimId,
        workspaceId: input.connection.workspaceId,
        attempts: input.attempts,
        errorCode: autoReplyLoopGuardCode,
      });
      return;
    }

    const consentGate = await withWhatsAppAutomationConsent({
      store: whatsAppOptOutStore,
      lock: whatsAppOptOutLock,
      workspaceId: input.connection.workspaceId,
      customerId: input.remoteJidHash,
      run: async () => {
        const orderIntake = await processWhatsAppOrderIntake({
          ownerId: input.connection.ownerId,
          workspaceId: input.connection.workspaceId,
          instanceName: input.instanceName,
          remoteJid: input.remoteJid,
          remoteJidHash: input.remoteJidHash,
          providerMessageId: input.remoteMessageId,
          text: input.customerMessage,
        });
        if (orderIntake.kind !== "ignored") {
          await deliverReply(orderIntake.text, "grounded");
          return;
        }

        let contextTurns: Array<{
          role: "customer" | "business";
          text: string;
        }> = [];
        try {
          const conversationKeys = whatsappDirectConversationKeys(
            input.connection.workspaceId,
            input.instanceName,
            input.remoteJid,
          );
          const recentMessages = await db
            .select({
              direction: menaWhatsAppDirectMessages.direction,
              encryptedTextBody: menaWhatsAppDirectMessages.encryptedTextBody,
              messageTimestamp: menaWhatsAppDirectMessages.messageTimestamp,
            })
            .from(menaWhatsAppDirectMessages)
            .where(
              and(
                eq(
                  menaWhatsAppDirectMessages.workspaceId,
                  input.connection.workspaceId,
                ),
                eq(menaWhatsAppDirectMessages.instanceName, input.instanceName),
                inArray(
                  menaWhatsAppDirectMessages.remoteJidHash,
                  conversationKeys,
                ),
                gt(menaWhatsAppDirectMessages.expiresAt, new Date()),
              ),
            )
            .orderBy(
              desc(menaWhatsAppDirectMessages.messageTimestamp),
              desc(menaWhatsAppDirectMessages.createdAt),
            )
            .limit(20);

          contextTurns = buildWhatsAppDirectMessageContext(
            recentMessages.reverse().map((message) => ({
              direction: message.direction,
              textBody: decryptWhatsAppDirectMessageValue(
                message.encryptedTextBody,
              ),
              messageTimestamp: message.messageTimestamp,
            })),
            {
              currentTimestamp: input.messageTimestamp ?? new Date(),
              maxTurns: 20,
            },
          );
        } catch (contextError) {
          logger.warn(
            { contextError },
            "Failed to fetch previous WhatsApp conversation history for auto reply",
          );
        }

        let matchingProduct = null;
        let catalogSummary: Awaited<
          ReturnType<typeof resolveAutoReplyCatalogContext>
        >["catalogSummary"] = [];
        let matchingProductCandidates: Awaited<
          ReturnType<typeof resolveAutoReplyCatalogContext>
        >["matchingProductCandidates"] = [];
        let totalVerifiedProducts: number | null = null;
        let isNewArrivalsQuery = false;
        try {
          const searchText = metaPostSearchText(
            input.customerMessage,
            contextTurns,
          );
          const catalogContext = await resolveAutoReplyCatalogContext({
            workspaceId: input.connection.workspaceId,
            currentMessage: input.customerMessage,
            searchText,
            allowBrowseSummary: true,
          });
          matchingProduct = catalogContext.matchingProduct
            ? toWhatsAppAutoReplyProductContext(catalogContext.matchingProduct)
            : null;
          catalogSummary = catalogContext.catalogSummary;
          matchingProductCandidates = catalogContext.matchingProductCandidates;
          totalVerifiedProducts = catalogContext.totalVerifiedProducts;
          isNewArrivalsQuery = catalogContext.isNewArrivalsQuery;
        } catch (productError) {
          logger.warn(
            { productError },
            "Failed to query catalog products for WhatsApp auto reply",
          );
        }

        const generation = await generateWhatsAppAutoReplyDecision(
          input.connection.workspaceId,
          redactWhatsAppPrivateData(input.customerMessage),
          {
            language:
              latestConnection.autoReplyLanguage === "match_customer"
                ? "match_customer"
                : "ar",
            tone:
              latestConnection.autoReplyTone === "concise" ||
              latestConnection.autoReplyTone === "formal"
                ? latestConnection.autoReplyTone
                : "friendly_professional",
            instructions: latestConnection.autoReplyInstructions ?? "",
          },
          contextTurns.map((turn) => ({
            ...turn,
            text: redactWhatsAppPrivateData(turn.text),
          })),
          matchingProduct,
          {
            catalogSummary,
            matchingProductCandidates,
            totalVerifiedProducts,
            isNewArrivalsQuery,
          },
        );
        const reply = generation.text;
        if (generation.decision === "withheld") {
          // Never send an unverified auto reply: record the event as failed
          // with the code, and park the best rejected suggestion as a
          // failed outbound row the merchant can review and resend by hand.
          await stopWhatsAppAutoReplyEvent({
            claimId: input.claimId,
            workspaceId: input.connection.workspaceId,
            attempts: input.attempts,
            errorCode: "AUTO_REPLY_FACTS_UNVERIFIED",
          });
          await recordAutoReplyDecision({
            table: "whatsapp",
            id: input.claimId,
            workspaceId: input.connection.workspaceId,
            decision: "withheld",
          });
          await notifyAutoReplyDraft({
            workspaceId: input.connection.workspaceId,
            channel: "whatsapp",
            // Only feeds the dedupe bucket (route stays /inbox/whatsapp):
            // one alert per chat per hour, not one per workspace.
            conversationId: input.remoteJidHash,
          });
          try {
            await db.insert(menaWhatsAppDirectMessages)
              .values(
                outboundWhatsAppDirectMessageValues({
                  ownerId: input.connection.ownerId,
                  workspaceId: input.connection.workspaceId,
                  instanceName: input.instanceName,
                  remoteJid: input.remoteJid,
                  text: reply,
                  status: "failed",
                  messageTimestamp: new Date(),
                  errorCode: "AUTO_REPLY_FACTS_UNVERIFIED",
                }),
              )
              .onConflictDoNothing();
          } catch (draftError) {
            logger.warn(
              {
                workspaceId: input.connection.workspaceId,
                errorCode:
                  draftError instanceof Error
                    ? draftError.message
                    : "DRAFT_RECORD_FAILED",
              },
              "Failed to record the withheld auto-reply suggestion",
            );
          }
          return;
        }

        await deliverReply(reply, sentAutoReplyDecision(generation.decision));
      },
    });
    if (consentGate.status === "opted_out") {
      await stopWhatsAppAutoReplyEvent({
        claimId: input.claimId,
        workspaceId: input.connection.workspaceId,
        attempts: input.attempts,
        errorCode: "CUSTOMER_OPTED_OUT",
      });
    }
  } catch (error) {
    // A limit that lifts by itself is not a failure: an exhausted AI quota
    // resets next period and a missing provider key is fixed in minutes, while a
    // `failed` row is never claimed again, so the customer's message would lose
    // its reply permanently. The planner keeps such an event `queued`, pushes
    // `next_run_at` out and hands the attempt back; the age check above is what
    // bounds the loop, so a quota that never lifts ends with the conversation
    // handed to a human instead of an event queued forever.
    const plan = planAutoReplyFailure({
      errorCode: whatsAppAutoReplyErrorCode(
        error,
        error instanceof EvolutionApiError,
      ),
      retryable: retryMetaAutoReplyGeneration(error, input.attempts),
      attempts: input.attempts,
      sendStarted,
      quotaPauseMs: whatsAppAutoReplyQuotaPauseMs(),
    });
    const logContext = {
      workspaceId: input.connection.workspaceId,
      instanceName: input.instanceName,
      errorCode: plan.errorCode,
      outcome: plan.kind,
    };
    if (plan.kind === "quota_pause") {
      logger.warn(
        { ...logContext, nextRunAt: plan.nextRunAt.toISOString() },
        "WHATSAPP_AUTO_REPLY_PAUSED_FOR_LIMIT",
      );
    } else {
      logger.error(logContext, "WhatsApp automatic reply failed");
    }
    await db
      .update(menaWhatsAppAutoReplyEvents)
      .set({
        status: plan.status,
        errorCode: plan.errorCode,
        // The attempt was claimed but never spent on a generation, and the
        // column is capped at 3, so it is handed back rather than lost.
        attempts: plan.returnAttempt
          ? sql`GREATEST(${menaWhatsAppAutoReplyEvents.attempts} - 1, 0)`
          : undefined,
        nextRunAt: plan.nextRunAt ?? new Date(),
        leaseExpiresAt: null,
        completedAt: plan.completed ? new Date() : null,
      })
      .where(
        and(
          eq(menaWhatsAppAutoReplyEvents.id, input.claimId),
          eq(
            menaWhatsAppAutoReplyEvents.workspaceId,
            input.connection.workspaceId,
          ),
          eq(menaWhatsAppAutoReplyEvents.attempts, input.attempts),
          eq(menaWhatsAppAutoReplyEvents.status, sendStarted ? "sending" : "processing"),
        ),
      );
  }
}

export async function claimNextWhatsAppAutoReplyEvent() {
  const now = new Date();
  return db.transaction(async (transaction) => {
    const [candidate] = await transaction
      .select()
      .from(menaWhatsAppAutoReplyEvents)
      .where(
        and(
          sql`${menaWhatsAppAutoReplyEvents.attempts} < 3`,
          // Do not let later inbound turns overtake an earlier unfinished turn,
          // including while that earlier row is locked by another worker.
          sql`NOT EXISTS (
            SELECT 1 FROM mena_whatsapp_direct_messages current_message
            JOIN mena_whatsapp_direct_messages earlier
              ON earlier.workspace_id = current_message.workspace_id
              AND earlier.instance_name = current_message.instance_name
              AND earlier.remote_jid_hash = current_message.remote_jid_hash
              AND earlier.direction = 'inbound'
              AND (earlier.message_timestamp, earlier.created_at, earlier.id) <
                  (current_message.message_timestamp, current_message.created_at, current_message.id)
            JOIN mena_whatsapp_auto_reply_events prior
              ON prior.workspace_id = earlier.workspace_id
              AND prior.instance_name = earlier.instance_name
              AND prior.remote_message_id = earlier.provider_message_id
            WHERE current_message.workspace_id = ${menaWhatsAppAutoReplyEvents.workspaceId}
              AND current_message.instance_name = ${menaWhatsAppAutoReplyEvents.instanceName}
              AND current_message.provider_message_id = ${menaWhatsAppAutoReplyEvents.remoteMessageId}
              AND current_message.direction = 'inbound'
              AND prior.status IN ('queued', 'processing', 'sending')
          )`,
          or(
            and(
              eq(menaWhatsAppAutoReplyEvents.status, "queued"),
              lte(menaWhatsAppAutoReplyEvents.nextRunAt, now),
            ),
            and(
              eq(menaWhatsAppAutoReplyEvents.status, "processing"),
              lt(menaWhatsAppAutoReplyEvents.leaseExpiresAt, now),
            ),
          ),
        ),
      )
      .orderBy(asc(menaWhatsAppAutoReplyEvents.nextRunAt))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!candidate || candidate.attempts >= 3) return null;
    const [claimed] = await transaction
      .update(menaWhatsAppAutoReplyEvents)
      .set({
        status: "processing",
        attempts: sql`${menaWhatsAppAutoReplyEvents.attempts} + 1`,
        leaseExpiresAt: new Date(now.getTime() + whatsappAutoReplyLeaseMs),
      })
      .where(eq(menaWhatsAppAutoReplyEvents.id, candidate.id))
      .returning();
    return claimed ?? null;
  });
}

export async function processWhatsAppAutoReplyQueue(
  limit = 5,
): Promise<number> {
  let processed = 0;
  for (let count = 0; count < limit; count += 1) {
    const event = await claimNextWhatsAppAutoReplyEvent();
    if (!event) break;
    const [[connection], [message]] = await Promise.all([
      db
        .select()
        .from(menaWhatsAppConnections)
        .where(
          and(
            eq(menaWhatsAppConnections.workspaceId, event.workspaceId),
            eq(menaWhatsAppConnections.instanceName, event.instanceName),
          ),
        )
        .limit(1),
      db
        .select()
        .from(menaWhatsAppDirectMessages)
        .where(
          and(
            eq(menaWhatsAppDirectMessages.workspaceId, event.workspaceId),
            eq(menaWhatsAppDirectMessages.instanceName, event.instanceName),
            eq(
              menaWhatsAppDirectMessages.providerMessageId,
              event.remoteMessageId,
            ),
            eq(menaWhatsAppDirectMessages.direction, "inbound"),
          ),
        )
        .limit(1),
    ]);
    // An unlinked row's instance name may carry another account's session now,
    // so a reply still waiting in the queue must not go out through it.
    const ownsSession = connection
      ? await mayReactivateWhatsAppConnection(connection)
      : false;
    if (!connection || !ownsSession || !message) {
      await db
        .update(menaWhatsAppAutoReplyEvents)
        .set({
          status: "failed",
          errorCode: !ownsSession
            ? "WHATSAPP_CONNECTION_NOT_FOUND"
            : "WHATSAPP_DIRECT_MESSAGE_NOT_FOUND",
          leaseExpiresAt: null,
          completedAt: new Date(),
        })
        .where(eq(menaWhatsAppAutoReplyEvents.id, event.id));
      processed += 1;
      continue;
    }
    const remoteJid = decryptWhatsAppDirectMessageValue(
      message.encryptedRemoteJid,
    );
    const customerMessage = decryptWhatsAppDirectMessageValue(
      message.encryptedTextBody,
    );
    await processWhatsAppAutoReplyAsync({
      claimId: event.id,
      attempts: event.attempts,
      connection,
      instanceName: event.instanceName,
      remoteJid,
      remoteJidHash: message.remoteJidHash,
      remoteMessageId: event.remoteMessageId,
      messageTimestamp: message.messageTimestamp,
      customerMessage,
    });
    processed += 1;
  }
  return processed;
}

/**
 * True when a newer message in the same chat already has its own waiting
 * reply, so the reply being generated now would answer an older message.
 */
async function chatHasNewerWaitingWhatsAppAutoReply(input: {
  workspaceId: string;
  instanceName: string;
  /** Every key rotation's hash of the chat, because rows written before
   *  ENCRYPTION_KEY was rotated carry the previous key's hash. */
  remoteJidHashes: readonly string[];
  claimId: string;
  messageTimestamp: Date;
}): Promise<boolean> {
  const [newer] = await db
    .select({ id: menaWhatsAppAutoReplyEvents.id })
    .from(menaWhatsAppAutoReplyEvents)
    .innerJoin(
      menaWhatsAppDirectMessages,
      and(
        eq(
          menaWhatsAppDirectMessages.workspaceId,
          menaWhatsAppAutoReplyEvents.workspaceId,
        ),
        eq(
          menaWhatsAppDirectMessages.instanceName,
          menaWhatsAppAutoReplyEvents.instanceName,
        ),
        eq(
          menaWhatsAppDirectMessages.providerMessageId,
          menaWhatsAppAutoReplyEvents.remoteMessageId,
        ),
        eq(menaWhatsAppDirectMessages.direction, "inbound"),
      ),
    )
    .where(
      and(
        eq(menaWhatsAppAutoReplyEvents.workspaceId, input.workspaceId),
        eq(menaWhatsAppAutoReplyEvents.instanceName, input.instanceName),
        inArray(menaWhatsAppDirectMessages.remoteJidHash, [
          ...input.remoteJidHashes,
        ]),
        inArray(menaWhatsAppAutoReplyEvents.status, ["queued", "processing"]),
        gt(menaWhatsAppDirectMessages.messageTimestamp, input.messageTimestamp),
        ne(menaWhatsAppAutoReplyEvents.id, input.claimId),
      ),
    )
    .limit(1);
  return Boolean(newer);
}

/**
 * Ends a claimed auto-reply event without sending anything.
 *
 * Nothing reached the customer, so the event is closed so it cannot be
 * retried; `errorCode` explains why to the inbox.
 */
async function stopWhatsAppAutoReplyEvent(input: {
  claimId: string;
  workspaceId: string;
  attempts?: number;
  errorCode: string;
}): Promise<void> {
  await db
    .update(menaWhatsAppAutoReplyEvents)
    .set({
      status: "failed",
      errorCode: input.errorCode,
      leaseExpiresAt: null,
      completedAt: new Date(),
    })
    .where(
      and(
        eq(menaWhatsAppAutoReplyEvents.id, input.claimId),
        eq(menaWhatsAppAutoReplyEvents.workspaceId, input.workspaceId),
        ...(input.attempts != null
          ? [
              eq(menaWhatsAppAutoReplyEvents.status, "processing"),
              eq(menaWhatsAppAutoReplyEvents.attempts, input.attempts),
            ]
          : []),
      ),
    );
}

/**
 * True when a newer message in the same chat already has its own waiting
 * reply, so the reply being generated now would answer an older message.
 */
/**
 * Automatic replies already sent to this chat during the last hour.
 *
 * Two automated systems greeting each other would otherwise answer forever and
 * spend the workspace AI quota on a conversation no customer ever reads.
 */
async function countRecentWhatsAppAutoReplies(input: {
  workspaceId: string;
  instanceName: string;
  remoteJidHash: string;
}): Promise<number> {
  const since = new Date(Date.now() - 60 * 60 * 1000);
  const [row] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(menaWhatsAppAutoReplyEvents)
    .innerJoin(
      menaWhatsAppDirectMessages,
      and(
        eq(
          menaWhatsAppDirectMessages.workspaceId,
          menaWhatsAppAutoReplyEvents.workspaceId,
        ),
        eq(
          menaWhatsAppDirectMessages.instanceName,
          menaWhatsAppAutoReplyEvents.instanceName,
        ),
        eq(
          menaWhatsAppDirectMessages.providerMessageId,
          menaWhatsAppAutoReplyEvents.remoteMessageId,
        ),
        eq(menaWhatsAppDirectMessages.direction, "inbound"),
      ),
    )
    .where(
      and(
        eq(menaWhatsAppAutoReplyEvents.workspaceId, input.workspaceId),
        eq(menaWhatsAppAutoReplyEvents.instanceName, input.instanceName),
        eq(menaWhatsAppDirectMessages.remoteJidHash, input.remoteJidHash),
        eq(menaWhatsAppAutoReplyEvents.status, "sent"),
        gt(menaWhatsAppAutoReplyEvents.completedAt, since),
      ),
    );
  return row?.total ?? 0;
}

/**
 * Logs one inbound outcome and keeps it in the delivery log.
 *
 * A log line disappears with the deployment; the merchant's question — "did
 * Evolution ever call us?" — needs the answer to still exist hours later. The
 * persisted contexts here carry event names, instance names and hashed
 * conversation keys only, never message text.
 *
 * Recording is fire-and-forget: `recordInboundWebhookAttempt` swallows its own
 * failures, so a broken delivery log can never turn a received message into a
 * failed webhook.
 */
function recordWhatsAppInboundOutcome(
  outcome: InboundWebhookOutcome,
  context: Record<string, unknown> = {},
): void {
  logInboundWebhookOutcome(logger, outcome, context);
  void recordInboundWebhookAttempt({
    platform: "whatsapp",
    event: outcome.event,
    deliveryConfirmed: outcome.deliveryConfirmed,
    workspaceId:
      typeof context.workspaceId === "string" ? context.workspaceId : null,
    instanceName:
      typeof context.instanceName === "string" ? context.instanceName : null,
    context,
  });
}

/** Internal consumer for events authenticated before their durable enqueue. */
export async function processAcceptedWhatsAppWebhookEvent(body: unknown): Promise<void> {
  return processAcceptedWhatsAppWebhookEventInternal(body);
}
async function processAcceptedWhatsAppWebhookEventInternal(body: unknown, pendingDeleteRequeue?: WhatsAppDeleteRequeueBatch): Promise<void> {
  const payload = asRecord(body);
  if (!payload) {
    recordWhatsAppInboundOutcome(
      describeWhatsAppInboundOutcome("PAYLOAD_NOT_OBJECT"),
    );
    return;
  }

  const eventName = normalizeWhatsAppWebhookEventName(
    payload.event ?? payload.type,
  );
  if (!isWhatsAppMessageWebhookEvent(eventName)) {
    recordWhatsAppInboundOutcome(
      describeWhatsAppInboundOutcome("IGNORED_EVENT"),
      { eventName },
    );
    return;
  }

  const webhookBatch = extractWhatsAppWebhookBatch(payload);
  if (webhookBatch) {
    await waDelete.runWithWhatsAppDeleteRequeueBatch(pendingDeleteRequeue, async (batchRequeue) => {
      for (const message of webhookBatch) {
        await processAcceptedWhatsAppWebhookEventInternal({ ...payload, data: message, messages: undefined }, batchRequeue);
      }
    });
    return;
  }

  const payloadData = asRecord(payload.data);
  const key = asRecord(payloadData?.key) ?? asRecord(payload.key);
  const remoteJid =
    normalizeRemoteJid(key?.remoteJid) ??
    normalizeRemoteJid(key?.remoteJidAlt) ??
    normalizeRemoteJid(payload.remoteJid) ??
    normalizeRemoteJid(payloadData?.remoteJid) ??
    normalizeRemoteJid(payloadData?.chatJid) ??
    normalizeRemoteJid(payloadData?.groupJid) ??
    normalizeRemoteJid(payload?.groupJid) ??
    null;

  const instanceName =
    queryString(payload.instance) ??
    queryString(payloadData?.instance) ??
    queryString(key?.instance) ??
    queryString(payload?.instanceName) ??
    null;
  if (!remoteJid || !instanceName) {
    recordWhatsAppInboundOutcome(
      describeWhatsAppInboundOutcome("MISSING_INSTANCE_OR_JID"),
      {
        eventName,
        hasInstance: Boolean(instanceName),
        hasJid: Boolean(remoteJid),
      },
    );
    return;
  }

  const matchingConnections = await db
    .select()
    .from(menaWhatsAppConnections)
    .where(eq(menaWhatsAppConnections.instanceName, instanceName));
  const activeConnections = matchingConnections.filter((conn) =>
    isActiveWhatsAppConnectionStatus(conn.status),
  );
  if (activeConnections.length === 0) {
    recordWhatsAppInboundOutcome(
      describeWhatsAppInboundOutcome(
        matchingConnections.length > 0
          ? "INACTIVE_CONNECTION"
          : "UNKNOWN_INSTANCE",
      ),
      { eventName, instanceName, matches: matchingConnections.length },
    );
    return;
  }
  // Shared-instance model: one Evolution instance may serve multiple
  // workspaces simultaneously.  Deliver the event to every active connection
  // independently so one workspace's failure cannot starve the others.
  const fanoutFailures: Array<{ workspaceId: string; error: unknown }> = [];
  for (const connection of activeConnections) {
    try {
      await processWhatsAppWebhookForConnection({
        payload,
        eventName,
        payloadData,
        key,
        remoteJid: remoteJid!,
        instanceName: instanceName!,
        connection,
        pendingDeleteRequeue,
      });
    } catch (error) {
      fanoutFailures.push({ workspaceId: connection.workspaceId, error });
      logger.error(
        {
          workspaceId: connection.workspaceId,
          instanceName,
          eventName,
        },
        "WHATSAPP_WEBHOOK_FANOUT_CONNECTION_FAILED",
      );
    }
  }
  if (fanoutFailures.length > 0) {
    throw fanoutFailures[0].error;
  }
}

/**
 * Process a single WhatsApp webhook event for one workspace's connection.
 *
 * Extracted from `processAcceptedWhatsAppWebhookEvent` so the shared-instance
 * model can fan the same event out to every workspace that holds an active
 * claim on the instance.  All variables that were locals in the original
 * function arrive via `input`.
 */
/**
 * Process a single WhatsApp webhook event for one workspace's connection.
 *
 * Extracted from `processAcceptedWhatsAppWebhookEvent` so the shared-instance
 * model can fan the same event out to every workspace that holds an active
 * claim on the instance.  All variables that were locals in the original
 * function arrive via `input`.
 */
async function processWhatsAppWebhookForConnection(input: {
  payload: Record<string, unknown>;
  eventName: string | null;
  payloadData: Record<string, unknown> | null;
  key: Record<string, unknown> | null;
  remoteJid: string;
  instanceName: string;
  connection: typeof menaWhatsAppConnections.$inferSelect;
  pendingDeleteRequeue?: WhatsAppDeleteRequeueBatch;
}): Promise<void> {
  const { payload, eventName, payloadData, key, remoteJid, instanceName, connection, pendingDeleteRequeue } = input;

  const eventPayload = asRecord(payloadData ?? payload) ?? payload;
  const eventKey =
    asRecord(eventPayload?.key ?? payloadData?.key) ?? asRecord(payload.key);
  const eventMessage = asRecord(eventPayload?.message);
  const eventMessageKey = asRecord(eventMessage?.key);
  const eventRemoteJid =
    normalizeRemoteJid(eventKey?.remoteJid) ??
    normalizeRemoteJid(eventPayload?.remoteJid) ??
    remoteJid;
  const eventRemoteJidAlt =
    normalizeRemoteJid(eventKey?.remoteJidAlt) ??
    normalizeRemoteJid(eventPayload?.remoteJidAlt) ??
    normalizeRemoteJid(eventMessageKey?.remoteJidAlt) ??
    normalizeRemoteJid(eventMessage?.remoteJidAlt);
  const directRemoteJid = selectWhatsAppDirectJid(
    eventRemoteJid,
    eventRemoteJidAlt,
  );
  const isDirectIncoming =
    eventName === "MESSAGES_UPSERT" &&
    isDirectIncomingWhatsAppMessage({
      fromMe: eventKey?.fromMe ?? eventPayload?.fromMe,
      remoteJid: eventRemoteJid,
      remoteJidAlt: eventRemoteJidAlt,
    });
  const incomingMessageCandidate = isDirectIncoming
    ? (asRecord(eventPayload.message) ?? eventPayload)
    : null;
  const customerMessageText = incomingMessageCandidate
    ? extractWhatsAppTextFromMessage(incomingMessageCandidate)
    : null;
  const isDirectPhoneJid = isWhatsAppDirectPhoneJid(directRemoteJid);
  const optOutCustomerId =
    directRemoteJid && isDirectIncoming && isDirectPhoneJid
      ? whatsappDirectConversationKeys(
          connection.workspaceId,
          instanceName,
          directRemoteJid,
        )[0]!
      : null;
  const consentAction = optOutCustomerId
    ? whatsAppConsentActionForMessage(customerMessageText)
    : null;
  // Persist before any auto-reply decision is made. The original message is
  // still stored below; consent only removes the customer from automation.
  if (consentAction && optOutCustomerId) {
    await recordWhatsAppConsent({
      store: whatsAppOptOutStore,
      ownerId: connection.ownerId,
      workspaceId: connection.workspaceId,
      customerId: optOutCustomerId,
      action: consentAction,
    });
  }
  const storedOptOut = optOutCustomerId
    ? await isWhatsAppCustomerOptedOut({
        store: whatsAppOptOutStore,
        workspaceId: connection.workspaceId,
        customerId: optOutCustomerId,
      })
    : false;
  const customerOptedOut = storedOptOut || consentAction === "opt_out";
  const isConsentCommand = consentAction !== null;
  const isDirectConversationMessage =
    eventName === "MESSAGES_UPSERT" &&
    (isDirectIncoming ||
      (eventKey?.fromMe === true && Boolean(directRemoteJid)));
  const directMessageId =
    typeof eventKey?.id === "string"
      ? eventKey.id
      : typeof eventPayload.id === "string"
        ? eventPayload.id
        : null;
  let directConversationKey: string | null = null;
  let directMessageTimestamp: Date | null = null;
  if (isDirectConversationMessage && directMessageId && directRemoteJid) {
    const direction = eventKey?.fromMe === true ? "outbound" : "inbound";
    const directMessage = eventMessage ?? eventPayload;
    // Only an inbound payload carries the customer's own pushName. Never let
    // an outbound/business name overwrite the stored contact name.
    const directSenderName =
      direction === "inbound"
      ? whatsappDirectSenderNameFromPayload(eventPayload, directMessage)
      : null;
    // A media-only DM has no conversation or caption. Store a typed Arabic
    // placeholder instead of an empty body so the Inbox thread shows that a
    // photo/voice note arrived. Nothing is downloaded or copied here: the body
    // stays encrypted at rest with the same workspace/instance key as before.
    const messageText =
      extractWhatsAppTextFromMessage(directMessage) ??
      whatsappDirectMessagePlaceholder(
        classifyWhatsAppDirectMessage(directMessage, null),
      );
    const messageTimestamp =
      [
        directMessage.messageTimestamp,
        directMessage.timestamp,
        eventPayload.messageTimestamp,
        eventPayload.timestamp,
        directMessage.t,
        eventPayload.t,
      ]
        .map(parseWhatsAppHistoryTimestamp)
        .find((timestamp): timestamp is Date => Boolean(timestamp)) ??
      new Date();
    directMessageTimestamp = messageTimestamp;
    const conversationKey = whatsappDirectConversationKeys(
      connection.workspaceId,
      instanceName,
      directRemoteJid,
    )[0]!;
    directConversationKey = conversationKey;
    const [savedDirectMessage] = await db
      .insert(menaWhatsAppDirectMessages)
      .values({
        id: randomUUID(),
        ownerId: connection.ownerId,
        workspaceId: connection.workspaceId,
        instanceName,
        remoteJidHash: conversationKey,
        encryptedRemoteJid: encryptWhatsAppDirectMessageValue(directRemoteJid),
        providerMessageId: directMessageId,
        senderName: directSenderName,
        direction,
        status: direction === "outbound" ? "sent" : "received",
        encryptedTextBody: encryptWhatsAppDirectMessageValue(
          normalizeWhatsAppDirectMessageText(messageText ?? ""),
        ),
        messageTimestamp,
        expiresAt: whatsappDirectMessageExpiry(messageTimestamp),
      })
      .onConflictDoNothing()
      .returning({
        id: menaWhatsAppDirectMessages.id,
        senderName: menaWhatsAppDirectMessages.senderName,
      });

    // A retried webhook finds the row created by the first delivery. Resolve it
    // by the same stable identity the unique index uses, then let the media
    // store apply its own on-conflict rule per attachment.
    const [directMessageRow] = savedDirectMessage
      ? [savedDirectMessage]
      : await db
          .select({
            id: menaWhatsAppDirectMessages.id,
            senderName: menaWhatsAppDirectMessages.senderName,
          })
          .from(menaWhatsAppDirectMessages)
          .where(
            and(
              eq(
                menaWhatsAppDirectMessages.workspaceId,
                connection.workspaceId,
              ),
              eq(menaWhatsAppDirectMessages.instanceName, instanceName),
              eq(menaWhatsAppDirectMessages.remoteJidHash, conversationKey),
              eq(menaWhatsAppDirectMessages.providerMessageId, directMessageId),
            ),
          )
          .limit(1);
    if (directMessageRow) {
      // A redelivered payload can carry a name the first delivery lacked. Only
      // this nullable display column changes — never the conversation key,
      // ownership, body, direction or provider message id.
      if (
        directSenderName &&
        directMessageRow.senderName !== directSenderName
      ) {
        await db
          .update(menaWhatsAppDirectMessages)
          .set({ senderName: directSenderName })
          .where(
            and(
              eq(menaWhatsAppDirectMessages.id, directMessageRow.id),
              eq(
                menaWhatsAppDirectMessages.workspaceId,
                connection.workspaceId,
              ),
              eq(menaWhatsAppDirectMessages.instanceName, instanceName),
            ),
          );
      }
      const directMediaMessageKey = {
        ...(eventKey ?? {}),
        id: directMessageId,
        remoteJid: eventRemoteJid ?? directRemoteJid,
        ...(eventRemoteJidAlt ? { remoteJidAlt: eventRemoteJidAlt } : {}),
      };
      try {
        await storeWhatsAppDirectMediaForMessage({
          ownerId: connection.ownerId,
          workspaceId: connection.workspaceId,
          instanceName,
          directMessageId: directMessageRow.id,
          providerMessageId: directMessageId,
          remoteJidHash: conversationKey,
          message: directMessage as Record<string, unknown>,
          messageKey: directMediaMessageKey,
          connection,
        });
      } catch (error) {
        // The text was saved successfully. Media is a best-effort enrichment,
        // and its failure is diagnosable from the pending/failed media row.
        logger.warn(
          { error, instanceName, providerMessageId: directMessageId },
          "WhatsApp direct media could not be queued",
        );
      }
    }
  }
  const remoteMessageId =
    typeof eventKey?.id === "string"
      ? eventKey.id
      : typeof eventPayload.id === "string"
        ? eventPayload.id
        : "";
  const autoReplyDecision = shouldQueueWhatsAppAutoReply({
    eventName,
    autoReplyEnabled: connection.autoReplyEnabled,
    customerOptedOut,
    isConsentCommand,
    messageTimestamp: directMessageTimestamp,
    isDirectIncoming,
    isPhoneJid: isDirectPhoneJid,
    hasMessageCandidate: Boolean(incomingMessageCandidate),
    customerMessageText: incomingMessageCandidate
      ? extractWhatsAppTextFromMessage(incomingMessageCandidate)
      : null,
    remoteMessageId,
  });
  if (!autoReplyDecision.shouldQueue && isDirectIncoming && isDirectPhoneJid) {
    // A real customer message that produced no reply is the one case an
    // operator must be able to find in the log, with the reason next to it.
    recordWhatsAppInboundOutcome(
      describeWhatsAppAutoReplySkip(autoReplyDecision.reason),
      {
        workspaceId: connection.workspaceId,
        instanceName,
        eventName,
        autoReplyEnabled: connection.autoReplyEnabled,
        conversationKey: directConversationKey,
      },
    );
  }
  if (eventName === "MESSAGES_UPSERT") {
    recordWhatsAppInboundOutcome(describeWhatsAppInboundOutcome("PROCESSED"), {
        workspaceId: connection.workspaceId,
        instanceName,
        eventName,
        directIncoming: isDirectIncoming,
        autoReplyQueued: autoReplyDecision.shouldQueue,
    });
  }
  if (autoReplyDecision.shouldQueue) {
    const customerMessage = extractWhatsAppTextFromMessage(
      incomingMessageCandidate!,
    );
    if (customerMessage && remoteMessageId) {
      const nextRunAt = autoReplyNextRunAt();
      await db
        .insert(menaWhatsAppAutoReplyEvents)
        .values({
          id: randomUUID(),
          ownerId: connection.ownerId,
          workspaceId: connection.workspaceId,
          instanceName,
          remoteMessageId,
          status: "queued",
          nextRunAt,
        })
        .onConflictDoNothing();
    }
  } else if (
    // A direct customer message that no automatic reply will answer, which is
    // exactly when the merchant has to be told: either automatic replies are
    // switched off for this connection, or this customer asked for a human.
    // Messages too old to answer are excluded — those arrive from a backlog
    // sync, where the customer is not waiting, and alerting on them turns one
    // reconnect into a wall of notifications.
    autoReplyDecision.notifyMerchant
  ) {
    // `directConversationKey` is an HMAC-SHA256 of workspace, instance and JID
    // keyed by ENCRYPTION_KEY, so it identifies the conversation for throttling
    // without revealing the phone number. Message text is deliberately not
    // included: WhatsApp bodies and JIDs are encrypted at rest in this schema,
    // and copying plaintext into an alert that travels through Expo's servers
    // would undo that. Meta inbox text is stored in plaintext, which is why the
    // Meta path does include a preview.
    await notifyCustomerMessage({
      workspaceId: connection.workspaceId,
      conversationId: directConversationKey,
    });
  }

  const messageCandidate = asRecord(eventPayload.message) ?? eventPayload;
  const isDeleteEvent = waDelete.isWhatsAppDeleteOrRevokeEvent(eventName, eventPayload, messageCandidate);
  if (!connection.autoSyncEnabled && !isDeleteEvent) return;

  const groupJidCandidates = getWhatsAppWebhookGroupJidCandidates(
    eventRemoteJid,
    eventRemoteJidAlt,
    remoteJid,
  );
  const [existingGroupIdentity] = await db
    .select({
      groupId: menaWhatsAppGroupJids.groupId,
      groupJid: menaWhatsAppGroupJids.groupJid,
    })
    .from(menaWhatsAppGroupJids)
    .where(
      and(
        eq(menaWhatsAppGroupJids.workspaceId, connection.workspaceId),
        eq(menaWhatsAppGroupJids.instanceName, instanceName),
        inArray(menaWhatsAppGroupJids.groupJid, groupJidCandidates),
      ),
    )
    .limit(1);
  const groupIdentity: { groupId: string; groupJid: string } | null = existingGroupIdentity ?? null;
  if (!groupIdentity) {
    if (isDeleteEvent && isWhatsAppDirectPhoneJid(directRemoteJid)) {
      logger.info({ workspaceId: connection.workspaceId, instanceName, eventName, conversationKey: directConversationKey }, "WHATSAPP_DIRECT_MESSAGE_DELETE_DEFERRED");
    }
    // Selection-gated ingestion: an unknown group cannot hold a merchant
    // selection (selections key on the registered group row), so its live
    // events are dropped — not auto-registered and retained. The group
    // enters the directory when the merchant opens the groups list
    // (reconcileWhatsAppGroupDirectory); selecting it there opens the gate
    // in persistImportedMessage and history sync backfills what came before.
    // Direct-chat JIDs never reach group storage either way.
    logger.debug(
      { workspaceId: connection.workspaceId, instanceName, remoteJid },
      "WHATSAPP_WEBHOOK_GROUP_NOT_SELECTED",
    );
    return;
  }
  if (isDeleteEvent) {
    await waDelete.handleWhatsAppWebhookGroupDelete({
      workspaceId: connection.workspaceId, ownerId: connection.ownerId, instanceName, groupId: groupIdentity.groupId, groupJid: groupIdentity.groupJid,
      eventName, eventKey, eventPayload, messageCandidate, pendingRequeue: pendingDeleteRequeue,
    });
    return;
  }

  if (
    eventName !== "MESSAGES_UPSERT" &&
    eventName !== "MESSAGES_SET" &&
    eventName !== "MESSAGES_UPDATE"
  )
    return;

  if (!messageCandidate) return;
  const candidateRecord = asRecord(messageCandidate) ?? {};
  if (
    eventName === "MESSAGES_UPDATE" &&
    !hasWhatsAppMessageContent(candidateRecord)
  )
    return;
  const resolvedWebhookMessageId = extractWhatsAppWebhookMessageId(
    eventKey,
    eventPayload,
    candidateRecord,
  );
  const persisted = await persistImportedMessage(
    connection.workspaceId,
    instanceName,
    groupIdentity.groupJid,
    groupIdentity.groupId,
    {
      ...eventPayload,
      ...candidateRecord,
      message: candidateRecord,
      source: "webhook",
      key: {
        ...eventKey,
        id: resolvedWebhookMessageId ?? eventKey?.id,
        remoteJid: eventKey?.remoteJid ?? groupIdentity.groupJid,
      },
      messageStatus: "received",
    },
    connection,
    undefined,
    { requireSelection: true },
  );

  if (!persisted.imported) {
    if (persisted.reason === "STALE_EDIT") return;
    if (persisted.reason === "GROUP_NOT_SELECTED") {
      // Routine for every live event in an unselected group — debug, not warn,
      // or a busy inbox floods the log with expected drops.
      logger.debug({ instanceName, workspaceId: connection.workspaceId, remoteJid },
        "WHATSAPP_WEBHOOK_GROUP_NOT_SELECTED");
    } else {
      logger.warn(
        {
          instanceName,
          ownerId: connection.ownerId,
          remoteJid,
          reason: persisted.reason,
        },
        "Ignored webhook event outside allowed group scope",
      );
    }
    return;
  }
}
