import { useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  AccessibilityInfo,
  FlatList,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  View,
  type RefreshControlProps,
  type ScrollViewProps,
} from "react-native";
import { AppAlert as Alert, showAppNotice } from "@/components/AppFeedback";
import { Image } from "expo-image";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { ActionButton, EmptyState, StatusPill } from "@/components/Ui";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import {
  formatArabicDate,
  formatArabicDateTime,
  formatArabicNumber,
} from "@/lib/formatting";
import type { Post, PostStatus } from "@/context/StudioContext";
import {
  displayPostTitle,
  hasPostTitle,
  mediaPreviewUrl,
  mediaUrlForApp,
  platformLabel,
  postMediaType,
  postReadiness,
  publishReasonLabel,
  signedMediaResourceKey,
  statusInfo,
  whatsappMediaIdFromUrl,
} from "@/lib/content-utils";
import {
  blockingIssues,
  channelStateLabel,
  preflightIssues,
  type MetaChannel as PreflightChannel,
} from "@/lib/preflight";
import { styles } from "./content-styles";

type ContentPostListProps = {
  header?: ReactNode;
  ready?: boolean;
  refreshControl?: ReactElement<RefreshControlProps>;
  onScroll?: ScrollViewProps["onScroll"];
  visiblePosts: Post[];
  groupedPosts: Array<{ key: string; title: string; posts: Post[] }>;
  /** "decision" is the quick-access slice (review + failed). */
  filter: PostStatus | "all" | "decision";
  hasActiveFilters: boolean;
  onClearFilters: () => void;
  onCreatePost: () => void;
  loadingMorePosts: boolean;
  loadMoreError: string | null;
  onRetryLoadMore: () => void;
  mediaPreviewUrls: Record<string, string>;
  onMediaError: () => void;
  verifyingPostId: string | null;
  verificationFeedback: Record<string, string>;
  onVerifyFacebookStatus: (postId: string) => void;
  /** whether approved posts are published automatically; changes the label */
  autoPublish?: boolean;
  onEdit: (post: Post) => void;
  onPublish: (post: Post) => void;
  onApprove: (post: Post, options?: { silent?: boolean }) => Promise<boolean>;
  updatePostStatus: (postId: string, status: PostStatus) => Promise<void>;
  deletePost: (postId: string) => Promise<void>;
  /** Opens the schedule-presets sheet for this post. */
  onSchedule?: (post: Post) => void;
};

type MetaChannel = Extract<Post["channels"][number], "facebook" | "instagram">;

function previewChannels(post: Post): MetaChannel[] {
  const configuredChannels = post.channels.filter(
    (channel): channel is MetaChannel =>
      channel === "facebook" || channel === "instagram",
  );
  return configuredChannels.length > 0
    ? configuredChannels
    : ["facebook", "instagram"];
}

function previewText(post: Post, channel: MetaChannel): string {
  if (
    channel === "instagram" &&
    typeof post.metadata?.instagramBody === "string" &&
    post.metadata.instagramBody.trim()
  ) {
    return post.metadata.instagramBody;
  }
  return post.body || post.title || "لا يوجد نص للمنشور";
}

function formatPreviewText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/^\s*\*+\s*$/gm, "")
    .replace(/\*/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function previewTextLines(text: string) {
  return formatPreviewText(text)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const bullet = line.match(/^[•\-]\s*(.+)$/);
      return {
        text: bullet?.[1] ?? line,
        isBullet: Boolean(bullet),
        isHeading: !bullet && /[:：]\s*$/.test(line),
      };
    });
}

function postReadinessMessage(post: Post): string | null {
  const { hasText, hasMedia } = postReadiness(post);
  if (!hasText && !hasMedia) {
    return "أضف نصاً وأرفق وسيطاً واحداً على الأقل قبل الاعتماد أو النشر.";
  }
  if (!hasText) {
    return "أضف نصاً للمنشور قبل اعتماده أو نشره.";
  }
  if (!hasMedia) {
    return "أرفق وسيطاً واحداً على الأقل قبل اعتماد المنشور أو نشره.";
  }
  return null;
}

// A real thumbnail when one was already generated for a video. Falls back to
// null (icon placeholder) rather than the raw video file, which <Image>
// cannot render and would flip into a permanent error state.
function videoThumbnailUrl(
  post: Post,
  mediaUrl: string,
  index: number,
  mediaPreviewUrls: Record<string, string>,
): string | null {
  const mediaId = whatsappMediaIdFromUrl(mediaUrl);
  const thumbnail =
    (mediaId ? mediaPreviewUrls[`${mediaId}:thumbnail`] : undefined) ??
    post.mediaPreviewUrls?.[index] ??
    null;
  return thumbnail ? mediaUrlForApp(thumbnail) : null;
}

export function ContentPostList({
  header,
  ready = true,
  refreshControl,
  onScroll,
  visiblePosts,
  groupedPosts,
  filter,
  hasActiveFilters,
  onClearFilters,
  onCreatePost,
  loadingMorePosts,
  loadMoreError,
  onRetryLoadMore,
  mediaPreviewUrls,
  onMediaError,
  verifyingPostId,
  verificationFeedback,
  onVerifyFacebookStatus,
  autoPublish = false,
  onEdit,
  onPublish,
  onApprove,
  updatePostStatus,
  deletePost,
  onSchedule,
}: ContentPostListProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [expandedPostIds, setExpandedPostIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [expandedActionPostIds, setExpandedActionPostIds] = useState<
    Set<string>
  >(() => new Set());
  const [failedMediaUrls, setFailedMediaUrls] = useState<Set<string>>(
    () => new Set(),
  );
  const mediaRefreshAttempts = useRef(new Map<string, number>());
  const [approvingPostId, setApprovingPostId] = useState<string | null>(null);
  const [previewPost, setPreviewPost] = useState<Post | null>(null);
  const [previewChannel, setPreviewChannel] = useState<MetaChannel>("facebook");
  const activePreviewChannels = previewPost ? previewChannels(previewPost) : [];

  const markMediaFailed = (mediaUrl: string) => {
    setFailedMediaUrls((current) => new Set(current).add(mediaUrl));
    const resourceKey = signedMediaResourceKey(mediaUrl);
    if (!resourceKey) return;
    const lastAttempt = mediaRefreshAttempts.current.get(resourceKey) ?? 0;
    if (Date.now() - lastAttempt < 60_000) return;
    mediaRefreshAttempts.current.set(resourceKey, Date.now());
    onMediaError();
  };

  const listItems = ready
    ? groupedPosts.flatMap((group) => [
        { kind: "group" as const, group },
        ...group.posts.map((post) => ({ kind: "post" as const, post })),
      ])
    : [];

  const renderPostCard = (post: Post) => {
    const status = statusInfo(post.status, { autoPublish });
    const displayTitle = displayPostTitle(post);
    // Without a title the helper returns the body's first line, which the card
    // already renders below - showing it twice is what made cards confusing.
    const hasOwnTitle = hasPostTitle(post);
    const readinessMessage = postReadinessMessage(post);
    const expanded = expandedPostIds.has(post.id);
    const actionsExpanded = expandedActionPostIds.has(post.id);
    const publishChannelResults = post.channels.flatMap((channel) => {
      if (channel !== "facebook" && channel !== "instagram")
        return [];
      const result = post.publishResults?.[channel];
      if (!result || typeof result !== "object") return [];
      const resultRecord = result as Record<string, unknown>;
      return typeof resultRecord.status === "string"
        ? [
            {
              channel,
              status: resultRecord.status,
              reason: resultRecord.reason,
            },
          ]
        : [];
    });
    const publishedChannels = publishChannelResults
      .filter((result) => result.status === "published")
      .map((result) => platformLabel(result.channel));
    const failedChannels = publishChannelResults.filter(
      (result) => result.status !== "published",
    );
    const partiallyPublished =
      post.status === "failed" &&
      publishedChannels.length > 0 &&
      failedChannels.length > 0;
    const allChannelsPublished =
      post.status === "failed" &&
      publishChannelResults.length > 0 &&
      publishChannelResults.every(
        (result) => result.status === "published",
      );
    const displayedStatus = partiallyPublished
      ? { label: "نجح جزئيًا", tone: "amber" as const }
      : allChannelsPublished
        ? { label: "تم النشر", tone: "green" as const }
        : status;
    const primaryAction =
      post.status === "review"
        ? "preview"
        : post.status === "draft"
          ? "submit"
          : ["approved", "scheduled", "failed"].includes(post.status)
            ? "publish"
            : null;
    const sourceText = post.sourceText ?? "";
    const isMetaImported = post.sourceType === "meta_import";
    const importedPlatform =
      post.metadata?.externalPlatform === "facebook" ||
      post.metadata?.externalPlatform === "instagram"
        ? post.metadata.externalPlatform
        : null;
    const importedPermalink =
      typeof post.metadata?.permalinkUrl === "string" &&
      post.metadata.permalinkUrl.startsWith("https://")
        ? post.metadata.permalinkUrl
        : null;
    const canExpand =
      post.body.length > 240 || sourceText.length > 160;
    const reviewReason =
      (publishChannelResults.length === 0 ? post.error : null) ||
      (typeof post.metadata?.reviewReason === "string"
        ? post.metadata.reviewReason
        : null);
    const facebookResult = post.publishResults?.facebook;
    const facebookStatus =
      facebookResult && typeof facebookResult === "object"
        ? (facebookResult as Record<string, unknown>).status
        : null;
    const showsFailureState =
      post.status === "failed" && !allChannelsPublished;
    // Pre-flight: what will block this post, before the merchant taps publish.
    const metaChannels = post.channels.filter(
      (channel): channel is PreflightChannel =>
        channel === "facebook" || channel === "instagram",
    );
    const cardIssues = preflightIssues(post, metaChannels);
    const cardBlocks = blockingIssues(cardIssues);
    const firstIssue = cardBlocks[0] ?? cardIssues[0] ?? null;
    const showPreflight =
      firstIssue !== null &&
      ["review", "failed", "approved", "scheduled"].includes(post.status);
    // Hero media: first item full-width, status pill overlaid on it.
    const heroMediaUrl = post.mediaUrls?.[0] ?? null;
    const heroMediaType = heroMediaUrl
      ? postMediaType(post, heroMediaUrl)
      : null;
    const heroPreviewUrl = heroMediaUrl
      ? mediaPreviewUrl(
          heroMediaUrl,
          post.mediaPreviewUrls?.[0],
          mediaPreviewUrls,
        )
      : null;
    const heroVideoThumb =
      heroMediaType === "video" && heroMediaUrl
        ? videoThumbnailUrl(post, heroMediaUrl, 0, mediaPreviewUrls)
        : null;
    const heroVideoThumbFailed =
      heroVideoThumb != null && failedMediaUrls.has(heroVideoThumb);
    const heroFailed =
      heroPreviewUrl != null && failedMediaUrls.has(heroPreviewUrl);
    // Primary action names its destination so the owner never opens a sheet
    // just to learn where the post will go.
    const pendingChannels = metaChannels.filter((channel) => {
      const result = post.publishResults?.[channel];
      return !(
        result &&
        typeof result === "object" &&
        (result as Record<string, unknown>).status === "published"
      );
    });
    const destinationSuffix =
      pendingChannels.length > 0
        ? ` · ${pendingChannels.map(platformLabel).join(" و")}`
        : "";
    const primaryLabel =
      primaryAction === "preview"
        ? `راجع واعتمد${destinationSuffix}`
        : primaryAction === "submit"
          ? "أكمل التجهيز"
          : post.status === "failed"
            ? cardBlocks.length > 0
              ? "أصلح ثم أعد المحاولة"
              : `أعد المحاولة${destinationSuffix}`
            : `نشر الآن${destinationSuffix}`;
    const openPreview = () => {
      setPreviewChannel(previewChannels(post)[0] ?? "facebook");
      setPreviewPost(post);
    };
    return (
      <View
        key={post.id}
        style={[
          styles.postCard,
          { borderColor: colors.border },
          showsFailureState
            ? {
                borderStartColor: colors.destructive,
                borderStartWidth: 4,
              }
            : null,
        ]}
      >
        {heroMediaUrl ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`فتح معاينة المنشور: ${displayTitle}`}
            onPress={openPreview}
            style={styles.mediaHero}
          >
            {heroMediaType === "video" &&
            heroVideoThumb != null &&
            !heroVideoThumbFailed ? (
              <>
                <Image
                  source={{ uri: heroVideoThumb }}
                  style={styles.mediaHeroImage}
                  contentFit="cover"
                  cachePolicy="disk"
                  priority="low"
                  accessibilityLabel="مصغّر فيديو للمنشور"
                  onError={() => markMediaFailed(heroVideoThumb)}
                />
                <View
                  style={[
                    styles.mediaVideoBadge,
                    { backgroundColor: colors.primary },
                  ]}
                >
                  <Icon
                    name="play"
                    size={12}
                    color={colors.primaryForeground}
                  />
                  <Text
                    style={[
                      styles.mediaVideoLabel,
                      { color: colors.primaryForeground },
                    ]}
                  >
                    فيديو
                  </Text>
                </View>
              </>
            ) : heroMediaType === "video" ? (
              <View
                style={[
                  styles.mediaHeroImage,
                  {
                    backgroundColor: colors.accent,
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                  },
                ]}
              >
                <Icon name="play" size={28} color={colors.primary} />
                <Text
                  style={[
                    styles.mediaVideoLabel,
                    { color: colors.primary },
                  ]}
                >
                  فيديو
                </Text>
              </View>
            ) : heroFailed ? (
              <View
                style={[
                  styles.mediaHeroImage,
                  {
                    backgroundColor: colors.accent,
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                  },
                ]}
              >
                <Icon
                  name="alert-circle"
                  size={24}
                  color={colors.destructive}
                />
                <Text
                  style={[
                    styles.mediaVideoLabel,
                    { color: colors.destructive },
                  ]}
                >
                  تعذر التحميل
                </Text>
              </View>
            ) : (
              <Image
                source={{ uri: heroPreviewUrl ?? undefined }}
                style={styles.mediaHeroImage}
                contentFit="cover"
                cachePolicy="disk"
                priority="low"
                accessibilityLabel="وسيط المنشور"
                onError={() =>
                  heroPreviewUrl && markMediaFailed(heroPreviewUrl)
                }
              />
            )}
            <View style={styles.mediaHeroStatus}>
              <StatusPill
                label={displayedStatus.label}
                tone={displayedStatus.tone}
              />
            </View>
            {(post.mediaUrls?.length ?? 0) > 1 ? (
              <View style={styles.mediaHeroCount}>
                <Icon name="layers" size={12} color="#FFFFFF" />
                <Text style={styles.mediaHeroCountText}>
                  {`+${formatArabicNumber((post.mediaUrls?.length ?? 1) - 1)}`}
                </Text>
              </View>
            ) : null}
          </Pressable>
        ) : (
          <View style={styles.postHeader}>
            <StatusPill
              label={displayedStatus.label}
              tone={displayedStatus.tone}
            />
            <View style={styles.postTitleWrap}>
              <Text
                style={[
                  styles.postDate,
                  { color: colors.mutedForeground },
                ]}
              >
                {post.status === "scheduled" && post.scheduledAt
                  ? `سيُنشر ${formatArabicDateTime(post.scheduledAt) ?? ""}`
                  : (formatArabicDate(
                      post.sourceMessageDate ?? post.createdAt,
                    ) ?? "غير محدد")}
              </Text>
            </View>
          </View>
        )}
        <View style={styles.postTitleWrap}>
          {hasOwnTitle ? (
            <Text
              style={[styles.postTitle, { color: colors.foreground }]}
              numberOfLines={2}
            >
              {displayTitle}
            </Text>
          ) : null}
          {heroMediaUrl ? (
            <Text
              style={[
                styles.postDate,
                { color: colors.mutedForeground },
              ]}
            >
              {post.status === "scheduled" && post.scheduledAt
                ? `سيُنشر ${formatArabicDateTime(post.scheduledAt) ?? ""}`
                : (formatArabicDate(
                    post.sourceMessageDate ?? post.createdAt,
                  ) ?? "غير محدد")}
            </Text>
          ) : null}
        </View>

        {reviewReason &&
        (post.status === "review" || post.status === "failed") ? (
          <Text
            accessibilityRole="text"
            style={[
              styles.sourceText,
              { color: colors.mutedForeground },
            ]}
          >
            {post.status === "review"
              ? "سبب المراجعة: "
              : "سبب الفشل: "}
            {publishReasonLabel(reviewReason) ??
              (post.status === "failed"
                ? "تعذّر النشر. راجع اتصال الحساب وصلاحياته ثم أعد المحاولة."
                : reviewReason)}
          </Text>
        ) : null}

        {isMetaImported ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            {importedPlatform ? (
              <SocialPlatformIcon
                platform={importedPlatform}
                size={18}
              />
            ) : null}
            <Text
              style={[
                styles.postDate,
                { color: colors.mutedForeground },
              ]}
            >
              منشور مستورد من{" "}
              {importedPlatform
                ? platformLabel(importedPlatform)
                : "منصة Meta"}{" "}
              · لا يُعاد نشره من هنا
            </Text>
            {importedPermalink ? (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel="فتح المنشور الأصلي على المنصة"
                hitSlop={10}
                onPress={() => {
                  void Linking.openURL(importedPermalink).catch(() =>
                    showAppNotice({
                      title: "تعذر فتح المنشور",
                      message: "تحقق من اتصال الجهاز ثم أعد المحاولة.",
                      tone: "error",
                    }),
                  );
                }}
              >
                <Text
                  style={[
                    styles.reviewAction,
                    { color: colors.primary },
                  ]}
                >
                  عرض على المنصة
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {showPreflight && firstIssue ? (
          <View
            style={[
              styles.preflightLine,
              {
                backgroundColor:
                  firstIssue.severity === "block"
                    ? colors.warningSoft
                    : colors.blueSoft,
              },
            ]}
          >
            <Icon
              name="alert-circle"
              size={15}
              color={
                firstIssue.severity === "block" ? colors.warning : colors.blue
              }
            />
            <Text
              style={[
                styles.preflightText,
                {
                  color:
                    firstIssue.severity === "block"
                      ? colors.warning
                      : colors.blue,
                },
              ]}
            >
              {firstIssue.title}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`راجع سبب الفحص: ${firstIssue.title}`}
              onPress={openPreview}
              style={styles.preflightReview}
            >
              <Text
                style={[
                  styles.preflightReviewText,
                  {
                    color:
                      firstIssue.severity === "block"
                        ? colors.warning
                        : colors.blue,
                  },
                ]}
              >
                راجع
              </Text>
            </Pressable>
          </View>
        ) : null}
        <Text
          style={[styles.postBody, { color: colors.foreground }]}
          numberOfLines={expanded ? undefined : 2}
        >
          {post.body || "لا يوجد نص للمنشور"}
        </Text>

        {metaChannels.length > 0 ? (
          <View style={styles.channelStateRow}>
            {metaChannels.map((channel) => {
              const { text, state } = channelStateLabel(post, channel);
              const stateColor =
                state === "published"
                  ? colors.accentForeground
                  : state === "failed"
                    ? colors.destructive
                    : state === "pending"
                      ? colors.blue
                      : colors.mutedForeground;
              return (
                <View
                  key={channel}
                  accessibilityLabel={`${platformLabel(channel)}: ${text}`}
                  style={[
                    styles.channelStateChip,
                    { backgroundColor: colors.secondary },
                  ]}
                >
                  <SocialPlatformIcon platform={channel} size={13} />
                  <Text
                    style={[
                      styles.channelStateText,
                      { color: colors.secondaryForeground },
                    ]}
                  >
                    {platformLabel(channel)}
                  </Text>
                  <Text
                    style={[
                      styles.channelStateText,
                      { color: stateColor, fontWeight: "800" },
                    ]}
                  >
                    {`· ${text}`}
                  </Text>
                </View>
              );
            })}
          </View>
        ) : null}

        {post.sourceGroupName ? (
          <Text
            style={[styles.sourceText, { color: colors.primary }]}
          >
            مجموعة واتساب: {post.sourceGroupName}
          </Text>
        ) : null}
        {post.sourceText?.trim() &&
        post.sourceText.trim() !== post.body.trim() ? (
          <Text
            style={[
              styles.sourceText,
              { color: colors.mutedForeground },
            ]}
            numberOfLines={expanded ? 8 : 2}
          >
            {post.sourceType === "whatsapp"
              ? "مصدر واتساب: "
              : "المصدر: "}
            {post.sourceText}
          </Text>
        ) : null}
        {canExpand ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            onPress={() =>
              setExpandedPostIds((current) => {
                const next = new Set(current);
                if (next.has(post.id)) next.delete(post.id);
                else next.add(post.id);
                return next;
              })
            }
            style={styles.expandContentButton}
          >
            <Text
              style={[styles.reviewAction, { color: colors.primary }]}
            >
              {expanded ? "عرض أقل" : "عرض النص كاملاً"}
            </Text>
          </Pressable>
        ) : null}
        {post.status === "failed" &&
        publishChannelResults.length > 0 ? (
          <View
            accessibilityRole="alert"
            style={[
              styles.failureBox,
              {
                backgroundColor: colors.card,
                borderColor: colors.destructive,
              },
            ]}
          >
            <Text
              style={[
                styles.failureBoxTitle,
                { color: colors.destructive },
              ]}
            >
              مطلوب إجراء — {status.nextStep}
            </Text>
            {publishedChannels.length > 0 ? (
              <Text
                style={[styles.sourceText, { color: colors.green }]}
              >
                تم النشر بنجاح على {publishedChannels.join(" و")}.
              </Text>
            ) : null}
            {failedChannels.map((result) => (
              <Text
                key={result.channel}
                style={[
                  styles.sourceText,
                  { color: colors.destructive },
                ]}
              >
                {result.status === "unknown"
                  ? `لم يتأكد النشر على ${platformLabel(result.channel)}: `
                  : `تعذّر النشر على ${platformLabel(result.channel)}: `}
                {publishReasonLabel(result.reason) ??
                  (result.status === "unknown"
                    ? "تحقق من المنصة قبل إعادة المحاولة لتجنب نشر نسخة مكررة."
                    : "تعذّر النشر على هذه المنصة. راجع إعدادات الحساب ثم أعد المحاولة.")}
              </Text>
            ))}
          </View>
        ) : null}
        {readinessMessage &&
        post.status !== "published" &&
        post.status !== "publishing" ? (
          <View style={styles.readinessRow}>
            {(
              [
                {
                  ready: postReadiness(post).hasText,
                  readyLabel: "النص جاهز",
                  missingLabel: "النص ناقص",
                },
                {
                  ready: postReadiness(post).hasMedia,
                  readyLabel: "الوسائط جاهزة",
                  missingLabel: "الوسائط ناقصة",
                },
              ] as const
            ).map((chip) => {
              const chipColor = chip.ready
                ? colors.green
                : colors.destructive;
              return (
                <View
                  key={chip.readyLabel}
                  style={[styles.readinessChip, { borderColor: chipColor }]}
                >
                  <Icon
                    name={chip.ready ? "check" : "alert-circle"}
                    size={13}
                    color={chipColor}
                  />
                  <Text
                    style={[styles.readinessChipText, { color: chipColor }]}
                  >
                    {chip.ready ? chip.readyLabel : chip.missingLabel}
                  </Text>
                </View>
              );
            })}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إكمال المنشور عبر التعديل"
              onPress={() => onEdit(post)}
              hitSlop={8}
              style={styles.expandContentButton}
            >
              <Text
                style={[styles.reviewAction, { color: colors.primary }]}
              >
                إكمال عبر التعديل
              </Text>
            </Pressable>
          </View>
        ) : null}
        {facebookStatus === "unknown" ? (
          <View style={{ gap: 6 }}>
            <Pressable
              accessibilityRole="button"
              disabled={verifyingPostId === post.id}
              onPress={() => void onVerifyFacebookStatus(post.id)}
              style={styles.expandContentButton}
            >
              <Text
                style={[
                  styles.reviewAction,
                  { color: colors.primary },
                ]}
              >
                {verifyingPostId === post.id
                  ? "جارٍ التحقق من فيسبوك…"
                  : "تحقق من حالة النشر على فيسبوك"}
              </Text>
            </Pressable>
            {verificationFeedback[post.id] ? (
              <Text
                accessibilityRole="text"
                style={[
                  styles.publishMessage,
                  { color: colors.mutedForeground },
                ]}
              >
                {verificationFeedback[post.id]}
              </Text>
            ) : null}
            {facebookResult &&
            typeof facebookResult === "object" &&
            typeof (facebookResult as Record<string, unknown>)
              .reason === "string" ? (
              <Text
                accessibilityRole="text"
                style={[
                  styles.publishMessage,
                  { color: colors.mutedForeground },
                ]}
              >
                {publishReasonLabel(
                  (facebookResult as Record<string, unknown>).reason,
                )}
              </Text>
            ) : null}
          </View>
        ) : null}

        <View style={styles.postFooter}>
          <View style={styles.postActions}>
            {primaryAction ? (
              (() => {
                const actionDisabled =
                  primaryAction === "publish" && Boolean(readinessMessage);
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={primaryLabel}
                    disabled={actionDisabled}
                    accessibilityState={{
                      disabled: actionDisabled,
                    }}
                    style={[
                      styles.primaryPostAction,
                      {
                        backgroundColor: actionDisabled
                          ? colors.disabled
                          : colors.primary,
                      },
                    ]}
                    onPress={() => {
                  if (primaryAction === "preview") {
                    openPreview();
                  } else if (primaryAction === "submit") {
                    void updatePostStatus(post.id, "review").catch(
                      (error) =>
                        showAppNotice({
                          title: "تعذر إرسال المنشور للمراجعة",
                          message:
                            error instanceof Error
                              ? error.message
                              : "تعذر تحديث حالة المنشور.",
                          tone: "error",
                        }),
                    );
                  } else {
                    onPublish(post);
                  }
                }}
              >
                <Text
                  style={[
                    styles.reviewAction,
                    {
                      color: actionDisabled
                        ? colors.disabledForeground
                        : colors.primaryForeground,
                    },
                  ]}
                >
                  {primaryLabel}
                </Text>
              </Pressable>
                );
              })()
            ) : null}
            {post.status === "review" ? (
              <Pressable
                accessibilityRole="button"
                disabled={
                  Boolean(readinessMessage) ||
                  approvingPostId === post.id
                }
                accessibilityLabel={`اعتماد ${post.title || "المنشور"} للنشر التلقائي`}
                accessibilityState={{
                  disabled: Boolean(readinessMessage),
                  busy: approvingPostId === post.id,
                }}
                onPress={async () => {
                  setApprovingPostId(post.id);
                  try {
                    await onApprove(post);
                    AccessibilityInfo.announceForAccessibility(
                      "تم اعتماد المنشور للنشر التلقائي",
                    );
                  } finally {
                    setApprovingPostId(null);
                  }
                }}
                style={[
                  styles.primaryPostAction,
                  {
                    backgroundColor:
                      readinessMessage || approvingPostId === post.id
                        ? colors.disabled
                        : colors.accent,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.reviewAction,
                    {
                      color: readinessMessage
                        ? colors.disabledForeground
                        : colors.primary,
                    },
                  ]}
                >
                  {approvingPostId === post.id
                    ? "جارٍ الاعتماد…"
                    : "اعتماد للنشر التلقائي"}
                </Text>
              </Pressable>
            ) : null}
            <View style={styles.iconActionRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="معاينة المنشور"
                onPress={openPreview}
                style={[
                  styles.iconActionButton,
                  { borderColor: colors.controlBorder },
                ]}
              >
                <Icon name="eye" size={18} color={colors.foreground} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="تعديل المنشور"
                onPress={() => onEdit(post)}
                style={[
                  styles.iconActionButton,
                  { borderColor: colors.controlBorder },
                ]}
              >
                <Icon name="edit-3" size={18} color={colors.foreground} />
              </Pressable>
              {onSchedule &&
              post.status !== "published" &&
              post.status !== "publishing" ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="جدولة النشر"
                  onPress={() => onSchedule(post)}
                  style={[
                    styles.iconActionButton,
                    { borderColor: colors.controlBorder },
                  ]}
                >
                  <Icon
                    name="calendar-clock"
                    size={18}
                    color={colors.foreground}
                  />
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="حذف المنشور"
                style={[
                  styles.iconActionButton,
                  { borderColor: colors.controlBorder },
                ]}
                onPress={() =>
                  Alert.alert(
                    "حذف المنشور؟",
                    post.status === "published"
                      ? "سيُحذف سجل المنشور من مساحة العمل والخادم فقط؛ وسيبقى المنشور على المنصة."
                      : "سيُحذف هذا المنشور نهائياً من مساحة العمل والخادم.",
                    [
                      { text: "إلغاء", style: "cancel" },
                      {
                        text: "حذف",
                        style: "destructive",
                        onPress: () =>
                          void deletePost(post.id).catch((error) =>
                            showAppNotice({
                              title: "تعذر حذف المنشور",
                              message:
                                error instanceof Error
                                  ? error.message
                                  : "تعذر حذف المنشور من مساحة العمل.",
                              tone: "error",
                            }),
                          ),
                      },
                    ],
                  )
                }
              >
                <Icon name="trash-2" size={18} color={colors.destructive} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: actionsExpanded }}
                accessibilityLabel="إجراءات إضافية"
                onPress={() =>
                  setExpandedActionPostIds((current) => {
                    const next = new Set(current);
                    if (next.has(post.id)) next.delete(post.id);
                    else next.add(post.id);
                    return next;
                  })
                }
                style={[
                  styles.iconActionButton,
                  { borderColor: colors.controlBorder },
                ]}
              >
                <Icon
                  name={actionsExpanded ? "chevron-up" : "more-horizontal"}
                  size={18}
                  color={colors.mutedForeground}
                />
              </Pressable>
            </View>
            {actionsExpanded ? (
              <View
                style={[
                  styles.secondaryPostActions,
                  { borderTopColor: colors.border },
                ]}
              >
                {post.status !== "published" &&
                post.status !== "publishing" &&
                post.status !== "failed" ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={Boolean(readinessMessage)}
                    accessibilityState={{
                      disabled: Boolean(readinessMessage),
                    }}
                    onPress={() => onPublish(post)}
                    style={[
                      styles.postActionButton,
                      {
                        borderColor: colors.controlBorder,
                        backgroundColor: readinessMessage
                          ? colors.disabled
                          : "transparent",
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.reviewAction,
                        {
                          color: readinessMessage
                            ? colors.disabledForeground
                            : colors.green,
                        },
                      ]}
                    >
                      نشر يدوي
                    </Text>
                  </Pressable>
                ) : null}
                {post.status !== "draft" &&
                post.status !== "published" &&
                post.status !== "publishing" ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      void updatePostStatus(post.id, "draft").catch(
                        (error) =>
                          showAppNotice({
                            title: "تعذر حفظ المسودة",
                            message:
                              error instanceof Error
                                ? error.message
                                : "تعذر تحديث حالة المنشور.",
                            tone: "error",
                          }),
                      )
                    }
                    style={[
                      styles.postActionButton,
                      { borderColor: colors.controlBorder },
                    ]}
                  >
                    <Text
                      style={[
                        styles.reviewAction,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      حفظ كمسودة
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        </View>
      </View>
    );
  };

  return (
    <>
      <FlatList
        data={listItems}
        keyExtractor={(item) =>
          item.kind === "group"
            ? `group-${item.group.key}`
            : `post-${item.post.id}`
        }
        renderItem={({ item }) =>
          item.kind === "group" ? (
            <Text style={[styles.postGroupTitle, { color: colors.foreground }]}>
              {item.group.title}
            </Text>
          ) : (
            renderPostCard(item.post)
          )
        }
        ListHeaderComponent={header ? <>{header}</> : undefined}
        ListEmptyComponent={
          ready && visiblePosts.length === 0 && !loadingMorePosts ? (
      <>
        <EmptyState
          icon={filter === "decision" ? "check-check" : "file-plus"}
          title={
            filter === "decision"
              ? "لا شيء ينتظر قرارك"
              : !hasActiveFilters && filter === "all"
                ? "لا توجد منشورات بعد"
                : hasActiveFilters
                  ? "لا توجد نتائج"
                  : "لا توجد عناصر في هذا القسم"
          }
          body={
            filter === "decision"
              ? "كل المنشورات معتمدة أو منشورة أو مجدولة. لا حاجة لفعل شيء الآن."
              : !hasActiveFilters
                ? "أنشئ منشوراً جديداً أو قم بتحويل رسالة واتساب إلى محتوى تسويقي."
                : "لا توجد منشورات تطابق البحث والمرشحات الحالية."
          }
        />
        {hasActiveFilters ? (
          <Pressable
            accessibilityRole="button"
            onPress={onClearFilters}
            style={[
              styles.clearFiltersButton,
              { borderColor: colors.border },
            ]}
          >
            <Text style={[styles.reviewAction, { color: colors.primary }]}>
              مسح المرشحات
            </Text>
          </Pressable>
        ) : filter === "all" ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إنشاء منشور جديد"
            onPress={onCreatePost}
            style={({ pressed }) => [
              styles.emptyStatePrimaryAction,
              {
                backgroundColor: colors.primary,
                opacity: pressed ? 0.84 : 1,
                transform: [{ scale: pressed ? 0.98 : 1 }],
              },
            ]}
          >
            <Icon name="plus" size={17} color={colors.primaryForeground} />
            <Text
              style={[
                styles.createPostLabel,
                { color: colors.primaryForeground },
              ]}
            >
              إنشاء منشور
            </Text>
          </Pressable>
        ) : null}
      </>
          ) : undefined
        }
        ListFooterComponent={
          <>
    {loadingMorePosts ? (
      <Text
        style={[
          styles.intro,
          { color: colors.mutedForeground, textAlign: "right" },
        ]}
      >
        جارٍ تحميل المزيد…
      </Text>
    ) : null}
    {loadMoreError ? (
      <View
        style={[
          styles.connectionLoadError,
          {
            backgroundColor: colors.card,
            borderColor: colors.destructive,
            borderWidth: 1,
          },
        ]}
      >
        <Text
          accessibilityRole="alert"
          style={[styles.intro, { color: colors.destructive }]}
        >
          {loadMoreError}
        </Text>
        <ActionButton
          label={loadingMorePosts ? "جارٍ التحميل…" : "إعادة المحاولة"}
          icon={loadingMorePosts ? "clock" : "refresh-cw"}
          secondary
          disabled={loadingMorePosts}
          onPress={onRetryLoadMore}
        />
      </View>
    ) : null}
          </>
        }
        style={styles.postListFill}
        contentContainerStyle={[
          styles.postListContent,
          { paddingBottom: 112 + insets.bottom },
        ]}
        refreshControl={refreshControl}
        onScroll={onScroll}
        scrollEventThrottle={onScroll ? 250 : undefined}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
      />
      <Modal
        visible={previewPost !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewPost(null)}
      >
        <View
          style={[styles.modalBackdrop, { backgroundColor: colors.overlay }]}
        >
          <View
            style={[
              styles.previewModal,
              {
                backgroundColor: colors.background,
                borderColor: colors.border,
              },
            ]}
          >
            {previewPost ? (
              <>
                <View style={styles.previewHeader}>
                  <View style={styles.previewHeading}>
                    <Text
                      style={[styles.postTitle, { color: colors.foreground }]}
                    >
                      معاينة المنشور
                    </Text>
                    <Text
                      numberOfLines={2}
                      style={[
                        styles.previewTitle,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      {displayPostTitle(previewPost)}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="إغلاق معاينة المنشور"
                    onPress={() => setPreviewPost(null)}
                    style={styles.previewCloseButton}
                  >
                    <Icon name="x" size={19} color={colors.mutedForeground} />
                  </Pressable>
                </View>
                <View style={styles.previewStatusRow}>
                  <StatusPill
                    label={statusInfo(previewPost.status, { autoPublish }).label}
                    tone={statusInfo(previewPost.status, { autoPublish }).tone}
                  />
                  <Text
                    style={[styles.postDate, { color: colors.mutedForeground }]}
                  >
                    {formatArabicDateTime(
                      previewPost.sourceMessageDate ?? previewPost.createdAt,
                    ) ?? "غير محدد"}
                  </Text>
                </View>
                <View style={styles.previewPlatformTabs}>
                  {activePreviewChannels.map((channel) => {
                    const selected = previewChannel === channel;
                    return (
                      <Pressable
                        key={channel}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        onPress={() => setPreviewChannel(channel)}
                        style={[
                          styles.previewPlatformTab,
                          {
                            borderColor: selected
                              ? colors.primary
                              : colors.border,
                            backgroundColor: selected
                              ? colors.accent
                              : colors.background,
                          },
                        ]}
                      >
                        <SocialPlatformIcon platform={channel} size={18} />
                        <Text
                          style={[
                            styles.reviewAction,
                            {
                              color: selected
                                ? colors.primary
                                : colors.mutedForeground,
                            },
                          ]}
                        >
                          {platformLabel(channel)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <ScrollView
                  style={styles.previewScroll}
                  contentContainerStyle={styles.previewScrollContent}
                >
                  <View
                    style={[
                      styles.platformFrame,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <View style={styles.platformFrameHeader}>
                      <View
                        style={[
                          styles.platformFrameAvatar,
                          { borderColor: colors.border },
                        ]}
                      >
                        <SocialPlatformIcon
                          platform={previewChannel}
                          size={30}
                        />
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text
                          style={[
                            styles.platformFrameName,
                            { color: colors.foreground },
                          ]}
                        >
                          {previewChannel === "instagram"
                            ? "حساب إنستغرام"
                            : "صفحة فيسبوك"}
                        </Text>
                        <Text
                          style={[
                            styles.platformFrameMeta,
                            { color: colors.mutedForeground },
                          ]}
                        >
                          {formatArabicDateTime(
                            previewPost.sourceMessageDate ??
                              previewPost.createdAt,
                          ) ?? "غير محدد"}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.platformFrameBadge,
                          { borderColor: colors.controlBorder },
                        ]}
                      >
                        <Text
                          style={[
                            styles.platformFrameBadgeText,
                            { color: colors.mutedForeground },
                          ]}
                        >
                          معاينة
                        </Text>
                      </View>
                    </View>
                    <View style={{ paddingHorizontal: 12, paddingBottom: 10 }}>
                      {previewTextLines(
                        previewText(previewPost, previewChannel),
                      ).map(({ text, isBullet, isHeading }, index) => (
                        <View
                          key={`${index}-${text}`}
                          style={[
                            isBullet
                              ? styles.previewBulletRow
                              : styles.previewLine,
                            isHeading && styles.previewSectionHeading,
                          ]}
                        >
                          {isBullet ? (
                            <Text
                              style={[
                                styles.previewBullet,
                                { color: colors.primary },
                              ]}
                            >
                              •
                            </Text>
                          ) : null}
                          <Text
                            selectable
                            style={[
                              styles.previewBody,
                              { color: colors.foreground },
                              isHeading && styles.previewHeadingText,
                            ]}
                          >
                            {text}
                          </Text>
                        </View>
                      ))}
                    </View>
                    {previewPost.mediaUrls?.[0] ? (
                      (() => {
                        const firstUrl = previewPost.mediaUrls[0];
                        const firstType = postMediaType(previewPost, firstUrl);
                        const firstThumb =
                          firstType === "video"
                            ? videoThumbnailUrl(
                                previewPost,
                                firstUrl,
                                0,
                                mediaPreviewUrls,
                              )
                            : null;
                        return firstType === "image" ? (
                          <Image
                            source={{
                              uri: mediaPreviewUrl(
                                firstUrl,
                                previewPost.mediaPreviewUrls?.[0],
                                mediaPreviewUrls,
                              ),
                            }}
                            style={styles.platformFrameMedia}
                            contentFit="cover"
                            cachePolicy="disk"
                            accessibilityLabel="وسيط المنشور كما سيظهر على المنصة"
                          />
                        ) : firstThumb != null &&
                          !failedMediaUrls.has(firstThumb) ? (
                          <Image
                            source={{ uri: firstThumb }}
                            style={styles.platformFrameMedia}
                            contentFit="cover"
                            cachePolicy="disk"
                            accessibilityLabel="فيديو المنشور كما سيظهر على المنصة"
                            onError={() => markMediaFailed(firstThumb)}
                          />
                        ) : (
                          <View
                            style={[
                              styles.platformFrameMedia,
                              {
                                backgroundColor: colors.accent,
                                alignItems: "center",
                                justifyContent: "center",
                                gap: 6,
                              },
                            ]}
                          >
                            <Icon
                              name={
                                firstType === "video" ? "play" : "file-text"
                              }
                              size={24}
                              color={colors.primary}
                            />
                            <Text
                              style={[
                                styles.mediaVideoLabel,
                                { color: colors.primary },
                              ]}
                            >
                              {firstType === "video" ? "فيديو" : "مستند"}
                            </Text>
                          </View>
                        );
                      })()
                    ) : null}
                    <View
                      style={[
                        styles.platformFrameActions,
                        { borderTopColor: colors.border },
                      ]}
                    >
                      {previewChannel === "instagram" ? (
                        <>
                          <Icon
                            name="heart"
                            size={16}
                            color={colors.mutedForeground}
                          />
                          <Icon
                            name="message-circle"
                            size={16}
                            color={colors.mutedForeground}
                          />
                          <Icon
                            name="send"
                            size={16}
                            color={colors.mutedForeground}
                          />
                        </>
                      ) : (
                        <>
                          <Icon
                            name="heart"
                            size={16}
                            color={colors.mutedForeground}
                          />
                          <Icon
                            name="message-circle"
                            size={16}
                            color={colors.mutedForeground}
                          />
                          <Icon
                            name="send"
                            size={16}
                            color={colors.mutedForeground}
                          />
                        </>
                      )}
                      <View style={{ flex: 1 }} />
                      <Text
                        style={[
                          styles.platformFrameActionLabel,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        {platformLabel(previewChannel)}
                      </Text>
                    </View>
                  </View>
                  {(previewPost.mediaUrls?.length ?? 0) > 1 ? (
                    <Text
                      style={[
                        styles.mediaLabel,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      {`+${formatArabicNumber((previewPost.mediaUrls?.length ?? 1) - 1)} وسائط إضافية في المنشور`}
                    </Text>
                  ) : null}
                </ScrollView>
                <View
                  style={[
                    styles.previewActionBar,
                    { borderTopColor: colors.border },
                  ]}
                >
                  {previewPost.status === "review" ? (
                    <ActionButton
                      compact
                      label={
                        approvingPostId === previewPost.id
                          ? "جارٍ الاعتماد…"
                          : "اعتماد"
                      }
                      icon="check"
                      disabled={
                        Boolean(postReadinessMessage(previewPost)) ||
                        approvingPostId === previewPost.id
                      }
                      onPress={() => {
                        const postToApprove = previewPost;
                        setApprovingPostId(postToApprove.id);
                        void onApprove(postToApprove)
                          .then(() => {
                            AccessibilityInfo.announceForAccessibility(
                              "تم اعتماد المنشور للنشر التلقائي",
                            );
                            setPreviewPost(null);
                          })
                          .finally(() => setApprovingPostId(null));
                      }}
                    />
                  ) : null}
                  {["review", "approved", "scheduled", "failed"].includes(
                    previewPost.status,
                  ) ? (
                    <ActionButton
                      compact
                      secondary
                      label={
                        previewPost.status === "failed"
                          ? "إعادة المحاولة"
                          : "نشر الآن"
                      }
                      icon={
                        previewPost.status === "failed"
                          ? "refresh-cw"
                          : "send"
                      }
                      disabled={Boolean(postReadinessMessage(previewPost))}
                      onPress={() => {
                        setPreviewPost(null);
                        onPublish(previewPost);
                      }}
                    />
                  ) : null}
                  <ActionButton
                    compact
                    secondary
                    label="تعديل"
                    icon="edit-3"
                    onPress={() => {
                      setPreviewPost(null);
                      onEdit(previewPost);
                    }}
                  />
                  <ActionButton
                    compact
                    secondary
                    label="إغلاق"
                    icon="x"
                    onPress={() => setPreviewPost(null)}
                  />
                </View>
              </>
            ) : null}
          </View>
        </View>
      </Modal>
    </>
  );
}
