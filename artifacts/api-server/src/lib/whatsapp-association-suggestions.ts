import { findPriceMentions } from "./product-price-parsing.ts";
import { currencyCodeFromEvidence } from "./product-currency-resolution.ts";
import {
  canShareWhatsAppMediaGroup,
  isConfirmedWhatsAppMediaGroupSource,
  whatsAppAlbumGroupKey,
} from "./whatsapp-album-relations.ts";
import { normalizeArabicDigits } from "./arabic-digits.ts";
import { stripArabicDiacritics } from "./arabic-text.ts";
import { whatsappAssociationPairKey } from "./whatsapp-content-association-logic.ts";
import {
  canonicalWhatsAppSenderId,
  sameWhatsAppSender,
} from "./whatsapp-message-sender.ts";
import { isEmptyWhatsAppAlbumContainer } from "./whatsapp-product-bundle-settle.ts";

export type WhatsAppSuggestionMessage = {
  id: string;
  remoteMessageId: string;
  senderId: string | null;
  textBody: string | null;
  caption: string | null;
  mediaAvailable: boolean;
  mediaGroupId: string | null;
  mediaGroupSource: string | null;
  mediaGroupExpectedCount?: number | null;
  messageType?: string | null;
  mediaDownloadStatus?: string | null;
  messageTimestamp: string | null;
  createdAt: string;
  replyToRemoteId: string | null;
  /** All tracked rows, including pending and failed attachments. */
  mediaCount: number;
  /** Media that is stored and can actually be previewed; omitted by legacy callers. */
  storedMediaCount?: number;
  pendingMediaCount?: number;
  failedMediaCount?: number;
  /** Subset of failedMediaCount classified as expired at WhatsApp. */
  expiredMediaCount?: number;
  /** Optional scope guards. A DM (`groupId: null`) is never a product source. */
  workspaceId?: string | null;
  instanceName?: string | null;
  /**
   * Content identity (whatsapp-content-identity.ts): messages sharing a key
   * are re-posts of one offer. `null`/absent means "no strong identity" and
   * the message never auto-joins another occurrence.
   */
  contentKey?: string | null;
  /** Stored-image fingerprints feeding `contentKey` (also shown in review). */
  imageSha256s?: readonly string[];
  groupId?: string | null;
  groupJid?: string | null;
};

/**
 * Machine-readable explanation of why a pair was suggested or auto-linked.
 * Persisted on `mena_whatsapp_link_candidates.evidence` and rendered as chips
 * in the link-review UI so a merchant never has to guess why two messages were
 * paired.
 */
export type WhatsAppLinkEvidence = {
  rule: "reply" | "album" | "unambiguous_album" | "model_or_sku" | "lexical" | "continuation" | "proximity" | "vision";
  autoAcceptable: boolean;
  confidence: number;
  gapMs?: number;
  sharedModels?: string[];
  sharedSkus?: string[];
  sharedTokens?: string[];
  matchedWords?: string[];
  imageRoles?: Record<string, string>;
  coverId?: string;
  similarPhotos?: number;
  specifications?: Record<string,number|string>;
  visionScore?: number;
  visionBrand?: string | null;
  visionModel?: string | null;
  analysisPaused?: boolean;
  analyzedImages?: number;
  expectedImages?: number;
  /**
   * Photos WhatsApp no longer serves. Reported so the merchant can see why an
   * album carries fewer images than it was posted with; never a reason to
   * block a link.
   */
  expiredImages?: number;
  note?: string | null;
  /**
   * Which condition produced a compound note, joined with `+` — e.g.
   * `targets+categories` on a `mixed_album`. Diagnostic only: it splits one
   * opaque reason into the four different problems it can stand for.
   */
  cause?: string | null;
  /**
   * Content-occurrence annotation (strict plan Phase 2): set when the
   * source or candidate content was posted more than once, so the review UI
   * can say "this offer was posted N times" instead of making the merchant
   * adjudicate each re-post separately.
   */
  contentKey?: string;
  sourceOccurrences?: number;
  candidateOccurrences?: number;
};

export type WhatsAppAssociationSuggestion = {
  sourceMessageId: string;
  candidateMessageId: string;
  candidateGroupKey: string;
  candidateMediaGroupId: string | null;
  sourceText: string | null;
  candidateText: string | null;
  /** Number of stored candidate media items available for preview. */
  candidateMediaCount: number;
  reason: string;
  evidence?: WhatsAppLinkEvidence;
};

// Callers normally pass a single group; still fail closed if a mixed set has
// incomplete scope metadata. Legacy callers that omit every scope field on
// both messages remain supported, but an unscoped row can never match a scoped
// row by accident.
function sameSuggestionScope(a: WhatsAppSuggestionMessage, b: WhatsAppSuggestionMessage): boolean {
  if (a.groupId === null || b.groupId === null) return false;
  for (const field of ["workspaceId", "instanceName", "groupId", "groupJid"] as const) {
    if ((a[field] !== undefined || b[field] !== undefined) && a[field] !== b[field]) {
      return false;
    }
  }
  return true;
}

export function hasWhatsAppSuggestionMedia(message: WhatsAppSuggestionMessage): boolean {
  // Live database-backed callers always supply this count. Do not let a
  // pending, failed or expired attachment make a message look like a usable
  // photo candidate; its text/caption can still be used independently.
  if (message.storedMediaCount !== undefined) {
    return message.storedMediaCount > 0;
  }
  // Backwards-compatible fallback for pure/legacy callers without media status.
  return message.mediaAvailable || message.mediaCount > 0;
}

export function hasPendingWhatsAppSuggestionMedia(message: WhatsAppSuggestionMessage): boolean {
  if ((message.pendingMediaCount ?? 0) > 0) return true;
  if (message.storedMediaCount !== undefined) {
    return message.mediaAvailable &&
      message.storedMediaCount === 0 &&
      (message.failedMediaCount ?? 0) === 0;
  }
  return false;
}

export function whatsAppSuggestionMessageText(message: WhatsAppSuggestionMessage): string | null {
  const body = message.textBody?.trim();
  if (body) return body;
  const caption = message.caption?.trim();
  return caption || null;
}

const hasMessageMedia = hasWhatsAppSuggestionMedia;
const hasPendingMedia = hasPendingWhatsAppSuggestionMedia;
const messageText = whatsAppSuggestionMessageText;

function uniqueSuggestionMessages(
  messages: readonly WhatsAppSuggestionMessage[],
): WhatsAppSuggestionMessage[] {
  const unique = new Map<string, WhatsAppSuggestionMessage>();
  for (const message of messages) {
    if (unique.has(message.id)) continue;
    const canonicalSender = canonicalWhatsAppSenderId(message.senderId);
    unique.set(
      message.id,
      canonicalSender === message.senderId
        ? message
        : { ...message, senderId: canonicalSender },
    );
  }
  return [...unique.values()];
}

function compareSuggestionCandidates(
  left: WhatsAppSuggestionMessage,
  right: WhatsAppSuggestionMessage,
  source: WhatsAppSuggestionMessage,
): number {
  const leftIsReply = left.replyToRemoteId === source.remoteMessageId;
  const rightIsReply = right.replyToRemoteId === source.remoteMessageId;
  if (leftIsReply !== rightIsReply) return leftIsReply ? -1 : 1;
  const leftTime = messageTime(left);
  const rightTime = messageTime(right);
  const sourceTime = messageTime(source);
  return Math.abs(leftTime - sourceTime) - Math.abs(rightTime - sourceTime) ||
    leftTime - rightTime ||
    messageCreatedAtTime(left) - messageCreatedAtTime(right) ||
    left.id.localeCompare(right.id);
}

function safeWindowMs(requested: number, fallback: number): number {
  return Number.isFinite(requested) ? Math.max(0, requested) : fallback;
}

export const WHATSAPP_ASSOCIATION_SUGGESTION_WINDOW_MS = 10_000;
export const MAX_PROXIMITY_FALLBACK_CANDIDATES_PER_MESSAGE = 6;
export const MAX_AMBIGUOUS_NAME_SUGGESTIONS_PER_MESSAGE = 4;

export function findWhatsAppAssociationSuggestions(
  messages: readonly WhatsAppSuggestionMessage[],
  windowMs = WHATSAPP_ASSOCIATION_SUGGESTION_WINDOW_MS,
  skipSources?: ReadonlySet<string>,
): Map<string, WhatsAppAssociationSuggestion[]> {
  const uniqueMessages = uniqueSuggestionMessages(messages);
  const maxWindowMs = safeWindowMs(
    windowMs,
    WHATSAPP_ASSOCIATION_SUGGESTION_WINDOW_MS,
  );
  const suggestionsByMessage = new Map<string, WhatsAppAssociationSuggestion[]>();
  for (const textMessage of uniqueMessages) {
    if (skipSources?.has(textMessage.id)) continue;
    const sourceText = messageText(textMessage);
    if (
      hasMessageMedia(textMessage) ||
      hasPendingMedia(textMessage) ||
      !textMessage.senderId ||
      !sourceText
    ) {
      continue;
    }

    const textTime = messageTime(textMessage);
    if (!Number.isFinite(textTime)) continue;

    const candidates = new Map<string, WhatsAppSuggestionMessage>();
    const sourceIsGreeting = isExplicitGreeting(sourceText);
    const textTokens = distinctiveProductTokens(sourceText);
    for (const candidate of uniqueMessages) {
      if (
        candidate.id === textMessage.id ||
        !hasMessageMedia(candidate) ||
        !sameSuggestionScope(textMessage, candidate) ||
        !sameWhatsAppSender(candidate.senderId, textMessage.senderId) ||
        canShareWhatsAppMediaGroup({
          mediaGroupId: textMessage.mediaGroupId,
          source: textMessage.mediaGroupSource,
          candidateMediaGroupId: candidate.mediaGroupId,
          candidateSource: candidate.mediaGroupSource,
        })
      ) {
        continue;
      }

      const isReplyMatch = candidate.replyToRemoteId === textMessage.remoteMessageId;
      if (!isReplyMatch && sourceIsGreeting) {
        continue;
      }
      // Do not suggest pairing two completely different self-contained product
      // offers (a full text-only product ad + a media ad that already carries
      // its own distinct product caption/price with zero shared tokens).
      // Short greetings/CTAs without a competing product offer remain eligible.
      if (
        !isReplyMatch &&
        isClearSingleProductTextAnchor(sourceText) &&
        isSelfContainedProductMedia(candidate)
      ) {
        const candidateText = messageText(candidate);
        const candidateTokens = distinctiveProductTokens(candidateText);
        const sharesDistinctiveToken = [...textTokens].some((token) =>
          candidateTokens.has(token),
        );
        if (
          !sharesDistinctiveToken ||
          hasConflictingProductModels(sourceText, candidateText)
        ) continue;
      }

      const candidateTime = messageTime(candidate);
      if (
        !Number.isFinite(candidateTime) ||
        Math.abs(candidateTime - textTime) > maxWindowMs
      ) {
        continue;
      }

      const groupKey = candidateGroupKeyFor(candidate);
      const existing = candidates.get(groupKey);
      if (
        !existing ||
        compareSuggestionCandidates(candidate, existing, textMessage) < 0
      ) {
        candidates.set(groupKey, candidate);
      }
    }

    if (candidates.size === 0) continue;
    const sourceIdentifiers = extractProductIdentifiers(sourceText);
    const sortedCandidates = [...candidates.entries()].sort(
      ([leftKey, left], [rightKey, right]) =>
        compareSuggestionCandidates(left, right, textMessage) ||
        leftKey.localeCompare(rightKey),
    );
    // Keep every explicit reply, but bound the 10-second Cartesian proximity
    // fallback so bursty imports (many messages sharing one timestamp) do not
    // flood the review inbox.
    let nonReplyCount = 0;
    const boundedCandidates = sortedCandidates.filter(([, candidate]) => {
      if (candidate.replyToRemoteId === textMessage.remoteMessageId) return true;
      if (nonReplyCount >= MAX_PROXIMITY_FALLBACK_CANDIDATES_PER_MESSAGE) {
        return false;
      }
      nonReplyCount += 1;
      return true;
    });
    suggestionsByMessage.set(
      textMessage.id,
      boundedCandidates
        .map(([candidateGroupKey, candidate]) => {
          const isReply = candidate.replyToRemoteId === textMessage.remoteMessageId;
          const candidateText = messageText(candidate);
          const candidateIdentifiers = extractProductIdentifiers(candidateText);
          const sharedModels = sharedIdentifierValues(
            sourceIdentifiers.models,
            candidateIdentifiers.models,
          );
          const sharedSkus = sharedIdentifierValues(
            sourceIdentifiers.skus,
            candidateIdentifiers.skus,
          );
          return {
            sourceMessageId: textMessage.id,
            candidateMessageId: candidate.id,
            candidateGroupKey,
            candidateMediaGroupId: isConfirmedCandidateAlbum(candidate)
              ? candidate.mediaGroupId
              : null,
            sourceText,
            candidateText,
            candidateMediaCount: candidateMediaCount(candidate, uniqueMessages),
            reason: isReply
              ? "WHATSAPP_REPLY_REFERENCE_REQUIRES_REVIEW"
              : "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW",
            evidence: {
              rule: isReply
                ? "reply"
                : sharedModels.length > 0 || sharedSkus.length > 0
                  ? "model_or_sku"
                  : "proximity",
              autoAcceptable: false,
              confidence: isReply ? 0.75 : sharedModels.length > 0 || sharedSkus.length > 0 ? 0.6 : 0.35,
              gapMs: messageTime(candidate) - textTime,
              ...(sharedModels.length > 0 ? { sharedModels } : {}),
              ...(sharedSkus.length > 0 ? { sharedSkus } : {}),
            },
          };
        }),
    );
  }
  return suggestionsByMessage;
}

const GREETING_PHRASES = new Set([
  "السلام", "سلام", "السلام عليكم", "وعليكم السلام",
  "السلام عليكم ورحمه الله", "السلام عليكم ورحمه الله وبركاته",
  "وعليكم السلام ورحمه الله", "وعليكم السلام ورحمه الله وبركاته",
  "اهلا", "اهلين", "اهلا وسهلا", "اهلا بكم", "مرحبا", "مرحبا بكم",
  "يا هلا", "يا مرحبا", "هلا", "هلا بك", "هلا والله", "حياك الله", "حياكم الله",
  "صباح", "صباح الخير", "صباح النور", "مساء", "مساء الخير", "مساء النور",
  "جمعه مباركه", "كل عام وانتم بخير", "تقبل الله", "عيدكم مبارك",
  "كيف الحال", "كيفك", "كيف حالك", "كيف امورك", "شكرا", "شكرا لك",
  "يعطيك العافيه", "يعطيكم العافيه", "الله يعافيك", "جزاك الله خير", "جزاكم الله خير",
  "بالتوفيق", "موفقين", "تم", "ابشر", "ان شاء الله",
  "hi", "hi there", "hello", "hello there", "hey", "hey there",
  "good morning", "good afternoon", "good evening", "how are you",
  "thanks", "thank you", "ok", "okay",
]);

const GREETING_PREFIX_RE = /^(?:السلام عليكم|وعليكم السلام|صباح الخير|صباح النور|صباحكم|مساء الخير|مساء النور|مساكم|اهلا وسهلا|مرحبا بكم|حياكم الله|يعطيك العافيه|يعطيكم العافيه|جمعه مباركه|كل عام وانتم بخير|جزاكم الله|الله يرزقكم)(?:\s|$)/;

function isExplicitGreeting(text: string | null): boolean {
  const value = text?.trim() ?? "";
  if (!value || /\p{N}/u.test(value)) return false;
  const words = normalizedBundleWords(value);
  if (words.length === 0) return false;
  const phrase = words.join(" ");
  if (GREETING_PHRASES.has(phrase)) return true;
  return (
    value.length <= 60 &&
    GREETING_PREFIX_RE.test(phrase) &&
    !/سعر|ريال|دولار|درهم|عرض|منتج|توصيل|ضمان/.test(phrase)
  );
}

function isGreetingLike(text: string | null): boolean {
  const value = text?.trim() ?? "";
  if (!value || /\p{N}/u.test(value)) return false;
  if (normalizedBundleWords(value).length === 0) return false;
  if (isExplicitGreeting(value)) return true;
  // Keep short generic chat (e.g. «متوفر؟» or «السعر؟») out of product
  // anchors, without treating a short model/product name as a greeting.
  return value.length < 16 && distinctiveProductTokens(value).size === 0;
}

function isConfirmedCandidateAlbum(message: WhatsAppSuggestionMessage): boolean {
  return Boolean(
    message.mediaGroupId &&
      isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource),
  );
}

/**
 * Multi-evidence bundling for group messages.
 *
 * Runs use original timestamps to find product context, but a nearby image is
 * only a review suggestion unless an actual reply or album reference links it.
 * The longer product-run window is not proof that a text describes the media.
 */
export const WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS = 10 * 60_000;
/**
 * Tighter window for strong-signal automatic linking between one clear product
 * text offer and one unlabelled confirmed album from the same sender.
 */
export const WHATSAPP_STRONG_ALBUM_AUTO_LINK_WINDOW_MS = 5 * 60_000;

export const WHATSAPP_BUNDLE_REASON = {
  reply: "WHATSAPP_REPLY_REFERENCE",
  album: "WHATSAPP_ALBUM_REFERENCE",
  unambiguousProductAlbum: "WHATSAPP_UNAMBIGUOUS_PRODUCT_ALBUM",
  productName: "WHATSAPP_PRODUCT_NAME_REFERENCE",
  continuation: "WHATSAPP_PRODUCT_CONTINUATION",
  mediaAfterProduct: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
  ambiguousMedia: "WHATSAPP_MEDIA_SEQUENCE_REQUIRES_REVIEW",
  ambiguousName: "WHATSAPP_PRODUCT_NAME_REQUIRES_REVIEW",
  visionMatch: "WHATSAPP_VISION_MATCH_REQUIRES_REVIEW",
} as const;

const AUTO_ACCEPTABLE_BUNDLE_REASONS = new Set<string>([
  WHATSAPP_BUNDLE_REASON.reply,
  WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum,
  // Names, continuations, and loose/ambiguous media stay as review suggestions.
  // Only explicit replies and unambiguous single-product text → single-album
  // pairs (verified by all six strong-signal guards) are auto-accepted.
]);

export function isAutoAcceptableProductBundleReason(reason: string): boolean {
  return AUTO_ACCEPTABLE_BUNDLE_REASONS.has(reason);
}

// Category, colour, price, currency, spec, and boilerplate words cannot
// identify a product. Only the distinctive remainder of a message can open or
// join a named run.
export const BUNDLE_GENERIC_TOKENS = new Set([
  "سعر", "اسعار", "ريال", "ريالات", "يمني", "يمنيه", "سعودي", "سعوديه",
  "اماراتي", "دولار", "دولارات", "درهم", "دينار", "جنيه", "ليره",
  "عمله", "قديمه", "جديده", "sar", "yer", "usd", "aed",
  "متوفر", "متوفره", "توفر", "يتوفر", "تتوفر", "موجود", "موجوده", "متاح", "متاحه",
  "وصل", "وصلت", "وصلنا", "حصري", "حصريا", "عرض", "عروض", "تخفيض", "تخفيضات", "خصم",
  "عرطه", "فقط", "وكاله", "مضمون", "مضمونه", "رسمي", "رسميه", "عادي", "زيرو",
  "نظيف", "نظيفه", "مشرخ", "خام", "خامه", "قطعه", "طقم", "متعدده",
  "لون", "الوان", "اسود", "ابيض", "احمر", "ازرق", "اخضر", "فضي", "ذهبي", "بيج",
  "صوره", "صور", "صوره/products", "كاميرا", "جديد", "كميه", "مقاس", "مقاسات",
  "جوده", "عالي", "اصلي", "اصليه", "ضمان", "توصيل", "شحن", "طلب", "اطلب", "للطلب",
  "استفسار", "استفسارات", "تواصل", "واتس", "واتساب", "موقع", "شامل", "مجاني", "مجانا",
  "جمله", "تجزئه", "محدوده", "ممتاز", "ممتازه", "رهيبه", "فخامه", "شياكه", "جمال", "اناقه",
  "الان", "لدينا", "عندنا", "تجدون", "مناسب", "مناسبه", "جهاز",
  "ذاكره", "رام", "شريحه", "شريحتين", "اكتروني", "الكتروني", "واحده",
  "ساعه", "ساعات", "حذاء", "منتج", "منتجات", "تفاصيل", "مواصفات", "وصف",
  // Generic merchant promotional/hype phrases that never identify a product
  // (e.g. «الاكثر طلباً», «الأكثر مبيعاً», «دلع الدلع😍», «عرض خاص لفترة محدودة»).
  "اكثر", "طلبا", "مبيعا", "دلع", "حديثا", "جديدنا", "خاص", "خاصه",
  "فتره", "لفتره", "سارع", "سارعوا", "تفوت", "فرصه", "كبرى", "اقوى",
  "افضل", "اروع", "اجمل", "روعه", "تحفه", "حكايه", "خيال", "مفاجاه",
  "تنزيلات", "عاجل", "لحق", "لحقوا", "احجز", "حجز", "مميز", "مميزه",
  "رائع", "رائعه", "فخم", "فخمه", "انيق", "انيقه", "ترند",
  "شباب", "الجميع", "متابعينا", "زبائننا", "عملائنا", "اخوان", "احبه",
  "price", "color", "photo", "image", "available", "new", "product",
  // Model tiers (pro/max/mini/plus/ultra) are deliberately NOT generic:
  // stripping them equates an iPhone 15 with an iPhone 15 Pro Max.
  "super", "smart", "auto",
  "led", "usb", "vip", "original", "best", "top", "hot", "sale", "free",
  "set", "pack", "box", "size", "one", "pcs", "body", "hair", "skin",
  "face", "care", "beauty", "home", "kitchen", "clean", "power",
  "portable", "digital", "wireless", "bluetooth", "rechargeable",
]);

function normalizedBundleWords(text: string): string[] {
  return stripArabicDiacritics(normalizeArabicDigits(text).normalize("NFKC"))
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    // Collapse Arabic decorative elongations (e.g. «عرررررطه» -> «عرطه»,
    // «نووووت» -> «نوت», «زيروووووو» -> «زيرو») while keeping English
    // model codes intact.
    .replace(/([\u0621-\u064A])\1{2,}/g, "$1")
    .toLocaleLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function canonicalBundleWord(token: string): string {
  return token
    .replace(/^ال(?=\p{L}{3,})/u, "")
    .replace(/^(?:وال|بال|لل)(?=\p{L}{3,})/u, "")
    .replace(/^[وب](?=\p{L}{3,})/u, "");
}

const BUNDLE_STOP_WORDS = new Set(["من", "في", "مع", "the", "and", "for", "على", "الى", "إلى"]);

/** Canonical words in the order they were written, duplicates included. */
function canonicalWordList(text: string): string[] {
  return normalizedBundleWords(text)
    .filter((token) => token.length > 2 && !BUNDLE_STOP_WORDS.has(token))
    .map(canonicalBundleWord);
}

function bundleTokens(text: string): Set<string> {
  return new Set(canonicalWordList(text));
}

/**
 * Canonical words of a text, in the order they were written: normalized,
 * digits in Latin, definite article and و/ب/ل prefixes stripped. Callers that
 * compare a message with something other than another message — the text
 * printed on a photo, for instance — tokenize through here so both sides fold
 * identically. Order is kept because a brand is two words that only mean
 * something next to each other («Spin & Tone» inside «Relax & Spin Tone»).
 */
export function canonicalProductWords(text: string | null): string[] {
  return canonicalWordList(text ?? "");
}

/** Distinctive words of a message: what may open or join a named product run. */
export function distinctiveProductTokens(text: string | null): Set<string> {
  return new Set([...bundleTokens(text ?? "")].filter((token) =>
    !BUNDLE_GENERIC_TOKENS.has(token) && !/^\p{N}+$/u.test(token),
  ));
}

/**
 * Function words: pronouns, auxiliaries, prepositions and adverbs that carry no
 * product identity. They are deliberately NOT added to `BUNDLE_GENERIC_TOKENS`,
 * because that set also decides what may anchor a run and what counts as a
 * greeting; widening it would change how a short caption such as «متوفر اليوم»
 * behaves. They are removed only when two product texts are compared, where a
 * shared «تساعد» or «تحت» must not make two different products look alike.
 *
 * Entries are canonical forms (definite article and و/ب/ل prefixes stripped).
 */
export const BUNDLE_FUNCTION_WORDS = new Set([
  "علي", "الي", "هذا", "هذه", "هاذا", "هاذه", "هذي", "ذلك", "تلك", "الذي", "التي", "الذين", "لاتي",
  "يمكن", "يمكنك", "كل", "بعض", "حيث", "بعد", "قبل", "فوق", "تحت", "حول", "بين",
  "او", "ام", "لكن", "بل", "قد", "كان", "كانت", "يكون", "تكون", "هو", "هي", "هم", "هن",
  "ان", "انا", "نحن", "انت", "كم", "ما", "لا", "لم", "لن", "اذا", "لو", "مما",
  "منها", "منه", "بها", "به", "لها", "له", "عليها", "عليه", "ايضا", "جدا", "فان", "وان",
  "تاتي", "ياتي", "جاء", "جاءت", "تم", "تتم", "اليوم", "امس", "غدا", "شكل", "طريقه",
  "فيديو", "فيديوهات", "يوم", "ايام", "حاجه", "شي", "شيء", "وقت", "مره", "مرات", "اكيد",
]);

/** Alphanumeric model/code token such as `g10028` or `s25` (letters AND digits). */
const ALPHANUMERIC_CODE_PATTERN = /^(?=.*[a-z])(?=.*\d)[a-z0-9-]+$/i;

/**
 * How alike two product texts must be, by distinctive-token overlap, before the
 * second may join the first's run.
 *
 * Two different products share a handful of ordinary words («حرارة», «كهرباء»,
 * «حجم»), and one shared word used to chain a whole batch of offers into a
 * single run: every later photo was then suggested to the first product, and
 * the strong text → album link could never fire because the run held more than
 * one message. A run is one product, so two product texts now join only when
 * they share a brand/model/code token or are lexically near-identical.
 */
export const SAME_PRODUCT_TEXT_SIMILARITY = 0.5;

/** Distinctive tokens minus function words: what may equate two product texts. */
export function productIdentityTokens(text: string | null): Set<string> {
  return new Set([...distinctiveProductTokens(text)].filter((token) =>
    !BUNDLE_FUNCTION_WORDS.has(token),
  ));
}

function tokenOverlap(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / (left.size + right.size - shared);
}

/** A message that describes a product, as opposed to a price/colour continuation or emoji-only caption. */
function isProductTextMessage(message: WhatsAppSuggestionMessage): boolean {
  const text = messageText(message);
  if (!text || isContinuationText(text)) return false;
  return normalizedBundleWords(text).length > 0 &&
    hasSubstantiveAlbumCaption(message.textBody, message.caption);
}

function sharedIdentifierValues(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): string[] {
  const compact = (value: string) => value.startsWith("code:") ? value.replaceAll("-", "") : value;
  const keys = new Set([...right].map(compact));
  return [...left].filter(value => keys.has(compact(value))).sort();
}

/**
 * Whether a product text describes the same product as a run's anchor text.
 *
 * A shared model signature, SKU, or alphanumeric code is identity. A single
 * shared brand word («samsung», «dSP», «sony») is NOT: two different models
 * from one brand must share more than the brand name before joining one run.
 */
function describesSameProduct(
  identityTokens: ReadonlySet<string>,
  identifiers: ProductIdentifiers,
  run: ProductBundleRun,
): boolean {
  if (
    sharedIdentifierValues(identifiers.skus, run.anchorIdentifiers.skus).length > 0 ||
    sharedIdentifierValues(identifiers.models, run.anchorIdentifiers.models).length > 0
  ) {
    return true;
  }
  const overlap = tokenOverlap(identityTokens, run.anchorIdentityTokens);
  if (overlap >= SAME_PRODUCT_TEXT_SIMILARITY) return true;
  const shared = sharedIdentifierValues(identityTokens, run.anchorIdentityTokens);
  if (shared.some((token) => ALPHANUMERIC_CODE_PATTERN.test(token) && token.length >= 4)) {
    return true;
  }
  return shared.length >= 2 && overlap >= 0.34;
}

const MODEL_FAMILY_ALIASES = new Map<string, string>([
  ["iphone", "iphone"], ["ايفون", "iphone"],
  ["ipad", "ipad"], ["ايباد", "ipad"],
  ["galaxy", "galaxy"], ["جلاكسي", "galaxy"], ["جالكسي", "galaxy"], ["جالاكسي", "galaxy"],
  ["note", "note"], ["نوت", "note"],
  ["redmi", "redmi"], ["ريدمي", "redmi"],
  ["poco", "poco"], ["بوكو", "poco"],
  ["pixel", "pixel"], ["بكسل", "pixel"],
  ["macbook", "macbook"], ["ماكبوك", "macbook"],
  ["realme", "realme"], ["ريلمي", "realme"],
  ["reno", "reno"], ["mate", "mate"], ["ميت", "mate"],
  ["s", "s"], ["اس", "s"], ["a", "a"],
  ["m", "m"], ["ام", "m"], ["z", "z"], ["زد", "z"], ["v", "v"],
]);

/** Model tier words in Arabic and English that distinguish variants of one number. */
const MODEL_TIER_ALIASES = new Map<string, string>([
  ["pro", "pro"], ["برو", "pro"],
  ["max", "max"], ["ماكس", "max"],
  ["plus", "plus"], ["بلس", "plus"], ["بلاص", "plus"],
  ["ultra", "ultra"], ["الترا", "ultra"], ["ترا", "ultra"],
  ["mini", "mini"], ["ميني", "mini"],
  ["lite", "lite"], ["لايت", "lite"],
  ["fe", "fe"],
]);

/** Storage/size units (`256GB`, `1.5L`, `500ml`) are specs, never SKUs or model codes. */
const SPEC_TOKEN_PATTERN = /^(?:ip[x0-9]\d|\d+(?:gb|tb|mb|ml|cl|kg|cm|mm|mah|ah|pcs?|hz|khz|mhz|ghz|kw|w|v|l|g|rpm|rmin|mins?|minutes?|hrs?|hours?|secs?|دوره|لفات?|واط|وات|فولت|هرتز|ملي|امبير|لتر|سم|مم|مل|جرام|قطعه|حبه|دقيقه|ساعه|جيجا|جيجابايت))$/iu;
const CODE_LABEL = /^(?:sku|code|model|no|كود|رمز|موديل|صنف|dsp|sokany)$/i;

// Unlabelled digits are neither identity nor negative evidence. In particular,
// a speed, year or IP rating must never veto an otherwise coherent album.
function isModelNumber(words: string[], index: number): boolean {
  const word = words[index], prev = words[index-1] ?? '', next = words[index+1] ?? '';
  if (/^(?:19|20)\d{2}$/.test(word) || PRICE_CONTEXT_WORDS.has(prev) || PRICE_CONTEXT_WORDS.has(next) ||
      SPEC_TOKEN_PATTERN.test(word + next) || /^(?:rpm|سرعه|قدره|سعه|عدد|سنه|عام|x|r)$/i.test(prev) ||
      /^(?:x|r|لفه|دورات|دقائق|ساعات|قطع|حبات|مقاس|جنوب|جنوبي|شمالي|قديم|جديد)$/u.test(next)) return false;
  return CODE_LABEL.test(prev) || /^(?:dsp|sokany)$/i.test(next) ||
    (prev === 'رقم' && CODE_LABEL.test(words[index-2] ?? ''));
}

export function printedModelCode(value: string | null | undefined): string | null {
  const code = normalizeArabicDigits(value ?? '').toLowerCase().replace(/[\s-]+/g,'');
  if (!code || SPEC_TOKEN_PATTERN.test(code) || /^(?:19|20)\d{2}$/.test(code)) return null;
  return /^(?:\d{4,8}|[a-z]+\d+[a-z0-9]*)$/.test(code) ? code : null;
}

const PRICE_CONTEXT_WORDS = new Set([
  "سعر", "بسعر", "بالسعر", "اسعار", "فقط", "عرطه", "بعرطه", "عرض", "خصم", "بعد",
  "قبل", "ريال", "ريالات", "يمني", "يمنيه", "سعودي", "سعوديه", "اماراتي", "دولار",
  "دولارات", "درهم", "دينار", "جنيه", "ليره", "رس", "price", "sar", "yer", "usd",
  "aed", "kwd", "qar", "omr", "bhd", "egp", "jod", "only",
]);

export type ProductIdentifiers = {
  models: Set<string>;
  skus: Set<string>;
};

/**
 * Extract model+tier signatures (`family:iphone:15:max:pro`, `family:s:25:ultra`)
 * and supplier SKUs (`sku:23505`, `code:g-10028`) separately from broad words.
 *
 * Tiers are part of the signature so `iPhone 15` and `iPhone 15 Pro` disagree
 * instead of collapsing onto `family:iphone:15`. Prices next to currency words
 * and capacity specs (`256GB`) are excluded from SKUs.
 */
export function extractProductIdentifiers(text: string | null): ProductIdentifiers {
  const models = new Set<string>();
  const skus = new Set<string>();
  if (!text) return { models, skus };
  const normalizedRaw = normalizeArabicDigits(text).toLowerCase()
    .replace(/\d+(?:\s*[x×*]\s*\d+){1,2}(?=\s*(?:cm|mm|سم|مم|\b))/giu, ' ')
    .replace(/\bip[ -]?[x0-9][ -]?\d\b/gi, ' ')
    .replace(/\b(?:r\s*[./]\s*p\s*[./]\s*m|r\s*\/\s*min)\b/gi, 'rpm');
  const words = normalizedBundleWords(normalizedRaw).map(token =>
    /^(?:واط|وات|الواط|الوات)$/.test(token) ? 'w' : canonicalBundleWord(token));
  const hyphenatedCodes = normalizedRaw.match(/[a-z]{1,6}-\d{2,}[a-z0-9-]*/g) ?? [];
  for (const token of hyphenatedCodes) skus.add(`code:${token}`);

  const readTiers = (startIndex: number): { tiers: string[]; nextIndex: number } => {
    const tiers: string[] = [];
    let cursor = startIndex;
    while (cursor < words.length) {
      const tier = MODEL_TIER_ALIASES.get(words[cursor]);
      if (tier) {
        tiers.push(tier);
        cursor += 1;
        continue;
      }
      if (words[cursor] === "اف" && words[cursor + 1] === "اي") {
        tiers.push("fe");
        cursor += 2;
        continue;
      }
      break;
    }
    return { tiers: [...new Set(tiers)].sort(), nextIndex: cursor };
  };

  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (SPEC_TOKEN_PATTERN.test(word)) continue;

    const family = MODEL_FAMILY_ALIASES.get(word);
    const next = words[index + 1];
    if (family && next && /^\d+$/u.test(next) && !SPEC_TOKEN_PATTERN.test(next + (words[index+2] ?? ""))) {
      const { tiers } = readTiers(index + 2);
      models.add(`family:${family}:${next}${tiers.length ? `:${tiers.join(":")}` : ""}`);
      continue;
    }

    // `<family> <compact>` such as `galaxy s25ultra` or `ايفون 15promax`.
    if (family && next && !SPEC_TOKEN_PATTERN.test(next)) {
      const adjacentCompact = next.match(/^([a-z]+)?(\d+)([a-z]*)$/i);
      if (adjacentCompact && (adjacentCompact[1] || adjacentCompact[3])) {
        const subFamily = MODEL_FAMILY_ALIASES.get(adjacentCompact[1] ?? "") ?? adjacentCompact[1];
        const tailTier = MODEL_TIER_ALIASES.get(adjacentCompact[3] ?? "");
        const { tiers: followingTiers } = readTiers(index + 2);
        const tiers = [...new Set([
          ...(tailTier ? [tailTier] : []),
          ...(adjacentCompact[3] && !tailTier && subFamily ? [adjacentCompact[3]] : []),
          ...followingTiers,
        ])].sort();
        if (subFamily) {
          models.add(`family:${subFamily}:${adjacentCompact[2]}${tiers.length ? `:${tiers.join(":")}` : ""}`);
        } else if (tailTier) {
          models.add(`family:${family}:${adjacentCompact[2]}:${tailTier}${followingTiers.length ? `:${followingTiers.join(":")}` : ""}`);
        }
        continue;
      }
    }

    const compactModel = word.match(/^([a-z]+)(\d+)([a-z]*)$/i);
    if (compactModel) {
      const compactFamily = MODEL_FAMILY_ALIASES.get(compactModel[1]);
      const tailTier = MODEL_TIER_ALIASES.get(compactModel[3]);
      const { tiers: followingTiers } = readTiers(index + 1);
      if (compactFamily) {
        const tiers = [...new Set([
          ...(tailTier ? [tailTier] : []),
          ...(compactModel[3] && !tailTier ? [compactModel[3]] : []),
          ...followingTiers,
        ])].sort();
        models.add(`family:${compactFamily}:${compactModel[2]}${tiers.length ? `:${tiers.join(":")}` : ""}`);
      } else {
        skus.add(`code:${word}`);
      }
      continue;
    }
    if (/^\d{4,8}$/u.test(word)) {
      if (!isModelNumber(words,index) || new RegExp(`[a-z]-${word}\\b`, "i").test(normalizedRaw)) continue;
      skus.add(`sku:${word}`);
    }
  }
  return { models, skus };
}

export function hasConflictingProductModels(leftText: string | null, rightText: string | null): boolean {
  return identifiersConflict(extractProductIdentifiers(leftText), extractProductIdentifiers(rightText));
}

function identifiersConflict(left: ProductIdentifiers, right: ProductIdentifiers): boolean {
  const modelsConflict =
    left.models.size > 0 &&
    right.models.size > 0 &&
    sharedIdentifierValues(left.models, right.models).length === 0;
  const skusConflict =
    left.skus.size > 0 &&
    right.skus.size > 0 &&
    sharedIdentifierValues(left.skus, right.skus).length === 0;
  return modelsConflict || skusConflict;
}

/**
 * Short promotional or hype captions such as «الاكثر طلباً», «دلع الدلع😍»,
 * «جديدنا», or «عرض خاص لفترة محدودة» carry no product name and no price/number.
 * They must never open a product-anchor run that sweeps later unrelated photos
 * into a mixed bundle, nor silently attach a promo photo onto an earlier
 * unrelated product text.
 */
function isGenericPromoOrHypeText(text: string | null): boolean {
  const value = text?.trim() ?? "";
  if (!value || /\p{N}/u.test(value)) return false;
  if (isContinuationText(value)) return false;
  if (distinctiveProductTokens(value).size > 0) return false;
  return bundleTokens(value).size > 0 && value.length <= 65;
}

function hasSubstantiveAlbumCaption(textBody: string | null, caption: string | null): boolean {
  const combined = [textBody?.trim(), caption?.trim()].filter(Boolean).join(" ").trim();
  if (!combined) return false;
  if (distinctiveProductTokens(combined).size > 0) return true;
  if (/\p{N}{2,}/u.test(combined)) return true;
  return /سعر|ريال|دولار|درهم|دينار|جنيه|ليرة|ليره|SAR|YER|USD|AED/iu.test(combined);
}

function priceUpdate(text: string | null) {
  return /^(?:تعديل|تصحيح|تحديث|نزل)\s+(?:ال)?سعر|^السعر الجديد|^بدل السعر السابق/u.test(text?.trim() ?? "");
}

function isContinuationText(text: string | null): boolean {
  const trimmed = text?.trim() ?? "";
  if (!trimmed) return false;
  if (priceUpdate(trimmed)) return true;
  if (/^[^\p{L}]*\p{N}/u.test(trimmed) && distinctiveProductTokens(trimmed).size === 0) {
    return true;
  }
  // Price call-outs such as «بسعر 150 ريال» (or «بالسعر 150 ريال») name no
  // product; the leading ب prefix hides what would otherwise be a سعر match.
  if (/^ب(?:ال)?سعر/.test(trimmed) && distinctiveProductTokens(trimmed).size === 0) {
    return true;
  }
  return /^(?:ال)?(?:سعر|متوفر|متاح|يتوفر|تتوفر|موجود|موجودة|لون|باللون|الألوان|الالوان|كمية|المقاس|مقاس|الجودة|جودة|الصناعة|صناعة|ضمان|التوصيل|توصيل|متبقي|باقي)/.test(trimmed);
}

const OFFER_DETAIL_MAX_LENGTH = 60;
const OFFER_DETAIL_COLORS =
  "(?:ال)?(?:أبيض|ابيض|أسود|اسود|أحمر|احمر|أزرق|ازرق|أخضر|اخضر|أصفر|اصفر|رمادي|رصاصي|بيج|فضي|ذهبي|وردي|زهري|بني|كحلي|عنابي|برتقالي|بنفسجي|زيتي|سماوي|تركواز|نحاسي|برونزي|تيتانيوم|لؤلؤي|كريمي|black|white|silver|gold|blue|red|green|gray|grey|pink|purple|beige|brown|yellow|orange)";
const OFFER_DETAIL_CURRENCY =
  "(?:ريال(?:\\s+(?:يمني|سعودي|عماني|قطري))?|دولار(?:\\s+(?:أمريكي|امريكي))?|درهم(?:\\s+(?:إماراتي|اماراتي))?|دينار|جنيه|ليرة|ليره|يمني|سعودي|ر\\.?\\s*[يس]\\.?|YER|SAR|USD|AED|\\$)";
// Positive monetary amounts only (up to 7 integer digits): reject zero
// amounts (0.00), irregular groupings (1,2,3), mixed thousand separators, and
// 8+ digit phone-like sequences even when split by dots or commas.
const OFFER_DETAIL_AMOUNT =
  "(?:[1-9](?:,\\d{3},\\d{3}|،\\d{3}،\\d{3}|٬\\d{3}٬\\d{3})(?:[.٫]\\d{1,2})?|[1-9]\\d{0,2}[,،٬]\\d{3}(?:[.٫]\\d{1,2})?|[1-9]\\d{0,2}\\.\\d{3}|[1-9]\\d{0,6}(?:[.٫]\\d{1,2})?|0[.٫](?:0[1-9]|[1-9]\\d?))";
const PHONE_LIKE_DIGIT_RUN_RE = /\d(?:[\s.,،٬٫\-–—/()]*\d){6,}/gu;
const DECIMAL_MONEY_RUN_RE =
  /^(?:[1-9](?:,\d{3},\d{3}|،\d{3}،\d{3}|٬\d{3}٬\d{3})|[1-9]\d{0,2}[,،٬]\d{3}|[1-9]\d{0,6})[.٫]\d{1,2}$/u;
const OFFER_DETAIL_PRICE_PREFIX =
  "(?:ب(?:ال)?سعر|(?:ال)?سعره?|(?:ال)?سعر\\s+(?:الحبة|الحبه|القطعة|القطعه|الجملة|الجمله|القطاعي|التجزئة|التجزئه|الواحد|الواحدة|الواحده|العرض|البيع|الجديد)|التكلفة|التكلفه|price)";
const OFFER_DETAIL_PRICE_SUFFIX =
  "(?:فقط|قديم|جديد|عملة\\s+قديمة|عمله\\s+قديمه|عملة\\s+جديدة|عمله\\s+جديده|للقطعة|للقطعه|للحبة|للحبه|للواحد|للواحدة|للواحده|شامل\\s+التوصيل|جملة|جمله|قطاعي|only)";
const OFFER_DETAIL_AVAIL_HEAD =
  "(?:متوفر(?:ة|ه)?|متاح(?:ة|ه)?|موجود(?:ة|ه)?|يتوفر|تتوفر)";
const OFFER_DETAIL_AVAIL_MOD =
  "(?:بالجملة\\s+والقطاعي|بالجمله\\s+والقطاعي|بالجملة\\s+والتجزئة|بالجمله\\s+والتجزئه|جملة\\s+وقطاعي|جمله\\s+وقطاعي|جملة\\s+وتجزئة|جمله\\s+وتجزئه|بالجملة|بالجمله|جملة|جمله|بالقطاعي|قطاعي|بالتجزئة|بالتجزئه|تجزئة|تجزئه|بالمفرق|مفرق|الآن|الان|حالياً|حاليا|فوراً|فورا|فوري|تسليم\\s+فوري|توصيل\\s+فوري|بكمية\\s+محدودة|بكميه\\s+محدوده|بكميات\\s+محدودة|بكميات\\s+محدوده|كمية\\s+محدودة|كميه\\s+محدوده|لدينا|عندنا|في\\s+المخزن|بالمخزن|من\\s+جديد|مجدداً|مجددا)";
const OFFER_DETAIL_WARRANTY_KIND =
  "(?:وكالة|وكاله|رسمي|شامل|فحص|تشغيل|استبدال|مصنعي|حقيقي|مضمون)";
const OFFER_DETAIL_WARRANTY_TERM =
  "(?:سنة|سنه|سنتين|سنتان|عام|عامين|عامان|شهر|شهرين|شهران|أسبوع|اسبوع|أسبوعين|اسبوعين|[1-9]\\d?\\s*(?:أشهر|اشهر|شهور|شهر|سنوات|سنة|سنه|أيام|ايام|يوم|أسابيع|اسابيع|أسبوع|اسبوع))";

const OFFER_DETAIL_PATTERNS: readonly RegExp[] = [
  // Availability (closed forms only)
  new RegExp(
    `^(?:${OFFER_DETAIL_AVAIL_HEAD}(?:\\s+${OFFER_DETAIL_AVAIL_MOD}){0,2}|(?:ال)?كمي[ةه]\\s+محدود[ةه]|available(?:\\s+now)?|in\\s+stock)$`,
    "iu",
  ),
  // Warranty
  new RegExp(
    `^(?:(?:مع\\s+|ال)?ضمان(?:\\s+${OFFER_DETAIL_WARRANTY_TERM}|\\s+${OFFER_DETAIL_WARRANTY_KIND})(?:\\s+${OFFER_DETAIL_WARRANTY_KIND}|\\s+${OFFER_DETAIL_WARRANTY_TERM})?|(?:1\\s+year|[1-9]\\d?\\s+(?:years?|months?|days?))\\s+warranty|warranty\\s+[1-9]\\d?\\s+(?:years?|months?|days?))$`,
    "iu",
  ),
  // Price with explicit label
  new RegExp(
    `^${OFFER_DETAIL_PRICE_PREFIX}\\s*:?\\s*\\$?\\s*${OFFER_DETAIL_AMOUNT}(?:\\s*(?:[أا]لف|[آا]لاف|k))?(?:\\s*${OFFER_DETAIL_CURRENCY})?(?:\\s+${OFFER_DETAIL_PRICE_SUFFIX})?$`,
    "iu",
  ),
  // Bare price requiring an explicit currency (never a plain number)
  new RegExp(
    `^(?:\\$\\s*${OFFER_DETAIL_AMOUNT}|${OFFER_DETAIL_AMOUNT}(?:\\s*(?:[أا]لف|[آا]لاف))?\\s*${OFFER_DETAIL_CURRENCY})(?:\\s+${OFFER_DETAIL_PRICE_SUFFIX})?$`,
    "iu",
  ),
  // Common colors (1..4) with explicit color label
  new RegExp(
    `^(?:(?:${OFFER_DETAIL_AVAIL_HEAD}\\s+)?(?:ب)?(?:ال)?لون|(?:ال)?[أا]لوان(?:\\s+(?:ال)?متوفر[ةه])?|${OFFER_DETAIL_AVAIL_HEAD}\\s+ب(?:ال)?[أا]لوان|colors?)\\s*:?\\s*(?:${OFFER_DETAIL_COLORS}(?:(?:\\s*[,،/\\-]\\s*|\\s+و\\s*|\\s+and\\s+|\\s+)${OFFER_DETAIL_COLORS}){0,3})$`,
    "iu",
  ),
  // Generic all-colors / multi-color statement
  new RegExp(
    `^(?:(?:${OFFER_DETAIL_AVAIL_HEAD}\\s+)?(?:ب)?(?:جميع|كل)\\s+(?:ال)?[أا]لوان|${OFFER_DETAIL_AVAIL_HEAD}\\s+بعد[ةه]\\s+[أا]لوان|all\\s+colors(?:\\s+available)?)$`,
    "iu",
  ),
];

// Normalized tokens permitted by the closed forms above that are intentionally
// absent from BUNDLE_GENERIC_TOKENS (so unrelated bundling rules stay untouched).
// Include prefixed Arabic forms because canonicalBundleWord strips leading و/ب/ال.
const OFFER_DETAIL_ALLOWED_TOKENS = new Set(
  [
    "ألوان", "وكالة", "سنة", "سنتين", "سنتان", "عام", "عامين", "عامان", "شهر", "شهرين", "شهران",
    "أسبوع", "أسبوعين", "أشهر", "شهور", "سنوات", "أيام", "يوم", "أسابيع",
    "رمادي", "رصاصي", "وردي", "زهري", "بني", "كحلي", "عنابي", "أصفر", "برتقالي",
    "بنفسجي", "زيتي", "سماوي", "تركواز", "نحاسي", "برونزي", "تيتانيوم", "لؤلؤي", "كريمي",
    "قطاعي", "مفرق", "فوري", "فورا", "حاليا", "كميات", "مخزن", "تسليم", "مجددا",
    "قديم", "حبة", "واحد", "واحدة", "بيع", "تكلفة", "سعره", "سعر", "عماني", "قطري",
    "أمريكي", "ألف", "آلاف", "جميع", "عدة", "فحص", "تشغيل", "استبدال", "مصنعي", "حقيقي",
    "black", "white", "silver", "gold", "blue", "red", "green", "gray", "grey",
    "pink", "purple", "beige", "brown", "yellow", "orange", "colors", "warranty",
    "year", "years", "month", "months", "day", "days", "only", "now", "stock", "all",
  ].flatMap((word) => [
    ...bundleTokens(word),
    ...bundleTokens(`ال${word}`),
    ...bundleTokens(`و${word}`),
    ...bundleTokens(`ب${word}`),
    ...bundleTokens(`لل${word}`),
  ]),
);

function normalizeOfferDetailText(raw: string): string {
  const withoutFormat = normalizeArabicDigits(
    stripArabicDiacritics(raw).replace(/\u0640/g, ""),
  )
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFE0E\uFE0F\u20E3\u200D]/g, "")
    .replace(/\p{Extended_Pictographic}/gu, " ")
    .replace(/[\u{1F1E6}-\u{1F1FF}]/gu, " ")
    .replace(/[*_~`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // Keep '?' / '؟' untouched so buyer questions like «متوفر؟» are rejected.
  return withoutFormat
    .replace(
      /^[\s.,،؛;:!\-–—/|•·()[\]{}"'«»]+|[\s.,،؛;:!\-–—/|•·()[\]{}"'«»]+$/gu,
      "",
    )
    .trim();
}

function hasPhoneLikeDigitRun(text: string): boolean {
  for (const match of text.matchAll(PHONE_LIKE_DIGIT_RUN_RE)) {
    const run = match[0];
    const core = DECIMAL_MONEY_RUN_RE.test(run)
      ? run.replace(/[.٫]\d{1,2}$/u, "")
      : run;
    const digits = core.replace(/\D/g, "");
    if (digits.length >= 8 || (digits.startsWith("0") && digits.length >= 7)) {
      return true;
    }
  }
  return false;
}

// Never treat an arbitrary sentence starting with «متوفر» as a safe bridge.
// These closed forms cannot introduce another named product or model.
export function isOfferDetail(message: WhatsAppSuggestionMessage): boolean {
  if (hasMessageMedia(message) || hasPendingMedia(message) || message.replyToRemoteId) return false;
  const raw = (messageText(message) ?? "").trim();
  if (!raw || /[\r\n]/.test(raw)) return false;
  if (/[?؟+@]|https?:\/\/|wa\.me/i.test(raw)) return false;
  const text = normalizeOfferDetailText(raw);
  if (!text || text.length > OFFER_DETAIL_MAX_LENGTH) return false;
  if (hasPhoneLikeDigitRun(text)) return false;
  if (!OFFER_DETAIL_PATTERNS.some((pattern) => pattern.test(text))) return false;
  for (const token of distinctiveProductTokens(text)) {
    if (!OFFER_DETAIL_ALLOWED_TOKENS.has(token)) return false;
  }
  return true;
}

/** A bare rial or unlabeled correction cannot disambiguate two amounts.
 * Explicitly different currencies, in contrast, may be parallel quotes. */
export function conflictingOfferPrices(parts: readonly (string | null)[]): boolean {
  // Multiple quotes inside a single ad (e.g. north/south) are extraction's
  // responsibility; this check guards a separate price message bridging two offers.
  if (parts.filter(part => part?.trim()).length < 2) return false;
  const amounts: Array<[string, number, string | undefined]> = [];
  for (const part of parts) {
    const text = normalizeArabicDigits(part ?? "").replace(/\b(yer|sar|usd|aed)\b/gi, code => code.toUpperCase());
    const mentions = findPriceMentions(text);
    const bare = /(?:ال)?سعر[:\s]+([\d,.،٬٫]+)\s*$/u.exec(text);
    if (!mentions.length && bare) mentions.push(...findPriceMentions(`${bare[1]} ريال`));
    const current: typeof amounts = [];
    for (const mention of mentions) {
      const currency = currencyCodeFromEvidence(mention.neighbourhood) ?? (/يمني/.test(mention.neighbourhood) ? "YER" : /سعودي/.test(mention.neighbourhood) ? "SAR" : "?");
      const value = Number(mention.value);
      const label = mention.priceLabel;
      const tier = label && /قديم|شمال/.test(label) ? "old" : label && /جديد|جنوب/.test(label) ? "new" : undefined;
      for (const [code, amount, previousTier] of amounts) {
        if (tier && previousTier && tier !== previousTier) continue;
        if (amount !== value && (code === currency || code === "?" || currency === "?")) return true;
      }
      current.push([currency, value, tier]);
    }
    amounts.push(...current);
  }
  return false;
}

// Only a clear, incompatible product noun is a veto. Accessories and
// descriptions naming several classes are inconclusive, not negative evidence.
export function explicitCategory(text: string): string | null {
  const classes = new Set<string>();
  if (/بودرة تلوين الشعر|بودره تلوين الشعر|صبغة شعر/.test(text)) classes.add("hair-color");
  if (/جهاز (?:عناية شخصية|عنايه شخصيه|إزالة الشعر|ازالة الشعر)/.test(text)) classes.add("beauty-device");
  if (/إسقاط النجوم|اسقاط النجوم|بروجكتر/.test(text)) classes.add("projector");
  if (/(?:منشر|حبل|مجفف) (?:ال)?(?:غسيل|ملابس)/.test(text)) classes.add("laundry");
  for (const token of canonicalProductWords(text)) {
    const noun = token.replace(/^ال/, "").replace(/ة$/, "ه");
    if (/^(دولاب|خزانه|wardrobe)$/.test(noun)) classes.add("wardrobe");
    if (/^(حلاقه|shaver|trimmer)$/.test(noun)) classes.add("shaver");
    if (/^(وشاح|اوشحه|scarf)$/.test(noun)) classes.add("scarf");
    if (/^(خيمه|مخيم|tent)$/.test(noun)) classes.add("tent");
    if (/^(جوارب|شرابات|socks)$/.test(noun)) classes.add("socks");
    if (/^(فرن|تنور|موقد|oven|stove)$/.test(noun)) classes.add("oven");
    if (/^(مكنسه|مكانسه|مكانس|vacuum)$/.test(noun)) classes.add("vacuum");
    if (/^(منظف|cleaner)$/.test(noun)) classes.add("cleaner");
    if (/^(حذاء|احذيه|shoes|shoe)$/.test(noun)) classes.add("shoes");
    if (/^(هاتف|جوال|موبايل|iphone|smartphone)$/.test(noun)) classes.add("phone");
    if (/^(عطر|عطور|perfume|fragrance)$/.test(noun)) classes.add("perfume");
    if (/^(مرطب|فواحه|humidifier|diffuser)$/.test(noun)) classes.add("diffuser");
    if (/^(خلاط|blender)$/.test(noun)) classes.add("blender");
    if (/^(مكواه|iron)$/.test(noun)) classes.add("iron");
    if (/^(قلايه|fryer)$/.test(noun)) classes.add("fryer");
    if (/^(فرامه|mincer)$/.test(noun)) classes.add("mincer");
  }
  return classes.size === 1 ? [...classes][0] : null;
}

export type LinkConflict = 'model_conflict' | 'price_conflict' | 'category_conflict' | 'separate_offers' | 'time_gap';

// A reply identifies a conversation, not necessarily the same product.
export function offerConflict(left: string | null, right: string | null): LinkConflict | null {
  if (!left?.trim() || !right?.trim() || left.trim() === right.trim()) return null;
  if (hasConflictingProductModels(left, right)) return 'model_conflict';
  const a = explicitCategory(left), b = explicitCategory(right);
  if (a && b && a !== b) return 'category_conflict';
  if (conflictingOfferPrices([left, right])) return 'price_conflict';
  if (isClearSingleProductTextAnchor(left) && isClearSingleProductTextAnchor(right) &&
      tokenOverlap(productIdentityTokens(left), productIdentityTokens(right)) < SAME_PRODUCT_TEXT_SIMILARITY &&
      !sharedIdentifierValues(extractProductIdentifiers(left).models, extractProductIdentifiers(right).models).length) {
    return 'separate_offers';
  }
  return null;
}

export type OfferMember = { textBody: string | null; caption: string | null; messageTimestamp: Date | null; createdAt: Date; category?: string | null };

export function memberConflict(a: OfferMember, b: OfferMember, automatic: boolean): LinkConflict | null {
  const left = a.textBody?.trim() || a.caption?.trim() || null;
  const right = b.textBody?.trim() || b.caption?.trim() || null;
  const reason = offerConflict(left, right);
  if (reason) return reason;
  const first = explicitCategory(a.category || left || '');
  const second = explicitCategory(b.category || right || '');
  if (first && second && first !== second) return 'category_conflict';
  if (automatic) {
    const gap = Math.abs(Number(a.messageTimestamp ?? a.createdAt) - Number(b.messageTimestamp ?? b.createdAt));
    if (!Number.isFinite(gap) || gap > WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS) return 'time_gap';
  }
  return null;
}

export function isClearSingleProductTextAnchor(text: string | null): boolean {
  const trimmed = text?.trim() ?? "";
  if (!trimmed || isGreetingLike(trimmed) || isContinuationText(trimmed)) return false;
  const distinctive = distinctiveProductTokens(trimmed);
  if (distinctive.size < 2) return false;
  // Require either a substantial product description or explicit offer signals
  // (digits/price/availability/currency) so short conversational remarks never
  // auto-claim a following album.
  const hasOfferSignal = /\p{N}|سعر|ريال|دولار|درهم|دينار|جنيه|ليرة|ليره|متوفر|الدفعة|الدفعه|عرض|توصيل|ضمان|SAR|YER|USD|AED|KWD|QAR|OMR|BHD|EGP|JOD/iu.test(trimmed);
  return trimmed.length >= 40 || hasOfferSignal;
}

/**
 * True when a media message already carries its own complete standalone product
 * offer (photo + full description/price) rather than being an unlabelled photo
 * or short continuation caption.
 */
function isSelfContainedProductMedia(message: WhatsAppSuggestionMessage): boolean {
  if (!hasMessageMedia(message)) return false;
  return isClearSingleProductTextAnchor(messageText(message));
}

export function whatsAppSuggestionEffectiveMediaCount(message: WhatsAppSuggestionMessage): number {
  if (message.storedMediaCount !== undefined) {
    return Math.max(0, message.storedMediaCount);
  }
  return message.mediaCount > 0 ? message.mediaCount : (message.mediaAvailable ? 1 : 0);
}

export function whatsAppSuggestionMessageTimeMs(message: WhatsAppSuggestionMessage): number {
  const messageTimestamp = message.messageTimestamp
    ? Date.parse(message.messageTimestamp)
    : Number.NaN;
  if (Number.isFinite(messageTimestamp)) return messageTimestamp;
  const createdAt = Date.parse(message.createdAt);
  return Number.isFinite(createdAt) ? createdAt : Number.NaN;
}

const effectiveMediaCount = whatsAppSuggestionEffectiveMediaCount;
const messageTime = whatsAppSuggestionMessageTimeMs;

function messageCreatedAtTime(message: WhatsAppSuggestionMessage): number {
  const value = new Date(message.createdAt).getTime();
  return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
}

// A burst stays review-only. Cap loose photo sequence cards so a single
// bursty upload does not flood the review inbox.
export const MAX_TEXTLESS_AMBIGUOUS_MEDIA_PER_RUN = 8;
export const MAX_TEXT_ANCHORED_AMBIGUOUS_MEDIA_PER_RUN = 8;

export function whatsAppSuggestionGroupKey(message: WhatsAppSuggestionMessage): string {
  return isConfirmedCandidateAlbum(message) && message.mediaGroupId
    ? whatsAppAlbumGroupKey(message.mediaGroupId)
    : `message:${message.id}`;
}

/**
 * A video sibling whose connection has video sync disabled arrives with
 * `mediaCount === 0`, `mediaAvailable === false`, and `not_required` status.
 * Counting it towards protocol arrival stops mixed image+video albums from
 * staying marked `incomplete_album` forever.
 */
export function isSkippedWhatsAppAlbumVideo(
  row: Pick<
    WhatsAppSuggestionMessage,
    "mediaCount" | "mediaAvailable" | "messageType" | "mediaDownloadStatus"
  >,
): boolean {
  return (
    row.mediaCount === 0 &&
    !row.mediaAvailable &&
    typeof row.messageType === "string" &&
    (row.messageType.toLowerCase().includes("video") ||
      row.messageType.toLowerCase() === "ptv" ||
      row.messageType.toLowerCase() === "ptvmessage") &&
    row.mediaDownloadStatus !== "pending" &&
    row.mediaDownloadStatus !== "failed"
  );
}

// The protocol announces attachments, not just images. Count a known video
// (including one intentionally skipped when video sync is disabled) towards
// arrival without requiring a fingerprint for it. An absent sibling cannot be
// assumed to be a video, or votes from arrived images could win early.
export function incompleteWhatsAppAlbumMembers(messages: readonly WhatsAppSuggestionMessage[]) {
  const albums = new Map<string, { expected: number; counts: Map<string, number> }>();
  for (const row of messages) {
    if (!isConfirmedCandidateAlbum(row)) continue;
    const key = JSON.stringify([row.workspaceId, row.instanceName, row.groupId, row.groupJid, row.mediaGroupId]);
    const album = albums.get(key) ?? { expected: 0, counts: new Map<string, number>() };
    album.expected = Math.max(album.expected, row.mediaGroupExpectedCount ?? 0);
    album.counts.set(row.id, isSkippedWhatsAppAlbumVideo(row) ? 1 : row.mediaCount);
    albums.set(key, album);
  }
  const missing = new Set<string>();
  for (const {expected, counts} of albums.values()) {
    if (expected > [...counts.values()].reduce((n, count) => n + count, 0)) {
      for (const id of counts.keys()) missing.add(id);
    }
  }
  return missing;
}

const candidateGroupKeyFor = whatsAppSuggestionGroupKey;

function candidateMediaCount(
  message: WhatsAppSuggestionMessage,
  messages: readonly WhatsAppSuggestionMessage[],
): number {
  return isConfirmedCandidateAlbum(message)
    ? messages
        .filter((item) =>
          item.mediaGroupId === message.mediaGroupId &&
          isConfirmedCandidateAlbum(item) &&
          sameSuggestionScope(item, message),
        )
        .reduce((total, item) => total + effectiveMediaCount(item), 0)
    : effectiveMediaCount(message);
}

export function whatsAppBundleReasonStrength(reason: string): number {
  switch (reason) {
    case WHATSAPP_BUNDLE_REASON.reply:
      return 7;
    case WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum:
      return 6;
    case WHATSAPP_BUNDLE_REASON.visionMatch:
      return 5;
    case WHATSAPP_BUNDLE_REASON.productName:
      return 4;
    case WHATSAPP_BUNDLE_REASON.continuation:
      return 3;
    case WHATSAPP_BUNDLE_REASON.mediaAfterProduct:
      return 2;
    default:
      return 1;
  }
}

type ProductBundleRun = {
  anchorId: string;
  memberIds: Set<string>;
  anchorTokens: Set<string>;
  /** The anchor's identity tokens: what a second product text must match. */
  anchorIdentityTokens: Set<string>;
  /** The anchor's model/SKU signatures. */
  anchorIdentifiers: ProductIdentifiers;
  firstTime: number;
  lastTime: number;
  lastSenderId: string | null;
  unlabelledMediaCount: number;
  ambiguousMediaSuggestions: number;
  hasMedia: boolean;
  hasSelfContainedMedia: boolean;
  greetingAnchor: boolean;
  mediaGroupIds: Set<string>;
};

export function findWhatsAppProductBundleSuggestions(
  messages: readonly WhatsAppSuggestionMessage[],
  windowMs = WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS,
  reviewOnlyIds?: ReadonlySet<string>,
  visualEvidence?: ReadonlyMap<string, Partial<WhatsAppLinkEvidence>>,
): Map<string, WhatsAppAssociationSuggestion[]> {
  const uniqueMessages = uniqueSuggestionMessages(messages);
  const maxWindowMs = safeWindowMs(windowMs, WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS);
  const suggestions = new Map<string, WhatsAppAssociationSuggestion[]>();
  const missing = incompleteWhatsAppAlbumMembers(uniqueMessages);
  const blockedAlbums = new Set(uniqueMessages.filter((row) =>
    reviewOnlyIds?.has(row.id) && isConfirmedCandidateAlbum(row),
  ).map(whatsAppSuggestionGroupKey));
  const requiresReview = (row: WhatsAppSuggestionMessage) =>
    missing.has(row.id) || reviewOnlyIds?.has(row.id) || blockedAlbums.has(whatsAppSuggestionGroupKey(row));
  const byId = new Map<string, WhatsAppSuggestionMessage>();
  const byRemoteId = new Map<string, WhatsAppSuggestionMessage[]>();
  for (const message of uniqueMessages) {
    if (!byId.has(message.id)) byId.set(message.id, message);
    if (message.remoteMessageId) {
      const matches = byRemoteId.get(message.remoteMessageId) ?? [];
      matches.push(message);
      byRemoteId.set(message.remoteMessageId, matches);
    }
  }
  const ordered = [...uniqueMessages]
    .filter((message) => message.groupId !== null && !isEmptyWhatsAppAlbumContainer(message))
    .sort((left, right) =>
      messageTime(left) - messageTime(right) ||
      messageCreatedAtTime(left) - messageCreatedAtTime(right) ||
      left.id.localeCompare(right.id),
    );

  // Parse an anchor only once per pass, not once per competing run.
  const productMessages = new Set(ordered.filter(isProductTextMessage).map(m => m.id));
  const clearOffers = new Map<string | null, boolean>();
  const clearOffer = (text: string | null) => {
    if (!clearOffers.has(text)) clearOffers.set(text, isClearSingleProductTextAnchor(text));
    return clearOffers.get(text)!;
  };
  const albumIndex = new Map<string, WhatsAppSuggestionMessage[]>();
  for (const row of ordered) {
    if (!row.mediaGroupId || !isConfirmedCandidateAlbum(row)) continue;
    const list = albumIndex.get(row.mediaGroupId) ?? [];
    list.push(row);
    albumIndex.set(row.mediaGroupId, list);
  }
  /**
   * Strong-signal automatic linking between one clear single-product text offer
   * and one unlabelled confirmed album from the SAME sender (text-first within
   * +5m or album-first within -2m).
   *
   * Ambiguity is decided per sender turn by nearest-neighbour exclusivity, not
   * by a blanket ±5m empty-room rule:
   * - Another sender chatting in between never breaks the supplier's turn.
   * - A same-sender intervening message blocks it unless it is a closed offer detail.
   * - Another same-sender unlabelled album at least as close to the text, or
   *   another same-sender clear product text strictly closer to the album,
   *   makes the pairing ambiguous and keeps it in manual review.
   * - Other already-captioned offers elsewhere in the ±5m window (a busy
   *   supplier posting item A then item B) do NOT block item B's own link.
   */
  const NON_PRODUCT_ADJACENT_NOTE_PATTERN =
    /^(?:(?:يوجد|متوفر|متوفرة|مع)\s+)?(?:(?:ال)?(?:توصيل|شحن)|الدفع عند الاستلام|للطلب|للاستفسار|للتواصل|فيديو توضيحي|شرح الاستخدام|ملاحظة|تنبيه|عرض خاص|خصم|الكمية محدودة)\b/u;

  const isNonProductAdjacentFiller = (
    message: WhatsAppSuggestionMessage,
    text: string,
  ): boolean => {
    if (!text) return true;
    if (clearOffer(text)) return false;
    return (
      isOfferDetail(message) ||
      isExplicitGreeting(text) ||
      isGenericPromoOrHypeText(text) ||
      isContinuationText(text) ||
      NON_PRODUCT_ADJACENT_NOTE_PATTERN.test(text)
    );
  };

  const evaluateUnambiguousProductAlbumLink = (
    anchor: WhatsAppSuggestionMessage,
    albumFirstMember: WhatsAppSuggestionMessage,
    activeRun: ProductBundleRun,
  ): { strong: boolean; competingText: WhatsAppSuggestionMessage | null } => {
    const blocked: { strong: false; competingText: WhatsAppSuggestionMessage | null } = {
      strong: false,
      competingText: null,
    };
    if (!sameWhatsAppSender(anchor.senderId, albumFirstMember.senderId)) return blocked;
    if (!sameSuggestionScope(anchor, albumFirstMember)) return blocked;
    if (hasMessageMedia(anchor) || hasPendingMedia(anchor)) return blocked;
    const anchorText = messageText(anchor);
    if (!clearOffer(anchorText)) return blocked;

    if (!isConfirmedCandidateAlbum(albumFirstMember) || !albumFirstMember.mediaGroupId) {
      return blocked;
    }
    if (!hasMessageMedia(albumFirstMember)) return blocked;

    const albumId = albumFirstMember.mediaGroupId;
    const albumMembers = (albumIndex.get(albumId) ?? []).filter((item) =>
      sameSuggestionScope(item, albumFirstMember) &&
      isConfirmedCandidateAlbum(item) &&
      item.mediaGroupId === albumId,
    );
    if (albumMembers.some((item) => !sameWhatsAppSender(item.senderId, anchor.senderId))) {
      return blocked;
    }
    const albumMemberIds = new Set(albumMembers.map((item) => item.id));
    const details = new Set([...activeRun.memberIds].filter((id) => {
      const item = byId.get(id);
      return item && isOfferDetail(item);
    }));
    // A second price may be a correction or a competing offer; do not
    // silently join it just because both lines look like prices.
    if (conflictingOfferPrices([anchorText, ...[...details].map(id => messageText(byId.get(id)!))])) return blocked;
    const textFirstRun = activeRun.memberIds.size === 1 + details.size &&
      activeRun.memberIds.has(anchor.id) &&
      activeRun.unlabelledMediaCount === 0;
    const albumFirstRun = activeRun.memberIds.size > 0 &&
      [...activeRun.memberIds].every((id) => albumMemberIds.has(id));
    if (!textFirstRun && !albumFirstRun) return blocked;

    // Every member of the album must lack substantive text/caption; a captioned
    // product album already describes itself and must not be silently merged.
    if (albumMembers.some((item) => hasSubstantiveAlbumCaption(item.textBody, item.caption))) {
      return blocked;
    }

    const anchorTime = messageTime(anchor);
    const albumTime = messageTime(albumFirstMember);
    const gapMs = albumTime - anchorTime;
    if (
      !Number.isFinite(gapMs) ||
      gapMs < -2 * 60_000 ||
      gapMs > WHATSAPP_STRONG_ALBUM_AUTO_LINK_WINDOW_MS
    ) {
      return blocked;
    }
    const pairDistance = Math.abs(gapMs);

    const anchorIdx = ordered.indexOf(anchor);
    const albumIdx = ordered.indexOf(albumFirstMember);
    if (anchorIdx < 0 || albumIdx < 0 || anchorIdx === albumIdx) return blocked;

    // Guard 5 (same-sender interleave only): no other non-empty message FROM
    // THE SAME SENDER sits between the product text and the album.
    const minIdx = Math.min(anchorIdx, albumIdx);
    const maxIdx = Math.max(anchorIdx, albumIdx);
    for (let index = minIdx + 1; index < maxIdx; index++) {
      const between = ordered[index];
      if (!sameSuggestionScope(between, anchor)) continue;
      if (isConfirmedCandidateAlbum(between) && between.mediaGroupId === albumId) continue;
      if (!sameWhatsAppSender(between.senderId, anchor.senderId)) continue;
      if (details.has(between.id)) continue;
      const betweenText = messageText(between);
      if (hasMessageMedia(between) || hasPendingMedia(between) || Boolean(betweenText?.trim())) return blocked;
    }

    // Guard 6 (nearest-neighbour exclusivity within ±5m for the same sender).
    // An exact time tie is ALWAYS ambiguous: index distance must never let a
    // 10-photo album at +1m beat a 2-photo album at -1m (or let two equidistant
    // product texts both auto-claim the same album). Anything strictly between
    // the pair was already rejected by Guard 5 above.
    const atLeastAsCloseToAnchor = (_candidateIdx: number, candidateTime: number): boolean =>
      Math.abs(candidateTime - anchorTime) <= pairDistance;
    const closerToAlbum = (_candidateIdx: number, candidateTime: number): boolean =>
      Math.abs(candidateTime - albumTime) <= pairDistance;
    const windowStart = Math.min(anchorTime, albumTime) - WHATSAPP_STRONG_ALBUM_AUTO_LINK_WINDOW_MS;
    const windowEnd = Math.max(anchorTime, albumTime) + WHATSAPP_STRONG_ALBUM_AUTO_LINK_WINDOW_MS;
    for (let candidateIdx = 0; candidateIdx < ordered.length; candidateIdx++) {
      const candidate = ordered[candidateIdx];
      if (candidate.id === anchor.id || albumMemberIds.has(candidate.id) || details.has(candidate.id)) continue;
      if (!sameSuggestionScope(candidate, anchor)) continue;
      if (!sameWhatsAppSender(candidate.senderId, anchor.senderId)) continue;
      const candidateTime = messageTime(candidate);
      if (!Number.isFinite(candidateTime) || candidateTime < windowStart || candidateTime > windowEnd) {
        continue;
      }
      const candidateText = messageText(candidate);
      if (isConfirmedCandidateAlbum(candidate) && candidate.mediaGroupId) {
        // A captioned self-contained album describes itself and does not
        // compete for this text; an unlabelled album at least as close does.
        if (hasSubstantiveAlbumCaption(candidate.textBody, candidate.caption)) continue;
        if (atLeastAsCloseToAnchor(candidateIdx, candidateTime)) return blocked;
        continue;
      }
      if (hasMessageMedia(candidate) || hasPendingMedia(candidate)) {
        if (isSelfContainedProductMedia(candidate)) continue;
        if (atLeastAsCloseToAnchor(candidateIdx, candidateTime)) return blocked;
        continue;
      }
      if (!closerToAlbum(candidateIdx, candidateTime)) continue;
      if (clearOffer(candidateText) || distinctiveProductTokens(candidateText).size > 0) return blocked;
    }

    // Guard 7 (adjacent unpaired competing product text, e.g. T1 -> T2 -> A or
    // A -> T1 -> T2 within 60s): keep the 60s threshold unchanged, scan past
    // non-product filler (delivery notes, greetings, promo hype, offer details,
    // and skipped/explanatory non-album videos), and detect either a full clear
    // offer or a short/weak product text carrying novel distinctive tokens.
    const competingTextWindowMs = 60_000;
    const anchorDistinctiveTokens = distinctiveProductTokens(anchorText);
    const step = textFirstRun ? -1 : 1;
    for (
      let adjacentIdx = anchorIdx + step;
      adjacentIdx >= 0 && adjacentIdx < ordered.length;
      adjacentIdx += step
    ) {
      const adjacent = ordered[adjacentIdx];
      if (adjacent.id === anchor.id || albumMemberIds.has(adjacent.id) || details.has(adjacent.id)) {
        continue;
      }
      if (!sameSuggestionScope(adjacent, anchor)) continue;
      if (!sameWhatsAppSender(adjacent.senderId, anchor.senderId)) continue;
      const adjacentTime = messageTime(adjacent);
      if (!Number.isFinite(adjacentTime) || Math.abs(anchorTime - adjacentTime) > competingTextWindowMs) {
        break;
      }
      const adjacentText = messageText(adjacent)?.trim() ?? "";
      const isExplanatoryOrSkippedVideo =
        isSkippedWhatsAppAlbumVideo(adjacent) ||
        (Boolean(adjacent.messageType?.toLowerCase().includes("video")) &&
          !isConfirmedCandidateAlbum(adjacent) &&
          !clearOffer(adjacentText));
      if (isExplanatoryOrSkippedVideo) {
        continue;
      }
      if (hasMessageMedia(adjacent) || hasPendingMedia(adjacent) || isConfirmedCandidateAlbum(adjacent)) {
        break;
      }
      if (clearOffer(adjacentText)) {
        return { strong: false, competingText: adjacent };
      }
      if (isNonProductAdjacentFiller(adjacent, adjacentText)) {
        continue;
      }
      const adjacentTokens = distinctiveProductTokens(adjacentText);
      const hasNovelProductToken = [...adjacentTokens].some(
        (token) => !anchorDistinctiveTokens.has(token),
      );
      if (hasNovelProductToken) {
        return { strong: false, competingText: adjacent };
      }
      // Short/weak non-product text without novel distinctive tokens should not
      // blind Guard 7 to a real competing product right behind it.
      continue;
    }

    return { strong: true, competingText: null };
  };

  const runsBySender = new Map<string, ProductBundleRun[]>();
  const runByMessage = new Map<string, ProductBundleRun>();
  const runsByAlbum = new Map<string, ProductBundleRun[]>();

  const recordAlbumRun = (albumId: string, run: ProductBundleRun) => {
    const albumRuns = runsByAlbum.get(albumId) ?? [];
    if (!albumRuns.includes(run)) albumRuns.push(run);
    runsByAlbum.set(albumId, albumRuns);
  };

  const addSuggestion = (
    anchor: WhatsAppSuggestionMessage,
    member: WhatsAppSuggestionMessage,
    reason: string,
  ) => {
    if (anchor.id === member.id) return;
    // Confirmed album siblings already share a mediaGroupId — never emit
    // non-album proximity/media-follows suggestions between two photos inside
    // the same album. Structural WHATSAPP_BUNDLE_REASON.album entries remain
    // available to callers that inspect album membership.
    if (
      reason !== WHATSAPP_BUNDLE_REASON.album &&
      canShareWhatsAppMediaGroup({
        mediaGroupId: anchor.mediaGroupId,
        source: anchor.mediaGroupSource,
        candidateMediaGroupId: member.mediaGroupId,
        candidateSource: member.mediaGroupSource,
      })
    ) {
      return;
    }
    const current = suggestions.get(anchor.id) ?? [];
    const candidateGroupKey = candidateGroupKeyFor(member);
    if (reason === WHATSAPP_BUNDLE_REASON.album) {
      if (current.some((item) => item.candidateMessageId === member.id)) return;
    } else {
      const existingIndex = current.findIndex((item) =>
        item.reason !== WHATSAPP_BUNDLE_REASON.album &&
        item.candidateGroupKey === candidateGroupKey,
      );
      if (existingIndex >= 0) {
        const existing = current[existingIndex]!;
        const incomingStrength = whatsAppBundleReasonStrength(reason);
        const existingStrength = whatsAppBundleReasonStrength(existing.reason);
        if (
          incomingStrength < existingStrength ||
          (incomingStrength === existingStrength && member.id >= existing.candidateMessageId)
        ) {
          return;
        }
        current.splice(existingIndex, 1);
      }
    }
    const sourceText = messageText(anchor);
    const candidateText = messageText(member);
    const sourceIds = extractProductIdentifiers(sourceText);
    const candidateIds = extractProductIdentifiers(candidateText);
    const sharedModels = sharedIdentifierValues(sourceIds.models, candidateIds.models);
    const sharedSkus = sharedIdentifierValues(sourceIds.skus, candidateIds.skus);
    const sharedTokens = sharedIdentifierValues(
      productIdentityTokens(sourceText),
      productIdentityTokens(candidateText),
    ).slice(0, 6);
    const priceCorrection = priceUpdate(candidateText) || priceUpdate(sourceText) ||
      (isOfferDetail(member) && conflictingOfferPrices([sourceText, candidateText]));
    const gapMs = messageTime(member) - messageTime(anchor);
    const replyIssue = reason === WHATSAPP_BUNDLE_REASON.reply
      ? offerConflict(sourceText, candidateText) ?? (Math.abs(gapMs) > WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS ? "time_gap" : null)
      : null;
    const blocked = Boolean(replyIssue || requiresReview(anchor) || requiresReview(member) || priceCorrection);
    const autoAcceptable = !blocked && isAutoAcceptableProductBundleReason(reason);
    const rule: WhatsAppLinkEvidence["rule"] =
      priceCorrection ? "continuation" : replyIssue ? "reply" : blocked ? "vision" : reason === WHATSAPP_BUNDLE_REASON.reply
        ? "reply"
        : reason === WHATSAPP_BUNDLE_REASON.album
          ? "album"
          : reason === WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum
            ? "unambiguous_album"
            : reason === WHATSAPP_BUNDLE_REASON.continuation
              ? "continuation"
              : sharedModels.length > 0 || sharedSkus.length > 0
                ? "model_or_sku"
                : sharedTokens.length > 0
                  ? "lexical"
                  : "proximity";
    // Time is a bounded bonus, not proof. Preserve safety windows for writes.
    const recency = Math.max(0, 1 - Math.abs(gapMs) / Math.max(1, maxWindowMs));
    const base = autoAcceptable
      ? reason === WHATSAPP_BUNDLE_REASON.reply ? 0.95 : 0.9
      : sharedModels.length > 0 || sharedSkus.length > 0
        ? 0.8
        : reason === WHATSAPP_BUNDLE_REASON.continuation
          ? 0.65
          : sharedTokens.length > 0 ? 0.55 : 0.4;
    const confidence = blocked ? 0.35 : reason === WHATSAPP_BUNDLE_REASON.reply ? base
      : Math.round(100 * (base - 0.1 + recency * 0.1)) / 100;
    current.push({
      sourceMessageId: anchor.id,
      candidateMessageId: member.id,
      candidateGroupKey,
      candidateMediaGroupId: isConfirmedCandidateAlbum(member) ? member.mediaGroupId : null,
      sourceText,
      candidateText,
      candidateMediaCount: candidateMediaCount(member, uniqueMessages),
      reason,
      evidence: {
        rule,
        autoAcceptable,
        confidence,
        gapMs,
        ...(blocked ? { note: priceCorrection ? "price_conflict" : replyIssue ?? (missing.has(member.id) || missing.has(anchor.id) ? "incomplete_album" : "vision_conflict") } : {}),
        ...(visualEvidence?.get(member.id) ?? visualEvidence?.get(anchor.id)),
        ...(sharedModels.length > 0 ? { sharedModels } : {}),
        ...(sharedSkus.length > 0 ? { sharedSkus } : {}),
        ...(sharedTokens.length > 0 ? { sharedTokens } : {}),
      },
    });
    suggestions.set(anchor.id, current);
  };

  const attach = (
    run: ProductBundleRun,
    message: WhatsAppSuggestionMessage,
    reason: string,
    reference?: WhatsAppSuggestionMessage,
  ): boolean => {
    const anchor = reference ?? byId.get(run.anchorId);
    if (!anchor || !sameWhatsAppSender(anchor.senderId, message.senderId)) return false;
    if (!sameWhatsAppSender(run.lastSenderId, message.senderId)) return false;
    addSuggestion(anchor, message, reason);
    run.memberIds.add(message.id);
    runByMessage.set(message.id, run);
    run.lastTime = Math.max(run.lastTime, messageTime(message));
    run.lastSenderId = message.senderId;
    run.hasMedia = run.hasMedia || hasMessageMedia(message);
    if (isSelfContainedProductMedia(message)) {
      run.hasSelfContainedMedia = true;
    }
    if (hasMessageMedia(message) && !messageText(message)) {
      run.unlabelledMediaCount += 1;
    }
    if (reason === WHATSAPP_BUNDLE_REASON.ambiguousMedia) {
      run.ambiguousMediaSuggestions += 1;
    }
    if (isConfirmedCandidateAlbum(message) && message.mediaGroupId) {
      run.mediaGroupIds.add(message.mediaGroupId);
      recordAlbumRun(message.mediaGroupId, run);
    }
    return true;
  };

  for (const message of ordered) {
    const time = messageTime(message);
    if (!Number.isFinite(time)) continue;
    const text = messageText(message);
    const senderKey = message.senderId ?? "";
    const runs = runsBySender.get(senderKey) ?? [];
    runsBySender.set(senderKey, runs);
    const detail = isOfferDetail(message);
    const tokens = detail ? new Set<string>() : distinctiveProductTokens(text);
    const identityTokens = productIdentityTokens(text);
    const identifiers = extractProductIdentifiers(text);
    const continuation = isContinuationText(text) || detail;
    const hasMedia = hasMessageMedia(message);
    const productText = Boolean(text) && !continuation;
    // HARD SENDER ISOLATION: an explicit reply only joins the target's product
    // run when the SAME author wrote both. A buyer replying «السعر؟» (or sending
    // a payment screenshot / photo) to a supplier's ad must never be auto-linked
    // into the supplier's product bundle.
    const replyReference = message.replyToRemoteId
      ? byRemoteId.get(message.replyToRemoteId)?.flatMap((target) => {
          const run = runByMessage.get(target.id);
          return run &&
            sameSuggestionScope(target, message) &&
            sameWhatsAppSender(target.senderId, message.senderId) &&
            sameWhatsAppSender(run.lastSenderId, message.senderId)
            ? [{ run, target }]
            : [];
        })[0]
      : undefined;
    const albumReference = isConfirmedCandidateAlbum(message) && message.mediaGroupId
      ? runsByAlbum.get(message.mediaGroupId)?.flatMap((run) => {
          const target = [...run.memberIds].map((id) => byId.get(id)).find((member) =>
            member && sameSuggestionScope(member, message) &&
            sameWhatsAppSender(member.senderId, message.senderId) &&
            isConfirmedCandidateAlbum(member) && member.mediaGroupId === message.mediaGroupId,
          );
          return target ? [{ run, target }] : [];
        })[0]
      : undefined;
    if (!hasMedia && priceUpdate(text)) {
      // A correction can point at a unique recent offer, but is never an
      // anchor, a bridge to later photos or authority to change a price.
      const candidates = replyReference ? [replyReference.target] : message.replyToRemoteId ? [] :
        runs.flatMap(run => {
          const anchor = byId.get(run.anchorId);
          return anchor && sameSuggestionScope(anchor,message) &&
            sameWhatsAppSender(anchor.senderId,message.senderId) && clearOffer(messageText(anchor)) &&
            Math.abs(messageTime(anchor)-time) <= maxWindowMs ? [anchor] : [];
        });
      if (candidates.length === 1) addSuggestion(candidates[0],message,WHATSAPP_BUNDLE_REASON.continuation);
      continue;
    }
    // Keep a conflicting reply visible for review but do not let it carry the
    // old offer forward to subsequent photos in the sender's timeline.
    const conflictingReply = replyReference && (offerConflict(messageText(replyReference.target), text) ||
      Math.abs(time - messageTime(replyReference.target)) > WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS);
    if (conflictingReply && replyReference) addSuggestion(replyReference.target, message, WHATSAPP_BUNDLE_REASON.reply);
    const reference = conflictingReply ? albumReference : replyReference ?? albumReference;

    if (reference && attach(
      reference.run,
      message,
      reference === replyReference ? WHATSAPP_BUNDLE_REASON.reply : WHATSAPP_BUNDLE_REASON.album,
      reference.target,
    )) {
      // Point the decision at the actual referenced message, not a product-run
      // anchor which may have joined this run on proximity alone.
      continue;
    }

    // A failed or pending attachment without text is not a media signal. Do not
    // let that unreadable row start an empty run that later steals a stored
    // photo from a nearby usable text anchor.
    if (!hasMedia && !text) continue;

    const messageIsSelfContainedMedia = isSelfContainedProductMedia(message);
    const messageIsFullTextOffer = !hasMedia && clearOffer(text);
    const matchingRuns = tokens.size > 0
      ? runs.filter((run) => {
          const anchor = byId.get(run.anchorId);
          if (
            !anchor ||
            !sameSuggestionScope(anchor, message) ||
            !sameWhatsAppSender(anchor.senderId, message.senderId) ||
            !sameWhatsAppSender(run.lastSenderId, message.senderId) ||
            (Math.abs(run.lastTime - time) > maxWindowMs && !(
              // Only exact identifiers can extend a descriptive match. Never
              // extend a bare-media turn or a caller's custom search window.
              maxWindowMs === WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS &&
              Math.abs(run.firstTime - time) <= 2 * 60 * 60_000 &&
              (sharedIdentifierValues(identifiers.skus, run.anchorIdentifiers.skus).length ||
               sharedIdentifierValues(identifiers.models, run.anchorIdentifiers.models).length)
            ))
          ) {
            return false;
          }
          // Two independent captioned product photos (each already carrying its
          // own photo + full product description/price) are separate catalog
          // listings and must not cross-link on shared spec/category words —
          // including when the run started on an earlier captionless photo.
          if (
            messageIsSelfContainedMedia &&
            (run.hasSelfContainedMedia || isSelfContainedProductMedia(anchor))
          ) {
            return false;
          }
          // Two complete standalone price-bearing text ads (even for the same
          // model, e.g. two used S21 FE units in different condition/price) are
          // separate offers, not two halves of one offer.
          const anchorText = messageText(anchor);
          if (
            messageIsFullTextOffer &&
            !hasMessageMedia(anchor) &&
            clearOffer(anchorText) &&
            run.memberIds.size === 1
          ) {
            return false;
          }
          // Shared brands and families (e.g. "Samsung Galaxy") cannot override
          // explicit model/tier/SKU disagreement (e.g. S25 versus A25, or
          // iPhone 15 versus iPhone 15 Pro).
          if (identifiersConflict(run.anchorIdentifiers, identifiers)) return false;
          // Two product texts are one product only on a shared model/SKU/code
          // or near-identical wording. Ordinary shared words or a brand name
          // alone start a new run. A captioned photo is exempt: its caption is
          // often a fragment of the offer it follows («الاصلي معا الإضاءة»).
          if (productText && !hasMedia && productMessages.has(anchor.id) &&
            !describesSameProduct(identityTokens, identifiers, run)) {
            return false;
          }
          return [...tokens].some((token) => run.anchorTokens.has(token)) ||
            // Out-of-order arrival: the photo/price came first, the text name
            // later. A self-contained captioned product photo already carries
            // its own image + full offer so it starts its own run instead of
            // swallowing a preceding unlabelled photo burst.
            (!messageIsSelfContainedMedia &&
              run.anchorTokens.size === 0 &&
              run.hasMedia &&
              !run.greetingAnchor);
        })
      : [];
    // A name with no overlap starts a new bundle even when it follows another
    // message from the same sender within the same second.
    if (tokens.size > 0) {
      if (matchingRuns.length === 1) {
        const matchedRun = matchingRuns[0];
        const anchor = byId.get(matchedRun.anchorId);
        const claimedUnlabelledMediaRun = matchedRun.anchorTokens.size === 0;
        const involvesMedia = hasMedia || Boolean(anchor && hasMessageMedia(anchor));
        if (claimedUnlabelledMediaRun && anchor && !hasMedia) {
          // Out-of-order arrival (photo/album first, product text second): anchor
          // the suggestion on the product text and lock the run's tokens so later
          // distinct products cannot be swallowed into this photo's run.
          const albumLink = evaluateUnambiguousProductAlbumLink(
            message,
            anchor,
            matchedRun,
          );
          const strongAlbumLink = albumLink.strong;
          for (const token of tokens) matchedRun.anchorTokens.add(token);
          for (const token of identityTokens) matchedRun.anchorIdentityTokens.add(token);
          matchedRun.anchorIdentifiers = identifiers;
          matchedRun.anchorId = message.id;
          addSuggestion(
            message,
            anchor,
            strongAlbumLink
              ? WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum
              : WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
          );
          if (!strongAlbumLink && albumLink.competingText) {
            addSuggestion(
              albumLink.competingText,
              anchor,
              WHATSAPP_BUNDLE_REASON.ambiguousMedia,
            );
          }
          // If the name arrived last, present the entire loose burst under
          // that name instead of a chain of photo → photo review requests.
          // Keep explicit replies, albums and non-media continuations intact.
          if (!isConfirmedCandidateAlbum(anchor) && !messageText(anchor) && time - matchedRun.firstTime <= maxWindowMs) {
            const remaining = (suggestions.get(anchor.id) ?? []).filter((edge) => {
              const photo = byId.get(edge.candidateMessageId);
              if (edge.reason !== WHATSAPP_BUNDLE_REASON.ambiguousMedia || !photo ||
                  isConfirmedCandidateAlbum(photo) || messageText(photo) || !hasMessageMedia(photo) ||
                  Math.abs(messageTime(photo) - time) > maxWindowMs) return true;
              addSuggestion(message, photo, edge.reason);
              return false;
            });
            if (remaining.length) suggestions.set(anchor.id, remaining);
            else suggestions.delete(anchor.id);
          }
          matchedRun.memberIds.add(message.id);
          runByMessage.set(message.id, matchedRun);
          matchedRun.lastTime = Math.max(matchedRun.lastTime, time);
          matchedRun.lastSenderId = message.senderId;
        } else {
          if (claimedUnlabelledMediaRun) {
            for (const token of tokens) matchedRun.anchorTokens.add(token);
            for (const token of identityTokens) matchedRun.anchorIdentityTokens.add(token);
            matchedRun.anchorIdentifiers = identifiers;
          }
          attach(matchedRun, message, involvesMedia
            ? WHATSAPP_BUNDLE_REASON.mediaAfterProduct
            : WHATSAPP_BUNDLE_REASON.productName);
        }
        continue;
      }
      if (matchingRuns.length > 1) {
        // Require a real identity/multi-token match and cap emissions per
        // message so a single generic word shared across a batch cannot create
        // hundreds of ambiguous-name review cards.
        const rankedAmbiguousRuns = matchingRuns
          .map((run) => {
            const sharedIdCount =
              sharedIdentifierValues(identifiers.skus, run.anchorIdentifiers.skus).length +
              sharedIdentifierValues(identifiers.models, run.anchorIdentifiers.models).length;
            const sharedIdentityCount = sharedIdentifierValues(
              identityTokens,
              run.anchorIdentityTokens,
            ).length;
            const qualifies =
              run.anchorTokens.size > 0 &&
              (sharedIdCount > 0 ||
                sharedIdentityCount >= 2 ||
                describesSameProduct(identityTokens, identifiers, run));
            return {
              run,
              sharedIdCount,
              sharedIdentityCount,
              gapMs: Math.abs(run.lastTime - time),
              qualifies,
            };
          })
          .filter((entry) => entry.qualifies)
          .sort(
            (left, right) =>
              right.sharedIdCount - left.sharedIdCount ||
              right.sharedIdentityCount - left.sharedIdentityCount ||
              left.gapMs - right.gapMs ||
              left.run.anchorId.localeCompare(right.run.anchorId),
          )
          .slice(0, MAX_AMBIGUOUS_NAME_SUGGESTIONS_PER_MESSAGE);
        for (const { run } of rankedAmbiguousRuns) {
          const anchor = byId.get(run.anchorId);
          if (anchor) addSuggestion(anchor, message, WHATSAPP_BUNDLE_REASON.ambiguousName);
        }
      }
      const run: ProductBundleRun = {
        anchorId: message.id,
        memberIds: new Set([message.id]),
        anchorTokens: tokens,
        anchorIdentityTokens: identityTokens,
        anchorIdentifiers: identifiers,
        firstTime: time,
        lastTime: time,
        lastSenderId: message.senderId,
        unlabelledMediaCount: hasMedia && !text?.trim() ? 1 : 0,
        ambiguousMediaSuggestions: 0,
        hasMedia,
        hasSelfContainedMedia: messageIsSelfContainedMedia,
        greetingAnchor: isGreetingLike(text),
        mediaGroupIds: new Set(),
      };
      runs.push(run);
      runByMessage.set(message.id, run);
      if (isConfirmedCandidateAlbum(message) && message.mediaGroupId) {
        run.mediaGroupIds.add(message.mediaGroupId);
        recordAlbumRun(message.mediaGroupId, run);
      }
      continue;
    }

    // The active posting turn belongs to this sender in this conversation —
    // another participant speaking in between must not steal a supplier's
    // price continuation or following photo from their own turn.
    let active: ProductBundleRun | undefined;
    for (let index = runs.length - 1; index >= 0; index--) {
      const run = runs[index];
      const anchor = byId.get(run.anchorId);
      if (
        anchor &&
        sameSuggestionScope(anchor, message) &&
        sameWhatsAppSender(run.lastSenderId, message.senderId)
      ) {
        active = run;
        break;
      }
    }
    // During newest-first history sync, same-second messages can tie-break with
    // a standalone captioned photo (which already has its own image) after a
    // text-only product offer that needs photos. When unlabelled media arrives
    // within the immediate proximity window of both, prefer the text-only
    // product run that actually lacks media rather than hijacking the media
    // onto an already-complete captioned photo.
    if (!continuation && hasMedia && active) {
      const activeAnchor = byId.get(active.anchorId);
      if (active.hasSelfContainedMedia || (activeAnchor && isSelfContainedProductMedia(activeAnchor))) {
        for (let index = runs.length - 1; index >= 0; index--) {
          const candidateRun = runs[index];
          const candidateAnchor = byId.get(candidateRun.anchorId);
          if (
            candidateAnchor &&
            sameSuggestionScope(candidateAnchor, message) &&
            !candidateRun.greetingAnchor &&
            !candidateRun.hasMedia &&
            candidateRun.anchorTokens.size > 0 &&
            sameWhatsAppSender(candidateRun.lastSenderId, message.senderId) &&
            Math.abs(candidateRun.lastTime - time) <= WHATSAPP_ASSOCIATION_SUGGESTION_WINDOW_MS
          ) {
            active = candidateRun;
            break;
          }
        }
      }
    }
    const promoHypeText = isGenericPromoOrHypeText(text);
    const canJoinActive = active && !active.greetingAnchor &&
      sameWhatsAppSender(active.lastSenderId, message.senderId) &&
      Math.abs(active.lastTime - time) <= maxWindowMs &&
      (continuation || hasMedia);
    if (canJoinActive && active) {
      const anchor = byId.get(active.anchorId);
      const continuationFollowsMedia = Boolean(anchor && hasMessageMedia(anchor));
      const albumLink =
        !continuation && hasMedia && anchor
          ? evaluateUnambiguousProductAlbumLink(anchor, message, active)
          : { strong: false, competingText: null };
      const strongAlbumLink = albumLink.strong;
      const reason = continuation
        ? continuationFollowsMedia || hasMedia
          ? WHATSAPP_BUNDLE_REASON.mediaAfterProduct
          : WHATSAPP_BUNDLE_REASON.continuation
        : strongAlbumLink
          ? WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum
          : active.unlabelledMediaCount === 0
            ? WHATSAPP_BUNDLE_REASON.mediaAfterProduct
            : WHATSAPP_BUNDLE_REASON.ambiguousMedia;
      if (reason === WHATSAPP_BUNDLE_REASON.ambiguousMedia) {
        const cap = active.anchorTokens.size === 0
          ? MAX_TEXTLESS_AMBIGUOUS_MEDIA_PER_RUN
          : MAX_TEXT_ANCHORED_AMBIGUOUS_MEDIA_PER_RUN;
        const withinRunSpan = Math.abs(time - active.firstTime) <= maxWindowMs;
        if (active.ambiguousMediaSuggestions >= cap || !withinRunSpan) {
          // Absorb overflow unlabelled loose photos into the run without
          // emitting unbounded low-confidence sequence suggestions (and
          // without spawning fresh textless anchor runs mid-burst).
          if (withinRunSpan) {
            active.memberIds.add(message.id);
            runByMessage.set(message.id, active);
            active.lastTime = Math.max(active.lastTime, time);
            active.unlabelledMediaCount += 1;
            if (isConfirmedCandidateAlbum(message) && message.mediaGroupId) {
              active.mediaGroupIds.add(message.mediaGroupId);
              recordAlbumRun(message.mediaGroupId, active);
            }
            continue;
          }
        } else {
          attach(active, message, reason);
          continue;
        }
      } else {
        attach(active, message, reason);
        if (!strongAlbumLink && albumLink.competingText) {
          addSuggestion(
            albumLink.competingText,
            message,
            WHATSAPP_BUNDLE_REASON.ambiguousMedia,
          );
        }
        continue;
      }
    }

    const run: ProductBundleRun = {
      anchorId: message.id,
      memberIds: new Set([message.id]),
      anchorTokens: new Set(),
      anchorIdentityTokens: new Set(),
      anchorIdentifiers: { models: new Set(), skus: new Set() },
      firstTime: time,
      lastTime: time,
      lastSenderId: message.senderId,
      unlabelledMediaCount: hasMedia && !text?.trim() ? 1 : 0,
      ambiguousMediaSuggestions: 0,
      hasMedia,
      hasSelfContainedMedia: false,
      greetingAnchor: isGreetingLike(text) || promoHypeText,
      mediaGroupIds: new Set(),
    };
    runs.push(run);
    runByMessage.set(message.id, run);
    if (isConfirmedCandidateAlbum(message) && message.mediaGroupId) {
      run.mediaGroupIds.add(message.mediaGroupId);
      recordAlbumRun(message.mediaGroupId, run);
    }
  }

  // Keep the older review-only suggestions where the run rules found no media
  // or auto-acceptable link: the merchant can still decide loose pairs manually
  // without flooding product cards that already have sequential media matches
  // or emitting a mirrored (T -> P) copy of an already-emitted (P -> T) link.
  const emittedPairs = new Set<string>();
  const emittedGroupPairs = new Set<string>();
  for (const list of suggestions.values()) {
    for (const item of list) {
      if (item.reason === WHATSAPP_BUNDLE_REASON.album) continue;
      emittedPairs.add(whatsappAssociationPairKey(item.sourceMessageId, item.candidateMessageId));
      const src = byId.get(item.sourceMessageId);
      if (src) {
        emittedGroupPairs.add(
          whatsappAssociationPairKey(candidateGroupKeyFor(src), item.candidateGroupKey),
        );
      }
    }
  }
  // Avoid the quadratic fallback for ads already covered by their posting turn.
  const covered = new Set<string>();
  for (const [id, items] of suggestions) {
    if (items.some(item => AUTO_ACCEPTABLE_BUNDLE_REASONS.has(item.reason) || item.candidateMediaCount > 0)) covered.add(id);
  }
  const skipSources = new Set(covered);
  for (const [id, run] of runByMessage) if (covered.has(run.anchorId)) skipSources.add(id);
  const reviewSuggestions = findWhatsAppAssociationSuggestions(uniqueMessages, undefined, skipSources);
  for (const [messageId, items] of reviewSuggestions) {
    const strong = suggestions.get(messageId) ?? [];
    for (const item of items) {
      const extra = visualEvidence?.get(item.candidateMessageId);
      if (extra && item.evidence) Object.assign(item.evidence, extra, extra.note ? {confidence: 0.35} : {});
    }
    const existing = new Set(strong.map((item) => item.candidateGroupKey));
    const sourceMessage = byId.get(messageId);
    const sourceGroupKey = sourceMessage ? candidateGroupKeyFor(sourceMessage) : `message:${messageId}`;
    const additions = items.filter((item) => {
      if (existing.has(item.candidateGroupKey)) return false;
      const pairKey = whatsappAssociationPairKey(item.sourceMessageId, item.candidateMessageId);
      const groupPairKey = whatsappAssociationPairKey(sourceGroupKey, item.candidateGroupKey);
      if (emittedPairs.has(pairKey) || emittedGroupPairs.has(groupPairKey)) return false;
      emittedPairs.add(pairKey);
      emittedGroupPairs.add(groupPairKey);
      return true;
    });
    if (additions.length === 0) continue;
    suggestions.set(messageId, [...strong, ...additions]);
  }
  for (const [id, items] of suggestions) {
    const useful = items.filter(({ evidence }) => {
      if (evidence?.rule !== "proximity") return true;
      if (evidence.note && PROXIMITY_CONFLICT_NOTES.has(evidence.note)) return true;
      return Math.abs(evidence.gapMs ?? 0) <= MAX_PROXIMITY_REVIEW_MS;
    });
    if (useful.length) suggestions.set(id, useful);
    else suggestions.delete(id);
  }

  // Content-occurrence auto-join (strict plan Phase 2): a merchant who
  // re-posts the same offer (identical stored-image fingerprints and/or
  // identical normalized text) must not get a competing suggestion per
  // re-post. Occurrences anchor on the earliest message; a later occurrence
  // keeps only suggestions pointing at genuinely different content, and
  // within one source, later occurrence-mates of an already-suggested
  // candidate are dropped. Kept suggestions are annotated with occurrence
  // counts so review can say "posted N times" once, truthfully.
  const occurrencesByKey = new Map<string, WhatsAppSuggestionMessage[]>();
  for (const message of uniqueMessages) {
    if (!message.contentKey) continue;
    const list = occurrencesByKey.get(message.contentKey) ?? [];
    list.push(message);
    occurrencesByKey.set(message.contentKey, list);
  }
  const anchorIdByMessageId = new Map<string, string>();
  const occurrenceCountByKey = new Map<string, number>();
  for (const [key, list] of occurrencesByKey) {
    if (list.length < 2) continue;
    occurrenceCountByKey.set(key, list.length);
    const sorted = [...list].sort(
      (a, b) =>
        messageTime(a) - messageTime(b) ||
        messageCreatedAtTime(a) - messageCreatedAtTime(b) ||
        a.id.localeCompare(b.id),
    );
    for (const message of sorted) anchorIdByMessageId.set(message.id, sorted[0].id);
  }
  if (anchorIdByMessageId.size > 0) {
    const contentKeyOf = (id: string) => byId.get(id)?.contentKey ?? null;
    // For each source anchor, the candidate contents it already points at.
    const anchorCandidateKeys = new Map<string, Set<string>>();
    for (const [sourceId, items] of suggestions) {
      const anchorId = anchorIdByMessageId.get(sourceId);
      if (!anchorId || anchorId === sourceId) continue;
      const anchorItems = suggestions.get(anchorId) ?? [];
      if (anchorItems.length === 0) continue;
      const covered = new Set<string>();
      for (const item of anchorItems) {
        const key = contentKeyOf(item.candidateMessageId);
        if (key) covered.add(key);
      }
      if (covered.size > 0) anchorCandidateKeys.set(anchorId, covered);
    }
    for (const [sourceId, items] of [...suggestions]) {
      const anchorId = anchorIdByMessageId.get(sourceId);
      const coveredByAnchor =
        anchorId && anchorId !== sourceId
          ? anchorCandidateKeys.get(anchorId)
          : undefined;
      const seenCandidateKeys = new Set<string>();
      const kept = items.filter((item) => {
        const candidateKey = contentKeyOf(item.candidateMessageId);
        if (candidateKey) {
          if (seenCandidateKeys.has(candidateKey)) return false;
          seenCandidateKeys.add(candidateKey);
        }
        if (coveredByAnchor?.has(candidateKey ?? "")) return false;
        return true;
      });
      if (kept.length) suggestions.set(sourceId, kept);
      else suggestions.delete(sourceId);
    }
    // Annotate what remains: one truthful "posted N times" per side.
    for (const items of suggestions.values()) {
      for (const item of items) {
        const sourceKey = contentKeyOf(item.sourceMessageId);
        const candidateKey = contentKeyOf(item.candidateMessageId);
        const sourceOccurrences = sourceKey
          ? occurrenceCountByKey.get(sourceKey)
          : undefined;
        const candidateOccurrences = candidateKey
          ? occurrenceCountByKey.get(candidateKey)
          : undefined;
        if (!sourceOccurrences && !candidateOccurrences) continue;
        item.evidence = {
          ...(item.evidence ?? { rule: "proximity", autoAcceptable: false, confidence: 0 }),
          ...(sourceOccurrences ? { sourceOccurrences } : {}),
          ...(candidateOccurrences ? { candidateOccurrences } : {}),
          ...((sourceOccurrences || candidateOccurrences)
            ? { contentKey: (sourceKey ?? candidateKey) as string }
            : {}),
        };
      }
    }
  }
  return suggestions;
}

export const PROXIMITY_CONFLICT_NOTES = new Set<string>([
  "price_conflict",
  "model_conflict",
  "category_conflict",
  "vision_conflict",
  "mixed_album",
  "separate_offers",
]);

export const MAX_PROXIMITY_REVIEW_MS = 2 * 60_000;

/** Only links with evidence beyond time and sender proximity are auto-accepted. */
export function selectAutoAcceptableProductBundleSuggestions(
  suggestionsByMessage: Map<string, WhatsAppAssociationSuggestion[]>,
): WhatsAppAssociationSuggestion[] {
  const selected: WhatsAppAssociationSuggestion[] = [];
  const candidateCounts = new Map<string, number>();
  for (const [sourceId, suggestions] of suggestionsByMessage) {
    const strong = suggestions.filter((item) =>
      item.evidence?.autoAcceptable !== false && isAutoAcceptableProductBundleReason(item.reason),
    );
    // Weak pairs stay in the review queue even when the run found a different
    // link for the same message.
    const chosen = strong.length > 0 ? strong : [];
    for (const suggestion of chosen) {
      if (suggestion.sourceMessageId !== sourceId) continue;
      selected.push(suggestion);
      candidateCounts.set(
        suggestion.candidateGroupKey,
        (candidateCounts.get(suggestion.candidateGroupKey) ?? 0) + 1,
      );
    }
  }
  return selected.filter((suggestion) =>
    candidateCounts.get(suggestion.candidateGroupKey) === 1,
  );
}
