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
 * - shadow — compare saved readings only, log what would be linked. No association is
 *   written, no extraction is re-armed, no suggestion changes. The only thing
 *   that leaves the process is the log line.
 *
 * Cost is bounded four ways, because it is on for every workspace: a photo is
 * read once and cached by its content hash in `mena_whatsapp_image_fingerprints`, a group reads at most eight
 * new photos per pass, a workspace pass makes at most four model calls, and a
 * workspace whose model call just failed waits before another — fifteen minutes
 * for a provider fault, until the next period for a spent quota, which no
 * retrying brings back. Before the first call of a pass the counters are read,
 * so a share that is already spent pauses the pass without asking the meter at
 * all. A spent quota is logged without a stack trace, because
 * the meter refused before anything was called: it is a billing state, not a
 * fault in this pass. A missing table stops the pass for that group with a
 * warning; neither ever fails the queue pass around it.
 */

import { createHash, randomUUID } from "node:crypto";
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
import {
  callMeteredAiProvider,
  resolveVisionGroupingMaxQuotaShare,
  textAiProviderOptions,
} from "./metered-ai-provider.ts";
import { logger } from "./logger.ts";
import { createLogThrottle } from "./log-throttle.ts";
import {
  MAX_VISION_SOURCE_BYTES,
  prepareVisionImage,
  readStoredVisionMedia,
  visionMediaStorageLocator,
} from "./product-vision-extraction.ts";
import {
  conflictingOfferPrices,
  explicitCategory, extractProductIdentifiers, printedModelCode,
  isOfferDetail,
  isSkippedWhatsAppAlbumVideo,
  incompleteWhatsAppAlbumMembers,
  whatsAppSuggestionGroupKey,
  whatsAppSuggestionMessageTimeMs,
  whatsAppSuggestionMessageText,
  type WhatsAppLinkEvidence,
  type WhatsAppAssociationSuggestion,
  type WhatsAppSuggestionMessage,
} from "./whatsapp-association-suggestions.ts";
import { toWhatsAppSuggestionMessage } from "./whatsapp-association-context.ts";
import { EMPTY_WHATSAPP_ASSOCIATION_MEDIA_SUMMARY } from "./whatsapp-association-media-summary.ts";
import {
  normalizeWhatsAppAssociationPair,
  whatsappAssociationPairKey,
  type WhatsAppContentAssociationDecision,
} from "./whatsapp-content-association-logic.ts";
import {
  resetWhatsAppContentAssociation,
  decideWhatsAppContentAssociation,
  getWhatsAppContentAssociationDecisions,
  WhatsAppContentAssociationError,
} from "./whatsapp-content-associations.ts";
import { persistWhatsAppLinkCandidates } from "./whatsapp-link-candidates.ts";
import {
  readVisionGroupingQuotaHeadroom,
  readVisionGroupingQuotaState,
  writeVisionGroupingQuotaPause,
} from "./whatsapp-vision-quota-pause.ts";
import {
  allowsAutomaticGrouping,
  isVisionGroupingShareSpent,
  planVisionGroupingCallFailure,
  resolveVisionGroupingQuotaPauseMs,
  type VisionGroupingQuotaHeadroom,
} from "./whatsapp-vision-grouping-policy.ts";
import {
  imageFingerprintKey,
  perceptualHash,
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
  buildVisionMatchInputs,
  groupVisionMatchDecisions,
  shadowVisionRank,
  matchWhatsAppImagesToTexts,
  VISION_AUTO_LINK_MAX_AFTER_MS,
  VISION_AUTO_LINK_MAX_BEFORE_MS,
  visionLinkBlockReason,
  visionReviewSuggestions,
  type VisionMatchText,
} from "./whatsapp-vision-matching.ts";
import {
  resolveWhatsAppSenderWithAliases,
  sameWhatsAppSender,
} from "./whatsapp-message-sender.ts";
import {
  getWhatsAppSenderAliasMap,
  senderPolicyBlocksAutoLink,
  type SenderPolicy,
} from "./whatsapp-sender-registry.ts";
import { readMediaObject } from "./whatsapp-media-storage.ts";

/** `decidedBy` of every edge this pass writes. */
export const WHATSAPP_VISION_MATCH_DECIDED_BY = "whatsapp-vision-match";

const REVIEW_CONFLICTS = new Set([
  "category_conflict",
  "nearer_offer",
  "mixed_album",
  "model_conflict",
  "brand_only",
  "price_conflict",
]);

/** New photos one group may send to a model in a single pass. */
export const WHATSAPP_VISION_GROUPING_MAX_NEW_IMAGES_PER_GROUP = 8;

/** Model calls one workspace pass may spend on fingerprints. */
export const WHATSAPP_VISION_GROUPING_MAX_CALLS_PER_PASS = 4;

/** The same decision set is not logged again for this long. */
const LOG_REPEAT_INTERVAL_MS = 30 * 60_000;
const STATE_LIMIT = 1000;

/** One reading of one photo, with the model that produced it. */
type Reading = {
  fingerprint: WhatsAppImageFingerprint;
  provider: string;
  model: string;
};

const inFlight = new Set<string>();
const readingCache = new Map<string, Reading>();
const lastLoggedByGroup = new Map<string, { signature: string; at: number }>();
const fingerprintCallBlockedUntil = new Map<string, number>();
/** Recheck paused quotas without shortening an unrelated provider backoff. */
const QUOTA_RECHECK_MS = 5 * 60_000;
const visionQuotaRecheckAt = new Map<string, number>();
/** Unreadable photos: reported once per media per interval, not once per pass. */
const imageReadFailureThrottle = createLogThrottle(LOG_REPEAT_INTERVAL_MS);

/** Test seam: forget every cached reading, backoff and log throttle. */
export function resetWhatsAppVisionGroupingState(): void {
  readingCache.clear();
  lastLoggedByGroup.clear();
  fingerprintCallBlockedUntil.clear();
  visionQuotaRecheckAt.clear();
  imageReadFailureThrottle.clear();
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
  reviewOnlyIds?: Set<string>;
  visualEvidence?: Map<string, Partial<WhatsAppLinkEvidence>>;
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
  /** Updated group association decisions map when loaded in live mode (reused by time rules). */
  decisions?: Map<string, WhatsAppContentAssociationDecision>;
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
  return (
    (type === "image" || mime.startsWith("image/")) &&
    row.downloadStatus === "stored" &&
    visionMediaStorageLocator(row) !== null &&
    (row.sizeBytes === null ||
      (row.sizeBytes > 0 && row.sizeBytes <= MAX_VISION_SOURCE_BYTES))
  );
}

async function readStoredObject(locator: {
  provider: "supabase" | "r2" | "local";
  locator: string;
}): Promise<Buffer> {
  return locator.provider === "supabase" || locator.provider === "r2"
    ? readMediaObject(locator.locator)
    : readFile(locator.locator);
}

async function persistReading(
  scope: { workspaceId: string; instanceName: string; groupId: string },
  row: MediaRow,
  key: string,
  reading: Reading,
  batch?: { id: string; durationMs: number; size: number },
): Promise<void> {
  // Provenance belongs to the destination media row. A cached copy never
  // inherits a billable batch from the reading it reused.
  const fingerprint = {
    ...reading.fingerprint,
    origin: batch ? "provider" : "cache",
    ...(batch ? { batchId: batch.id, batchMs: batch.durationMs, batchSize: batch.size } : {}),
  };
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
      fingerprint,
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
        fingerprint,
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
  linkAutomation?: "auto" | "suggest";
  budget?: WhatsAppVisionGroupingBudget;
  /** Historical context may contribute stored fingerprints, never new calls. */
  cacheOnlyIds?: ReadonlySet<string>;
  /** Optional preloaded group state from the worker pass. */
  senderAliases?: ReadonlyMap<string, string>;
  senderPolicies?: ReadonlyMap<string, SenderPolicy>;
  decisions?: Map<string, WhatsAppContentAssociationDecision>;
}): Promise<WhatsAppVisionGroupingResult> {
  const mode = input.mode ?? visionGroupingMode();
  const linkAutomation = input.linkAutomation === "suggest" || !allowsAutomaticGrouping(input)
    ? "suggest" : "auto";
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
  const budget = mode === "shadow" ? { remainingCalls: 0 } : input.budget ?? {
    remainingCalls: WHATSAPP_VISION_GROUPING_MAX_CALLS_PER_PASS,
  };
  const scope = {
    workspaceId: input.workspaceId,
    instanceName: input.instanceName,
    groupId: input.groupId,
  };
  const claimed = new Set<string>();
  try {
    const messageOrder = new Map(
      input.messages.map((message, index) => [message.id, index]),
    );
    const media: MediaRow[] = await db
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
      .where(
        and(
          eq(menaWhatsAppMessageMedia.workspaceId, input.workspaceId),
          inArray(menaWhatsAppMessageMedia.messageId, [...messageOrder.keys()]),
        ),
      )
      .orderBy(
        asc(menaWhatsAppMessageMedia.messageId),
        asc(menaWhatsAppMessageMedia.mediaIndex),
      );
    const rows = media
      .filter(
        (row) => messageOrder.has(row.messageId) && isComparableImage(row),
      )
      .sort(
        (left, right) =>
          (messageOrder.get(left.messageId) ?? 0) -
            (messageOrder.get(right.messageId) ?? 0) ||
          left.mediaIndex - right.mediaIndex ||
          left.id.localeCompare(right.id),
      );
    result.images = rows.length;
    const missingAttachments = incompleteWhatsAppAlbumMembers(input.messages);
    const recordCoverage = (
      read: ReadonlyMap<string, Reading>,
      paused = false,
    ) => {
      result.visualEvidence = new Map();
      result.reviewOnlyIds = new Set();
      const byMessage = new Map(input.messages.map((m) => [m.id, m]));
      const counts = new Map<
        string,
        { analyzedImages: number; expectedImages: number }
      >();
      const tracked = new Set(media.map((row) => row.messageId));
      const nonImageAlbumItems = new Map<string, number>();
      for (const row of media) {
        const msg = byMessage.get(row.messageId);
        if (!msg) continue;
        const key = whatsAppSuggestionGroupKey(msg);
        const isImage =
          row.mediaType?.toLowerCase() === "image" ||
          row.mimeType?.toLowerCase().startsWith("image/");
        if (!isImage) {
          if (key.startsWith("album:")) {
            nonImageAlbumItems.set(key, (nonImageAlbumItems.get(key) ?? 0) + 1);
          }
          continue;
        }
        const count = counts.get(key) ?? {
          analyzedImages: 0,
          expectedImages: 0,
        };
        count.expectedImages++;
        if (read.has(row.id)) count.analyzedImages++;
        counts.set(key, count);
      }
      // An announced attachment can precede its media row. Metadata-only
      // album containers have no mediaAvailable flag and do not count.
      const declaredAlbumExpected = new Map<string, number>();
      for (const msg of input.messages) {
        const key = whatsAppSuggestionGroupKey(msg);
        if (key.startsWith("album:")) {
          declaredAlbumExpected.set(
            key,
            Math.max(declaredAlbumExpected.get(key) ?? 0, msg.mediaGroupExpectedCount ?? 0),
          );
          if (isSkippedWhatsAppAlbumVideo(msg)) {
            nonImageAlbumItems.set(key, (nonImageAlbumItems.get(key) ?? 0) + 1);
          }
        }
        if (!msg.mediaAvailable || tracked.has(msg.id)) continue;
        const count = counts.get(key) ?? {
          analyzedImages: 0,
          expectedImages: 0,
        };
        count.expectedImages++;
        counts.set(key, count);
      }
      // Reflect missing protocol-declared album attachments in `expectedImages`
      // so an album missing 1 of 4 photos reports `3/4` instead of `3/3` with
      // `incomplete_album` (excluding stored or skipped non-image siblings).
      for (const [key, declared] of declaredAlbumExpected) {
        const count = counts.get(key);
        if (!count || declared <= 0) continue;
        const expectedImageSlots = Math.max(0, declared - (nonImageAlbumItems.get(key) ?? 0));
        count.expectedImages = Math.max(count.expectedImages, expectedImageSlots);
      }
      for (const msg of input.messages) {
        const key = whatsAppSuggestionGroupKey(msg);
        const count = counts.get(key);
        if (!count) continue;
        const incomplete =
          key.startsWith("album:") &&
          (missingAttachments.has(msg.id) || count.expectedImages > count.analyzedImages);
        if (incomplete) result.reviewOnlyIds.add(msg.id);
        result.visualEvidence.set(msg.id, {
          ...count,
          ...(paused && count.analyzedImages < count.expectedImages
            ? { analysisPaused: true }
            : {}),
          ...(incomplete ? { note: "incomplete_album" } : {}),
        });
      }
    };
    recordCoverage(new Map());
    if (rows.length === 0) return result;

    const readingByMediaId = new Map<string, Reading>();
    // Live mode cannot link what it cannot remember: without the fingerprint
    // table the pass still reads and compares, but it writes nothing.
    let storageUsable = true;
    try {
      const stored = await db
        .select({
          mediaId: menaWhatsAppImageFingerprints.mediaId,
          hash: menaWhatsAppImageFingerprints.imageSha256,
          fingerprint: menaWhatsAppImageFingerprints.fingerprint,
          provider: menaWhatsAppImageFingerprints.provider,
          model: menaWhatsAppImageFingerprints.model,
        })
        .from(menaWhatsAppImageFingerprints)
        .where(
          and(
            eq(menaWhatsAppImageFingerprints.workspaceId, input.workspaceId),
            eq(menaWhatsAppImageFingerprints.promptVersion, WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION),
            inArray(
              menaWhatsAppImageFingerprints.mediaId,
              rows.map((row) => row.id),
            ),
          ),
        );
      const hashes = new Map(rows.map(r => [r.id, imageFingerprintKey(r.sha256)]));
      for (const row of stored) {
        if (hashes.get(row.mediaId) && hashes.get(row.mediaId) !== row.hash) continue;
        const fingerprint = parseStoredWhatsAppImageFingerprint(
          row.fingerprint,
        );
        if (fingerprint) {
          result.reused += 1;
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
      batch?: { id: string; durationMs: number; size: number },
    ): Promise<void> => {
      readingByMediaId.set(row.id, reading);
      remember(readingCache, `${input.workspaceId}:${key}`, reading);
      if (mode !== "live" || !storageUsable) return;
      try {
        await persistReading(scope, row, key, reading, batch);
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
      const cached = readingCache.get(`${input.workspaceId}:${key}`);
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
          .where(
            and(
              eq(menaWhatsAppImageFingerprints.workspaceId, input.workspaceId),
            eq(menaWhatsAppImageFingerprints.promptVersion, WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION),
              inArray(menaWhatsAppImageFingerprints.imageSha256, [
                ...wantedByKey.keys(),
              ]),
            ),
          );
        for (const stored of reused) {
          const fingerprint = parseStoredWhatsAppImageFingerprint(
            stored.fingerprint,
          );
          if (!fingerprint) continue;
          const reading = {
            fingerprint,
            provider: stored.provider,
            model: stored.model,
          };
          for (const row of wantedByKey.get(stored.imageSha256) ?? []) {
            if (readingByMediaId.has(row.id)) continue;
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
    const pending: { row: MediaRow; key: string; image: AiImage; hash: string | null }[] = [];
    const duplicates = new Map<string, MediaRow[]>();
    // Reuse saved evidence, but never spend a new grouping call on a buyer
    // or muted participant. Check both ends of a phone/LID alias.
    const eligibleSender = (row: MediaRow) => {
      const sender = input.messages[messageOrder.get(row.messageId)!]?.senderId;
      return !senderPolicyBlocksAutoLink(sender, input.senderPolicies) &&
        !senderPolicyBlocksAutoLink(resolveWhatsAppSenderWithAliases(sender ?? null, input.senderAliases), input.senderPolicies);
    };
    const pendingRows = () => rows.filter(row => !readingByMediaId.has(row.id) &&
      !input.cacheOnlyIds?.has(row.messageId) && eligibleSender(row));
    const unreadCount = () => pendingRows().length;
    /**
     * One quota pause, whether the meter refused a call or the counters said
     * it would: remembered for this process, recorded for the next one, and
     * logged without an error — a spent quota has none.
     */
    const pauseForQuota = async (
      pausedUntil: Date,
      quota: VisionGroupingQuotaHeadroom | null,
      images: number,
      quotaSource: "meter" | "counters",
    ): Promise<void> => {
      remember(
        fingerprintCallBlockedUntil,
        input.workspaceId,
        pausedUntil.getTime(),
      );
      remember(
        visionQuotaRecheckAt,
        input.workspaceId,
        Date.now() + QUOTA_RECHECK_MS,
      );
      // Kept next to the subscription so the next process inherits the pause
      // instead of discovering it by being refused once more.
      try {
        await writeVisionGroupingQuotaPause(input.workspaceId, pausedUntil);
      } catch (error) {
        // The in-memory pause already protects this process.
        logger.debug(
          { error, ...scope },
          "WHATSAPP_VISION_GROUPING_PAUSE_WRITE_FAILED",
        );
      }
      // No `error` here on purpose: the logger serializes it into a stack
      // trace, and a spent quota has none — the meter refused before the
      // provider was called. The photos are still grouped from the readings
      // already stored until the quota comes back.
      logger.warn(
        {
          ...scope,
          // Every photo still waiting to be read, not just the chunk that
          // was refused: this is what the pause is holding back.
          images,
          // The rejected counter and its matching ceiling, not always the total.
          aiGenerationsUsed: quota?.used,
          visionShareLimit: quota?.shareLimit,
          visionShare: resolveVisionGroupingMaxQuotaShare(),
          resumeAt: pausedUntil.toISOString(),
          // Whether the meter refused a call, or the counters were read before
          // one was made.
          quotaSource,
        },
        "WHATSAPP_VISION_GROUPING_FINGERPRINT_QUOTA_PAUSED",
      );
    };
    // Recheck a quota pause after refunds, upgrades and period changes. The
    // normal pre-call read below handles active workspaces without a timer.
    const recheckAt = visionQuotaRecheckAt.get(input.workspaceId);
    if (mode === "live" && (recheckAt === undefined || Date.now() >= recheckAt)) {
      remember(
        visionQuotaRecheckAt,
        input.workspaceId,
        Date.now() + QUOTA_RECHECK_MS,
      );
      try {
        const state = await readVisionGroupingQuotaState(
          input.workspaceId,
          resolveVisionGroupingMaxQuotaShare(),
        );
        if (state.pausedUntil) {
          remember(
            fingerprintCallBlockedUntil,
            input.workspaceId,
            state.pausedUntil.getTime(),
          );
        } else {
          remember(visionQuotaRecheckAt, input.workspaceId, Infinity);
          if (
            recheckAt !== undefined &&
            state.headroom &&
            !isVisionGroupingShareSpent(state.headroom)
          ) {
            fingerprintCallBlockedUntil.delete(input.workspaceId);
          }
          const unread = unreadCount();
          if (unread > 0 && isVisionGroupingShareSpent(state.headroom)) {
            await pauseForQuota(
              new Date(Date.now() + resolveVisionGroupingQuotaPauseMs()),
              state.headroom,
              unread,
              "counters",
            );
          }
        }
      } catch (error) {
        // The in-memory pause still protects this process, and a column a
        // migration has not added yet must not stop photos from being grouped
        // from the readings already stored. The schema gate reports a database
        // behind its migrations centrally, so this is not logged again here.
        logger.debug(
          { error, ...scope },
          "WHATSAPP_VISION_GROUPING_PAUSE_READ_FAILED",
        );
      }
    }
    let mayCallModel = mode === "live" && storageUsable &&
      Date.now() >= (fingerprintCallBlockedUntil.get(input.workspaceId) ?? 0);
    // Before the first call of the pass the counters are read. A pause expires
    // long before the quota it waits for comes back, so the next call would be
    // refused again — and a refusal costs a row lock, two writes and an
    // exception, where this costs two reads. When they cannot be read the
    // meter decides, as it always does when they say there is room.
    if (mayCallModel && unreadCount() > 0 && budget.remainingCalls > 0) {
      let headroom: VisionGroupingQuotaHeadroom | null = null;
      try {
        headroom = await readVisionGroupingQuotaHeadroom(
          input.workspaceId,
          resolveVisionGroupingMaxQuotaShare(),
        );
      } catch (error) {
        logger.debug(
          { error, ...scope },
          "WHATSAPP_VISION_GROUPING_QUOTA_READ_FAILED",
        );
      }
      if (isVisionGroupingShareSpent(headroom)) {
        mayCallModel = false;
        await pauseForQuota(
          new Date(Date.now() + resolveVisionGroupingQuotaPauseMs()),
          headroom,
          unreadCount(),
          "counters",
        );
      }
    }

    if (mayCallModel && budget.remainingCalls > 0) {
      // Spend the first slots on fresh supplier turns; reserve two slots for
      // the oldest unread photos. Cache-only history never enters this queue.
      const eligible = pendingRows();
      const byId = new Map(input.messages.map(m => [m.id,m]));
      const time = (row: MediaRow) => whatsAppSuggestionMessageTimeMs(byId.get(row.messageId)!);
      const ads = input.messages.filter(m => (whatsAppSuggestionMessageText(m)?.length ?? 0) >= 15);
      const now = Date.now();
      const priority = new Map(eligible.map(row => {
        const message = byId.get(row.messageId)!;
        const nearAd = ads.some(ad => sameWhatsAppSender(ad.senderId,message.senderId) &&
          Math.abs(whatsAppSuggestionMessageTimeMs(ad) - time(row)) <= 600_000);
        return [row.id, now - time(row) > 600_000 ? 3 : nearAd ? 0 : message.mediaGroupId ? 1 : 2];
      }));
      const slots = Math.min(WHATSAPP_VISION_GROUPING_MAX_NEW_IMAGES_PER_GROUP, budget.remainingCalls * MAX_AI_IMAGES_PER_CALL);
      const oldest = [...eligible].sort((a,b) => time(a)-time(b) || a.id.localeCompare(b.id));
      eligible.sort((a,b) => priority.get(a.id)! - priority.get(b.id)! || time(a)-time(b) || a.id.localeCompare(b.id));
      // Give each supplier one turn before a large album takes the entire
      // priority lane. Exact duplicates share a model slot downstream.
      const turns = new Map<string, number>();
      const round = new Map(eligible.map(row => {
        const sender = resolveWhatsAppSenderWithAliases(byId.get(row.messageId)!.senderId, input.senderAliases) ?? "";
        const index = turns.get(sender) ?? 0;
        turns.set(sender, index + 1);
        return [row.id, index];
      }));
      eligible.sort((a,b) => Number(priority.get(a.id) === 3) - Number(priority.get(b.id) === 3) ||
        round.get(a.id)! - round.get(b.id)!);
      const ordered = new Set([...eligible.slice(0,Math.ceil(slots*0.75)),...oldest,...eligible]);
      for (const row of ordered) {
        if (input.cacheOnlyIds?.has(row.messageId)) continue;
        if (readingByMediaId.has(row.id)) continue;
        if (pending.length >= slots)
          break;
        if (budget.remainingCalls <= 0) break;
        try {
          const storedKey = imageFingerprintKey(row.sha256);
          if (storedKey && pending.some((item) => item.key === storedKey)) {
            const copies = duplicates.get(storedKey) ?? [];
            copies.push(row);
            duplicates.set(storedKey, copies);
            continue;
          }
          if (storedKey && inFlight.has(`${input.workspaceId}:${storedKey}`)) continue;
          const buffer = await readStoredVisionMedia(row, readStoredObject);
          const key = imageFingerprintKey(row.sha256, buffer);
          if (!key) continue;
          const cached = readingCache.get(`${input.workspaceId}:${key}`);
          if (cached) {
            result.reused += 1;
            await rememberReading(row, key, cached);
            continue;
          }
          if (pending.some((item) => item.key === key)) {
            const copies = duplicates.get(key) ?? [];
            copies.push(row);
            duplicates.set(key, copies);
            continue;
          }
          // The normal queue driver is lock-protected. Also guard overlapping
          // same-process passes between the asynchronous read and cache write.
          const claim = `${input.workspaceId}:${key}`;
          if (inFlight.has(claim)) continue;
          inFlight.add(claim);
          claimed.add(claim);
          const image = await prepareVisionImage(buffer, row.mimeType);
          const hash = image.dataBase64 ? await perceptualHash(Buffer.from(image.dataBase64,"base64")).catch(() => null) : null;
          pending.push({
            row, key, image, hash,
          });
        } catch (error) {
          // A photo that cannot be read stays unread for as long as its row says
          // "stored", so this would otherwise warn on every pass, for every
          // group, forever — and a storage outage would multiply that by every
          // pending photo. The first warning is the diagnosis; the repeats are
          // the noise.
          if (imageReadFailureThrottle.shouldLog(row.id)) {
            logger.warn(
              { error, ...scope, mediaId: row.id },
              "WHATSAPP_VISION_GROUPING_IMAGE_READ_FAILED",
            );
          }
        }
      }
    }

    for (
      let start = 0;
      start < pending.length && budget.remainingCalls > 0 && mayCallModel;
      start += MAX_AI_IMAGES_PER_CALL
    ) {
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
        const startedAt = Date.now();
        const receivedAgesMs = chunk.map(({row}) => {
          const message = input.messages[messageOrder.get(row.messageId)!];
          return message?.createdAt ? Math.max(0, startedAt - new Date(message.createdAt).getTime()) : null;
        });
        logger.info({ ...scope, receivedAgesMs, images: chunk.length }, "WHATSAPP_VISION_ATTEMPT");
        const response = await callMeteredAiProvider(
          input.workspaceId,
          providerOptions,
          ({ content }) => {
            if (
              !normalizeWhatsAppImageFingerprints(content, chunk.length).some(
                Boolean,
              )
            ) {
              throw new Error("WHATSAPP_VISION_EMPTY_FINGERPRINT_RESPONSE");
            }
          },
          { purpose: "vision_grouping" },
        );
        const batch = { id: randomUUID(), size: chunk.length, durationMs: Math.max(0,Date.now()-startedAt) };
        // Count the metered batch once. A mixed batch is not one charge
        // per participant. Keep raw phone/LID values out of telemetry.
        const suppliers: Record<string,number> = {};
        for (const {row} of chunk) {
          const sender = input.messages[messageOrder.get(row.messageId)!]?.senderId;
          const key = sender ? createHash("sha256").update(JSON.stringify([scope.workspaceId,scope.instanceName,scope.groupId,
            resolveWhatsAppSenderWithAliases(sender,input.senderAliases)])).digest("hex") : "unknown";
          suppliers[key] = (suppliers[key] ?? 0) + 1;
        }
        logger.info({...scope,purpose:"vision_grouping",calls:1,images:chunk.length,suppliers,
          batchId:batch.id,durationMs:batch.durationMs,provider:response.provider,model:response.model},"WHATSAPP_VISION_METERED_BATCH");
        const parsed = normalizeWhatsAppImageFingerprints(
          response.content,
          chunk.length,
        );
        for (let index = 0; index < chunk.length; index++) {
          const fingerprint = parsed[index];
          if (!fingerprint) continue;
          // Ignore any hash supplied by the provider.
          const hash = chunk[index].hash;
          delete fingerprint.perceptualHash;
          if (hash) fingerprint.perceptualHash = hash;
          result.read += 1;
          const reading = {
            fingerprint,
            provider: response.provider,
            model: response.model,
          };
          const { row, key } = chunk[index];
          await rememberReading(row, key, reading, batch);
          for (const copy of duplicates.get(key) ?? []) {
            await rememberReading(copy, key, reading);
            result.reused++;
          }
        }
      } catch (error) {
        const plan = planVisionGroupingCallFailure({ error });
        if (plan.kind === "quota_pause") {
          // The unit was never taken — the meter refused before the provider was
          // called — so the pass's budget does not pretend it was.
          budget.remainingCalls += 1;
          await pauseForQuota(
            plan.retryAt,
            plan.quota,
            pending.length,
            "meter",
          );
        } else {
          remember(visionQuotaRecheckAt, input.workspaceId, Infinity);
          remember(
            fingerprintCallBlockedUntil,
            input.workspaceId,
            plan.retryAt.getTime(),
          );
          logger.warn(
            {
              error,
              ...scope,
              images: chunk.length,
              resumeAt: plan.retryAt.toISOString(),
            },
            "WHATSAPP_VISION_GROUPING_FINGERPRINT_CALL_FAILED",
          );
        }
        break;
      }
    }

    recordCoverage(
      storageUsable ? readingByMediaId : new Map(),
      Date.now() < (fingerprintCallBlockedUntil.get(input.workspaceId) ?? 0),
    );
    if (mode === "live" && readingByMediaId.size < rows.length) {
      const backlog = pendingRows();
      logger.info(
        {
          ...scope,
          comparable: rows.length,
          analyzed: readingByMediaId.size,
          backlog: backlog.length,
          oldestPendingMs: Math.max(0, ...backlog.map(row => Date.now() -
            whatsAppSuggestionMessageTimeMs(input.messages[messageOrder.get(row.messageId)!]))),
          remainingCalls: budget.remainingCalls,
          paused: !mayCallModel,
          storageUsable,
        },
        "WHATSAPP_VISION_COVERAGE",
      );
    }
    const senderAliases =
      input.senderAliases !== undefined
        ? input.senderAliases
        : input.groupId
          ? await getWhatsAppSenderAliasMap(
              input.workspaceId,
              input.instanceName,
              input.groupId,
            )
          : undefined;
    const messageById = new Map(
      input.messages.map((message) => [message.id, message]),
    );
    const fingerprintRows = rows.flatMap((row) => {
      const reading = readingByMediaId.get(row.id);
      return reading
        ? [{ messageId: row.messageId, fingerprint: reading.fingerprint }]
        : [];
    });
    const { texts, images } = buildVisionMatchInputs(
      input.messages,
      fingerprintRows,
      senderAliases,
    );
    if (images.length === 0) return result;

    let allDecisions = matchWhatsAppImagesToTexts(texts, images);
    const orphanImageIds = new Set(
      allDecisions
        .filter(
          (decision) =>
            decision.decision === "orphan" && decision.note !== "not_product",
        )
        .map((decision) => decision.imageId),
    );
    if (orphanImageIds.size > 0) {
      // Second-chance lookup for orphan images whose product ad sits outside
      // the recency window (no extra AI model calls). Bounded to the time range
      // in which an ad could possibly match those orphan images, and filtered
      // to the orphan images' OWN senders so another seller's older ad can
      // never claim the photo.
      const orphanImages = images.filter((image) =>
        orphanImageIds.has(image.id),
      );
      const orphanSenderIds = [
        ...new Set(
          orphanImages
            .map((image) =>
              resolveWhatsAppSenderWithAliases(image.senderId, senderAliases),
            )
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      if (orphanSenderIds.length > 0) {
        const orphanTimes = orphanImages.map((image) => image.timestampMs);
        const earliestAdMs =
          Math.min(...orphanTimes) - VISION_AUTO_LINK_MAX_AFTER_MS;
        const latestAdMs =
          Math.max(...orphanTimes) + VISION_AUTO_LINK_MAX_BEFORE_MS;
        const effectiveTs = sql<Date>`coalesce(${menaWhatsAppMessages.messageTimestamp}, ${menaWhatsAppMessages.createdAt})`;
        const olderRows = await db
          .select()
          .from(menaWhatsAppMessages)
          .where(
            and(
              eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
              eq(menaWhatsAppMessages.instanceName, input.instanceName),
              eq(menaWhatsAppMessages.groupId, input.groupId),
              eq(menaWhatsAppMessages.messageStatus, "received"),
              eq(menaWhatsAppMessages.mediaAvailable, false),
              gte(effectiveTs, new Date(earliestAdMs)),
              lte(effectiveTs, new Date(latestAdMs)),
            ),
          )
          .orderBy(
            desc(effectiveTs),
            desc(menaWhatsAppMessages.createdAt),
            desc(menaWhatsAppMessages.id),
          )
          .limit(240);
        const olderTextMessages: WhatsAppSuggestionMessage[] = [];
        for (const row of olderRows) {
          if (row.source === "archive" || messageById.has(row.id)) continue;
          if (
            !orphanSenderIds.some((senderId) =>
              sameWhatsAppSender(senderId, row.senderId, senderAliases),
            )
          )
            continue;
          const text = row.textBody?.trim() || row.caption?.trim() || "";
          if (!text) continue;
          const msg = toWhatsAppSuggestionMessage(
            { ...row, groupJid: row.groupJid ?? null },
            EMPTY_WHATSAPP_ASSOCIATION_MEDIA_SUMMARY,
            senderAliases,
          );
          olderTextMessages.push(msg);
          messageById.set(msg.id, msg);
        }
        if (olderTextMessages.length > 0) {
          const extendedTexts: VisionMatchText[] = [
            ...texts,
            ...buildVisionMatchInputs(olderTextMessages, [], senderAliases)
              .texts,
          ];
          const retried = new Map(
            matchWhatsAppImagesToTexts(extendedTexts, orphanImages).map(
              (decision) => [decision.imageId, decision],
            ),
          );
          allDecisions = allDecisions.map(
            (decision) => retried.get(decision.imageId) ?? decision,
          );
          texts.splice(0, texts.length, ...extendedTexts);
        }
      }
    }
    const groups = groupVisionMatchDecisions(
      allDecisions,
      [...messageById.values()],
      images,
    ).filter(
      (group) =>
        !input.cacheOnlyIds?.size ||
        group.memberIds.some((id) => !input.cacheOnlyIds?.has(id)) ||
        (group.decision.textId &&
          !input.cacheOnlyIds.has(group.decision.textId)),
    );
    const sessionAlbums = new Map<string, Set<string>>();
    for (const group of groups) {
      if (!group.key.startsWith("album:") || !group.decision.textId) continue;
      const keys = sessionAlbums.get(group.decision.textId) ?? new Set<string>();
      keys.add(group.key);
      sessionAlbums.set(group.decision.textId,keys);
    }
    for (const group of groups) {
      const evidence = result.visualEvidence?.get(group.imageId);
      if (evidence?.expectedImages)
        group.coverage = {
          expectedImages: evidence.expectedImages,
          analyzedImages: evidence.analyzedImages ?? 0,
          analysisPaused: evidence.analysisPaused,
        };
      const ad =
        group.decision.textId && messageById.get(group.decision.textId);
      const photo = messageById.get(group.imageId);
      let note = group.decision.note;
      if (ad && photo && group.decision.decision === "auto") {
        if (group.key.startsWith("album:") && (sessionAlbums.get(ad.id)?.size ?? 0) > 1) {
          const text = whatsAppSuggestionMessageText(ad) ?? "";
          const codes = [...extractProductIdentifiers(text).skus].map(code => code.split(":")[1].replaceAll("-", ""));
          const category = explicitCategory(text);
          if (!category || codes.length !== 1 || !images.some(image => group.memberIds.includes(image.id) &&
            printedModelCode(image.fingerprint.model) === codes[0] && explicitCategory(image.fingerprint.category) === category)) {
            note = "separate_offers";
          }
        }
        const start = whatsAppSuggestionMessageTimeMs(ad);
        const end = whatsAppSuggestionMessageTimeMs(photo);
        const details = input.messages.filter(
          (m) =>
            isOfferDetail(m) &&
            sameWhatsAppSender(m.senderId, ad.senderId) &&
            whatsAppSuggestionMessageTimeMs(m) >= Math.min(start, end) &&
            whatsAppSuggestionMessageTimeMs(m) <= Math.max(start, end),
        );
        if (
          conflictingOfferPrices(
            [ad, ...details].map(whatsAppSuggestionMessageText),
          )
        )
          note = "price_conflict";
      }
      // `note` is the local veto/blocking reason applied below. Clearing it to
      // `null` leaves `group.decision.note` intact so informational review notes
      // (`ambiguous_match`, `weak_match`, `brand_not_in_text`) reach
      // `visionReviewSuggestions` without adding members to `reviewOnlyIds` or
      // demoting an `auto` decision that only carries `brand_not_in_text`.
      if (note !== "separate_offers" && note !== "time_gap" && !REVIEW_CONFLICTS.has(note ?? "")) {
        note = evidence?.note ?? (note === "weak_album_identity" ? note : null);
      }
      if (note) {
        group.decision = {
          ...group.decision,
          decision: group.decision.textId ? "review" : "orphan",
          note,
        };
        for (const id of group.memberIds) {
          result.reviewOnlyIds?.add(id);
          result.visualEvidence?.set(id, { ...evidence, note });
        }
      }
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
        const decisions =
          input.decisions ??
          (await getWhatsAppContentAssociationDecisions(scope));
        result.decisions = decisions;
        // New evidence can contradict a machine edge from an earlier pass.
        // Use the normal transactional split/requeue path; never clear human choices.
        const reopened: typeof groups = [];
        for (const group of groups) {
          if (linkAutomation !== "auto" || !REVIEW_CONFLICTS.has(group.decision.note ?? "")) continue;
          for (const [pair, decision] of decisions) {
            if (decision !== "accepted") continue;
            const [left, right] = pair.split("\u0000");
            const textId = group.memberIds.includes(left)
              ? right
              : group.memberIds.includes(right)
                ? left
                : null;
            if (!textId || !texts.some((t) => t.id === textId)) continue;
            if (
              group.decision.note !== "mixed_album" &&
              textId !== group.decision.textId
            )
              continue;
            const change = await resetWhatsAppContentAssociation({
              workspaceId: input.workspaceId,
              firstMessageId: left,
              secondMessageId: right,
              decidedBy: "whatsapp-vision-recheck",
              onlyAutomatic: true,
            });
            if (!change.reset) continue;
            decisions.delete(pair);
            reopened.push({
              ...group,
              decision: { ...group.decision, decision: "review", textId },
            });
          }
        }
        const edges = [...decisions].map(([pair, decision]) => {
          const [leftMessageId, rightMessageId] = pair.split("\u0000");
          return { leftMessageId, rightMessageId, decision };
        });
        const textIds = new Set(texts.map((text) => text.id));
        const unknownAcceptedEdgeIds = [
          ...new Set(
            edges.flatMap((edge) =>
              edge.decision === "accepted"
                ? [edge.leftMessageId, edge.rightMessageId]
                : [],
            ),
          ),
        ].filter((id) => !messageById.has(id) && !textIds.has(id));
        if (unknownAcceptedEdgeIds.length > 0) {
          const edgePeerRows = await db
            .select({
              id: menaWhatsAppMessages.id,
              textBody: menaWhatsAppMessages.textBody,
              caption: menaWhatsAppMessages.caption,
              mediaAvailable: menaWhatsAppMessages.mediaAvailable,
            })
            .from(menaWhatsAppMessages)
            .where(
              and(
                eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
                eq(menaWhatsAppMessages.instanceName, input.instanceName),
                eq(menaWhatsAppMessages.groupId, input.groupId),
                inArray(menaWhatsAppMessages.id, unknownAcceptedEdgeIds),
              ),
            );
          for (const peer of edgePeerRows) {
            if (
              !peer.mediaAvailable ||
              Boolean(peer.textBody?.trim() || peer.caption?.trim())
            ) {
              textIds.add(peer.id);
            }
          }
        }
        if (linkAutomation === "auto") {
          for (const group of groups) {
            const textId = group.decision.textId;
            if (group.decision.decision !== "auto" || !textId) continue;
            const textMessage = messageById.get(textId);
            const imageMessage = messageById.get(group.imageId);
            if (!textMessage || !imageMessage) continue;
            // Defense in depth at the write boundary: never persist a vision edge
            // across two different authors (or onto a mixed-sender album).
            if (
              !sameWhatsAppSender(
                textMessage.senderId,
                imageMessage.senderId,
              ) ||
              group.memberIds.some((memberId) => {
                const member = messageById.get(memberId);
                return member
                  ? !sameWhatsAppSender(member.senderId, textMessage.senderId)
                  : false;
              })
            ) {
              logger.info(
                {
                  ...scope,
                  reason: "different_sender",
                  textId,
                  imageId: group.imageId,
                },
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
                acceptedEvidence: {
                  rule: "vision", autoAcceptable: true,
                  confidence: Math.min(0.99, 0.4 + group.decision.score / 10),
                  gapMs: whatsAppSuggestionMessageTimeMs(imageMessage) - whatsAppSuggestionMessageTimeMs(textMessage),
                  imageRoles: group.imageRoles, coverId: group.coverId, specifications: group.specifications, similarPhotos: group.similarPhotos,
                  visionScore: group.decision.score,
                  matchedWords: group.decision.matchedWords,
                  ...group.coverage,
                },
                decision: "accepted",
                senderAliases,
                senderPolicies: input.senderPolicies,
              });
              const [leftMessageId, rightMessageId] =
                normalizeWhatsAppAssociationPair(textId, group.imageId);
              edges.push({
                leftMessageId,
                rightMessageId,
                decision: "accepted",
              });
              decisions.set(
                whatsappAssociationPairKey(textId, group.imageId),
                "accepted",
              );
              written.add(group.key);
              result.linked.push(textId, group.imageId);
            } catch (error) {
              if (error instanceof WhatsAppContentAssociationError) {
                if (error.reviewReason) {
                  group.decision = { ...group.decision, decision: "review", note: error.reviewReason };
                  for (const id of group.memberIds) {
                    result.reviewOnlyIds?.add(id);
                    result.visualEvidence?.set(id, { note: error.reviewReason });
                  }
                }
                logger.info(
                  {
                    ...scope,
                    code: error.code,
                    textId,
                    imageId: group.imageId,
                  },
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
        // Persist review-grade vision suggestions (and, in `suggest` mode, `auto`-scored
        // matches as review-only candidates) into the single link-review inbox.
        const reviewItems = visionReviewSuggestions({
          groups: [...reopened, ...groups],
          messagesById: messageById,
          edges,
          includeAutoAsReview: linkAutomation === "suggest",
        });
        if (reviewItems.length > 0) {
          const suggestionsByMessage = new Map<
            string,
            WhatsAppAssociationSuggestion[]
          >();
          for (const item of reviewItems) {
            const list = suggestionsByMessage.get(item.sourceMessageId) ?? [];
            list.push(item);
            suggestionsByMessage.set(item.sourceMessageId, list);
          }
          await persistWhatsAppLinkCandidates({
            ...scope,
            suggestionsByMessage,
            messagesById: messageById,
            decisions,
            policies: input.senderPolicies,
          });
        }
      }
    }

    // A pass that changed nothing and has nothing to say is not logged again.
    if (result.read > 0 || result.auto > 0 || result.review > 0) {
      const signature = JSON.stringify(
        groups.map((group) => [
          group.key,
          group.decision.textId,
          group.decision.decision,
          group.decision.score,
          written.has(group.key),
        ]),
      );
      const logKey = `${input.workspaceId}\u0000${input.instanceName}\u0000${input.groupId}`;
      const previous = lastLoggedByGroup.get(logKey);
      if (
        !previous ||
        previous.signature !== signature ||
        Date.now() - previous.at >= LOG_REPEAT_INTERVAL_MS
      ) {
        remember(lastLoggedByGroup, logKey, { signature, at: Date.now() });
        const byImage = new Map(images.map(image => [image.id, image]));
        const byText = new Map(texts.map(text => [text.id, text]));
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
              imageRoles: group.imageRoles, coverId: group.coverId, specifications: group.specifications, similarPhotos: group.similarPhotos,
              shadow: group.decision.textId && byText.has(group.decision.textId) && byImage.has(group.imageId)
                ? shadowVisionRank(group, byImage.get(group.imageId)!, byText.get(group.decision.textId)!) : undefined,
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
    logger.warn(
      { error, ...scope, mode },
      "WHATSAPP_VISION_GROUPING_GROUP_FAILED",
    );
    if (mode === "live")
      result.reviewOnlyIds = new Set(
        input.messages.filter((m) => m.mediaGroupId).map((m) => m.id),
      );
    return result;
  } finally {
    for (const key of claimed) inFlight.delete(key);
  }
}
