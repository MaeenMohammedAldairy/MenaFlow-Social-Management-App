import { canShareWhatsAppMediaGroup } from "./whatsapp-album-relations.ts";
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
  groupId?: string | null;
  groupJid?: string | null;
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

function sharesSuggestionScope(a: WhatsAppSuggestionMessage, b: WhatsAppSuggestionMessage): boolean {
  return sameSuggestionScope(a, b);
}

function hasMessageMedia(message: WhatsAppSuggestionMessage): boolean {
  // Live database-backed callers always supply this count. Do not let a
  // pending, failed or expired attachment make a message look like a usable
  // photo candidate; its text/caption can still be used independently.
  if (message.storedMediaCount !== undefined) {
    return message.storedMediaCount > 0;
  }
  // Backwards-compatible fallback for pure/legacy callers without media status.
  return message.mediaAvailable || message.mediaCount > 0;
}

function hasPendingMedia(message: WhatsAppSuggestionMessage): boolean {
  if ((message.pendingMediaCount ?? 0) > 0) return true;
  if (message.storedMediaCount !== undefined) {
    return message.mediaAvailable &&
      message.storedMediaCount === 0 &&
      (message.failedMediaCount ?? 0) === 0;
  }
  return false;
}

function messageText(message: WhatsAppSuggestionMessage): string | null {
  const body = message.textBody?.trim();
  if (body) return body;
  const caption = message.caption?.trim();
  return caption || null;
}

function uniqueSuggestionMessages(
  messages: readonly WhatsAppSuggestionMessage[],
): WhatsAppSuggestionMessage[] {
  const unique = new Map<string, WhatsAppSuggestionMessage>();
  for (const message of messages) {
    if (!unique.has(message.id)) unique.set(message.id, message);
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

export function findWhatsAppAssociationSuggestions(
  messages: readonly WhatsAppSuggestionMessage[],
  windowMs = WHATSAPP_ASSOCIATION_SUGGESTION_WINDOW_MS,
): Map<string, WhatsAppAssociationSuggestion[]> {
  const uniqueMessages = uniqueSuggestionMessages(messages);
  const maxWindowMs = safeWindowMs(
    windowMs,
    WHATSAPP_ASSOCIATION_SUGGESTION_WINDOW_MS,
  );
  const suggestionsByMessage = new Map<string, WhatsAppAssociationSuggestion[]>();
  for (const textMessage of uniqueMessages) {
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
    const textTokens = distinctiveProductTokens(sourceText);
    for (const candidate of uniqueMessages) {
      if (
        candidate.id === textMessage.id ||
        !hasMessageMedia(candidate) ||
        !sharesSuggestionScope(textMessage, candidate) ||
        candidate.senderId !== textMessage.senderId ||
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

      const groupKey = isConfirmedCandidateAlbum(candidate)
        ? `album:${candidate.mediaGroupId}`
        : `message:${candidate.id}`;
      const existing = candidates.get(groupKey);
      if (
        !existing ||
        compareSuggestionCandidates(candidate, existing, textMessage) < 0
      ) {
        candidates.set(groupKey, candidate);
      }
    }

    if (candidates.size === 0) continue;
    suggestionsByMessage.set(
      textMessage.id,
      [...candidates.entries()]
        .sort(([leftKey, left], [rightKey, right]) =>
          compareSuggestionCandidates(left, right, textMessage) ||
          leftKey.localeCompare(rightKey),
        )
        .map(([candidateGroupKey, candidate]) => ({
          sourceMessageId: textMessage.id,
          candidateMessageId: candidate.id,
          candidateGroupKey,
          candidateMediaGroupId: isConfirmedCandidateAlbum(candidate)
            ? candidate.mediaGroupId
            : null,
          sourceText,
          candidateText: messageText(candidate),
          candidateMediaCount: isConfirmedCandidateAlbum(candidate)
            ? uniqueMessages
                .filter((item) =>
                  item.mediaGroupId === candidate.mediaGroupId &&
                  sharesSuggestionScope(candidate, item) &&
                  isConfirmedCandidateAlbum(item),
                )
                .reduce((total, item) => total + effectiveMediaCount(item), 0)
            : effectiveMediaCount(candidate),
          reason:
            candidate.replyToRemoteId === textMessage.remoteMessageId
              ? "WHATSAPP_REPLY_REFERENCE_REQUIRES_REVIEW"
              : "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW",
        })),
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

function isGreetingLike(text: string | null): boolean {
  const value = text?.trim() ?? "";
  if (!value || /\p{N}/u.test(value)) return false;
  const words = normalizedBundleWords(value);
  if (words.length === 0) return false;
  const phrase = words.join(" ");
  if (GREETING_PHRASES.has(phrase)) return true;
  if (
    value.length <= 60 &&
    GREETING_PREFIX_RE.test(phrase) &&
    !/سعر|ريال|دولار|درهم|عرض|منتج|توصيل|ضمان/.test(phrase)
  ) {
    return true;
  }
  // Keep short generic chat (e.g. «متوفر؟» or «السعر؟») out of product
  // anchors, without treating a short model/product name as a greeting.
  return value.length < 16 && distinctiveProductTokens(value).size === 0;
}

function isConfirmedCandidateAlbum(message: WhatsAppSuggestionMessage): boolean {
  return Boolean(
    message.mediaGroupId &&
      (message.mediaGroupSource === "protocol_association" ||
        message.mediaGroupSource === "provider_album_container"),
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
  "pro", "max", "mini", "plus", "ultra", "super", "smart", "auto",
  "led", "usb", "vip", "original", "best", "top", "hot", "sale", "free",
  "set", "pack", "box", "size", "one", "pcs", "body", "hair", "skin",
  "face", "care", "beauty", "home", "kitchen", "clean", "power",
  "portable", "digital", "wireless", "bluetooth", "rechargeable",
]);

function normalizeArabicDigits(text: string): string {
  return text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => {
    const codePoint = digit.charCodeAt(0);
    const zeroCodePoint = codePoint <= 0x0669 ? 0x0660 : 0x06f0;
    return String(codePoint - zeroCodePoint);
  });
}

function normalizedBundleWords(text: string): string[] {
  return normalizeArabicDigits(text)
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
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

/** A brand or model code: must contain Latin letters (never pure prices/digits). */
const BRAND_OR_MODEL_TOKEN_PATTERN = /[A-Za-z]/;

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

/**
 * Whether a product text describes the same product as a run's anchor text.
 * A shared brand/model/code is enough; otherwise the two texts must be lexically
 * near-identical (the same offer split across two messages).
 */
function describesSameProduct(
  identityTokens: ReadonlySet<string>,
  run: ProductBundleRun,
): boolean {
  const sharedIdentity = [...identityTokens].some((token) =>
    run.anchorIdentityTokens.has(token) &&
    BRAND_OR_MODEL_TOKEN_PATTERN.test(token) &&
    token.length >= 3,
  );
  return sharedIdentity ||
    tokenOverlap(identityTokens, run.anchorIdentityTokens) >= SAME_PRODUCT_TEXT_SIMILARITY;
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
  ["s", "s"], ["اس", "s"], ["a", "a"], ["ا", "a"],
  ["m", "m"], ["ام", "m"], ["z", "z"], ["زد", "z"], ["v", "v"],
]);

/**
 * Extract model-like identifiers separately from broad product words. Shared
 * brand/family words such as "Samsung Galaxy" are not enough to equate model
 * variants; a conflicting S25/A25 or Note 20/Note 10 keeps the pair separate.
 */
function productModelSignatures(text: string | null): Set<string> {
  const words = normalizedBundleWords(text ?? "").map(canonicalBundleWord);
  const signatures = new Set<string>();
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    const family = MODEL_FAMILY_ALIASES.get(word);
    const next = words[index + 1];
    if (family && next && /^\p{N}+$/u.test(next)) {
      signatures.add(`family:${family}:${next}`);
    }

    const compactModel = word.match(/^(\p{L}+)(\p{N}+)(?:\p{L}*)$/u);
    if (!compactModel) continue;
    const compactFamily = MODEL_FAMILY_ALIASES.get(compactModel[1]);
    signatures.add(compactFamily
      ? `family:${compactFamily}:${compactModel[2]}`
      : `code:${word}`);
  }
  return signatures;
}

export function hasConflictingProductModels(leftText: string | null, rightText: string | null): boolean {
  const leftModels = productModelSignatures(leftText);
  const rightModels = productModelSignatures(rightText);
  return leftModels.size > 0 &&
    rightModels.size > 0 &&
    ![...leftModels].some((signature) => rightModels.has(signature));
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

function isContinuationText(text: string | null): boolean {
  const trimmed = text?.trim() ?? "";
  if (!trimmed) return false;
  if (/^[^\p{L}]*\p{N}/u.test(trimmed) && distinctiveProductTokens(trimmed).size === 0) {
    return true;
  }
  // Price call-outs such as «بسعر 150 ريال» (or «بالسعر 150 ريال») name no
  // product; the leading ب prefix hides what would otherwise be a سعر match.
  if (/^ب(?:ال)?سعر/.test(trimmed) && distinctiveProductTokens(trimmed).size === 0) {
    return true;
  }
  return /^(?:ال)?(?:سعر|متوفر|متاح|يتوفر|تتوفر|موجود|موجودة|لون|باللون|الألوان|الالوان|كمية|المقاس|مقاس|الجودة|جودة|الصناعة|صناعة|ضمان|التوصيل|توصيل|متبقي|باقي|يتوفر|تتوفر)/.test(trimmed);
}

function isClearSingleProductTextAnchor(text: string | null): boolean {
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

function effectiveMediaCount(message: WhatsAppSuggestionMessage): number {
  if (message.storedMediaCount !== undefined) {
    return Math.max(0, message.storedMediaCount);
  }
  return message.mediaCount > 0 ? message.mediaCount : (message.mediaAvailable ? 1 : 0);
}

function messageTime(message: WhatsAppSuggestionMessage): number {
  const messageTimestamp = message.messageTimestamp
    ? new Date(message.messageTimestamp).getTime()
    : Number.NaN;
  if (Number.isFinite(messageTimestamp)) return messageTimestamp;
  const createdAt = new Date(message.createdAt).getTime();
  return Number.isFinite(createdAt) ? createdAt : Number.NaN;
}

function messageCreatedAtTime(message: WhatsAppSuggestionMessage): number {
  const value = new Date(message.createdAt).getTime();
  return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
}

function sameBundleScope(
  first: WhatsAppSuggestionMessage,
  second: WhatsAppSuggestionMessage,
): boolean {
  return sameSuggestionScope(first, second);
}

function candidateGroupKeyFor(message: WhatsAppSuggestionMessage): string {
  return isConfirmedCandidateAlbum(message)
    ? `album:${message.mediaGroupId}`
    : `message:${message.id}`;
}

function candidateMediaCount(
  message: WhatsAppSuggestionMessage,
  messages: readonly WhatsAppSuggestionMessage[],
): number {
  return isConfirmedCandidateAlbum(message)
    ? messages
        .filter((item) =>
          item.mediaGroupId === message.mediaGroupId &&
          isConfirmedCandidateAlbum(item) &&
          sameBundleScope(item, message),
        )
        .reduce((total, item) => total + effectiveMediaCount(item), 0)
    : effectiveMediaCount(message);
}

type ProductBundleRun = {
  anchorId: string;
  memberIds: Set<string>;
  anchorTokens: Set<string>;
  /** The anchor's identity tokens: what a second product text must match. */
  anchorIdentityTokens: Set<string>;
  lastTime: number;
  lastSenderId: string | null;
  unlabelledMediaCount: number;
  hasMedia: boolean;
  greetingAnchor: boolean;
  mediaGroupIds: Set<string>;
};

export function findWhatsAppProductBundleSuggestions(
  messages: readonly WhatsAppSuggestionMessage[],
  windowMs = WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS,
): Map<string, WhatsAppAssociationSuggestion[]> {
  const uniqueMessages = uniqueSuggestionMessages(messages);
  const maxWindowMs = safeWindowMs(windowMs, WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS);
  const suggestions = new Map<string, WhatsAppAssociationSuggestion[]>();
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

  /**
   * Six-guard check for strong-signal automatic linking between a clear
   * single-product text offer and a single unlabelled confirmed album.
   *
   * Any ambiguity (another product text, another album or loose media, a
   * message in between, a different sender, or a gap over 5 minutes) returns
   * `false` so the pair stays a manual review suggestion instead of risking a
   * silent cross-product merge.
   */
  /**
   * Six-guard check for strong-signal automatic linking between a clear
   * single-product text offer and a single unlabelled confirmed album (either
   * text-first within +5m or album-first within -2m).
   *
   * Any ambiguity (another product text, another album or loose media, a
   * message in between, a different sender, or a gap outside the guard)
   * returns `false` so the pair stays a manual review suggestion instead of
   * risking a silent cross-product merge.
   */
  const isUnambiguousProductAlbumLink = (
    anchor: WhatsAppSuggestionMessage,
    albumFirstMember: WhatsAppSuggestionMessage,
    activeRun: ProductBundleRun,
  ): boolean => {
    if (!anchor.senderId || anchor.senderId !== albumFirstMember.senderId) return false;
    if (!sameBundleScope(anchor, albumFirstMember)) return false;
    if (hasMessageMedia(anchor) || hasPendingMedia(anchor)) return false;
    const anchorText = messageText(anchor);
    if (!isClearSingleProductTextAnchor(anchorText)) return false;

    if (!isConfirmedCandidateAlbum(albumFirstMember) || !albumFirstMember.mediaGroupId) {
      return false;
    }
    const albumHasMedia = hasMessageMedia(albumFirstMember);
    if (!albumHasMedia) return false;

    const albumId = albumFirstMember.mediaGroupId;
    const albumMembers = ordered.filter((item) =>
      sameBundleScope(item, albumFirstMember) &&
      isConfirmedCandidateAlbum(item) &&
      item.mediaGroupId === albumId,
    );
    const albumMemberIds = new Set(albumMembers.map((item) => item.id));
    const textFirstRun = activeRun.memberIds.size === 1 &&
      activeRun.memberIds.has(anchor.id) &&
      activeRun.unlabelledMediaCount === 0;
    const albumFirstRun = activeRun.memberIds.size > 0 &&
      [...activeRun.memberIds].every((id) => albumMemberIds.has(id));
    if (!textFirstRun && !albumFirstRun) return false;

    // Every member of the album must lack substantive text/caption; a captioned
    // product album already describes itself and must not be silently merged.
    if (albumMembers.some((item) => hasSubstantiveAlbumCaption(item.textBody, item.caption))) {
      return false;
    }

    const anchorTime = messageTime(anchor);
    const albumTime = messageTime(albumFirstMember);
    const gapMs = albumTime - anchorTime;
    // Allow text -> album up to 5 minutes, or album -> text up to 2 minutes.
    if (
      !Number.isFinite(gapMs) ||
      gapMs < -2 * 60_000 ||
      gapMs > WHATSAPP_STRONG_ALBUM_AUTO_LINK_WINDOW_MS
    ) {
      return false;
    }

    const anchorIdx = ordered.indexOf(anchor);
    const albumIdx = ordered.indexOf(albumFirstMember);
    if (anchorIdx < 0 || albumIdx < 0 || anchorIdx === albumIdx) return false;

    // Guard: no other non-empty message (product text, continuation, or media)
    // sits between the product text and the album in the same group.
    const minIdx = Math.min(anchorIdx, albumIdx);
    const maxIdx = Math.max(anchorIdx, albumIdx);
    for (let index = minIdx + 1; index < maxIdx; index++) {
      const between = ordered[index];
      if (!sameBundleScope(between, anchor)) continue;
      if (isConfirmedCandidateAlbum(between) && between.mediaGroupId === albumId) continue;
      const betweenText = messageText(between);
      if (hasMessageMedia(between) || hasPendingMedia(between) || Boolean(betweenText?.trim())) return false;
    }

    // Guard: in the surrounding ±5 minute window for the same group & sender,
    // there must be ONLY this one product text anchor and ONLY this one album
    // (no competing product text, no second album, no loose unlabelled photo).
    const windowStart = Math.min(anchorTime, albumTime) - WHATSAPP_STRONG_ALBUM_AUTO_LINK_WINDOW_MS;
    const windowEnd = Math.max(anchorTime, albumTime) + WHATSAPP_STRONG_ALBUM_AUTO_LINK_WINDOW_MS;
    const surroundingAlbums = new Set<string>([albumId]);
    for (const candidate of ordered) {
      if (candidate.id === anchor.id || albumMemberIds.has(candidate.id)) continue;
      if (!sameBundleScope(candidate, anchor)) continue;
      if (candidate.senderId !== anchor.senderId) continue;
      const candidateTime = messageTime(candidate);
      if (!Number.isFinite(candidateTime) || candidateTime < windowStart || candidateTime > windowEnd) {
        continue;
      }
      if (isConfirmedCandidateAlbum(candidate) && candidate.mediaGroupId) {
        surroundingAlbums.add(candidate.mediaGroupId);
        if (surroundingAlbums.size > 1) return false;
        continue;
      }
      const candidateText = messageText(candidate);
      if (distinctiveProductTokens(candidateText).size > 0) return false;
      if (hasMessageMedia(candidate) || hasPendingMedia(candidate)) return false;
    }

    return true;
  };

  const runs: ProductBundleRun[] = [];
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
    if (current.some((item) => item.candidateMessageId === member.id)) return;
    current.push({
      sourceMessageId: anchor.id,
      candidateMessageId: member.id,
      candidateGroupKey: candidateGroupKeyFor(member),
      candidateMediaGroupId: isConfirmedCandidateAlbum(member) ? member.mediaGroupId : null,
      sourceText: messageText(anchor),
      candidateText: messageText(member),
      candidateMediaCount: candidateMediaCount(member, uniqueMessages),
      reason,
    });
    suggestions.set(anchor.id, current);
  };

  const attach = (
    run: ProductBundleRun,
    message: WhatsAppSuggestionMessage,
    reason: string,
    reference?: WhatsAppSuggestionMessage,
  ) => {
    const anchor = reference ?? byId.get(run.anchorId);
    if (anchor) addSuggestion(anchor, message, reason);
    run.memberIds.add(message.id);
    runByMessage.set(message.id, run);
    run.lastTime = Math.max(run.lastTime, messageTime(message));
    run.lastSenderId = message.senderId;
    run.hasMedia = run.hasMedia || hasMessageMedia(message);
    if (hasMessageMedia(message) && !messageText(message)) {
      run.unlabelledMediaCount += 1;
    }
    if (isConfirmedCandidateAlbum(message) && message.mediaGroupId) {
      run.mediaGroupIds.add(message.mediaGroupId);
      recordAlbumRun(message.mediaGroupId, run);
    }
  };

  for (const message of ordered) {
    const time = messageTime(message);
    if (!Number.isFinite(time)) continue;
    const text = messageText(message);
    const tokens = distinctiveProductTokens(text);
    const identityTokens = productIdentityTokens(text);
    const continuation = isContinuationText(text);
    const hasMedia = hasMessageMedia(message);
    const productText = Boolean(text) && !continuation;
    const replyReference = message.replyToRemoteId
      ? byRemoteId.get(message.replyToRemoteId)?.flatMap((target) => {
          const run = runByMessage.get(target.id);
          return run && sameBundleScope(target, message) ? [{ run, target }] : [];
        })[0]
      : undefined;
    const albumReference = isConfirmedCandidateAlbum(message) && message.mediaGroupId
      ? runsByAlbum.get(message.mediaGroupId)?.flatMap((run) => {
          const target = [...run.memberIds].map((id) => byId.get(id)).find((member) =>
            member && sameBundleScope(member, message) &&
            isConfirmedCandidateAlbum(member) && member.mediaGroupId === message.mediaGroupId,
          );
          return target ? [{ run, target }] : [];
        })[0]
      : undefined;
    const reference = replyReference ?? albumReference;

    if (reference) {
      // Point the decision at the actual referenced message, not a product-run
      // anchor which may have joined this run on proximity alone.
      attach(reference.run, message, replyReference
        ? WHATSAPP_BUNDLE_REASON.reply
        : WHATSAPP_BUNDLE_REASON.album, reference.target);
      continue;
    }

    // A failed or pending attachment without text is not a media signal. Do not
    // let that unreadable row start an empty run that later steals a stored
    // photo from a nearby usable text anchor.
    if (!hasMedia && !text) continue;

    const messageIsSelfContainedMedia = isSelfContainedProductMedia(message);
    const matchingRuns = tokens.size > 0
      ? runs.filter((run) => {
          const anchor = byId.get(run.anchorId);
          if (
            !anchor ||
            !sameBundleScope(anchor, message) ||
            anchor.senderId !== message.senderId ||
            Math.abs(run.lastTime - time) > maxWindowMs
          ) {
            return false;
          }
          // Two independent captioned product photos (each already carrying its
          // own photo + full product description/price) are separate catalog
          // listings and must not cross-link on shared spec/category words.
          if (messageIsSelfContainedMedia && isSelfContainedProductMedia(anchor)) {
            return false;
          }
          // Shared brands and families (e.g. "Samsung Galaxy") cannot override
          // explicit model-number disagreement (e.g. S25 versus A25).
          if (hasConflictingProductModels(messageText(anchor), text)) return false;
          // Two product texts are one product only on a shared brand/model/code
          // or near-identical wording. Ordinary shared words start a new run.
          // A captioned photo is exempt: its caption is often a fragment of the
          // offer it follows («الاصلي معا الإضاءة»), and it is media, not a
          // second product description competing for the photos.
          if (productText && !hasMedia && isProductTextMessage(anchor) &&
            !describesSameProduct(identityTokens, run)) {
            return false;
          }
          return [...tokens].some((token) => run.anchorTokens.has(token)) ||
            // Out-of-order arrival: the photo/price came first, the name later.
            (run.anchorTokens.size === 0 && run.hasMedia && !run.greetingAnchor);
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
          const strongAlbumLink = isUnambiguousProductAlbumLink(
            message,
            anchor,
            matchedRun,
          );
          for (const token of tokens) matchedRun.anchorTokens.add(token);
          for (const token of identityTokens) matchedRun.anchorIdentityTokens.add(token);
          matchedRun.anchorId = message.id;
          addSuggestion(
            message,
            anchor,
            strongAlbumLink
              ? WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum
              : WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
          );
          matchedRun.memberIds.add(message.id);
          runByMessage.set(message.id, matchedRun);
          matchedRun.lastTime = Math.max(matchedRun.lastTime, time);
          matchedRun.lastSenderId = message.senderId;
        } else {
          if (claimedUnlabelledMediaRun) {
            for (const token of tokens) matchedRun.anchorTokens.add(token);
          }
          attach(matchedRun, message, involvesMedia
            ? WHATSAPP_BUNDLE_REASON.mediaAfterProduct
            : WHATSAPP_BUNDLE_REASON.productName);
        }
        continue;
      }
      if (matchingRuns.length > 1) {
        for (const run of matchingRuns) {
          const anchor = byId.get(run.anchorId);
          if (anchor) addSuggestion(anchor, message, WHATSAPP_BUNDLE_REASON.ambiguousName);
        }
      }
      const run: ProductBundleRun = {
        anchorId: message.id,
        memberIds: new Set([message.id]),
        anchorTokens: tokens,
        anchorIdentityTokens: identityTokens,
        lastTime: time,
        lastSenderId: message.senderId,
        unlabelledMediaCount: hasMedia && !text?.trim() ? 1 : 0,
        hasMedia,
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

    // The latest run must belong to this conversation, not merely be the last
    // run in a mixed batch of groups or workspaces.
    let active: ProductBundleRun | undefined;
    for (let index = runs.length - 1; index >= 0; index--) {
      const run = runs[index];
      const anchor = byId.get(run.anchorId);
      if (anchor && sameBundleScope(anchor, message)) {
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
      if (activeAnchor && isSelfContainedProductMedia(activeAnchor)) {
        for (let index = runs.length - 1; index >= 0; index--) {
          const candidateRun = runs[index];
          const candidateAnchor = byId.get(candidateRun.anchorId);
          if (
            candidateAnchor &&
            sameBundleScope(candidateAnchor, message) &&
            !candidateRun.greetingAnchor &&
            !candidateRun.hasMedia &&
            candidateRun.anchorTokens.size > 0 &&
            candidateRun.lastSenderId === message.senderId &&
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
      active.lastSenderId === message.senderId &&
      Math.abs(active.lastTime - time) <= maxWindowMs &&
      (continuation || hasMedia);
    if (canJoinActive && active) {
      const anchor = byId.get(active.anchorId);
      const continuationFollowsMedia = Boolean(anchor && hasMessageMedia(anchor));
      const strongAlbumLink = Boolean(
        !continuation &&
        hasMedia &&
        anchor &&
        isUnambiguousProductAlbumLink(anchor, message, active),
      );
      const reason = continuation
        ? continuationFollowsMedia || hasMedia
          ? WHATSAPP_BUNDLE_REASON.mediaAfterProduct
          : WHATSAPP_BUNDLE_REASON.continuation
        : strongAlbumLink
          ? WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum
          : active.unlabelledMediaCount === 0
            ? WHATSAPP_BUNDLE_REASON.mediaAfterProduct
            : WHATSAPP_BUNDLE_REASON.ambiguousMedia;
      attach(active, message, reason);
      continue;
    }

    const run: ProductBundleRun = {
      anchorId: message.id,
      memberIds: new Set([message.id]),
      anchorTokens: new Set(),
      anchorIdentityTokens: new Set(),
      lastTime: time,
      lastSenderId: message.senderId,
      unlabelledMediaCount: hasMedia && !text?.trim() ? 1 : 0,
      hasMedia,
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
  // without flooding product cards that already have sequential media matches.
  const reviewSuggestions = findWhatsAppAssociationSuggestions(uniqueMessages);
  for (const [messageId, items] of reviewSuggestions) {
    const strong = suggestions.get(messageId) ?? [];
    const runAnchorId = runByMessage.get(messageId)?.anchorId;
    const anchorSuggestions = runAnchorId ? (suggestions.get(runAnchorId) ?? []) : [];
    const hasRunMediaOrAuto = [...strong, ...anchorSuggestions].some((item) =>
      AUTO_ACCEPTABLE_BUNDLE_REASONS.has(item.reason) ||
      item.candidateMediaCount > 0,
    );
    if (hasRunMediaOrAuto) continue;
    const existing = new Set(strong.map((item) => item.candidateGroupKey));
    const merged = [
      ...strong,
      ...items.filter((item) => !existing.has(item.candidateGroupKey)),
    ];
    suggestions.set(messageId, merged);
  }
  return suggestions;
}

/** Only links with evidence beyond time and sender proximity are auto-accepted. */
export function selectAutoAcceptableProductBundleSuggestions(
  suggestionsByMessage: Map<string, WhatsAppAssociationSuggestion[]>,
): WhatsAppAssociationSuggestion[] {
  const selected: WhatsAppAssociationSuggestion[] = [];
  const candidateCounts = new Map<string, number>();
  for (const [sourceId, suggestions] of suggestionsByMessage) {
    const strong = suggestions.filter((item) =>
      isAutoAcceptableProductBundleReason(item.reason),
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
