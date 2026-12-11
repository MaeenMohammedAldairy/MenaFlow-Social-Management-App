/**
 * `/post/[id]` — the full record of one post.
 *
 * The list card is a decision surface: one status, a truncated body and a
 * primary action. This screen is the reference view behind it — the complete
 * text, every media item, each platform's publish result, the stored engagement
 * numbers, the source message and the timestamps. Editing and publishing are
 * not re-implemented here: the same `ContentPostDialogs` and publishing
 * workflow the list uses are mounted, so both surfaces behave identically.
 *
 * The post itself is read from `StudioContext` (the same cache the list shows),
 * which is why a stale or deep-linked id ends in the "not found" state instead
 * of a fetch: the API has no single-post endpoint.
 */
import React, { useCallback, useMemo, useState } from "react";
import {
  AccessibilityInfo,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  View,
} from "react-native";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { AppAlert as Alert, showAppNotice } from "@/components/AppFeedback";
import { CairoText as Text } from "@/components/CairoTypography";
import {
  LucideIcon as Icon,
  type LucideIconName,
} from "@/components/LucideIcon";
import { Skeleton } from "@/components/Skeleton";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import {
  ActionButton,
  BrandHeader,
  EmptyState,
  Page,
  Panel,
  StatusPill,
  navigateBack,
} from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { useWhatsAppMediaPreviewRefresh } from "@/hooks/use-whatsapp-media-preview-refresh";
import {
  useContentPublishingWorkflow,
  type MetaChannel,
} from "@/hooks/use-content-publishing-workflow";
import { useStudio, type Channel, type Post } from "@/context/StudioContext";
import {
  getGetSocialConnectionsQueryKey,
  getSocialConnections,
} from "@workspace/api-client-react";
import { isLocalAuthDisabled } from "@/constants/auth";
import { ContentPostDialogs } from "@/components/content/ContentPostDialogs";
import { PostPreviewModal } from "@/components/content/PostPreviewModal";
import { styles } from "@/components/content/content-styles";
import { PostAnalyticsHistoryPanel } from "@/components/analytics/PostAnalyticsHistoryPanel";
import {
  formatArabicDate,
  formatArabicDateTime,
  formatArabicNumber,
} from "@/lib/formatting";
import {
  canVerifyFacebookOutcome,
  displayPostTitle,
  hasPostTitle,
  mediaPreviewUrl,
  mediaUrlForApp,
  platformLabel,
  postMediaType,
  postReadiness,
  publishChannelOutcomeReason,
  publishReasonLabel,
  statusInfo,
  whatsappMediaIdFromUrl,
} from "@/lib/content-utils";
import {
  engagementRateByReach,
  metricsFreshness,
  type PostMetricSnapshot,
} from "@/lib/post-engagement";
import { formatUserErrorMessage } from "@/lib/user-error-message";

const POSTS_FALLBACK = "/(tabs)/content" as const;

const SOURCE_LABELS: Record<string, string> = {
  whatsapp: "رسالة واتساب",
  meta_import: "منشور مستورد من ميتا",
  product: "منتج من الكتالوج",
  extraction: "مستخرج من رسالة",
  order: "طلب",
  publication: "نشر",
  manual: "إنشاء يدوي",
};

const PUBLISH_STATUS_LABELS: Record<string, string> = {
  published: "تم النشر",
  failed: "تعذّر النشر",
  unknown: "غير مؤكد",
  publishing: "جارٍ النشر",
  scheduled: "مجدول",
  skipped: "لم يُرسل",
};

type MetricKey =
  | "likes"
  | "comments"
  | "shares"
  | "saves"
  | "reach"
  | "impressions"
  | "clicks";

const METRIC_ROWS: ReadonlyArray<{
  key: MetricKey;
  label: string;
  icon: LucideIconName;
}> = [
  { key: "likes", label: "إعجاب", icon: "heart" },
  { key: "comments", label: "تعليق", icon: "message-circle" },
  { key: "shares", label: "مشاركة", icon: "share-2" },
  { key: "saves", label: "حفظ", icon: "save" },
  { key: "reach", label: "وصول", icon: "users" },
  { key: "impressions", label: "ظهور", icon: "eye" },
  { key: "clicks", label: "نقرة", icon: "link-2" },
];

type ChannelPublishResult = {
  channel: MetaChannel;
  status: string;
  url: string | null;
  reason: unknown;
};

function isMetaChannel(channel: Channel): channel is MetaChannel {
  return channel === "facebook" || channel === "instagram";
}

function channelResults(post: Post): ChannelPublishResult[] {
  return post.channels.filter(isMetaChannel).flatMap((channel) => {
    const result = post.publishResults?.[channel];
    if (!result || typeof result !== "object") return [];
    const record = result as Record<string, unknown>;
    if (typeof record.status !== "string") return [];
    return [
      {
        channel,
        status: record.status,
        url:
          typeof record.url === "string" && record.url.startsWith("https://")
            ? record.url
            : null,
        reason: record.reason,
      },
    ];
  });
}

function publishStatusLabel(status: string): string {
  return PUBLISH_STATUS_LABELS[status] ?? status;
}

function readinessMessageFor(post: Post): string | null {
  const { hasText, hasMedia } = postReadiness(post);
  if (!hasText && !hasMedia) {
    return "أضف نصاً وأرفق وسيطاً واحداً على الأقل قبل الاعتماد أو النشر.";
  }
  if (!hasText) return "أضف نصاً للمنشور قبل اعتماده أو نشره.";
  if (!hasMedia)
    return "أرفق وسيطاً واحداً على الأقل قبل اعتماد المنشور أو نشره.";
  return null;
}

/**
 * The image a media slot can actually render. Videos only get a real thumbnail
 * when one was generated; the raw file must never reach `<Image>` or it flips
 * into a permanent error state.
 */
function mediaThumbnail(
  post: Post,
  mediaUrl: string,
  index: number,
  previewUrls: Record<string, string>,
): string | null {
  if (postMediaType(post, mediaUrl) === "image") {
    return mediaPreviewUrl(
      mediaUrl,
      post.mediaPreviewUrls?.[index],
      previewUrls,
    );
  }
  const mediaId = whatsappMediaIdFromUrl(mediaUrl);
  const thumbnail =
    (mediaId ? previewUrls[`${mediaId}:thumbnail`] : undefined) ??
    post.mediaPreviewUrls?.[index];
  return thumbnail ? mediaUrlForApp(thumbnail) : null;
}

/** The original (not thumbnail) URL for the full-screen viewer. */
function fullMediaUrl(
  mediaUrl: string,
  previewUrls: Record<string, string>,
): string {
  const mediaId = whatsappMediaIdFromUrl(mediaUrl);
  return mediaUrlForApp(
    (mediaId ? previewUrls[mediaId] : undefined) ?? mediaUrl,
  );
}

function instagramBody(post: Post): string | null {
  const body = post.metadata?.instagramBody;
  if (typeof body !== "string") return null;
  const trimmed = body.trim();
  return trimmed && trimmed !== post.body.trim() ? trimmed : null;
}

function importedPermalink(post: Post): string | null {
  const url = post.metadata?.permalinkUrl;
  return typeof url === "string" && url.startsWith("https://") ? url : null;
}

function isUnknownFacebook(post: Post): boolean {
  const result = post.publishResults?.facebook;
  return canVerifyFacebookOutcome(
    post.status,
    result && typeof result === "object"
      ? (result as Record<string, unknown>).status
      : null,
  );
}

function hexColorForChannel(
  channel: Channel,
  colors: ReturnType<typeof useColors>,
): string {
  if (channel === "facebook") return colors.facebook;
  if (channel === "instagram") return colors.instagram;
  return colors.green;
}

export function PostDetailScreen({ userId }: { userId: string | null }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id?: string }>();
  const routeId = (params.id ?? "").trim();
  const {
    posts,
    ready,
    storageError,
    updatePost,
    updatePostStatus,
    publishPost,
    deletePost,
    refreshPosts,
    autoPublishSettings,
  } = useStudio();
  const post = useMemo(
    () => posts.find((item) => item.id === routeId) ?? null,
    [posts, routeId],
  );
  const mediaPreviewUrls = useWhatsAppMediaPreviewRefresh(posts);
  const publishingWorkflow = useContentPublishingWorkflow({
    autoPublish: autoPublishSettings.enabled,
    autoPublishChannels: autoPublishSettings.channels,
    updatePostStatus,
    refreshPosts,
    publishPost,
    posts,
  });
  const {
    publishDialogPostId,
    setPublishDialogPostId,
    publishing,
    publishMessage,
    setPublishMessage,
    publishOutcome,
    setPublishOutcome,
    publishChannelResults,
    setPublishChannelResults,
    selectedPublishChannels,
    setSelectedPublishChannels,
    resumingPartial,
    retryChannels,
    setRetryChannels,
    retryConfirmationVisible,
    setRetryConfirmationVisible,
    verifyingPostId,
    verificationFeedback,
    onPublish,
    togglePublishChannel,
    onApprove,
    onVerifyFacebookStatus,
    publishAndShowResult,
  } = publishingWorkflow;

  // The publish dialog needs the platforms actually linked to this workspace,
  // exactly as the list screen resolves them.
  const connectionsQuery = useQuery({
    queryKey: [
      ...getGetSocialConnectionsQueryKey(),
      userId ?? "local",
    ] as const,
    queryFn: getSocialConnections,
    enabled: isLocalAuthDisabled || Boolean(userId),
    retry: 2,
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
  });
  const connectedChannels = useMemo<MetaChannel[]>(() => {
    const data = connectionsQuery.data;
    if (!data) return [];
    return [
      ...(data.facebook ? (["facebook"] as const) : []),
      ...(data.instagram ? (["instagram"] as const) : []),
    ];
  }, [connectionsQuery.data]);
  const connectionsLoaded =
    connectionsQuery.isSuccess || connectionsQuery.isError;

  const [refreshing, setRefreshing] = useState(false);
  const [approving, setApproving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [editingMediaUrls, setEditingMediaUrls] = useState<string[]>([]);
  const [failedMediaUrls, setFailedMediaUrls] = useState<Set<string>>(
    () => new Set(),
  );
  const [viewer, setViewer] = useState<{ uri: string; label: string } | null>(
    null,
  );
  const [previewOpen, setPreviewOpen] = useState(false);
  const markMediaFailed = useCallback((mediaUrl: string) => {
    setFailedMediaUrls((current) => new Set(current).add(mediaUrl));
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshPosts();
    } finally {
      setRefreshing(false);
    }
  }, [refreshPosts]);

  const onEdit = (target: Post) => {
    setEditingPostId(target.id);
    setEditingBody(target.body);
    setEditingMediaUrls(target.mediaUrls ?? []);
  };

  const onDelete = (target: Post) => {
    Alert.alert(
      "حذف المنشور؟",
      target.status === "published"
        ? "سيُحذف سجل المنشور من مساحة العمل والخادم فقط؛ وسيبقى المنشور على المنصة."
        : "سيُحذف هذا المنشور نهائياً من مساحة العمل والخادم.",
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "حذف",
          style: "destructive",
          onPress: () => {
            // The store removes the post optimistically, so the screen loses
            // its subject before the server answers; without this flag the
            // page would flash "المنشور غير موجود" during the request.
            setDeleting(true);
            void deletePost(target.id)
              .then(() => {
                showAppNotice({
                  title: "تم حذف المنشور",
                  message: "أُزيل المنشور من مساحة العمل.",
                  tone: "success",
                });
                navigateBack(POSTS_FALLBACK);
              })
              .catch((error) => {
                setDeleting(false);
                showAppNotice({
                  title: "تعذر حذف المنشور",
                  message: formatUserErrorMessage(
                    error,
                    "تعذر حذف المنشور من مساحة العمل.",
                  ),
                  tone: "error",
                });
              });
          },
        },
      ],
    );
  };

  const onApproveCurrent = async (target: Post) => {
    setApproving(true);
    try {
      const approved = await onApprove(target);
      if (approved) {
        AccessibilityInfo.announceForAccessibility(
          autoPublishSettings.enabled
            ? "تم اعتماد المنشور للنشر التلقائي"
            : "تم اعتماد المنشور، والنشر التلقائي متوقف",
        );
      }
      return approved;
    } finally {
      setApproving(false);
    }
  };

  const onSaveDraft = (target: Post) => {
    void updatePostStatus(target.id, "draft").catch((error) =>
      showAppNotice({
        title: "تعذر حفظ المسودة",
        message: formatUserErrorMessage(error, "تعذر تحديث حالة المنشور."),
        tone: "error",
      }),
    );
  };

  const onSendToReview = (target: Post) => {
    void updatePostStatus(target.id, "review").catch((error) =>
      showAppNotice({
        title: "تعذر إرسال المنشور للمراجعة",
        message: formatUserErrorMessage(error, "تعذر تحديث حالة المنشور."),
        tone: "error",
      }),
    );
  };

  const header = (
    <BrandHeader
      title="تفاصيل المنشور"
      back={{ href: POSTS_FALLBACK, label: "المنشورات" }}
    />
  );

  if (!ready) {
    return (
      <Page contentMaxWidth={880}>
        {header}
        {storageError ? (
          <EmptyState
            icon="alert-circle"
            title="تعذّر تحميل المنشور"
            body={storageError}
          />
        ) : (
          <Panel>
            <View
              accessible
              accessibilityLabel="جارٍ تحميل تفاصيل المنشور"
              style={styles.detailsStack}
            >
              <Skeleton width={96} height={22} radius={11} />
              <Skeleton width="86%" height={18} radius={6} />
              <Skeleton width="100%" height={10} radius={5} />
              <Skeleton width="94%" height={10} radius={5} />
              <Skeleton width="62%" height={10} radius={5} />
              <Skeleton style={styles.skeletonMediaBlock} />
              <Skeleton width="100%" height={48} radius={15} />
            </View>
          </Panel>
        )}
      </Page>
    );
  }

  if (!post) {
    return (
      <Page contentMaxWidth={880}>
        {header}
        {deleting ? (
          <Panel>
            <View
              accessible
              accessibilityLabel="جارٍ حذف المنشور"
              style={styles.detailsStack}
            >
              <Skeleton width="70%" height={16} radius={6} />
              <Skeleton width="100%" height={10} radius={5} />
              <Skeleton width="54%" height={10} radius={5} />
            </View>
          </Panel>
        ) : (
          <>
            <EmptyState
              icon="file-text"
              title="المنشور غير موجود"
              body={
                routeId
                  ? "لا يوجد منشور بهذا المعرّف في مساحة العمل الحالية. قد يكون محذوفاً، أو لم يُحمَّل بعد ضمن الصفحات المسحوبة من الخادم."
                  : "لم يصل معرّف المنشور مع هذا الرابط."
              }
            />
            <ActionButton
              label="العودة إلى المنشورات"
              icon="chevron-right"
              onPress={() => navigateBack(POSTS_FALLBACK)}
            />
            <ActionButton
              label={refreshing ? "جارٍ التحديث…" : "تحديث المنشورات"}
              icon="refresh-cw"
              secondary
              disabled={refreshing}
              onPress={() => void onRefresh()}
            />
          </>
        )}
      </Page>
    );
  }

  const results = channelResults(post);
  const hasSuccessfulChannel = results.some(
    (result) => result.status === "published",
  );
  const hasUnsuccessfulChannel = results.some((result) =>
    ["failed", "unknown", "skipped"].includes(result.status) ||
    (post.status === "failed" && result.status === "publishing"),
  );
  const baseStatus = statusInfo(post.status, {
    autoPublish: autoPublishSettings.enabled,
  });
  const status =
    hasSuccessfulChannel && hasUnsuccessfulChannel
      ? {
          ...baseStatus,
          label: "نشر جزئي",
          tone: "amber" as const,
          headline: "نجح النشر على بعض المنصات فقط",
          nextStep: "أعد المحاولة للقناة المتعثرة من حالة النشر",
          needsAttention: true,
        }
      : baseStatus;
  // The headline/next-step strip borrows the status tone so a failed or
  // waiting post is recognisable before its pill is even read.
  const statusStrip = {
    red: {
      icon: "alert-circle" as const,
      backgroundColor: colors.destructiveSoft,
      borderColor: colors.destructive,
      foregroundColor: colors.destructive,
    },
    amber: {
      icon: "clock" as const,
      backgroundColor: colors.warningSoft,
      borderColor: colors.warning,
      foregroundColor: colors.warning,
    },
    green: {
      icon: "check-circle" as const,
      backgroundColor: colors.accent,
      borderColor: colors.border,
      foregroundColor: colors.accentForeground,
    },
    blue: {
      icon: "send" as const,
      backgroundColor: colors.blueSoft,
      borderColor: colors.border,
      foregroundColor: colors.blue,
    },
    muted: {
      icon: "info" as const,
      backgroundColor: colors.secondary,
      borderColor: colors.border,
      foregroundColor: colors.mutedForeground,
    },
  }[status.tone];
  const readiness = postReadiness(post);
  const readinessMessage = readinessMessageFor(post);
  const failures = results.filter((result) =>
    ["failed", "unknown", "skipped"].includes(result.status) ||
    (post.status === "failed" && result.status === "publishing"),
  );
  const hasOwnTitle = hasPostTitle(post);
  const mediaUrls = post.mediaUrls ?? [];
  const reviewReason =
    (results.length === 0 ? post.error : null) ||
    (typeof post.metadata?.reviewReason === "string"
      ? post.metadata.reviewReason
      : null);
  const instagramVariant = instagramBody(post);
  const permalink = importedPermalink(post);
  const importedPlatform =
    post.metadata?.externalPlatform === "facebook" ||
    post.metadata?.externalPlatform === "instagram"
      ? post.metadata.externalPlatform
      : null;
  const canEdit = post.status !== "publishing";
  const canPublish =
    post.status === "review" ||
    post.status === "approved" ||
    post.status === "scheduled" ||
    post.status === "failed";
  const canApprove = post.status === "review";
  const canSendToReview = post.status === "draft";
  const canSaveDraft =
    post.status !== "draft" &&
    post.status !== "published" &&
    post.status !== "publishing";
  const showActions =
    canEdit ||
    canPublish ||
    canApprove ||
    canSendToReview ||
    canSaveDraft ||
    failures.length > 0;

  return (
    <Page
      contentMaxWidth={880}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void onRefresh()}
          tintColor={colors.primary}
        />
      }
    >
      {header}

      <View style={styles.detailsStack}>
        <Panel style={styles.detailsSummary}>
          <View style={styles.detailsTopRow}>
            <StatusPill label={status.label} tone={status.tone} />
            <View
              style={[
                styles.metaChip,
                {
                  backgroundColor: colors.secondary,
                  borderColor: colors.border,
                },
              ]}
            >
              <Icon name="clock" size={13} color={colors.mutedForeground} />
              <Text
                style={[styles.metaChipText, { color: colors.mutedForeground }]}
              >
                {post.status === "scheduled" && post.scheduledAt
                  ? `سيُنشر ${formatArabicDateTime(post.scheduledAt) ?? ""}`
                  : (formatArabicDate(
                      post.sourceMessageDate ?? post.createdAt,
                    ) ?? "غير محدد")}
              </Text>
            </View>
          </View>

          {hasOwnTitle ? (
            <Text
              selectable
              style={[styles.detailsTitle, { color: colors.foreground }]}
            >
              {post.title.trim()}
            </Text>
          ) : (
            <Text
              style={[styles.detailsCaption, { color: colors.mutedForeground }]}
            >
              {displayPostTitle(post)} · بدون عنوان مستقل
            </Text>
          )}

          <View
            style={[
              styles.detailsNextStep,
              {
                backgroundColor: statusStrip.backgroundColor,
                borderColor: statusStrip.borderColor,
              },
            ]}
          >
            <Icon
              name={statusStrip.icon}
              size={16}
              color={statusStrip.foregroundColor}
            />
            <Text
              style={[
                styles.detailsCaption,
                { color: colors.foreground, flexShrink: 1 },
              ]}
            >
              {status.headline} — {status.nextStep}
            </Text>
          </View>

          {post.channels.length > 0 ? (
            <View style={styles.detailsChipsRow}>
              {post.channels.map((channel) => (
                <View
                  key={channel}
                  accessibilityLabel={`منصة ${platformLabel(channel)}`}
                  style={[
                    styles.postChannelBadge,
                    {
                      borderColor: colors.border,
                      backgroundColor: colors.background,
                    },
                  ]}
                >
                  <SocialPlatformIcon platform={channel} size={16} />
                  <Text
                    style={[
                      styles.postChannel,
                      { color: hexColorForChannel(channel, colors) },
                    ]}
                  >
                    {platformLabel(channel)}
                  </Text>
                </View>
              ))}
            </View>
          ) : (
            <Text
              style={[styles.detailsCaption, { color: colors.mutedForeground }]}
            >
              لم تُحدَّد منصة لهذا المنشور بعد.
            </Text>
          )}

          {post.status !== "published" && post.status !== "publishing" ? (
            <View style={styles.readinessRow}>
              {(
                [
                  {
                    ready: readiness.hasText,
                    readyLabel: "النص جاهز",
                    missingLabel: "النص ناقص",
                  },
                  {
                    ready: readiness.hasMedia,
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
                    style={[
                      styles.readinessChip,
                      {
                        borderColor: chipColor,
                        backgroundColor: chip.ready
                          ? colors.greenSoft
                          : colors.destructiveSoft,
                      },
                    ]}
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
              {readinessMessage ? (
                <Text
                  style={[
                    styles.detailsCaption,
                    { color: colors.mutedForeground, flexBasis: "100%" },
                  ]}
                >
                  {readinessMessage}
                </Text>
              ) : null}
            </View>
          ) : null}

          {reviewReason &&
          (post.status === "review" || post.status === "failed") ? (
            <View
              accessibilityRole="alert"
              style={[
                styles.detailsNotice,
                {
                  borderColor:
                    post.status === "failed"
                      ? colors.destructive
                      : colors.warning,
                  backgroundColor:
                    post.status === "failed"
                      ? colors.destructiveSoft
                      : colors.warningSoft,
                },
              ]}
            >
              <View style={styles.dateChip}>
                <Icon
                  name="alert-circle"
                  size={15}
                  color={
                    post.status === "failed"
                      ? colors.destructive
                      : colors.warning
                  }
                />
                <Text
                  style={[
                    styles.detailsSectionHeading,
                    {
                      color:
                        post.status === "failed"
                          ? colors.destructive
                          : colors.warning,
                    },
                  ]}
                >
                  {post.status === "review" ? "سبب المراجعة" : "سبب الفشل"}
                </Text>
              </View>
              <Text
                style={[styles.detailsCaption, { color: colors.foreground }]}
              >
                {publishReasonLabel(reviewReason) ??
                  (post.status === "failed"
                    ? "تعذّر النشر. راجع اتصال الحساب وصلاحياته ثم أعد المحاولة."
                    : reviewReason)}
              </Text>
            </View>
          ) : null}
        </Panel>

        {showActions ? (
          <Panel>
            <DetailsSectionHeader icon="zap" title="إجراءات" />
            <View style={styles.detailsActions}>
              {canSendToReview ? (
                <ActionButton
                  label="إرسال للمراجعة"
                  icon="send"
                  style={{ width: "100%" }}
                  onPress={() => onSendToReview(post)}
                />
              ) : canApprove ? (
                <ActionButton
                  label={
                    approving
                      ? "جارٍ الاعتماد…"
                      : autoPublishSettings.enabled
                        ? "اعتماد للنشر التلقائي"
                        : "اعتماد المنشور"
                  }
                  icon={approving ? "clock" : "check"}
                  disabled={Boolean(readinessMessage) || approving}
                  style={{ width: "100%" }}
                  onPress={() => void onApproveCurrent(post)}
                />
              ) : canPublish ? (
                <ActionButton
                  label={
                    post.status === "failed" ? "إعادة المحاولة" : "نشر الآن"
                  }
                  icon={post.status === "failed" ? "refresh-cw" : "send"}
                  disabled={Boolean(readinessMessage)}
                  style={{ width: "100%" }}
                  onPress={() => onPublish(post)}
                />
              ) : null}
              {canEdit ||
              canSaveDraft ||
              (canPublish && (canApprove || canSendToReview)) ||
              isUnknownFacebook(post) ? (
                <View style={styles.detailsActionsRow}>
                  <ActionButton
                    label="معاينة"
                    icon="eye"
                    secondary
                    style={{ flexGrow: 1, flexBasis: "42%" }}
                    onPress={() => setPreviewOpen(true)}
                  />
                  {canPublish && (canApprove || canSendToReview) ? (
                    <ActionButton
                      label={
                        post.status === "failed" ? "إعادة المحاولة" : "نشر الآن"
                      }
                      icon={post.status === "failed" ? "refresh-cw" : "send"}
                      secondary
                      disabled={Boolean(readinessMessage)}
                      style={{ flexGrow: 1, flexBasis: "42%" }}
                      onPress={() => onPublish(post)}
                    />
                  ) : null}
                  {canEdit ? (
                    <ActionButton
                      label="تعديل"
                      icon="edit-3"
                      secondary
                      style={{ flexGrow: 1, flexBasis: "42%" }}
                      onPress={() => onEdit(post)}
                    />
                  ) : null}
                  {canSaveDraft ? (
                    <ActionButton
                      label="حفظ كمسودة"
                      icon="save"
                      secondary
                      style={{ flexGrow: 1, flexBasis: "42%" }}
                      onPress={() => onSaveDraft(post)}
                    />
                  ) : null}
                  {isUnknownFacebook(post) ? (
                    <ActionButton
                      label={
                        verifyingPostId === post.id
                          ? "جارٍ التحقق…"
                          : "تحقق من حالة فيسبوك"
                      }
                      icon={verifyingPostId === post.id ? "clock" : "shield"}
                      secondary
                      disabled={verifyingPostId !== null}
                      style={{ flexGrow: 1, flexBasis: "42%" }}
                      onPress={() => void onVerifyFacebookStatus(post.id)}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
            {verificationFeedback[post.id] ? (
              <Text
                accessibilityLiveRegion="polite"
                style={[
                  styles.detailsCaption,
                  { color: colors.mutedForeground },
                ]}
              >
                {verificationFeedback[post.id]}
              </Text>
            ) : null}
            {publishing ? (
              <Text
                accessibilityLiveRegion="polite"
                style={[
                  styles.detailsCaption,
                  { color: colors.mutedForeground },
                ]}
              >
                جارٍ النشر… لا تغلق الشاشة حتى تظهر النتيجة.
              </Text>
            ) : null}
          </Panel>
        ) : null}

        <Panel>
          <DetailsSectionHeader icon="file-text" title="نص المنشور" />
          <Text
            selectable
            style={[styles.detailsBody, { color: colors.foreground }]}
          >
            {post.body.trim() || "لا يوجد نص للمنشور."}
          </Text>
          {instagramVariant ? (
            <View
              style={[
                styles.detailsVariantCard,
                {
                  backgroundColor: colors.background,
                  borderColor: colors.border,
                },
              ]}
            >
              <View style={styles.dateChip}>
                <SocialPlatformIcon platform="instagram" size={16} />
                <Text
                  style={[
                    styles.detailsSectionHeading,
                    { color: colors.instagram },
                  ]}
                >
                  نص إنستغرام
                </Text>
              </View>
              <Text
                selectable
                style={[styles.detailsBody, { color: colors.foreground }]}
              >
                {instagramVariant}
              </Text>
            </View>
          ) : null}
          {post.sourceText?.trim() &&
          post.sourceText.trim() !== post.body.trim() ? (
            <View
              style={[
                styles.detailsSourceBox,
                {
                  backgroundColor: colors.secondary,
                  borderColor: colors.border,
                },
              ]}
            >
              <Text
                style={[
                  styles.detailsSectionHeading,
                  { color: colors.mutedForeground },
                ]}
              >
                {post.sourceType === "whatsapp"
                  ? "الرسالة المصدر من واتساب"
                  : "النص المصدر"}
              </Text>
              <Text
                selectable
                style={[
                  styles.detailsCaption,
                  { color: colors.mutedForeground },
                ]}
              >
                {post.sourceText}
              </Text>
            </View>
          ) : null}
        </Panel>

        <Panel>
          <DetailsSectionHeader
            icon="image"
            title={
              mediaUrls.length > 0
                ? `الوسائط (${formatArabicNumber(mediaUrls.length)})`
                : "الوسائط"
            }
          />
          {mediaUrls.length === 0 ? (
            <Text
              style={[styles.detailsCaption, { color: colors.mutedForeground }]}
            >
              لا توجد وسائط مرفقة بهذا المنشور.
            </Text>
          ) : (
            <View style={styles.detailsMediaGrid}>
              {mediaUrls.map((mediaUrl, index) => {
                const mediaType = postMediaType(post, mediaUrl);
                const thumbnail = mediaThumbnail(
                  post,
                  mediaUrl,
                  index,
                  mediaPreviewUrls,
                );
                const label = `وسيط ${formatArabicNumber(index + 1)} للمنشور`;
                const failed = thumbnail
                  ? failedMediaUrls.has(thumbnail)
                  : false;
                const markFailed = () => {
                  if (!thumbnail) return;
                  setFailedMediaUrls((current) =>
                    new Set(current).add(thumbnail),
                  );
                };
                if (thumbnail && !failed) {
                  return (
                    <Pressable
                      key={`${mediaUrl}-${index}`}
                      accessibilityRole="button"
                      accessibilityLabel={
                        mediaType === "video"
                          ? `${label}، عرض الصورة المصغرة للفيديو`
                          : `${label}، عرض بحجم كامل`
                      }
                      onPress={() =>
                        setViewer({
                          uri:
                            mediaType === "image"
                              ? fullMediaUrl(mediaUrl, mediaPreviewUrls)
                              : thumbnail,
                          label: `${mediaType === "video" ? "صورة مصغرة للفيديو" : "صورة"} ${formatArabicNumber(index + 1)} من ${formatArabicNumber(mediaUrls.length)}`,
                        })
                      }
                      style={({ pressed }) => [
                        styles.detailsMediaItem,
                        {
                          backgroundColor: colors.accent,
                          borderWidth: 1,
                          borderColor: colors.border,
                          opacity: pressed ? 0.86 : 1,
                        },
                      ]}
                    >
                      <Image
                        source={{ uri: thumbnail }}
                        style={styles.detailsMediaImage}
                        contentFit="cover"
                        cachePolicy="disk"
                        accessibilityLabel={label}
                        onError={markFailed}
                      />
                      {mediaType === "video" ? (
                        <View
                          style={[
                            styles.mediaVideoBadge,
                            { backgroundColor: colors.primary },
                          ]}
                        >
                          <Icon
                            name="image"
                            size={12}
                            color={colors.primaryForeground}
                          />
                          <Text
                            style={[
                              styles.mediaVideoLabel,
                              { color: colors.primaryForeground },
                            ]}
                          >
                            صورة الفيديو
                          </Text>
                        </View>
                      ) : null}
                    </Pressable>
                  );
                }
                return (
                  <View
                    key={`${mediaUrl}-${index}`}
                    style={[
                      styles.detailsMediaItem,
                      styles.detailsMediaPlaceholder,
                      {
                        backgroundColor: colors.accent,
                        borderColor: failed
                          ? colors.destructive
                          : colors.border,
                        borderStyle: "dashed",
                      },
                    ]}
                  >
                    <Icon
                      name={
                        failed
                          ? "alert-circle"
                          : mediaType === "video"
                            ? "image"
                            : mediaType === "image"
                              ? "image"
                              : "file-text"
                      }
                      size={20}
                      color={
                        failed ? colors.destructive : colors.accentForeground
                      }
                    />
                    <Text
                      style={[
                        styles.mediaVideoLabel,
                        {
                          color: failed
                            ? colors.destructive
                            : colors.accentForeground,
                        },
                      ]}
                    >
                      {failed
                        ? "تعذر التحميل"
                        : mediaType === "video"
                          ? "لا تتوفر معاينة للفيديو"
                          : mediaType === "image"
                            ? "صورة"
                            : "مستند"}
                    </Text>
                  </View>
                );
              })}
            </View>
          )}
        </Panel>

        {post.channels.length > 0 ? (
          <Panel>
            <DetailsSectionHeader icon="send" title="حالة النشر" />
            {results.length === 0 ? (
              <Text
                style={[
                  styles.detailsCaption,
                  { color: colors.mutedForeground },
                ]}
              >
                {post.status === "published"
                  ? "لم تُرجع المنصات تفاصيل النشر لهذا المنشور."
                  : "لم يُنشر هذا المنشور على أي منصة بعد."}
              </Text>
            ) : (
              results.map((result) => {
                const published = result.status === "published";
                const interrupted = post.status === "failed" && result.status === "publishing";
                const pending = !interrupted && (result.status === "publishing" || result.status === "scheduled");
                const tone = published
                  ? colors.green
                  : pending
                    ? colors.blue
                    : result.status === "unknown" || result.status === "skipped" || interrupted
                      ? colors.warning
                      : colors.destructive;
                return (
                  <View
                    key={result.channel}
                    style={[
                      styles.detailsChannelRow,
                      {
                        borderColor: colors.border,
                        backgroundColor: colors.background,
                      },
                    ]}
                  >
                    <View style={styles.detailsChannelHeader}>
                      <SocialPlatformIcon platform={result.channel} size={18} />
                      <Text
                        style={[
                          styles.detailsChannelName,
                          { color: colors.foreground },
                        ]}
                      >
                        {platformLabel(result.channel)}
                      </Text>
                      <View
                        style={[
                          styles.readinessChip,
                          {
                            borderColor: tone,
                            backgroundColor: published
                              ? colors.greenSoft
                              : pending
                                ? colors.blueSoft
                                : result.status === "unknown" ||
                                    (result.status === "skipped" || interrupted)
                                  ? colors.warningSoft
                                  : colors.destructiveSoft,
                          },
                        ]}
                      >
                        <Icon
                          name={
                            published
                              ? "check"
                              : pending
                                ? "clock"
                                : result.status === "unknown" ||
                                    (result.status === "skipped" || interrupted)
                                  ? "help-circle"
                                  : "alert-circle"
                          }
                          size={13}
                          color={tone}
                        />
                        <Text
                          style={[styles.readinessChipText, { color: tone }]}
                        >
                          {interrupted ? "غير مؤكد" : publishStatusLabel(result.status)}
                        </Text>
                      </View>
                    </View>
                    {!published && publishChannelOutcomeReason(post.status, result.status, result.channel, result.reason) ? (
                      <Text
                        style={[
                          styles.detailsCaption,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        {publishChannelOutcomeReason(post.status, result.status, result.channel, result.reason)}
                      </Text>
                    ) : null}
                    {result.url ? (
                      <Pressable
                        accessibilityRole="link"
                        accessibilityLabel={`فتح المنشور على ${platformLabel(result.channel)}`}
                        onPress={() => {
                          void Linking.openURL(result.url!).catch(() =>
                            showAppNotice({
                              title: "تعذر فتح الرابط",
                              message: "تحقق من اتصال الجهاز ثم أعد المحاولة.",
                              tone: "error",
                            }),
                          );
                        }}
                        style={({ pressed }) => [
                          styles.publishLinkRow,
                          styles.metaChip,
                          {
                            backgroundColor: colors.card,
                            borderColor: colors.primary,
                            alignSelf: "flex-start",
                            opacity: pressed ? 0.8 : 1,
                          },
                        ]}
                      >
                        <Icon
                          name="external-link"
                          size={14}
                          color={colors.primary}
                        />
                        <Text
                          style={[
                            styles.reviewAction,
                            { color: colors.primary },
                          ]}
                        >
                          عرض على {platformLabel(result.channel)}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                );
              })
            )}

            {permalink ? (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel="فتح المنشور الأصلي على المنصة"
                onPress={() => {
                  void Linking.openURL(permalink).catch(() =>
                    showAppNotice({
                      title: "تعذر فتح المنشور",
                      message: "تحقق من اتصال الجهاز ثم أعد المحاولة.",
                      tone: "error",
                    }),
                  );
                }}
                style={({ pressed }) => [
                  styles.publishLinkRow,
                  styles.metaChip,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.primary,
                    alignSelf: "flex-start",
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <Icon name="external-link" size={14} color={colors.primary} />
                <Text style={[styles.reviewAction, { color: colors.primary }]}>
                  المنشور الأصلي على{" "}
                  {importedPlatform
                    ? platformLabel(importedPlatform)
                    : "المنصة"}
                </Text>
              </Pressable>
            ) : null}

            {post.status === "failed" && failures.length > 0 ? (
              <View
                accessibilityRole="alert"
                style={[
                  styles.detailsNotice,
                  {
                    borderColor: colors.destructive,
                    backgroundColor: colors.destructiveSoft,
                  },
                ]}
              >
                <View style={styles.dateChip}>
                  <Icon
                    name="alert-circle"
                    size={15}
                    color={colors.destructive}
                  />
                  <Text
                    style={[
                      styles.detailsSectionHeading,
                      { color: colors.destructive },
                    ]}
                  >
                    مطلوب إجراء — {status.nextStep}
                  </Text>
                </View>
                {results
                  .filter((result) => result.status === "published")
                  .map((result) => (
                    <Text
                      key={result.channel}
                      style={[styles.detailsCaption, { color: colors.green }]}
                    >
                      تم النشر بنجاح على {platformLabel(result.channel)}.
                    </Text>
                  ))}
                {failures.map((result) => (
                  <Text
                    key={result.channel}
                    style={[
                      styles.detailsCaption,
                      { color: colors.destructive },
                    ]}
                  >
                    {result.status === "unknown" || result.status === "publishing"
                      ? `لم يتأكد النشر على ${platformLabel(result.channel)}.`
                      : `تعذّر النشر على ${platformLabel(result.channel)}.`}
                  </Text>
                ))}
              </View>
            ) : null}
          </Panel>
        ) : null}

        <Panel>
          <DetailsSectionHeader icon="bar-chart-2" title="أحدث قراءة أداء" />
          <Text
            style={[styles.detailsCaption, { color: colors.mutedForeground }]}
          >
            تُعرض الأرقام لكل منصة على حدة من آخر قراءة ناجحة. الوصول بين المنصات
            ليس عدد أشخاص فريدين ولا يُجمع.
          </Text>
          {post.metrics && post.metrics.length > 0 ? (
            post.metrics.map((metric, index) => (
              <EngagementCard
                key={`${metric.channel}-${index}`}
                metric={metric}
                colors={colors}
              />
            ))
          ) : (
            <View
              style={[
                styles.analyticsEmpty,
                {
                  backgroundColor: colors.secondary,
                  borderColor: colors.border,
                },
              ]}
            >
              <Icon
                name="bar-chart-2"
                size={18}
                color={colors.mutedForeground}
              />
              <Text
                style={[styles.detailsCaption, { color: colors.foreground }]}
              >
                {post.status === "published"
                  ? "لم تُجلب بيانات أداء لهذا المنشور بعد، أو لا تدعم المنصة إتاحتها حالياً."
                  : "ستظهر بيانات الأداء بعد نشر المنشور وتوفرها من المنصة."}
              </Text>
            </View>
          )}
          <Text
            style={[
              styles.analyticsFootnote,
              { color: colors.mutedForeground },
            ]}
          >
            معدل التفاعل المعروض = (الإعجابات + التعليقات + المشاركات + مرات
            الحفظ) ÷ الوصول. لا يُعرض عند نقص أي مكوّن.
          </Text>
        </Panel>

        {post ? (
          <PostAnalyticsHistoryPanel postId={post.id} userId={userId} />
        ) : null}

        <Panel>
          <DetailsSectionHeader icon="info" title="بيانات المنشور" />
          {(
            [
              {
                label: "أُنشئ",
                icon: "clock" as const,
                value: formatArabicDateTime(post.createdAt) ?? "غير محدد",
              },
              ...(post.updatedAt
                ? [
                    {
                      label: "آخر تحديث",
                      icon: "refresh-cw" as const,
                      value: formatArabicDateTime(post.updatedAt) ?? "غير محدد",
                    },
                  ]
                : []),
              ...(post.scheduledAt
                ? [
                    {
                      label: "موعد النشر",
                      icon: "send" as const,
                      value:
                        formatArabicDateTime(post.scheduledAt) ?? "غير محدد",
                    },
                  ]
                : []),
              ...(post.sourceMessageDate
                ? [
                    {
                      label: "تاريخ الرسالة المصدر",
                      icon: "message-circle" as const,
                      value:
                        formatArabicDateTime(post.sourceMessageDate) ??
                        "غير محدد",
                    },
                  ]
                : []),
              {
                label: "المصدر",
                icon: "info" as const,
                value: post.sourceType
                  ? (SOURCE_LABELS[post.sourceType] ?? post.sourceType)
                  : "غير معروف",
              },
              ...(post.sourceGroupName
                ? [
                    {
                      label: "مجموعة واتساب",
                      icon: "whatsapp" as const,
                      value: post.sourceGroupName,
                    },
                  ]
                : []),
              {
                label: "النشر التلقائي",
                icon: "zap" as const,
                value: autoPublishSettings.enabled
                  ? post.autoPublish
                    ? "مفعّل لهذا المنشور"
                    : "مفعّل للمساحة، وغير محدد لهذا المنشور"
                  : "متوقف",
              },
            ] as const
          ).map((row) => (
            <MetaRow
              key={row.label}
              label={row.label}
              value={row.value}
              icon={row.icon}
              divided
              colors={colors}
            />
          ))}
          <MetaRow
            label="معرّف المنشور"
            value={post.id}
            icon="file-text"
            colors={colors}
            ltr
          />
        </Panel>

        {post.status !== "publishing" ? (
          <Panel
            style={{
              borderColor: colors.destructive,
              backgroundColor: colors.destructiveSoft,
            }}
          >
            <DetailsSectionHeader
              icon="trash-2"
              title="حذف المنشور"
              destructive
            />
            <Text style={[styles.detailsCaption, { color: colors.foreground }]}>
              {post.status === "published"
                ? "حذف السجل يزيل المنشور من مساحة العمل ولوحة التقارير فقط؛ ويبقى ظاهراً على المنصة."
                : "سيُحذف هذا المنشور نهائياً مع وسائطه من مساحة العمل والخادم."}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="حذف المنشور"
              onPress={() => onDelete(post)}
              style={({ pressed }) => [
                styles.detailsDeleteButton,
                {
                  backgroundColor: colors.destructive,
                  borderColor: colors.destructive,
                  opacity: pressed ? 0.85 : 1,
                  transform: [{ scale: pressed ? 0.99 : 1 }],
                },
              ]}
            >
              <Icon
                name="trash-2"
                size={17}
                color={colors.destructiveForeground}
              />
              <Text
                style={[
                  styles.reviewAction,
                  { color: colors.destructiveForeground },
                ]}
              >
                حذف المنشور
              </Text>
            </Pressable>
          </Panel>
        ) : null}
      </View>

      <ContentPostDialogs
        posts={posts}
        mediaPreviewUrls={mediaPreviewUrls}
        editingPostId={editingPostId}
        setEditingPostId={setEditingPostId}
        editingBody={editingBody}
        setEditingBody={setEditingBody}
        editingMediaUrls={editingMediaUrls}
        setEditingMediaUrls={setEditingMediaUrls}
        updatePost={updatePost}
        publishDialogPostId={publishDialogPostId}
        setPublishDialogPostId={setPublishDialogPostId}
        publishMessage={publishMessage}
        setPublishMessage={setPublishMessage}
        publishOutcome={publishOutcome}
        setPublishOutcome={setPublishOutcome}
        publishChannelResults={publishChannelResults}
        setPublishChannelResults={setPublishChannelResults}
        onRetryFailedChannel={(failedChannel) => {
          if (!publishDialogPostId) return;
          void publishAndShowResult(publishDialogPostId, [failedChannel]);
        }}
        selectedPublishChannels={selectedPublishChannels}
        setSelectedPublishChannels={setSelectedPublishChannels}
        resumingPartial={resumingPartial}
        onTogglePublishChannel={togglePublishChannel}
        connectedChannels={connectedChannels}
        connectionsLoaded={connectionsLoaded}
        publishing={publishing}
        publishAndShowResult={publishAndShowResult}
        retryChannels={retryChannels}
        setRetryChannels={setRetryChannels}
        retryConfirmationVisible={retryConfirmationVisible}
        setRetryConfirmationVisible={setRetryConfirmationVisible}
      />

      {previewOpen ? (
        <PostPreviewModal
          key={post.id}
          post={post}
          autoPublish={autoPublishSettings.enabled}
          mediaPreviewUrls={mediaPreviewUrls}
          failedMediaUrls={failedMediaUrls}
          markMediaFailed={markMediaFailed}
          approving={approving}
          onApprove={onApproveCurrent}
          onPublish={(target) => {
            setPreviewOpen(false);
            onPublish(target);
          }}
          onEdit={(target) => {
            setPreviewOpen(false);
            onEdit(target);
          }}
          onClose={() => setPreviewOpen(false)}
        />
      ) : null}

      <Modal
        visible={viewer !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setViewer(null)}
      >
        <View style={styles.detailsViewerBackdrop} accessibilityViewIsModal>
          {viewer ? (
            <>
              <Image
                source={{ uri: viewer.uri }}
                style={styles.detailsViewerImage}
                contentFit="contain"
                accessibilityLabel={viewer.label}
              />
              <View
                style={[
                  styles.viewerCaptionPill,
                  { backgroundColor: colors.mediaOverlay },
                ]}
              >
                <Text style={[styles.detailsViewerCaption, { marginTop: 0 }]}>
                  {viewer.label}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إغلاق العرض"
                onPress={() => setViewer(null)}
                style={({ pressed }) => [
                  styles.detailsViewerClose,
                  {
                    backgroundColor: colors.mediaOverlay,
                    top: insets.top + 16,
                    right: insets.right + 16,
                    borderColor: "rgba(255, 255, 255, 0.35)",
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <Icon name="x" size={22} color="#FFFFFF" />
              </Pressable>
            </>
          ) : null}
        </View>
      </Modal>
    </Page>
  );
}

/**
 * Section heading with a small icon badge, so the six panels read as distinct
 * blocks (text, media, publishing, engagement…) instead of one long stack of
 * identically-titled cards. `destructive` recolors badge and title for the
 * delete panel.
 */
function DetailsSectionHeader({
  icon,
  title,
  destructive = false,
}: {
  icon: LucideIconName;
  title: string;
  destructive?: boolean;
}) {
  const colors = useColors();
  return (
    <View style={styles.detailsSectionHeader}>
      <View
        style={[
          styles.detailsSectionIcon,
          {
            backgroundColor: destructive
              ? colors.destructiveSoft
              : colors.accent,
          },
        ]}
      >
        <Icon
          name={icon}
          size={17}
          color={destructive ? colors.destructive : colors.primary}
        />
      </View>
      <Text
        style={[
          styles.detailsSectionTitleText,
          { color: destructive ? colors.destructive : colors.foreground },
        ]}
      >
        {title}
      </Text>
    </View>
  );
}

function MetaRow({
  label,
  value,
  colors,
  icon,
  divided = false,
  ltr = false,
}: {
  label: string;
  value: string;
  colors: ReturnType<typeof useColors>;
  icon: LucideIconName;
  divided?: boolean;
  ltr?: boolean;
}) {
  return (
    <View
      style={[
        styles.detailsMetaRow,
        divided
          ? { borderBottomWidth: 1, borderBottomColor: colors.border }
          : null,
      ]}
    >
      <View style={styles.dateChip}>
        <View
          style={[styles.metaRowIcon, { backgroundColor: colors.secondary }]}
        >
          <Icon name={icon} size={15} color={colors.mutedForeground} />
        </View>
        <Text
          style={[styles.detailsMetaLabel, { color: colors.mutedForeground }]}
        >
          {label}
        </Text>
      </View>
      <Text
        selectable
        style={[
          styles.detailsMetaValue,
          { color: colors.foreground },
          ltr ? { writingDirection: "ltr" as const } : null,
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

function EngagementCard({
  metric,
  colors,
}: {
  metric: PostMetricSnapshot;
  colors: ReturnType<typeof useColors>;
}) {
  const freshness = metricsFreshness(metric);
  const engagementRate = engagementRateByReach(metric);
  const rows = METRIC_ROWS.flatMap(({ key, label, icon }) => {
    const value = metric[key];
    return typeof value === "number" && value >= 0
      ? [{ key, label, value, icon }]
      : [];
  });
  return (
    <View
      style={[
        styles.detailsEngagementCard,
        {
          borderColor: colors.border,
          backgroundColor: colors.background,
        },
      ]}
    >
      <View style={styles.detailsChannelHeader}>
        <SocialPlatformIcon platform={metric.channel} size={18} />
        <Text style={[styles.detailsChannelName, { color: colors.foreground }]}>
          {platformLabel(metric.channel)}
        </Text>
        {freshness.label ? (
          <View
            style={[
              styles.metaChip,
              {
                backgroundColor: freshness.stale
                  ? colors.warningSoft
                  : colors.secondary,
                borderColor: freshness.stale ? colors.warning : colors.border,
              },
            ]}
          >
            <Icon
              name="clock"
              size={12}
              color={freshness.stale ? colors.warning : colors.mutedForeground}
            />
            <Text
              style={[
                styles.metaChipText,
                {
                  color: freshness.stale
                    ? colors.warning
                    : colors.mutedForeground,
                },
              ]}
            >
              {freshness.label}
            </Text>
          </View>
        ) : null}
      </View>
      {rows.length === 0 ? (
        <Text
          style={[styles.detailsCaption, { color: colors.mutedForeground }]}
        >
          {metric.error
            ? "تعذّر تحديث أرقام هذه المنصة."
            : "لم تُرجع المنصة أرقام تفاعل بعد."}
        </Text>
      ) : (
        <View style={styles.detailsMetricGrid}>
          {rows.map((row) => (
            <View
              key={row.key}
              accessible
              accessibilityLabel={`${row.label}: ${formatArabicNumber(row.value)}`}
              style={[
                styles.detailsMetric,
                {
                  borderColor: colors.border,
                  backgroundColor: colors.card,
                },
              ]}
            >
              <View
                style={[
                  styles.detailsMetricIconWrap,
                  { backgroundColor: colors.accent },
                ]}
              >
                <Icon name={row.icon} size={14} color={colors.primary} />
              </View>
              <Text
                style={[
                  styles.detailsMetricValue,
                  { color: colors.foreground },
                ]}
              >
                {formatArabicNumber(row.value)}
              </Text>
              <Text
                style={[
                  styles.detailsMetricLabel,
                  { color: colors.mutedForeground },
                ]}
              >
                {row.label}
              </Text>
            </View>
          ))}
        </View>
      )}
      {engagementRate !== null ? (
        <View
          style={[styles.engagementRateRow, { borderTopColor: colors.border }]}
        >
          <Text
            style={[
              styles.detailsMetricLabel,
              { color: colors.mutedForeground },
            ]}
          >
            معدل التفاعل حسب الوصول
          </Text>
          <Text style={[styles.engagementRateValue, { color: colors.primary }]}>
            {formatArabicNumber(Number(engagementRate.toFixed(1)))}٪
          </Text>
        </View>
      ) : null}
    </View>
  );
}
