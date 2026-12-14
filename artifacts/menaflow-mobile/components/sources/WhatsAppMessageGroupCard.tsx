import React, { useMemo, useState } from "react";
import { whatsappAnalysisStatus } from "./whatsapp-analysis-status";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { AppAlert } from "@/components/AppFeedback";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { StatusPill } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import {
  formatArabicDateTime,
  formatArabicNumber,
  formatArabicRelativeTime,
} from "@/lib/formatting";
import { mediaUrlForApp } from "@/lib/content-utils";

import type { WhatsAppLinkReviewItem } from "@workspace/api-client-react";
import {
  canConvertWhatsAppMessageGroup,
  groupSavedWhatsAppAssociations,
  splitWhatsAppPriceLine,
  isShortTextInquiry,
  groupBundleMediaByOwner,
  translateLinkedPostStatusAr,
  whatsAppGroupConversionBlocker,
  type DisplayedWhatsAppMessageGroup,
  type SavedAssociationEndpoint,
} from "@/lib/source-message-groups";
import {
  absoluteLinkReviewMediaUrl,
  describeLinkRuleAr,
  linkEvidenceChips,
  savedLinkWarning,
  linkActionLabel,
  linkRejectionSummary,
  reviewPhotoSelection,
  undirectedMessagePairKey,
} from "@/lib/whatsapp-link-review-copy";

export type InlineSuggestionDecisionInput = {
  sourceMessageId: string;
  candidateMessageId: string;
  decision: "accepted" | "dismissed" | "rejected";
  checkedPhotoIds?: string[];
  candidatePhotoIds?: string[];
  hydratedItem?: WhatsAppLinkReviewItem | null;
};

export type LightboxMediaItem = {
  id: string;
  mediaType: string;
  url: string;
  thumbnailUrl?: string | null;
  caption?: string | null;
  fileName?: string | null;
  mimeType?: string | null;
};

type Props = {
  videosDisabled?: boolean;
  compact?: boolean;
  forceDetails?: boolean;
  shortDetail?: boolean;
  focused?: boolean;
  onInspect?: () => void;
  search?: string;
  onShowQuota?: () => Promise<void>;
  onRetryMedia?: () => void;
  group: DisplayedWhatsAppMessageGroup;
  convertingMessageIds: Record<string, boolean>;
  selectionMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (messageId: string) => void;
  onPreview: (url: string) => void;
  onOpenMedia?: (items: LightboxMediaItem[], initialIndex: number) => void;
  onAddToProductReview: (messageId: string) => void;
  onOpenLinkedProducts?: (messageId: string) => void;
  associationDecisionPending: string | null;
  hydratedLinkReviewsByPair?: ReadonlyMap<string, WhatsAppLinkReviewItem>;
  onDecideSuggestion?: (input: InlineSuggestionDecisionInput) => void;
  onEditBundle: (id: string) => void;
  onToggleBundleMember?: (
    bundleId: string,
    messageId: string[],
    included: boolean,
  ) => Promise<boolean>;
  bundleMemberPendingKey?: string | null;
  onUndoAssociation: (firstMessageId: string, secondMessageId: string) => void;
  onUndoAssociationPairs?: (
    pairs: ReadonlyArray<{ firstMessageId: string; secondMessageId: string }>,
    actionKey: string,
  ) => void;
};

function formatAlbumMediaLabelAr(photoCount: number): string {
  if (photoCount <= 0) return "ألبوم مرفق";
  if (photoCount === 1) return "ألبوم (صورة واحدة)";
  if (photoCount === 2) return "ألبوم (صورتان)";
  if (photoCount >= 3 && photoCount <= 10) {
    return `ألبوم (${formatArabicNumber(photoCount)} صور)`;
  }
  return `ألبوم (${formatArabicNumber(photoCount)} صورة)`;
}

function describeSavedAssociationEndpoint(
  endpoint: SavedAssociationEndpoint,
): string {
  const trimmed = endpoint.text?.trim() ?? "";
  let content: string;
  if (trimmed) {
    const snippet = `«${trimmed.slice(0, 100)}${trimmed.length > 100 ? "…" : ""}»`;
    content =
      endpoint.albumId && endpoint.albumPhotoCount > 0
        ? `${snippet} · ${formatAlbumMediaLabelAr(endpoint.albumPhotoCount)}`
        : snippet;
  } else if (endpoint.albumId) {
    content =
      endpoint.isEmptyAlbumContainer && endpoint.albumPhotoCount === 0
        ? "حاوية ألبوم"
        : formatAlbumMediaLabelAr(endpoint.albumPhotoCount);
  } else if (endpoint.hasMedia) {
    content =
      endpoint.photoOrdinal !== null
        ? `صورة ${formatArabicNumber(endpoint.photoOrdinal)}`
        : "صورة أو وسيط مرفق";
  } else if (endpoint.isEmptyAlbumContainer) {
    content = "حاوية ألبوم";
  } else {
    content = "رسالة بلا نص";
  }
  const time =
    formatArabicRelativeTime(endpoint.timestamp) ??
    formatArabicDateTime(endpoint.timestamp);
  return time ? `${content} · ${time}` : content;
}
export function RejectLinkButton({
  source,
  candidate,
  number,
  disabled,
  onReject,
}: {
  source: string;
  candidate: string;
  number?: string;
  disabled: boolean;
  onReject: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        number ? `استبعاد الاقتراح ${number}` : "استبعاد الربط"
      }
      accessibilityHint="يفتح تأكيد الاستبعاد النهائي دون حذف الرسائل"
      disabled={disabled}
      onPress={() =>
        AppAlert.alert(
          "استبعاد هذا الربط نهائيًا؟",
          `${linkRejectionSummary(source, candidate, number)}\nلن نقترح ربط هاتين الرسالتين مرة أخرى. لن تُحذف أي رسالة أو مرفق.`,
          [
            { text: "إلغاء", style: "cancel" },
            { text: "استبعاد نهائي", style: "destructive", onPress: onReject },
          ],
        )
      }
      style={({ pressed }) => [
        styles.inlineRejectBtn,
        {
          borderColor: colors.border,
          backgroundColor: colors.card,
          opacity: disabled ? 0.5 : pressed ? 0.75 : 1,
        },
      ]}
    >
      <Text
        style={[styles.inlineSecondaryLabel, { color: colors.destructive }]}
      >
        استبعاد
      </Text>
    </Pressable>
  );
}

export function LinkEvidence({
  chips,
  evidence,
}: {
  chips: string[];
  evidence?: Record<string, unknown> | null;
}) {
  const colors = useColors();
  const [expanded, setExpanded] = useState(false);
  const incomplete =
    typeof evidence?.analyzedImages === "number" &&
    typeof evidence.expectedImages === "number" &&
    evidence.analyzedImages < evidence.expectedImages;
  const confidence = chips.find((chip) => chip.startsWith("ثقة "));
  const warnings = chips.filter(
    (chip, i) =>
      (i === 0 && evidence?.note) ||
      chip.startsWith("التحليل متوقف") ||
      (incomplete && chip.startsWith("الصور المحللة")),
  );
  const details = chips.filter(
    (chip) => chip !== confidence && !warnings.includes(chip),
  );
  return (
    <View style={{ gap: 4 }}>
      {warnings.length > 0 && (
        <Text
          style={{
            borderRadius: 10,
            padding: 8,
            backgroundColor: colors.warningSoft,
            fontSize: 13,
            color: colors.foreground,
          }}
        >
          تنبيه · {warnings.join(" · ")}
        </Text>
      )}
      {details.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((v) => !v)}
          style={({ pressed }) => ({
            flexDirection: "row",
            gap: 6,
            minHeight: 44,
            paddingHorizontal: 10,
            borderRadius: 10,
            backgroundColor: colors.secondary,
            alignItems: "center",
            opacity: pressed ? 0.65 : 1,
          })}
        >
          <Icon name="bar-chart-2" size={16} color={colors.primary} />
          <Text
            style={{
              fontSize: 13,
              flexShrink: 1,
              color: colors.primary,
              fontWeight: "700",
            }}
          >
            سبب الاقتراح
          </Text>
          <Icon
            name={expanded ? "chevron-up" : "chevron-down"}
            size={16}
            color={colors.primary}
          />
          {confidence && (
            <Text
              style={{
                fontSize: 13,
                marginStart: "auto",
                fontWeight: "700",
                color: colors.foreground,
              }}
            >
              {confidence}
            </Text>
          )}
        </Pressable>
      ) : confidence ? (
        <Text style={{ color: colors.foreground }}>{confidence}</Text>
      ) : null}
      {expanded && (
        <Text
          style={{ color: colors.foreground, fontSize: 14, lineHeight: 22 }}
        >
          {details.join(" · ")}
        </Text>
      )}
    </View>
  );
}

function isStoredVisual(
  item: DisplayedWhatsAppMessageGroup["media"][number]["item"],
) {
  return (
    item.downloadStatus === "stored" &&
    Boolean(item.url) &&
    (item.mediaType === "image" || item.mediaType === "video")
  );
}

// Measure the untruncated text, including wrapped lines on narrow screens.
function MessageBody({ children }: { children: React.ReactNode }) {
  const colors = useColors();
  const { fontScale } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const limit =
    4 * styles.bodyText.lineHeight * (Platform.OS === "web" ? 1 : fontScale);
  return (
    <View>
      <View
        style={!expanded ? { maxHeight: limit, overflow: "hidden" } : undefined}
      >
        <Text
          onLayout={(e) => setOverflow(e.nativeEvent.layout.height > limit + 1)}
          style={[styles.bodyText, { color: colors.foreground, flexShrink: 0 }]}
        >
          {children}
        </Text>
      </View>
      {overflow ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((v) => !v)}
          style={styles.expandToggle}
        >
          <Text style={[styles.actionText, { color: colors.primary }]}>
            {expanded ? "عرض أقل" : "عرض المزيد"}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function WhatsAppMessageGroupCard({
  videosDisabled,
  group,
  compact = false,
  forceDetails = false,
  shortDetail = false,
  focused = false,
  onInspect,
  search = "",
  onShowQuota,
  onRetryMedia,
  convertingMessageIds,
  selectionMode = false,
  selected = false,
  onToggleSelect,
  onPreview,
  onOpenMedia,
  onAddToProductReview,
  onOpenLinkedProducts,
  associationDecisionPending,
  hydratedLinkReviewsByPair,
  onDecideSuggestion,
  onEditBundle,
  onToggleBundleMember,
  bundleMemberPendingKey,
  onUndoAssociation,
  onUndoAssociationPairs,
}: Props) {
  const colors = useColors();
  const { width, height } = useWindowDimensions();
  const landscape = height < 500 && width > height;
  const [showSender, setShowSender] = useState(false);
  const [savedAssociationsExpanded, setSavedAssociationsExpanded] =
    useState(false);
  const [allSuggestionsExpanded, setAllSuggestionsExpanded] = useState(false);
  const [uncheckedPhotosByPair, setUncheckedPhotosByPair] = useState<
    Record<string, Record<string, true>>
  >({});
  const savedAssociations = useMemo(
    () => groupSavedWhatsAppAssociations(group),
    [group],
  );

  const qualityWarning = group.acceptedContentAssociations.find(
    (pair) => pair.reviewReason && pair.reviewReason !== "bundle_conflict",
  )?.reviewReason ?? group.acceptedContentAssociations.find(pair => pair.reviewReason)?.reviewReason;

  const highlight = (value: string) => {
    const term = search.trim();
    if (!term) return value;
    const lower = value.toLowerCase();
    const query = term.toLowerCase();
    const parts: React.ReactNode[] = [];
    let start = 0;
    let index = lower.indexOf(query);
    while (index >= 0) {
      parts.push(
        value.slice(start, index),
        <Text
          key={index}
          style={{
            backgroundColor: colors.accent,
            color: colors.accentForeground,
            fontWeight: "800",
          }}
        >
          {value.slice(index, index + term.length)}
        </Text>,
      );
      start = index + term.length;
      index = lower.indexOf(query, start);
    }
    return [...parts, value.slice(start)];
  };
  const pendingSuggestionCount = group.associationSuggestions.length;
  const [inquiryExpanded, setInquiryExpanded] = useState(false);
  const [brokenImageIds, setBrokenImageIds] = useState<Record<string, boolean>>(
    {},
  );
  const markImageBroken = (id: string) =>
    setBrokenImageIds((curr) => (curr[id] ? curr : { ...curr, [id]: true }));

  const sourceMessage =
    group.messages.find(m=>m.id===m.bundlePrimaryAdId) ??
    group.messages.find((message) =>
      Boolean(message.textBody?.trim() || message.caption?.trim()),
    ) ?? group.messages[0];
  const sourceMessageId = sourceMessage?.id ?? null;
  const converting = Boolean(
    sourceMessageId && convertingMessageIds[sourceMessageId],
  );
  const canConvert = canConvertWhatsAppMessageGroup(group);

  const coverage = (
    ["changed", "unknown", "current", "not_analyzed"] as const
  ).find((state) =>
    group.messages.some((message) => message.extractionCoverage === state),
  );
  const jobStatus = (
    [
      "processing",
      "pending",
      "waiting_media",
      "waiting_association",
      "failed",
    ] as const
  ).find((state) =>
    group.messages.some((message) => message.extractionJobStatus === state),
  );
  const needsText =
    !jobStatus &&
    group.messages.some(
      (message) => message.extractionJobOutcome === "needs_text",
    );
  const quotaPaused =
    !jobStatus &&
    group.messages.some(
      (message) => message.extractionJobOutcome === "quota_paused",
    );
  const failureHint =
    jobStatus === "failed" &&
    group.messages.find((message) => message.extractionFailureHint)
      ?.extractionFailureHint;
  const [quotaLoading, setQuotaLoading] = useState(false);
  const lightboxItems = useGroupLightboxItems(group);
  const openLightboxAt = (mediaId: string, fallbackUrl?: string | null) => {
    const idx = lightboxItems.findIndex((entry) => entry.id === mediaId);
    if (onOpenMedia && idx >= 0) {
      onOpenMedia(lightboxItems, idx);
      return;
    }
    if (fallbackUrl) onPreview(fallbackUrl);
  };

  // Visual items (stored photos + videos) vs attachments (docs/audio/unavailable)
  const visualMedia = useMemo(
    () => group.media.filter(({ item }) => isStoredVisual(item)),
    [group.media],
  );
  const otherMedia = useMemo(
    () => group.media.filter(({ item }) => !isStoredVisual(item)),
    [group.media],
  );
  const bundleMembers = useBundleMembers(group);
  // A cross-page bundle may carry attachments from owners outside group.messages.
  const bundleMessageCount = group.contentBundleId
    ? new Set([
        ...group.messages.map((message) => message.id),
        ...bundleMembers.map((member) => member.messageId),
      ]).size
    : group.messages.length;
  const canEditBundle = Boolean(
    group.contentBundleId &&
    onToggleBundleMember &&
    (group.messages.some(m=>Boolean(m.textBody?.trim() || m.caption?.trim())) || bundleMembers.length >= 2 ||
      (bundleMembers.length === 1 &&
        bundleMembers[0].messageId !== sourceMessageId)),
  );
  const toggleInlineSuggestionPhoto = (
    pairKey: string,
    photoMessageId: string,
  ) => {
    setUncheckedPhotosByPair((current) => {
      const nextPair = { ...(current[pairKey] ?? {}) };
      if (nextPair[photoMessageId]) {
        delete nextPair[photoMessageId];
      } else {
        nextPair[photoMessageId] = true;
      }
      return { ...current, [pairKey]: nextPair };
    });
  };

  const inquiry = isShortTextInquiry(group);
  const compactInquiry = !forceDetails && (compact || inquiry);
  const conversationLabel = /[؟?]|^(بكم|كم |متوفر|هل )/.test(group.text.trim())
    ? "استفسار"
    : "رسالة نصية";
  const timeLabel =
    formatArabicRelativeTime(group.messageTimestamp) ??
    formatArabicDateTime(group.messageTimestamp) ??
    "";
  const senderBadgeLabel =
    group.senderRole === "merchant"
      ? "من رقمي"
      : group.senderRole === "customer"
        ? "مشارك آخر"
        : null;

  const skippedVideos = videosDisabled && group.messages.some(m =>
    ["video", "videomessage"].includes(m.messageType?.toLowerCase() ?? "") && m.mediaDownloadStatus === "not_required" && !m.mediaAvailable);
  const correction = /(?:تعديل|تصحيح|تحديث)\s+(?:ال)?سعر|السعر الجديد|بدل السعر السابق/u.test(group.text);
  const readings = group.associationSuggestions.map(s => hydratedLinkReviewsByPair?.get(
    undirectedMessagePairKey(s.sourceMessageId,s.candidateMessageId))?.evidence);
  const waiting = readings.find(e => typeof e?.expectedImages === "number" && typeof e.analyzedImages === "number" && e.analyzedImages < e.expectedImages);
  const analysisStatus = whatsappAnalysisStatus({
    quotaPaused,
    visualPaused: waiting?.analysisPaused === true,
    jobStatus,
  });
  // Decide at most ONE primary status pill (zero pill clutter!)
  const primaryStatus: {
    label: string;
    tone: "green" | "amber" | "red" | "blue" | "muted";
  } | null = (() => {
    if (qualityWarning || readings.some(e => ["mixed_album","model_conflict","category_conflict","price_conflict","separate_offers"].includes(String(e?.note)))) return {label:"تعارض يحتاج مراجعة",tone:"amber"};
    if (group.mediaExpired) return {label:"وسائط منتهية",tone:"amber"};
    if (group.mediaFailed) return { label: "تعذر تحميل وسيط", tone: "red" };
    if (jobStatus === "failed") return { label: "فشل التحليل", tone: "red" };
    if (analysisStatus.primaryLabel) return { label: analysisStatus.primaryLabel, tone: "amber" };
    if (waiting && !group.mediaPending) return {
      label:`بانتظار تحليل الصور · ${formatArabicNumber(Number(waiting.analyzedImages))}/${formatArabicNumber(Number(waiting.expectedImages))}`,tone:"blue",
    };
    if (jobStatus === "processing" || jobStatus === "pending") {
      return { label: "جارٍ التحليل", tone: "blue" };
    }
    if (jobStatus === "waiting_media" || group.mediaPending) {
      const total = group.messages.filter(m => m.mediaAvailable).length;
      const ready = group.messages.filter(m => m.mediaAvailable && m.mediaDownloadStatus === "stored").length;
      return { label: total > 1 && ready < total ? `جارٍ تحميل الوسائط · ${formatArabicNumber(ready)}/${formatArabicNumber(total)}` : "جارٍ تحميل الوسائط", tone: "amber" };
    }
    if (
      group.associationSuggestions.length > 0 ||
      jobStatus === "waiting_association"
    ) {
      return { label: "اقتراح ربط", tone: "amber" };
    }
    if (group.postId) {
      return {
        label: `تم التحويل · ${translateLinkedPostStatusAr(group.postStatus)}`,
        tone: "green",
      };
    }
    if (coverage === "changed") {
      return { label: "تحديث بعد التحليل", tone: "amber" };
    }
    if (coverage === "current") {
      return { label: "تم التحليل", tone: "green" };
    }

    if (group.contentBundleId && group.messages.length > 1) {
      return { label: "حزمة مرتبطة", tone: "blue" };
    }
    if (group.mediaGroupId && visualMedia.length > 1) {
      return {
        label: `ألبوم (${formatArabicNumber(visualMedia.length)})`,
        tone: "blue",
      };
    }

    if (inquiry) return { label: conversationLabel, tone: "muted" };
    if (canConvert) return { label: "جاهز للتحليل", tone: "blue" };
    if (coverage === "not_analyzed")
      return { label: "لم يُحلّل بعد", tone: "muted" };
    return null;
  })();
  const limitedMedia =
    group.mediaFailed || group.mediaExpired || group.mediaPending;
  const secondaryAction =
    (inquiry && jobStatus !== "failed") ||
    coverage === "current" ||
    quotaPaused ||
    pendingSuggestionCount > 0 ||
    limitedMedia;
  const reviewLabel = () => {
    if (converting) return "جارٍ الإضافة للمراجعة…";
    if (jobStatus === "failed") return "إعادة محاولة التحليل";
    if (quotaPaused || waiting?.analysisPaused) return "إضافة للمراجعة لاحقًا";
    if (pendingSuggestionCount) return "إضافة للمراجعة دون ربط";
    if (limitedMedia) {
      if (!group.text.trim() && !visualMedia.length)
        return "إضافة بانتظار الوسائط";
      if (!visualMedia.length) return "مراجعة النص المتاح";
      return group.text.trim()
        ? "مراجعة النص والوسائط المحفوظة"
        : "مراجعة الوسائط المحفوظة";
    }
    if (inquiry) return "إضافة يدويًا للمراجعة";
    if (coverage && coverage !== "not_analyzed") return "تحديث التحليل";
    return "إضافة للمراجعة";
  };
  const { priceLine, description } = useMemo(
    () => splitWhatsAppPriceLine(group.text),
    [group.text],
  );
  const thumb = visualMedia[0]?.item;
  const [firstLine, ...otherLines] = description.split("\n");
  const headline =
    thumb && firstLine && firstLine.length <= 64 && otherLines.length
      ? firstLine
      : "";
  const bodyText = headline ? otherLines.join("\n").trim() : description;
  const singleFallback =
    thumb &&
    (brokenImageIds[thumb.id] ||
      (thumb.mediaType === "video" && !thumb.thumbnailUrl));
  const selectable = selectionMode && canConvert && Boolean(sourceMessageId);
  const handleSelectPress = () => {
    if (selectable && sourceMessageId) {
      if (Platform.OS !== "web") {
        void Haptics.selectionAsync().catch(() => {});
      }
      onToggleSelect?.(sourceMessageId);
    }
  };

  const showCompactStatus =
    primaryStatus &&
    (compact ||
      selectionMode ||
      jobStatus ||
      quotaPaused ||
      waiting?.analysisPaused ||
      coverage === "changed" ||
      coverage === "current");
  if (selectionMode || (compactInquiry && !inquiryExpanded)) {
    return (
      <Pressable
        accessibilityRole={selectionMode ? "checkbox" : "button"}
        accessibilityState={
          selectionMode
            ? { checked: selected, disabled: !selectable }
            : { expanded: false }
        }
        aria-checked={selectionMode ? selected : undefined}
        accessibilityLabel={`${selectionMode ? "تحديد رسالة " : ""}${group.senderName}: ${group.text || "وسائط"} · ${primaryStatus?.label ?? ""}`}
        disabled={selectionMode && !selectable}
        onPress={
          selectionMode
            ? handleSelectPress
            : (onInspect ?? (() => setInquiryExpanded(true)))
        }
        style={({ pressed }) => [
          styles.compactCard,
          {
            backgroundColor: focused || selected ? colors.accent : colors.card,
            borderColor: focused || selected ? colors.primary : colors.border,
            opacity: selectionMode && !selectable ? 0.6 : pressed ? 0.85 : 1,
          },
        ]}
      >
        <View style={styles.compactTop}>
          <View style={styles.compactSenderRow}>
            {selectionMode ? (
              <View
                style={[
                  styles.selectCheckbox,
                  {
                    borderColor: selected
                      ? colors.primary
                      : colors.controlBorder,
                    backgroundColor: selected
                      ? colors.primary
                      : colors.background,
                  },
                ]}
              >
                {selected && (
                  <Icon
                    name="check"
                    size={15}
                    color={colors.primaryForeground}
                  />
                )}
              </View>
            ) : (
              <View
                style={[
                  styles.compactDot,
                  { backgroundColor: colors.mutedForeground },
                ]}
              />
            )}
            <Text
              numberOfLines={1}
              style={[styles.compactSender, { color: colors.foreground }]}
            >
              {highlight(group.senderName)}
            </Text>
            <Text style={[styles.metaMuted, { color: colors.mutedForeground }]}>
              · {timeLabel}
            </Text>
          </View>
          {!selectionMode ? (
            <Text style={[styles.expandHint, { color: colors.primary }]}>
              {onInspect ? (focused ? "مفتوحة" : "فتح") : "توسيع"}
            </Text>
          ) : !selectable ? (
            <Text style={[styles.metaMuted, { color: colors.mutedForeground }]}>
              غير مؤهلة
            </Text>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          {thumb ? (
            <View>
              {brokenImageIds[thumb.id] ? (
                <Icon
                  name="wifi-off"
                  size={24}
                  color={colors.mutedForeground}
                />
              ) : thumb.mediaType === "video" && !thumb.thumbnailUrl ? (
                <Icon name="play" size={28} color={colors.primary} />
              ) : (
                <Image
                  source={{
                    uri: mediaUrlForApp(thumb.thumbnailUrl || thumb.url || ""),
                  }}
                  onError={() => markImageBroken(thumb.id)}
                  style={{ width: 66, height: 66, borderRadius: 10 }}
                  contentFit="contain"
                />
              )}
              {visualMedia.length > 1 ? (
                <Text
                  style={{
                    color: colors.foreground,
                    textAlign: "center",
                    fontSize: 12,
                  }}
                >
                  {visualMedia.length} وسائط
                </Text>
              ) : null}
            </View>
          ) : null}
          <View style={{ flex: 1, gap: 4 }}>
            {priceLine ? (
              <Text
                numberOfLines={1}
                style={[styles.price, { color: colors.primary }]}
              >
                {highlight(priceLine)}
              </Text>
            ) : null}
            {description || !priceLine ? (
              <Text
                numberOfLines={priceLine ? 1 : 2}
                style={[styles.compactBody, { color: colors.foreground }]}
              >
                {highlight(description || "رسالة وسائط")}
              </Text>
            ) : null}
            {showCompactStatus && primaryStatus ? (
              <StatusPill
                label={primaryStatus.label}
                tone={primaryStatus.tone}
              />
            ) : null}
            {showCompactStatus && analysisStatus.extractionLabel ? (
              <StatusPill label={analysisStatus.extractionLabel} tone="blue" />
            ) : null}
          </View>
        </View>
      </Pressable>
    );
  }

  const isJobActive =
    jobStatus === "processing" ||
    jobStatus === "pending" ||
    jobStatus === "waiting_media";

  const body = (
    <>
      <View style={styles.headerRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={group.senderName}
          accessibilityState={{ expanded: showSender }}
          onPress={() => setShowSender((v) => !v)}
          style={styles.headerStart}
        >
          <View
            style={[
              styles.avatar,
              {
                backgroundColor:
                  group.senderRole === "merchant"
                    ? colors.accent
                    : colors.secondary,
              },
            ]}
          >
            <Icon
              name={group.senderRole === "merchant" ? "user" : "users"}
              size={14}
              color={
                group.senderRole === "merchant"
                  ? colors.accentForeground
                  : colors.mutedForeground
              }
            />
          </View>

          <View style={styles.senderMeta}>
            <Text
              numberOfLines={showSender ? undefined : 1}
              style={[styles.senderName, { color: colors.foreground }]}
            >
              {highlight(group.senderName)}
            </Text>
            <Text style={[styles.timeText, { color: colors.mutedForeground }]}>
              {[senderBadgeLabel, timeLabel].filter(Boolean).join(" · ")}
            </Text>
          </View>
        </Pressable>
        {compactInquiry && inquiryExpanded ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="طيّ الرسالة"
            style={styles.collapse}
            onPress={() => setInquiryExpanded(false)}
          >
            <Icon name="chevron-up" size={16} color={colors.primary} />
            <Text style={[styles.expandHint, { color: colors.primary }]}>
              طيّ
            </Text>
          </Pressable>
        ) : !priceLine && primaryStatus ? (
          <StatusPill label={primaryStatus.label} tone={primaryStatus.tone} />
        ) : null}
      </View>
      {headline ? (
        <Text style={[styles.headline, { color: colors.foreground }]}>
          {highlight(headline)}
        </Text>
      ) : null}
      {priceLine ? (
        <View style={styles.priceRow}>
          <Text style={[styles.price, { color: colors.accentForeground }]}>
            {highlight(priceLine)}
          </Text>
          {primaryStatus ? (
            <StatusPill label={primaryStatus.label} tone={primaryStatus.tone} />
          ) : null}
        </View>
      ) : null}
      {!priceLine && compactInquiry && inquiryExpanded && primaryStatus ? (
        <StatusPill label={primaryStatus.label} tone={primaryStatus.tone} />
      ) : null}
      {analysisStatus.extractionLabel ? (
        <StatusPill label={analysisStatus.extractionLabel} tone="blue" />
      ) : null}
      {skippedVideos ? <Text style={[styles.savedAssociationPreview,{color:colors.warning}]}>مزامنة الفيديو معطّلة في إعدادات الاتصال.</Text> : null}
      {correction ? <Text style={[styles.savedAssociationPreview,{color:colors.warning}]}>تعديل سعر محتمل · راجع المنتج السابق قبل إنشاء منتج جديد.</Text> : null}
      {/* Layer 2: Adaptive Visual Media Grid (Photos + Videos) */}

      {visualMedia.length === 1 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            visualMedia[0].item.mediaType === "video"
              ? "معاينة الفيديو"
              : "معاينة الصورة"
          }
          onPress={() =>
            openLightboxAt(visualMedia[0].item.id, visualMedia[0].item.url)
          }
          style={[
            styles.singleMediaFrame,
            shortDetail && { maxHeight: 230 },
            landscape && { maxHeight: 122 },
            singleFallback && {
              height: 92,
              maxHeight: 92,
            },
            { backgroundColor: colors.secondary, borderColor: colors.border },
          ]}
        >
          {brokenImageIds[visualMedia[0].item.id] ? (
            <View style={styles.videoFallbackFill}>
              <Icon name="wifi-off" size={22} color={colors.mutedForeground} />
              <Text
                style={[styles.videoLabel, { color: colors.mutedForeground }]}
              >
                تعذّرت المعاينة · اضغط لفتح الأصل
              </Text>
            </View>
          ) : visualMedia[0].item.mediaType === "image" ||
            visualMedia[0].item.thumbnailUrl ? (
            <Image
              source={{
                uri: mediaUrlForApp(
                  visualMedia[0].item.thumbnailUrl ||
                    visualMedia[0].item.url ||
                    "",
                ),
              }}
              onError={() => markImageBroken(visualMedia[0].item.id)}
              style={styles.singleMediaImage}
              contentFit="contain"
              cachePolicy="memory-disk"
              transition={160}
            />
          ) : (
            <View style={styles.videoFallbackFill}>
              <Icon name="play" size={26} color={colors.primary} />
              <Text style={[styles.videoLabel, { color: colors.foreground }]}>
                فيديو مرفق · اضغط للمعاينة
              </Text>
            </View>
          )}
          {visualMedia[0].item.mediaType === "video" && !singleFallback ? (
            <View style={styles.playBadgeOverlay}>
              <View style={styles.playBadgeCircle}>
                <Icon
                  name="play"
                  size={18}
                  color={colors.mediaOverlayForeground}
                />
              </View>
            </View>
          ) : null}
        </Pressable>
      ) : visualMedia.length > 1 ? (
        (() => {
          const tiles = visualMedia.slice(0, 4);
          const renderGridTile = (
            entry: (typeof tiles)[number],
            index: number,
          ) => {
            const { item } = entry;
            const extraCount =
              index === 3 && visualMedia.length > 4
                ? visualMedia.length - 4
                : 0;
            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityLabel={
                  item.mediaType === "video"
                    ? `معاينة الفيديو ${index + 1}`
                    : `معاينة الصورة ${index + 1}`
                }
                onPress={() => openLightboxAt(item.id, item.url)}
                style={[
                  styles.gridTile,
                  tiles.length === 3 && { aspectRatio: 0.92 },
                  forceDetails && { maxHeight: shortDetail ? 134 : 190 },
                  landscape && { maxHeight: tiles.length === 4 ? 88 : 122 },
                  { backgroundColor: colors.secondary },
                ]}
              >
                {brokenImageIds[item.id] ? (
                  <View style={styles.videoFallbackFill}>
                    <Icon
                      name="wifi-off"
                      size={18}
                      color={colors.mutedForeground}
                    />
                    <Text
                      style={[
                        styles.videoChipText,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      فتح الأصل
                    </Text>
                  </View>
                ) : item.mediaType === "image" || item.thumbnailUrl ? (
                  <Image
                    source={{
                      uri: mediaUrlForApp(item.thumbnailUrl || item.url || ""),
                    }}
                    onError={() => markImageBroken(item.id)}
                    style={styles.gridTileImage}
                    contentFit="contain"
                    cachePolicy="memory-disk"
                    transition={160}
                  />
                ) : (
                  <View style={styles.videoFallbackFill}>
                    <Icon name="play" size={20} color={colors.primary} />
                    <Text
                      style={[
                        styles.videoChipText,
                        { color: colors.foreground },
                      ]}
                    >
                      فيديو
                    </Text>
                  </View>
                )}
                {item.mediaType === "video" &&
                item.thumbnailUrl &&
                !brokenImageIds[item.id] &&
                extraCount === 0 ? (
                  <View style={styles.playBadgeOverlay}>
                    <View style={styles.playBadgeCircleSmall}>
                      <Icon
                        name="play"
                        size={14}
                        color={colors.mediaOverlayForeground}
                      />
                    </View>
                  </View>
                ) : null}
                {extraCount > 0 ? (
                  <View style={styles.moreCountOverlay}>
                    <Text
                      style={[
                        styles.moreCountText,
                        { color: colors.mediaOverlayForeground },
                      ]}
                    >
                      +{formatArabicNumber(extraCount)}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          };

          const columns = tiles.length === 4 && !landscape ? 2 : tiles.length;
          return (
            <View style={styles.mediaGridColumn}>
              {tiles.map((entry, i) =>
                i % columns === 0 ? (
                  <View key={entry.item.id} style={styles.mediaGridRow}>
                    {tiles
                      .slice(i, i + columns)
                      .map((tile, j) => renderGridTile(tile, i + j))}
                  </View>
                ) : null,
              )}
            </View>
          );
        })()
      ) : null}

      {/* Non-visual Attachments (Documents, Audio, or Failed/Pending media) */}
      {otherMedia.some(({ item }) => item.downloadStatus === "stored") ? (
        <View style={styles.attachmentsList}>
          {otherMedia
            .filter(({ item }) => item.downloadStatus === "stored")
            .map(({ item }) => {
              const isStored = Boolean(item.url);
              const iconName =
                item.mediaType === "document"
                  ? "file-text"
                  : item.mediaType === "audio"
                    ? "volume-2"
                    : "image";
              const label = isStored
                ? item.fileName || "مرفق"
                : "الرابط غير متاح";

              return (
                <Pressable
                  key={item.id}
                  accessibilityRole={isStored ? "button" : "text"}
                  disabled={!isStored}
                  onPress={() => isStored && openLightboxAt(item.id, item.url)}
                  style={[
                    styles.attachmentRow,
                    {
                      backgroundColor: colors.background,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <Icon name={iconName} size={16} color={colors.primary} />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.attachmentLabel,
                      { color: colors.foreground },
                    ]}
                  >
                    {label}
                  </Text>
                  {isStored ? (
                    <Text
                      style={[
                        styles.attachmentAction,
                        { color: colors.primary },
                      ]}
                    >
                      معاينة
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
        </View>
      ) : null}

      {/* Media expiry, pending download and retryable failure are separate states. */}
      {group.mediaExpired ? (
        <View
          style={[styles.inlineNotice, { backgroundColor: colors.warningSoft }]}
        >
          <Icon name="clock" size={15} color={colors.warning} />
          <Text style={[styles.inlineNoticeText, { color: colors.foreground }]}>
            انتهت صلاحية بعض الوسائط (
            {formatArabicNumber(group.expiredMediaCount)}). اطلب إعادة إرسالها.
          </Text>
        </View>
      ) : null}
      {group.mediaPending ? (
        <View
          style={[styles.inlineNotice, { backgroundColor: colors.warningSoft }]}
        >
          <ActivityIndicator size="small" color={colors.warning} />
          <Text style={[styles.inlineNoticeText, { color: colors.foreground }]}>
            تُفحص الوسائط للربط بعد اكتمال التنزيل.
          </Text>
        </View>
      ) : null}
      {group.mediaFailed ? (
        <View
          style={[styles.recovery, { backgroundColor: colors.destructiveSoft }]}
        >
          <View style={styles.recoveryLine}>
            <Icon name="wifi-off" size={18} color={colors.destructive} />
            <Text
              style={[styles.inlineNoticeText, { color: colors.foreground }]}
            >
              تعذّر تنزيل بعض الوسائط. أعد المزامنة لاستعادتها إن كانت متاحة.
            </Text>
          </View>
          {onRetryMedia ? (
            <Pressable
              accessibilityRole="button"
              style={[
                styles.recoveryButton,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.controlBorder,
                },
              ]}
              onPress={() =>
                AppAlert.alert(
                  "مزامنة المجموعة؟",
                  "سنحاول جلب الوسائط المتاحة وفق إعدادات المجموعة، وقد تعمل الأتمتة المفعّلة.",
                  [
                    { text: "إلغاء", style: "cancel" },
                    { text: "مزامنة", onPress: onRetryMedia },
                  ],
                )
              }
            >
              <Icon name="refresh-cw" size={16} color={colors.primary} />
              <Text style={[styles.actionText, { color: colors.primary }]}>
                إعادة المزامنة
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {bodyText ? (
        <MessageBody>{highlight(bodyText)}</MessageBody>
      ) : !headline &&
        !priceLine &&
        visualMedia.length === 0 &&
        otherMedia.length === 0 ? (
        <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
          لا يوجد نص في هذه الرسالة
        </Text>
      ) : null}

      {/* Layer 4A: Inline Link Suggestions (single-screen review & photo split) */}
      {pendingSuggestionCount > 0 && onDecideSuggestion ? (
        <View
          style={[styles.associationCard, { borderTopColor: colors.border }]}
        >
          {pendingSuggestionCount > 1 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: allSuggestionsExpanded }}
              onPress={() => setAllSuggestionsExpanded((v) => !v)}
              style={styles.expandToggle}
            >
              <Text style={[styles.actionText, { color: colors.primary }]}>
                {allSuggestionsExpanded
                  ? "عرض الأول فقط"
                  : `عرض كل الاقتراحات (${formatArabicNumber(pendingSuggestionCount)})`}
              </Text>
            </Pressable>
          ) : null}

          {(allSuggestionsExpanded
            ? group.associationSuggestions
            : group.associationSuggestions.slice(0, 1)
          ).map((suggestion, index) => {
            const pairKey = undirectedMessagePairKey(
              suggestion.sourceMessageId,
              suggestion.candidateMessageId,
            );
            const hydrated = hydratedLinkReviewsByPair?.get(pairKey) ?? null;
            const chips = hydrated
              ? linkEvidenceChips({
                  rule: hydrated.rule,
                  reason: hydrated.reason,
                  confidence: hydrated.confidence,
                  evidence: hydrated.evidence,
                })
              : [describeLinkRuleAr(null, suggestion.reason)];
            const hydratedCandidate = hydrated?.candidateMessage ?? null;
            const peer = hydrated
              ? suggestion.previewSide === "source"
                ? hydrated.sourceMessage
                : hydratedCandidate
              : null;
            const previewText =
              (peer?.text ?? suggestion.previewText)?.trim() ?? "";
            const hydratedPhotos = hydratedCandidate?.media ?? [];
            const uncheckedMap = uncheckedPhotosByPair[pairKey] ?? {};
            const selection = hydrated
              ? reviewPhotoSelection(hydrated, uncheckedMap)
              : null;
            const distinctCandidatePhotoIds = selection?.ids ?? [];
            const checkedPhotoIds = selection?.checked ?? [];
            const hasMultiPhotoSelect = distinctCandidatePhotoIds.length >= 2;
            const tiles: Array<LightboxMediaItem & { messageId: string }> =
              hydratedPhotos.length
                ? hydratedPhotos.map((photo) => ({
                    ...photo,
                    url: absoluteLinkReviewMediaUrl(photo.url),
                    mediaType: photo.mimeType?.startsWith("video/")
                      ? "video"
                      : "image",
                  }))
                : suggestion.previewMedia.flatMap(({ item, message }) =>
                    item.downloadStatus === "stored" &&
                    (item.url || item.thumbnailUrl)
                      ? [
                          {
                            ...item,
                            mediaType: item.mediaType || "image",
                            url: mediaUrlForApp(
                              item.url || item.thumbnailUrl || "",
                            ),
                            messageId: item.messageId ?? message.id,
                          },
                        ]
                      : [],
                  );
            const unavailable = hasMultiPhotoSelect
              ? distinctCandidatePhotoIds.filter(
                  (id) => !tiles.some((t) => t.messageId === id),
                )
              : [];
            const pendingThis =
              associationDecisionPending === `decide:${pairKey}` ||
              associationDecisionPending ===
                `decide:${suggestion.sourceMessageId}:${suggestion.candidateMessageId}`;
            const disableActions = Boolean(associationDecisionPending);
            const canAccept = selection?.valid ?? true;
            return (
              <View
                key={`${pairKey}:${index}`}
                style={[
                  styles.inlineSuggestionBody,
                  index > 0
                    ? {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: colors.border,
                        paddingTop: 10,
                      }
                    : null,
                ]}
              >
                <LinkEvidence chips={chips} evidence={hydrated?.evidence} />

                {previewText ? (
                  <MessageBody>{highlight(previewText)}</MessageBody>
                ) : suggestion.candidateMediaCount > 0 && !tiles.length ? (
                  <Text
                    style={[
                      styles.associationSubtitle,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    {suggestion.candidateMediaCount === 1
                      ? "صورة واحدة مقترحة للربط"
                      : `${formatArabicNumber(suggestion.candidateMediaCount)} صور مقترحة للربط`}
                  </Text>
                ) : null}

                {tiles.length > 0 ? (
                  <View style={styles.inlinePhotoStrip}>
                    {tiles.map((tile, i) => {
                      const checked = !uncheckedMap[tile.messageId];
                      return (
                        <View
                          key={tile.id}
                          style={[
                            styles.inlineThumbWrap,
                            hasMultiPhotoSelect && { minWidth: 98 },
                            {
                              backgroundColor: colors.secondary,
                              borderColor:
                                hasMultiPhotoSelect && checked
                                  ? colors.primary
                                  : colors.border,
                            },
                          ]}
                        >
                          <Pressable
                            style={[
                              StyleSheet.absoluteFill,
                              styles.center,
                              { opacity: checked ? 1 : 0.45 },
                            ]}
                            accessibilityRole="button"
                            accessibilityLabel={`معاينة وسيط الاقتراح ${i + 1}`}
                            onPress={() =>
                              onOpenMedia
                                ? onOpenMedia(tiles, i)
                                : onPreview(tile.url)
                            }
                          >
                            {brokenImageIds[tile.id] ||
                            tile.mediaType === "video" ? (
                              <Icon
                                name={
                                  tile.mediaType === "video"
                                    ? "play"
                                    : "wifi-off"
                                }
                                size={24}
                                color={colors.primary}
                              />
                            ) : (
                              <Image
                                source={{
                                  uri: mediaUrlForApp(
                                    tile.thumbnailUrl || tile.url,
                                  ),
                                }}
                                onError={() => markImageBroken(tile.id)}
                                style={styles.inlineThumbImg}
                                contentFit="contain"
                                cachePolicy="memory-disk"
                              />
                            )}
                          </Pressable>
                          {hasMultiPhotoSelect &&
                          distinctCandidatePhotoIds.includes(tile.messageId) ? (
                            <Pressable
                              accessibilityRole="checkbox"
                              accessibilityState={{ checked }}
                              aria-checked={checked}
                              accessibilityLabel={`تحديد وسيط الاقتراح ${i + 1}`}
                              disabled={disableActions}
                              onPress={() =>
                                toggleInlineSuggestionPhoto(
                                  pairKey,
                                  tile.messageId,
                                )
                              }
                              style={styles.corner}
                            >
                              <View
                                style={[
                                  styles.inlineThumbCheck,
                                  {
                                    backgroundColor: checked
                                      ? colors.primary
                                      : colors.card,
                                    borderColor: checked
                                      ? colors.card
                                      : colors.controlBorder,
                                  },
                                ]}
                              >
                                {checked && (
                                  <Icon
                                    name="check"
                                    size={14}
                                    color={colors.primaryForeground}
                                  />
                                )}
                              </View>
                            </Pressable>
                          ) : null}
                        </View>
                      );
                    })}
                  </View>
                ) : null}
                {unavailable.map((id) => (
                  <Pressable
                    key={id}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: !uncheckedMap[id] }}
                    disabled={disableActions}
                    onPress={() => toggleInlineSuggestionPhoto(pairKey, id)}
                    style={styles.expandToggle}
                  >
                    <Text style={{ color: colors.primary }}>
                      {uncheckedMap[id] ? "تضمين" : "استثناء"} المرفق{" "}
                      {distinctCandidatePhotoIds.indexOf(id) + 1} بلا معاينة
                    </Text>
                  </Pressable>
                ))}
                {hasMultiPhotoSelect ? (
                  <Text
                    accessibilityLiveRegion="polite"
                    style={[
                      styles.hintText,
                      {
                        color: canAccept
                          ? colors.mutedForeground
                          : colors.destructive,
                      },
                    ]}
                  >
                    {canAccept
                      ? `الرسائل المحددة للربط: ${checkedPhotoIds.length} من ${distinctCandidatePhotoIds.length}`
                      : "اختر مرفقًا واحدًا على الأقل للربط."}
                  </Text>
                ) : null}

                <View style={styles.inlineActionsRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={linkActionLabel(
                      checkedPhotoIds.length,
                      distinctCandidatePhotoIds.length,
                    )}
                    disabled={disableActions || !canAccept}
                    onPress={() =>
                      onDecideSuggestion({
                        sourceMessageId: hydrated
                          ? hydrated.sourceMessage.id
                          : suggestion.sourceMessageId,
                        candidateMessageId:
                          hydratedCandidate?.id ??
                          suggestion.candidateMessageId,
                        decision: "accepted",
                        checkedPhotoIds: hasMultiPhotoSelect
                          ? checkedPhotoIds
                          : undefined,
                        candidatePhotoIds: hasMultiPhotoSelect
                          ? distinctCandidatePhotoIds
                          : undefined,
                        hydratedItem: hydrated,
                      })
                    }
                    style={({ pressed }) => [
                      styles.inlineAcceptBtn,
                      {
                        backgroundColor: colors.primary,
                        opacity:
                          disableActions || !canAccept
                            ? 0.5
                            : pressed
                              ? 0.84
                              : 1,
                      },
                    ]}
                  >
                    {pendingThis ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.primaryForeground}
                      />
                    ) : (
                      <>
                        <Icon
                          name="link-2"
                          size={14}
                          color={colors.primaryForeground}
                        />
                        <Text
                          style={[
                            styles.inlineAcceptLabel,
                            { color: colors.primaryForeground },
                          ]}
                        >
                          {linkActionLabel(
                            checkedPhotoIds.length,
                            distinctCandidatePhotoIds.length,
                          )}
                        </Text>
                      </>
                    )}
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="إخفاء اقتراح الربط"
                    accessibilityHint="يمكن إعادة الربط من مُخفاة"
                    disabled={disableActions}
                    onPress={() =>
                      onDecideSuggestion({
                        sourceMessageId: hydrated
                          ? hydrated.sourceMessage.id
                          : suggestion.sourceMessageId,
                        candidateMessageId:
                          hydratedCandidate?.id ??
                          suggestion.candidateMessageId,
                        decision: "dismissed",
                        hydratedItem: hydrated,
                      })
                    }
                    style={({ pressed }) => [
                      styles.inlineSecondaryBtn,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.border,
                        opacity: disableActions ? 0.5 : pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.inlineSecondaryLabel,
                        { color: colors.foreground },
                      ]}
                    >
                      إخفاء
                    </Text>
                  </Pressable>
                  <RejectLinkButton
                    disabled={disableActions}
                    source={group.text || group.senderName || "رسالة"}
                    candidate={
                      previewText ||
                      `المرفقات: ${formatArabicNumber(tiles.length || suggestion.candidateMediaCount)}`
                    }
                    number={
                      pendingSuggestionCount > 1
                        ? formatArabicNumber(index + 1)
                        : undefined
                    }
                    onReject={() =>
                      onDecideSuggestion({
                        sourceMessageId: hydrated
                          ? hydrated.sourceMessage.id
                          : suggestion.sourceMessageId,
                        candidateMessageId:
                          hydratedCandidate?.id ??
                          suggestion.candidateMessageId,
                        decision: "rejected",
                        hydratedItem: hydrated,
                      })
                    }
                  />
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* Re-include button for a message explicitly detached from a bundle */}
      {!group.contentBundleId &&
      group.detachedFromBundleId &&
      sourceMessageId &&
      onToggleBundleMember ? (
        <View
          style={[
            styles.detachedStrip,
            { backgroundColor: colors.secondary, borderColor: colors.border },
          ]}
        >
          <View style={styles.inlineHeaderTitleRow}>
            <Icon name="image" size={14} color={colors.mutedForeground} />
            <Text
              style={[
                styles.associationSubtitle,
                { color: colors.mutedForeground, flex: 1 },
              ]}
              numberOfLines={1}
            >
              مفصولة من حزمة محفوظة
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إعادة تضمين الرسالة ومرفقاتها في الحزمة"
            disabled={Boolean(bundleMemberPendingKey)}
            onPress={() => {
              const targetBundleId = group.detachedFromBundleId;
              if (targetBundleId) {
                onToggleBundleMember(targetBundleId, [sourceMessageId], true);
              }
            }}
            style={({ pressed }) => [
              styles.reincludeBtn,
              {
                backgroundColor: colors.card,
                borderColor: colors.primary,
                opacity: bundleMemberPendingKey ? 0.55 : pressed ? 0.8 : 1,
              },
            ]}
          >
            {bundleMemberPendingKey ===
            `${group.detachedFromBundleId}:${sourceMessageId}` ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <>
                <Icon name="plus" size={13} color={colors.primary} />
                <Text
                  style={[styles.reincludeLabel, { color: colors.primary }]}
                >
                  إعادة تضمين
                </Text>
              </>
            )}
          </Pressable>
        </View>
      ) : null}

      {savedAssociations.length > 0 || canEditBundle ? (
        <View
          style={[
            styles.savedAssociationsCard,
            { backgroundColor: colors.secondary, borderColor: colors.border },
          ]}
        >
          <View style={styles.bundleHeader}>
            <View style={styles.bundleCount}>
              {width >= 400 ? (
                <Icon name="link-2" size={16} color={colors.primary} />
              ) : null}
              <Text
                style={[styles.associationTitle, { color: colors.foreground }]}
              >{`الرسائل: ${bundleMessageCount}${width < 440 ? "\n" : " · "}المرفقات: ${group.media.length}`}</Text>
            </View>
            <View style={styles.savedHeaderControls}>
              {canEditBundle ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="تعديل الحزمة"
                  accessibilityHint="اختيار الغلاف والإعلان الأساسي أو فصل الصور ونقلها"
                  disabled={Boolean(bundleMemberPendingKey)}
                  onPress={() =>
                    group.contentBundleId && onEditBundle(group.contentBundleId)
                  }
                  style={({ pressed }) => [
                    styles.editBundleButton,
                    {
                      backgroundColor: colors.accent,
                      borderColor: colors.primary,
                      opacity: bundleMemberPendingKey
                        ? 0.55
                        : pressed
                          ? 0.78
                          : 1,
                    },
                  ]}
                >
                  <Icon
                    name="edit-3"
                    size={16}
                    color={colors.accentForeground}
                  />
                  <Text
                    style={[
                      styles.actionText,
                      { color: colors.accentForeground },
                    ]}
                  >
                    تعديل الحزمة
                  </Text>
                </Pressable>
              ) : null}
              {savedAssociations.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: savedAssociationsExpanded }}
                  style={{
                    minHeight: 44,
                    minWidth: 44,
                    justifyContent: "center",
                  }}
                  onPress={() =>
                    setSavedAssociationsExpanded((current) => !current)
                  }
                >
                  <Text
                    style={[
                      styles.associationHandoffLink,
                      { color: colors.accentForeground },
                    ]}
                  >
                    {savedAssociationsExpanded ? "إخفاء" : "التفاصيل"}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
          {savedAssociations.length > 0 ? (
            <Text style={[styles.savedAssociationPreview, { color: qualityWarning ? colors.warning : colors.mutedForeground }]}>
              {qualityWarning ? `تحتاج مراجعة · ${savedLinkWarning(qualityWarning)}` :
                group.acceptedContentAssociations.every(pair => pair.linkOrigin) ? "لا تعارض ظاهر في البيانات المتاحة" : "لم تُقيّم الحزمة"}
            </Text>
          ) : null}
          {savedAssociationsExpanded
            ? savedAssociations.map((association) => {
                const reasons = new Set(association.pairs.map(pair => {
                  const stored = group.acceptedContentAssociations.find(edge => edge.firstMessageId === pair.firstMessageId && edge.secondMessageId === pair.secondMessageId);
                  const origin = stored?.linkOrigin === "reply" ? "رد مباشر على الرسالة" : stored?.linkOrigin === "album" ? "ربط تلقائي بألبوم مؤكّد" : stored?.linkOrigin === "vision" ? "مطابقة بصرية" : stored?.linkOrigin === "automatic" ? "ربط تلقائي بقواعد الرسائل" : stored?.linkOrigin === "manual" ? "قرار يدوي" : "رابط محفوظ";
                  return [origin, savedLinkWarning(stored?.reviewReason)].filter(Boolean).join(" · ");
                }));
                const firstPair = association.pairs[0];
                const actionKey =
                  association.pairs.length === 1 && firstPair
                    ? `undo:${firstPair.firstMessageId}:${firstPair.secondMessageId}`
                    : `undo:group:${association.key}`;
                const pending =
                  associationDecisionPending === actionKey ||
                  association.pairs.some(
                    (pair) =>
                      associationDecisionPending ===
                      `undo:${pair.firstMessageId}:${pair.secondMessageId}`,
                  );
                const primaryPreview = describeSavedAssociationEndpoint(
                  association.primary,
                );
                const secondaryPreview = describeSavedAssociationEndpoint(
                  association.secondary,
                );
                const renderThumbStrip = (
                  endpoint: SavedAssociationEndpoint,
                ) => {
                  if (endpoint.mediaItems.length === 0) return null;
                  const visibleThumbs = endpoint.mediaItems.slice(0, 4);
                  const extraCount =
                    endpoint.mediaItems.length - visibleThumbs.length;
                  return (
                    <View style={styles.inlinePhotoStrip}>
                      {visibleThumbs.map((item) => {
                        const thumbUri = mediaUrlForApp(
                          item.thumbnailUrl || item.url || "",
                        );
                        const fullUri = mediaUrlForApp(
                          item.url || item.thumbnailUrl || "",
                        );
                        return (
                          <Pressable
                            key={item.id}
                            accessibilityRole="button"
                            accessibilityLabel="معاينة الصورة المرتبطة"
                            onPress={() =>
                              fullUri ? onPreview(fullUri) : undefined
                            }
                            style={[
                              styles.savedAssociationThumbWrap,
                              { borderColor: colors.border },
                            ]}
                          >
                            <Image
                              source={{ uri: thumbUri }}
                              style={styles.inlineThumbImg}
                              contentFit="contain"
                              cachePolicy="memory-disk"
                            />
                          </Pressable>
                        );
                      })}
                      {extraCount > 0 ? (
                        <View
                          style={[
                            styles.savedAssociationThumbMore,
                            {
                              backgroundColor: colors.card,
                              borderColor: colors.border,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.actionText,
                              { color: colors.foreground },
                            ]}
                          >
                            +{formatArabicNumber(extraCount)}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  );
                };
                return (
                  <View
                    key={association.key}
                    style={[
                      styles.savedAssociationItem,
                      { borderTopColor: colors.border },
                    ]}
                  >
                    <Text
                      style={[
                        styles.savedAssociationPreview,
                        { color: colors.foreground },
                      ]}
                    >
                      {[...reasons].join("\n")}{"\n"}١ · {primaryPreview}
                    </Text>
                    {renderThumbStrip(association.primary)}
                    <Text
                      style={[
                        styles.savedAssociationPreview,
                        { color: colors.foreground },
                      ]}
                    >
                      ٢ · {secondaryPreview}
                    </Text>
                    {renderThumbStrip(association.secondary)}
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="إلغاء ربط الرسالتين المحفوظ"
                      disabled={Boolean(associationDecisionPending)}
                      onPress={() =>
                        AppAlert.alert(
                          "إلغاء هذا الارتباط؟",
                          "سيُحفظ الفصل صراحةً حتى لا يعيد المطابق التلقائي الربط نفسه. وإذا انقسمت مجموعة سبق تحليلها، ستُعاد معالجتها وفق إعدادات الاستخراج.",
                          [
                            { text: "إبقاء الارتباط", style: "cancel" },
                            {
                              text: "إلغاء الربط",
                              style: "destructive",
                              onPress: () => {
                                if (
                                  association.pairs.length > 1 &&
                                  onUndoAssociationPairs
                                ) {
                                  onUndoAssociationPairs(
                                    association.pairs,
                                    actionKey,
                                  );
                                } else if (firstPair) {
                                  onUndoAssociation(
                                    firstPair.firstMessageId,
                                    firstPair.secondMessageId,
                                  );
                                }
                              },
                            },
                          ],
                        )
                      }
                      style={({ pressed }) => [
                        styles.undoAssociationButton,
                        {
                          borderColor: colors.destructive,
                          opacity: associationDecisionPending
                            ? 0.55
                            : pressed
                              ? 0.82
                              : 1,
                        },
                      ]}
                    >
                      {pending ? (
                        <ActivityIndicator
                          size="small"
                          color={colors.destructive}
                        />
                      ) : (
                        <Text
                          style={[
                            styles.undoAssociationLabel,
                            { color: colors.destructive },
                          ]}
                        >
                          إلغاء هذا الربط
                        </Text>
                      )}
                    </Pressable>
                  </View>
                );
              })
            : null}
        </View>
      ) : null}

      {/* Needs-Text / Quota-Paused Warning */}
      {failureHint ? (
        <Text
          accessibilityRole="alert"
          style={[
            styles.warningBox,
            {
              color: colors.foreground,
              backgroundColor: colors.destructiveSoft,
            },
          ]}
        >
          {failureHint}
        </Text>
      ) : null}
      {quotaPaused ? (
        <View
          style={[styles.recovery, { backgroundColor: colors.warningSoft }]}
        >
          <Text style={[styles.hintText, { color: colors.foreground }]}>
            يُستأنف التحليل عند تجدد الحصة. الإضافة للمراجعة لا تتجاوز الحد.
          </Text>
          {onShowQuota ? (
            <Pressable
              accessibilityRole="button"
              style={[
                styles.recoveryButton,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.controlBorder,
                },
              ]}
              disabled={quotaLoading}
              onPress={async () => {
                setQuotaLoading(true);
                try {
                  await onShowQuota();
                } finally {
                  setQuotaLoading(false);
                }
              }}
            >
              <Text style={[styles.actionText, { color: colors.primary }]}>
                {quotaLoading ? "جارٍ تحميل الحصة…" : "عرض تفاصيل الحصة"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : needsText ? (
        <Text style={[styles.hintText, { color: colors.foreground }]}>
          لم يُعثر على وصف واضح أو صورة مقروءة. راجع الصورة أو أعد المحاولة بعد
          التحقق من تفعيل قراءة الصور.
        </Text>
      ) : null}
    </>
  );
  return (
    <View
      style={[
        styles.card,
        forceDetails && { flex: 1, minHeight: 0 },
        {
          backgroundColor: colors.card,
          borderColor:
            group.mediaFailed || jobStatus === "failed"
              ? colors.destructive
              : colors.border,
          borderWidth: 1,
        },
      ]}
    >
      {forceDetails ? (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ gap: 7, paddingBottom: 4 }}
        >
          {body}
        </ScrollView>
      ) : (
        body
      )}
      {/* Keep the review action outside the independently scrolling detail pane. */}
      <View style={[styles.footerRow, { borderTopColor: colors.border }]}>
        {isJobActive ? (
          <View style={styles.activeJobRow}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={[styles.activeJobLabel, { color: colors.primary }]}>
              {jobStatus === "waiting_media"
                ? "بانتظار اكتمال تحميل الوسائط للتحليل…"
                : "جارٍ تحليل الرسالة لاستخراج المنتج…"}
            </Text>
          </View>
        ) : group.postId ||
          (coverage === "current" && Boolean(onOpenLinkedProducts)) ? (
          <View style={styles.linkedFooterRow}>
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                sourceMessageId && onOpenLinkedProducts?.(sourceMessageId)
              }
              style={({ pressed }) => [
                styles.linkedActionBtn,
                {
                  backgroundColor: colors.accent,
                  opacity: pressed ? 0.82 : 1,
                },
              ]}
            >
              <Icon
                name="external-link"
                size={14}
                color={colors.accentForeground}
              />
              <Text
                style={[
                  styles.linkedActionLabel,
                  { color: colors.accentForeground },
                ]}
              >
                {group.postId ? "فتح المنتج" : "مراجعة المنتج"}
              </Text>
            </Pressable>

            {canConvert ? (
              <Pressable
                accessibilityRole="button"
                disabled={converting}
                onPress={() =>
                  sourceMessageId && onAddToProductReview(sourceMessageId)
                }
                style={({ pressed }) => [
                  styles.reanalyzeBtn,
                  {
                    backgroundColor: colors.background,
                    borderColor: colors.controlBorder,
                    opacity: converting ? 0.55 : pressed ? 0.82 : 1,
                  },
                ]}
              >
                {converting ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <Text
                    style={[
                      styles.reanalyzeLabel,
                      { color: colors.foreground },
                    ]}
                  >
                    إعادة التحليل
                  </Text>
                )}
              </Pressable>
            ) : null}
          </View>
        ) : canConvert ? (
          <Pressable
            accessibilityRole="button"
            disabled={converting}
            onPress={() =>
              sourceMessageId && onAddToProductReview(sourceMessageId)
            }
            style={({ pressed }) => [
              styles.primaryCta,
              {
                backgroundColor: converting
                  ? colors.disabled
                  : secondaryAction
                    ? colors.background
                    : colors.primary,
                borderColor: secondaryAction
                  ? colors.controlBorder
                  : "transparent",
                borderWidth: secondaryAction ? 1 : 0,
                opacity: !converting && pressed ? 0.85 : 1,
              },
              inquiry &&
                jobStatus !== "failed" && {
                  alignSelf: "flex-start",
                  backgroundColor: "transparent",
                  borderWidth: 0,
                  paddingHorizontal: 4,
                },
            ]}
          >
            {converting ? (
              <ActivityIndicator
                size="small"
                color={colors.disabledForeground}
              />
            ) : (
              <Icon
                name={
                  coverage === "changed" ||
                  coverage === "current" ||
                  coverage === "unknown" ||
                  jobStatus === "failed"
                    ? "refresh-cw"
                    : inquiry
                      ? "plus"
                      : "sparkles"
                }
                size={15}
                color={
                  secondaryAction ? colors.primary : colors.primaryForeground
                }
              />
            )}
            <Text
              style={[
                styles.primaryCtaLabel,
                {
                  color: converting
                    ? colors.disabledForeground
                    : secondaryAction
                      ? colors.primary
                      : colors.primaryForeground,
                },
              ]}
            >
              {reviewLabel()}
            </Text>
          </Pressable>
        ) : (
          <Text style={[styles.blockerText, { color: colors.mutedForeground }]}>
            {whatsAppGroupConversionBlocker(group) ??
              "هذه الرسالة غير مؤهلة للمراجعة الآن."}
          </Text>
        )}
      </View>
    </View>
  );
}

function useGroupLightboxItems(group: DisplayedWhatsAppMessageGroup) {
  // Build ordered tappable media list for the multi-media lightbox
  return useMemo<LightboxMediaItem[]>(
    () =>
      group.media
        .filter(
          ({ item }) => item.downloadStatus === "stored" && Boolean(item.url),
        )
        .map(({ item }) => ({
          id: item.id,
          mediaType: item.mediaType,
          url: item.url!,
          thumbnailUrl: item.thumbnailUrl,
          caption: group.text || null,
          fileName: item.fileName,
          mimeType: item.mimeType,
        })),
    [group.media, group.text],
  );
}
function useBundleMembers(group: DisplayedWhatsAppMessageGroup) {
  return useMemo(
    () =>
      group.contentBundleId
        ? groupBundleMediaByOwner(group.media).filter((member) =>
            member.files.some(isStoredVisual),
          )
        : [],
    [group.contentBundleId, group.media],
  );
}

// Keep the draft outside the virtualized message list; only the member list scrolls.
export function WhatsAppBundleEditor({
  group,
  destinations,
  onOpenMedia,
  onSave,
  busy,
  onCancel,
}: {
  group: DisplayedWhatsAppMessageGroup;
  onOpenMedia: NonNullable<Props["onOpenMedia"]>;
  destinations: { id: string; label: string }[];
  onSave: (
    ids: string[],
    choice?: {
      primaryAd?: boolean;
      coverMediaId?: string;
      moveToBundleId?: string;
      returnTo?: string;
    },
  ) => Promise<boolean>;
  busy: boolean;
  onCancel: () => void;
}) {
  const colors = useColors();
  const [target, setTarget] = useState<string>();
  const [selected, setSelected] = useState<{
    id: string;
    primaryAd?: boolean;
    coverMediaId?: string;
    returnTo?: string;
  }>();
  const [excluded, setExcluded] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const lightboxItems = useGroupLightboxItems(group);
  const bundleMembers = useBundleMembers(group);
  const [brokenImageIds, setBrokenImageIds] = useState<Record<string, boolean>>(
    {},
  );
  const markImageBroken = (id: string) =>
    setBrokenImageIds((curr) => (curr[id] ? curr : { ...curr, [id]: true }));

  const detachedMembers = bundleMembers.filter((member) =>
    excluded.includes(member.messageId),
  );
  const detachedCount = detachedMembers.reduce(
    (sum, m) => sum + m.files.length,
    0,
  );

  const disabled =
    busy ||
    (!detachedCount && !selected) ||
    Boolean(target && !destinations.some((d) => d.id === target));
  const label = selected?.returnTo
    ? "إعادة الصورة إلى الأصل"
    : selected?.primaryAd
      ? "حفظ الإعلان الأساسي"
      : selected?.coverMediaId
        ? "حفظ الغلاف"
        : target
          ? "نقل الصور"
          : "حفظ وفصل الرسائل";
  const choose = (title: string, active: boolean, onPress: () => void) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active, disabled: busy }}
      disabled={busy}
      onPress={onPress}
      style={{
        minHeight: 44,
        justifyContent: "center",
        backgroundColor: active ? colors.accent : colors.secondary,
        borderRadius: 10,
        paddingHorizontal: 12,
      }}
    >
      <Text
        numberOfLines={2}
        style={[
          styles.actionText,
          { color: active ? colors.primary : colors.foreground },
        ]}
      >
        {active ? "✓ " : ""}
        {title}
      </Text>
    </Pressable>
  );
  const pick = (value: NonNullable<typeof selected>) => {
    setSelected(value);
    setTarget(undefined);
    setExcluded([]);
    setFailed(false);
  };
  return (
    <>
      <View
        style={[styles.editorHeading, { borderBottomColor: colors.border }]}
      >
        <Icon name="edit-3" size={19} color={colors.primary} />
        <Text
          accessibilityRole="header"
          style={{
            color: colors.foreground,
            fontSize: 17,
            fontWeight: "800",
            flex: 1,
          }}
        >
          تعديل الحزمة
        </Text>
        <Text style={[styles.hintText, { color: colors.mutedForeground }]}>
          المرفقات: {group.media.length}
        </Text>
      </View>
      <ScrollView contentContainerStyle={{ padding: 14, gap: 10 }}>
        <Text style={[styles.hintText, { color: colors.foreground }]}>
          اختر الغلاف أو الإعلان الأساسي، أو حدّد المرفقات للفصل أو النقل دون
          حذفها.
        </Text>
        {group.messages
          .filter((m) => m.textBody?.trim() || m.caption?.trim())
          .map((m) => (
            <View key={m.id}>
              {choose(
                `الإعلان الأساسي: ${m.textBody?.trim() || m.caption?.trim()}`,
                selected?.primaryAd
                  ? selected.id === m.id
                  : m.bundlePrimaryAdId === m.id,
                () => pick({ id: m.id, primaryAd: true }),
              )}
            </View>
          ))}
        {bundleMembers.map((member, i) => {
          const detach = excluded.includes(member.messageId);

          const message = group.messages.find((m) => m.id === member.messageId);
          const messageText =
            message?.textBody?.trim() || message?.caption?.trim();
          return (
            <View
              key={member.messageId}
              style={[
                styles.bundleMember,
                {
                  backgroundColor: colors.card,
                  borderColor: detach ? colors.warning : colors.border,
                },
              ]}
            >
              <Pressable
                accessibilityRole="checkbox"
                accessibilityLabel={`فصل الرسالة ${i + 1} مع ${member.files.length} من الوسائط`}
                accessibilityState={{ checked: detach }}
                aria-checked={detach}
                disabled={
                  busy ||
                  Boolean(message?.movedFromBundleId) ||
                  (!detach && excluded.length >= 50)
                }
                style={styles.memberHeading}
                onPress={() => {
                  setFailed(false);
                  setSelected(undefined);
                  if (detach && excluded.length === 1) setTarget(undefined);
                  setExcluded((ids) =>
                    detach
                      ? ids.filter((id) => id !== member.messageId)
                      : [...ids, member.messageId],
                  );
                }}
              >
                <View
                  style={[
                    styles.selectCheckbox,
                    {
                      backgroundColor: detach ? colors.warning : colors.card,
                      borderColor: detach
                        ? colors.warning
                        : colors.controlBorder,
                    },
                  ]}
                >
                  {detach && (
                    <Icon
                      name="check"
                      size={15}
                      color={colors.warningForeground}
                    />
                  )}
                </View>
                <Text
                  style={[
                    styles.actionText,
                    { color: colors.foreground, flex: 1 },
                  ]}
                >{`رسالة ${i + 1} · المرفقات: ${member.files.length}`}</Text>
                <Text
                  style={[
                    styles.actionText,
                    { color: detach ? colors.warning : colors.primary },
                  ]}
                >
                  {message?.movedFromBundleId
                    ? "منقولة"
                    : detach
                      ? target
                        ? "ستنقل"
                        : "ستُفصل"
                      : "تحديد"}
                </Text>
              </Pressable>

              {messageText ? (
                <Text
                  numberOfLines={2}
                  style={[styles.hintText, { color: colors.mutedForeground }]}
                >
                  {messageText}
                </Text>
              ) : null}
              <View style={styles.inlinePhotoStrip}>
                {member.files.map((item, j) =>
                  item.downloadStatus !== "stored" || !item.url ? (
                    <View
                      key={item.id}
                      style={[
                        styles.memberThumb,
                        { backgroundColor: colors.secondary },
                      ]}
                    >
                      <Text
                        style={[
                          styles.hintText,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        غير متاح
                      </Text>
                    </View>
                  ) : (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      accessibilityLabel={`معاينة مرفق ${j + 1} من الرسالة ${i + 1}`}
                      onPress={() =>
                        onOpenMedia(
                          lightboxItems,
                          lightboxItems.findIndex(
                            (media) => media.id === item.id,
                          ),
                        )
                      }
                      style={[
                        styles.memberThumb,
                        { backgroundColor: colors.secondary },
                      ]}
                    >
                      {item.mediaType !== "image" &&
                      item.mediaType !== "video" ? (
                        <Icon
                          name={
                            item.mediaType === "audio"
                              ? "volume-2"
                              : "file-text"
                          }
                          size={20}
                          color={colors.primary}
                        />
                      ) : item.mediaType === "video" ||
                        brokenImageIds[item.id] ? (
                        <Icon
                          name={
                            item.mediaType === "video" ? "play" : "wifi-off"
                          }
                          size={20}
                          color={colors.primary}
                        />
                      ) : (
                        <Image
                          source={{
                            uri: mediaUrlForApp(
                              item.thumbnailUrl || item.url || "",
                            ),
                          }}
                          style={styles.inlineThumbImg}
                          onError={() => markImageBroken(item.id)}
                          contentFit="contain"
                        />
                      )}
                    </Pressable>
                  ),
                )}
              </View>
              {member.files.map((file, j) =>
                file.mediaType === "image" &&
                file.downloadStatus === "stored" ? (
                  <View key={file.id}>
                    {choose(
                      `غلاف الحزمة · صورة ${i + 1}.${j + 1}`,
                      (selected?.coverMediaId ??
                        group.messages[0]?.bundleCoverMediaId) === file.id,
                      () =>
                        pick({ id: member.messageId, coverMediaId: file.id }),
                    )}
                  </View>
                ) : null,
              )}
              {message?.movedFromBundleId
                ? choose(
                    "إعادة إلى الحزمة الأصلية",
                    Boolean(selected?.returnTo && selected.id === message.id),
                    () =>
                      pick({
                        id: message.id,
                        returnTo: message.movedFromBundleId!,
                      }),
                  )
                : null}
            </View>
          );
        })}
        {detachedCount && destinations.length ? (
          <>
            <Text style={[styles.hintText, { color: colors.foreground }]}>
              نقل الصور بلا نص إلى حزمة أخرى للمورّد نفسه؟
            </Text>
            {choose("فصل فقط", !target, () => setTarget(undefined))}
            {destinations.map((d) => (
              <View key={d.id}>
                {choose(d.label, target === d.id, () => setTarget(d.id))}
              </View>
            ))}
          </>
        ) : null}
      </ScrollView>
      <View style={[styles.editorFooter, { borderTopColor: colors.border }]}>
        <Text
          accessibilityLiveRegion="polite"
          style={[
            styles.hintText,
            { color: failed ? colors.destructive : colors.foreground },
          ]}
        >
          {failed
            ? "تعذّر الحفظ. تحقّق من المورّد ومن بقاء رسالتين في الحزمة عند النقل."
            : selected
              ? label
              : target
                ? `سيُنقل ${detachedCount} من المرفقات`
                : detachedCount
                  ? `سيُفصل عند الحفظ: ${detachedMembers.length} من الرسائل · ${detachedCount} من المرفقات${excluded.length >= 50 ? " (الحد الأقصى)" : ""}`
                  : "لم تُحدّد تغييرات"}
        </Text>
        <View style={styles.editorActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled, busy }}
            disabled={disabled}
            onPress={async () => {
              setFailed(false);
              if (
                !(await onSave(
                  selected
                    ? [selected.id]
                    : detachedMembers.map((member) => member.messageId),
                  selected ?? (target ? { moveToBundleId: target } : undefined),
                ))
              )
                setFailed(true);
            }}
            style={({ pressed }) => [
              styles.editorButton,
              {
                flex: 1,
                backgroundColor: disabled ? colors.disabled : colors.primary,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            {busy ? (
              <ActivityIndicator
                size="small"
                color={colors.disabledForeground}
              />
            ) : null}
            <Text
              style={[
                styles.actionText,
                {
                  color: disabled
                    ? colors.disabledForeground
                    : colors.primaryForeground,
                },
              ]}
            >
              {busy ? "جارٍ الحفظ…" : label}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={onCancel}
            style={({ pressed }) => [
              styles.editorButton,
              {
                backgroundColor: colors.background,
                borderColor: colors.controlBorder,
                borderWidth: 1,
                opacity: busy || pressed ? 0.6 : 1,
              },
            ]}
          >
            <Text style={[styles.actionText, { color: colors.foreground }]}>
              إلغاء التعديل
            </Text>
          </Pressable>
        </View>
      </View>
    </>
  );
}
const styles = StyleSheet.create({
  compactCard: {
    borderWidth: 1,
    borderRadius: 13,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 4,
  },
  compactTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  compactSenderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  compactDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    flexShrink: 0,
  },
  compactSender: {
    fontSize: 13,
    fontWeight: "700",
    flexShrink: 1,
  },
  compactBody: {
    fontSize: 14,
    lineHeight: 22,
    textAlign: "right",
  },
  metaMuted: {
    fontSize: 12,
    flexShrink: 0,
  },
  expandHint: {
    fontSize: 12,
    fontWeight: "800",
  },
  priceRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    alignItems: "center",
    justifyContent: "space-between",
  },
  headline: { fontSize: 15, fontWeight: "700", textAlign: "right" },
  collapse: {
    minHeight: 44,
    minWidth: 50,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 4,
  },
  price: { fontSize: 15, fontWeight: "800", textAlign: "right" },
  card: {
    borderRadius: 16,
    padding: 10,
    gap: 7,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  headerStart: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minHeight: 44,
    minWidth: 0,
  },

  selectCheckbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  senderMeta: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },

  senderName: {
    fontSize: 14,
    fontWeight: "800",
    textAlign: "right",
    flexShrink: 1,
  },

  timeText: {
    fontSize: 13,
    textAlign: "right",
  },
  singleMediaFrame: {
    width: "100%",
    aspectRatio: 1.72,
    maxHeight: 270,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
    position: "relative",
  },
  singleMediaImage: {
    width: "100%",
    height: "100%",
  },
  mediaGridColumn: {
    gap: 6,
  },
  mediaGridRow: {
    flexDirection: "row",
    gap: 6,
  },
  gridTile: {
    flex: 1,
    minWidth: 0,
    aspectRatio: 1.24,
    maxHeight: 190,
    borderRadius: 11,
    overflow: "hidden",
    position: "relative",
  },

  gridTileImage: {
    width: "100%",
    height: "100%",
  },
  videoFallbackFill: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    padding: 8,
  },
  videoLabel: {
    fontSize: 12,
    fontWeight: "700",
  },
  videoChipText: {
    fontSize: 12,
    fontWeight: "700",
  },
  playBadgeOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.22)",
  },
  playBadgeCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(0,0,0,0.68)",
    alignItems: "center",
    justifyContent: "center",
  },
  playBadgeCircleSmall: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: "rgba(0,0,0,0.68)",
    alignItems: "center",
    justifyContent: "center",
  },
  moreCountOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0,0,0,0.58)",
    alignItems: "center",
    justifyContent: "center",
  },
  moreCountText: {
    fontSize: 20,
    fontWeight: "800",
  },
  attachmentsList: {
    gap: 6,
  },
  attachmentRow: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  attachmentLabel: {
    flex: 1,
    fontSize: 12,
    fontWeight: "700",
    textAlign: "right",
  },
  attachmentAction: {
    fontSize: 12,
    fontWeight: "800",
  },
  inlineNotice: {
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  inlineNoticeText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    textAlign: "right",
  },
  center: { alignItems: "center", justifyContent: "center" },
  actionText: { fontSize: 13, fontWeight: "700", flexShrink: 1 },
  recovery: { borderRadius: 12, padding: 10, gap: 8 },
  recoveryLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  recoveryButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    minHeight: 44,
    borderWidth: 1,
    gap: 6,
  },
  warningBox: { padding: 10, borderRadius: 10, fontSize: 13, lineHeight: 20 },
  bodyText: {
    fontSize: 15,
    lineHeight: 24,
    textAlign: "right",
  },
  expandToggle: {
    minWidth: 44,
    minHeight: 44,
    justifyContent: "center",
    alignSelf: "flex-start",
    paddingVertical: 2,
  },
  emptyText: {
    fontSize: 13,
    textAlign: "right",
  },
  associationCard: {
    borderTopWidth: 1,
    paddingTop: 6,
    gap: 4,
  },
  savedAssociationsCard: {
    borderWidth: 1,
    borderRadius: 13,
    padding: 6,
    gap: 8,
  },
  savedAssociationItem: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
    gap: 7,
  },
  savedAssociationPreview: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "right",
  },
  savedAssociationThumbWrap: {
    width: 44,
    height: 44,
    borderRadius: 8,
    borderWidth: 1,
    overflow: "hidden",
  },
  savedAssociationThumbMore: {
    width: 44,
    height: 44,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  undoAssociationButton: {
    alignSelf: "flex-start",
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  undoAssociationLabel: {
    fontSize: 12,
    fontWeight: "800",
  },
  bundleHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    justifyContent: "space-between",
  },
  bundleCount: { flexDirection: "row", alignItems: "center", gap: 6 },
  associationTitle: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "800",
    textAlign: "right",
    flexShrink: 1,
  },
  inlineHeaderTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  inlineSuggestionBody: {
    gap: 6,
  },
  inlinePhotoStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  inlineThumbWrap: {
    width: "31.5%",
    aspectRatio: 1,
    maxHeight: 145,
    borderRadius: 9,
    borderWidth: 1.5,
    overflow: "hidden",
    position: "relative",
  },
  inlineThumbImg: {
    width: "100%",
    height: "100%",
  },
  inlineThumbCheck: {
    width: 22,
    height: 22,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  corner: {
    position: "absolute",
    top: 0,
    left: 0,
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  inlineActionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  inlineAcceptBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 9,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingHorizontal: 10,
  },
  inlineAcceptLabel: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: 12,
    fontWeight: "800",
  },
  inlineSecondaryBtn: {
    minHeight: 44,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  inlineSecondaryLabel: {
    fontSize: 12,
    fontWeight: "700",
  },
  inlineRejectBtn: {
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: 9,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  detachedStrip: {
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  reincludeBtn: {
    minHeight: 44,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 10,
  },
  reincludeLabel: {
    fontSize: 12,
    fontWeight: "800",
  },
  savedHeaderControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  editBundleButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
    borderRadius: 12,
    minHeight: 44,
    borderWidth: 1,
    gap: 6,
  },
  editorHeading: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
    borderBottomWidth: 1,
  },
  editorFooter: {
    borderTopWidth: 1,
    paddingHorizontal: 14,
    paddingTop: 10,
    gap: 8,
  },
  editorActions: { flexDirection: "row", gap: 8 },
  editorButton: {
    minHeight: 46,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 12,
  },
  bundleMember: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingBottom: 8,
    gap: 5,
  },
  memberHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: 44,
  },
  memberThumb: {
    width: 68,
    height: 68,
    borderRadius: 9,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  associationSubtitle: {
    fontSize: 13,
    lineHeight: 16,
    textAlign: "right",
  },
  associationHandoffLink: {
    fontSize: 12,
    fontWeight: "800",
  },
  hintText: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "right",
  },
  footerRow: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 7,
  },
  activeJobRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  activeJobLabel: { flexShrink: 1, fontSize: 13, fontWeight: "700" },
  linkedFooterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  linkedActionBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 11,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 12,
  },
  linkedActionLabel: {
    fontSize: 12,
    fontWeight: "800",
  },
  reanalyzeBtn: {
    minHeight: 44,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  reanalyzeLabel: {
    fontSize: 12,
    fontWeight: "700",
  },
  primaryCta: {
    minHeight: 44,
    borderRadius: 11,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingHorizontal: 12,
  },
  primaryCtaLabel: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: 14,
    fontWeight: "800",
  },
  blockerText: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "right",
  },
});
