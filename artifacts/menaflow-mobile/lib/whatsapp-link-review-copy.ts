import { formatArabicNumber } from "./formatting.ts";

export type LinkAutomationMode = "auto" | "suggest" | "manual";
export type SenderRole = "supplier" | "buyer" | "unknown";
export type SenderTrust = "trusted" | "normal" | "muted";

export const LINK_REVIEW_UNDO_WINDOW_MS = 5_000;
export const LINK_REVIEW_BATCH_LIMIT = 25;

const RULE_LABELS: Record<string, string> = {
  reply: "ردّ مباشر على الرسالة",
  album: "ضمن نفس الألبوم",
  unambiguous_album: "ألبوم واحد بلا التباس",
  model_or_sku: "تطابق كود الموديل أو SKU",
  lexical: "تشابه اسم المنتج",
  continuation: "تكملة نص العرض",
  proximity: "توقيت متقارب من نفس المُرسل",
  vision: "تشابه بصري بالذكاء الاصطناعي",
};

const REASON_LABELS: Record<string, string> = {
  WHATSAPP_REPLY_REFERENCE: "ردّ مباشر على الرسالة",
  WHATSAPP_REPLY_REFERENCE_REQUIRES_REVIEW: "ردّ مباشر يحتاج تأكيدًا",
  WHATSAPP_UNAMBIGUOUS_PRODUCT_ALBUM: "ألبوم واحد بلا التباس",
  WHATSAPP_PROTOCOL_ALBUM: "ضمن نفس الألبوم",
  WHATSAPP_PRODUCT_NAME_REFERENCE: "تشابه اسم المنتج",
  WHATSAPP_PRODUCT_CONTINUATION: "تكملة نص العرض",
  WHATSAPP_MEDIA_AFTER_PRODUCT: "صور تلت نص المنتج",
  WHATSAPP_AMBIGUOUS_NAME_REFERENCE: "اسم متشابه مع أكثر من عرض",
  WHATSAPP_AMBIGUOUS_MEDIA_REFERENCE: "وسائط بين عرضين متقاربين",
  SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW: "نفس المُرسل والتوقيت فقط",
  WHATSAPP_VISION_REVIEW_MATCH: "تشابه بصري يحتاج مراجعة",
};

export function describeLinkRuleAr(rule?: string | null, reason?: string | null): string {
  if (rule && RULE_LABELS[rule]) return RULE_LABELS[rule];
  if (reason && REASON_LABELS[reason]) return REASON_LABELS[reason];
  return "اقتراح ربط يحتاج مراجعة";
}

export function formatGapAr(gapMs: unknown): string | null {
  if (typeof gapMs !== "number" || !Number.isFinite(gapMs)) return null;
  const seconds = Math.round(Math.abs(gapMs) / 1000);
  const direction = gapMs < 0 ? "قبل النص" : "بعد النص";
  if (seconds < 60) return `بفارق ${formatArabicNumber(seconds)} ث ${direction}`;
  const minutes = Math.round((seconds / 60) * 10) / 10;
  return `بفارق ${formatArabicNumber(minutes)} د ${direction}`;
}

export function linkEvidenceChips(input: {
  rule?: string | null;
  reason?: string | null;
  confidence?: number | null;
  evidence?: Record<string, unknown> | null;
}): string[] {
  const evidence = input.evidence ?? {};
  const chips = [
    describeLinkRuleAr(
      (typeof evidence.rule === "string" ? evidence.rule : null) ?? input.rule,
      input.reason,
    ),
  ];
  const codes = [
    ...(Array.isArray(evidence.sharedModels) ? evidence.sharedModels : []),
    ...(Array.isArray(evidence.sharedSkus) ? evidence.sharedSkus : []),
  ].filter((value): value is string => typeof value === "string");
  if (codes.length > 0) chips.push(codes.slice(0, 2).join(" · "));
  const gap = formatGapAr(evidence.gapMs);
  if (gap) chips.push(gap);
  if (typeof input.confidence === "number" && input.confidence > 0) {
    chips.push(`ثقة ${formatArabicNumber(Math.round(input.confidence * 100))}٪`);
  }
  return [...new Set(chips)];
}

export function linkAutomationLabelAr(mode: LinkAutomationMode | null | undefined): string {
  if (mode === "manual") return "ربط يدوي";
  if (mode === "suggest") return "اقتراحات فقط";
  return "ربط تلقائي";
}

export function linkAutomationDescriptionAr(mode: LinkAutomationMode): string {
  if (mode === "auto") return "يربط تلقائيًا الردود الصريحة والألبوم الوحيد الواضح، ويترك الباقي للمراجعة.";
  if (mode === "suggest") return "لا يربط شيئًا تلقائيًا؛ يعرض كل الاقتراحات هنا لتؤكدها بنفسك.";
  return "يوقف اقتراحات الربط والربط التلقائي لهذه المجموعة.";
}

export function senderRoleLabelAr(role: SenderRole | null | undefined): string {
  if (role === "supplier") return "مورّد";
  if (role === "buyer") return "مشتري";
  return "غير محدد";
}

export function senderTrustLabelAr(trust: SenderTrust | null | undefined): string {
  if (trust === "trusted") return "موثوق";
  if (trust === "muted") return "مكتوم";
  return "عادي";
}

export function formatSenderIdentity(sender: {
  displayName?: string | null;
  phoneDigits?: string | null;
  lidId?: string | null;
  senderKey: string;
}): string {
  if (sender.displayName?.trim()) return sender.displayName.trim();
  if (sender.phoneDigits) return `+${sender.phoneDigits}`;
  if (sender.lidId) return `معرّف خصوصية (${sender.lidId.slice(0, 8)}…)`;
  return sender.senderKey;
}

/**
 * Per-photo uncheck before accepting (Finding 14 / A7): builds batch decisions
 * only for the candidate photos the merchant kept checked. Unchecked photos
 * never join the bundle. Capped at LINK_REVIEW_BATCH_LIMIT per request.
 */
export function buildCheckedPhotoDecisions(input: {
  sourceMessageId: string;
  candidateMessageIds: readonly string[];
  excludedMessageIds: ReadonlySet<string>;
  decision: "accepted" | "dismissed" | "rejected";
}): Array<{ firstMessageId: string; secondMessageId: string; decision: "accepted" | "dismissed" | "rejected" }> {
  const candidates = input.candidateMessageIds.length > 0
    ? [...new Set(input.candidateMessageIds)]
    : [];
  return candidates
    .filter((id) => id !== input.sourceMessageId && !input.excludedMessageIds.has(id))
    .slice(0, LINK_REVIEW_BATCH_LIMIT)
    .map((id) => ({
      firstMessageId: input.sourceMessageId,
      secondMessageId: id,
      decision: input.decision,
    }));
}

export function isUndoWindowOpen(acceptedAtMs: number, nowMs: number): boolean {
  return nowMs - acceptedAtMs >= 0 && nowMs - acceptedAtMs < LINK_REVIEW_UNDO_WINDOW_MS;
}

export function undoSecondsRemaining(acceptedAtMs: number, nowMs: number): number {
  if (!isUndoWindowOpen(acceptedAtMs, nowMs)) return 0;
  return Math.ceil((LINK_REVIEW_UNDO_WINDOW_MS - (nowMs - acceptedAtMs)) / 1000);
}

/**
 * Native expo-image requires an absolute URL. Signed public-media URLs are
 * already absolute (rewritten to EXPO_PUBLIC_DOMAIN via mediaUrlForApp); the
 * same-origin `/api/...` fallback is prefixed with EXPO_PUBLIC_DOMAIN here.
 */
export function absoluteLinkReviewMediaUrl(
  rawUrl: string,
  configuredDomain = process.env.EXPO_PUBLIC_DOMAIN?.trim() ?? "",
): string {
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  if (!rawUrl.startsWith("/") || !configuredDomain) return rawUrl;
  const hasProtocol = /^https?:\/\//i.test(configuredDomain);
  const base = new URL(hasProtocol ? configuredDomain : `https://${configuredDomain}`);
  if (!hasProtocol && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)) {
    base.protocol = "http:";
  }
  return `${base.origin}${rawUrl}`;
}
