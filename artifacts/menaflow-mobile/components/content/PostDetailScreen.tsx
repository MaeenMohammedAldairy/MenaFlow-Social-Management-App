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
import { useLocalSearchParams } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { AppAlert as Alert, showAppNotice } from "@/components/AppFeedback";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { Skeleton } from "@/components/Skeleton";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import {
  ActionButton,
  BrandHeader,
  EmptyState,
  Page,
  Panel,
  SectionTitle,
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
import { styles } from "@/components/content/content-styles";
import {
  formatArabicDate,
  formatArabicDateTime,
  formatArabicNumber,
} from "@/lib/formatting";
import {
  displayPostTitle,
  hasPostTitle,
  mediaPreviewUrl,
  mediaUrlForApp,
  platformLabel,
  postMediaType,
  postReadiness,
  publishReasonLabel,
  statusInfo,
  whatsappMediaIdFromUrl,
} from "@/lib/content-utils";
import {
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

const METRIC_ROWS: ReadonlyArray<{ key: MetricKey; label: string }> = [
  { key: "likes", label: "إعجاب" },
  { key: "comments", label: "تعليق" },
  { key: "shares", label: "مشاركة" },
  { key: "saves", label: "حفظ" },
  { key: "reach", label: "وصول" },
  { key: "impressions", label: "ظهور" },
  { key: "clicks", label: "نقرة" },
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
  return (
    Boolean(result) &&
    typeof result === "object" &&
    (result as Record<string, unknown>).status === "unknown"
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
          "تم اعتماد المنشور للنشر التلقائي",
        );
      }
    } finally {
      setApproving(false);
    }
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
      <Page>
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
            </View>
          </Panel>
        )}
      </Page>
    );
  }

  if (!post) {
    return (
      <Page>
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

  const status = statusInfo(post.status, {
    autoPublish: autoPublishSettings.enabled,
  });
  const readiness = postReadiness(post);
  const readinessMessage = readinessMessageFor(post);
  const results = channelResults(post);
  const failures = results.filter((result) => result.status !== "published");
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
  const showActions =
    canEdit ||
    canPublish ||
    canApprove ||
    canSendToReview ||
    failures.length > 0;

  return (
    <Page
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
            <Text
              style={[styles.detailsCaption, { color: colors.mutedForeground }]}
            >
              {post.status === "scheduled" && post.scheduledAt
                ? `سيُنشر ${formatArabicDateTime(post.scheduledAt) ?? ""}`
                : (formatArabicDate(post.sourceMessageDate ?? post.createdAt) ??
                  "غير محدد")}
            </Text>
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

          <Text
            style={[styles.detailsCaption, { color: colors.mutedForeground }]}
          >
            {status.headline} — {status.nextStep}
          </Text>

          {post.channels.length > 0 ? (
            <View style={styles.detailsChipsRow}>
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
                  backgroundColor: colors.card,
                },
              ]}
            >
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
            <SectionTitle title="إجراءات" />
            <View style={styles.detailsActions}>
              {canSendToReview ? (
                <ActionButton
                  label="إرسال للمراجعة"
                  icon="send"
                  onPress={() => onSendToReview(post)}
                />
              ) : null}
              {canApprove ? (
                <ActionButton
                  label={approving ? "جارٍ الاعتماد…" : "اعتماد للنشر التلقائي"}
                  icon={approving ? "clock" : "check"}
                  disabled={Boolean(readinessMessage) || approving}
                  onPress={() => void onApproveCurrent(post)}
                />
              ) : null}
              {canPublish ? (
                <ActionButton
                  label={
                    post.status === "failed" ? "إعادة المحاولة" : "نشر الآن"
                  }
                  icon={post.status === "failed" ? "refresh-cw" : "send"}
                  secondary={canApprove || canSendToReview}
                  disabled={Boolean(readinessMessage)}
                  onPress={() => onPublish(post)}
                />
              ) : null}
              {canEdit ? (
                <ActionButton
                  label="تعديل"
                  icon="edit-3"
                  secondary
                  onPress={() => onEdit(post)}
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
                  disabled={verifyingPostId === post.id}
                  onPress={() => void onVerifyFacebookStatus(post.id)}
                />
              ) : null}
            </View>
            {verificationFeedback[post.id] ? (
              <Text
                accessibilityRole="text"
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
          <SectionTitle title="نص المنشور" />
          <Text
            selectable
            style={[styles.detailsBody, { color: colors.foreground }]}
          >
            {post.body.trim() || "لا يوجد نص للمنشور."}
          </Text>
          {instagramVariant ? (
            <>
              <Text
                style={[
                  styles.detailsSectionHeading,
                  { color: colors.primary },
                ]}
              >
                نص إنستغرام
              </Text>
              <Text
                selectable
                style={[styles.detailsBody, { color: colors.foreground }]}
              >
                {instagramVariant}
              </Text>
            </>
          ) : null}
          {post.sourceText?.trim() &&
          post.sourceText.trim() !== post.body.trim() ? (
            <>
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
            </>
          ) : null}
        </Panel>

        <Panel>
          <SectionTitle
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
                      accessibilityLabel={`${label}، عرض بحجم كامل`}
                      onPress={() =>
                        setViewer({
                          uri:
                            mediaType === "image"
                              ? fullMediaUrl(mediaUrl, mediaPreviewUrls)
                              : thumbnail,
                          label: `${mediaType === "video" ? "فيديو" : "صورة"} ${formatArabicNumber(index + 1)} من ${formatArabicNumber(mediaUrls.length)}`,
                        })
                      }
                      style={({ pressed }) => [
                        styles.detailsMediaItem,
                        {
                          backgroundColor: colors.accent,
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
                            ? "play"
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
                          ? "فيديو"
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
            <SectionTitle title="حالة النشر" />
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
                const tone = published
                  ? colors.green
                  : result.status === "unknown"
                    ? colors.warning
                    : colors.destructive;
                return (
                  <View
                    key={result.channel}
                    style={[
                      styles.detailsChannelRow,
                      { borderColor: colors.border },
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
                        style={[styles.readinessChip, { borderColor: tone }]}
                      >
                        <Icon
                          name={
                            published
                              ? "check"
                              : result.status === "unknown"
                                ? "help-circle"
                                : "alert-circle"
                          }
                          size={13}
                          color={tone}
                        />
                        <Text
                          style={[styles.readinessChipText, { color: tone }]}
                        >
                          {publishStatusLabel(result.status)}
                        </Text>
                      </View>
                    </View>
                    {!published && publishReasonLabel(result.reason) ? (
                      <Text
                        style={[
                          styles.detailsCaption,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        {publishReasonLabel(result.reason)}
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
                        style={styles.publishLinkRow}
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
                style={styles.publishLinkRow}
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
                    backgroundColor: colors.card,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.detailsSectionHeading,
                    { color: colors.destructive },
                  ]}
                >
                  مطلوب إجراء — {status.nextStep}
                </Text>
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
                    {result.status === "unknown"
                      ? `لم يتأكد النشر على ${platformLabel(result.channel)}.`
                      : `تعذّر النشر على ${platformLabel(result.channel)}.`}
                  </Text>
                ))}
              </View>
            ) : null}
          </Panel>
        ) : null}

        {post.metrics && post.metrics.length > 0 ? (
          <Panel>
            <SectionTitle title="التفاعل" />
            {post.metrics.map((metric) => (
              <EngagementCard
                key={metric.channel}
                metric={metric}
                colors={colors}
              />
            ))}
          </Panel>
        ) : null}

        <Panel>
          <SectionTitle title="بيانات المنشور" />
          <MetaRow
            label="أُنشئ"
            value={formatArabicDateTime(post.createdAt) ?? "غير محدد"}
            colors={colors}
          />
          {post.updatedAt ? (
            <MetaRow
              label="آخر تحديث"
              value={formatArabicDateTime(post.updatedAt) ?? "غير محدد"}
              colors={colors}
            />
          ) : null}
          {post.scheduledAt ? (
            <MetaRow
              label="موعد النشر"
              value={formatArabicDateTime(post.scheduledAt) ?? "غير محدد"}
              colors={colors}
            />
          ) : null}
          {post.sourceMessageDate ? (
            <MetaRow
              label="تاريخ الرسالة المصدر"
              value={formatArabicDateTime(post.sourceMessageDate) ?? "غير محدد"}
              colors={colors}
            />
          ) : null}
          <MetaRow
            label="المصدر"
            value={
              post.sourceType
                ? (SOURCE_LABELS[post.sourceType] ?? post.sourceType)
                : "غير معروف"
            }
            colors={colors}
          />
          {post.sourceGroupName ? (
            <MetaRow
              label="مجموعة واتساب"
              value={post.sourceGroupName}
              colors={colors}
            />
          ) : null}
          <MetaRow
            label="النشر التلقائي"
            value={
              autoPublishSettings.enabled
                ? post.autoPublish
                  ? "مفعّل لهذا المنشور"
                  : "مفعّل للمساحة، وغير محدد لهذا المنشور"
                : "متوقف"
            }
            colors={colors}
          />
          <MetaRow label="معرّف المنشور" value={post.id} colors={colors} ltr />
        </Panel>

        {post.status !== "publishing" ? (
          <Panel>
            <SectionTitle title="حذف المنشور" />
            <Text
              style={[styles.detailsCaption, { color: colors.mutedForeground }]}
            >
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
                  borderColor: colors.destructive,
                  opacity: pressed ? 0.82 : 1,
                },
              ]}
            >
              <Icon name="trash-2" size={17} color={colors.destructive} />
              <Text
                style={[styles.reviewAction, { color: colors.destructive }]}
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

      <Modal
        visible={viewer !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setViewer(null)}
      >
        <View style={styles.detailsViewerBackdrop}>
          {viewer ? (
            <>
              <Image
                source={{ uri: viewer.uri }}
                style={styles.detailsViewerImage}
                contentFit="contain"
                accessibilityLabel={viewer.label}
              />
              <Text style={styles.detailsViewerCaption}>{viewer.label}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إغلاق العرض"
                onPress={() => setViewer(null)}
                style={styles.detailsViewerClose}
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

function MetaRow({
  label,
  value,
  colors,
  ltr = false,
}: {
  label: string;
  value: string;
  colors: ReturnType<typeof useColors>;
  ltr?: boolean;
}) {
  return (
    <View style={styles.detailsMetaRow}>
      <Text
        style={[styles.detailsMetaLabel, { color: colors.mutedForeground }]}
      >
        {label}
      </Text>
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
  const rows = METRIC_ROWS.flatMap(({ key, label }) => {
    const value = metric[key];
    return typeof value === "number" && value >= 0
      ? [{ key, label, value }]
      : [];
  });
  return (
    <View
      style={[styles.detailsEngagementCard, { borderColor: colors.border }]}
    >
      <View style={styles.detailsChannelHeader}>
        <SocialPlatformIcon platform={metric.channel} size={18} />
        <Text style={[styles.detailsChannelName, { color: colors.foreground }]}>
          {platformLabel(metric.channel)}
        </Text>
        {freshness.label ? (
          <Text
            style={[
              styles.detailsMetricLabel,
              {
                color: freshness.stale
                  ? colors.warning
                  : colors.mutedForeground,
              },
            ]}
          >
            {freshness.label}
          </Text>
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
                  backgroundColor: colors.background,
                },
              ]}
            >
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
    </View>
  );
}
