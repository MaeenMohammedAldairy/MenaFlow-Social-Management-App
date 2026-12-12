/**
 * whatsapp-vision-matching.ts
 *
 * Which ad a photo belongs to, decided by what the photo says.
 *
 * Pure: no database, no model, no clock. The caller supplies the product texts
 * of a group and one fingerprint per photo, and gets back one decision per
 * photo — link it, ask the merchant, or leave it alone.
 *
 * The rule is deliberately small, because a wrong link costs more than a
 * missing one:
 *
 * - A brand helps rank ads but requires category corroboration for auto-linking.
 * - Words printed on the photo (or its short visual category) that the ad also
 *   uses are evidence, capped at three so a long transcription cannot outvote a
 *   brand.
 * - A word two different ads share is not evidence — it describes the batch,
 *   not the product — unless it is Latin or numeric, which is a code.
 * - Lexical overlap alone is not enough for an automatic link: without an
 *   exact brand/model identity, the ad must also share a distinctive word from
 *   the image's product category. Otherwise the merchant gets a review card.
 * - Time only breaks ties: a photo posted right after its ad is slightly more
 *   likely to belong to it, never enough to link on its own.
 * - A link is written only with a margin of two points over the runner-up.
 */

import { lightStemArabic } from "./arabic-text.ts";
import {
  BUNDLE_FUNCTION_WORDS,
  BUNDLE_GENERIC_TOKENS,
  canonicalProductWords,
  hasConflictingProductModels,
  hasPendingWhatsAppSuggestionMedia,
  hasWhatsAppSuggestionMedia,
  WHATSAPP_BUNDLE_REASON,
  whatsAppSuggestionEffectiveMediaCount,
  whatsAppSuggestionMessageText,
  whatsAppSuggestionMessageTimeMs,
  type WhatsAppAssociationSuggestion,
  type WhatsAppSuggestionMessage,
} from "./whatsapp-association-suggestions.ts";
import {
  isConfirmedWhatsAppMediaGroupSource,
  whatsAppAlbumGroupKey,
} from "./whatsapp-album-relations.ts";
import { connectedWhatsAppMessageIds } from "./whatsapp-content-association-logic.ts";
import type { WhatsAppImageFingerprint } from "./whatsapp-image-fingerprint.ts";
import {
  canonicalWhatsAppSenderId,
  resolveWhatsAppSenderWithAliases,
  sameWhatsAppSender,
} from "./whatsapp-message-sender.ts";

export type VisionMatchText = {
  id: string;
  text: string;
  /** Original WhatsApp timestamp in milliseconds. */
  timestampMs: number;
  /**
   * Canonical author of the ad. DB-backed callers always pass `string | null`;
   * `undefined` is reserved for legacy pure callers that predate sender metadata.
   */
  senderId?: string | null;
};

export type VisionMatchImage = {
  id: string;
  timestampMs: number;
  fingerprint: WhatsAppImageFingerprint;
  /** Canonical author of the photo (`string | null` on every DB-backed path). */
  senderId?: string | null;
};

export type VisionMatchDecision = {
  imageId: string;
  /** The ad the photo was matched to, or null when nothing matched. */
  textId: string | null;
  /** The closest ad even when the photo is left alone: for the log, not a link. */
  closestTextId: string | null;
  decision: "auto" | "review" | "orphan";
  score: number;
  runnerUpTextId: string | null;
  runnerUpScore: number;
  identity: number;
  lexical: number;
  time: number;
  matchedWords: string[];
  /** Why a decision is not the plain one: `brand_not_in_text`, `not_product`, `different_sender`. */
  note: string | null;
};

/** A brand or model code found in both the photo and the ad. */
export const VISION_MATCH_IDENTITY_SCORE = 3;
/** Printed words the ad shares; three is the ceiling, however many match. */
export const VISION_MATCH_MAX_LEXICAL_SCORE = 3;
/** The photo follows its ad within the window. */
export const VISION_MATCH_TIME_AFTER_SCORE = 0.5;
/** The photo precedes its ad within the window (album first, text later). */
export const VISION_MATCH_TIME_BEFORE_SCORE = 0.25;
export const VISION_MATCH_TIME_WINDOW_MS = 5 * 60_000;
/** Never auto-link a photo posted >2h after or >30m before an ad; keep as review. */
export const VISION_AUTO_LINK_MAX_AFTER_MS = 2 * 60 * 60_000;
export const VISION_AUTO_LINK_MAX_BEFORE_MS = 30 * 60_000;
/**
 * Without an exact printed brand/model identity, lexical+category overlap may
 * only auto-link inside one posting turn (-2m / +10m) from the same sender.
 * The wider orphan-recovery window above requires exact brand/model identity.
 */
export const VISION_LEXICAL_AUTO_LINK_MAX_AFTER_MS = 10 * 60_000;
export const VISION_LEXICAL_AUTO_LINK_MAX_BEFORE_MS = 2 * 60_000;
/** How far the best ad must be ahead of the second before a link is written. */
export const VISION_MATCH_MIN_MARGIN = 2;
/** Below this a photo is not offered to anyone, not even for review. */
export const VISION_MATCH_MIN_SCORE = 1;

type Word = { raw: string; stem: string };

function words(text: string): Word[] {
  return canonicalProductWords(text)
    .filter((raw) => !BUNDLE_FUNCTION_WORDS.has(raw))
    .map((raw) => ({ raw, stem: lightStemArabic(raw) }));
}

export function onlyMarketingWords(words: unknown): boolean {
  return Array.isArray(words) && words.length > 0 && words.every((word) =>
    typeof word === "string" && /^(essential|oil|natural|premium|original|quality|high|best|new|made|china|sale|free|shipping)$/i.test(word));
}

function isGeneric(word: Word): boolean {
  return BUNDLE_GENERIC_TOKENS.has(word.raw) ||
    BUNDLE_GENERIC_TOKENS.has(word.stem) ||
    /^\p{N}+$/u.test(word.stem);
}

/** Latin letters or digits: a brand, a model, a code — never batch vocabulary. */
const IDENTITY_TOKEN_PATTERN = /[A-Za-z0-9]/;

/** Whether the ad writes the brand or code the photo shows, as whole words. */
function containsPhrase(haystackWords: string[], needleWords: string[]): boolean {
  if (needleWords.length === 0) return false;
  if (needleWords.join(" ").length <= 2) return false;
  if (haystackWords.length < needleWords.length) return false;
  for (let i = 0; i <= haystackWords.length - needleWords.length; i += 1) {
    let matched = true;
    for (let j = 0; j < needleWords.length; j += 1) {
      if (haystackWords[i + j] !== needleWords[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

function latinWords(text: string): string[] {
  return text.toLocaleLowerCase().match(/[a-z]{2,}/g) ?? [];
}

/**
 * The ad names a brand the photo does not show, and the photo shows a brand
 * the ad does not name. That is not a contradiction by itself — a merchant
 * writes «جهاز مساج» and the box says «Alex First» — but the link has to carry
 * the difference so the merchant sees it.
 */
function hasBrandMismatch(image: VisionMatchImage, text: VisionMatchText, brandMatch: boolean): boolean {
  const { brand, visibleText } = image.fingerprint;
  if (!brand || brandMatch) return false;
  const shownWords = new Set(latinWords(visibleText));
  return latinWords(text.text).some((word) => !shownWords.has(word));
}

// Only a clear, incompatible product noun is a veto. Accessories and
// descriptions naming several classes are inconclusive, not negative evidence.
function explicitCategory(text: string): string | null {
  const classes = new Set<string>();
  for (const token of canonicalProductWords(text)) {
    const noun = token.replace(/^ال/, "").replace(/ة$/, "ه");
    if (/^(عطر|عطور|perfume|fragrance)$/.test(noun)) classes.add("perfume");
    if (/^(مرطب|فواحه|humidifier|diffuser)$/.test(noun)) classes.add("diffuser");
    if (/^(خلاط|blender)$/.test(noun)) classes.add("blender");
    if (/^(مكواه|iron)$/.test(noun)) classes.add("iron");
    if (/^(قلايه|fryer)$/.test(noun)) classes.add("fryer");
    if (/^(فرامه|mincer)$/.test(noun)) classes.add("mincer");
  }
  return classes.size === 1 ? [...classes][0] : null;
}

function visionSenderKey(senderId: string | null | undefined): string {
  return senderId === undefined ? "__unscoped__" : canonicalWhatsAppSenderId(senderId) ?? "__unknown__";
}

/**
 * HARD SENDER ISOLATION for content matching: a photo of seller A's product can
 * never be auto-linked to (or offered against) seller B's ad, even if both show
 * the same brand, model, or category. Only pure legacy inputs that omit
 * `senderId` on BOTH sides skip this check.
 */
function visionSenderCompatible(image: VisionMatchImage, text: VisionMatchText): boolean {
  if (image.senderId === undefined && text.senderId === undefined) return true;
  return sameWhatsAppSender(image.senderId ?? null, text.senderId ?? null);
}

export function matchWhatsAppImagesToTexts(
  texts: readonly VisionMatchText[],
  images: readonly VisionMatchImage[],
): VisionMatchDecision[] {
  const candidates = texts.filter((text) => text.text.trim());
  // How many ads OF THE SAME SENDER use each word. Two is enough to make a word
  // a property of that supplier's batch («حرارة», «كهرباء», «حجم») rather than
  // of a product; another sender using the same Arabic noun does not dilute it.
  const documentFrequencyBySender = new Map<string, Map<string, number>>();
  for (const text of candidates) {
    const senderKey = visionSenderKey(text.senderId);
    const df = documentFrequencyBySender.get(senderKey) ?? new Map<string, number>();
    const seen = new Set(
      words(text.text).filter((word) => !isGeneric(word)).map((word) => word.stem),
    );
    for (const stem of seen) {
      df.set(stem, (df.get(stem) ?? 0) + 1);
    }
    documentFrequencyBySender.set(senderKey, df);
  }
  const isDistinctiveFor = (senderKey: string) => {
    const df = documentFrequencyBySender.get(senderKey);
    return (word: Word): boolean =>
      !isGeneric(word) &&
      (IDENTITY_TOKEN_PATTERN.test(word.stem) || (df?.get(word.stem) ?? 0) < 2);
  };
  const phrases = new Map(candidates.map((text) => [text.id, canonicalProductWords(text.text)]));
  const textTokens = new Map(
    candidates.map((text) => [
      text.id,
      new Set(
        words(text.text)
          .filter(isDistinctiveFor(visionSenderKey(text.senderId)))
          .map((word) => word.stem),
      ),
    ]),
  );

  return images.map((image) => {
    const { fingerprint } = image;
    if (!fingerprint.isProduct) {
      return {
        imageId: image.id,
        textId: null,
        closestTextId: null,
        decision: "orphan" as const,
        score: 0,
        runnerUpTextId: null,
        runnerUpScore: 0,
        identity: 0,
        lexical: 0,
        time: 0,
        matchedWords: [],
        note: "not_product",
      };
    }
    const eligibleCandidates = candidates.filter((text) => visionSenderCompatible(image, text));
    if (eligibleCandidates.length === 0) {
      return {
        imageId: image.id,
        textId: null,
        closestTextId: null,
        decision: "orphan" as const,
        score: 0,
        runnerUpTextId: null,
        runnerUpScore: 0,
        identity: 0,
        lexical: 0,
        time: 0,
        matchedWords: [],
        note: candidates.length > 0 ? "different_sender" : null,
      };
    }
    const isDistinctive = isDistinctiveFor(visionSenderKey(image.senderId));
    const imageWords = new Map<string, Word>();
    for (const word of [...words(fingerprint.visibleText), ...words(fingerprint.category)]) {
      if (isDistinctive(word) && !imageWords.has(word.stem)) imageWords.set(word.stem, word);
    }
    const brandWords = canonicalProductWords(fingerprint.brand ?? "");
    const modelWords = canonicalProductWords(fingerprint.model ?? "");
    const brandStems = new Set(words(fingerprint.brand ?? "").map(word => word.stem));
    const categoryStems = new Set(
      words(fingerprint.category)
        .filter(word => isDistinctive(word) && !brandStems.has(word.stem))
        .map((word) => word.stem),
    );
    const ranked = eligibleCandidates.map((text) => {
      const identity =
        (containsPhrase(phrases.get(text.id)!, brandWords) ? VISION_MATCH_IDENTITY_SCORE : 0) +
        (containsPhrase(phrases.get(text.id)!, modelWords) ? VISION_MATCH_IDENTITY_SCORE : 0);
      const matchedWords = [...imageWords.values()]
        .filter((word) => textTokens.get(text.id)?.has(word.stem))
        .map((word) => word.raw);
      const lexical = Math.min(VISION_MATCH_MAX_LEXICAL_SCORE, matchedWords.length);
      const categoryMatch = [...categoryStems].some((stem) =>
        textTokens.get(text.id)?.has(stem),
      );
      const gapMs = image.timestampMs - text.timestampMs;
      const time = gapMs >= 0 && gapMs <= VISION_MATCH_TIME_WINDOW_MS
        ? VISION_MATCH_TIME_AFTER_SCORE
        : gapMs < 0 && gapMs >= -VISION_MATCH_TIME_WINDOW_MS
          ? VISION_MATCH_TIME_BEFORE_SCORE
          : 0;
      return {
        text,
        identity,
        lexical,
        categoryMatch,
        time,
        total: identity + lexical + time,
        matchedWords,
      };
    }).sort((left, right) =>
      right.total - left.total ||
      left.text.id.localeCompare(right.text.id));
    const best = ranked[0];
    const second = ranked[1];
    if (!best || best.total < VISION_MATCH_MIN_SCORE) {
      return {
        imageId: image.id,
        textId: null,
        closestTextId: best?.text.id ?? null,
        decision: "orphan" as const,
        score: best?.total ?? 0,
        runnerUpTextId: second?.text.id ?? null,
        runnerUpScore: second?.total ?? 0,
        identity: best?.identity ?? 0,
        lexical: best?.lexical ?? 0,
        time: best?.time ?? 0,
        matchedWords: best?.matchedWords ?? [],
        note: null,
      };
    }
    const margin = best.total - (second?.total ?? 0);
    const brandMismatch = hasBrandMismatch(image, best.text, containsPhrase(phrases.get(best.text.id)!, brandWords));
    const modelConflict = hasConflictingProductModels(
      [fingerprint.brand, fingerprint.model, fingerprint.visibleText]
        .filter(Boolean)
        .join(" "),
      best.text.text,
    );
    const weakLexicalWithBrandMismatch =
      brandMismatch && best.identity === 0 && best.lexical < VISION_MATCH_MAX_LEXICAL_SCORE;
    const bestGapMs = image.timestampMs - best.text.timestampMs;
    const hasPrintedIdentity = best.identity >= VISION_MATCH_IDENTITY_SCORE;
    const withinAutoTimeWindow =
      Number.isFinite(bestGapMs) &&
      (hasPrintedIdentity
        ? bestGapMs >= -VISION_AUTO_LINK_MAX_BEFORE_MS &&
          bestGapMs <= VISION_AUTO_LINK_MAX_AFTER_MS
        : bestGapMs >= -VISION_LEXICAL_AUTO_LINK_MAX_BEFORE_MS &&
          bestGapMs <= VISION_LEXICAL_AUTO_LINK_MAX_AFTER_MS);
    const modelMatch = containsPhrase(phrases.get(best.text.id)!, modelWords) &&
      /[a-z]/i.test(fingerprint.model ?? "") && /\d/.test(fingerprint.model ?? "");
    // OCR often repeats marketing phrases across different products. Never
    // make a remote ad a candidate on generic words or weak overlap alone.
    const distant = Math.abs(bestGapMs) > 30 * 60_000;
    const boilerplate = onlyMarketingWords(best.matchedWords);
    if (!hasPrintedIdentity && (boilerplate || (distant && (!best.categoryMatch || best.lexical < 3)))) {
      return { imageId: image.id, textId: null, closestTextId: null, decision: "orphan" as const,
        score: 0, runnerUpTextId: null, runnerUpScore: 0, identity: 0, lexical: 0, time: 0,
        matchedWords: [], note: null };
    }
    const photoClass = explicitCategory(fingerprint.category);
    const adClass = photoClass && explicitCategory(best.text.text);
    const categoryConflict = Boolean(adClass && photoClass !== adClass);
    const nearerOffer = !modelMatch && Math.abs(bestGapMs) > VISION_MATCH_TIME_WINDOW_MS &&
      eligibleCandidates.some((other) => other.id !== best.text.id &&
        Math.abs(image.timestampMs - other.timestampMs) <= VISION_MATCH_TIME_WINDOW_MS);
    const brandOnly = hasPrintedIdentity && !modelMatch && !best.categoryMatch;
    const strong = (modelMatch || (best.categoryMatch && (hasPrintedIdentity || best.lexical >= 2))) &&
      margin >= VISION_MATCH_MIN_MARGIN &&
      withinAutoTimeWindow &&
      !nearerOffer &&
      !categoryConflict &&
      !modelConflict &&
      !weakLexicalWithBrandMismatch;
    return {
      imageId: image.id,
      textId: best.text.id,
      closestTextId: best.text.id,
      decision: strong ? "auto" as const : "review" as const,
      score: best.total,
      runnerUpTextId: second?.text.id ?? null,
      runnerUpScore: second?.total ?? 0,
      identity: best.identity,
      lexical: best.lexical,
      time: best.time,
      matchedWords: best.matchedWords,
      note: categoryConflict ? "category_conflict" : nearerOffer ? "nearer_offer" : modelConflict
        ? "model_conflict"
        : brandOnly ? "brand_only" : brandMismatch
          ? "brand_not_in_text"
          : null,
    };
  });
}

const DECISION_RANK: Record<VisionMatchDecision["decision"], number> = {
  auto: 3,
  review: 2,
  orphan: 1,
};

function betterDecision(
  left: VisionMatchDecision,
  right: VisionMatchDecision,
): VisionMatchDecision {
  return DECISION_RANK[right.decision] > DECISION_RANK[left.decision] ||
    (DECISION_RANK[right.decision] === DECISION_RANK[left.decision] &&
      right.score > left.score)
    ? right
    : left;
}

export type VisionMatchMessageRef = {
  id: string;
  mediaGroupId: string | null;
  mediaGroupSource: string | null;
};

/** One photo group — a loose photo or a confirmed album — and its best decision. */
export type VisionMatchGroup = {
  /** `album:<id>` for a confirmed album, `message:<id>` for a loose photo. */
  key: string;
  /** The member the link is written to. */
  imageId: string;
  /** Every message of the album, including photos that were not compared. */
  memberIds: string[];
  decision: VisionMatchDecision;
  coverage?: { analyzedImages: number; expectedImages: number; analysisPaused?: boolean };
};

function confirmedAlbumOf(message: VisionMatchMessageRef): string | null {
  return message.mediaGroupId &&
    isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)
    ? message.mediaGroupId
    : null;
}

/**
 * One decision per photo group. An album is one unit: its photos say the same
 * thing about the same product, so the album is linked once, through its
 * best-supported member, and the other members come with it.
 */
export function groupVisionMatchDecisions(
  decisions: readonly VisionMatchDecision[],
  messages: readonly VisionMatchMessageRef[],
  images: readonly VisionMatchImage[] = [],
): VisionMatchGroup[] {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const byGroup = new Map<string, VisionMatchGroup>();
  const targets = new Map<string, Set<string>>();
  const conflictingGroups = new Set<string>();
  const models = new Map<string, Set<string>>();
  for (const image of images) {
    const message = byId.get(image.id);
    const album = message && confirmedAlbumOf(message);
    const model = image.fingerprint.model?.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!album || !model || !/\d/.test(model)) continue;
    const codes = models.get(album) ?? new Set<string>();
    codes.add(model);
    models.set(album, codes);
  }
  for (const decision of decisions) {
    const message = byId.get(decision.imageId);
    if (!message) continue;
    const album = confirmedAlbumOf(message);
    const key = album ? whatsAppAlbumGroupKey(album) : `message:${message.id}`;
    if (["model_conflict", "brand_only", "category_conflict", "nearer_offer"].includes(decision.note ?? "")) conflictingGroups.add(key);
    if (album && decision.textId) {
      const texts = targets.get(key) ?? new Set<string>();
      texts.add(decision.textId);
      targets.set(key, texts);
    }
    const current = byGroup.get(key);
    const best = current ? betterDecision(current.decision, decision) : decision;
    byGroup.set(key, {
      key,
      imageId: best === decision ? decision.imageId : (current?.imageId ?? decision.imageId),
      memberIds: current?.memberIds ?? [message.id],
      decision: best,
    });
  }
  // Album members that were not compared (a pending photo, or one past the
  // per-group reading cap) still belong to the album the link is written to.
  for (const group of byGroup.values()) {
    const rep = byId.get(group.imageId);
    const album = (rep ? confirmedAlbumOf(rep) : null) ??
      (group.key.startsWith("album:") ? group.key.slice("album:".length) : null);
    if (!album) continue;
    // A winning photo cannot consent on behalf of a different product.
    if ((targets.get(group.key)?.size ?? 0) > 1 || (models.get(album)?.size ?? 0) > 1 ||
        conflictingGroups.has(group.key)) {
      group.decision = { ...group.decision, decision: group.decision.textId ? "review" : "orphan", note: "mixed_album" };
    }
    for (const message of messages) {
      if (confirmedAlbumOf(message) === album && !group.memberIds.includes(message.id)) {
        group.memberIds.push(message.id);
      }
    }
  }
  return [...byGroup.values()];
}

export type VisionLinkEdge = {
  leftMessageId: string;
  rightMessageId: string;
  decision: "accepted" | "rejected" | "dismissed";
};

export type VisionLinkGuardInput = {
  textId: string;
  textRemoteMessageId: string;
  imageId: string;
  imageReplyToRemoteId: string | null;
  /** Every message of the photo group the link would attach. */
  memberIds: readonly string[];
  /** The group's existing decisions. */
  edges: readonly VisionLinkEdge[];
  /** Ids of the text-only messages of the window. */
  textIds: ReadonlySet<string>;
};

export type VisionLinkBlockReason = "reply" | "already_linked" | "competing_text" | "dismissed";

/**
 * Why a sure match is still not written, or null when it may be.
 *
 * Content is evidence, not authority. It never overrides an explicit reply,
 * never re-links what is already linked, and never merges two ads because a
 * photo already belongs to one of them — that merge is the failure this whole
 * pass exists to stop.
 */
export function visionLinkBlockReason(
  input: VisionLinkGuardInput,
): VisionLinkBlockReason | null {
  // An explicit reply is the sender's own statement about which message the
  // photo answers.
  if (input.imageReplyToRemoteId &&
    input.imageReplyToRemoteId !== input.textRemoteMessageId) {
    return "reply";
  }
  const textComponent = new Set(connectedWhatsAppMessageIds(input.textId, input.edges));
  if (input.memberIds.some((id) => textComponent.has(id))) return "already_linked";
  const groupMemberIds = new Set([input.imageId, ...input.memberIds]);
  // A merchant undo of an automatic link records `dismissed`: respect it so the
  // next worker tick does not immediately re-create the same automatic edge.
  if (input.edges.some((edge) =>
    edge.decision === "dismissed" &&
    ((groupMemberIds.has(edge.leftMessageId) && textComponent.has(edge.rightMessageId)) ||
      (groupMemberIds.has(edge.rightMessageId) && textComponent.has(edge.leftMessageId)))
  )) {
    return "dismissed";
  }
  const imageComponent = new Set<string>();
  for (const memberId of groupMemberIds) {
    for (const connectedId of connectedWhatsAppMessageIds(memberId, input.edges)) {
      imageComponent.add(connectedId);
    }
  }
  if (
    [...imageComponent].some(
      (id) => id !== input.textId && !groupMemberIds.has(id) && input.textIds.has(id),
    )
  ) {
    return "competing_text";
  }
  return null;
}

export type VisionFingerprintRow = {
  messageId: string;
  fingerprint: WhatsAppImageFingerprint;
};

/**
 * Inputs for the vision matcher, built from stored/newly-read fingerprints.
 * Shared by the worker pass and unit tests so text/image filtering stays single-sourced.
 */
export function buildVisionMatchInputs(
  messages: readonly WhatsAppSuggestionMessage[],
  fingerprintRows: readonly VisionFingerprintRow[],
  senderAliases?: ReadonlyMap<string, string>,
): { texts: VisionMatchText[]; images: VisionMatchImage[] } {
  const texts: VisionMatchText[] = messages
    .flatMap((message) => {
      const text = whatsAppSuggestionMessageText(message);
      if (
        hasWhatsAppSuggestionMedia(message) ||
        hasPendingWhatsAppSuggestionMedia(message) ||
        !text
      ) return [];
      const timestampMs = whatsAppSuggestionMessageTimeMs(message);
      return Number.isFinite(timestampMs)
        ? [{
            id: message.id,
            text,
            timestampMs,
            senderId: resolveWhatsAppSenderWithAliases(message.senderId, senderAliases),
          }]
        : [];
    });
  const messagesById = new Map(messages.map((message) => [message.id, message]));
  const images: VisionMatchImage[] = fingerprintRows.flatMap((row) => {
    const message = messagesById.get(row.messageId);
    if (!message) return [];
    const timestampMs = whatsAppSuggestionMessageTimeMs(message);
    return Number.isFinite(timestampMs)
      ? [{
          id: row.messageId,
          timestampMs,
          fingerprint: row.fingerprint,
          senderId: resolveWhatsAppSenderWithAliases(message.senderId, senderAliases),
        }]
      : [];
  });
  return { texts, images };
}

/**
 * Review-screen suggestions from vision `review` groups.
 *
 * Only `review` groups become suggestions: `auto` groups stay in the worker's
 * guarded auto-link path, and `orphan` groups are offered to nobody. A
 * `competing_text` block does not hide a review suggestion — a small margin
 * over a runner-up is exactly why the merchant is asked. An explicit reply
 * (to this text or another), or an already-linked pair, is handled by the
 * existing association rules and does not need a vision review card.
 */
export function visionReviewSuggestions(input: {
  groups: readonly VisionMatchGroup[];
  messagesById: ReadonlyMap<string, WhatsAppSuggestionMessage>;
  edges?: readonly VisionLinkEdge[];
  /** When true (e.g. `suggest` automation mode), also surface `auto`-scored matches for review. */
  includeAutoAsReview?: boolean;
}): WhatsAppAssociationSuggestion[] {
  const suggestions: WhatsAppAssociationSuggestion[] = [];
  const textIds = new Set(
    [...input.messagesById.values()]
      .filter((message) =>
        !hasWhatsAppSuggestionMedia(message) &&
        !hasPendingWhatsAppSuggestionMedia(message) &&
        Boolean(whatsAppSuggestionMessageText(message)),
      )
      .map((message) => message.id),
  );
  for (const group of input.groups) {
    const eligibleDecision =
      group.decision.decision === "review" ||
      (input.includeAutoAsReview && group.decision.decision === "auto");
    if (!eligibleDecision || !group.decision.textId) continue;
    const textMessage = input.messagesById.get(group.decision.textId);
    const imageMessage = input.messagesById.get(group.imageId);
    if (!textMessage || !imageMessage || textMessage.id === imageMessage.id) continue;
    if (!sameWhatsAppSender(textMessage.senderId, imageMessage.senderId)) continue;
    if (group.memberIds.some((memberId) => {
      const member = input.messagesById.get(memberId);
      return member ? !sameWhatsAppSender(member.senderId, textMessage.senderId) : false;
    })) continue;
    // Keep a direct reply's stronger, explicit reason from the existing bundle
    // engine; vision must not downgrade it to a non-auto review card.
    if (imageMessage.replyToRemoteId === textMessage.remoteMessageId) continue;
    const candidateMediaCount = group.memberIds.reduce((total, memberId) => {
      const member = input.messagesById.get(memberId);
      return total + (member ? whatsAppSuggestionEffectiveMediaCount(member) : 0);
    }, 0);
    if (candidateMediaCount <= 0) continue;
    const blocked = visionLinkBlockReason({
      textId: textMessage.id,
      textRemoteMessageId: textMessage.remoteMessageId,
      imageId: imageMessage.id,
      imageReplyToRemoteId: imageMessage.replyToRemoteId,
      memberIds: group.memberIds,
      edges: input.edges ?? [],
      textIds,
    });
    if (blocked === "reply" || blocked === "already_linked") continue;
    const candidateMediaGroupId = confirmedAlbumOf(imageMessage) ??
      (group.key.startsWith("album:") ? group.key.slice("album:".length) : null);
    const candidateGroupKey = candidateMediaGroupId
      ? whatsAppAlbumGroupKey(candidateMediaGroupId)
      : group.key;
    const textMs = whatsAppSuggestionMessageTimeMs(textMessage);
    const imageMs = whatsAppSuggestionMessageTimeMs(imageMessage);
    suggestions.push({
      sourceMessageId: textMessage.id,
      candidateMessageId: imageMessage.id,
      candidateGroupKey,
      candidateMediaGroupId,
      sourceText: whatsAppSuggestionMessageText(textMessage),
      candidateText: whatsAppSuggestionMessageText(imageMessage),
      candidateMediaCount,
      reason: WHATSAPP_BUNDLE_REASON.visionMatch,
      evidence: {
        rule: "vision",
        autoAcceptable: false,
        confidence: ["nearer_offer", "category_conflict", "mixed_album", "brand_only", "incomplete_album", "model_conflict", "price_conflict"].includes(group.decision.note ?? "") ? 0.35 : Math.min(0.85, 0.4 + group.decision.score / 10),
        ...(Number.isFinite(textMs) && Number.isFinite(imageMs) ? { gapMs: imageMs - textMs } : {}),
        ...group.coverage,
        visionScore: group.decision.score,
        matchedWords: group.decision.matchedWords,
        note: group.decision.note,
      },
    });
  }
  return suggestions;
}
