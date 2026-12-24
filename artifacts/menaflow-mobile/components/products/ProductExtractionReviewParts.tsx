/**
 * Extraction-review building blocks for the product catalog screen.
 * Extracted verbatim from ProductCatalogScreen.tsx (2026-12-03 UI/UX review,
 * batch 3); behavior unchanged. Styles live in product-catalog-styles.ts.
 */
import React, { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Image } from "expo-image";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { Skeleton } from "@/components/Skeleton";
import { ActionButton, Panel, StatusPill } from "@/components/Ui";
import { AppAlert as Alert } from "@/components/AppFeedback";
import { useColors } from "@/hooks/useColors";
import { styles } from "@/components/products/product-catalog-styles";
import { ProductMediaThumbnail } from "@/components/products/ProductCatalogTabs";
import {
  formatArabicCurrency,
  formatArabicDateTime,
  arabicCountPhrase,
  formatArabicNumber,
  formatArabicRelativeTime,
  normalizeArabicDigits,
} from "@/lib/formatting";
import {
  productExtractionConfidenceReasons,
  productExtractionEvidenceSpans,
  type CatalogProduct,
  type ProductChangeProposal,
  type ProductExtractionReviewInputField,
  type ProductExtractionSuggestion,
} from "@/lib/product-catalog-api";
import {
  extractedProductDifferences,
  productAvailabilityLabel,
  productComparisonLabel,
  productComparisonValue,
} from "@/lib/product-comparison";
import { isPreferenceWorthyPriceLabel } from "@/lib/product-review-price-labels";
import {
  REVIEW_READINESS_BADGES,
  reviewCardReadiness,
} from "@/lib/product-review-editor-price";
import {
  cardApprovalState,
  productReviewSummary,
} from "@/lib/product-review-editor-price";
import { productReviewFieldSource } from "@/lib/product-review-field-source";
import {
  missingPriceHint,
  productExtractionFactLines,
  productExtractionVariants,
  productExtractionVisionLine,
} from "@/lib/product-extraction-card-copy";

/** What the merchant answered on the card, sent with the draft it creates. */
export type ExtractionQuickAnswers = {
  /** The sizes to create, when the advertisement lists several. */
  variants?: string[];
  currency?: string;
  availability?: "in_stock" | "out_of_stock" | "preorder";
  /** The price the merchant typed and confirmed on the card. */
  price?: string;
};

const AVAILABILITY_CHOICES: ReadonlyArray<
  readonly [ExtractionQuickAnswers["availability"], string]
> = [
  ["in_stock", productAvailabilityLabel("in_stock")],
  ["out_of_stock", productAvailabilityLabel("out_of_stock")],
  ["preorder", productAvailabilityLabel("preorder")],
];

/** One Arabic label for a status wherever it appears in the review flow. */
const extractionStatusLabels: Record<string, string> = {
  review: "تحتاج مراجعة",
  draft_created: "أُنشئت مسودة",
  possible_duplicate: "مطابقة محتملة",
  update_proposed: "تحديث مقترح",
  accepted_update: "تحديث معتمد",
  rejected_update: "تحديث مرفوض",
  superseded: "نسخة قديمة",
  dismissed: "مستبعد",
};

const MATCH_SIGNAL_LABELS: Record<string, string> = {
  exact_sku: "رمز مطابق",
  exact_name: "الاسم مطابق",
  alias_match: "اسم بديل مطابق",
  category_match: "التصنيف",
  supplier_match: "المورد",
  price_match: "السعر",
  fuzzy_match: "تقارب الاسم",
};

const SUPPLIER_OFFER_STATUS_LABELS: Record<string, string> = {
  active: "سارٍ",
  superseded: "مستبدَل",
  expired: "منتهٍ",
};

export function extractionStatusLabel(
  suggestion: ProductExtractionSuggestion,
): string {
  if (suggestion.status === "dismissed") return extractionStatusLabels.dismissed;
  if (suggestion.classification === "not_product") {
    return "لم يُصنف كمنتج — راجع الرسالة";
  }
  return extractionStatusLabels[suggestion.status] ?? "تحتاج مراجعة";
}

export function ExtractionFieldReview({
  correct,
  disabled,
  correctLabel = "صحيح",
  incorrectLabel = "خاطئ أو ناقص",
  onSelect,
}: {
  correct: boolean | undefined;
  disabled: boolean;
  correctLabel?: string;
  incorrectLabel?: string;
  onSelect: (correct: boolean) => void;
}) {
  const colors = useColors();
  return (
    <View style={styles.fieldReview}>
      {(
        [
          [true, correctLabel],
          [false, incorrectLabel],
        ] as const
      ).map(([value, label]) => {
        const selected = correct === value;
        return (
          <Pressable
            key={label}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            onPress={() => onSelect(value)}
            style={[
              styles.reviewChoice,
              {
                backgroundColor: selected ? colors.primary : colors.secondary,
                borderColor: colors.controlBorder,
              },
            ]}
          >
            <Text
              style={{
                color: selected ? colors.primaryForeground : colors.foreground,
                fontSize: 12,
              }}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
      <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
        {correct === undefined
          ? "لم يراجع"
          : correct
            ? "تم تأكيده"
            : "يحتاج تصحيحًا"}
      </Text>
    </View>
  );
}

/** Marks the exact words the extraction relied on, instead of only quoting them. */
export function EvidenceHighlightedText({
  text,
  sourceId,
  spans,
  numberOfLines,
  style,
}: {
  text: string;
  sourceId: string;
  spans: Array<{ sourceId: string; start: number; end: number }>;
  numberOfLines?: number;
  style?: React.ComponentProps<typeof Text>["style"];
}) {
  const colors = useColors();
  const pieces: React.ReactNode[] = [];
  let cursor = 0;
  const relevant = spans
    .filter(
      (span) =>
        span.sourceId === sourceId &&
        span.start >= 0 &&
        span.end > span.start &&
        span.start < text.length,
    )
    .sort((a, b) => a.start - b.start);
  for (const span of relevant) {
    const start = Math.max(cursor, Math.min(span.start, text.length));
    const end = Math.max(start, Math.min(span.end, text.length));
    if (start > cursor) {
      pieces.push(<React.Fragment key={`plain-${cursor}`}>{text.slice(cursor, start)}</React.Fragment>);
    }
    if (end > start) {
      pieces.push(
        <Text
          key={`span-${start}-${end}`}
          accessibilityLabel={`الدليل: ${text.slice(start, end)}`}
          style={{
            backgroundColor: colors.accent,
            color: colors.foreground,
            fontWeight: "700",
          }}
        >
          {text.slice(start, end)}
        </Text>,
      );
      cursor = end;
    }
  }
  if (cursor < text.length) {
    pieces.push(<React.Fragment key={`plain-end`}>{text.slice(cursor)}</React.Fragment>);
  }
  return (
    <Text numberOfLines={numberOfLines} style={style}>
      {pieces.length ? pieces : text}
    </Text>
  );
}

const proposalStatusLabels: Record<ProductChangeProposal["status"], string> = {
  proposed: "بانتظار قرارك",
  accepted: "معتمد",
  rejected: "مرفوض",
  expired: "انتهت صلاحيته",
};

export function ProductComparisonRow({ field, before, after, evidence }: {
  field: string;
  before: unknown;
  after: unknown;
  evidence?: string | null;
}) {
  const colors = useColors();
  return (
    <View style={styles.proposalDiffRow}>
      <Text style={[styles.fieldLabel, { color: colors.foreground }]}>{productComparisonLabel(field)}</Text>
      <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
        الحالي: {productComparisonValue(field, before)}
      </Text>
      <Text style={[styles.description, { color: colors.primary }]}>
        المقترح: {productComparisonValue(field, after)}
      </Text>
      {evidence ? (
        <Text style={[styles.evidence, { color: colors.mutedForeground }]}>الدليل: «{evidence}»</Text>
      ) : null}
    </View>
  );
}

export function ChangeProposalList({
  proposals,
  loading,
  error,
  pending,
  bulkProgress,
  onDecide,
  onAcceptAll,
  onRejectAll,
  onRetry,
}: {
  proposals: ProductChangeProposal[];
  loading: boolean;
  error: string | null;
  pending: boolean;
  bulkProgress: { done: number; total: number } | null;
  onDecide: (proposalId: string, decision: "accepted" | "rejected") => void;
  onAcceptAll: (proposalIds: string[]) => void;
  onRejectAll: (proposalIds: string[]) => void;
  onRetry: () => void;
}) {
  const colors = useColors();
  const pendingProposalIds = proposals
    .filter((proposal) => proposal.status === "proposed")
    .map((proposal) => proposal.id);
  if (loading) {
    return (
      <View accessibilityRole="progressbar" style={styles.reviewSkeleton}>
        <Skeleton width="100%" height={18} />
        <Skeleton width="80%" height={54} />
      </View>
    );
  }
  if (error) {
    return (
      <View style={styles.inventoryHistory}>
        <Text accessibilityRole="alert" style={[styles.helper, { color: colors.destructive }]}>
          {error}
        </Text>
        <ActionButton label="إعادة المحاولة" icon="refresh-cw" secondary onPress={onRetry} />
      </View>
    );
  }
  if (!proposals.length) {
    return (
      <Text style={[styles.helper, { color: colors.mutedForeground }]}>
        لا توجد مقترحات تحديث لمنتجاتك. عند ورود بيانات جديدة لمنتج مطابق، ستظهر هنا لتقرر اعتمادها أو رفضها.
      </Text>
    );
  }
  return (
    <>
      {pendingProposalIds.length >= 2 ? (
        <View style={styles.section}><ActionButton
          label={
            bulkProgress
              ? `جارٍ تسجيل ${formatArabicNumber(bulkProgress.done)} من ${formatArabicNumber(bulkProgress.total)}…`
              : `اعتماد التحديثات المحمّلة (${formatArabicNumber(pendingProposalIds.length)})`
          }
          icon="check"
          compact
          disabled={pending}
          onPress={() => onAcceptAll(pendingProposalIds)}
        />
        <ActionButton label={`رفض التحديثات المحمّلة (${formatArabicNumber(pendingProposalIds.length)})`} icon="x" secondary compact disabled={pending} onPress={() => onRejectAll(pendingProposalIds)} />
        </View>
      ) : null}
      {[...proposals].sort((a, b) => Number(b.status === "proposed") - Number(a.status === "proposed")).map((proposal) => (
        <Panel key={proposal.id} style={styles.extractionCard}>
          <View style={styles.productHeading}>
            <Text style={[styles.productName, { color: colors.foreground }]}>
              {proposal.product?.name ?? "منتج محذوف"}
            </Text>
            <Text
              style={[
                styles.badge,
                {
                  color:
                    proposal.status === "proposed"
                      ? colors.primary
                      : colors.mutedForeground,
                  backgroundColor: colors.secondary,
                },
              ]}
            >
              {proposalStatusLabels[proposal.status]}
            </Text>
          </View>
          <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
            {formatArabicDateTime(proposal.createdAt) ?? "وقت غير محدد"}
            {proposal.decidedAt
              ? ` · بُتّ فيه ${formatArabicDateTime(proposal.decidedAt) ?? ""}`
              : ""}
          </Text>
          {Object.entries(proposal.diff).map(([field, change]) => (
            <ProductComparisonRow key={field} field={field} before={change.before} after={change.after} evidence={change.evidence} />
          ))}
          {proposal.status === "proposed" ? (
            <View style={styles.proposalActions}>
              <ActionButton
                label="اعتماد التحديث"
                icon="check"
                disabled={pending}
                onPress={() => Alert.alert(
                  "اعتماد تحديث المنتج؟",
                  "ستُطبّق القيم المقترحة على المنتج الحالي. هذا الإجراء لا ينشر المنتج على القنوات.",
                  [
                    { text: "إلغاء", style: "cancel" },
                    { text: "اعتماد التحديث", onPress: () => onDecide(proposal.id, "accepted") },
                  ],
                )}
              />
              <ActionButton
                label="رفض التحديث"
                icon="x"
                secondary
                disabled={pending}
                onPress={() => onDecide(proposal.id, "rejected")}
              />
            </View>
          ) : null}
        </Panel>
      ))}
    </>
  );
}

export function ProductRefreshNotice({ fetching, onRetry }: { fetching: boolean; onRetry: () => void }) {
  const colors = useColors();
  return (
    <Panel style={styles.section}>
      <Text accessibilityRole="alert" style={[styles.helper, { color: colors.warning }]}>
        تعذّر التحديث. تُعرض آخر بيانات تم تحميلها.
      </Text>
      <ActionButton label={fetching ? "جارٍ التحديث…" : "إعادة المحاولة"} icon="refresh-cw"
        secondary compact disabled={fetching} onPress={onRetry} />
    </Panel>
  );
}

export function ProductBulkApproveBar({
  count,
  pending,
  progress,
  onApprove,
}: {
  count: number;
  pending: boolean;
  progress: { done: number; total: number } | null;
  onApprove: () => void;
}) {
  const colors = useColors();
  return (
    <Panel
      style={[
        styles.bulkApproveBar,
        { backgroundColor: colors.accent, borderColor: colors.primary },
      ]}
    >
      <View style={styles.bulkApproveIcon}>
        <Icon name="check-circle" size={19} color={colors.primary} />
      </View>
      <View style={styles.bulkApproveCopy}>
        <Text
          accessibilityRole="status"
          style={[styles.bulkApproveTitle, { color: colors.foreground }]}
        >
          {pending && progress
            ? `جارٍ اعتماد ${formatArabicNumber(progress.done)} من ${formatArabicNumber(progress.total)}…`
            : `${formatArabicNumber(count)} جاهزة للاعتماد`}
        </Text>
        <Text style={[styles.helper, { color: colors.mutedForeground }]}>
          اسم وسعر موثّق وعملة وتوفر وصور مكتملة، وليست مكررة. تُحفظ كمسودات دون نشر.
        </Text>
      </View>
      <ActionButton
        label={pending ? "جارٍ الاعتماد…" : "اعتماد الجاهزة المحمّلة"}
        icon="check"
        compact
        disabled={pending}
        onPress={onApprove}
      />
    </Panel>
  );
}

export function ProductReviewSummaryCard({ suggestion, expanded, selected, showStatus = true, onToggleSelected, onToggleDetails }: {
  suggestion: ProductExtractionSuggestion;
  expanded: boolean;
  selected: boolean;
  showStatus?: boolean;
  onToggleSelected?: () => void;
  onToggleDetails: () => void;
}) {
  const colors = useColors();
  const summary = productReviewSummary(
    suggestion,
    suggestion.extractedData.priceLabel ?? null,
  );
  const allMedia = suggestion.sources.flatMap((source) => source.mediaPreviews);
  const uniqueMediaCount = new Set(allMedia.map((media) => media.id)).size;
  const thumbnail = suggestion.classification === "product"
    ? allMedia.find((media) => media.mediaType === "image")
    : undefined;
  const group = suggestion.sources.find((source) => source.groupName)?.groupName;
  const unnamedProduct = suggestion.classification === "product" && !suggestion.extractedData.name?.trim();
  const sourcePreview = unnamedProduct
    ? suggestion.sources.find((source) => source.text.trim())?.text.trim()
    : null;
  const additionalReasons = summary.decision
    ? Math.max(0, (suggestion.reviewReasons ?? []).filter((reason) => reason.blocking).length - 1)
    : 0;
  const mediaCountLabel =
    suggestion.classification === "product" && uniqueMediaCount > 1
      ? arabicCountPhrase(uniqueMediaCount, {
          one: "صورة واحدة",
          two: "صورتان",
          few: "صور",
          many: "صورة",
        })
      : null;
  /*
   * The row's triage facts, on the collapsed card. A queue of 285 rows is read
   * by scanning: who wrote it (a customer's message is a question, not a fact
   * about the product) and how old it is decide whether the row is opened at
   * all. Both lived only inside the expanded card before.
   */
  const senderMeta =
    suggestion.senderRole === "merchant"
      ? "من التاجر"
      : suggestion.senderRole === "customer"
        ? "من عميل"
        : null;
  const ageLabel = formatArabicRelativeTime(suggestion.createdAt);
  /*
   * The row's own verdict, before it is opened: three states, three next steps.
   * Without it the summary only listed what was missing, and a ready row looked
   * exactly like a blocked one until the merchant tapped it.
   */
  const readinessPill = REVIEW_READINESS_BADGES[reviewCardReadiness(suggestion)];
  // Priority, not order of discovery: an unknown sender can put photos on the
  // wrong product, a photo-only row is missing facts, a description is polish.
  const summaryNote: { text: string; tone: "warning" | "muted" } | null =
    suggestion.classification === "product"
      ? (suggestion.extractedData as { unknownSender?: boolean }).unknownSender
        ? {
            text: "المرسل غير معروف — تحقّق من الصور",
            tone: "warning",
          }
        : (suggestion.extractedData as { photoOnly?: boolean }).photoOnly
          ? {
              text: "منتج من الصور — أكمل الاسم والسعر",
              tone: "warning",
            }
          : !suggestion.extractedData.description?.trim()
            ? { text: "الوصف غير متوفر — أضفه من المحرّر", tone: "muted" }
            : null
      : null;
  // Read from the row, not from the sentence: the copy may be reworded, the
  // absence may not.
  const priceMissing =
    !suggestion.extractedData.price?.trim() &&
    (suggestion.extractedData.variants?.length ?? 0) <= 1;
  const headerMeta = [
    showStatus ? extractionStatusLabel(suggestion) : null,
    senderMeta,
    group,
    mediaCountLabel,
    ageLabel,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Panel style={styles.extractionCard}>
      <View style={styles.productHeading}>
        {thumbnail ? <ProductMediaThumbnail uri={thumbnail.url} label="صورة من الرسائل المصدر" compact /> : null}
        <View style={styles.productHeadingCopy}>
          <Text
            numberOfLines={2}
            style={[styles.productName, { color: colors.foreground }]}
          >
            {summary.title}
          </Text>
          {/*
            * One note, not three: a collapsed card that stacks a warning for the
            * description, another for the photos and a third for the sender is a
            * wall of text to a merchant scanning 285 rows. The highest-stakes
            * note wins, and the expanded card still carries all of them.
            */}
          {summaryNote ? (
            <Text
              /*
               * Two lines at most: a long sender warning used to push the price
               * and the decision below the fold of a card meant to be scanned,
               * not read.
               */
              numberOfLines={2}
              style={[
                styles.helper,
                {
                  color:
                    summaryNote.tone === "warning"
                      ? colors.warning
                      : colors.mutedForeground,
                },
              ]}
            >
              {summaryNote.text}
            </Text>
          ) : null}
          {headerMeta ? (
            <Text
              numberOfLines={2}
              style={[styles.reviewMeta, { color: colors.mutedForeground }]}
            >
              {headerMeta}
            </Text>
          ) : null}
          {readinessPill ? (
            <StatusPill
              label={readinessPill.label}
              tone={readinessPill.tone}
              style={styles.reviewReadinessPill}
            />
          ) : null}
        </View>
        {onToggleSelected ? (
          <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: selected }}
            accessibilityLabel={`تحديد ${summary.title}`} style={styles.reviewSummarySelect} onPress={onToggleSelected}>
            <View style={[styles.checkbox, { borderColor: selected ? colors.primary : colors.mutedForeground, backgroundColor: selected ? colors.primary : "transparent" }]}>
              {selected ? <Icon name="check" size={13} color={colors.primaryForeground} /> : null}
            </View>
          </Pressable>
        ) : null}
      </View>
      {sourcePreview ? (
        <Text numberOfLines={2} style={[styles.helper, { color: colors.mutedForeground }]}>
          من الرسالة: {sourcePreview}
        </Text>
      ) : unnamedProduct ? (
        <Text style={[styles.helper, { color: colors.mutedForeground }]}>
          {suggestion.sources.length === 0
            ? "الرسالة المصدر غير متاحة؛ أدخل اسم المنتج بعد التحقق."
            : thumbnail
              ? "لا يوجد نص في الرسائل المصدر؛ راجع الصورة وأدخل الاسم."
              : "لا يوجد نص في الرسائل المصدر؛ راجع المصدر وأدخل الاسم."}
        </Text>
      ) : null}
      {summary.price ? (
        /*
         * A missing price is an absence, not a fact: it used to be printed in the
         * same weight as «٢٥٠ ريال يمني», so a row without a price read as a row
         * with one until you actually read it.
         */
        <Text
          style={[
            priceMissing ? styles.description : styles.reviewPrice,
            {
              color: priceMissing ? colors.mutedForeground : colors.foreground,
            },
          ]}
        >
          {summary.price}
        </Text>
      ) : null}
      {summary.decision ? (
        <Text style={[styles.reviewDecision, { color: colors.foreground }]}>
          يحتاج قرارك: {summary.decision}
          {additionalReasons > 0 ? ` وهناك ${formatArabicNumber(additionalReasons)} من نقاط المراجعة الأخرى.` : ""}
        </Text>
      ) : null}
      {/*
        * The whole width of the card is the target, not a line of text: opening a
        * row used to require hitting a ~14pt link at the bottom of it.
        */}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${expanded ? "إخفاء تفاصيل" : summary.action} — ${summary.title}`}
        style={({ pressed }) => [
          styles.reviewCardFooter,
          { borderTopColor: colors.border },
          pressed ? { opacity: 0.6 } : null,
        ]}
        onPress={onToggleDetails}
      >
        <Text style={[styles.link, { color: colors.primary }]}>
          {expanded ? "إخفاء التفاصيل" : summary.action}
        </Text>
        <Icon
          name={expanded ? "chevron-up" : "chevron-down"}
          size={16}
          color={colors.primary}
        />
      </Pressable>
    </Panel>
  );
}

export function ProductExtractionCard({
  suggestion,
  product,
  actionPending: actionPendingProp,
  canWrite = true,
  selected,
  onToggleSelected,
  onCollapse,
  onQuickApprove,
  currencies = [],
  onCreateDraft,
  onSelectPriceOption,
  preferredPriceLabel,
  otherOffers,
  supplierPriceLabel,
  onPreferSupplierPrice,
  onPreferPriceLabel,
  onDismiss,
  onRestore,
  onProposeUpdate,
  onMergeIntoProduct,
  onReprocess,
  onSplitBundle,
  splitBundlePending = false,
  onReview,
  onEditProduct,
}: {
  suggestion: ProductExtractionSuggestion;
  product: CatalogProduct | null;
  actionPending: boolean;
  /**
   * Whether this member may act on the queue at all. A viewer sees the same
   * cards with the same reasons; the controls are disabled rather than answering
   * 403 after a tap.
   */
  canWrite?: boolean;
  selected: boolean;
  onToggleSelected?: () => void;
  onCollapse?: () => void;
  /** Creates the draft, carrying whatever the merchant answered on the card. */
  onQuickApprove?: (answers?: ExtractionQuickAnswers) => void;
  /** The currencies the server can write a price in, for the currency question. */
  currencies?: ReadonlyArray<{ code: string; label: string }>;
  onCreateDraft: (answers?: ExtractionQuickAnswers) => void;
  preferredPriceLabel?: string;
  otherOffers?: readonly string[];
  supplierPriceLabel?: string;
  onPreferSupplierPrice?: (label: string) => void;
  onPreferPriceLabel?: (label: string) => void;
  onSelectPriceOption?: (price: string, currency: string | null) => void;
  onDismiss: () => void;
  onRestore: () => void;
  onProposeUpdate: (productId?: string) => void;
  /** One-tap fill-only merge into the matched product (strict plan Phase 5). */
  onMergeIntoProduct?: (productId: string) => void;
  onReprocess: () => void;
  /**
   * Detach the given photos from the accepted bundle behind this reading.
   * The server re-extracts both halves; the card only collects the choice.
   */
  onSplitBundle?: (detachedMessageIds: string[]) => void;
  splitBundlePending?: boolean;
  onReview: (field: ProductExtractionReviewInputField, correct: boolean) => void;
  onEditProduct: (product: CatalogProduct) => void;
}) {
  const colors = useColors();
  /*
   * Every mutating control in this card already gates on `actionPending`, so a
   * read-only member goes through the same switch instead of twelve buttons each
   * deciding for itself — which is how a viewer used to get live buttons whose
   * only outcome was a 403.
   */
  const actionPending = actionPendingProp || !canWrite;
  const [openEvidenceField, setOpenEvidenceField] = useState<ProductExtractionReviewInputField | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(
    suggestion.classification === "not_product",
  );
  const [factsExpanded, setFactsExpanded] = useState(false);
  /*
   * Which price label to show first is a preference for the *next* card, not a
   * decision on this one. It used to sit, open, inside the price box: two long
   * sentences of 44pt each, above the very rows the merchant came to choose.
   */
  const [pricePreferenceOpen, setPricePreferenceOpen] = useState(false);
  const [originalTextOpen, setOriginalTextOpen] = useState(false);
  // The answers the merchant gives on this card. Nothing is pre-selected: a
  // currency the country guessed is a question, not an answer.
  const [answers, setAnswers] = useState<{
    currency?: string;
    availability?: string;
    variant?: string;
    price?: string;
  }>({});
  /*
   * The price box starts from the number the message already had. Rewriting a
   * number is easier than retyping it, and the merchant still has to press
   * «تأكيد السعر»: a prefilled value that counted as an answer would make the
   * one-tap save approve a price nobody looked at.
   */
  const [priceDraft, setPriceDraft] = useState(
    suggestion.extractedData.price ?? "",
  );
  const [priceError, setPriceError] = useState("");
  const [expandedSourceIds, setExpandedSourceIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [detachedBundleIds, setDetachedBundleIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const extractedAvailabilityLabel =
    suggestion.extractedData.availability === "in_stock"
      ? "متوفر"
      : suggestion.extractedData.availability === "out_of_stock"
        ? "غير متوفر"
        : suggestion.extractedData.availability === "preorder"
          ? "طلب مسبق"
          : null;
  // One price format, written by the server: the same string the catalog card
  // and the published text show.
  const formattedPrice = suggestion.extractedData.priceLabel ?? null;
  const priceHint = missingPriceHint(suggestion.extractedData);
  const variants = productExtractionVariants(suggestion.extractedData);
  const hasSizes = variants.length > 1;
  // Why this row is waiting, in the server's words. A blocking reason is an
  // answer only the merchant has; the rest is worth a look.
  const reviewReasons = suggestion.reviewReasons ?? [];
  const blockingReasons = reviewReasons.filter((reason) => reason.blocking);
  const advisoryReasons = reviewReasons.filter((reason) => !reason.blocking);
  const visionLine = productExtractionVisionLine(
    suggestion.extractedData.vision_images,
  );
  const approval = cardApprovalState(suggestion, answers);
  const selectedVariant = variants.find(
    (variant) => variant.label === answers.variant,
  );
  const canAskQuestions =
    suggestion.classification === "product" &&
    suggestion.status === "review" &&
    (approval.needsVariant ||
      approval.needsCurrency ||
      approval.needsAvailability ||
      approval.needsPrice);
  /**
   * Reads the typed price, keeping the digits the merchant meant.
   *
   * Arabic-Indic digits, thousands separators and the currency word that often
   * travels with the number all arrive from WhatsApp text; the product table
   * wants one decimal string. Rejecting is better than silently saving "٢٥٠
   * ريال" as a price the catalog cannot parse.
   */
  const confirmPrice = () => {
    const normalized = normalizeArabicDigits(priceDraft)
      .replace(/[\u066B]/g, ".")
      .replace(/[\u066C,\s]/g, "")
      .replace(/[^\d.]/g, "");
    const valid = /^\d+(\.\d{1,2})?$/.test(normalized) && Number(normalized) > 0;
    if (!valid) {
      setPriceError("اكتب السعر بالأرقام فقط، مثل 250 أو 129.50");
      return;
    }
    setPriceError("");
    setAnswers((current) => ({ ...current, price: normalized }));
  };
  /**
   * What the merchant answered, in the shape both buttons accept. One function
   * so a new question cannot be answered on the approve button and forgotten on
   * «حفظ كل الأحجام» — which is exactly how a chosen currency used to be lost
   * when saving every size.
   */
  const answerPayload = (extra?: {
    variants?: string[];
  }): ExtractionQuickAnswers => ({
    ...(extra?.variants
      ? { variants: extra.variants }
      : hasSizes && answers.variant
        ? { variants: [answers.variant] }
        : {}),
    ...(answers.price ? { price: answers.price } : {}),
    ...(answers.currency ? { currency: answers.currency } : {}),
    ...(answers.availability
      ? {
          availability:
            answers.availability as ExtractionQuickAnswers["availability"],
        }
      : {}),
  });
  const originalName =
    suggestion.extractedData.originalName &&
    suggestion.extractedData.originalName !== suggestion.extractedData.name
      ? suggestion.extractedData.originalName
      : null;
  const originalDescription =
    suggestion.extractedData.originalDescription &&
    suggestion.extractedData.originalDescription !==
      suggestion.extractedData.description
      ? suggestion.extractedData.originalDescription
      : null;
  const fields: Array<
    [string, string, ProductExtractionReviewInputField | null]
  > = [
    ["الاسم", suggestion.extractedData.name ?? "غير مستخرج", "name"],
    [
      "الوصف",
      suggestion.extractedData.description ?? "غير مستخرج",
      "description",
    ],
    ["السعر", formattedPrice ?? "غير مستخرج", "price"],
    ["التوفر", extractedAvailabilityLabel ?? "غير مستخرج", "availability"],
    ["رقم المنتج", suggestion.extractedData.sku ?? "غير مستخرج", "sku"],
  ];
  const senderLabel =
    suggestion.senderRole === "merchant"
      ? "رسالة من التاجر"
      : suggestion.senderRole === "customer"
        ? "إشارة من عميل"
        : null;
  const statusLabel = extractionStatusLabel(suggestion);
  const evidenceSpans = productExtractionEvidenceSpans(suggestion);
  const confidenceReasons = productExtractionConfidenceReasons(suggestion);
  const factLines = productExtractionFactLines(suggestion.extractedData);
  const visibleFactLines = factsExpanded ? factLines : factLines.slice(0, 4);
  const priceOptions = (
    suggestion.extractedData as {
      priceOptions?: Array<{
        price: string;
        raw: string;
        currencyEvidence?: string | null;
        currency?: string | null;
        label?: string;
        sourceLine?: number;
        origin?: "message" | "image";
        context: string;
        preferred?: boolean;
      }>;
    }
  ).priceOptions;
  const attributedMediaIds = suggestion.extractedData.vision_media_ids;
  const showImageAttribution = Array.isArray(attributedMediaIds) && (suggestion.extractedData.vision_images?.used ?? 0) > 0;
  const seenMediaIds = new Set<string>();
  const combinedMedia = suggestion.sources
    .flatMap((source) => source.mediaPreviews)
    .filter((media) => {
      if (seenMediaIds.has(media.id)) return false;
      seenMediaIds.add(media.id);
      return true;
    });
  const textSources = suggestion.sources.filter(
    (source) => source.text.trim().length > 0,
  );
  // The accepted bundle's photo-bearing members on this card, in bundle
  // order. Only these can be detached: the overrides require stored media.
  const bundleMemberSources = (suggestion.bundleMemberIds ?? [])
    .map((messageId) =>
      suggestion.sources.find((source) => source.id === messageId),
    )
    .filter(
      (source): source is NonNullable<typeof source> =>
        Boolean(source) && (source?.mediaPreviews.length ?? 0) > 0,
    );
  const canSplitBundle =
    Boolean(onSplitBundle) &&
    Boolean(suggestion.bundleId) &&
    suggestion.classification === "product" &&
    suggestion.status === "review" &&
    bundleMemberSources.length > 1;
  const toggleBundleMember = (messageId: string) =>
    setDetachedBundleIds((current) => {
      const next = new Set(current);
      if (next.has(messageId)) next.delete(messageId);
      else next.add(messageId);
      return next;
    });
  const primaryGroupName = suggestion.sources.find((s) => s.groupName)?.groupName ?? null;
  const matchCandidates = (suggestion.matchCandidates ?? []).filter(
    (candidate) => candidate.productId !== "unmatched" && candidate.product,
  );
  const supplierOffers = suggestion.supplierOffers ?? [];
  const supplierDisplayName =
    suggestion.supplier?.displayName ??
    supplierOffers.find((offer) => offer.supplier?.displayName)?.supplier
      ?.displayName ??
    null;
  const headerMeta = [
    senderLabel,
    primaryGroupName,
    combinedMedia.length > 0
      ? arabicCountPhrase(combinedMedia.length, {
          one: "صورة واحدة",
          two: "صورتان",
          few: "صور",
          many: "صورة",
        })
      : null,
    suggestion.version > 1 ? `النسخة ${formatArabicNumber(suggestion.version)}` : null,
  ].filter(Boolean).join(" · ");
  return (
    <Panel style={styles.extractionCard}>
      {/* Zone 1: Clean Header & Media First */}
      <View style={styles.productHeading}>
        {onToggleSelected ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={`تحديد اقتراح ${suggestion.extractedData.name ?? "بدون اسم"}`}
            accessibilityState={{ checked: selected }}
            hitSlop={8}
            onPress={onToggleSelected}
            style={styles.cardSelect}
          >
            <Icon
              name={selected ? "check-circle" : "plus"}
              size={20}
              color={selected ? colors.primary : colors.mutedForeground}
            />
          </Pressable>
        ) : null}
        <View style={styles.productHeadingCopy}>
          <Text style={[styles.productName, { color: colors.foreground }]}>
            {suggestion.classification === "not_product"
              ? "لم يُستخرج منتج من الرسالة"
              : (suggestion.extractedData.name ?? "اقتراح بدون اسم واضح")}
          </Text>
          {suggestion.classification === "product" && !suggestion.extractedData.description?.trim() ? (
            <Text style={[styles.helper, { color: colors.mutedForeground }]}>الوصف غير متوفر — أضفه من المحرّر</Text>
          ) : null}
          {(suggestion.extractedData as { photoOnly?: boolean }).photoOnly ? (
            <Text style={[styles.helper, { color: colors.warning }]}>منتج من الصور — أكمل الاسم والسعر</Text>
          ) : null}
          {(suggestion.extractedData as { unknownSender?: boolean }).unknownSender ? (
            <Text style={[styles.helper, { color: colors.warning }]}>المرسل غير معروف — تحقّق من الصور</Text>
          ) : null}
          {headerMeta ? (
            <Text style={[styles.helper, { color: colors.mutedForeground }]}>
              {headerMeta}
            </Text>
          ) : null}
        </View>
        <Text
          style={[
            styles.badge,
            {
              color:
                suggestion.status === "possible_duplicate"
                  ? colors.destructive
                  : colors.primary,
              backgroundColor: colors.secondary,
            },
          ]}
        >
          {statusLabel}
        </Text>
        {onCollapse ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إخفاء تفاصيل الاقتراح"
            hitSlop={10}
            onPress={onCollapse}
            style={styles.reviewSummarySelect}
          >
            <Icon name="chevron-up" size={18} color={colors.mutedForeground} />
          </Pressable>
        ) : null}
      </View>

      {visionLine ? (
        <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
          {visionLine}
        </Text>
      ) : null}

      {combinedMedia.length > 0 && suggestion.status === "review" ? (
        <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
          تُرفق الصور المحفوظة تلقائياً عند إنشاء المسودة، ويمكنك تعديلها أو حذفها من محرر المنتج.
        </Text>
      ) : null}

      {combinedMedia.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.galleryScrollContent}
          accessibilityLabel={`وسائط العرض، ${combinedMedia.length} عنصر`}
        >
          {combinedMedia.map((media) =>
            media.mediaType === "image" ? (
              <View key={media.id}>
                <ProductMediaThumbnail
                  uri={media.url}
                  label={showImageAttribution
                    ? attributedMediaIds.includes(media.id) ? "صورة نسبها النموذج للاقتراح" : "صورة لم ينسبها النموذج للاقتراح"
                    : "معاينة وسيط الرسالة"}
                />
                {showImageAttribution ? (
                  <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
                    {attributedMediaIds.includes(media.id) ? "نسبها النموذج" : "لم ينسبها النموذج"}
                  </Text>
                ) : null}
              </View>
            ) : (
              <View
                key={media.id}
                style={[
                  styles.productMediaThumbnail,
                  styles.productVideoPlaceholder,
                  { backgroundColor: colors.accent },
                ]}
              >
                <Icon name="play" size={22} color={colors.primary} />
              </View>
            ),
          )}
        </ScrollView>
      ) : null}

      {canSplitBundle ? (
        <View
          style={[
            styles.calloutBanner,
            { backgroundColor: colors.accent, borderColor: colors.border },
          ]}
          accessibilityLabel="فصل الصور المختلطة"
        >
          <View style={{ flex: 1, gap: 8 }}>
            <Text
              style={[styles.compactBannerText, { color: colors.foreground }]}
            >
              تبدو بعض الصور من منتج آخر؟ حدّد الصور التي لا تنتمي لهذا المنتج
              ثم افصلها — سيُعاد استخراج كل جزء على حدة.
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.galleryScrollContent}
            >
              {bundleMemberSources.map((source) => {
                const detached = detachedBundleIds.has(source.id);
                const preview = source.mediaPreviews[0];
                return (
                  <Pressable
                    key={source.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: detached }}
                    accessibilityLabel={
                      detached
                        ? "صورة محددة للفصل"
                        : "صورة ستبقى مع هذا المنتج"
                    }
                    onPress={() => toggleBundleMember(source.id)}
                    style={{ opacity: detached ? 0.45 : 1, gap: 4 }}
                  >
                    <ProductMediaThumbnail
                      uri={preview.url}
                      label={
                        detached
                          ? "صورة محددة للفصل عن هذا المنتج"
                          : "صورة ضمن هذا المنتج"
                      }
                    />
                    <Text
                      style={[
                        styles.evidence,
                        {
                          color: detached
                            ? colors.warning
                            : colors.mutedForeground,
                        },
                      ]}
                    >
                      {detached ? "ستُفصل" : "ضمن المنتج"}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                disabled:
                  detachedBundleIds.size === 0 ||
                  detachedBundleIds.size >= bundleMemberSources.length ||
                  splitBundlePending,
              }}
              disabled={
                detachedBundleIds.size === 0 ||
                detachedBundleIds.size >= bundleMemberSources.length ||
                splitBundlePending ||
                actionPending
              }
              onPress={() =>
                onSplitBundle?.([...detachedBundleIds])
              }
              style={{ opacity:
                detachedBundleIds.size === 0 ||
                detachedBundleIds.size >= bundleMemberSources.length ||
                splitBundlePending
                  ? 0.5
                  : 1 }}
            >
              <Text style={[styles.link, { color: colors.primary }]}>
                {splitBundlePending
                  ? "جارٍ الفصل…"
                  : `فصل الصور المحددة${detachedBundleIds.size > 0 ? ` (${detachedBundleIds.size})` : ""}`}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {!canWrite ? (
        <Text
          accessibilityRole="status"
          style={[styles.helper, { color: colors.mutedForeground }]}
        >
          العرض فقط — الاعتماد والتعديل متاحان لمالك مساحة العمل والمشرفين.
        </Text>
      ) : null}

      {blockingReasons.length ? (
        <View
          style={[
            styles.calloutBanner,
            { backgroundColor: colors.accent, borderColor: colors.border },
          ]}
          accessibilityLabel="ما يحتاج قرارك"
        >
          <Icon name="info" size={15} color={colors.warning} />
          <View style={{ flex: 1, gap: 2 }}>
            {blockingReasons.map((reason) => (
              <Text
                key={reason.code}
                style={[styles.compactBannerText, { color: colors.foreground }]}
              >
                {reason.message}
              </Text>
            ))}
          </View>
        </View>
      ) : null}
      {advisoryReasons.length ? (
        <View style={styles.confidenceReasons}>
          {advisoryReasons.map((reason) => (
            <Text
              key={reason.code}
              style={[styles.evidence, { color: colors.mutedForeground }]}
            >
              • {reason.message}
            </Text>
          ))}
        </View>
      ) : null}

      {/* Zone 2: Clean Product Summary (No Debug/Rating Noise) */}
      {suggestion.classification === "product" ? (
        <View
          style={[
            styles.cardSummaryBox,
            { backgroundColor: colors.secondary, borderColor: colors.border },
          ]}
        >
          <View style={styles.cardSummaryRow}>
            <Text style={[styles.cardSummaryLabel, { color: colors.mutedForeground }]}>
              السعر
            </Text>
            <Text style={[styles.cardSummaryValue, { color: colors.foreground }]}>
              {hasSizes
                ? "لكل حجم سعره"
                : formattedPrice
                  ? `${formattedPrice}${suggestion.extractedData.currency?.trim() ? "" : " (العملة غير محددة)"}`
                  : "غير مستخرج"}
            </Text>
          </View>
          {originalName ? (
            <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
              العنوان في الرسالة: {originalName}
            </Text>
          ) : null}
          {extractedAvailabilityLabel ? (
            <View style={styles.cardSummaryRow}>
              <Text style={[styles.cardSummaryLabel, { color: colors.mutedForeground }]}>
                التوفر
              </Text>
              <Text style={[styles.cardSummaryValue, { color: colors.foreground }]}>
                {extractedAvailabilityLabel}
              </Text>
            </View>
          ) : null}
          {suggestion.extractedData.sku ? (
            <View style={styles.cardSummaryRow}>
              <Text style={[styles.cardSummaryLabel, { color: colors.mutedForeground }]}>
                الرمز
              </Text>
              <Text style={[styles.cardSummaryValue, { color: colors.foreground }]}>
                {suggestion.extractedData.sku}
              </Text>
            </View>
          ) : null}
          {suggestion.extractedData.description ? (
            <View style={styles.cardDescriptionBlock}>
              <Text
                numberOfLines={originalTextOpen ? undefined : 4}
                style={[styles.description, { color: colors.foreground }]}
              >
                {originalTextOpen && originalDescription
                  ? originalDescription
                  : suggestion.extractedData.description}
              </Text>
              {originalDescription ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: originalTextOpen }}
                  hitSlop={8}
                  onPress={() => setOriginalTextOpen((open) => !open)}
                >
                  <Text
                    style={[
                      styles.sourceMessageToggle,
                      { color: colors.accentForeground },
                    ]}
                  >
                    {originalTextOpen
                      ? "عرض الوصف المختصر"
                      : "عرض نص الإعلان الأصلي"}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}

      {otherOffers?.length ? (
        <View style={[styles.priceOptionsBox,{backgroundColor:colors.accent,borderColor:colors.border}]}>
          <Text style={[styles.helper,{color:colors.foreground}]}>عروض محتملة بالاسم والرمز نفسيهما · مصادر مستقلة</Text>
          {otherOffers.map((offer,index) => <Text key={index} style={[styles.helper,{color:colors.foreground}]}>{offer}</Text>)}
        </View>
      ) : null}
      {suggestion.category || supplierDisplayName || matchCandidates.length || supplierOffers.length ? (
        <View style={[styles.priceOptionsBox,{backgroundColor:colors.accent,borderColor:colors.border}]} accessibilityLabel="بيانات المطابقة والمورد">
          <Text style={[styles.helper,{color:colors.foreground,fontWeight:"700"}]}>بيانات المطابقة والمورد</Text>
          {suggestion.category ? <Text style={[styles.helper,{color:colors.foreground}]}>التصنيف: {suggestion.category}</Text> : null}
          {supplierDisplayName ? <Text style={[styles.helper,{color:colors.foreground}]}>المورد: {supplierDisplayName}</Text> : null}
          {matchCandidates.map((candidate) => {
            const score = Number(candidate.score);
            const signalLabels = (candidate.signals ?? []).map((signal) => MATCH_SIGNAL_LABELS[signal] ?? signal);
            return (
              <Text key={candidate.id} style={[styles.helper,{color:colors.foreground}]}>
                مرشح: {candidate.product?.name ?? candidate.productId}{Number.isFinite(score) ? ` · تطابق ${formatArabicNumber(Math.round(score * 100))}%` : ""}{signalLabels.length ? ` · ${signalLabels.join("، ")}` : ""}
              </Text>
            );
          })}
          {supplierOffers.map((offer) => {
            const priceText = offer.price
              ? `${formatArabicNumber(Number(offer.price))}${offer.currency ? ` ${offer.currency}` : ""}`
              : offer.rawPriceText;
            const parts = [
              offer.supplier?.displayName,
              offer.label,
              priceText,
              SUPPLIER_OFFER_STATUS_LABELS[offer.effectiveStatus] ?? offer.effectiveStatus,
            ].filter(Boolean);
            return <Text key={offer.id} style={[styles.helper,{color:colors.foreground}]}>عرض مورّد: {parts.join(" · ")}</Text>;
          })}
        </View>
      ) : null}
      {canAskQuestions ? (
        <View
          style={[
            styles.priceOptionsBox,
            { backgroundColor: colors.accent, borderColor: colors.border },
          ]}
          accessibilityLabel="أسئلة قبل الحفظ"
        >
          <Text style={[styles.helper, { color: colors.warning, fontWeight: "700" }]}>
            أكمل هذه البيانات قبل الحفظ:
          </Text>
          {approval.needsPrice ? (
            <View style={{ gap: 6 }}>
              <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
                {suggestion.extractedData.price
                  ? "السعر المستخرج — أكّده أو صحّحه"
                  : "السعر غير مستخرج — اكتبه"}
              </Text>
              {answers.price ? (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <View
                    style={[
                      styles.priceOptionBadge,
                      { backgroundColor: colors.accent },
                    ]}
                  >
                    <Text
                      style={[
                        styles.priceOptionBadgeText,
                        { color: colors.accentForeground },
                      ]}
                    >
                      {formatArabicCurrency(
                        answers.price,
                        answers.currency ??
                          suggestion.extractedData.currency ??
                          null,
                      ) ?? answers.price}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="تغيير السعر المعتمد"
                    hitSlop={8}
                    onPress={() =>
                      setAnswers((current) => ({
                        ...current,
                        price: undefined,
                      }))
                    }
                  >
                    <Text style={[styles.link, { color: colors.primary }]}>
                      تغيير السعر
                    </Text>
                  </Pressable>
                </View>
              ) : (
                <>
                  <CairoTextInput
                    accessibilityLabel="سعر المنتج"
                    value={priceDraft}
                    onChangeText={(text) => {
                      setPriceDraft(text);
                      if (priceError) setPriceError("");
                    }}
                    placeholder="مثال: 250"
                    keyboardType="decimal-pad"
                    returnKeyType="done"
                    onSubmitEditing={confirmPrice}
                    placeholderTextColor={colors.mutedForeground}
                    style={[
                      styles.reviewChoice,
                      {
                        color: colors.foreground,
                        backgroundColor: colors.card,
                        borderColor: priceError
                          ? colors.destructive
                          : colors.controlBorder,
                      },
                    ]}
                  />
                  {priceError ? (
                    <Text
                      accessibilityRole="alert"
                      style={[styles.helper, { color: colors.destructive }]}
                    >
                      {priceError}
                    </Text>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    onPress={confirmPrice}
                    style={({ pressed }) => [
                      { opacity: pressed ? 0.7 : 1, alignSelf: "flex-start" },
                    ]}
                  >
                    <Text style={[styles.link, { color: colors.primary }]}>
                      تأكيد السعر
                    </Text>
                  </Pressable>
                </>
              )}
            </View>
          ) : null}
          {approval.needsVariant ? (
            <View style={{ gap: 6 }}>
              <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
                الحجم — لكل حجم سعره
              </Text>
              <View style={styles.reviewToolsRow}>
                {variants.map((variant) => {
                  const selected = answers.variant === variant.label;
                  return (
                    <Pressable
                      key={variant.label}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`الحجم ${variant.label} بسعر ${variant.priceLabel ?? variant.price}`}
                      onPress={() =>
                        setAnswers((current) => ({
                          ...current,
                          variant: selected ? undefined : variant.label,
                        }))
                      }
                      style={[
                        styles.reviewChoice,
                        {
                          backgroundColor: selected ? colors.primary : colors.secondary,
                          borderColor: colors.controlBorder,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: selected ? colors.primaryForeground : colors.foreground,
                          fontSize: 12,
                        }}
                      >
                        {variant.label} · {variant.priceLabel ?? variant.price}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {selectedVariant?.quote ? (
                <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
                  «{selectedVariant.quote}»
                </Text>
              ) : null}
            </View>
          ) : null}
          {approval.needsCurrency ? (
            <View style={{ gap: 6 }}>
              <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
                العملة
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8 }}
              >
                {currencies.map((currency) => {
                  const selected = answers.currency === currency.code;
                  return (
                    <Pressable
                      key={currency.code}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`العملة ${currency.label}`}
                      onPress={() =>
                        setAnswers((current) => ({
                          ...current,
                          currency: selected ? undefined : currency.code,
                        }))
                      }
                      style={[
                        styles.reviewChoice,
                        {
                          backgroundColor: selected ? colors.primary : colors.secondary,
                          borderColor: colors.controlBorder,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: selected ? colors.primaryForeground : colors.foreground,
                          fontSize: 12,
                        }}
                      >
                        {currency.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}
          {approval.needsAvailability ? (
            <View style={{ gap: 6 }}>
              <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
                التوفر
              </Text>
              <View style={styles.reviewToolsRow}>
                {AVAILABILITY_CHOICES.map(([value, label]) => {
                  const selected = answers.availability === value;
                  return (
                    <Pressable
                      key={value}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`التوفر: ${label}`}
                      onPress={() =>
                        setAnswers((current) => ({
                          ...current,
                          availability: selected ? undefined : value,
                        }))
                      }
                      style={[
                        styles.reviewChoice,
                        {
                          backgroundColor: selected ? colors.primary : colors.secondary,
                          borderColor: colors.controlBorder,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: selected ? colors.primaryForeground : colors.foreground,
                          fontSize: 12,
                        }}
                      >
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      {suggestion.classification === "product" &&
      priceOptions &&
      priceOptions.length > 1 &&
      onSelectPriceOption &&
      (suggestion.status === "review" ||
        suggestion.status === "possible_duplicate") ? (
        <View
          style={[
            styles.priceOptionsBox,
            { backgroundColor: colors.accent, borderColor: colors.border },
          ]}
          accessibilityLabel="الأسعار المذكورة في الرسالة"
        >
          <Text style={[styles.helper, { color: colors.warning, fontWeight: "700" }]}>
            ذُكر أكثر من سعر — اختر السعر المعتمد:
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: pricePreferenceOpen }}
            style={styles.pricePreferenceToggle}
            onPress={() => setPricePreferenceOpen((open) => !open)}
          >
            {/* Text then chevron: every other disclosure in this screen ends
                with the chevron at the trailing edge, so the eye can find it. */}
            <Text style={[styles.link, { color: colors.accentForeground }]}>
              {pricePreferenceOpen ? "إخفاء ترتيب عرض الأسعار" : "ترتيب عرض الأسعار"}
            </Text>
            <Icon
              name={pricePreferenceOpen ? "chevron-up" : "chevron-down"}
              size={14}
              color={colors.accentForeground}
            />
          </Pressable>
          {pricePreferenceOpen ? (
          <View style={styles.pricePreferenceRow}>
          {[...new Set(priceOptions.map(o => o.label))].map(label => {
            // Which labels earn the link is a rule, not a regex in a render.
            if (!label || !isPreferenceWorthyPriceLabel(label)) return null;
            return ([
              ["في المتجر", preferredPriceLabel, onPreferPriceLabel],
              ["عند المورّد", supplierPriceLabel, onPreferSupplierPrice],
            ] as const).map(([scope, preference, setPreference]) => {
              if (!setPreference) return null;
              const selected = preference === label;
              return (
                <Pressable key={`${scope}:${label}`} accessibilityRole="button" accessibilityState={{ selected }}
                  style={[
                    styles.pricePreferenceChip,
                    {
                      backgroundColor: colors.card,
                      borderColor: selected ? colors.primary : colors.controlBorder,
                    },
                  ]}
                  onPress={() => setPreference(selected ? "" : label)}>
                  <Text numberOfLines={1} style={[styles.pricePreferenceChipText, { color: colors.accentForeground }]}>
                    {/*
                      * No «مؤقتًا»: the store-level choice is kept on the
                      * device now, and the supplier-level one already travels
                      * with the supplier.
                      *
                      * `accentForeground`, not `primary`: these chips sit on
                      * the accent surface, where primary measures 4.26:1.
                      */}
                    {selected ? `إلغاء تفضيل «${label}»` : `تفضيل «${label}» ${scope}`}
                  </Text>
                </Pressable>
              );
            });
          })}
          </View>
          ) : null}
          {[...priceOptions].sort((a, b) =>
            (supplierPriceLabel ? Number(b.label === supplierPriceLabel) - Number(a.label === supplierPriceLabel) : 0) ||
            (preferredPriceLabel ? Number(b.label === preferredPriceLabel) - Number(a.label === preferredPriceLabel) : 0) ||
            Number(Boolean(b.preferred)) - Number(Boolean(a.preferred))
          ).map((option, index) => {
            const formattedOptionPrice = Number.isFinite(Number(option.price))
              ? formatArabicNumber(Number(option.price))
              : option.price;
            /*
             * One way to write an amount. The row used to mix Arabic-Indic
             * digits with a raw ISO code («٢٥٠ SAR») while the summary box above
             * it said «٢٥٠ ريال سعودي» — two formats for the same number on one
             * card.
             */
            const optionAmount = option.currency
              ? (formatArabicCurrency(option.price, option.currency) ??
                `${formattedOptionPrice} ${option.currency}`)
              : `${formattedOptionPrice} · تحقق من العملة`;
            return (
              <Pressable
                key={`${option.price}-${index}`}
                accessibilityRole="button"
                accessibilityLabel={`اختيار ${option.label ?? "السعر"} ${optionAmount}${option.preferred ? " (الأرجح)" : ""}`}
                disabled={actionPending}
                onPress={() => onSelectPriceOption(option.price, option.currency ?? null)}
                style={[
                  styles.priceOptionRow,
                  /*
                   * `primary`, not `controlBorder`: this row sits on the accent
                   * surface, where controlBorder measures 2.92:1 — under the 3:1
                   * a boundary needs. primary on accent is 4.26:1, and it matches
                   * the «اختيار» badge: the row and its label say the same thing.
                   */
                  { backgroundColor: colors.card, borderColor: colors.primary },
                  actionPending ? { opacity: 0.5 } : null,
                ]}
              >
                <View style={styles.priceOptionCopy}>
                  <Text style={[styles.priceOptionAmount, { color: colors.foreground }]}>
                    {option.label ? `${option.label} · ` : ""}
                    {optionAmount}
                    {option.preferred ? " · الأرجح" : ""}
                  </Text>
                  {option.context ? (
                    <Text
                      numberOfLines={2}
                      style={[styles.evidence, { color: colors.mutedForeground }]}
                    >
                      {option.origin === "image" ? "قراءة الصورة · " : option.origin === "message" ? "الرسالة · " : ""}
                      {option.sourceLine ? `سطر ${formatArabicNumber(option.sourceLine)}: ` : ""}{option.context}
                    </Text>
                  ) : null}
                </View>
                {/*
                  * Outlined, not filled: a solid primary pill on every row
                  * competed with the one filled action that matters —
                  * «اعتماد» at the bottom of the card.
                  */}
                <View
                  style={[
                    styles.priceOptionBadge,
                    { borderColor: colors.primary, backgroundColor: colors.card },
                  ]}
                >
                  <Text style={[styles.priceOptionBadgeText, { color: colors.primary }]}>
                    اختيار
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {factLines.length ? (
        <View
          style={styles.confidenceReasons}
          accessibilityLabel="حقائق مذكورة في الرسالة"
        >
          {visibleFactLines.map((line) => (
            <Text
              key={line.key}
              style={[
                styles.evidence,
                {
                  color: line.verified
                    ? colors.mutedForeground
                    : colors.warning,
                },
              ]}
            >
              • {line.text}
            </Text>
          ))}
          {factLines.length > 4 ? (
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => setFactsExpanded((open) => !open)}
            >
              <Text style={[styles.sourceMessageToggle, { color: colors.primary }]}>
                {factsExpanded
                  ? "عرض أقل"
                  : `عرض جميع التفاصيل (${formatArabicNumber(factLines.length)})`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {suggestion.status === "possible_duplicate" ? (
        <View style={[styles.sourceMessage, { borderTopColor: colors.border }]}>
          <Text style={[styles.description, { color: colors.warning }]}>
            منتج مشابه موجود في الكتالوج:
          </Text>
          {suggestion.possibleDuplicateProducts?.length ? (
            suggestion.possibleDuplicateProducts.map((duplicate) => {
              const differences = extractedProductDifferences(duplicate, suggestion.extractedData);
              return (
                <View key={duplicate.id} style={[styles.matchComparison, { borderColor: colors.border }]}>
                  <Text style={[styles.productName, { color: colors.foreground }]}>{duplicate.name}</Text>
                  {differences.length ? differences.map(({ field, before, after }) => (
                    <ProductComparisonRow key={field} field={field} before={before} after={after} />
                  )) : (
                    <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                      لا توجد فروق في الحقول المتاحة للمقارنة.
                    </Text>
                  )}
                  <ActionButton label="تحديث هذا المنتج" icon="refresh-cw" secondary compact
                    disabled={actionPending} onPress={() => onProposeUpdate(duplicate.id)} />
                  {onMergeIntoProduct ? (
                    <ActionButton label="دمج في هذا المنتج" icon="git-merge" secondary compact
                      disabled={actionPending} onPress={() => onMergeIntoProduct(duplicate.id)} />
                  ) : null}
                </View>
              );
            })
          ) : (
            <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
              راجع قائمة المنتجات قبل إنشاء منتج جديد.
            </Text>
          )}
        </View>
      ) : null}

      {/* Zone 3: Clear Primary CTA + Compact Secondary Row */}
      {suggestion.status === "dismissed" ? (
        <ActionButton label="إعادة إلى المراجعة" icon="refresh-cw" disabled={actionPending} onPress={onRestore} />
      ) : product ? (
        <ActionButton
          label="راجع المسودة في المحرّر"
          icon="edit-3"
          onPress={() => onEditProduct(product)}
        />
      ) : suggestion.status === "draft_created" ? (
        <Text style={[styles.helper, { color: colors.primary }]}>
          أُنشئت مسودة المنتج وستظهر في قائمة المنتجات.
        </Text>
      ) : null}

      {suggestion.classification === "product" &&
      (suggestion.status === "review" ||
        suggestion.status === "possible_duplicate") ? (
        onQuickApprove && approval.canApprove ? (
          <View style={styles.section}>
            {/* A draft, not a published product: activation is a separate,
                deliberate step and the label says what this tap does. */}
            <ActionButton
              label={
                blockingReasons.length
                  ? hasSizes
                    ? "حفظ الحجم المختار كمسودة"
                    : "حفظ كمسودة"
                  : "اعتماد سريع كمسودة"
              }
              icon="check"
              disabled={actionPending}
              onPress={() => onQuickApprove(answerPayload())}
            />
            {/*
              * Two secondary actions side by side, not two more full-width bars:
              * the primary above is the answer, these are the two ways to leave
              * without giving it. Measured at 13px, «حفظ كل الأحجام (٣)» is
              * 118pt of a 129pt slot — it keeps the count and drops «كمسودات»,
              * which the primary button already says.
              */}
            <View style={styles.secondaryActionsRow}>
              {hasSizes ? (
                <View style={styles.secondaryActionSlot}>
                  <ActionButton
                    label={`حفظ كل الأحجام (${formatArabicNumber(variants.length)})`}
                    icon="check"
                    secondary
                    compact
                    disabled={actionPending || approval.unanswered}
                    onPress={() =>
                      onQuickApprove(
                        answerPayload({
                          variants: variants.map((variant) => variant.label),
                        }),
                      )
                    }
                  />
                </View>
              ) : null}
              <View style={styles.secondaryActionSlot}>
                <ActionButton
                  label="فتح المحرّر"
                  icon="edit-3"
                  secondary
                  compact
                  disabled={actionPending}
                  onPress={() => onCreateDraft(answerPayload())}
                />
              </View>
            </View>
          </View>
        ) : (
          <ActionButton
            label={suggestion.status === "possible_duplicate"
              ? "فتح محرّر لمنتج مختلف"
              : "استكمال البيانات في المحرّر"}
            icon="file-plus"
            secondary={suggestion.status === "possible_duplicate"}
            disabled={actionPending}
            onPress={() => onCreateDraft(answerPayload())}
          />
        )
      ) : null}

      {(suggestion.status === "review" ||
        suggestion.status === "possible_duplicate") &&
      suggestion.matchedProductId &&
      !suggestion.possibleDuplicateProducts?.some((item) => item.id === suggestion.matchedProductId) &&
      suggestion.classification === "product" ? (
        <>
          <ActionButton
            label="اقتراح تحديث المنتج المطابق"
            icon="refresh-cw"
            secondary
            compact
            disabled={actionPending}
            onPress={() => onProposeUpdate(suggestion.matchedProductId ?? undefined)}
          />
          {onMergeIntoProduct && suggestion.matchedProductId ? (
            <ActionButton
              label="دمج في المنتج المطابق"
              icon="git-merge"
              secondary
              compact
              disabled={actionPending}
              onPress={() => onMergeIntoProduct(suggestion.matchedProductId as string)}
            />
          ) : null}
        </>
      ) : null}

      {suggestion.status !== "draft_created" && suggestion.status !== "dismissed" ? (
        <View style={styles.secondaryActionsRow}>
          {suggestion.classification === "product" ? (
            <View style={styles.secondaryActionSlot}>
              <ActionButton
                label="إعادة تحليل"
                icon="refresh-cw"
                secondary
                compact
                disabled={actionPending}
                onPress={onReprocess}
              />
            </View>
          ) : null}
          <View style={styles.secondaryActionSlot}>
            <ActionButton
              label="استبعاد"
              icon="x"
              secondary
              compact
              tone="destructive"
              disabled={actionPending}
              onPress={onDismiss}
            />
          </View>
        </View>
      ) : null}

      {/* Zone 4: Progressive Disclosure — Original Message & Accuracy Feedback */}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: detailsOpen }}
        onPress={() => setDetailsOpen((open) => !open)}
        style={[styles.detailsDrawerToggle, { borderTopColor: colors.border }]}
      >
        <Text style={[styles.link, { color: colors.mutedForeground }]}>
          {detailsOpen ? "إخفاء الرسالة الأصلية وتقييم الدقة" : "عرض الرسالة الأصلية وتقييم الدقة"}
        </Text>
        <Icon
          name={detailsOpen ? "chevron-up" : "chevron-down"}
          size={16}
          color={colors.mutedForeground}
        />
      </Pressable>

      {detailsOpen ? (
        <View style={styles.detailsDrawerBody}>
          {textSources.map((source) => {
            const expanded = expandedSourceIds.has(source.id);
            const canExpand = source.text.length > 240;
            return (
              <View
                key={source.id}
                style={[styles.sourceMessage, { borderTopColor: colors.border }]}
              >
                <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
                  {source.groupName ?? "مجموعة"}
                  {source.senderName ? ` · ${source.senderName}` : ""}
                </Text>
                <EvidenceHighlightedText
                  text={source.text}
                  sourceId={source.id}
                  spans={evidenceSpans}
                  numberOfLines={expanded ? undefined : 5}
                  style={[styles.description, { color: colors.foreground }]}
                />
                {canExpand ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded }}
                    hitSlop={10}
                    onPress={() =>
                      setExpandedSourceIds((current) => {
                        const next = new Set(current);
                        if (next.has(source.id)) next.delete(source.id);
                        else next.add(source.id);
                        return next;
                      })
                    }
                  >
                    <Text
                      style={[
                        styles.sourceMessageToggle,
                        { color: colors.primary },
                      ]}
                    >
                      {expanded ? "عرض أقل" : "عرض النص الكامل"}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}

          {suggestion.classification === "product" &&
          suggestion.extractedData.aliases.length ? (
            <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
              أسماء بديلة: {suggestion.extractedData.aliases.join("، ")}
            </Text>
          ) : null}

          {confidenceReasons.length ? (
            <View style={styles.confidenceReasons}>
              {confidenceReasons.map((reason) => (
                <Text
                  key={reason}
                  style={[styles.evidence, { color: colors.mutedForeground }]}
                >
                  • {reason}
                </Text>
              ))}
            </View>
          ) : null}

          {suggestion.classification === "product"
            ? fields.map(([label, value, key]) => {
                const source = key ? productReviewFieldSource(
                  suggestion.sources,
                  suggestion.evidence[key],
                  suggestion.extractedData.evidence_spans?.[key],
                ) : null;
                return (
                  <View key={label} style={styles.extractionField}>
                    <Text style={[styles.evidence, { color: colors.foreground }]}>
                      {label}: {value}
                    </Text>
                    {key === "price" && priceHint ? (
                      <Text
                        style={[styles.evidence, { color: colors.mutedForeground }]}
                      >
                        {priceHint}
                      </Text>
                    ) : null}
                    {key && suggestion.evidence[key] ? (
                      <Text
                        style={[styles.evidence, { color: colors.mutedForeground }]}
                      >
                        الدليل: «{suggestion.evidence[key]}»
                      </Text>
                    ) : null}
                    {key && source ? (
                      <>
                        <Pressable accessibilityRole="button" accessibilityState={{ expanded: openEvidenceField === key }}
                          onPress={() => setOpenEvidenceField(openEvidenceField === key ? null : key)} style={styles.evidenceSourceAction}>
                          <Text style={[styles.sourceMessageToggle, { color: colors.primary }]}>
                            {openEvidenceField === key ? "إخفاء الموضع" : `موضع ${label} في الرسالة`}
                          </Text>
                        </Pressable>
                        {openEvidenceField === key ? (
                          <View style={[styles.sourceMessage, { borderTopColor: colors.border }]}>
                            <EvidenceHighlightedText text={source.text} sourceId={source.id} spans={evidenceSpans}
                              style={[styles.description, { color: colors.foreground }]} />
                          </View>
                        ) : null}
                      </>
                    ) : null}
                    {key ? (
                      <ExtractionFieldReview
                        correct={suggestion.fieldReview[key]}
                        disabled={actionPending || suggestion.status === "dismissed"}
                        onSelect={(correct) => onReview(key, correct)}
                      />
                    ) : null}
                  </View>
                );
              })
            : null}

          <View style={styles.extractionField}>
            <Text style={[styles.evidence, { color: colors.foreground }]}>
              التصنيف: {suggestion.classification === "product" ? "منتج" : "ليس منتجًا"}
            </Text>
            <ExtractionFieldReview
              correct={suggestion.fieldReview.classification}
              disabled={actionPending || suggestion.status === "dismissed"}
              correctLabel={
                suggestion.classification === "product"
                  ? "صحيح: منتج"
                  : "صحيح: ليس منتجًا"
              }
              incorrectLabel={
                suggestion.classification === "product"
                  ? "ليس منتجًا"
                  : "فاتنا منتج"
              }
              onSelect={(correct) => onReview("classification", correct)}
            />
          </View>

          {suggestion.classification === "product" &&
          suggestion.sources.length > 1 ? (
            <View style={styles.extractionField}>
              <Text style={[styles.evidence, { color: colors.foreground }]}>
                هل جُمعت الرسائل للمنتج نفسه؟
              </Text>
              <ExtractionFieldReview
                correct={suggestion.fieldReview.grouping}
                disabled={actionPending || suggestion.status === "dismissed"}
                correctLabel="نعم"
                incorrectLabel="لا"
                onSelect={(correct) => onReview("grouping", correct)}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </Panel>
  );
}

