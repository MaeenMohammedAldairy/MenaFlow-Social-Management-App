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
  ActivityIndicator,
  Linking,
  Modal,
  PanResponder,
  Pressable,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router, useLocalSearchParams } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { AppAlert as Alert, showAppNotice } from "@/components/AppFeedback";
import { CairoText as Text } from "@/components/CairoTypography";
import {
  LucideIcon as Icon,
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
import { mapApiPost, useStudio, type Channel, type Post } from "@/context/StudioContext";
import { useWorkspace } from "@/context/WorkspaceContext";
import {
  getGetSocialConnectionsQueryKey,
  getPost,
  getSocialConnections,
} from "@workspace/api-client-react";
import { isLocalAuthDisabled } from "@/constants/auth";
import { ContentPostDialogs } from "@/components/content/ContentPostDialogs";
import { styles } from "@/components/content/content-styles";
import { DetailsSectionHeader, EngagementCard, MetaRow } from "@/components/content/PostDetailSections";
import { PostAnalyticsHistoryPanel } from "@/components/analytics/PostAnalyticsHistoryPanel";
import { PostActivityHistoryPanel } from "@/components/content/PostActivityHistoryPanel";
import {
  arabicCountPhrase,
  formatArabicDateTime,
  formatArabicNumber,
} from "@/lib/formatting";
import {
  canEditPostContent,
  canVerifyFacebookOutcome,
  hasPublishedPostContent,
  displayPostTitle,
  hasPostTitle,
  platformLabel,
  postMediaType,
  postReadiness,
  publishChannelOutcomeReason,
  publishReasonLabel,
  statusInfo,
} from "@/lib/content-utils";
import {
  SOURCE_LABELS,
  buildViewableMedia,
  channelResults,
  fullMediaUrl,
  hexColorForChannel,
  importedPermalink,
  instagramBody,
  isUnknownFacebook,
  mediaThumbnail,
  publishResultTone,
  publishStatusLabel,
  readinessMessageFor,
  statusStripTheme,
} from "@/lib/post-detail-helpers";

import { formatUserErrorMessage } from "@/lib/user-error-message";

const POSTS_FALLBACK = "/(tabs)/content" as const;

export function PostDetailScreen({ userId }: { userId: string | null }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { scopeReady } = useWorkspace();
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
    loadMorePosts,
    loadingMorePosts,
    hasMorePosts,
    cachePost,
    autoPublishSettings,
  } = useStudio();
  const postFromStore = useMemo(
    () => posts.find((item) => item.id === routeId) ?? null,
    [posts, routeId],
  );
  const [fetchingMissingPost, setFetchingMissingPost] = useState(false);
  const [missingPostLookup, setMissingPostLookup] = useState<
    "idle" | "loading" | "not_found" | "error"
  >("idle");

  React.useEffect(() => {
    if (!scopeReady || !ready || !routeId || postFromStore) return;
    let active = true;
    setFetchingMissingPost(true);
    setMissingPostLookup("loading");
    void getPost(routeId)
      .then((item) => {
        if (!active) return;
        cachePost(mapApiPost(item));
        setMissingPostLookup("idle");
      })
      .catch((error) => {
        if (!active) return;
        const status = (error as { status?: number } | null)?.status;
        setMissingPostLookup(status === 404 ? "not_found" : "error");
      })
      .finally(() => {
        if (active) setFetchingMissingPost(false);
      });
    return () => {
      active = false;
    };
  }, [scopeReady, ready, routeId, postFromStore, cachePost]);

  const post = postFromStore;
  const relevantPosts = useMemo(() => (post ? [post] : []), [post]);
  const mediaPreviewUrls = useWhatsAppMediaPreviewRefresh(relevantPosts);
  const publishingWorkflow = useContentPublishingWorkflow({
    autoPublish: autoPublishSettings.enabled,
    autoPublishChannels: autoPublishSettings.channels,
    updatePostStatus,
    refreshPosts,
    publishPost,
    posts,
  });
  const {
    publishing,
    verifyingPostId,
    verificationFeedback,
    onPublish,
    onApprove,
    onVerifyFacebookStatus,
  } = publishingWorkflow;

  // The publish dialog needs the platforms actually linked to this workspace,
  // exactly as the list screen resolves them.
  const connectionsQuery = useQuery({
    queryKey: [
      ...getGetSocialConnectionsQueryKey(),
      userId ?? "local",
    ] as const,
    queryFn: getSocialConnections,
    enabled: scopeReady && (isLocalAuthDisabled || Boolean(userId)),
    retry: 2,
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
    meta: { suppressGlobalServerError: true },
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
  const [statusAction, setStatusAction] = useState<"idle" | "saving_draft" | "sending_review">("idle");
  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  const [failedMediaUrls, setFailedMediaUrls] = useState<Set<string>>(
    () => new Set(),
  );
  const [selectedMedia, setSelectedMedia] = useState<{
    postId: string;
    index: number;
  } | null>(null);
  const [viewer, setViewer] = useState<{ items: { uri: string; originalUrl: string; label: string; key: string }[]; index: number } | null>(
    null,
  );
  const [viewerImageStatus, setViewerImageStatus] = useState<"loading" | "loaded" | "error">("loading");
  const viewerUri = viewer?.items[viewer.index]?.uri ?? null;
  React.useEffect(() => {
    setViewerImageStatus("loading");
  }, [viewerUri]);
  const viewerRef = React.useRef(viewer);
  viewerRef.current = viewer;
  const viewerSwipe = React.useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        Math.abs(g.dx) > 18 && Math.abs(g.dx) > Math.abs(g.dy) * 1.2,
      onPanResponderRelease: (_, g) => {
        const current = viewerRef.current;
        if (!current || current.items.length < 2) return;
        if (g.dx > 40) {
          setViewer((cur) =>
            cur
              ? { ...cur, index: (cur.index - 1 + cur.items.length) % cur.items.length }
              : cur,
          );
        } else if (g.dx < -40) {
          setViewer((cur) =>
            cur ? { ...cur, index: (cur.index + 1) % cur.items.length } : cur,
          );
        }
      },
    }),
  ).current;
  const markMediaFailed = useCallback((mediaUrl: string) => {
    setFailedMediaUrls((current) => new Set(current).add(mediaUrl));
  }, []);
  React.useEffect(() => {
    const activeItem = viewer?.items[viewer.index];
    if (!activeItem || !postFromStore) return;
    const index = (postFromStore.mediaUrls ?? []).findIndex(
      (mediaUrl, mediaIndex) => `${mediaUrl}-${mediaIndex}` === activeItem.key,
    );
    if (index >= 0) {
      setSelectedMedia({ postId: postFromStore.id, index });
    }
  }, [viewer?.index, viewer?.items, postFromStore]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshPosts();
    } catch (error) {
      showAppNotice({
        title: "تعذر تحديث المنشورات",
        message: formatUserErrorMessage(error, "تحقق من الاتصال ثم أعد المحاولة."),
        tone: "error",
      });
    } finally {
      setRefreshing(false);
    }
  }, [refreshPosts]);

  const retryMissingPost = useCallback(() => {
    if (!routeId) return;
    setMissingPostLookup("loading");
    setFetchingMissingPost(true);
    void getPost(routeId)
      .then((item) => {
        cachePost(mapApiPost(item));
        setMissingPostLookup("idle");
      })
      .catch((error) => {
        const status = (error as { status?: number } | null)?.status;
        setMissingPostLookup(status === 404 ? "not_found" : "error");
      })
      .finally(() => setFetchingMissingPost(false));
  }, [routeId, cachePost]);

  const onEdit = (target: Post) => {
    setEditingPostId(target.id);
  };

  const onDelete = (target: Post) => {
    if (deleting) return;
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

  const onSaveDraft = async (target: Post) => {
    if (statusAction !== "idle") return;
    setStatusAction("saving_draft");
    try {
      await updatePostStatus(target.id, "draft");
      AccessibilityInfo.announceForAccessibility("تم حفظ المنشور كمسودة");
    } catch (error) {
      showAppNotice({
        title: "تعذر حفظ المسودة",
        message: formatUserErrorMessage(error, "تعذر تحديث حالة المنشور."),
        tone: "error",
      });
    } finally {
      setStatusAction("idle");
    }
  };

  const onSendToReview = async (target: Post) => {
    if (statusAction !== "idle") return;
    setStatusAction("sending_review");
    try {
      await updatePostStatus(target.id, "review");
      AccessibilityInfo.announceForAccessibility("تم إرسال المنشور للمراجعة");
    } catch (error) {
      showAppNotice({
        title: "تعذر إرسال المنشور للمراجعة",
        message: formatUserErrorMessage(error, "تعذر تحديث حالة المنشور."),
        tone: "error",
      });
    } finally {
      setStatusAction("idle");
    }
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
        ) : fetchingMissingPost || missingPostLookup === "loading" ? (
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
        ) : (
          <>
            <EmptyState
              icon={missingPostLookup === "error" ? "alert-circle" : "file-text"}
              title={
                missingPostLookup === "error"
                  ? "تعذّر تحميل المنشور"
                  : "المنشور غير موجود"
              }
              body={
                !routeId
                  ? "لم يصل معرّف المنشور مع هذا الرابط."
                  : missingPostLookup === "error"
                    ? "تعذّر جلب تفاصيل المنشور من الخادم. تحقق من الاتصال ثم أعد المحاولة."
                    : "لا يوجد منشور بهذا المعرّف في مساحة العمل الحالية. قد يكون محذوفاً أو لم تعد تملك الوصول إليه."
              }
            />
            {missingPostLookup === "error" && routeId ? (
              <ActionButton
                label={fetchingMissingPost ? "جارٍ إعادة المحاولة…" : "إعادة محاولة جلب المنشور"}
                icon="refresh-cw"
                disabled={fetchingMissingPost}
                onPress={retryMissingPost}
              />
            ) : null}
            <ActionButton
              label="العودة إلى المنشورات"
              icon="chevron-right"
              secondary={missingPostLookup === "error"}
              onPress={() => navigateBack(POSTS_FALLBACK)}
            />
            {missingPostLookup !== "error" ? (
              <ActionButton
                label={refreshing ? "جارٍ التحديث…" : "تحديث المنشورات"}
                icon="refresh-cw"
                secondary
                disabled={refreshing}
                onPress={() => {
                  void onRefresh();
                  if (routeId) retryMissingPost();
                }}
              />
            ) : null}
            {hasMorePosts && missingPostLookup === "error" ? (
              <ActionButton
                label={loadingMorePosts ? "جارٍ تحميل منشورات أقدم…" : "تحميل منشورات أقدم"}
                icon="download"
                secondary
                disabled={loadingMorePosts}
                onPress={() => void loadMorePosts()}
              />
            ) : null}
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
  const statusStrip = statusStripTheme(status.tone, colors);
  const readiness = postReadiness(post);
  const readinessMessage = readinessMessageFor(post);
  const failures = results.filter((result) =>
    ["failed", "unknown", "skipped"].includes(result.status) ||
    (post.status === "failed" && result.status === "publishing"),
  );
  const hasOwnTitle = hasPostTitle(post);
  const mediaUrls = post.mediaUrls ?? [];
  const viewableMedia = buildViewableMedia(
    post,
    mediaUrls,
    mediaPreviewUrls,
    failedMediaUrls,
  );
  const selectedMediaIndex = Math.min(
    selectedMedia?.postId === post.id ? selectedMedia.index : 0,
    Math.max(0, mediaUrls.length - 1),
  );
  const selectedMediaUrl = mediaUrls[selectedMediaIndex];
  const selectedMediaType = selectedMediaUrl
    ? postMediaType(post, selectedMediaUrl)
    : "image";
  const selectedMediaThumbnail = selectedMediaUrl
    ? mediaThumbnail(post, selectedMediaUrl, selectedMediaIndex, mediaPreviewUrls)
    : null;
  const selectedMediaFailed = Boolean(
    selectedMediaThumbnail && failedMediaUrls.has(selectedMediaThumbnail),
  );
  const selectedMediaHasThumbnail = Boolean(
    selectedMediaThumbnail && !selectedMediaFailed,
  );
  const selectedMediaFullUrl = selectedMediaUrl
    ? fullMediaUrl(selectedMediaUrl, mediaPreviewUrls)
    : "";
  const selectedMediaCanOpen = /^https?:\/\//.test(selectedMediaFullUrl);
  const selectedMediaViewerIndex = selectedMediaUrl
    ? viewableMedia.findIndex(
        (item) => item.key === `${selectedMediaUrl}-${selectedMediaIndex}`,
      )
    : -1;
  const selectedMediaCanOpenViewer =
    selectedMediaHasThumbnail && selectedMediaViewerIndex >= 0;
  const selectedMediaLabel = `وسيط ${formatArabicNumber(selectedMediaIndex + 1)} للمنشور`;
  const openSelectedMedia = () => {
    if (selectedMediaHasThumbnail && selectedMediaViewerIndex >= 0) {
      setViewer({ items: viewableMedia, index: selectedMediaViewerIndex });
      return;
    }
    if (!selectedMediaCanOpen) return;
    void Linking.openURL(selectedMediaFullUrl).catch(() =>
      showAppNotice({
        title: "تعذر فتح الوسيط",
        message: "تحقق من اتصال الجهاز ثم أعد المحاولة.",
        tone: "error",
      }),
    );
  };
  const primaryDateLabel =
    post.status === "scheduled" && post.scheduledAt
      ? `موعد النشر: ${formatArabicDateTime(post.scheduledAt) ?? "غير محدد"}`
      : post.sourceMessageDate
        ? `رسالة المصدر: ${formatArabicDateTime(post.sourceMessageDate) ?? "غير محدد"}`
        : `أُنشئ: ${formatArabicDateTime(post.createdAt) ?? "غير محدد"}`;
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
  const canEdit = canEditPostContent(post);
  const canCreateEditedCopy = hasPublishedPostContent(post);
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
    canCreateEditedCopy ||
    canPublish ||
    canApprove ||
    canSendToReview ||
    canSaveDraft ||
    isUnknownFacebook(post);
  const actionBusy = approving || deleting || statusAction !== "idle" || publishing;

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
        {mediaUrls.length > 0 ? (
        <Panel style={styles.detailsSummary}>
          <View style={styles.detailsTopRow}>
            <StatusPill
              label={status.label}
              tone={status.tone}
              style={styles.detailsStatusPill}
            />
            <View
              style={[
                styles.metaChip,
                styles.detailsDateChip,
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
                {primaryDateLabel}
              </Text>
            </View>
          </View>

          <View style={styles.detailsMediaGallery}>
            <View style={styles.detailsMediaHeadingRow}>
              <Text
                style={[styles.detailsMediaHeading, { color: colors.foreground }]}
              >
                صور وفيديوهات المنشور
              </Text>
              <Text
                style={[styles.detailsMediaCount, { color: colors.mutedForeground }]}
              >
                {arabicCountPhrase(mediaUrls.length, {
                  one: "وسيط واحد",
                  two: "وسيطان",
                  few: "وسائط",
                  many: "وسيطًا",
                })}
              </Text>
            </View>

            <View
              style={[
                styles.detailsMediaStage,
                {
                  backgroundColor: colors.secondary,
                  borderColor: selectedMediaFailed
                    ? colors.destructive
                    : colors.border,
                },
              ]}
            >
              <Pressable
                accessibilityRole={
                  selectedMediaCanOpenViewer
                    ? "button"
                    : selectedMediaCanOpen
                      ? "link"
                      : "image"
                }
                accessibilityLabel={
                  selectedMediaCanOpenViewer
                    ? selectedMediaType === "video"
                      ? `${selectedMediaLabel}، عرض الصورة المصغرة للفيديو`
                      : `${selectedMediaLabel}، عرض بحجم كامل`
                    : selectedMediaCanOpen
                      ? `${selectedMediaLabel}، فتح الوسيط`
                      : selectedMediaLabel
                }
                accessibilityHint={
                  selectedMediaCanOpenViewer
                    ? "يفتح معاينة الوسيط في العارض."
                    : selectedMediaCanOpen
                      ? "يفتح الوسيط الأصلي."
                      : undefined
                }
                disabled={!selectedMediaHasThumbnail && !selectedMediaCanOpen}
                onPress={openSelectedMedia}
                style={({ pressed }) => [
                  styles.detailsMediaStagePressable,
                  { opacity: pressed ? 0.88 : 1 },
                ]}
              >
                {selectedMediaHasThumbnail && selectedMediaThumbnail ? (
                  <Image
                    source={{ uri: selectedMediaThumbnail }}
                    style={styles.detailsMediaStageImage}
                    contentFit="cover"
                    cachePolicy="disk"
                    transition={150}
                    accessibilityLabel={selectedMediaLabel}
                    onError={() => markMediaFailed(selectedMediaThumbnail)}
                  />
                ) : (
                  <View
                    style={[
                      styles.detailsMediaStageFallback,
                      { backgroundColor: colors.secondary },
                    ]}
                  >
                    <Icon
                      name={
                        selectedMediaFailed
                          ? "alert-circle"
                          : selectedMediaType === "video"
                            ? "play"
                            : selectedMediaType === "image"
                              ? "image"
                              : "file-text"
                      }
                      size={28}
                      color={
                        selectedMediaFailed
                          ? colors.destructive
                          : colors.mutedForeground
                      }
                    />
                    <Text
                      style={[
                        styles.mediaVideoLabel,
                        { color: colors.foreground, textAlign: "center" },
                      ]}
                    >
                      {selectedMediaFailed
                        ? "تعذر التحميل"
                        : selectedMediaType === "video"
                          ? "لا تتوفر معاينة للفيديو"
                          : selectedMediaType === "image"
                            ? "صورة"
                            : "مستند"}
                    </Text>
                    {selectedMediaCanOpen ? (
                      <Text
                        style={[
                          styles.mediaVideoLabel,
                          { color: colors.primary, textAlign: "center" },
                        ]}
                      >
                        اضغط للفتح
                      </Text>
                    ) : null}
                  </View>
                )}
                {selectedMediaType === "video" && selectedMediaHasThumbnail ? (
                  <View
                    style={styles.mediaPlayOverlay}
                    pointerEvents="none"
                  >
                    <View
                      style={[
                        styles.mediaPlayCircle,
                        { backgroundColor: colors.mediaOverlay },
                      ]}
                    >
                      <Icon
                        name="play"
                        size={22}
                        color={colors.mediaOverlayForeground}
                      />
                    </View>
                  </View>
                ) : null}
              </Pressable>

              <View
                pointerEvents="none"
                style={styles.detailsMediaStageTopRow}
              >
                {selectedMediaIndex === 0 ? (
                  <View
                    style={[
                      styles.detailsMediaStagePill,
                      { backgroundColor: colors.mediaOverlay },
                    ]}
                  >
                    <Text
                      style={[
                        styles.detailsMediaStagePillText,
                        { color: colors.mediaOverlayForeground },
                      ]}
                    >
                      الرئيسية
                    </Text>
                  </View>
                ) : (
                  <View />
                )}
                <View
                  style={[
                    styles.detailsMediaStagePill,
                    { backgroundColor: colors.mediaOverlay },
                  ]}
                >
                  <Text
                    style={[
                      styles.detailsMediaStagePillText,
                      { color: colors.mediaOverlayForeground },
                    ]}
                  >
                    {formatArabicNumber(selectedMediaIndex + 1)} /{" "}
                    {formatArabicNumber(mediaUrls.length)}
                  </Text>
                </View>
              </View>

              {selectedMediaHasThumbnail ? (
                <View
                  pointerEvents="none"
                  style={[
                    styles.mediaExpandHint,
                    { backgroundColor: colors.mediaOverlay },
                  ]}
                >
                  <Icon
                    name={
                      selectedMediaType === "video" ? "image" : "maximize-2"
                    }
                    size={15}
                    color={colors.mediaOverlayForeground}
                  />
                </View>
              ) : null}
              {selectedMediaType === "video" && selectedMediaHasThumbnail ? (
                <View
                  pointerEvents="none"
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
            </View>

            {mediaUrls.length > 1 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.detailsMediaThumbRow}
              >
                {mediaUrls.map((mediaUrl, index) => {
                  const mediaType = postMediaType(post, mediaUrl);
                  const thumbnail = mediaThumbnail(
                    post,
                    mediaUrl,
                    index,
                    mediaPreviewUrls,
                  );
                  const failed = thumbnail
                    ? failedMediaUrls.has(thumbnail)
                    : false;
                  const active = index === selectedMediaIndex;
                  const label = `وسيط ${formatArabicNumber(index + 1)} من ${formatArabicNumber(mediaUrls.length)}${index === 0 ? "، الرئيسية" : ""}`;
                  return (
                    <Pressable
                      key={`${mediaUrl}-${index}`}
                      accessibilityRole="button"
                      accessibilityLabel={label}
                      accessibilityState={{ selected: active }}
                      accessibilityHint="يحدد الوسيط للمعاينة الكبيرة."
                      onPress={() => setSelectedMedia({ postId: post.id, index })}
                      style={({ pressed }) => [
                        styles.detailsMediaThumb,
                        {
                          backgroundColor: colors.muted,
                          borderColor: active ? colors.primary : colors.border,
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      {thumbnail && !failed ? (
                        <Image
                          source={{ uri: thumbnail }}
                          style={styles.detailsMediaThumbImage}
                          contentFit="cover"
                          cachePolicy="disk"
                          transition={120}
                          accessibilityLabel={label}
                          onError={() => markMediaFailed(thumbnail)}
                        />
                      ) : (
                        <View style={styles.detailsMediaThumbFallback}>
                          <Icon
                            name={
                              failed
                                ? "alert-circle"
                                : mediaType === "video"
                                  ? "play"
                                  : "image"
                            }
                            size={20}
                            color={
                              failed
                                ? colors.destructive
                                : colors.mutedForeground
                            }
                          />
                        </View>
                      )}
                      {mediaType === "video" && thumbnail && !failed ? (
                        <View
                          pointerEvents="none"
                          style={[
                            styles.detailsMediaThumbVideo,
                            { backgroundColor: colors.mediaOverlay },
                          ]}
                        >
                          <Icon
                            name="play"
                            size={13}
                            color={colors.mediaOverlayForeground}
                          />
                        </View>
                      ) : null}
                      {index === 0 ? (
                        <View
                          pointerEvents="none"
                          style={[
                            styles.detailsMediaMainDot,
                            { backgroundColor: colors.primary },
                          ]}
                        >
                          <Icon
                            name="check"
                            size={11}
                            color={colors.primaryForeground}
                          />
                        </View>
                      ) : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>
        </Panel>
        ) : null}

        <Panel style={styles.detailsSummary}>
          {mediaUrls.length === 0 ? (
          <View style={styles.detailsTopRow}>
            <StatusPill
              label={status.label}
              tone={status.tone}
              style={styles.detailsStatusPill}
            />
            <View
              style={[
                styles.metaChip,
                styles.detailsDateChip,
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
                {primaryDateLabel}
              </Text>
            </View>
          </View>
          ) : null}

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

          {mediaUrls.length === 0 ? (
            <View
              style={[
                styles.detailsMediaEmpty,
                { borderColor: colors.border, backgroundColor: colors.secondary },
              ]}
            >
              <Icon name="image" size={22} color={colors.mutedForeground} />
              <Text
                style={[
                  styles.detailsCaption,
                  { color: colors.mutedForeground, textAlign: "center" },
                ]}
              >
                لا توجد وسائط مرفقة بهذا المنشور.
              </Text>
            </View>
          ) : null}

          {post.channels.length > 0 ? (
            <View style={styles.detailsChipsRow}>
              {post.channels.map((channel) => (
                <View
                  key={channel}
                  accessibilityLabel={`منصة ${platformLabel(channel)}`}
                  style={[
                    styles.postChannelBadge,
                    styles.detailsChannelBadge,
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
                  label={statusAction === "sending_review" ? "جارٍ الإرسال للمراجعة…" : "إرسال للمراجعة"}
                  icon={statusAction === "sending_review" ? "clock" : "send"}
                  disabled={actionBusy}
                  style={[styles.detailsActionButton, { width: "100%" }]}
                  onPress={() => void onSendToReview(post)}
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
                  disabled={Boolean(readinessMessage) || actionBusy}
                  style={[styles.detailsActionButton, { width: "100%" }]}
                  onPress={() => void onApproveCurrent(post)}
                />
              ) : canPublish ? (
                <ActionButton
                  label={
                    publishing
                      ? "جارٍ النشر…"
                      : post.status === "failed"
                        ? "إعادة المحاولة"
                        : "نشر الآن"
                  }
                  icon={publishing ? "clock" : post.status === "failed" ? "refresh-cw" : "send"}
                  disabled={Boolean(readinessMessage) || actionBusy}
                  style={[styles.detailsActionButton, { width: "100%" }]}
                  onPress={() => onPublish(post)}
                />
              ) : null}
              {canEdit ||
              canCreateEditedCopy ||
              canSaveDraft ||
              (canPublish && (canApprove || canSendToReview)) ||
              isUnknownFacebook(post) ? (
                <View style={styles.detailsActionsRow}>
                  {canPublish && (canApprove || canSendToReview) ? (
                    <ActionButton
                      label={
                        publishing
                          ? "جارٍ النشر…"
                          : post.status === "failed"
                            ? "إعادة المحاولة"
                            : "نشر الآن"
                      }
                      icon={publishing ? "clock" : post.status === "failed" ? "refresh-cw" : "send"}
                      secondary
                      disabled={Boolean(readinessMessage) || actionBusy}
                      style={[styles.detailsActionButton, { flexGrow: 1, flexBasis: "42%" }]}
                      onPress={() => onPublish(post)}
                    />
                  ) : null}
                  {canEdit ? (
                    <ActionButton
                      label="تعديل"
                      icon="edit-3"
                      secondary
                      disabled={actionBusy}
                      style={[styles.detailsActionButton, { flexGrow: 1, flexBasis: "42%" }]}
                      onPress={() => onEdit(post)}
                    />
                  ) : null}
                  {canCreateEditedCopy ? (
                    <ActionButton
                      label="إنشاء نسخة معدّلة"
                      icon="copy"
                      secondary
                      disabled={actionBusy}
                      style={[styles.detailsActionButton, { flexGrow: 1, flexBasis: "42%" }]}
                      onPress={() =>
                        router.push({
                          pathname: "/compose",
                          params: { duplicate: post.id },
                        })
                      }
                    />
                  ) : null}
                  {canSaveDraft ? (
                    <ActionButton
                      label={statusAction === "saving_draft" ? "جارٍ حفظ المسودة…" : "حفظ كمسودة"}
                      icon={statusAction === "saving_draft" ? "clock" : "save"}
                      secondary
                      disabled={actionBusy}
                      style={[styles.detailsActionButton, { flexGrow: 1, flexBasis: "42%" }]}
                      onPress={() => void onSaveDraft(post)}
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
                      disabled={verifyingPostId !== null || actionBusy}
                      style={[styles.detailsActionButton, { flexGrow: 1, flexBasis: "42%" }]}
                      onPress={() => void onVerifyFacebookStatus(post.id)}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
            {canPublish && (canApprove || canSendToReview) ? (
              <Text style={[styles.detailsCaption, { color: colors.mutedForeground }]}>
                {autoPublishSettings.enabled
                  ? "الاعتماد هو المسار المعتاد: بعده سيُرسل المنشور تلقائياً. استخدم «نشر الآن» فقط إذا كنت تريد بدء النشر فوراً."
                  : "الاعتماد يحفظ المنشور كجاهز، و«نشر الآن» يرسله للمنصات مباشرة. النشر التلقائي متوقف حالياً."}
              </Text>
            ) : null}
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
                const interrupted =
                  post.status === "failed" && result.status === "publishing";
                const resultTone = publishResultTone(result.status, colors, {
                  interrupted,
                });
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
                            borderColor: resultTone.tone,
                            backgroundColor: resultTone.backgroundColor,
                          },
                        ]}
                      >
                        <Icon
                          name={resultTone.icon}
                          size={13}
                          color={resultTone.tone}
                        />
                        <Text
                          style={[
                            styles.readinessChipText,
                            { color: resultTone.tone },
                          ]}
                        >
                          {interrupted
                            ? "غير مؤكد"
                            : publishStatusLabel(result.status)}
                        </Text>
                      </View>
                    </View>
                    {!resultTone.published &&
                    publishChannelOutcomeReason(
                      post.status,
                      result.status,
                      result.channel,
                      result.reason,
                    ) ? (
                      <Text
                        style={[
                          styles.detailsCaption,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        {publishChannelOutcomeReason(
                          post.status,
                          result.status,
                          result.channel,
                          result.reason,
                        )}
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

            {failures.length > 0 && post.status !== "publishing" ? (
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
                <Text style={[styles.detailsCaption, { color: colors.foreground }]}>
                  {failures
                    .map((result) =>
                      result.status === "unknown" || result.status === "publishing"
                        ? `${platformLabel(result.channel)}: لم يتأكد النشر`
                        : `${platformLabel(result.channel)}: تعذّر النشر`,
                    )
                    .join(" · ")}
                </Text>
                <ActionButton
                  label={publishing ? "جارٍ فتح النشر…" : "إعادة محاولة القنوات المتعثرة"}
                  icon={publishing ? "clock" : "refresh-cw"}
                  secondary
                  compact
                  disabled={actionBusy}
                  onPress={() => onPublish(post)}
                  style={[styles.detailsActionButton, { alignSelf: "flex-start", marginTop: 4 }]}
                />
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

        <PostAnalyticsHistoryPanel postId={post.id} userId={userId} />
        <PostActivityHistoryPanel postId={post.id} userId={userId} />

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
                    : "مفعّل لمساحة العمل"
                  : "متوقف لمساحة العمل",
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
              accessibilityState={{ disabled: deleting || actionBusy }}
              disabled={deleting || actionBusy}
              onPress={() => onDelete(post)}
              style={({ pressed }) => [
                styles.detailsDeleteButton,
                {
                  backgroundColor: colors.destructive,
                  borderColor: colors.destructive,
                  opacity: deleting || actionBusy ? 0.55 : pressed ? 0.85 : 1,
                  transform: [{ scale: pressed && !deleting && !actionBusy ? 0.99 : 1 }],
                },
              ]}
            >
              <Icon
                name={deleting ? "clock" : "trash-2"}
                size={17}
                color={colors.destructiveForeground}
              />
              <Text
                style={[
                  styles.reviewAction,
                  { color: colors.destructiveForeground },
                ]}
              >
                {deleting ? "جارٍ الحذف…" : "حذف المنشور"}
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
        updatePost={updatePost}
        workflow={publishingWorkflow}
        connectedChannels={connectedChannels}
        connectionsLoaded={connectionsLoaded}
      />

      <Modal
        visible={viewer !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setViewer(null)}
      >
        <Pressable
          style={styles.detailsViewerBackdrop}
          accessibilityViewIsModal
          accessibilityRole="button"
          accessibilityLabel="إغلاق عارض الوسائط"
          onPress={() => setViewer(null)}
        >
          {viewer ? (
            <>
              <View
                style={styles.detailsViewerImageWrap}
                {...viewerSwipe.panHandlers}
              >
                <Pressable
                  accessibilityRole="image"
                  accessibilityLabel={viewer.items[viewer.index]?.label ?? "وسيط"}
                  onPress={() => {}}
                  style={{ flex: 1 }}
                >
                  {viewerImageStatus === "error" ? (
                    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 }}>
                      <Icon name="alert-circle" size={28} color="#FFFFFF" />
                      <Text style={{ color: "#FFFFFF", textAlign: "center", fontSize: 14, lineHeight: 22 }}>
                        تعذّر عرض الوسيط داخل العارض.
                      </Text>
                      <Text style={{ color: "rgba(255,255,255,0.75)", textAlign: "center", fontSize: 12, lineHeight: 18 }}>
                        يمكنك فتح الوسيط الأصلي من الزر العلوي.
                      </Text>
                    </View>
                  ) : (
                    <Image
                      source={{ uri: viewer.items[viewer.index]?.uri ?? "" }}
                      style={styles.detailsViewerImage}
                      contentFit="contain"
                      accessibilityLabel={viewer.items[viewer.index]?.label ?? "وسيط"}
                      onLoadStart={() => setViewerImageStatus("loading")}
                      onLoad={() => setViewerImageStatus("loaded")}
                      onError={() => setViewerImageStatus("error")}
                    />
                  )}
                </Pressable>
                {viewerImageStatus === "loading" ? (
                  <View
                    pointerEvents="none"
                    style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" }}
                  >
                    <ActivityIndicator color="#FFFFFF" />
                  </View>
                ) : null}
              </View>
              <View
                style={[
                  styles.viewerCaptionPill,
                  { backgroundColor: colors.mediaOverlay },
                ]}
              >
                <Text style={[styles.detailsViewerCaption, { marginTop: 0 }]}>
                  {viewer.items[viewer.index]?.label ?? ""}
                </Text>
              </View>
              {viewer.items.length > 1 ? (
                <View style={styles.viewerNavRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="الوسيط السابق"
                    onPress={(e) => {
                      e.stopPropagation?.();
                      setViewer((current) =>
                        current
                          ? { ...current, index: (current.index - 1 + current.items.length) % current.items.length }
                          : current,
                      );
                    }}
                    style={({ pressed }) => [
                      styles.viewerNavButton,
                      { backgroundColor: colors.mediaOverlay, opacity: pressed ? 0.8 : 1 },
                    ]}
                  >
                    <Icon name="chevron-right" size={22} color="#FFFFFF" />
                  </Pressable>
                  <Text style={styles.viewerCounter}>
                    {formatArabicNumber(viewer.index + 1)} / {formatArabicNumber(viewer.items.length)}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="الوسيط التالي"
                    onPress={(e) => {
                      e.stopPropagation?.();
                      setViewer((current) =>
                        current
                          ? { ...current, index: (current.index + 1) % current.items.length }
                          : current,
                      );
                    }}
                    style={({ pressed }) => [
                      styles.viewerNavButton,
                      { backgroundColor: colors.mediaOverlay, opacity: pressed ? 0.8 : 1 },
                    ]}
                  >
                    <Icon name="chevron-left" size={22} color="#FFFFFF" />
                  </Pressable>
                </View>
              ) : null}
              {viewer.items.length > 1 ? (
                <Text
                  style={[
                    styles.viewerSwipeHint,
                    { color: colors.mediaOverlayForeground, opacity: 0.82 },
                  ]}
                >
                  اسحب للتنقل بين الوسائط
                </Text>
              ) : null}
              <View style={[styles.viewerTopActions, { top: insets.top + 16, left: insets.left + 16 }]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="فتح الوسيط الأصلي"
                  onPress={() => {
                    const url = viewer.items[viewer.index]?.originalUrl;
                    if (!url) return;
                    void Linking.openURL(url).catch(() =>
                      showAppNotice({
                        title: "تعذر فتح الوسيط",
                        message: "تحقق من اتصال الجهاز ثم أعد المحاولة.",
                        tone: "error",
                      }),
                    );
                  }}
                  style={({ pressed }) => [
                    styles.viewerActionButton,
                    { backgroundColor: colors.mediaOverlay, opacity: pressed ? 0.8 : 1 },
                  ]}
                >
                  <Icon name="external-link" size={20} color="#FFFFFF" />
                </Pressable>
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
        </Pressable>
      </Modal>
    </Page>
  );
}

