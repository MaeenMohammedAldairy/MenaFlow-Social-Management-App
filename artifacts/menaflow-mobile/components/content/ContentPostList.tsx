import {
  memo,
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type ReactElement,
  type ReactNode,
  type SetStateAction,
} from "react";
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
import { router } from "expo-router";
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
import { formatUserErrorMessage } from "@/lib/user-error-message";
import {
  engagementChipText,
  engagementItems,
  engagementSummary,
  metricsFreshness,
  primaryMetric,
} from "@/lib/post-engagement";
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
import { styles } from "./content-styles";

type ContentPostListProps = {
  header?: ReactNode;
  ready?: boolean;
  refreshControl?: ReactElement<RefreshControlProps>;
  onScroll?: ScrollViewProps["onScroll"];
  visiblePosts: Post[];
  groupedPosts: Array<{ key: string; title: string; posts: Post[] }>;
  filter: PostStatus | "all";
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

type PostCardProps = {
  post: Post;
  ready: boolean;
  filter: PostStatus | "all";
  autoPublish: boolean;
  mediaPreviewUrls: Record<string, string>;
  failedMediaUrls: Set<string>;
  markMediaFailed: (mediaUrl: string) => void;
  verifyingPostId: string | null;
  verificationFeedback: Record<string, string>;
  onVerifyFacebookStatus: (postId: string) => void;
  onEdit: (post: Post) => void;
  onPublish: (post: Post) => void;
  onApprove: (post: Post, options?: { silent?: boolean }) => Promise<boolean>;
  updatePostStatus: (postId: string, status: PostStatus) => Promise<void>;
  deletePost: (postId: string) => Promise<void>;
  expandedPostIds: Set<string>;
  setExpandedPostIds: Dispatch<SetStateAction<Set<string>>>;
  expandedActionPostIds: Set<string>;
  setExpandedActionPostIds: Dispatch<SetStateAction<Set<string>>>;
  approvingPostId: string | null;
  setApprovingPostId: Dispatch<SetStateAction<string | null>>;
  setPreviewPost: Dispatch<SetStateAction<Post | null>>;
  setPreviewChannel: Dispatch<SetStateAction<MetaChannel>>;
};

/**
 * One post card, memoized (2026-12-03 UI/UX review, F12).
 *
 * The card body moved here verbatim from the inline renderPostCard closure.
 * Memoization only pays because ContentPostList hands it stable callbacks
 * (latest-ref delegation below) — otherwise every parent render recreated
 * the handlers and re-rendered every visible media-heavy card.
 */
const PostCard = memo(function PostCard({
  post,
  ready,
  filter,
  autoPublish,
  mediaPreviewUrls,
  failedMediaUrls,
  markMediaFailed,
  verifyingPostId,
  verificationFeedback,
  onVerifyFacebookStatus,
  onEdit,
  onPublish,
  onApprove,
  updatePostStatus,
  deletePost,
  expandedPostIds,
  setExpandedPostIds,
  expandedActionPostIds,
  setExpandedActionPostIds,
  approvingPostId,
  setApprovingPostId,
  setPreviewPost,
  setPreviewChannel,
}: PostCardProps) {
  const colors = useColors();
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
    // Engagement lives in `post.metrics`, stored by the background refresh. One
    // strip shows the channel doing the most; the rest are one tap away in the
    // preview, because four chips per platform turns a card into a dashboard.
    const leadMetric = primaryMetric(post.metrics ?? []);
    const leadItems = engagementItems(leadMetric);
    const leadFreshness = leadMetric ? metricsFreshness(leadMetric) : null;
    const otherChannelsWithMetrics = (post.metrics ?? []).filter(
      (metric) => metric !== leadMetric && engagementItems(metric).length > 0,
    );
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
        <View style={styles.postHeader}>
          <StatusPill
            label={displayedStatus.label}
            tone={displayedStatus.tone}
          />
          <View style={styles.postTitleWrap}>
            {hasOwnTitle ? (
              <Text
                style={[styles.postTitle, { color: colors.foreground }]}
                numberOfLines={2}
              >
                {displayTitle}
              </Text>
            ) : null}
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
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`عرض تفاصيل ${displayTitle}`}
            hitSlop={6}
            testID="post-details"
            onPress={() =>
              router.push({ pathname: "/post/[id]", params: { id: post.id } })
            }
            style={[
              styles.postDetailsButton,
              { backgroundColor: colors.accent },
            ]}
          >
            <Icon name="chevron-left" size={17} color={colors.primary} />
          </Pressable>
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
                : "منصة ميتا"}{" "}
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

        {post.mediaUrls && post.mediaUrls.length > 0 && (
          <View style={styles.mediaPreview}>
            <View style={styles.mediaImages}>
              {post.mediaUrls.slice(0, 3).map((mediaUrl, index) => {
                const mediaType = postMediaType(post, mediaUrl);
                const previewUrl = mediaPreviewUrl(
                  mediaUrl,
                  post.mediaPreviewUrls?.[index],
                  mediaPreviewUrls,
                );
                const videoThumb =
                  mediaType === "video"
                    ? videoThumbnailUrl(
                        post,
                        mediaUrl,
                        index,
                        mediaPreviewUrls,
                      )
                    : null;
                const videoThumbFailed =
                  videoThumb != null && failedMediaUrls.has(videoThumb);
                return mediaType === "video" &&
                  videoThumb != null &&
                  !videoThumbFailed ? (
                  <View key={`${mediaUrl}-${index}`}>
                    <Image
                      source={{ uri: videoThumb }}
                      style={styles.mediaImage}
                      contentFit="cover"
                      cachePolicy="disk"
                      priority="low"
                      accessibilityLabel={`مصغّر فيديو ${index + 1} للمنشور`}
                      onError={() => markMediaFailed(videoThumb)}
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
                  </View>
                ) : mediaType === "video" ? (
                  <View
                    key={`${mediaUrl}-${index}`}
                    style={[
                      styles.mediaVideo,
                      { backgroundColor: colors.accent },
                    ]}
                  >
                    <Icon
                      name="play"
                      size={22}
                      color={colors.accentForeground}
                    />
                    <Text
                      style={[
                        styles.mediaVideoLabel,
                        { color: colors.accentForeground },
                      ]}
                    >
                      فيديو
                    </Text>
                  </View>
                ) : mediaType === "image" ? (
                  failedMediaUrls.has(previewUrl) ? (
                    <View
                      key={`${mediaUrl}-${index}`}
                      accessibilityLabel="تعذر تحميل الوسيط"
                      style={[
                        styles.mediaVideo,
                        { backgroundColor: colors.accent },
                      ]}
                    >
                      <Icon
                        name="alert-circle"
                        size={20}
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
                      key={`${mediaUrl}-${index}`}
                      source={{ uri: previewUrl }}
                      style={styles.mediaImage}
                      contentFit="cover"
                      cachePolicy="disk"
                      priority="low"
                      accessibilityLabel={`وسيط ${index + 1} للمنشور`}
                      onError={() => markMediaFailed(previewUrl)}
                    />
                  )
                ) : (
                  <View
                    key={`${mediaUrl}-${index}`}
                    style={[
                      styles.mediaVideo,
                      { backgroundColor: colors.accent },
                    ]}
                  >
                    <Text
                      style={[
                        styles.mediaVideoLabel,
                        { color: colors.accentForeground },
                      ]}
                    >
                      مستند
                    </Text>
                  </View>
                );
              })}
            </View>
            {post.mediaUrls.length > 3 ? (
              <Text
                style={[styles.mediaLabel, { color: colors.mutedForeground }]}
              >
                {`+${formatArabicNumber(post.mediaUrls.length - 3)} أخرى`}
              </Text>
            ) : null}
          </View>
        )}
        <Text
          style={[styles.postBody, { color: colors.foreground }]}
          numberOfLines={expanded ? undefined : 4}
        >
          {post.body || "لا يوجد نص للمنشور"}
        </Text>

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
              testID="post-complete-edit"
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

        {leadMetric && leadItems.length > 0 ? (
          <View
            accessibilityRole="text"
            accessibilityLabel={engagementSummary(
              leadItems,
              platformLabel(leadMetric.channel),
            )}
            style={[
              styles.engagementStrip,
              { backgroundColor: colors.accent, borderColor: colors.border },
            ]}
          >
            <View style={styles.engagementChips}>
              <SocialPlatformIcon platform={leadMetric.channel} size={15} />
              {leadItems.map((item) => (
                <View key={item.key} style={styles.engagementChip}>
                  <Text
                    style={[styles.engagementChipValue, { color: colors.foreground }]}
                  >
                    {engagementChipText(item)}
                  </Text>
                </View>
              ))}
            </View>
            <View style={styles.engagementMeta}>
              {otherChannelsWithMetrics.length > 0 ? (
                <Text style={[styles.engagementMetaText, { color: colors.mutedForeground }]}>
                  {otherChannelsWithMetrics.map((metric) =>
                    platformLabel(metric.channel),
                  ).join(" · ")}{" "}
                  أيضاً
                </Text>
              ) : null}
              {leadFreshness?.label ? (
                <Text
                  style={[
                    styles.engagementMetaText,
                    {
                      color: leadFreshness.stale
                        ? colors.warning
                        : colors.mutedForeground,
                    },
                  ]}
                >
                  {leadFreshness.label}
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}

        <View style={styles.postFooter}>
          {post.channels.length > 0 ? (
            <View style={styles.postChannels}>
              {post.channels.map((channel) => (
                <View
                  key={channel}
                  accessibilityLabel={`منصة ${platformLabel(channel)}`}
                  style={[
                    styles.postChannelBadge,
                    { borderColor: colors.border },
                  ]}
                >
                  <SocialPlatformIcon platform={channel} size={16} />
                  <Text
                    style={[
                      styles.postChannel,
                      {
                        color:
                          channel === "facebook"
                            ? colors.facebook
                            : channel === "instagram"
                              ? colors.instagram
                              : colors.green,
                      },
                    ]}
                  >
                    {platformLabel(channel)}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}

          <View style={styles.postActions}>
            {primaryAction ? (
              (() => {
                const actionDisabled =
                  primaryAction === "publish" && Boolean(readinessMessage);
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      primaryAction === "preview"
                        ? "معاينة ومراجعة المنشور"
                        : primaryAction === "submit"
                          ? "إرسال المنشور للمراجعة"
                          : post.status === "failed"
                            ? "إعادة محاولة النشر"
                            : "نشر المنشور"
                    }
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
                    setPreviewChannel(
                      previewChannels(post)[0] ?? "facebook",
                    );
                    setPreviewPost(post);
                  } else if (primaryAction === "submit") {
                    void updatePostStatus(post.id, "review").catch(
                      (error) =>
                        showAppNotice({
                          title: "تعذر إرسال المنشور للمراجعة",
                          message: formatUserErrorMessage(
                            error,
                            "تعذر تحديث حالة المنشور.",
                          ),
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
                  {primaryAction === "preview"
                    ? "مراجعة المنشور"
                    : primaryAction === "submit"
                      ? "إرسال للمراجعة"
                      : post.status === "failed"
                        ? "إعادة المحاولة"
                        : "نشر الآن"}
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
                testID="post-approve-auto"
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
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: actionsExpanded }}
              onPress={() =>
                setExpandedActionPostIds((current) => {
                  const next = new Set(current);
                  if (next.has(post.id)) next.delete(post.id);
                  else next.add(post.id);
                  return next;
                })
              }
              style={[
                styles.morePostActionsButton,
                { borderColor: colors.border },
              ]}
            >
              <Text
                style={[
                  styles.reviewAction,
                  { color: colors.foreground },
                ]}
              >
                المزيد
              </Text>
              <Icon
                name={actionsExpanded ? "chevron-up" : "chevron-down"}
                size={15}
                color={colors.mutedForeground}
              />
            </Pressable>
            {actionsExpanded ? (
              <View
                style={[
                  styles.secondaryPostActions,
                  { borderTopColor: colors.border },
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="عرض تفاصيل المنشور"
                  testID="post-details-secondary"
                  onPress={() =>
                    router.push({
                      pathname: "/post/[id]",
                      params: { id: post.id },
                    })
                  }
                  style={[
                    styles.postActionButton,
                    { borderColor: colors.border },
                  ]}
                >
                  <Text
                    style={[
                      styles.reviewAction,
                      { color: colors.primary },
                    ]}
                  >
                    التفاصيل
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  testID="post-edit"
                  onPress={() => onEdit(post)}
                  style={[
                    styles.postActionButton,
                    { borderColor: colors.border },
                  ]}
                >
                  <Text
                    style={[
                      styles.reviewAction,
                      { color: colors.primary },
                    ]}
                  >
                    تعديل
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="معاينة المنشور والنتيجة"
                  testID="post-preview"
                  onPress={() => {
                    setPreviewChannel(
                      previewChannels(post)[0] ?? "facebook",
                    );
                    setPreviewPost(post);
                  }}
                  style={[
                    styles.postActionButton,
                    { borderColor: colors.border },
                  ]}
                >
                  <Text
                    style={[
                      styles.reviewAction,
                      { color: colors.primary },
                    ]}
                  >
                    المعاينة
                  </Text>
                </Pressable>
                {post.status !== "published" &&
                post.status !== "publishing" &&
                post.status !== "failed" ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={Boolean(readinessMessage)}
                    accessibilityState={{
                      disabled: Boolean(readinessMessage),
                    }}
                    testID="post-publish"
                    onPress={() => onPublish(post)}
                    style={[
                      styles.postActionButton,
                      {
                        borderColor: colors.border,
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
                      {post.status === "draft" || post.status === "review"
                        ? "اعتماد ونشر"
                        : "نشر يدوي"}
                    </Text>
                  </Pressable>
                ) : null}
                {post.status !== "draft" &&
                post.status !== "published" &&
                post.status !== "publishing" ? (
                  <Pressable
                    accessibilityRole="button"
                    testID="post-save-draft"
                    onPress={() =>
                      void updatePostStatus(post.id, "draft").catch(
                        (error) =>
                          showAppNotice({
                            title: "تعذر حفظ المسودة",
                            message: formatUserErrorMessage(
                              error,
                              "تعذر تحديث حالة المنشور.",
                            ),
                            tone: "error",
                          }),
                      )
                    }
                    style={[
                      styles.postActionButton,
                      { borderColor: colors.border },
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
                {post.status !== "publishing" ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="حذف المنشور"
                    testID="post-delete"
                    style={styles.deleteActionButton}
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
                                  message: formatUserErrorMessage(
                                    error,
                                    "تعذر حذف المنشور من مساحة العمل.",
                                  ),
                                  tone: "error",
                                }),
                              ),
                          },
                        ],
                      )
                    }
                  >
                    <Icon
                      name="trash-2"
                      size={16}
                      color={colors.destructive}
                    />
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        </View>
      </View>
    );
  
});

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

  // Latest-ref delegation: the parent recreates these handlers on every
  // render (search typing, polling). Forwarding through a ref keeps the
  // identities passed to PostCard stable, which is what makes memo work,
  // while always invoking the freshest closure — behavior is unchanged.
  const handlersRef = useRef({
    onEdit,
    onPublish,
    onApprove,
    onVerifyFacebookStatus,
    updatePostStatus,
    deletePost,
    onMediaError,
  });
  handlersRef.current = {
    onEdit,
    onPublish,
    onApprove,
    onVerifyFacebookStatus,
    updatePostStatus,
    deletePost,
    onMediaError,
  };
  const stableOnEdit = useCallback((post: Post) => handlersRef.current.onEdit(post), []);
  const stableOnPublish = useCallback((post: Post) => handlersRef.current.onPublish(post), []);
  const stableOnApprove = useCallback(
    (post: Post, options?: { silent?: boolean }) =>
      handlersRef.current.onApprove(post, options),
    [],
  );
  const stableOnVerify = useCallback(
    (postId: string) => handlersRef.current.onVerifyFacebookStatus(postId),
    [],
  );
  const stableUpdatePostStatus = useCallback(
    (postId: string, status: PostStatus) =>
      handlersRef.current.updatePostStatus(postId, status),
    [],
  );
  const stableDeletePost = useCallback(
    (postId: string) => handlersRef.current.deletePost(postId),
    [],
  );
  const markMediaFailed = useCallback((mediaUrl: string) => {
    setFailedMediaUrls((current) => new Set(current).add(mediaUrl));
    const resourceKey = signedMediaResourceKey(mediaUrl);
    if (!resourceKey) return;
    const lastAttempt = mediaRefreshAttempts.current.get(resourceKey) ?? 0;
    if (Date.now() - lastAttempt < 60_000) return;
    mediaRefreshAttempts.current.set(resourceKey, Date.now());
    handlersRef.current.onMediaError();
  }, []);

  const listItems = ready
    ? groupedPosts.flatMap((group) => [
        { kind: "group" as const, group },
        ...group.posts.map((post) => ({ kind: "post" as const, post })),
      ])
    : [];

  return (
    <>
      <FlatList
        data={listItems}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={7}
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
            <PostCard
              post={item.post}
              ready={ready}
              filter={filter}
              autoPublish={autoPublish}
              mediaPreviewUrls={mediaPreviewUrls}
              failedMediaUrls={failedMediaUrls}
              markMediaFailed={markMediaFailed}
              verifyingPostId={verifyingPostId}
              verificationFeedback={verificationFeedback}
              onVerifyFacebookStatus={stableOnVerify}
              onEdit={stableOnEdit}
              onPublish={stableOnPublish}
              onApprove={stableOnApprove}
              updatePostStatus={stableUpdatePostStatus}
              deletePost={stableDeletePost}
              expandedPostIds={expandedPostIds}
              setExpandedPostIds={setExpandedPostIds}
              expandedActionPostIds={expandedActionPostIds}
              setExpandedActionPostIds={setExpandedActionPostIds}
              approvingPostId={approvingPostId}
              setApprovingPostId={setApprovingPostId}
              setPreviewPost={setPreviewPost}
              setPreviewChannel={setPreviewChannel}
            />
          )
        }
        ListHeaderComponent={header ? <>{header}</> : undefined}
        ListEmptyComponent={
          ready && visiblePosts.length === 0 && !loadingMorePosts ? (
      <>
        <EmptyState
          icon="file-plus"
          title={
            !hasActiveFilters && filter === "all"
              ? "لا توجد منشورات بعد"
              : hasActiveFilters
                ? "لا توجد نتائج"
                : "لا توجد عناصر في هذا القسم"
          }
          body={
            !hasActiveFilters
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
            testID="post-create-empty"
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
                      styles.previewBodyCard,
                      { backgroundColor: colors.accent },
                    ]}
                  >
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
                              { color: colors.accentForeground },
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
                  {previewPost.mediaUrls?.length ? (
                    <View style={styles.previewMediaSection}>
                      <Text
                        style={[styles.mediaLabel, { color: colors.primary }]}
                      >
                        الوسائط ({previewPost.mediaUrls.length})
                      </Text>
                      <View style={styles.previewMediaList}>
                        {previewPost.mediaUrls.map((mediaUrl, index) => {
                          const mediaType = postMediaType(
                            previewPost,
                            mediaUrl,
                          );
                          const videoThumb =
                            mediaType === "video"
                              ? videoThumbnailUrl(
                                  previewPost,
                                  mediaUrl,
                                  index,
                                  mediaPreviewUrls,
                                )
                              : null;
                          return mediaType === "image" ? (
                            <Image
                              key={`${mediaUrl}-${index}`}
                              source={{
                                uri: mediaPreviewUrl(
                                  mediaUrl,
                                  previewPost.mediaPreviewUrls?.[index],
                                  mediaPreviewUrls,
                                ),
                              }}
                              style={styles.mediaImage}
                              contentFit="cover"
                              cachePolicy="disk"
                              accessibilityLabel={`وسيط ${index + 1} للمنشور`}
                            />
                          ) : mediaType === "video" &&
                            videoThumb != null &&
                            !failedMediaUrls.has(videoThumb) ? (
                            <View key={`${mediaUrl}-${index}`}>
                              <Image
                                source={{ uri: videoThumb }}
                                style={styles.mediaImage}
                                contentFit="cover"
                                cachePolicy="disk"
                                accessibilityLabel={`مصغّر فيديو ${index + 1} للمنشور`}
                                onError={() => markMediaFailed(videoThumb)}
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
                            </View>
                          ) : (
                            <View
                              key={`${mediaUrl}-${index}`}
                              style={[
                                styles.previewMediaPlaceholder,
                                { backgroundColor: colors.accent },
                              ]}
                            >
                              <Icon
                                name={
                                  mediaType === "video" ? "play" : "file-text"
                                }
                                size={18}
                                color={colors.accentForeground}
                              />
                              <Text
                                style={[
                                  styles.mediaVideoLabel,
                                  { color: colors.accentForeground },
                                ]}
                              >
                                {mediaType === "video" ? "فيديو" : "مستند"}
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    </View>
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
