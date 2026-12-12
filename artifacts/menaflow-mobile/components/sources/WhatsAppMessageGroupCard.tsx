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
import type { WhatsAppLinkReviewItem } from "@workspace/api-client-react";
import {
  canConvertWhatsAppMessageGroup,
  groupSavedWhatsAppAssociations,
  isShortTextInquiry,
  resolveWhatsAppMediaOwnerMessageId,
  translateLinkedPostStatusAr,
  whatsAppGroupConversionBlocker,
  type DisplayedWhatsAppMessageGroup,
  type SavedAssociationEndpoint,
} from "@/lib/source-message-groups";
import {
  absoluteLinkReviewMediaUrl,
  describeLinkRuleAr,
  linkEvidenceChips,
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
  onToggleBundleMember?: (
    bundleId: string,
    messageId: string,
    included: boolean,
  ) => void;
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
  hydratedLinkReviewsByPair,
  onDecideSuggestion,
  onToggleBundleMember,
  bundleMemberPendingKey,
  onUndoAssociation,
  onUndoAssociationPairs,
}: Props) {
  const colors = useColors();
  const [textExpanded, setTextExpanded] = useState(false);
  const [savedAssociationsExpanded, setSavedAssociationsExpanded] =
    useState(false);
  const [allSuggestionsExpanded, setAllSuggestionsExpanded] = useState(false);
  const [editingBundlePhotos, setEditingBundlePhotos] = useState(false);
  const [uncheckedPhotosByPair, setUncheckedPhotosByPair] = useState<
    Record<string, Record<string, true>>
  >({});
  const savedAssociations = useMemo(
    () => groupSavedWhatsAppAssociations(group),
    [group],
  );
  const showSavedAssociationItems =
    savedAssociations.length <= 1 || savedAssociationsExpanded;
  const pendingSuggestionCount = group.associationSuggestions.length;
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
  const bundlePhotoMembers = useMemo(() => {
    if (!group.contentBundleId) return [];
    const byOwner = new Map<
      string,
      { messageId: string; mediaId: string; uri: string; isVideo: boolean }
    >();
    for (const entry of visualMedia) {
      const ownerId = resolveWhatsAppMediaOwnerMessageId(entry);
      if (byOwner.has(ownerId)) continue;
      const rawUri = entry.item.thumbnailUrl || entry.item.url || "";
      if (!rawUri) continue;
      byOwner.set(ownerId, {
        messageId: ownerId,
        mediaId: entry.item.id,
        uri: mediaUrlForApp(rawUri),
        isVideo: entry.item.mediaType === "video",
      });
    }
    return [...byOwner.values()];
  }, [group.contentBundleId, visualMedia]);
  const canEditBundlePhotos = Boolean(
    group.contentBundleId &&
    onToggleBundleMember &&
    (bundlePhotoMembers.length >= 2 ||
      (bundlePhotoMembers.length === 1 &&
        bundlePhotoMembers[0].messageId !== sourceMessageId)),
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
    if (canConvert) return { label: "جاهز للتحليل", tone: "blue" };
    if (coverage === "not_analyzed") return { label: "لم يُحلّل بعد", tone: "muted" };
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
              : group.mediaExpired ||
                  group.mediaPending ||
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
                  borderColor: selected ? colors.primary : colors.controlBorder,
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
              <Text
                style={[styles.expandHint, { color: colors.mutedForeground }]}
              >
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
            const isStored =
              item.downloadStatus === "stored" && Boolean(item.url);
            const isExpired =
              item.downloadStatus === "failed" &&
              isExpiredWhatsAppMediaFailure({
                failureReason: item.failureReason ?? message.mediaDownloadError,
                messageTimestamp: message.messageTimestamp,
              });
            const isPending =
              item.downloadStatus !== "failed" &&
              item.downloadStatus !== "stored";
            const unavailableColor =
              isExpired || isPending ? colors.warning : colors.destructive;
            const unavailableBackground =
              isExpired || isPending
                ? colors.warningSoft
                : colors.destructiveSoft;
            const isDoc = item.mediaType === "document";
            const isAudio = item.mediaType === "audio";
            const iconName = !isStored
              ? isExpired || isPending
                ? "clock"
                : "wifi-off"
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
                    failureReason:
                      item.failureReason ?? message.mediaDownloadError,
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
                    borderColor: !isStored ? unavailableColor : colors.border,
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
                    style={[styles.attachmentAction, { color: colors.primary }]}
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
            {group.text.trim() ||
            group.media.some(({ item }) => item.downloadStatus === "stored")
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
            جارٍ تنزيل بعض الوسائط؛ لن تُستخدم كمرشح للربط حتى تُحفظ، وستُعاد مراجعة
            الاقتراحات بعد اكتمال التنزيل.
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
            تعذّر تحميل بعض الوسائط غير المنتهية؛ لا تدخل اقتراحات الربط حتى
            تُحفظ، ويمكن إعادة محاولة المزامنة إذا ظل مصدرها متاحًا.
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

      {/* Layer 4A: Inline Link Suggestions (single-screen review & photo split) */}
      {!selectionMode && pendingSuggestionCount > 0 && onDecideSuggestion ? (
        <View
          style={[
            styles.associationCard,
            {
              backgroundColor: colors.warningSoft,
              borderColor: colors.warning,
            },
          ]}
        >
          <View
            style={[
              styles.associationHeader,
              { justifyContent: "space-between" },
            ]}
          >
            <View style={styles.inlineHeaderTitleRow}>
              <Icon name="link-2" size={14} color={colors.warning} />
              <Text
                style={[styles.associationTitle, { color: colors.foreground }]}
                numberOfLines={1}
              >
                {pendingSuggestionCount === 1
                  ? "اقتراح ربط"
                  : pendingSuggestionCount === 2
                    ? "اقتراحا ربط"
                    : `${formatArabicNumber(pendingSuggestionCount)} اقتراحات ربط`}
              </Text>
            </View>
            {pendingSuggestionCount > 1 ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => setAllSuggestionsExpanded((curr) => !curr)}
              >
                <Text
                  style={[
                    styles.associationHandoffLink,
                    { color: colors.primary },
                  ]}
                >
                  {allSuggestionsExpanded
                    ? "عرض الأول فقط"
                    : `عرض الكل (${formatArabicNumber(pendingSuggestionCount)})`}
                </Text>
              </Pressable>
            ) : null}
          </View>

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
            const previewText =
              (hydrated
                ? hydrated.sourceMessage.id === sourceMessageId
                  ? hydratedCandidate?.text
                  : (hydrated.sourceMessage.text ?? hydratedCandidate?.text)
                : suggestion.previewText
              )?.trim() ?? "";
            const hydratedPhotos = hydratedCandidate?.media ?? [];
            const distinctCandidatePhotoIds = hydrated
              ? hydrated.candidateMessageIds.length > 0
                ? hydrated.candidateMessageIds
                : [...new Set(hydratedPhotos.map((m) => m.messageId))]
              : [];
            const uncheckedMap = uncheckedPhotosByPair[pairKey] ?? {};
            const checkedPhotoIds = distinctCandidatePhotoIds.filter(
              (id) => !uncheckedMap[id],
            );
            const hasMultiPhotoSelect = distinctCandidatePhotoIds.length >= 2;
            const fallbackPreviewMedia =
              hydratedPhotos.length === 0
                ? suggestion.previewMedia.filter(
                    ({ item }) =>
                      item.downloadStatus === "stored" &&
                      Boolean(item.thumbnailUrl || item.url),
                  )
                : [];
            const pendingThis =
              associationDecisionPending === `decide:${pairKey}` ||
              associationDecisionPending ===
                `decide:${suggestion.sourceMessageId}:${suggestion.candidateMessageId}`;
            const disableActions = Boolean(associationDecisionPending);
            const canAccept =
              !hasMultiPhotoSelect || checkedPhotoIds.length > 0;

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
                <View style={styles.inlineEvidenceRow}>
                  {chips.map((chip) => (
                    <View
                      key={chip}
                      style={[
                        styles.inlineEvidenceChip,
                        {
                          backgroundColor: colors.card,
                          borderColor: colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.inlineEvidenceChipText,
                          { color: colors.foreground },
                        ]}
                      >
                        {chip}
                      </Text>
                    </View>
                  ))}
                </View>

                {previewText ? (
                  <Text
                    style={[
                      styles.inlineSuggestionQuote,
                      { color: colors.foreground },
                    ]}
                    numberOfLines={2}
                  >
                    «{previewText}»
                  </Text>
                ) : suggestion.candidateMediaCount > 0 &&
                  hydratedPhotos.length === 0 &&
                  fallbackPreviewMedia.length === 0 ? (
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

                {hydratedPhotos.length > 0 ? (
                  <View style={styles.inlinePhotoStrip}>
                    {hydratedPhotos.slice(0, 6).map((photo) => {
                      const isChecked = !uncheckedMap[photo.messageId];
                      const uri = absoluteLinkReviewMediaUrl(photo.url);
                      return (
                        <Pressable
                          key={`${photo.messageId}:${photo.id}`}
                          accessibilityRole={
                            hasMultiPhotoSelect ? "checkbox" : "button"
                          }
                          accessibilityState={
                            hasMultiPhotoSelect
                              ? { checked: isChecked }
                              : undefined
                          }
                          accessibilityLabel={
                            hasMultiPhotoSelect
                              ? `تحديد الصورة في اقتراح الربط${isChecked ? " (محددة)" : ""}`
                              : "معاينة الصورة في اقتراح الربط"
                          }
                          onPress={() => {
                            if (hasMultiPhotoSelect) {
                              toggleInlineSuggestionPhoto(
                                pairKey,
                                photo.messageId,
                              );
                            } else {
                              onPreview(absoluteLinkReviewMediaUrl(photo.url));
                            }
                          }}
                          style={[
                            styles.inlineThumbWrap,
                            {
                              borderColor:
                                hasMultiPhotoSelect && isChecked
                                  ? colors.primary
                                  : colors.border,
                              opacity:
                                hasMultiPhotoSelect && !isChecked ? 0.42 : 1,
                            },
                          ]}
                        >
                          <Image
                            source={{ uri }}
                            style={styles.inlineThumbImg}
                            contentFit="cover"
                            cachePolicy="memory-disk"
                          />
                          {hasMultiPhotoSelect ? (
                            <View
                              style={[
                                styles.inlineThumbCheck,
                                {
                                  backgroundColor: isChecked
                                    ? colors.primary
                                    : colors.card,
                                  borderColor: isChecked
                                    ? colors.primary
                                    : colors.border,
                                },
                              ]}
                            >
                              {isChecked ? (
                                <Icon
                                  name="check"
                                  size={10}
                                  color={colors.primaryForeground}
                                />
                              ) : null}
                            </View>
                          ) : null}
                        </Pressable>
                      );
                    })}
                    {hydratedPhotos.length > 6 ? (
                      <View
                        style={[
                          styles.inlineThumbMore,
                          {
                            backgroundColor: colors.card,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.inlineThumbMoreText,
                            { color: colors.foreground },
                          ]}
                        >
                          +{formatArabicNumber(hydratedPhotos.length - 6)}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ) : fallbackPreviewMedia.length > 0 ? (
                  <View style={styles.inlinePhotoStrip}>
                    {fallbackPreviewMedia.slice(0, 4).map(({ item }, index) => {
                      const uri = mediaUrlForApp(
                        item.thumbnailUrl || item.url || "",
                      );
                      return (
                        <Pressable
                          key={item.id}
                          accessibilityRole="button"
                          accessibilityLabel={`فتح معاينة الصورة ${index + 1}`}
                          onPress={() =>
                            item.url
                              ? onPreview(mediaUrlForApp(item.url))
                              : undefined
                          }
                          style={[
                            styles.inlineThumbWrap,
                            { borderColor: colors.border },
                          ]}
                        >
                          <Image
                            source={{ uri }}
                            style={styles.inlineThumbImg}
                            contentFit="cover"
                            cachePolicy="memory-disk"
                          />
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}

                <View style={styles.inlineActionsRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="قبول اقتراح الربط"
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
                        // Solid amber with warningForeground (5.47:1) — the
                        // action is a cautionary "link these two photos", and
                        // the white-on-amberSoft fill it used to draw was 1.08:1.
                        backgroundColor: colors.warning,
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
                        color={colors.warningForeground}
                      />
                    ) : (
                      <>
                        <Icon
                          name="check"
                          size={14}
                          color={colors.warningForeground}
                        />
                        <Text
                          style={[
                            styles.inlineAcceptLabel,
                            { color: colors.warningForeground },
                          ]}
                        >
                          {hasMultiPhotoSelect &&
                          checkedPhotoIds.length <
                            distinctCandidatePhotoIds.length
                            ? `ربط (${formatArabicNumber(checkedPhotoIds.length)}/${formatArabicNumber(distinctCandidatePhotoIds.length)})`
                            : "ربط"}
                        </Text>
                      </>
                    )}
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="إخفاء اقتراح الربط"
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
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="استبعاد اقتراح الربط نهائياً"
                    disabled={disableActions}
                    onPress={() =>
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
                    style={({ pressed }) => [
                      styles.inlineRejectBtn,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.border,
                        opacity: disableActions ? 0.5 : pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Icon name="x" size={14} color={colors.destructive} />
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* Re-include button for a photo explicitly detached from a bundle */}
      {!selectionMode &&
      !group.contentBundleId &&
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
            accessibilityLabel="إعادة تضمين الصورة في الحزمة"
            disabled={Boolean(bundleMemberPendingKey)}
            onPress={() => {
              const targetBundleId = group.detachedFromBundleId;
              if (targetBundleId) {
                onToggleBundleMember(targetBundleId, sourceMessageId, true);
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

      {!selectionMode &&
      (savedAssociations.length > 0 || canEditBundlePhotos) ? (
        <View
          style={[
            styles.savedAssociationsCard,
            { backgroundColor: colors.secondary, borderColor: colors.border },
          ]}
        >
          <View
            style={[
              styles.associationHeader,
              { justifyContent: "space-between" },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              disabled={savedAssociations.length <= 1}
              onPress={() =>
                setSavedAssociationsExpanded((current) => !current)
              }
              style={styles.inlineHeaderTitleRow}
            >
              <Icon name="link-2" size={15} color={colors.primary} />
              <Text
                style={[styles.associationTitle, { color: colors.foreground }]}
              >
                {savedAssociations.length > 0
                  ? savedAssociations.length === 1
                    ? `رابط محفوظ (${formatArabicNumber(1)})`
                    : `روابط محفوظة (${formatArabicNumber(savedAssociations.length)})`
                  : "صور الحزمة المرتبطة"}
              </Text>
            </Pressable>
            <View style={styles.savedHeaderControls}>
              {canEditBundlePhotos ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setEditingBundlePhotos((curr) => !curr)}
                  style={[
                    styles.editPhotosChip,
                    {
                      backgroundColor: editingBundlePhotos
                        ? colors.primary
                        : colors.card,
                      borderColor: editingBundlePhotos
                        ? colors.primary
                        : colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.editPhotosChipText,
                      {
                        color: editingBundlePhotos
                          ? colors.primaryForeground
                          : colors.foreground,
                      },
                    ]}
                  >
                    {editingBundlePhotos ? "تم" : "تعديل الصور"}
                  </Text>
                </Pressable>
              ) : null}
              {savedAssociations.length > 1 ? (
                <Pressable
                  accessibilityRole="button"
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
                    {showSavedAssociationItems ? "إخفاء" : "عرض"}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
          {editingBundlePhotos &&
          group.contentBundleId &&
          onToggleBundleMember ? (
            <View
              style={[
                styles.bundlePhotosEditor,
                { borderTopColor: colors.border },
              ]}
            >
              <Text
                style={[
                  styles.associationSubtitle,
                  { color: colors.mutedForeground },
                ]}
              >
                اضغط لفصل أي صورة لا تخص هذا المنتج إلى بطاقة مستقلة:
              </Text>
              <View style={styles.inlinePhotoStrip}>
                {bundlePhotoMembers.map((member) => {
                  const key = `${group.contentBundleId}:${member.messageId}`;
                  const busy = bundleMemberPendingKey === key;
                  return (
                    <Pressable
                      key={member.messageId}
                      accessibilityRole="button"
                      accessibilityLabel="فصل هذه الصورة من الحزمة"
                      disabled={Boolean(bundleMemberPendingKey)}
                      onPress={() => {
                        const activeBundleId = group.contentBundleId;
                        if (activeBundleId) {
                          onToggleBundleMember(
                            activeBundleId,
                            member.messageId,
                            false,
                          );
                        }
                      }}
                      style={[
                        styles.inlineThumbWrap,
                        {
                          borderColor: colors.border,
                          opacity: busy ? 0.5 : 1,
                        },
                      ]}
                    >
                      <Image
                        source={{ uri: member.uri }}
                        style={styles.inlineThumbImg}
                        contentFit="cover"
                        cachePolicy="memory-disk"
                      />
                      <View
                        style={[
                          styles.detachPhotoBadge,
                          { backgroundColor: colors.destructive },
                        ]}
                      >
                        {busy ? (
                          <ActivityIndicator
                            size="small"
                            color={colors.destructiveForeground}
                          />
                        ) : (
                          <Icon
                            name="minus"
                            size={11}
                            color={colors.destructiveForeground}
                          />
                        )}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}
          {showSavedAssociationItems
            ? savedAssociations.map((association) => {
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
                              contentFit="cover"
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
                              styles.inlineThumbMoreText,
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
                      ١ · {primaryPreview}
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
      {quotaPaused ? (
        <Text style={[styles.hintText, { color: colors.warning }]}>
          توقّف التحليل مؤقتًا لانتهاء حصة الذكاء الاصطناعي لهذا الشهر، ويُستأنف
          تلقائيًا.
        </Text>
      ) : needsText ? (
        <Text style={[styles.hintText, { color: colors.warning }]}>
          لم يُعثر على وصف واضح أو صورة مقروءة. راجع الصورة أو أعد المحاولة بعد
          التحقق من تفعيل قراءة الصور.
        </Text>
      ) : null}

      {/* Layer 4B: Clean Footer Action Bar */}
      {!selectionMode ? (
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
            <Text
              style={[styles.blockerText, { color: colors.mutedForeground }]}
            >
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
    fontSize: 12,
    fontWeight: "700",
    flexShrink: 1,
  },
  compactBody: {
    fontSize: 12,
    lineHeight: 19,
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
    fontSize: 14,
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
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "600",
    textAlign: "right",
  },
  bodyWrap: {
    gap: 4,
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 22,
    textAlign: "right",
  },
  expandToggle: {
    alignSelf: "flex-start",
    paddingVertical: 2,
  },
  emptyText: {
    fontSize: 12,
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
  associationHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  associationTitle: {
    fontSize: 12,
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
    gap: 8,
    marginTop: 6,
  },
  inlineEvidenceRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 5,
  },
  inlineEvidenceChip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  inlineEvidenceChipText: {
    fontSize: 10,
    fontWeight: "700",
  },
  inlineSuggestionQuote: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right",
  },
  inlinePhotoStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  inlineThumbWrap: {
    width: 54,
    height: 54,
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
    position: "absolute",
    top: 3,
    end: 3,
    width: 17,
    height: 17,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  inlineThumbMore: {
    width: 44,
    height: 54,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  inlineThumbMoreText: {
    fontSize: 12,
    fontWeight: "800",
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
    width: 44,
    height: 44,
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
    flexShrink: 0,
  },
  editPhotosChip: {
    minHeight: 44,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 9,
  },
  editPhotosChipText: {
    fontSize: 11,
    fontWeight: "700",
  },
  bundlePhotosEditor: {
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 8,
    paddingTop: 8,
    gap: 7,
  },
  detachPhotoBadge: {
    position: "absolute",
    top: 3,
    start: 3,
    width: 19,
    height: 19,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  associationSubtitle: {
    fontSize: 12,
    lineHeight: 16,
    textAlign: "right",
  },
  associationHandoffLink: {
    fontSize: 12,
    fontWeight: "800",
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
    fontSize: 12,
    fontWeight: "700",
  },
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
    fontSize: 13,
    fontWeight: "800",
  },
  blockerText: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right",
  },
});
