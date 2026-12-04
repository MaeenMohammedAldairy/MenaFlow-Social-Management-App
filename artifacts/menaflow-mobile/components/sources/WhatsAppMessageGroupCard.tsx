import React, { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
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
import {
  describeMediaDownloadFailure,
  isExpiredWhatsAppMediaFailure,
} from "@/lib/whatsapp-media-failure-copy";
import {
  canConvertWhatsAppMessageGroup,
  describeAssociationReasonAr,
  isShortTextInquiry,
  translateLinkedPostStatusAr,
  whatsAppGroupConversionBlocker,
  type DisplayedWhatsAppMessageGroup,
} from "@/lib/source-message-groups";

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
  onAssociationDecision: (
    sourceMessageId: string,
    candidateMessageId: string,
    decision: "accepted" | "rejected",
  ) => void;
  onUndoAssociation: (firstMessageId: string, secondMessageId: string) => void;
  canLoadMorePreviews?: boolean;
  loadingMorePreviews?: boolean;
  onLoadMorePreviews?: () => void;
};

function describeAssociationEndpoint(
  text: string | null,
  hasMedia: boolean,
  timestamp: string | null,
): string {
  const trimmed = text?.trim() ?? "";
  const content = trimmed
    ? `«${trimmed.slice(0, 100)}${trimmed.length > 100 ? "…" : ""}»`
    : hasMedia
      ? "صورة أو وسيط مرفق"
      : "رسالة بلا نص";
  const time =
    formatArabicRelativeTime(timestamp) ?? formatArabicDateTime(timestamp);
  return time ? `${content} · ${time}` : content;
}

export function WhatsAppMessageGroupCard({
  group,
  convertingMessageIds,
  selectionMode = false,
  selected = false,
  onToggleSelect,
  onPreview,
  onOpenMedia,
  onAddToProductReview,
  onOpenLinkedProducts,
  associationDecisionPending,
  onAssociationDecision,
  onUndoAssociation,
  canLoadMorePreviews = false,
  loadingMorePreviews = false,
  onLoadMorePreviews,
}: Props) {
  const colors = useColors();
  const [textExpanded, setTextExpanded] = useState(false);
  const [savedAssociationsExpanded, setSavedAssociationsExpanded] = useState(false);
  const [suggestionsExpanded, setSuggestionsExpanded] = useState(false);
  const showSavedAssociationItems =
    group.acceptedContentAssociations.length <= 1 || savedAssociationsExpanded;
  const visibleSuggestions = suggestionsExpanded
    ? group.associationSuggestions
    : group.associationSuggestions.slice(0, 2);
  const hiddenSuggestionCount =
    group.associationSuggestions.length - visibleSuggestions.length;
  const [inquiryExpanded, setInquiryExpanded] = useState(false);
  const [brokenImageIds, setBrokenImageIds] = useState<Record<string, boolean>>(
    {},
  );
  const markImageBroken = (id: string) =>
    setBrokenImageIds((curr) => (curr[id] ? curr : { ...curr, [id]: true }));

  const sourceMessage =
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
      (message) =>
        (message.extractionJobOutcome as string | null | undefined) ===
        "quota_paused",
    );

  // Build ordered tappable media list for the multi-media lightbox
  const lightboxItems = useMemo<LightboxMediaItem[]>(
    () =>
      group.media
        .filter(({ item }) => item.downloadStatus === "stored" && Boolean(item.url))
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
    () =>
      group.media.filter(
        ({ item }) =>
          item.downloadStatus === "stored" &&
          Boolean(item.url) &&
          (item.mediaType === "image" || item.mediaType === "video"),
      ),
    [group.media],
  );
  const otherMedia = useMemo(
    () =>
      group.media.filter(
        ({ item }) =>
          !(
            item.downloadStatus === "stored" &&
            Boolean(item.url) &&
            (item.mediaType === "image" || item.mediaType === "video")
          ),
      ),
    [group.media],
  );

  const compactInquiry = isShortTextInquiry(group);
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

  // Compact row for short text-only chat inquiries (never affects wholesale offers with photos or long specs)
  if (compactInquiry && !inquiryExpanded && !selectionMode) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`رسالة نصية قصيرة من ${group.senderName}: ${group.text}`}
        onPress={() => setInquiryExpanded(true)}
        style={({ pressed }) => [
          styles.compactCard,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <View style={styles.compactTop}>
          <View style={styles.compactSenderRow}>
            <View
              style={[
                styles.compactDot,
                { backgroundColor: colors.mutedForeground },
              ]}
            />
            <Text
              numberOfLines={1}
              style={[styles.compactSender, { color: colors.foreground }]}
            >
              {group.senderName}
            </Text>
            <Text style={[styles.metaMuted, { color: colors.mutedForeground }]}>
              · {timeLabel}
            </Text>
          </View>
          <Text style={[styles.expandHint, { color: colors.primary }]}>
            توسيع
          </Text>
        </View>
        <Text
          numberOfLines={2}
          style={[styles.compactBody, { color: colors.mutedForeground }]}
        >
          {group.text}
        </Text>
      </Pressable>
    );
  }

  // Decide at most ONE primary status pill (zero pill clutter!)
  const primaryStatus: {
    label: string;
    tone: "green" | "amber" | "red" | "blue" | "muted";
  } | null = (() => {
    if (group.mediaFailed) return { label: "تعذر تحميل وسيط", tone: "red" };
    if (jobStatus === "failed") return { label: "فشل التحليل", tone: "red" };
    if (quotaPaused) return { label: "متوقّف للحصة", tone: "amber" };
    if (jobStatus === "processing" || jobStatus === "pending") {
      return { label: "جارٍ التحليل", tone: "blue" };
    }
    if (jobStatus === "waiting_media" || group.mediaPending) {
      return { label: "جارٍ تحميل الوسائط", tone: "amber" };
    }
    if (group.associationSuggestions.length > 0 || jobStatus === "waiting_association") {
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
    if (group.mediaExpired) {
      return { label: "وسائط منتهية", tone: "amber" };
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
    return null;
  })();

  const isLongText =
    group.text.length > 170 || group.text.split("\n").length > 4;
  const isJobActive =
    jobStatus === "processing" ||
    jobStatus === "pending" ||
    jobStatus === "waiting_media";
  const selectable = selectionMode && canConvert && Boolean(sourceMessageId);
  const handleSelectPress = () => {
    if (selectable && sourceMessageId) {
      if (Platform.OS !== "web") {
        void Haptics.selectionAsync().catch(() => {});
      }
      onToggleSelect?.(sourceMessageId);
    }
  };

  return (
    <Pressable
      accessibilityRole={selectionMode ? "checkbox" : undefined}
      accessibilityState={
        selectionMode ? { checked: selected, disabled: !selectable } : undefined
      }
      disabled={!selectionMode || !selectable}
      onPress={selectionMode ? handleSelectPress : undefined}
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: colors.card,
          borderColor: selected
            ? colors.primary
            : group.mediaFailed || jobStatus === "failed"
              ? colors.destructive
              : group.mediaExpired || group.mediaPending ||
                  group.associationSuggestions.length > 0
                ? colors.warning
                : colors.border,
          borderWidth: selected ? 1.5 : 1,
          opacity: selectionMode && selectable && pressed ? 0.88 : 1,
        },
      ]}
    >
      {/* Layer 1: Clean Header (Sender + Neutral Badge + Time + Max 1 Status Pill) */}
      <View style={styles.headerRow}>
        <View style={styles.headerStart}>
          {selectionMode ? (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityLabel={`تحديد رسالة ${group.senderName}`}
              accessibilityState={{ checked: selected, disabled: !selectable }}
              disabled={!selectable}
              hitSlop={12}
              onPress={handleSelectPress}
              style={[
                styles.selectCheckbox,
                {
                  borderColor: selected
                    ? colors.primary
                    : colors.controlBorder,
                  backgroundColor: selected
                    ? colors.primary
                    : colors.background,
                  opacity: selectable ? 1 : 0.35,
                },
              ]}
            >
              {selected ? (
                <Icon name="check" size={13} color={colors.primaryForeground} />
              ) : null}
            </Pressable>
          ) : null}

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
            <View style={styles.senderLine}>
              <Text
                numberOfLines={1}
                style={[styles.senderName, { color: colors.foreground }]}
              >
                {group.senderName}
              </Text>
              {senderBadgeLabel ? (
                <View
                  style={[
                    styles.rolePill,
                    {
                      backgroundColor:
                        group.senderRole === "merchant"
                          ? colors.accent
                          : colors.secondary,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.rolePillText,
                      {
                        color:
                          group.senderRole === "merchant"
                            ? colors.accentForeground
                            : colors.mutedForeground,
                      },
                    ]}
                  >
                    {senderBadgeLabel}
                  </Text>
                </View>
              ) : null}
            </View>
            <Text style={[styles.timeText, { color: colors.mutedForeground }]}>
              {timeLabel}
              {group.messages.length > 1
                ? ` · ${formatArabicNumber(group.messages.length)} رسائل مجمّعة`
                : ""}
            </Text>
          </View>
        </View>

        <View style={styles.headerEnd}>
          {primaryStatus ? (
            <StatusPill label={primaryStatus.label} tone={primaryStatus.tone} />
          ) : null}
          {compactInquiry && inquiryExpanded ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setInquiryExpanded(false)}
              hitSlop={6}
            >
              <Text style={[styles.expandHint, { color: colors.mutedForeground }]}>
                طيّ
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* Layer 2: Adaptive Visual Media Grid (Photos + Videos) */}
      {visualMedia.length === 1 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            selectionMode
              ? `تحديد رسالة ${group.senderName}`
              : visualMedia[0].item.mediaType === "video"
                ? "معاينة الفيديو"
                : "معاينة الصورة"
          }
          onPress={() =>
            selectionMode
              ? handleSelectPress()
              : openLightboxAt(visualMedia[0].item.id, visualMedia[0].item.url)
          }
          style={[
            styles.singleMediaFrame,
            { backgroundColor: colors.secondary, borderColor: colors.border },
          ]}
        >
          {brokenImageIds[visualMedia[0].item.id] ? (
            <View style={styles.videoFallbackFill}>
              <Icon name="wifi-off" size={22} color={colors.mutedForeground} />
              <Text
                style={[styles.videoLabel, { color: colors.mutedForeground }]}
              >
                تعذّر تحميل معاينة الصورة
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
              contentFit="cover"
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
          {visualMedia[0].item.mediaType === "video" ? (
            <View style={styles.playBadgeOverlay}>
              <View style={styles.playBadgeCircle}>
                <Icon name="play" size={18} color={colors.mediaOverlayForeground} />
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
            fullWidth: boolean,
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
                  selectionMode
                    ? `تحديد رسالة ${group.senderName}`
                    : item.mediaType === "video"
                      ? `معاينة الفيديو ${index + 1}`
                      : `معاينة الصورة ${index + 1}`
                }
                onPress={() =>
                  selectionMode
                    ? handleSelectPress()
                    : openLightboxAt(item.id, item.url)
                }
                style={[
                  styles.gridTile,
                  fullWidth ? styles.gridTileFull : styles.gridTileFlex,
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
                      تعذّر العرض
                    </Text>
                  </View>
                ) : item.mediaType === "image" || item.thumbnailUrl ? (
                  <Image
                    source={{
                      uri: mediaUrlForApp(item.thumbnailUrl || item.url || ""),
                    }}
                    onError={() => markImageBroken(item.id)}
                    style={styles.gridTileImage}
                    contentFit="cover"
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
                {item.mediaType === "video" && extraCount === 0 ? (
                  <View style={styles.playBadgeOverlay}>
                    <View style={styles.playBadgeCircleSmall}>
                      <Icon name="play" size={14} color={colors.mediaOverlayForeground} />
                    </View>
                  </View>
                ) : null}
                {extraCount > 0 ? (
                  <View style={styles.moreCountOverlay}>
                    <Text style={[styles.moreCountText, { color: colors.mediaOverlayForeground }]}>
                      +{formatArabicNumber(extraCount)}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          };

          if (tiles.length === 2) {
            return (
              <View style={styles.mediaGridColumn}>
                <View style={styles.mediaGridRow}>
                  {renderGridTile(tiles[0], 0, false)}
                  {renderGridTile(tiles[1], 1, false)}
                </View>
              </View>
            );
          }

          if (tiles.length === 3) {
            return (
              <View style={styles.mediaGridColumn}>
                {renderGridTile(tiles[0], 0, true)}
                <View style={styles.mediaGridRow}>
                  {renderGridTile(tiles[1], 1, false)}
                  {renderGridTile(tiles[2], 2, false)}
                </View>
              </View>
            );
          }

          return (
            <View style={styles.mediaGridColumn}>
              <View style={styles.mediaGridRow}>
                {renderGridTile(tiles[0], 0, false)}
                {renderGridTile(tiles[1], 1, false)}
              </View>
              <View style={styles.mediaGridRow}>
                {renderGridTile(tiles[2], 2, false)}
                {renderGridTile(tiles[3], 3, false)}
              </View>
            </View>
          );
        })()
      ) : null}

      {/* Non-visual Attachments (Documents, Audio, or Failed/Pending media) */}
      {otherMedia.length > 0 ? (
        <View style={styles.attachmentsList}>
          {otherMedia.map(({ item, message }) => {
            const isStored = item.downloadStatus === "stored" && Boolean(item.url);
            const isExpired = item.downloadStatus === "failed" &&
              isExpiredWhatsAppMediaFailure({
                failureReason: item.failureReason ?? message.mediaDownloadError,
                messageTimestamp: message.messageTimestamp,
              });
            const isPending = item.downloadStatus !== "failed" &&
              item.downloadStatus !== "stored";
            const unavailableColor = isExpired || isPending
              ? colors.warning
              : colors.destructive;
            const unavailableBackground = isExpired || isPending
              ? colors.warningSoft
              : colors.destructiveSoft;
            const isDoc = item.mediaType === "document";
            const isAudio = item.mediaType === "audio";
            const iconName = !isStored
              ? isExpired || isPending ? "clock" : "wifi-off"
              : isDoc
                ? "file-text"
                : isAudio
                  ? "volume-2"
                  : "image";
            const label = !isStored
              ? item.downloadStatus === "stored"
                ? "الرابط غير متاح"
                : describeMediaDownloadFailure({
                    downloadStatus: item.downloadStatus,
                    failureReason: item.failureReason ?? message.mediaDownloadError,
                    messageTimestamp: message.messageTimestamp,
                  })
              : item.fileName ||
                (isDoc
                  ? "مستند مرفق"
                  : isAudio
                    ? "رسالة صوتية"
                    : item.accessError
                      ? "الرابط غير متاح"
                      : item.mediaType);

            return (
              <Pressable
                key={item.id}
                accessibilityRole={isStored ? "button" : "text"}
                disabled={!isStored}
                onPress={() => isStored && openLightboxAt(item.id, item.url)}
                style={[
                  styles.attachmentRow,
                  {
                    backgroundColor: !isStored
                      ? unavailableBackground
                      : colors.background,
                    borderColor: !isStored
                      ? unavailableColor
                      : colors.border,
                  },
                ]}
              >
                <Icon
                  name={iconName}
                  size={16}
                  color={!isStored ? unavailableColor : colors.primary}
                />
                <Text
                  numberOfLines={1}
                  style={[
                    styles.attachmentLabel,
                    { color: !isStored ? unavailableColor : colors.foreground },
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
          <Text style={[styles.inlineNoticeText, { color: colors.warning }]}>
            {`انتهت صلاحية ${formatArabicNumber(group.expiredMediaCount)} من وسائط واتساب؛ لن تدخل الوسائط المنتهية في اقتراح الربط.`}
            {group.text.trim() || group.media.some(({ item }) => item.downloadStatus === "stored")
              ? " النص والوسائط المخزنة الأخرى ما زالت متاحة للمراجعة."
              : " لا يوجد نص أو وسيط مخزّن متاح في هذه الرسالة."}
          </Text>
        </View>
      ) : null}
      {group.mediaPending ? (
        <View
          style={[styles.inlineNotice, { backgroundColor: colors.warningSoft }]}
        >
          <Icon name="clock" size={15} color={colors.warning} />
          <Text style={[styles.inlineNoticeText, { color: colors.warning }]}>
            جارٍ تنزيل بعض الوسائط؛ لن تُستخدم كمرشح للربط حتى تُحفظ، وستُعاد مراجعة الاقتراحات بعد اكتمال التنزيل.
          </Text>
        </View>
      ) : null}
      {group.mediaFailed ? (
        <View
          style={[
            styles.inlineNotice,
            { backgroundColor: colors.destructiveSoft },
          ]}
        >
          <Icon name="wifi-off" size={15} color={colors.destructive} />
          <Text
            style={[styles.inlineNoticeText, { color: colors.destructive }]}
          >
            تعذّر تحميل بعض الوسائط غير المنتهية؛ لا تدخل اقتراحات الربط حتى تُحفظ، ويمكن إعادة محاولة المزامنة إذا ظل مصدرها متاحًا.
          </Text>
        </View>
      ) : null}

      {/* Layer 3: Text Body (4-line clamp with smooth Expand / Collapse) */}
      {group.text ? (
        <View style={styles.bodyWrap}>
          <Text
            numberOfLines={isLongText && !textExpanded ? 4 : undefined}
            style={[styles.bodyText, { color: colors.foreground }]}
          >
            {group.text}
          </Text>
          {isLongText ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setTextExpanded((v) => !v)}
              hitSlop={6}
              style={styles.expandToggle}
            >
              <Text style={[styles.expandHint, { color: colors.primary }]}>
                {textExpanded ? "عرض أقل" : "عرض المزيد"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : visualMedia.length === 0 && otherMedia.length === 0 ? (
        <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
          لا يوجد نص في هذه الرسالة
        </Text>
      ) : null}

      {/* Layer 4A: Association Suggestion Sub-card */}
      {group.associationSuggestions.length > 0 ? (
        <View
          style={[
            styles.associationCard,
            {
              backgroundColor: colors.warningSoft,
              borderColor: colors.warning,
            },
          ]}
        >
          <View style={styles.associationHeader}>
            <Icon name="link-2" size={15} color={colors.warning} />
            <Text style={[styles.associationTitle, { color: colors.foreground }]}>
              هل ترتبط هذه الرسالة برسالة مجاورة؟
            </Text>
          </View>

          {visibleSuggestions.map((suggestion) => {
            const actionKey = `${suggestion.sourceMessageId}:${suggestion.candidateMessageId}`;
            const pending = associationDecisionPending === actionKey;
            const previewMediaStatus = suggestion.previewMedia.reduce(
              (counts, { item, message }) => {
                if (item.downloadStatus === "pending") counts.pending += 1;
                if (item.downloadStatus === "failed") {
                  if (isExpiredWhatsAppMediaFailure({
                    failureReason: item.failureReason ?? message.mediaDownloadError,
                    messageTimestamp: message.messageTimestamp,
                  })) {
                    counts.expired += 1;
                  } else {
                    counts.failed += 1;
                  }
                }
                return counts;
              },
              { pending: 0, expired: 0, failed: 0 },
            );
            const previewMediaStatusCopy = [
              previewMediaStatus.expired > 0
                ? `منتهية: ${formatArabicNumber(previewMediaStatus.expired)}`
                : null,
              previewMediaStatus.pending > 0
                ? `قيد التنزيل: ${formatArabicNumber(previewMediaStatus.pending)}`
                : null,
              previewMediaStatus.failed > 0
                ? `تعذّر تحميلها: ${formatArabicNumber(previewMediaStatus.failed)}`
                : null,
            ].filter(Boolean).join(" · ");

            return (
              <View
                key={`${suggestion.sourceMessageId}:${suggestion.candidateGroupKey}`}
                style={styles.suggestionItem}
              >
                <Text
                  style={[
                    styles.associationDesc,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {describeAssociationReasonAr(suggestion.reason)}
                </Text>

                <Text
                  style={[
                    styles.associationDesc,
                    { color: colors.foreground, fontWeight: "700" },
                  ]}
                >
                  {suggestion.previewSide === "source"
                    ? "الرسالة الأخرى المرشحة:"
                    : "الرسالة المرشحة:"}
                </Text>
                {suggestion.previewMedia.length > 0 ? (
                  <View style={styles.candidateStrip}>
                    {suggestion.previewMedia.slice(0, 4).map(({ item }) =>
                      item.downloadStatus === "stored" &&
                      item.mediaType === "image" &&
                      item.url ? (
                        <Pressable
                          key={item.id}
                          accessibilityRole="button"
                          accessibilityLabel="معاينة الصورة المقترحة"
                          onPress={() => item.url && onPreview(item.url)}
                        >
                          <Image
                            source={{
                              uri: mediaUrlForApp(
                                item.thumbnailUrl || item.url,
                              ),
                            }}
                            style={styles.candidateThumb}
                            contentFit="cover"
                            cachePolicy="memory-disk"
                            transition={140}
                          />
                        </Pressable>
                      ) : (
                        <View
                          key={item.id}
                          style={[
                            styles.candidateThumbPlaceholder,
                            { backgroundColor: colors.card },
                          ]}
                        >
                          <Icon
                            name={
                              item.mediaType === "video"
                                ? "play"
                                : "file-text"
                            }
                            size={16}
                            color={colors.primary}
                          />
                        </View>
                      ),
                    )}
                    {suggestion.previewMedia.length > 4 ? (
                      <View
                        style={[
                          styles.candidateThumbPlaceholder,
                          { backgroundColor: colors.card },
                        ]}
                      >
                        <Text
                          style={[
                            styles.associationDesc,
                            { color: colors.primary, fontWeight: "700" },
                          ]}
                        >
                          +{formatArabicNumber(suggestion.previewMedia.length - 4)}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ) : suggestion.previewText ? (
                  <Text
                    numberOfLines={2}
                    style={[
                      styles.candidateQuote,
                      {
                        backgroundColor: colors.card,
                        color: colors.foreground,
                      },
                    ]}
                  >
                    «{suggestion.previewText}»
                  </Text>
                ) : (
                  <Text
                    style={[
                      styles.associationDesc,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    محتوى الرسالة الأخرى غير ظاهر في هذه الصفحة.
                  </Text>
                )}
                {previewMediaStatusCopy ? (
                  <Text
                    style={[
                      styles.associationDesc,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    حالة وسائط المعاينة: {previewMediaStatusCopy}
                  </Text>
                ) : null}
                {suggestion.previewSide === "candidate" &&
                suggestion.previewMedia.length === 0 &&
                suggestion.candidateMediaCount > 0 ? (
                  <View style={{ gap: 6 }}>
                    <Text
                      style={[
                        styles.associationDesc,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      يتوفر {formatArabicNumber(suggestion.candidateMediaCount)} وسيط مخزّن، لكن معاينته خارج الصفحة الحالية.
                    </Text>
                    {canLoadMorePreviews && onLoadMorePreviews ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={loadingMorePreviews}
                        onPress={onLoadMorePreviews}
                        style={({ pressed }) => [
                          styles.assocSecondaryBtn,
                          {
                            alignSelf: "flex-end",
                            borderColor: colors.border,
                            opacity: loadingMorePreviews ? 0.55 : pressed ? 0.85 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.assocSecondaryLabel,
                            { color: colors.primary },
                          ]}
                        >
                          {loadingMorePreviews
                            ? "جارٍ تحميل المعاينة…"
                            : "تحميل الصفحة التالية لعرض المعاينة"}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}

                <View style={styles.associationActions}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={Boolean(associationDecisionPending)}
                    onPress={() =>
                      onAssociationDecision(
                        suggestion.sourceMessageId,
                        suggestion.candidateMessageId,
                        "accepted",
                      )
                    }
                    style={({ pressed }) => [
                      styles.assocPrimaryBtn,
                      {
                        backgroundColor: colors.primary,
                        opacity: associationDecisionPending
                          ? 0.55
                          : pressed
                            ? 0.85
                            : 1,
                      },
                    ]}
                  >
                    {pending ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.primaryForeground}
                      />
                    ) : (
                      <Text
                        style={[
                          styles.assocPrimaryLabel,
                          { color: colors.primaryForeground },
                        ]}
                      >
                        نعم، اربطهما
                      </Text>
                    )}
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={Boolean(associationDecisionPending)}
                    onPress={() =>
                      onAssociationDecision(
                        suggestion.sourceMessageId,
                        suggestion.candidateMessageId,
                        "rejected",
                      )
                    }
                    style={({ pressed }) => [
                      styles.assocSecondaryBtn,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.controlBorder,
                        opacity: associationDecisionPending
                          ? 0.55
                          : pressed
                            ? 0.85
                            : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.assocSecondaryLabel,
                        { color: colors.foreground },
                      ]}
                    >
                      لا، منفصلتان
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
          {group.associationSuggestions.length > 2 ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setSuggestionsExpanded((current) => !current)}
              style={({ pressed }) => [
                styles.assocSecondaryBtn,
                {
                  alignSelf: "flex-end",
                  borderColor: colors.border,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Text
                style={[
                  styles.assocSecondaryLabel,
                  { color: colors.primary },
                ]}
              >
                {suggestionsExpanded
                  ? "إخفاء الاقتراحات الإضافية"
                  : `عرض ${formatArabicNumber(hiddenSuggestionCount)} اقتراحات ربط إضافية`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {!selectionMode && group.acceptedContentAssociations.length > 0 ? (
        <View
          style={[
            styles.savedAssociationsCard,
            { backgroundColor: colors.secondary, borderColor: colors.border },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            disabled={group.acceptedContentAssociations.length <= 1}
            onPress={() =>
              setSavedAssociationsExpanded((current) => !current)
            }
            style={[
              styles.associationHeader,
              { justifyContent: "space-between" },
            ]}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name="link-2" size={15} color={colors.primary} />
              <Text style={[styles.associationTitle, { color: colors.foreground }]}>
                روابط محفوظة في هذه المجموعة ({formatArabicNumber(group.acceptedContentAssociations.length)})
              </Text>
            </View>
            {group.acceptedContentAssociations.length > 1 ? (
              <Text style={[styles.assocSecondaryLabel, { color: colors.primary }]}>
                {showSavedAssociationItems ? "إخفاء" : "عرض"}
              </Text>
            ) : null}
          </Pressable>
          {showSavedAssociationItems ? group.acceptedContentAssociations.map((association) => {
            const actionKey = `undo:${association.firstMessageId}:${association.secondMessageId}`;
            const pending = associationDecisionPending === actionKey;
            const firstPreview = describeAssociationEndpoint(
              association.firstText,
              association.firstHasMedia,
              association.firstTimestamp,
            );
            const secondPreview = describeAssociationEndpoint(
              association.secondText,
              association.secondHasMedia,
              association.secondTimestamp,
            );
            return (
              <View
                key={`${association.firstMessageId}:${association.secondMessageId}`}
                style={[styles.savedAssociationItem, { borderTopColor: colors.border }]}
              >
                <Text style={[styles.savedAssociationPreview, { color: colors.foreground }]}>
                  ١ · {firstPreview}
                </Text>
                <Text style={[styles.savedAssociationPreview, { color: colors.foreground }]}>
                  ٢ · {secondPreview}
                </Text>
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
                          onPress: () =>
                            onUndoAssociation(
                              association.firstMessageId,
                              association.secondMessageId,
                            ),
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
                    <ActivityIndicator size="small" color={colors.destructive} />
                  ) : (
                    <Text style={[styles.undoAssociationLabel, { color: colors.destructive }]}>
                      إلغاء هذا الربط
                    </Text>
                  )}
                </Pressable>
              </View>
            );
          }) : null}
        </View>
      ) : null}

      {/* Needs-Text / Quota-Paused Warning */}
      {quotaPaused ? (
        <Text style={[styles.hintText, { color: colors.warning }]}>
          توقّف التحليل مؤقتًا لانتهاء حصة الذكاء الاصطناعي لهذا الشهر، ويُستأنف تلقائيًا.
        </Text>
      ) : needsText ? (
        <Text style={[styles.hintText, { color: colors.warning }]}>
          لم يُعثر على وصف واضح أو صورة مقروءة. راجع الصورة أو أعد المحاولة بعد التحقق من تفعيل قراءة الصور.
        </Text>
      ) : null}

      {/* Layer 4B: Clean Footer Action Bar */}
      {!selectionMode ? (
        <View
          style={[styles.footerRow, { borderTopColor: colors.border }]}
        >
          {isJobActive ? (
            <View style={styles.activeJobRow}>
              <ActivityIndicator size="small" color={colors.primary} />
              <Text style={[styles.activeJobLabel, { color: colors.primary }]}>
                {jobStatus === "waiting_media"
                  ? "بانتظار اكتمال تحميل الوسائط للتحليل…"
                  : "جارٍ تحليل الرسالة لاستخراج المنتج…"}
              </Text>
            </View>
          ) : group.postId || (coverage === "current" && Boolean(onOpenLinkedProducts)) ? (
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
                  {group.postId ? "عرض في المنتجات" : "عرض في المراجعة"}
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
                    : coverage === "current"
                      ? colors.background
                      : colors.primary,
                  borderColor:
                    coverage === "current"
                      ? colors.controlBorder
                      : "transparent",
                  borderWidth: coverage === "current" ? 1 : 0,
                  opacity: !converting && pressed ? 0.85 : 1,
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
                      : "sparkles"
                  }
                  size={15}
                  color={
                    coverage === "current"
                      ? colors.primary
                      : colors.primaryForeground
                  }
                />
              )}
              <Text
                style={[
                  styles.primaryCtaLabel,
                  {
                    color: converting
                      ? colors.disabledForeground
                      : coverage === "current"
                        ? colors.primary
                        : colors.primaryForeground,
                  },
                ]}
              >
                {converting
                  ? "جارٍ الإضافة للمراجعة…"
                  : jobStatus === "failed"
                    ? "إعادة محاولة التحليل"
                    : coverage === "changed" ||
                        coverage === "current" ||
                        coverage === "unknown"
                      ? "إعادة تحليل المنتج"
                      : "إضافة لمراجعة المنتجات"}
              </Text>
            </Pressable>
          ) : (
            <Text style={[styles.blockerText, { color: colors.mutedForeground }]}>
              {whatsAppGroupConversionBlocker(group) ??
                "هذه الرسالة غير مؤهلة للمراجعة الآن."}
            </Text>
          )}
        </View>
      ) : null}
    </Pressable>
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
    fontSize: 12.5,
    fontWeight: "700",
    flexShrink: 1,
  },
  compactBody: {
    fontSize: 12.5,
    lineHeight: 19,
    textAlign: "right",
  },
  metaMuted: {
    fontSize: 12,
    flexShrink: 0,
  },
  expandHint: {
    fontSize: 12.5,
    fontWeight: "800",
  },
  card: {
    borderRadius: 16,
    padding: 12,
    gap: 10,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
  },
  headerStart: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  headerEnd: {
    alignItems: "flex-end",
    gap: 4,
    flexShrink: 0,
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
  senderLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
  },
  senderName: {
    fontSize: 13.5,
    fontWeight: "800",
    textAlign: "right",
    flexShrink: 1,
  },
  rolePill: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  rolePillText: {
    fontSize: 12,
    fontWeight: "700",
  },
  timeText: {
    fontSize: 12,
    textAlign: "right",
  },
  singleMediaFrame: {
    width: "100%",
    height: 196,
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
    height: 124,
    borderRadius: 11,
    overflow: "hidden",
    position: "relative",
  },
  gridTileFull: {
    width: "100%",
    height: 148,
  },
  gridTileFlex: {
    flex: 1,
    minWidth: 0,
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
    padding: 12,
  },
  videoLabel: {
    fontSize: 12.5,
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
    minHeight: 42,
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
    fontSize: 12.5,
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
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "600",
    textAlign: "right",
  },
  bodyWrap: {
    gap: 4,
  },
  bodyText: {
    fontSize: 13.5,
    lineHeight: 22,
    textAlign: "right",
  },
  expandToggle: {
    alignSelf: "flex-start",
    paddingVertical: 2,
  },
  emptyText: {
    fontSize: 12.5,
    textAlign: "right",
  },
  associationCard: {
    borderWidth: 1,
    borderRadius: 13,
    padding: 10,
    gap: 8,
  },
  savedAssociationsCard: {
    borderWidth: 1,
    borderRadius: 13,
    padding: 10,
    gap: 8,
  },
  savedAssociationItem: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
    gap: 7,
  },
  savedAssociationPreview: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right",
  },
  undoAssociationButton: {
    alignSelf: "flex-start",
    minHeight: 34,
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
  associationHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  associationTitle: {
    fontSize: 12.5,
    fontWeight: "800",
    textAlign: "right",
    flex: 1,
  },
  suggestionItem: {
    gap: 8,
  },
  associationDesc: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right",
  },
  candidateStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  candidateThumb: {
    width: 60,
    height: 60,
    borderRadius: 9,
  },
  candidateThumbPlaceholder: {
    width: 60,
    height: 60,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  candidateQuote: {
    fontSize: 12,
    lineHeight: 18,
    borderRadius: 9,
    padding: 8,
    textAlign: "right",
  },
  associationActions: {
    flexDirection: "row",
    gap: 8,
  },
  assocPrimaryBtn: {
    flex: 1,
    minHeight: 40,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10,
  },
  assocPrimaryLabel: {
    fontSize: 12.5,
    fontWeight: "800",
  },
  assocSecondaryBtn: {
    flex: 1,
    minHeight: 40,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10,
  },
  assocSecondaryLabel: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  hintText: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right",
  },
  footerRow: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
  },
  activeJobRow: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  activeJobLabel: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  linkedFooterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  linkedActionBtn: {
    flex: 1,
    minHeight: 40,
    borderRadius: 11,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 12,
  },
  linkedActionLabel: {
    fontSize: 12.5,
    fontWeight: "800",
  },
  reanalyzeBtn: {
    minHeight: 40,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  reanalyzeLabel: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  primaryCta: {
    minHeight: 42,
    borderRadius: 11,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingHorizontal: 12,
  },
  primaryCtaLabel: {
    fontSize: 13,
    fontWeight: "800",
  },
  blockerText: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right",
  },
});
