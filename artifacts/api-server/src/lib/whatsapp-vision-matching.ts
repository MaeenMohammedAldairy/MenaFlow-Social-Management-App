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
  explicitCategory,
  printedModelCode,
  extractProductIdentifiers,
  WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS,
  hasConflictingProductModels,
  isClearSingleProductTextAnchor,
  offerConflict,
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
import { similarPhoto, type WhatsAppImageFingerprint } from "./whatsapp-image-fingerprint.ts";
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
  /**
   * Which condition produced a compound note, joined with `+`. Purely
   * diagnostic: `mixed_album` alone says an album cannot vouch for its photos,
   * but not whether they split across two ads, two categories, two models, a
   * logo insert, or an unrelated conflict — and those call for different
   * fixes, so without the cause a review card cannot tell them apart.
   */
  cause?: string | null;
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
/**
 * Outer printed-identity window (+2h after / -30m before an ad) and the range
 * used for the orphan second-chance DB lookup in `whatsapp-vision-grouping.ts`.
 * Note: actual auto-linking is additionally capped at
 * `WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS` (10m) below, so matches beyond 10m
 * surface as `time_gap` review cards.
 */
export const VISION_AUTO_LINK_MAX_AFTER_MS = 2 * 60 * 60_000;
export const VISION_AUTO_LINK_MAX_BEFORE_MS = 30 * 60_000;
/**
 * Without an exact printed brand/model identity, lexical+category overlap may
 * only auto-link inside one posting turn (-10m / +10m) from the same sender.
 * The wider orphan-recovery window is for finding review candidates only.
 */
export const VISION_LEXICAL_AUTO_LINK_MAX_AFTER_MS = 10 * 60_000;
export const VISION_LEXICAL_AUTO_LINK_MAX_BEFORE_MS = 10 * 60_000;

/**
 * The window a strong lexical overlap earns: a shared category *and* the full
 * three-word ceiling.
 *
 * Ten minutes is tighter than real posting turns. The live workspace's
 * `time_gap` cards cluster just outside it — sixteen of nineteen between ten
 * and fifteen minutes, both directions (photos posted before the description
 * as often as after it) — and a knee massager posted 11.4 minutes ahead of its
 * ad was confirmed by the merchant after the pass refused to link it. Half a
 * minute to twenty-two minutes apart is one offer, not two.
 *
 * The extra reach is paid for with evidence, never with time alone: a photo
 * must already match the ad's product class and every printed word the ad
 * shares. A weak overlap keeps the ten-minute rule, and this is the same
 * strength `distant` already trusts when deciding whether to keep the
 * candidate at all.
 */
export const VISION_STRONG_LEXICAL_AUTO_LINK_MAX_MS = 30 * 60_000;

/**
 * Whether a photo and its best ad are close enough in time for a link.
 *
 * Split out from the scoring loop so the policy is one readable function
 * rather than a nested ternary, and so the printed-identity path (a brand or
 * model code is its own evidence, ±2h after / −30m before) stays visibly
 * separate from the lexical path that needs the posting turn.
 */
export function visionAutoLinkWithinWindow(input: {
  gapMs: number;
  hasPrintedIdentity: boolean;
  categoryMatch: boolean;
  lexical: number;
}): boolean {
  if (!Number.isFinite(input.gapMs)) return false;
  if (input.hasPrintedIdentity) {
    return (
      input.gapMs >= -VISION_AUTO_LINK_MAX_BEFORE_MS &&
      input.gapMs <= VISION_AUTO_LINK_MAX_AFTER_MS
    );
  }
  const strong =
    input.categoryMatch && input.lexical >= VISION_MATCH_MAX_LEXICAL_SCORE;
  // Before and after stay separate constants even while both are ten minutes:
  // a merchant who posts the description first is the commoner case, and the
  // pair should be tunable independently without editing this function.
  const before = strong
    ? VISION_STRONG_LEXICAL_AUTO_LINK_MAX_MS
    : VISION_LEXICAL_AUTO_LINK_MAX_BEFORE_MS;
  const after = strong
    ? VISION_STRONG_LEXICAL_AUTO_LINK_MAX_MS
    : VISION_LEXICAL_AUTO_LINK_MAX_AFTER_MS;
  return input.gapMs >= -before && input.gapMs <= after;
}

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
    const modelCode = printedModelCode(fingerprint.model);
    const modelWords = canonicalProductWords(modelCode ? fingerprint.model ?? "" : "");
    const brandStems = new Set(words(fingerprint.brand ?? "").map(word => word.stem));
    const categoryStems = new Set(
      words(fingerprint.category)
        .filter(word => isDistinctive(word) && !brandStems.has(word.stem))
        .map((word) => word.stem),
    );
    const ranked = eligibleCandidates.map((text) => {
      const exactModel = Boolean(modelCode && (/^\d+$/.test(modelCode)
        ? extractProductIdentifiers(text.text).skus.has(`sku:${modelCode}`)
        : containsPhrase(phrases.get(text.id)!, modelWords)));
      const identity =
        (containsPhrase(phrases.get(text.id)!, brandWords) ? VISION_MATCH_IDENTITY_SCORE : 0) +
        (exactModel ? VISION_MATCH_IDENTITY_SCORE : 0);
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
        exactModel,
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
      [fingerprint.brand, modelCode ? `model ${fingerprint.model}` : null, fingerprint.visibleText]
        .filter(Boolean)
        .join(" "),
      best.text.text,
    );
    const weakLexicalWithBrandMismatch =
      brandMismatch && best.identity === 0 && best.lexical < VISION_MATCH_MAX_LEXICAL_SCORE;
    const bestGapMs = image.timestampMs - best.text.timestampMs;
    const hasPrintedIdentity = best.identity >= VISION_MATCH_IDENTITY_SCORE;
    const withinAutoTimeWindow = visionAutoLinkWithinWindow({
      gapMs: bestGapMs,
      hasPrintedIdentity,
      categoryMatch: best.categoryMatch,
      lexical: best.lexical,
    });
    const modelMatch = best.exactModel && (/[a-z]/.test(modelCode ?? "") || best.categoryMatch);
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
    // A new standalone offer ends this supplier's turn even if both
    // ads are within a minute. A bystander or price fragment is not a turn.
    const nearerOffer = !modelMatch && eligibleCandidates.some(other => {
      if (other.id === best.text.id) return false;
      if (Math.abs(bestGapMs) > VISION_MATCH_TIME_WINDOW_MS &&
          Math.abs(image.timestampMs - other.timestampMs) <= VISION_MATCH_TIME_WINDOW_MS) return true;
      return other.timestampMs > Math.min(image.timestampMs, best.text.timestampMs) &&
        other.timestampMs < Math.max(image.timestampMs, best.text.timestampMs) &&
        isClearSingleProductTextAnchor(other.text) && Boolean(offerConflict(best.text.text, other.text));
    });
    const brandOnly = hasPrintedIdentity && !modelMatch && !best.categoryMatch;
    const tooFar = Math.abs(bestGapMs) > WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS;
    const weakMargin = margin < VISION_MATCH_MIN_MARGIN;
    const lowEvidence = !modelMatch && (!best.categoryMatch || (!hasPrintedIdentity && best.lexical < 2));
    const strong = !tooFar && !lowEvidence &&
      !weakMargin &&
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
      note: categoryConflict ? "category_conflict"
        : nearerOffer ? "nearer_offer"
        : modelConflict ? "model_conflict"
        : brandOnly ? "brand_only"
        : (tooFar || !withinAutoTimeWindow) ? "time_gap"
        : brandMismatch ? "brand_not_in_text"
        : !strong && second && weakMargin ? "ambiguous_match"
        : !strong && (lowEvidence || weakMargin) ? "weak_match"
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

// Interpret the existing reading instead of changing the prompt and buying
// the whole cache again. These hints never establish product identity.
export function imageRole(fp: WhatsAppImageFingerprint) {
  if (fp.isLogoOnly) return "logo";
  if (fp.isProduct === false) return "non_product";
  const text = `${fp.category ?? ""} ${fp.visibleText ?? ""}`;
  if (/عدة منتجات|منتجات متنوعة|multiple products/i.test(text)) return "multiple";
  if (/قائمة أسعار|price list/i.test(text)) return "price";
  if (/جدول المقاسات|size chart/i.test(text)) return "size";
  if (/الألوان المتاحة|available colors/i.test(text)) return "color";
  if (/طريقة الاستخدام|how to use/i.test(text)) return "use";
  if (/الملحقات|محتويات العلبة|accessories/i.test(text)) return "accessory";
  if (/عبوة المنتج|تغليف|packaging/i.test(text)) return "packaging";
  if (/منظر جانبي|side view/i.test(text)) return "side";
  if (/المواصفات|specifications|[0-9٠-٩]\s*(?:rpm|mah|واط)/iu.test(text)) return "specs";
  return "product";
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
  imageRoles?: Record<string, ReturnType<typeof imageRole>>;
  coverId?: string;
  similarPhotos?: number;
  specifications?: Record<string,number|string>;
  coverage?: { analyzedImages: number; expectedImages: number; analysisPaused?: boolean; expiredImages?: number };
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
  const categories = new Map<string, Set<string>>();
  const models = new Map<string, Set<string>>();
  const readings = new Map(images.map(image => [image.id, image.fingerprint]));
  for (const image of images) {
    const message = byId.get(image.id);
    const album = message && confirmedAlbumOf(message);
    // An orphan may have no words in common with the winning ad precisely
    // because it depicts a different product. Check the reading independently.
    if (album && image.fingerprint.category && !image.fingerprint.isLogoOnly) {
      const category = explicitCategory(image.fingerprint.category);
      if (category) {
        const values = categories.get(album) ?? new Set<string>();
        values.add(category);
        categories.set(album,values);
      }
    }
    const model = printedModelCode(image.fingerprint.model);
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
    const fp = readings.get(message.id);
    // A logo-only insert can accompany an identified product. A real photo
    // with only a shared brand, a second target or a different code cannot.
    const logoInsert = fp?.isLogoOnly && !fp.model && !fp.category;
    if (["model_conflict", "time_gap", "category_conflict", "nearer_offer"].includes(decision.note ?? "") ||
        (decision.note === "brand_only" && !logoInsert) ||
        (fp && imageRole(fp) === "multiple")) conflictingGroups.add(key);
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
    if (!album) {
      const fp = readings.get(group.imageId);
      if (fp && (fp.isLogoOnly || imageRole(fp) === "multiple") && group.decision.textId && !group.decision.note) {
        group.decision = {
          ...group.decision,
          decision: "review",
          note: fp.isLogoOnly ? "brand_only" : "mixed_album",
          cause: fp.isLogoOnly ? "logo_only" : "multiple_products",
        };
      }
      continue;
    }
    // A winning photo cannot consent on behalf of a different product.
    const mixedCauses: string[] = [];
    if ((targets.get(group.key)?.size ?? 0) > 1) mixedCauses.push("targets");
    if ((categories.get(album)?.size ?? 0) > 1) mixedCauses.push("categories");
    if ((models.get(album)?.size ?? 0) > 1) mixedCauses.push("models");
    if (readings.get(group.imageId)?.isLogoOnly) mixedCauses.push("logo_only");
    if (conflictingGroups.has(group.key)) mixedCauses.push("conflict");
    if (mixedCauses.length > 0) {
      group.decision = {
        ...group.decision,
        decision: group.decision.textId ? "review" : "orphan",
        note: "mixed_album",
        cause: mixedCauses.join("+"),
      };
    }
    for (const message of messages) {
      if (confirmedAlbumOf(message) === album && !group.memberIds.includes(message.id)) {
        group.memberIds.push(message.id);
      }
    }
  }
  for (const group of byGroup.values()) {
    const roles = group.memberIds.flatMap(id => {
      const fp = readings.get(id);
      return fp ? [[id, imageRole(fp)] as const] : [];
    });
    // A single readable label among mostly anonymous product shots is weak
    // evidence, not a contradiction. Keep existing links; ask on new ones.
    const products = roles.flatMap(([id, role]) =>
      role === "product" || role === "side" ? [readings.get(id)!] : [],
    );
    const anonymous = products.filter(
      fp => !fp.brand && !fp.model && !fp.visibleText?.trim(),
    );
    if (group.decision.decision === "auto" && products.length >= 3 &&
        anonymous.length > products.length / 2 &&
        !roles.some(([id]) => printedModelCode(readings.get(id)?.model ?? null))) {
      group.decision = { ...group.decision, decision: "review", note: "weak_album_identity" };
    }
    if (roles.length) group.imageRoles = Object.fromEntries(roles);
    const cover = roles.find(([,role]) => role === "product") ?? roles.find(([,role]) => role === "side");
    if (cover) group.coverId = cover[0];
    const hashes: string[] = [];
    const specs = new Map<string, Set<string|number>>();
    for (const [id] of roles) {
      const fp = readings.get(id)!;
      if (fp.perceptualHash) {
        if (hashes.some(hash => similarPhoto(hash,fp.perceptualHash))) group.similarPhotos = (group.similarPhotos ?? 0)+1;
        hashes.push(fp.perceptualHash);
      }
      for (const [key,value] of Object.entries(fp.specifications ?? {})) {
        const values = specs.get(key) ?? new Set<string|number>();
        values.add(value);
        specs.set(key,values);
      }
    }
    if (specs.size) group.specifications = Object.fromEntries([...specs].filter(([,v]) => v.size === 1).map(([k,v]) => [k,[...v][0]]));
  }
  return [...byGroup.values()];
}

// Shadow only: evidence points, not probabilities. A category match and
// OCR overlap do not on their own earn distinctive visual identity points.
export function shadowVisionRank(group: VisionMatchGroup, image: VisionMatchImage, ad: VisionMatchText) {
  const fp = image.fingerprint;
  const code = printedModelCode(fp.model);
  const tokens = canonicalProductWords(ad.text);
  const model = Boolean(code && (/^\d+$/.test(code)
    ? extractProductIdentifiers(ad.text).skus.has(`sku:${code}`)
    : containsPhrase(tokens, canonicalProductWords(fp.model ?? ""))));
  const brand = containsPhrase(tokens, canonicalProductWords(fp.brand ?? ""));
  const category = explicitCategory(fp.category);
  const gap = Math.abs(image.timestampMs - ad.timestampMs);
  const role = imageRole(fp);
  const distinctive = model && brand && role !== "logo" && role !== "non_product" &&
    containsPhrase(canonicalProductWords(fp.visibleText), canonicalProductWords(fp.model ?? ""));
  const points = (model ? 35 : 0) + (distinctive ? 25 : 0) +
    (category && category === explicitCategory(ad.text) ? 15 : 0) + (brand ? 5 : 0) +
    Math.min(10,group.decision.lexical * 5) +
    (gap <= 30_000 ? 10 : gap <= 120_000 ? 8 : gap <= 300_000 ? 5 : gap <= 600_000 ? 2 : 0);
  const tier = points >= 90 && group.decision.decision === "auto" && gap <= 600_000 ? "auto"
    : points >= 75 ? "high" : points >= 55 ? "medium" : points >= 35 || group.decision.note ? "review" : "hidden";
  return { points, tier };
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
        confidence: group.decision.note === "weak_album_identity" ? 0.6 : ["nearer_offer", "time_gap", "separate_offers", "category_conflict", "mixed_album", "brand_only", "incomplete_album", "model_conflict", "price_conflict"].includes(group.decision.note ?? "") ? 0.35 : Math.min(0.85, 0.4 + group.decision.score / 10),
        ...(Number.isFinite(textMs) && Number.isFinite(imageMs) ? { gapMs: imageMs - textMs } : {}),
        ...group.coverage,
        imageRoles: group.imageRoles, coverId: group.coverId, specifications: group.specifications, similarPhotos: group.similarPhotos,
        visionScore: group.decision.score,
        matchedWords: group.decision.matchedWords,
        note: group.decision.note,
        ...(group.decision.cause ? { cause: group.decision.cause } : {}),
      },
    });
  }
  return suggestions;
}
