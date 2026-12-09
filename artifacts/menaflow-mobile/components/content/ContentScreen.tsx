import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuth } from "@clerk/expo";
import { useQuery } from "@tanstack/react-query";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import { Skeleton } from "@/components/Skeleton";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import {
  FilterBar,
  FilterChipGroup,
  FilterSheet,
} from "@/components/FilterBar";
import { useColors } from "@/hooks/useColors";
import {
  useStudio,
  type Channel,
  type Post,
  type PostStatus,
} from "@/context/StudioContext";
import { ActionButton, BrandHeader, EmptyState, Page } from "@/components/Ui";
import {
  getGetSocialConnectionsQueryKey,
  getPostReportSummary,
  getSocialConnections,
} from "@workspace/api-client-react";
import { isLocalAuthDisabled } from "@/constants/auth";
import { ContentPostDialogs } from "@/components/content/ContentPostDialogs";
import { ContentPostList } from "@/components/content/ContentPostList";
import { styles } from "@/components/content/content-styles";
import {
  useContentPublishingWorkflow,
  type MetaChannel,
} from "@/hooks/use-content-publishing-workflow";
import { useWhatsAppMediaPreviewRefresh } from "@/hooks/use-whatsapp-media-preview-refresh";
import {
  arabicCountPhrase,
  formatArabicNumber,
  normalizeArabicDigits,
} from "@/lib/formatting";
import {
  displayPostTitle,
  isPostReadyToApprove,
  platformLabel,
  postMediaType,
  statusInfo,
} from "@/lib/content-utils";

const CONTENT_FILTERS_STORAGE_KEY = "menaflow:content-filters:v1";

function isPostStatus(value: string | undefined): value is PostStatus {
  return (
    value === "draft" ||
    value === "review" ||
    value === "approved" ||
    value === "scheduled" ||
    value === "published" ||
    value === "publishing" ||
    value === "failed"
  );
}

type StatusTab = "all" | "published" | "scheduled" | "drafts" | "failed";
type ContentTypeFilter = "all" | "image" | "video" | "text";

const postStatusPriority: Record<PostStatus, number> = {
  review: 0,
  failed: 1,
  scheduled: 2,
  publishing: 3,
  approved: 4,
  draft: 5,
  published: 6,
};

export default function ContentScreen() {
  if (isLocalAuthDisabled) return <ContentScreenContent userId={null} />;
  return <AuthenticatedContentScreen />;
}

function AuthenticatedContentScreen() {
  const { userId } = useAuth();
  return <ContentScreenContent userId={userId ?? null} />;
}

function ContentScreenContent({ userId }: { userId: string | null }) {
  const colors = useColors();
  const { status: routeStatusParam, date: routeDateParam } =
    useLocalSearchParams<{ status?: string; date?: string }>();
  const routeStatus = Array.isArray(routeStatusParam)
    ? routeStatusParam[0]
    : routeStatusParam;
  const routeDate = Array.isArray(routeDateParam)
    ? routeDateParam[0]
    : routeDateParam;
  const {
    posts,
    ready,
    storageError,
    loadMorePosts,
    loadingMorePosts,
    hasMorePosts,
    updatePostStatus,
    updatePost,
    publishPost,
    refreshPosts,
    syncing,
    syncError,
    autoPublishSettings,
  } = useStudio();
  const [filter, setFilter] = useState<PostStatus | "all">("all");
  const [statusTab, setStatusTab] = useState<StatusTab>("all");
  const [contentTypeFilter, setContentTypeFilter] =
    useState<ContentTypeFilter>("all");
  const [autoPublish, setAutoPublish] = useState(autoPublishSettings.enabled);
  const [autoPublishChannels, setAutoPublishChannels] = useState<Channel[]>(
    autoPublishSettings.channels,
  );
  const [platformFilter, setPlatformFilter] = useState<
    "all" | "facebook" | "instagram"
  >("all");
  const [dateFilter, setDateFilter] = useState<"all" | "7" | "30">("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sortMode, setSortMode] = useState<"priority" | "newest" | "oldest">(
    "priority",
  );
  const [search, setSearch] = useState("");
  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [editingMediaUrls, setEditingMediaUrls] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [connectedChannels, setConnectedChannels] = useState<
    Array<Extract<Channel, "facebook" | "instagram">>
  >([]);
  const [connectionLoadError, setConnectionLoadError] = useState<string | null>(
    null,
  );
  const mediaPreviewUrls = useWhatsAppMediaPreviewRefresh(posts);
  const publishingWorkflow = useContentPublishingWorkflow({
    autoPublish,
    autoPublishChannels,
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
  const reportSummaryQuery = useQuery({
    queryKey: ["posts", "report-summary", userId ?? "local", "all"],
    queryFn: () => getPostReportSummary({ range: "all" }),
    staleTime: 60_000,
    retry: 2,
  });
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
  const connectionsLoaded =
    connectionsQuery.isSuccess || connectionsQuery.isError;

  useEffect(() => {
    setAutoPublish(autoPublishSettings.enabled);
    setAutoPublishChannels(
      autoPublishSettings.channels.filter(
        (channel): channel is Extract<Channel, "facebook" | "instagram"> =>
          channel === "facebook" || channel === "instagram",
      ),
    );
  }, [autoPublishSettings]);

  useEffect(() => {
    if (connectionsQuery.data) {
      const linked = [
        ...(connectionsQuery.data.facebook ? ["facebook" as const] : []),
        ...(connectionsQuery.data.instagram ? ["instagram" as const] : []),
      ];
      setConnectedChannels(linked);
      setAutoPublishChannels((current) =>
        current.filter(
          (channel): channel is Extract<Channel, "facebook" | "instagram"> =>
            channel !== "whatsapp" && linked.includes(channel),
        ),
      );
      setConnectionLoadError(null);
    } else if (connectionsQuery.isError) {
      console.warn(
        "Unable to load connected social platforms:",
        connectionsQuery.error,
      );
      setConnectionLoadError(
        "تعذّر تحميل المنصات المرتبطة. أعد المحاولة أو تحقّق من اتصال الخادم.",
      );
    }
  }, [connectionsQuery.data, connectionsQuery.error, connectionsQuery.isError]);

  const visiblePosts = useMemo(() => {
    const trimmedSearch = search.trim().toLocaleLowerCase();
    const asciiSearch = normalizeArabicDigits(trimmedSearch);
    const nowMs = Date.now();
    const maxAgeMs =
      dateFilter === "all" ? null : Number(dateFilter) * 24 * 60 * 60 * 1000;
    const clockSkewAllowanceMs = 5 * 60 * 1000;

    return posts
      .filter((post) => {
        if (filter !== "all" && post.status !== filter) return false;
        if (
          (statusTab === "published" && post.status !== "published") ||
          (statusTab === "scheduled" &&
            post.status !== "scheduled" &&
            post.status !== "publishing") ||
          (statusTab === "drafts" &&
            post.status !== "draft" &&
            post.status !== "approved") ||
          (statusTab === "failed" && post.status !== "failed")
        )
          return false;
        if (contentTypeFilter !== "all") {
          const mediaTypes = (post.mediaUrls ?? []).map((url) =>
            postMediaType(post, url),
          );
          if (contentTypeFilter === "text" && mediaTypes.length > 0)
            return false;
          if (contentTypeFilter === "image" && !mediaTypes.includes("image"))
            return false;
          if (contentTypeFilter === "video" && !mediaTypes.includes("video"))
            return false;
        }
        if (
          platformFilter !== "all" &&
          !post.channels.includes(platformFilter)
        ) {
          return false;
        }
        if (maxAgeMs !== null) {
          const created = new Date(
            post.sourceMessageDate || post.createdAt,
          ).getTime();
          const age = nowMs - created;
          if (
            !Number.isFinite(created) ||
            age < -clockSkewAllowanceMs ||
            age > maxAgeMs
          ) {
            return false;
          }
        }
        if (!trimmedSearch) return true;
        const searchText =
          `${post.title} ${post.body} ${post.sourceText ?? ""} ${post.sourceGroupName ?? ""}`.toLocaleLowerCase();
        if (searchText.includes(trimmedSearch)) return true;
        if (asciiSearch !== trimmedSearch) {
          return normalizeArabicDigits(searchText).includes(asciiSearch);
        }
        return false;
      })
      .sort((left, right) => {
        const leftDate = Date.parse(left.sourceMessageDate || left.createdAt);
        const rightDate = Date.parse(
          right.sourceMessageDate || right.createdAt,
        );
        const normalizedLeftDate = Number.isFinite(leftDate) ? leftDate : 0;
        const normalizedRightDate = Number.isFinite(rightDate) ? rightDate : 0;

        if (sortMode === "newest")
          return normalizedRightDate - normalizedLeftDate;
        if (sortMode === "oldest")
          return normalizedLeftDate - normalizedRightDate;

        return (
          postStatusPriority[left.status] - postStatusPriority[right.status] ||
          normalizedRightDate - normalizedLeftDate
        );
      });
  }, [
    contentTypeFilter,
    dateFilter,
    filter,
    platformFilter,
    posts,
    search,
    sortMode,
    statusTab,
  ]);
  const hasActiveFilters = Boolean(
    filter !== "all" ||
    statusTab !== "all" ||
    contentTypeFilter !== "all" ||
    platformFilter !== "all" ||
    dateFilter !== "all" ||
    search.trim(),
  );
  const clearContentFilters = () => {
    setFilter("all");
    setStatusTab("all");
    setContentTypeFilter("all");
    setPlatformFilter("all");
    setDateFilter("all");
    setSearch("");
    setFiltersOpen(false);
  };
  const activeFilterCount =
    (filter !== "all" ? 1 : 0) +
    (statusTab !== "all" ? 1 : 0) +
    (contentTypeFilter !== "all" ? 1 : 0) +
    (platformFilter !== "all" ? 1 : 0) +
    (dateFilter !== "all" ? 1 : 0) +
    (sortMode !== "priority" ? 1 : 0);
  const statusCounts = useMemo(
    () =>
      posts.reduce<Record<string, number>>((counts, post) => {
        counts[post.status] = (counts[post.status] ?? 0) + 1;
        return counts;
      }, {}),
    [posts],
  );
  const reportSummary = reportSummaryQuery.data;
  const summaryCounts = {
    all: reportSummary?.total ?? null,
    published: reportSummary?.published ?? null,
    scheduled:
      reportSummary == null
        ? null
        : reportSummary.scheduled + reportSummary.publishing,
    drafts:
      reportSummary == null
        ? null
        : reportSummary.draft + reportSummary.approved,
    failed: reportSummary?.failed ?? null,
  };
  const resultsSummaryText =
    visiblePosts.length === 0
      ? hasActiveFilters
        ? "لا توجد منشورات مطابقة"
        : "لا توجد منشورات بعد"
      : hasActiveFilters
        ? arabicCountPhrase(visiblePosts.length, {
            one: "منشور واحد مطابق",
            two: "منشوران مطابقان",
            few: "منشورات مطابقة",
            many: "منشورًا مطابقًا",
          })
        : arabicCountPhrase(visiblePosts.length, {
            one: "منشور واحد",
            two: "منشوران",
            few: "منشورات",
            many: "منشورًا",
          });

  const loadMoreContent = useCallback(
    async (retry = false) => {
      if (!hasMorePosts || loadingMorePosts || (loadMoreError && !retry))
        return;
      setLoadMoreError(null);
      try {
        await loadMorePosts();
      } catch (error) {
        console.warn("Unable to load more posts:", error);
        setLoadMoreError(
          "تعذّر تحميل المزيد من المنشورات. تحقق من اتصالك ثم أعد المحاولة.",
        );
      }
    },
    [hasMorePosts, loadMoreError, loadMorePosts, loadingMorePosts],
  );

  useEffect(() => {
    if (
      ready &&
      !loadMoreError &&
      visiblePosts.length === 0 &&
      hasMorePosts &&
      !loadingMorePosts
    ) {
      void loadMoreContent();
    }
  }, [
    hasMorePosts,
    loadMoreContent,
    loadMoreError,
    loadingMorePosts,
    ready,
    visiblePosts.length,
  ]);
  const groupedPostsByKey = new Map<
    string,
    { key: string; title: string; posts: typeof visiblePosts }
  >();
  for (const post of visiblePosts) {
    const isWhatsAppSource =
      post.sourceType === "whatsapp" && Boolean(post.sourceGroupJid);
    const key = isWhatsAppSource ? post.sourceGroupJid! : "other";
    let group = groupedPostsByKey.get(key);
    if (!group) {
      group = {
        key,
        title: isWhatsAppSource
          ? post.sourceGroupName || `مجموعة واتساب (${post.sourceGroupJid})`
          : "منشورات أخرى",
        posts: [],
      };
      groupedPostsByKey.set(key, group);
    }
    group.posts.push(post);
  }
  const groupedPosts = [...groupedPostsByKey.values()];

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([refreshPosts(), reportSummaryQuery.refetch()]);
    } finally {
      setRefreshing(false);
    }
  };

  const onEdit = (post: Post) => {
    setEditingPostId(post.id);
    setEditingBody(post.body);
    setEditingMediaUrls(post.mediaUrls ?? []);
  };

  // Review round: the queue of posts that are actually decidable right now.
  // A post that is already complete is excluded, so "next" never lands on a
  // card whose only sensible action is "fix it".
  const reviewQueue = useMemo(
    () =>
      visiblePosts.filter(
        (post) => post.status === "review" && isPostReadyToApprove(post),
      ),
    [visiblePosts],
  );
  // Tracked by id, not by index: the queue re-derives from the server after
  // every refresh, so an index would skip a post once the approved one drops
  // out of the list. Ids stay stable while that round-trip is in flight.
  const [reviewHandledIds, setReviewHandledIds] = useState<string[]>([]);
  const reviewTarget =
    reviewQueue.find((post) => !reviewHandledIds.includes(post.id)) ?? null;
  const reviewRemaining = reviewQueue.filter(
    (post) => !reviewHandledIds.includes(post.id),
  ).length;

  // A ref, not state: state updates are async, so two taps in the same frame
  // would both pass an `includes` check and approve the same post twice.
  const approveInFlightRef = React.useRef<string | null>(null);

  const onApproveFromRound = async () => {
    if (!reviewTarget) return;
    if (approveInFlightRef.current !== null) return;
    const postId = reviewTarget.id;
    approveInFlightRef.current = postId;
    // Mark before awaiting: the row must stop offering it immediately.
    setReviewHandledIds((current) =>
      current.includes(postId) ? current : [...current, postId],
    );
    const approved = await onApprove(reviewTarget);
    approveInFlightRef.current = null;
    if (!approved) {
      // Put it back so the round does not silently skip a failed approval.
      setReviewHandledIds((current) => current.filter((id) => id !== postId));
    }
  };

  // Bulk approval. There is no bulk endpoint, so this is a sequential loop:
  // parallel PATCHes would race the optimistic state and could double-approve
  // a post that the round had already sent. Sequential also lets a failure
  // stop the run instead of approving some and silently skipping others.
  const [bulkApproving, setBulkApproving] = useState(false);
  const [bulkProgress, setBulkProgress] = useState({ done: 0, total: 0 });

  const bulkReady = reviewQueue.filter((post) =>
    reviewHandledIds.includes(post.id) ? false : true,
  );

  const onApproveAll = async () => {
    if (bulkApproving || bulkReady.length === 0) return;
    setBulkApproving(true);
    const targets = [...bulkReady];
    setBulkProgress({ done: 0, total: targets.length });
    let done = 0;
    for (const post of targets) {
      // Silent: ten success toasts would stack up and hide each other. A
      // failure still speaks — it stops the run, and a stop with no message
      // reads as a button that does nothing.
      const approved = await onApprove(post, { silent: true });
      if (!approved) break;
      done += 1;
      setBulkProgress({ done, total: targets.length });
      setReviewHandledIds((current) =>
        current.includes(post.id) ? current : [...current, post.id],
      );
    }
    setBulkApproving(false);
    // A partial run must refresh too: the approved posts are already gone from
    // the server, and leaving them on screen would offer them again. When
    // nothing succeeded, onApprove's own toast is the only message needed.
    if (done > 0) await refreshPosts();
  };

  useEffect(() => {
    if (routeStatus === "all" || isPostStatus(routeStatus)) {
      setFilter(routeStatus);
      setStatusTab("all");
    }
  }, [routeStatus]);

  useEffect(() => {
    if (routeDate === "all" || routeDate === "7" || routeDate === "30") {
      setDateFilter(routeDate);
    }
  }, [routeDate]);

  // Restore the owner's last filters once. Deep links win over restored
  // values, so dimensions the route specifies are left untouched.
  useEffect(() => {
    void AsyncStorage.getItem(CONTENT_FILTERS_STORAGE_KEY)
      .then((stored) => {
        if (!stored) return;
        const parsed = JSON.parse(stored) as Partial<{
          filter: PostStatus | "all";
          statusTab: StatusTab;
          contentTypeFilter: ContentTypeFilter;
          platformFilter: "all" | "facebook" | "instagram";
          dateFilter: "all" | "7" | "30";
          sortMode: "priority" | "newest" | "oldest";
        }>;
        if (
          routeStatus === undefined &&
          (parsed.filter === "all" ||
            (parsed.filter != null && isPostStatus(parsed.filter)))
        ) {
          setFilter(parsed.filter);
        }
        if (
          routeStatus === undefined &&
          (parsed.statusTab === "all" ||
            parsed.statusTab === "published" ||
            parsed.statusTab === "scheduled" ||
            parsed.statusTab === "drafts" ||
            parsed.statusTab === "failed")
        ) {
          setStatusTab(parsed.statusTab);
        }
        if (
          parsed.contentTypeFilter === "all" ||
          parsed.contentTypeFilter === "image" ||
          parsed.contentTypeFilter === "video" ||
          parsed.contentTypeFilter === "text"
        ) {
          setContentTypeFilter(parsed.contentTypeFilter);
        }
        if (
          parsed.platformFilter === "all" ||
          parsed.platformFilter === "facebook" ||
          parsed.platformFilter === "instagram"
        ) {
          setPlatformFilter(parsed.platformFilter);
        }
        if (
          routeDate === undefined &&
          (parsed.dateFilter === "all" ||
            parsed.dateFilter === "7" ||
            parsed.dateFilter === "30")
        ) {
          setDateFilter(parsed.dateFilter);
        }
        if (
          parsed.sortMode === "priority" ||
          parsed.sortMode === "newest" ||
          parsed.sortMode === "oldest"
        ) {
          setSortMode(parsed.sortMode);
        }
      })
      .catch(() => {});
    // Mount-only on purpose: re-running would clobber in-session changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void AsyncStorage.setItem(
      CONTENT_FILTERS_STORAGE_KEY,
      JSON.stringify({
        filter,
        statusTab,
        contentTypeFilter,
        platformFilter,
        dateFilter,
        sortMode,
      }),
    ).catch(() => {});
  }, [
    contentTypeFilter,
    filter,
    platformFilter,
    dateFilter,
    sortMode,
    statusTab,
  ]);

  return (
    <Page scroll={false}>
      <ContentPostList
        ready={ready}
        header={
          <>
            <View style={styles.listHeaderStack}>
              <BrandHeader
                title="المنشورات"
                action={
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="إنشاء منشور"
                    onPress={() => router.push("/compose")}
                    style={({ pressed }) => [
                      styles.addButton,
                      {
                        backgroundColor: colors.primary,
                        opacity: pressed ? 0.84 : 1,
                        transform: [{ scale: pressed ? 0.98 : 1 }],
                      },
                    ]}
                  >
                    <Icon
                      name="plus"
                      size={18}
                      color={colors.primaryForeground}
                    />
                    <Text
                      style={[
                        styles.createPostLabel,
                        { color: colors.primaryForeground },
                      ]}
                    >
                      منشور جديد
                    </Text>
                  </Pressable>
                }
              />

              <FilterBar
                activeCount={activeFilterCount}
                onOpenFilters={() => setFiltersOpen(true)}
              >
                <CairoTextInput
                  accessibilityLabel="ابحث في المنشورات"
                  value={search}
                  onChangeText={setSearch}
                  placeholder="ابحث في المنشورات"
                  placeholderTextColor={colors.mutedForeground}
                  style={[styles.searchInput, { color: colors.foreground }]}
                  textAlign="right"
                  returnKeyType="search"
                />
                {search ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="مسح البحث"
                    onPress={() => setSearch("")}
                    style={styles.clearSearchButton}
                    hitSlop={8}
                  >
                    <Icon name="x" size={16} color={colors.mutedForeground} />
                  </Pressable>
                ) : null}
              </FilterBar>

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.statusTabsRow}
                accessibilityLabel="تصفية المنشورات حسب الحالة"
              >
                {(
                  [
                    ["all", "الكل"],
                    ["published", "منشورة"],
                    ["scheduled", "مجدولة"],
                    ["drafts", "مسودات"],
                    ["failed", "فشلت"],
                  ] as const
                ).map(([key, label]) => {
                  const selected = statusTab === key;
                  return (
                    <Pressable
                      key={key}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`${label}: ${summaryCounts[key] === null ? "جارٍ التحميل" : formatArabicNumber(summaryCounts[key])}`}
                      onPress={() => {
                        setStatusTab(key);
                        setFilter("all");
                      }}
                      style={({ pressed }) => [
                        styles.statusTab,
                        {
                          backgroundColor: selected
                            ? colors.accent
                            : colors.card,
                          borderColor: selected
                            ? colors.primary
                            : colors.border,
                          opacity: pressed ? 0.82 : 1,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.statusTabText,
                          {
                            color: selected
                              ? colors.primary
                              : colors.foreground,
                          },
                        ]}
                      >
                        {label}
                      </Text>
                      <Text
                        style={[
                          styles.statusTabCount,
                          {
                            color: selected
                              ? colors.primary
                              : colors.mutedForeground,
                          },
                        ]}
                      >
                        {summaryCounts[key] === null
                          ? "—"
                          : formatArabicNumber(summaryCounts[key])}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              <View style={styles.postStatsRow}>
                {(
                  [
                    ["إجمالي المنشورات", summaryCounts.all, "file-text"],
                    ["منشورة", summaryCounts.published, "check-circle"],
                    ["مجدولة", summaryCounts.scheduled, "clock"],
                    ["مسودات", summaryCounts.drafts, "file-text"],
                  ] as const
                ).map(([label, count, icon]) => (
                  <View
                    key={label}
                    style={[
                      styles.postStatCard,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <Icon name={icon} size={15} color={colors.primary} />
                    <Text
                      style={[
                        styles.postStatCount,
                        { color: colors.foreground },
                      ]}
                    >
                      {count === null ? "—" : formatArabicNumber(count)}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.postStatLabel,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      {label}
                    </Text>
                  </View>
                ))}
              </View>

              {reportSummaryQuery.isError ? (
                <View
                  style={[
                    styles.connectionLoadError,
                    {
                      backgroundColor: colors.destructiveSoft,
                      borderColor: colors.destructive,
                      borderWidth: 1,
                    },
                  ]}
                >
                  <Text
                    accessibilityRole="alert"
                    style={[styles.intro, { color: colors.destructive }]}
                  >
                    تعذّر تحميل إجمالي المنشورات في مساحة العمل.
                  </Text>
                  <ActionButton
                    label={
                      reportSummaryQuery.isFetching
                        ? "جارٍ التحديث…"
                        : "إعادة المحاولة"
                    }
                    icon={
                      reportSummaryQuery.isFetching ? "clock" : "refresh-cw"
                    }
                    secondary
                    disabled={reportSummaryQuery.isFetching}
                    onPress={() => void reportSummaryQuery.refetch()}
                  />
                </View>
              ) : null}

              {(() => {
                const activeChips: Array<{
                  key: string;
                  label: string;
                  onClear: () => void;
                }> = [];
                if (statusTab !== "all") {
                  const statusTabLabel: Record<StatusTab, string> = {
                    all: "الكل",
                    published: "منشورة",
                    scheduled: "مجدولة",
                    drafts: "مسودات",
                    failed: "فشلت",
                  };
                  activeChips.push({
                    key: "status-tab",
                    label: statusTabLabel[statusTab],
                    onClear: () => setStatusTab("all"),
                  });
                }
                if (filter !== "all") {
                  activeChips.push({
                    key: "status",
                    label: statusInfo(filter).label,
                    onClear: () => setFilter("all"),
                  });
                }
                if (platformFilter !== "all") {
                  activeChips.push({
                    key: "platform",
                    label: platformLabel(platformFilter),
                    onClear: () => setPlatformFilter("all"),
                  });
                }
                if (contentTypeFilter !== "all") {
                  const contentTypeLabels: Record<ContentTypeFilter, string> = {
                    all: "كل الأنواع",
                    image: "صور",
                    video: "فيديو",
                    text: "نص فقط",
                  };
                  activeChips.push({
                    key: "content-type",
                    label: contentTypeLabels[contentTypeFilter],
                    onClear: () => setContentTypeFilter("all"),
                  });
                }
                if (dateFilter !== "all") {
                  activeChips.push({
                    key: "date",
                    label: dateFilter === "7" ? "آخر 7 أيام" : "آخر 30 يومًا",
                    onClear: () => setDateFilter("all"),
                  });
                }
                const trimmedSearch = search.trim();
                if (trimmedSearch) {
                  activeChips.push({
                    key: "search",
                    label:
                      trimmedSearch.length > 24
                        ? `بحث: ${trimmedSearch.slice(0, 24)}…`
                        : `بحث: ${trimmedSearch}`,
                    onClear: () => setSearch(""),
                  });
                }
                if (activeChips.length === 0) return null;
                return (
                  <View style={styles.activeFilterRow}>
                    {activeChips.map((chip) => (
                      <Pressable
                        key={chip.key}
                        accessibilityRole="button"
                        accessibilityLabel={`إزالة التصفية: ${chip.label}`}
                        onPress={chip.onClear}
                        style={({ pressed }) => [
                          styles.activeFilterChip,
                          {
                            borderColor: colors.controlBorder,
                            backgroundColor: colors.secondary,
                            opacity: pressed ? 0.85 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.activeFilterChipText,
                            { color: colors.foreground },
                          ]}
                        >
                          {chip.label}
                        </Text>
                        <Icon
                          name="x"
                          size={13}
                          color={colors.mutedForeground}
                        />
                      </Pressable>
                    ))}
                    {activeChips.length > 1 ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="مسح جميع التصفيات"
                        onPress={clearContentFilters}
                        style={[
                          styles.activeFilterChip,
                          {
                            borderColor: colors.primary,
                            backgroundColor: colors.accent,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.activeFilterChipText,
                            { color: colors.accentForeground },
                          ]}
                        >
                          مسح الكل
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                );
              })()}

              {connectionLoadError ? (
                <View
                  style={[
                    styles.connectionLoadError,
                    {
                      backgroundColor: colors.destructiveSoft,
                      borderColor: colors.destructive,
                      borderWidth: 1,
                    },
                  ]}
                >
                  <View style={styles.dateChip}>
                    <Icon
                      name="alert-circle"
                      size={16}
                      color={colors.destructive}
                    />
                    <Text
                      accessibilityRole="alert"
                      style={[
                        styles.intro,
                        { color: colors.destructive, flexShrink: 1 },
                      ]}
                    >
                      {connectionLoadError}
                    </Text>
                  </View>
                  <ActionButton
                    label={
                      connectionsQuery.isFetching
                        ? "جارٍ التحقق…"
                        : "إعادة المحاولة"
                    }
                    icon={connectionsQuery.isFetching ? "clock" : "refresh-cw"}
                    secondary
                    disabled={connectionsQuery.isFetching}
                    onPress={() => void connectionsQuery.refetch()}
                  />
                </View>
              ) : null}

              {visiblePosts.length === 0 && !hasActiveFilters ? (
                <View
                  style={[
                    styles.noticeBox,
                    {
                      backgroundColor: colors.accent,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <Icon name="info" size={16} color={colors.primary} />
                  <Text
                    style={[
                      styles.intro,
                      { color: colors.accentForeground, flexShrink: 1 },
                    ]}
                  >
                    الرسائل والوسائط المزامنة تُحوّل إلى منشورات متاحة للمراجعة
                    والنشر اليدوي أو التلقائي.
                  </Text>
                </View>
              ) : null}
              {syncError ? (
                <View
                  style={[
                    styles.connectionLoadError,
                    {
                      backgroundColor: colors.destructiveSoft,
                      borderColor: colors.destructive,
                      borderWidth: 1,
                    },
                  ]}
                >
                  <View style={styles.dateChip}>
                    <Icon
                      name="alert-circle"
                      size={16}
                      color={colors.destructive}
                    />
                    <Text
                      accessibilityRole="alert"
                      style={[
                        styles.intro,
                        { color: colors.destructive, flexShrink: 1 },
                      ]}
                    >
                      {syncError}
                    </Text>
                  </View>
                  <ActionButton
                    label={syncing ? "جارٍ إعادة المزامنة…" : "إعادة المزامنة"}
                    icon={syncing ? "clock" : "refresh-cw"}
                    secondary
                    disabled={syncing}
                    onPress={() => void refreshPosts()}
                  />
                </View>
              ) : null}
              {reviewQueue.length > 0 ? (
                <View
                  style={[
                    styles.reviewRound,
                    {
                      backgroundColor: colors.accent,
                      borderColor: colors.border,
                      borderStartColor: colors.primary,
                      borderStartWidth: 4,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.reviewRoundIcon,
                      { backgroundColor: colors.card },
                    ]}
                  >
                    <Icon
                      name="check-circle"
                      size={19}
                      color={colors.primary}
                    />
                  </View>
                  <View style={styles.reviewRoundBody}>
                    <Text
                      accessibilityLiveRegion="polite"
                      style={[
                        styles.reviewRoundTitle,
                        { color: colors.accentForeground },
                      ]}
                    >
                      {reviewTarget
                        ? `جاهز للاعتماد · تبقّى ${arabicCountPhrase(reviewRemaining, { one: "منشور واحد", two: "منشوران", few: "منشورات", many: "منشوراً" })}`
                        : "اعتمدت كل ما هو جاهز"}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.reviewRoundHint,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      {reviewTarget
                        ? [
                            displayPostTitle(reviewTarget),
                            reviewTarget.sourceGroupName,
                          ]
                            .filter(Boolean)
                            .join(" · ")
                        : "لا يتبقى منشور مكتمل النص والوسائط في هذه القائمة"}
                    </Text>
                  </View>
                  {reviewTarget ? (
                    <View style={styles.reviewRoundActions}>
                      {bulkReady.length > 1 ? (
                        <ActionButton
                          label={
                            bulkApproving
                              ? `${bulkProgress.done}/${bulkProgress.total}`
                              : `اعتمد الجاهزة (${bulkReady.length})`
                          }
                          icon={bulkApproving ? "refresh-cw" : "check-circle"}
                          compact
                          secondary
                          disabled={bulkApproving}
                          onPress={() => void onApproveAll()}
                        />
                      ) : null}
                      <ActionButton
                        label="اعتمد وتابع"
                        icon="check"
                        compact
                        disabled={bulkApproving}
                        onPress={() => void onApproveFromRound()}
                      />
                    </View>
                  ) : null}
                </View>
              ) : null}
              <View style={styles.resultsSummary}>
                <Text
                  accessibilityLiveRegion="polite"
                  style={[styles.intro, { color: colors.mutedForeground }]}
                >
                  {resultsSummaryText}
                </Text>
                <View style={styles.resultsSummaryActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`النشر التلقائي، ${autoPublish ? "مفعّل" : "متوقف"}. افتح الإعدادات`}
                    onPress={() => router.push("/publishing-settings")}
                    style={({ pressed }) => [
                      styles.autoPublishChip,
                      {
                        backgroundColor: autoPublish
                          ? colors.accent
                          : "transparent",
                        borderColor: autoPublish
                          ? colors.primary
                          : colors.border,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Icon
                      name="zap"
                      size={13}
                      color={
                        autoPublish
                          ? colors.accentForeground
                          : colors.mutedForeground
                      }
                    />
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.autoPublishChipText,
                        {
                          color: autoPublish
                            ? colors.accentForeground
                            : colors.mutedForeground,
                        },
                      ]}
                    >
                      {autoPublish
                        ? "النشر التلقائي مفعّل"
                        : "النشر التلقائي متوقف"}
                    </Text>
                  </Pressable>
                  {hasActiveFilters ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={clearContentFilters}
                      style={styles.expandContentButton}
                    >
                      <Text
                        style={[styles.reviewAction, { color: colors.primary }]}
                      >
                        مسح التصفية
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
              {!ready ? (
                storageError ? (
                  <EmptyState
                    icon="alert-circle"
                    title="تعذّر تحميل المنشورات"
                    body={storageError}
                  />
                ) : (
                  <View
                    accessible
                    accessibilityLabel="جارٍ تحميل المنشورات"
                    style={styles.postGroup}
                  >
                    {[0, 1].map((index) => (
                      <View
                        key={`post-skeleton-${index}`}
                        style={[
                          styles.postCard,
                          {
                            borderColor: colors.border,
                            backgroundColor: colors.card,
                          },
                        ]}
                      >
                        <View style={styles.skeletonHeader}>
                          <Skeleton width={84} height={22} radius={11} />
                          <Skeleton width={150} height={14} radius={6} />
                        </View>
                        <Skeleton style={styles.skeletonMediaBlock} />
                        <Skeleton width="100%" height={10} radius={5} />
                        <Skeleton width="92%" height={10} radius={5} />
                        <Skeleton width="58%" height={10} radius={5} />
                        <View style={styles.skeletonActions}>
                          <Skeleton width={72} height={28} radius={14} />
                          <Skeleton width={72} height={28} radius={14} />
                        </View>
                        <Skeleton width="100%" height={44} radius={14} />
                      </View>
                    ))}
                  </View>
                )
              ) : null}
            </View>
          </>
        }
        refreshControl={
          <RefreshControl
            refreshing={refreshing || syncing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
          />
        }
        onScroll={({ nativeEvent }) => {
          const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
          if (
            contentOffset.y + layoutMeasurement.height >=
            contentSize.height - 900
          ) {
            void loadMoreContent();
          }
        }}
        visiblePosts={visiblePosts}
        groupedPosts={groupedPosts}
        filter={filter}
        hasActiveFilters={hasActiveFilters}
        onClearFilters={clearContentFilters}
        onCreatePost={() => router.push("/compose")}
        loadingMorePosts={loadingMorePosts}
        loadMoreError={loadMoreError}
        onRetryLoadMore={() => void loadMoreContent(true)}
        mediaPreviewUrls={mediaPreviewUrls}
        onMediaError={() => void refreshPosts()}
        verifyingPostId={verifyingPostId}
        verificationFeedback={verificationFeedback}
        onVerifyFacebookStatus={onVerifyFacebookStatus}
        autoPublish={autoPublish}
        onEdit={onEdit}
        onPublish={onPublish}
        onApprove={onApprove}
        updatePostStatus={updatePostStatus}
      />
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
      <FilterSheet
        visible={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        onClear={clearContentFilters}
      >
        <FilterChipGroup
          title="الحالة"
          selected={filter}
          onSelect={(key) => {
            setFilter(key as PostStatus | "all");
            setStatusTab("all");
          }}
          options={[
            { key: "all", label: "الكل", count: posts.length },
            ...(
              [
                "review",
                "failed",
                "scheduled",
                "publishing",
                "approved",
                "draft",
                "published",
              ] as const
            ).map((status) => ({
              key: status,
              label: statusInfo(status).label,
              count: statusCounts[status] ?? 0,
            })),
          ]}
        />
        <FilterChipGroup
          title="المنصة"
          selected={platformFilter}
          onSelect={(key) =>
            setPlatformFilter(key as "all" | "facebook" | "instagram")
          }
          options={[
            { key: "all", label: "كل المنصات" },
            { key: "facebook", label: "فيسبوك" },
            { key: "instagram", label: "إنستغرام" },
          ]}
        />
        <FilterChipGroup
          title="نوع المحتوى"
          selected={contentTypeFilter}
          onSelect={(key) => setContentTypeFilter(key as ContentTypeFilter)}
          options={[
            { key: "all", label: "جميع الأنواع" },
            { key: "image", label: "صور" },
            { key: "video", label: "فيديو" },
            { key: "text", label: "نص فقط" },
          ]}
        />
        <FilterChipGroup
          title="الفترة"
          selected={dateFilter}
          onSelect={(key) => setDateFilter(key as "all" | "7" | "30")}
          options={[
            { key: "all", label: "كل التواريخ" },
            { key: "7", label: "7 أيام" },
            { key: "30", label: "30 يوماً" },
          ]}
        />
        <FilterChipGroup
          title="الترتيب"
          selected={sortMode}
          onSelect={(key) =>
            setSortMode(key as "priority" | "newest" | "oldest")
          }
          options={[
            { key: "priority", label: "الأولوية" },
            { key: "newest", label: "الأحدث" },
            { key: "oldest", label: "الأقدم" },
          ]}
        />
      </FilterSheet>
    </Page>
  );
}
