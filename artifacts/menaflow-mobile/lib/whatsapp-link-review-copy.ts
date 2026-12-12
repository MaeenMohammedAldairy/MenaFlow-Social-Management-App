import type { WhatsAppLinkReviewItem } from "@workspace/api-client-react";
import { formatArabicNumber } from "./formatting.ts";

export type LinkAutomationMode = "auto" | "suggest" | "manual";
export type SenderRole = "supplier" | "buyer" | "unknown";
export type SenderTrust = "trusted" | "normal" | "muted";

/** Group direct siblings only: transitive suggestions are not confirmed products. */
export function groupProductReviews<T extends {
  groupId: string;
  sourceMessage: { id: string };
  evidence?: Record<string, unknown> | null;
}>(items: readonly T[], pending: boolean): T[][] {
  const groups = new Map<string, T[]>();
  items.forEach((item, index) => {
    const conflict = ["category_conflict", "nearer_offer", "mixed_album", "vision_conflict", "model_conflict", "price_conflict", "brand_only", "incomplete_album"].includes(String(item.evidence?.note));
    const key = pending && !conflict
      ? JSON.stringify([item.groupId, item.sourceMessage.id])
      : `single:${index}`;
    const siblings = groups.get(key) ?? [];
    siblings.push(item);
    groups.set(key, siblings);
  });
  return [...groups.values()];
}

// A WhatsApp album is linked by message, not by the media file ID.
export function reviewPhotoSelection(
  item: WhatsAppLinkReviewItem,
  unchecked: Record<string, true> = {},
) {
  const ids = [...new Set((item.candidateMessageIds.length
    ? item.candidateMessageIds
    : (item.candidateMessage?.media ?? []).map((media) => media.messageId)
  ).filter((id) => id && id !== item.sourceMessage.id))];
  const checked = ids.filter((id) => !unchecked[id]);
  const anchor = item.candidateMessage?.id || ids[0];
  return {
    ids,
    checked,
    anchor,
    valid: Boolean(anchor && anchor !== item.sourceMessage.id) && (ids.length < 2 || checked.length > 0),
  };
}

export function canAcceptReviews(
  items: readonly WhatsAppLinkReviewItem[],
  unchecked: Record<string, Record<string, true>>,
) {
  return items.length > 0 && items.every((item) => reviewPhotoSelection(item, unchecked[item.id]).valid);
}

export const LINK_REVIEW_UNDO_WINDOW_MS = 5_000;
export const LINK_REVIEW_BATCH_LIMIT = 25;

/** Split decisions into request-sized chunks that never exceed the server cap. */
export function chunkLinkReviewDecisions<T>(
  decisions: readonly T[],
  limit: number = LINK_REVIEW_BATCH_LIMIT,
): T[][] {
  const size = Number.isFinite(limit) && limit >= 1
    ? Math.floor(limit)
    : LINK_REVIEW_BATCH_LIMIT;
  const chunks: T[][] = [];
  for (let index = 0; index < decisions.length; index += size) {
    chunks.push(decisions.slice(index, index + size));
  }
  return chunks;
}

export type LinkReviewBatchResultEntry = {
  ok: boolean;
  contentBundleId?: string | null;
  /**
   * How many other bundles this decision absorbed into the surviving one. The
   * server reports it only for an accept that joined two already-accepted
   * components, so an ordinary extension leaves it absent.
   */
  mergedBundleCount?: number;
  code?: string;
};

export type LinkReviewBatchEntry<T> = {
  index: number;
  decision: T;
  ok: boolean;
  /** The server's own entry, when it answered (undefined for a thrown chunk). */
  result?: LinkReviewBatchResultEntry;
};

export type LinkReviewBatchOutcome<T> = {
  /** Decisions the server confirmed, in submission order. */
  succeeded: LinkReviewBatchEntry<T>[];
  /** Decisions that were rejected or never reached the server. */
  failed: LinkReviewBatchEntry<T>[];
  /** Index of the chunks whose request threw, so a retry can resume there. */
  failedChunkIndexes: number[];
};

/**
 * Apply decisions in chunks of at most `limit`, recording each chunk's result
 * independently. A throwing chunk stops the run (the server may be unreachable)
 * and is reported alongside the pairs that already succeeded, so the caller can
 * keep the saved work, retry only what is missing, and never replay a success.
 */
export async function runLinkReviewDecisionBatches<T>(
  decisions: readonly T[],
  submit: (chunk: T[]) => Promise<{ results: LinkReviewBatchResultEntry[] }>,
  options: { limit?: number; onChunkDone?: (outcome: LinkReviewBatchOutcome<T>) => void } = {},
): Promise<LinkReviewBatchOutcome<T>> {
  const chunks = chunkLinkReviewDecisions(decisions, options.limit);
  const outcome: LinkReviewBatchOutcome<T> = {
    succeeded: [],
    failed: [],
    failedChunkIndexes: [],
  };
  for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
    const chunk = chunks[chunkIndex]!;
    const offset = chunkIndex * (options.limit ?? LINK_REVIEW_BATCH_LIMIT);
    let results: LinkReviewBatchResultEntry[] = [];
    try {
      const response = await submit(chunk);
      results = response?.results ?? [];
    } catch {
      // A network/server failure would repeat for every remaining chunk, so
      // the run stops here. Every decision that was not confirmed — this chunk
      // and the unsubmitted ones after it — is reported as failed, so the
      // caller can keep them visible and retry exactly those.
      outcome.failedChunkIndexes.push(chunkIndex);
      for (let pending = chunkIndex; pending < chunks.length; pending += 1) {
        const pendingChunk = chunks[pending]!;
        const pendingOffset = pending * (options.limit ?? LINK_REVIEW_BATCH_LIMIT);
        pendingChunk.forEach((decision, index) => {
          outcome.failed.push({
            index: pendingOffset + index,
            decision,
            ok: false,
          });
        });
      }
      options.onChunkDone?.({ ...outcome });
      break;
    }
    chunk.forEach((decision, index) => {
      const result = results[index];
      const ok = result?.ok === true;
      const entry = { index: offset + index, decision, ok, result };
      if (ok) outcome.succeeded.push(entry);
      else outcome.failed.push(entry);
    });
    options.onChunkDone?.({ ...outcome });
  }
  return outcome;
}

/** Arabic summary for a partially-applied batch; `null` when nothing failed. */
/**
 * Says that accepting this link folded another product card into this one.
 *
 * An ACCEPT is meant to merge — that is what «these belong together» means — so
 * this is not a warning. It is the only decision whose effect lands on a card
 * the merchant was not looking at, and until now nothing said so: two products
 * became one and the list simply showed fewer rows. Naming it makes an accidental
 * pairing visible while the undo window is still open, and `mergedBundleCount`
 * counts bundles absorbed, so extending one bundle stays quiet.
 */
export function describeLinkReviewMergeNotice(mergedBundleCount: number): string | null {
  if (!Number.isFinite(mergedBundleCount) || mergedBundleCount < 1) return null;
  return mergedBundleCount === 1
    ? "دُمجت حزمة أخرى في هذه الحزمة. يمكنك التراجع الآن."
    : `دُمجت ${formatArabicNumber(mergedBundleCount)} حزم أخرى في هذه الحزمة. يمكنك التراجع الآن.`;
}

export function describeLinkReviewBatchOutcome(
  outcome: { succeeded: unknown[]; failed: unknown[] },
): string | null {
  if (outcome.failed.length === 0) return null;
  if (outcome.succeeded.length === 0) {
    return `تعذر تطبيق ${formatArabicNumber(outcome.failed.length)} قرار. أعد المحاولة بعد لحظات.`;
  }
  return `تم تطبيق ${formatArabicNumber(outcome.succeeded.length)} قرار، وتعذر ${formatArabicNumber(outcome.failed.length)}. أعد المحاولة لإكمال الباقي.`;
}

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

const WHATSAPP_ASSOCIATION_REASON_COPY: Record<
  string,
  { short: string; detail: string }
> = {
  WHATSAPP_REPLY_REFERENCE: {
    short: "ردّ مباشر على الرسالة",
    detail: "هذه الرسالة ردّ مباشر على الرسالة المرشحة.",
  },
  reply_reference: {
    short: "ردّ مباشر على الرسالة",
    detail: "هذه الرسالة ردّ مباشر على الرسالة المرشحة.",
  },
  WHATSAPP_REPLY_REFERENCE_REQUIRES_REVIEW: {
    short: "ردّ مباشر يحتاج تأكيدًا",
    detail: "هذا الرد يشير إلى الرسالة المرشحة، لكن يلزم تأكيد ارتباطهما بالمنتج نفسه.",
  },
  WHATSAPP_UNAMBIGUOUS_PRODUCT_ALBUM: {
    short: "ألبوم واحد بلا التباس",
    detail: "ألبوم صور يخص هذا المنتج مباشرةً (نفس المرسل وخلال وقت قصير دون منتجات متداخلة).",
  },
  WHATSAPP_ALBUM_REFERENCE: {
    short: "ضمن نفس الألبوم",
    detail: "تنتمي هذه الرسالة إلى ألبوم أُرسل مسبقًا ضمن عرض واحد.",
  },
  WHATSAPP_PRODUCT_NAME_REFERENCE: {
    short: "تشابه اسم المنتج",
    detail: "تذكر هذه الرسالة الاسم نفسه الموجود في الرسالة المرشحة.",
  },
  WHATSAPP_PRODUCT_CONTINUATION: {
    short: "تكملة نص العرض",
    detail: "هذه الرسالة تكملة لعرض سابق من نفس المرسل (مثل السعر أو التفاصيل اللاحقة).",
  },
  WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR: {
    short: "صور تلت نص المنتج",
    detail: "هذه الصور أو الألبوم تأتي بعد رسالة المنتج ضمن التسلسل نفسه.",
  },
  WHATSAPP_PRODUCT_NAME_REQUIRES_REVIEW: {
    short: "اسم متشابه مع أكثر من عرض",
    detail: "تشابه اسم المنتج يحتاج قرارك — لن تُربط تلقائيًا.",
  },
  WHATSAPP_MEDIA_SEQUENCE_REQUIRES_REVIEW: {
    short: "وسائط بين عرضين متقاربين",
    detail: "صور متتابعة من نفس المرسل — قد تخص هذا العرض، لكنها تحتاج قرارك.",
  },
  SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW: {
    short: "نفس المُرسل والتوقيت فقط",
    detail: "أرسل المرسل الرسالتين خلال وقت متقارب، لكن هذا وحده لا يكفي لربطهما.",
  },
  WHATSAPP_VISION_MATCH_REQUIRES_REVIEW: {
    short: "تشابه بصري يحتاج مراجعة",
    detail: "الصورة تشبه هذا الإعلان من محتواها، لكن الدليل غير حاسم — أكّد الارتباط أو ارفضه.",
  },
  adjacent_same_sender: {
    short: "توقيت متقارب من نفس المُرسل",
    detail: "أُرسلت الرسالتان من نفس المرسل خلال وقت قصير وقد تخصان المنتج نفسه.",
  },
  nearby_same_sender: {
    short: "توقيت متقارب من نفس المُرسل",
    detail: "أُرسلت الرسالتان من نفس المرسل خلال وقت قصير وقد تخصان المنتج نفسه.",
  },
  caption_without_media: {
    short: "وصف نصي قريب من الصور",
    detail: "وصف نصي قريب من صور أُرسلت قبل لحظات.",
  },
  text_after_media: {
    short: "وصف نصي قريب من الصور",
    detail: "وصف نصي قريب من صور أُرسلت قبل لحظات.",
  },
};

export function describeLinkRuleAr(rule?: string | null, reason?: string | null): string {
  if (rule && RULE_LABELS[rule]) return RULE_LABELS[rule];
  for (const code of [reason, rule]) {
    if (!code) continue;
    const copy = WHATSAPP_ASSOCIATION_REASON_COPY[code === "same_sender_nearby" ? "nearby_same_sender" : code];
    if (copy?.short) return copy.short;
  }
  return "لا تتوفر تفاصيل إضافية عن سبب الربط";
}

export function describeWhatsAppAssociationReasonDetailAr(reason?: string | null): string {
  if (!reason) return "أُرسلت هاتان الرسالتان متتابعتين وقد تخصان المنتج نفسه.";
  return (
    WHATSAPP_ASSOCIATION_REASON_COPY[reason]?.detail ??
    "قد ترتبط هذه الرسالة بالوسائط أو النص المجاور ضمن عرض واحد."
  );
}

// Selection and decisions are keyed by message, not by attachment.
export function linkActionLabel(selected: number, total: number): string {
  return total > 1 ? `ربط المحدّد (${formatArabicNumber(selected)}/${formatArabicNumber(total)})` : "ربط الرسالتين";
}

export function linkRejectionSummary(source: string, candidate: string, number?: string): string {
  const excerpt = (value: string) => {
    const text = value.trim().replace(/\s+/g, " ");
    return text.length > 30 ? `${text.slice(0, 30)}…` : text;
  };
  const pair = [excerpt(source), excerpt(candidate)].filter(Boolean).join(" ↔ ");
  return [number && `الاقتراح ${number}`, pair].filter(Boolean).join(" · ");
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
  if (evidence.note === "mixed_album" || evidence.note === "vision_conflict") {
    chips.unshift("تعارض بصري — راجع كل صورة قبل الربط");
  } else if (evidence.note === "model_conflict") {
    chips.unshift("اختلاف في الموديل");
  }
  if (evidence.note === "category_conflict") chips.unshift("نوع المنتج في الصورة يختلف عن الإعلان");
  if (evidence.note === "nearer_offer") chips.unshift("يوجد إعلان أقرب إلى وقت الصورة");
  if (evidence.note === "brand_only") chips.unshift("العلامة وحدها لا تؤكد المنتج");
  if (evidence.note === "price_conflict") chips.unshift("أسعار مختلفة — تحقق من العرض");
  if (evidence.note === "incomplete_album") chips.unshift("تحليل الألبوم غير مكتمل — راجع الصور");
  if (typeof evidence.expectedImages === "number" && typeof evidence.analyzedImages === "number") {
    chips.push(`الصور المحللة: ${formatArabicNumber(evidence.analyzedImages)} من ${formatArabicNumber(evidence.expectedImages)}`);
  }
  if (evidence.analysisPaused === true) chips.push("التحليل متوقف مؤقتًا — ستتم إعادة المحاولة");
  if (typeof evidence.reviewSample === "number") chips.push(`استنادًا إلى ${formatArabicNumber(evidence.reviewSample)} قرار مراجعة`);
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
 * never join the bundle. The request dispatcher chunks the complete plan.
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
    .map((id) => ({
      firstMessageId: input.sourceMessageId,
      secondMessageId: id,
      decision: input.decision,
    }));
}

/**
 * Build minimal accept decisions for a link review suggestion.
 *
 * For a confirmed WhatsApp album, the server automatically expands a single
 * accepted edge across all protocol album siblings; unchecked sibling photos
 * are then split via `PATCH /social/whatsapp/bundles/:bundleId/members`.
 * Sending one edge avoids duplicating N saved association rows (and N serial
 * DB transactions) when accepting a multi-photo album.
 */
export function buildAcceptLinkDecisions(input: {
  sourceMessageId: string;
  candidateMessageId: string;
  candidateMessageIds?: readonly string[];
  checkedMessageIds?: readonly string[];
  isConfirmedAlbum?: boolean;
}): {
  decisions: Array<{
    firstMessageId: string;
    secondMessageId: string;
    decision: "accepted";
  }>;
  excludedMessageIds: string[];
} {
  const candidates = [
    ...new Set((input.candidateMessageIds ?? []).filter((id) => id && id !== input.sourceMessageId)),
  ];
  if (candidates.length >= 2 && input.checkedMessageIds) {
    const checkedSet = new Set(input.checkedMessageIds);
    const kept = candidates.filter((id) => checkedSet.has(id));
    const excludedMessageIds = candidates.filter((id) => !checkedSet.has(id));
    if (kept.length === 0) {
      return { decisions: [], excludedMessageIds };
    }
    if (input.isConfirmedAlbum !== false) {
      const anchorId = kept.includes(input.candidateMessageId)
        ? input.candidateMessageId
        : kept[0];
      return {
        decisions: [
          {
            firstMessageId: input.sourceMessageId,
            secondMessageId: anchorId,
            decision: "accepted",
          },
        ],
        excludedMessageIds,
      };
    }
    return {
      decisions: buildCheckedPhotoDecisions({
        sourceMessageId: input.sourceMessageId,
        candidateMessageIds: candidates,
        excludedMessageIds: new Set(excludedMessageIds),
        decision: "accepted",
      }).map((item) => ({ ...item, decision: "accepted" as const })),
      excludedMessageIds,
    };
  }
  return {
    decisions: [
      {
        firstMessageId: input.sourceMessageId,
        secondMessageId: input.candidateMessageId,
        decision: "accepted",
      },
    ],
    excludedMessageIds: [],
  };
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

/**
 * Canonical undirected pair key matching server `whatsappAssociationPairKey`,
 * used to match inline group-message suggestions with hydrated link-review
 * items regardless of whether the row was stored as A->B or B->A.
 */
export function undirectedMessagePairKey(firstId: string, secondId: string): string {
  return firstId < secondId
    ? `${firstId}\u0000${secondId}`
    : `${secondId}\u0000${firstId}`;
}

