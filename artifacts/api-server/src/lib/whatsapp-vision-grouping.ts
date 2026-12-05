/**
 * whatsapp-vision-grouping.ts
 *
 * Content-based grouping for one WhatsApp group: read the photos, compare what
 * they say with the ads next to them, and link the ones that are sure.
 *
 * The time-and-sender rules in `whatsapp-association-suggestions.ts` answer
 * «which text was posted just before this photo?». That is the right question
 * for one offer at a time and the wrong one for a merchant who posts five
 * offers in the same minute — the last text claims every photo. This pass asks
 * the photo instead: a brand, a model code, the words printed on it.
 *
 * It is on by default (`visionGroupingMode`): a deployment needs no environment
 * variable for photos to be grouped with the ads they belong to.
 *
 * - live (the default) — the sure decisions are written through
 *   `decideWhatsAppContentAssociation` as `whatsapp-vision-match`, so every
 *   guard that protects a merchant's own decision (a rejection, a conflicting
 *   bundle, the member limit) protects this one too.
 * - shadow — read, compare, log what would be linked. No association is
 *   written, no extraction is re-armed, no suggestion changes. The only thing
 *   that leaves the process is the log line.
 *
 * Cost is bounded four ways, because it is on for every workspace: a photo is
 * read once and cached by its content hash (in memory in shadow mode, in
 * `mena_whatsapp_image_fingerprints` in live mode), a group reads at most eight
 * new photos per pass, a workspace pass makes at most four model calls, and a
 * workspace whose model call just failed waits fifteen minutes before another.
 * A quota error or a missing table stops the pass for that group with a
 * warning; it never fails the queue pass around it.
 */

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import {
  db,
  menaWhatsAppImageFingerprints,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
} from "@workspace/db";

import type { AiProviderOptions } from "./ai-provider.ts";
import { MAX_AI_IMAGES_PER_CALL, type AiImage } from "./ai-image-validation.ts";
import { resolvePurposeModelOverrides } from "./ai-provider-fallback.ts";
import { callMeteredAiProvider, textAiProviderOptions } from "./metered-ai-provider.ts";
import { logger } from "./logger.ts";
import {
  MAX_VISION_SOURCE_BYTES,
  prepareVisionImage,
  readStoredVisionMedia,
  visionMediaStorageLocator,
} from "./product-vision-extraction.ts";
import type { WhatsAppSuggestionMessage } from "./whatsapp-association-suggestions.ts";
import {
  decideWhatsAppContentAssociation,
  getWhatsAppContentAssociationDecisions,
  WhatsAppContentAssociationError,
} from "./whatsapp-content-associations.ts";
import {
  imageFingerprintKey,
  normalizeWhatsAppImageFingerprints,
  parseStoredWhatsAppImageFingerprint,
  visionGroupingMode,
  WHATSAPP_IMAGE_FINGERPRINT_INSTRUCTION,
  WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION,
  WHATSAPP_IMAGE_FINGERPRINT_SCHEMA,
  WHATSAPP_IMAGE_FINGERPRINT_USER_TEXT,
  type WhatsAppImageFingerprint,
  type WhatsAppVisionGroupingMode,
} from "./whatsapp-image-fingerprint.ts";
import {
  groupVisionMatchDecisions,
  matchWhatsAppImagesToTexts,
  VISION_AUTO_LINK_MAX_AFTER_MS,
  VISION_AUTO_LINK_MAX_BEFORE_MS,
  visionLinkBlockReason,
  type VisionMatchImage,
  type VisionMatchText,
} from "./whatsapp-vision-matching.ts";
import {
  resolveWhatsAppSenderWithAliases,
  sameWhatsAppSender,
} from "./whatsapp-message-sender.ts";
import { getWhatsAppSenderAliasMap } from "./whatsapp-sender-registry.ts";
import { readMediaObject } from "./whatsapp-media-storage.ts";

/** `decidedBy` of every edge this pass writes. */
export const WHATSAPP_VISION_MATCH_DECIDED_BY = "whatsapp-vision-match";

/** New photos one group may send to a model in a single pass. */
export const WHATSAPP_VISION_GROUPING_MAX_NEW_IMAGES_PER_GROUP = 8;

/** Model calls one workspace pass may spend on fingerprints. */
export const WHATSAPP_VISION_GROUPING_MAX_CALLS_PER_PASS = 4;

/** The same decision set is not logged again for this long. */
const LOG_REPEAT_INTERVAL_MS = 30 * 60_000;
/** How long a workspace waits after a failed model call before another. */
const FINGERPRINT_CALL_BACKOFF_MS = 15 * 60_000;
const STATE_LIMIT = 1000;

/** One reading of one photo, with the model that produced it. */
type Reading = {
  fingerprint: WhatsAppImageFingerprint;
  provider: string;
  model: string;
};

const readingCache = new Map<string, Reading>();
const lastLoggedByGroup = new Map<string, { signature: string; at: number }>();
const fingerprintCallBlockedUntil = new Map<string, number>();

/** Test seam: forget every cached reading, backoff and log throttle. */
export function resetWhatsAppVisionGroupingState(): void {
  readingCache.clear();
  lastLoggedByGroup.clear();
  fingerprintCallBlockedUntil.clear();
}

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.size >= STATE_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

export type WhatsAppVisionGroupingBudget = { remainingCalls: number };

export type WhatsAppVisionGroupingResult = {
  mode: WhatsAppVisionGroupingMode;
  /** Stored photos of the window that could be compared. */
  images: number;
  /** Photos sent to a model in this pass. */
  read: number;
  /** Photos answered from a cache instead of a model call. */
  reused: number;
  /** Photos (or albums) that would be linked / need review / stay alone. */
  auto: number;
  review: number;
  orphan: number;
  /** Message ids of the edges written. Empty in shadow mode, always. */
  linked: string[];
};

type MediaRow = {
  id: string;
  ownerId: string;
  messageId: string;
  mediaType: string;
  mimeType: string | null;
  sizeBytes: number | null;
  downloadStatus: string;
  storageProvider: string;
  storageKey: string;
  storagePath: string;
  mediaIndex: number;
  sha256: string | null;
};

function isComparableImage(row: MediaRow): boolean {
  const type = row.mediaType?.toLowerCase() ?? "";
  const mime = row.mimeType?.toLowerCase() ?? "";
  return (type === "image" || mime.startsWith("image/")) &&
    row.downloadStatus === "stored" &&
    visionMediaStorageLocator(row) !== null &&
    (row.sizeBytes === null ||
      (row.sizeBytes > 0 && row.sizeBytes <= MAX_VISION_SOURCE_BYTES));
}

async function readStoredObject(locator: {
  provider: "supabase" | "local";
  locator: string;
}): Promise<Buffer> {
  return locator.provider === "supabase"
    ? readMediaObject(locator.locator)
    : readFile(locator.locator);
}

function messageTimeMs(message: WhatsAppSuggestionMessage): number {
  const original = message.messageTimestamp
    ? Date.parse(message.messageTimestamp)
    : Number.NaN;
  if (Number.isFinite(original)) return original;
  const created = Date.parse(message.createdAt);
  return Number.isFinite(created) ? created : Number.NaN;
}

function hasStoredMedia(message: WhatsAppSuggestionMessage): boolean {
  return message.storedMediaCount !== undefined
    ? message.storedMediaCount > 0
    : message.mediaAvailable || message.mediaCount > 0;
}

function messageText(message: WhatsAppSuggestionMessage): string {
  return message.textBody?.trim() || message.caption?.trim() || "";
}

async function persistReading(
  scope: { workspaceId: string; instanceName: string; groupId: string },
  row: MediaRow,
  key: string,
  reading: Reading,
): Promise<void> {
  await db
    .insert(menaWhatsAppImageFingerprints)
    .values({
      id: randomUUID(),
      ownerId: row.ownerId,
      workspaceId: scope.workspaceId,
      mediaId: row.id,
      messageId: row.messageId,
      imageSha256: key,
      promptVersion: WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION,
      fingerprint: reading.fingerprint,
      provider: reading.provider,
      model: reading.model,
    })
    .onConflictDoUpdate({
      target: [
        menaWhatsAppImageFingerprints.workspaceId,
        menaWhatsAppImageFingerprints.mediaId,
      ],
      set: {
        imageSha256: key,
        promptVersion: WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION,
        fingerprint: reading.fingerprint,
        provider: reading.provider,
        model: reading.model,
        updatedAt: new Date(),
      },
    });
}

/**
 * Reads the photos of one group and links the sure ones to their ads.
 *
 * `budget` is shared by every group of a workspace pass so the call limit is a
 * property of the pass, not of one group. The function never throws: a group
 * that cannot be read is a warning, not a reason to stop the queue pass.
 */
export async function runWhatsAppVisionGroupingForGroup(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
  messages: readonly WhatsAppSuggestionMessage[];
  mode?: WhatsAppVisionGroupingMode;
  budget?: WhatsAppVisionGroupingBudget;
}): Promise<WhatsAppVisionGroupingResult> {
  const mode = input.mode ?? visionGroupingMode();
  const result: WhatsAppVisionGroupingResult = {
    mode,
    images: 0,
    read: 0,
    reused: 0,
    auto: 0,
    review: 0,
    orphan: 0,
    linked: [],
  };
  if (mode === "off" || input.messages.length < 2) return result;
  const budget = input.budget ?? {
    remainingCalls: WHATSAPP_VISION_GROUPING_MAX_CALLS_PER_PASS,
  };
  const scope = {
    workspaceId: input.workspaceId,
    instanceName: input.instanceName,
    groupId: input.groupId,
  };
  try {
    const messageOrder = new Map(input.messages.map((message, index) => [message.id, index]));
    const rows: MediaRow[] = (await db
      .select({
        id: menaWhatsAppMessageMedia.id,
        ownerId: menaWhatsAppMessageMedia.ownerId,
        messageId: menaWhatsAppMessageMedia.messageId,
        mediaType: menaWhatsAppMessageMedia.mediaType,
        mimeType: menaWhatsAppMessageMedia.mimeType,
        sizeBytes: menaWhatsAppMessageMedia.sizeBytes,
        downloadStatus: menaWhatsAppMessageMedia.downloadStatus,
        storageProvider: menaWhatsAppMessageMedia.storageProvider,
        storageKey: menaWhatsAppMessageMedia.storageKey,
        storagePath: menaWhatsAppMessageMedia.storagePath,
        mediaIndex: menaWhatsAppMessageMedia.mediaIndex,
        sha256: menaWhatsAppMessageMedia.sha256,
      })
      .from(menaWhatsAppMessageMedia)
      .where(and(
        eq(menaWhatsAppMessageMedia.workspaceId, input.workspaceId),
        inArray(menaWhatsAppMessageMedia.messageId, [...messageOrder.keys()]),
      ))
      .orderBy(asc(menaWhatsAppMessageMedia.messageId), asc(menaWhatsAppMessageMedia.mediaIndex)))
      .filter((row) => messageOrder.has(row.messageId) && isComparableImage(row))
      .sort((left, right) =>
        (messageOrder.get(left.messageId) ?? 0) - (messageOrder.get(right.messageId) ?? 0) ||
        left.mediaIndex - right.mediaIndex ||
        left.id.localeCompare(right.id));
    result.images = rows.length;
    if (rows.length === 0) return result;

    const readingByMediaId = new Map<string, Reading>();
    // Live mode cannot link what it cannot remember: without the fingerprint
    // table the pass still reads and compares, but it writes nothing.
    let storageUsable = true;
    try {
      const stored = await db
        .select({
          mediaId: menaWhatsAppImageFingerprints.mediaId,
          fingerprint: menaWhatsAppImageFingerprints.fingerprint,
          provider: menaWhatsAppImageFingerprints.provider,
          model: menaWhatsAppImageFingerprints.model,
        })
        .from(menaWhatsAppImageFingerprints)
        .where(and(
          eq(menaWhatsAppImageFingerprints.workspaceId, input.workspaceId),
          inArray(menaWhatsAppImageFingerprints.mediaId, rows.map((row) => row.id)),
        ));
      for (const row of stored) {
        const fingerprint = parseStoredWhatsAppImageFingerprint(row.fingerprint);
        if (fingerprint) {
          readingByMediaId.set(row.mediaId, {
            fingerprint,
            provider: row.provider,
            model: row.model,
          });
        }
      }
    } catch (error) {
      // Shadow mode is meant to be tried before anything is trusted, including
      // the migration: without the table the pass still reads and compares, it
      // just cannot reuse a reading from an earlier process.
      storageUsable = false;
      logger.warn(
        { error, ...scope, mode },
        "WHATSAPP_VISION_GROUPING_FINGERPRINT_READ_FAILED",
      );
    }

    const rememberReading = async (
      row: MediaRow,
      key: string,
      reading: Reading,
    ): Promise<void> => {
      readingByMediaId.set(row.id, reading);
      remember(readingCache, key, reading);
      if (mode !== "live" || !storageUsable) return;
      try {
        await persistReading(scope, row, key, reading);
      } catch (error) {
        storageUsable = false;
        logger.warn(
          { error, ...scope, mediaId: row.id },
          "WHATSAPP_VISION_GROUPING_FINGERPRINT_WRITE_FAILED",
        );
      }
    };

    // A reading already paid for is reused before anything is read again: the
    // in-process cache first, then the rows another media row of this
    // workspace stored under the same content hash.
    const wantedByKey = new Map<string, MediaRow[]>();
    for (const row of rows) {
      if (readingByMediaId.has(row.id)) continue;
      const key = imageFingerprintKey(row.sha256);
      if (!key) continue;
      const cached = readingCache.get(key);
      if (cached) {
        result.reused += 1;
        await rememberReading(row, key, cached);
        continue;
      }
      wantedByKey.set(key, [...(wantedByKey.get(key) ?? []), row]);
    }
    if (wantedByKey.size > 0 && storageUsable) {
      try {
        const reused = await db
          .select({
            imageSha256: menaWhatsAppImageFingerprints.imageSha256,
            fingerprint: menaWhatsAppImageFingerprints.fingerprint,
            provider: menaWhatsAppImageFingerprints.provider,
            model: menaWhatsAppImageFingerprints.model,
          })
          .from(menaWhatsAppImageFingerprints)
          .where(and(
            eq(menaWhatsAppImageFingerprints.workspaceId, input.workspaceId),
            inArray(menaWhatsAppImageFingerprints.imageSha256, [...wantedByKey.keys()]),
          ));
        for (const stored of reused) {
          const fingerprint = parseStoredWhatsAppImageFingerprint(stored.fingerprint);
          if (!fingerprint) continue;
          const reading = { fingerprint, provider: stored.provider, model: stored.model };
          for (const row of wantedByKey.get(stored.imageSha256) ?? []) {
            result.reused += 1;
            await rememberReading(row, stored.imageSha256, reading);
          }
        }
      } catch (error) {
        logger.warn(
          { error, ...scope, mode },
          "WHATSAPP_VISION_GROUPING_FINGERPRINT_REUSE_FAILED",
        );
      }
    }

    // What is still missing is read from storage and sent to a model. Bytes are
    // read once: they are both the model input and, when the downloader
    // recorded no hash, the cache key. A provider that just failed is left
    // alone for a while — a missing key, a spent quota or an outage is not
    // fixed by trying again sixty seconds later.
    const pending: { row: MediaRow; key: string; image: AiImage }[] = [];
    const mayCallModel = Date.now() >= (fingerprintCallBlockedUntil.get(input.workspaceId) ?? 0);
    if (mayCallModel) {
      for (const row of rows) {
        if (readingByMediaId.has(row.id)) continue;
        if (pending.length >= WHATSAPP_VISION_GROUPING_MAX_NEW_IMAGES_PER_GROUP) break;
        if (budget.remainingCalls <= 0) break;
        try {
          const buffer = await readStoredVisionMedia(row, readStoredObject);
          const key = imageFingerprintKey(row.sha256, buffer);
          if (!key) continue;
          const cached = readingCache.get(key);
          if (cached) {
            result.reused += 1;
            await rememberReading(row, key, cached);
            continue;
          }
          pending.push({ row, key, image: await prepareVisionImage(buffer, row.mimeType) });
        } catch (error) {
          logger.warn(
            { error, ...scope, mediaId: row.id },
            "WHATSAPP_VISION_GROUPING_IMAGE_READ_FAILED",
          );
        }
      }
    }

    for (let start = 0;
      start < pending.length && budget.remainingCalls > 0;
      start += MAX_AI_IMAGES_PER_CALL) {
      const chunk = pending.slice(start, start + MAX_AI_IMAGES_PER_CALL);
      budget.remainingCalls -= 1;
      try {
        const providerOptions = {
          ...textAiProviderOptions({
            system: WHATSAPP_IMAGE_FINGERPRINT_INSTRUCTION,
            user: WHATSAPP_IMAGE_FINGERPRINT_USER_TEXT,
          }),
          images: chunk.map((item) => item.image),
          openAiResponseFormat: { type: "json_object" },
          geminiResponseFormat: {
            text: {
              mimeType: "application/json",
              schema: WHATSAPP_IMAGE_FINGERPRINT_SCHEMA,
            },
          },
          // `AI_VISION_GROUPING_OPENAI_MODEL` / `AI_VISION_GROUPING_GEMINI_MODEL`
          // pin the reading model independently of chat and extraction.
          ...resolvePurposeModelOverrides("vision_grouping"),
          disableGeminiLiteFallback: true,
          temperature: 0,
          maxTokens: 2000,
          timeoutMs: 60_000,
        } satisfies AiProviderOptions;
        const response = await callMeteredAiProvider(
          input.workspaceId,
          providerOptions,
          undefined,
          { purpose: "vision_grouping" },
        );
        const parsed = normalizeWhatsAppImageFingerprints(response.content, chunk.length);
        for (let index = 0; index < chunk.length; index++) {
          const fingerprint = parsed[index];
          if (!fingerprint) continue;
          result.read += 1;
          await rememberReading(chunk[index].row, chunk[index].key, {
            fingerprint,
            provider: response.provider,
            model: response.model,
          });
        }
      } catch (error) {
        remember(
          fingerprintCallBlockedUntil,
          input.workspaceId,
          Date.now() + FINGERPRINT_CALL_BACKOFF_MS,
        );
        logger.warn(
          { error, ...scope, images: chunk.length },
          "WHATSAPP_VISION_GROUPING_FINGERPRINT_CALL_FAILED",
        );
        break;
      }
    }

    const hasPendingMedia = (message: WhatsAppSuggestionMessage) =>
      (message.pendingMediaCount ?? 0) > 0 ||
      (message.storedMediaCount !== undefined &&
        message.mediaAvailable &&
        message.storedMediaCount === 0 &&
        (message.failedMediaCount ?? 0) === 0);
    const senderAliases = input.groupId
      ? await getWhatsAppSenderAliasMap(input.workspaceId, input.instanceName, input.groupId)
      : undefined;
    const messageById = new Map(input.messages.map((message) => [message.id, message]));
    const texts: VisionMatchText[] = input.messages
      .filter((message) => !hasStoredMedia(message) && !hasPendingMedia(message) && messageText(message))
      .map((message) => ({
        id: message.id,
        text: messageText(message),
        timestampMs: messageTimeMs(message),
        senderId: resolveWhatsAppSenderWithAliases(message.senderId, senderAliases),
      }))
      .filter((text) => Number.isFinite(text.timestampMs));
    const images: VisionMatchImage[] = rows.flatMap((row) => {
      const reading = readingByMediaId.get(row.id);
      const message = messageById.get(row.messageId);
      if (!reading || !message) return [];
      const timestampMs = messageTimeMs(message);
      return Number.isFinite(timestampMs)
        ? [{
            id: row.messageId,
            timestampMs,
            fingerprint: reading.fingerprint,
            senderId: resolveWhatsAppSenderWithAliases(message.senderId, senderAliases),
          }]
        : [];
    });
    if (images.length === 0) return result;

    let allDecisions = matchWhatsAppImagesToTexts(texts, images);
    const orphanImageIds = new Set(
      allDecisions
        .filter((decision) => decision.decision === "orphan")
        .map((decision) => decision.imageId),
    );
    if (orphanImageIds.size > 0) {
      // Second-chance lookup for orphan images whose product ad sits outside
      // the recency window (no extra AI model calls). Bounded to the time range
      // in which an ad could possibly match those orphan images, and filtered
      // to the orphan images' OWN senders so another seller's older ad can
      // never claim the photo.
      const orphanImages = images.filter((image) => orphanImageIds.has(image.id));
      const orphanSenderIds = [...new Set(
        orphanImages
          .map((image) => resolveWhatsAppSenderWithAliases(image.senderId, senderAliases))
          .filter((id): id is string => Boolean(id)),
      )];
      if (orphanSenderIds.length === 0) return result;
      const orphanTimes = orphanImages.map((image) => image.timestampMs);
      const earliestAdMs = Math.min(...orphanTimes) - VISION_AUTO_LINK_MAX_AFTER_MS;
      const latestAdMs = Math.max(...orphanTimes) + VISION_AUTO_LINK_MAX_BEFORE_MS;
      const effectiveTs = sql<Date>`coalesce(${menaWhatsAppMessages.messageTimestamp}, ${menaWhatsAppMessages.createdAt})`;
      const olderRows = await db
        .select()
        .from(menaWhatsAppMessages)
        .where(and(
          eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
          eq(menaWhatsAppMessages.instanceName, input.instanceName),
          eq(menaWhatsAppMessages.groupId, input.groupId),
          eq(menaWhatsAppMessages.messageStatus, "received"),
          eq(menaWhatsAppMessages.mediaAvailable, false),
          gte(effectiveTs, new Date(earliestAdMs)),
          lte(effectiveTs, new Date(latestAdMs)),
        ))
        .orderBy(
          desc(effectiveTs),
          desc(menaWhatsAppMessages.createdAt),
          desc(menaWhatsAppMessages.id),
        )
        .limit(240);
      const olderTextMessages: WhatsAppSuggestionMessage[] = [];
      for (const row of olderRows) {
        if (messageById.has(row.id)) continue;
        if (!orphanSenderIds.some((senderId) => sameWhatsAppSender(senderId, row.senderId, senderAliases))) continue;
        const text = row.textBody?.trim() || row.caption?.trim() || "";
        if (!text) continue;
        const msg: WhatsAppSuggestionMessage = {
          id: row.id,
          remoteMessageId: row.remoteMessageId,
          senderId: resolveWhatsAppSenderWithAliases(row.senderId, senderAliases),
          textBody: row.textBody,
          caption: row.caption,
          mediaAvailable: row.mediaAvailable,
          mediaGroupId: row.mediaGroupId,
          mediaGroupSource: row.mediaGroupSource,
          messageTimestamp: row.messageTimestamp?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
          replyToRemoteId: row.replyToRemoteId,
          mediaCount: 0,
          storedMediaCount: 0,
          pendingMediaCount: 0,
          failedMediaCount: 0,
          expiredMediaCount: 0,
          workspaceId: row.workspaceId,
          instanceName: row.instanceName,
          groupId: row.groupId,
          groupJid: row.groupJid ?? null,
        };
        olderTextMessages.push(msg);
        messageById.set(msg.id, msg);
      }
      if (olderTextMessages.length > 0) {
        const extendedTexts: VisionMatchText[] = [
          ...texts,
          ...olderTextMessages
            .map((message) => ({
              id: message.id,
              text: messageText(message),
              timestampMs: messageTimeMs(message),
              senderId: resolveWhatsAppSenderWithAliases(message.senderId, senderAliases),
            }))
            .filter((text) => Number.isFinite(text.timestampMs)),
        ];
        const retried = new Map(
          matchWhatsAppImagesToTexts(extendedTexts, orphanImages).map((decision) => [
            decision.imageId,
            decision,
          ]),
        );
        allDecisions = allDecisions.map((decision) => retried.get(decision.imageId) ?? decision);
        texts.splice(0, texts.length, ...extendedTexts);
      }
    }

    const groups = groupVisionMatchDecisions(
      allDecisions,
      [...messageById.values()],
    );
    for (const group of groups) {
      result[group.decision.decision] += 1;
    }

    const written = new Set<string>();
    if (mode === "live") {
      if (!storageUsable) {
        logger.warn(
          { ...scope },
          "WHATSAPP_VISION_GROUPING_LINKS_SKIPPED_FINGERPRINT_STORAGE_UNAVAILABLE",
        );
      } else {
        const decisions = await getWhatsAppContentAssociationDecisions(scope);
        const edges = [...decisions].map(([pair, decision]) => {
          const [leftMessageId, rightMessageId] = pair.split("\u0000");
          return { leftMessageId, rightMessageId, decision };
        });
        const textIds = new Set(texts.map((text) => text.id));
        const unknownAcceptedEdgeIds = [...new Set(
          edges.flatMap((edge) =>
            edge.decision === "accepted"
              ? [edge.leftMessageId, edge.rightMessageId]
              : [],
          ),
        )].filter((id) => !messageById.has(id) && !textIds.has(id));
        if (unknownAcceptedEdgeIds.length > 0) {
          const edgePeerRows = await db
            .select({
              id: menaWhatsAppMessages.id,
              textBody: menaWhatsAppMessages.textBody,
              caption: menaWhatsAppMessages.caption,
              mediaAvailable: menaWhatsAppMessages.mediaAvailable,
            })
            .from(menaWhatsAppMessages)
            .where(and(
              eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
              eq(menaWhatsAppMessages.instanceName, input.instanceName),
              eq(menaWhatsAppMessages.groupId, input.groupId),
              inArray(menaWhatsAppMessages.id, unknownAcceptedEdgeIds),
            ));
          for (const peer of edgePeerRows) {
            if (!peer.mediaAvailable || Boolean(peer.textBody?.trim() || peer.caption?.trim())) {
              textIds.add(peer.id);
            }
          }
        }
        for (const group of groups) {
          const textId = group.decision.textId;
          if (group.decision.decision !== "auto" || !textId) continue;
          const textMessage = messageById.get(textId);
          const imageMessage = messageById.get(group.imageId);
          if (!textMessage || !imageMessage) continue;
          // Defense in depth at the write boundary: never persist a vision edge
          // across two different authors (or onto a mixed-sender album).
          if (
            !sameWhatsAppSender(textMessage.senderId, imageMessage.senderId) ||
            group.memberIds.some((memberId) => {
              const member = messageById.get(memberId);
              return member ? !sameWhatsAppSender(member.senderId, textMessage.senderId) : false;
            })
          ) {
            logger.info(
              { ...scope, reason: "different_sender", textId, imageId: group.imageId },
              "WHATSAPP_VISION_GROUPING_LINK_SKIPPED",
            );
            continue;
          }
          const blocked = visionLinkBlockReason({
            textId,
            textRemoteMessageId: textMessage.remoteMessageId,
            imageId: group.imageId,
            imageReplyToRemoteId: imageMessage.replyToRemoteId,
            memberIds: group.memberIds,
            edges,
            textIds,
          });
          if (blocked) {
            logger.info(
              { ...scope, reason: blocked, textId, imageId: group.imageId },
              "WHATSAPP_VISION_GROUPING_LINK_SKIPPED",
            );
            continue;
          }
          try {
            await decideWhatsAppContentAssociation({
              decidedBy: WHATSAPP_VISION_MATCH_DECIDED_BY,
              workspaceId: input.workspaceId,
              firstMessageId: textId,
              secondMessageId: group.imageId,
              decision: "accepted",
            });
            edges.push({
              leftMessageId: textId < group.imageId ? textId : group.imageId,
              rightMessageId: textId < group.imageId ? group.imageId : textId,
              decision: "accepted",
            });
            written.add(group.key);
            result.linked.push(textId, group.imageId);
          } catch (error) {
            if (error instanceof WhatsAppContentAssociationError) {
              logger.info(
                { ...scope, code: error.code, textId, imageId: group.imageId },
                "WHATSAPP_VISION_GROUPING_LINK_REFUSED",
              );
              continue;
            }
            logger.warn(
              { error, ...scope, textId, imageId: group.imageId },
              "WHATSAPP_VISION_GROUPING_LINK_FAILED",
            );
          }
        }
      }
    }

    // A pass that changed nothing and has nothing to say is not logged again.
    if (result.read > 0 || result.auto > 0 || result.review > 0) {
      const signature = JSON.stringify(groups.map((group) => [
        group.key,
        group.decision.textId,
        group.decision.decision,
        group.decision.score,
        written.has(group.key),
      ]));
      const logKey = `${input.workspaceId}\u0000${input.instanceName}\u0000${input.groupId}`;
      const previous = lastLoggedByGroup.get(logKey);
      if (!previous || previous.signature !== signature ||
        Date.now() - previous.at >= LOG_REPEAT_INTERVAL_MS) {
        remember(lastLoggedByGroup, logKey, { signature, at: Date.now() });
        logger.info(
          {
            ...scope,
            mode,
            images: result.images,
            read: result.read,
            reused: result.reused,
            auto: result.auto,
            review: result.review,
            orphan: result.orphan,
            linked: written.size,
            decisions: groups.map((group) => ({
              group: group.key,
              image: group.imageId,
              text: group.decision.textId,
              closestText: group.decision.closestTextId,
              decision: group.decision.decision,
              score: group.decision.score,
              runnerUp: group.decision.runnerUpTextId,
              runnerUpScore: group.decision.runnerUpScore,
              matchedWords: group.decision.matchedWords,
              note: group.decision.note,
              written: written.has(group.key),
            })),
          },
          mode === "shadow"
            ? "WHATSAPP_VISION_GROUPING_SHADOW"
            : "WHATSAPP_VISION_GROUPING_PASS",
        );
      }
    }
    return result;
  } catch (error) {
    logger.warn({ error, ...scope, mode }, "WHATSAPP_VISION_GROUPING_GROUP_FAILED");
    return result;
  }
}
