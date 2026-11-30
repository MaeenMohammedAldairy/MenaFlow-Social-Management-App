import { router, type Href } from "expo-router";
import React, { useState } from "react";
import {
  Pressable,
  RefreshControl,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { Image } from "expo-image";
import { CairoText as Text } from "@/components/CairoTypography";
import { Skeleton } from "@/components/Skeleton";
import {
  LucideIcon as Icon,
  type LucideIconName,
} from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import {
  useStudio,
  type Post,
  type PostStatus,
} from "@/context/StudioContext";
import { useWorkspace } from "@/context/WorkspaceContext";
import {
  canEditBusinessInfo as canEditBusinessInfoFor,
  setupChecklistProgress,
  type SetupStepKey,
} from "@/lib/setup-flow";
import {
  channelSignals,
  homeChannels,
  pickPendingPost,
} from "@/lib/home-channels";
import { homeHero } from "@/lib/home-hero";
import {
  consumeSetupCompleted,
  dismissSetupChecklist,
  isSetupChecklistDismissed,
} from "@/lib/setup-reminders";
import {
  ActionButton,
  BrandHeader,
  EmptyState,
  Page,
  Panel,
  SectionTitle,
  StatusPill,
} from "@/components/Ui";
import {
  getGetSocialConnectionsQueryKey,
  getSocialConnections,
} from "@workspace/api-client-react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@clerk/expo";
import { isLocalAuthDisabled } from "@/constants/auth";
import { POLL_AGGREGATE_MS, POLL_LIST_MS } from "@/lib/poll-intervals";
import { formatArabicDate, formatArabicDateTime } from "@/lib/formatting";
import {
  getActivityPostMeta,
  getActivityPostStatusLabel,
  getActivityPostStatusTone,
  getActivityPostTitle,
} from "@/lib/activity-formatting";
import {
  getMetaInbox,
  metaInboxAwaitingReply,
  metaInboxPersonId,
} from "@/lib/meta-inbox-api";
import { getOrderSummary } from "@/lib/orders-api";
import { getProductCatalog } from "@/lib/product-catalog-api";
import { mediaUrlForApp, postMediaType } from "@/lib/content-utils";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";

export default function HomeScreen() {
  if (isLocalAuthDisabled) return <HomeScreenContent userId={null} />;
  return <AuthenticatedHomeScreen />;
}

function AuthenticatedHomeScreen() {
  const { userId } = useAuth();
  return <HomeScreenContent userId={userId ?? null} />;
}

function postThumbnailUrl(post: Post): string | null {
  const mediaIndex = (post.mediaUrls ?? []).findIndex(
    (mediaUrl) => postMediaType(post, mediaUrl) === "image",
  );
  return mediaIndex < 0
    ? null
    : post.mediaPreviewUrls?.[mediaIndex] ?? post.mediaUrls?.[mediaIndex] ?? null;
}

function ActivityMediaThumbnail({ uri }: { uri: string }) {
  const colors = useColors();
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const resolvedUri = mediaUrlForApp(uri);
  if (failedUri === resolvedUri) {
    return (
      <View
        style={[
          styles.activityThumbnailFallback,
          { backgroundColor: colors.secondary },
        ]}
      >
        <Icon name="image" size={18} color={colors.mutedForeground} />
      </View>
    );
  }
  return (
    <Image
      source={{ uri: resolvedUri }}
      style={styles.activityThumbnail}
      contentFit="cover"
      cachePolicy="disk"
      accessibilityLabel="صورة مصغرة لوسائط النشاط"
      onError={() => setFailedUri(resolvedUri)}
    />
  );
}

/** The post queues the hero can point at; anything else opens the drafts. */
function postQueueStatus(value: string | undefined): PostStatus {
  return value === "failed" || value === "review" || value === "draft"
    ? value
    : "draft";
}

function HomeScreenContent({ userId }: { userId: string | null }) {
  const colors = useColors();
  const {
    posts,
    refreshPosts,
    syncing,
    ready,
    storageError,
    autoPublishSettings,
    hasMorePosts,
  } = useStudio();
  const { workspaces, activeWorkspaceId, scopeReady } = useWorkspace();
  const activeWorkspace =
    workspaces.find((workspace) => workspace.id === activeWorkspaceId) ??
    workspaces[0] ??
    null;
  const [refreshing, setRefreshing] = useState(false);
  const [showSetupBanner, setShowSetupBanner] = useState(false);
  const [setupChecklistDismissed, setSetupChecklistDismissed] = useState(true);
  React.useEffect(() => {
    let active = true;
    void consumeSetupCompleted().then((completed) => {
      if (active && completed) setShowSetupBanner(true);
    });
    void isSetupChecklistDismissed().then((dismissed) => {
      if (active) setSetupChecklistDismissed(dismissed);
    });
    return () => {
      active = false;
    };
  }, []);
  const [retryingHeroConnections, setRetryingHeroConnections] = useState(false);
  const [retryingConnectionsFor, setRetryingConnectionsFor] = useState<
    Partial<Record<"facebook" | "instagram" | "whatsapp", boolean>>
  >({});
  const { width } = useWindowDimensions();
  const isWideScreen = width >= 1024;

  // All four queries below are workspace-scoped: the server answers from the
  // workspace named in the `x-workspace-id` header. Gating them on the resolved
  // workspace removes a duplicate round trip on every cold start (they used to
  // fetch before the header existed and were then invalidated when it arrived), and
  // it is what keeps them from being answered with a `409
  // WORKSPACE_SELECTION_REQUIRED` once a merchant belongs to more than one
  // workspace. See `lib/workspace-queries.ts`.
  const connectionsQuery = useQuery({
    queryKey: [
      ...getGetSocialConnectionsQueryKey(),
      userId ?? "local",
    ] as const,
    queryFn: getSocialConnections,
    enabled: scopeReady,
  });
  const connections = connectionsQuery.data;

  const inboxQuery = useQuery({
    queryKey: ["meta-inbox", userId ?? "local"],
    queryFn: () => getMetaInbox(),
    enabled: scopeReady,
    retry: false,
    refetchInterval: POLL_LIST_MS,
    refetchOnWindowFocus: true,
  });
  const catalogQuery = useQuery({
    queryKey: ["product-catalog", userId ?? "local"],
    queryFn: () => getProductCatalog(false),
    enabled: scopeReady,
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
  const orderSummaryQuery = useQuery({
    queryKey: ["order-summary", userId ?? "local"],
    queryFn: getOrderSummary,
    enabled: scopeReady,
    staleTime: 30_000,
    refetchInterval: POLL_AGGREGATE_MS,
    refetchOnWindowFocus: true,
  });
  // Distinct people in the *first* page only. The inbox endpoint caps a page at
  // 50 (100 max), so this figure is a floor, never a total: a merchant with 120
  // conversations used to read "50". `hasMore` is what lets the card say "50+"
  // instead of quietly claiming there are exactly 50.
  const conversationCount = inboxQuery.data
    ? new Set(
        inboxQuery.data.items.map(
          (item) => `${item.platform}:person:${metaInboxPersonId(item)}`,
        ),
      ).size
    : null;
  const conversationCountIsFloor = inboxQuery.data?.hasMore ?? false;
  const activeProductCount = catalogQuery.data
    ? catalogQuery.data.filter((product) => product.status === "active").length
    : null;

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        refreshPosts(),
        connectionsQuery.refetch(),
        inboxQuery.refetch(),
        catalogQuery.refetch(),
        orderSummaryQuery.refetch(),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  /**
   * Re-check the connections. One request covers all three platforms — the server
   * answers with the whole connection state — so `platform` only decides which
   * tile shows the spinner: the one the merchant tapped, rather than three tiles
   * claiming work that a single request is doing.
   */
  const retryConnections = async (
    platform: "facebook" | "instagram" | "whatsapp",
  ) => {
    setRetryingConnectionsFor((current) => ({ ...current, [platform]: true }));
    try {
      await connectionsQuery.refetch();
    } finally {
      setRetryingConnectionsFor((current) => ({
        ...current,
        [platform]: false,
      }));
    }
  };

  // The cards, and the signals the hero and the tiles read from them, come from
  // `lib/home-channels.ts`: eleven facts derived from one connections payload, each
  // of which decides what the merchant is told, now asserted branch by branch.
  const channelsData = homeChannels(connections);
  const connectionsUnavailable =
    connectionsQuery.isError ||
    (connectionsQuery.isFetched &&
      connectionsQuery.isFetching &&
      !connectionsQuery.data);
  const connectionsLoading =
    connectionsQuery.isPending && !connectionsQuery.isFetched;
  const {
    hasAnyConnection,
    whatsappUnavailable,
    whatsappConnecting,
    whatsappNeedsReconnection,
    accountNeedingReauthorization,
  } = channelSignals(channelsData, connectionsUnavailable);
  const pendingPost = pickPendingPost(posts);
  const recentActivities = [
    ...posts.map((post) => ({
      type: "post" as const,
      id: post.id,
      timestamp: post.updatedAt ?? post.createdAt,
      post,
    })),
    ...(catalogQuery.data ?? []).map((product) => ({
      type: "product" as const,
      id: product.id,
      timestamp: product.createdAt,
      product,
    })),
    ...(inboxQuery.data?.items ?? []).map((item) => ({
      type: "inbox" as const,
      id: item.id,
      timestamp: item.occurredAt,
      item,
    })),
  ]
    .sort(
      (a, b) =>
        new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
    )
    .slice(0, 4);

  const openPublishing = () =>
    router.push("/(tabs)/more/accounts");
  const openReconnect = (
    platform: "facebook" | "instagram" | "whatsapp",
    reconnect = false,
  ) =>
    router.push({
      pathname:
        platform === "whatsapp"
          ? "/(tabs)/more/sources"
          : "/(tabs)/more/accounts",
      params: {
        connect: platform,
        ...(reconnect ? { reconnect: "true" } : {}),
      },
    });
  const createContent = () => router.push("/compose");
  // The key union comes from `lib/setup-flow.ts` so that a step renamed or added
  // here is a compile error there, not a silently uncounted checklist item.
  const setupSteps: Array<{
    key: SetupStepKey;
    label: string;
    done: boolean;
    onPress: () => void;
  }> = [
    {
      // The concise post-signup setup replaced the intro slides; anything the
      // merchant deferred lives here. In local-auth mode there is no workspace
      // row to complete, so the step counts as done.
      key: "business-info",
      label: "أكمل بيانات النشاط",
      done: isLocalAuthDisabled || Boolean(activeWorkspace?.businessType),
      onPress: () => router.push("/setup"),
    },
    {
      key: "accounts",
      label: "اربط حساب نشر",
      done: hasAnyConnection,
      onPress: openPublishing,
    },
    {
      key: "first-post",
      label: "أنشئ أول منشور",
      done: posts.length > 0,
      onPress: createContent,
    },
    {
      key: "auto-publish",
      label: "شغّل النشر التلقائي (اختياري)",
      done:
        Boolean(autoPublishSettings?.enabled) &&
        (autoPublishSettings?.channels?.length ?? 0) > 0,
      onPress: () => router.push("/publishing-settings"),
    },
  ];
  // `PATCH /workspaces/current` is owner-only, so a member opening the
  // business-info form would hit a 403 and never be able to complete the step —
  // an impossible item pinned in their checklist forever. Hide it from them
  // rather than showing it pre-checked (which would be a small lie). While the
  // workspace list is still loading the role is unknown, so the step stays.
  // Today every member is the owner (invitations are deferred to audit item
  // 7ب), which makes this a guard for that work rather than a live fix.
  const canEditBusinessInfo = canEditBusinessInfoFor(activeWorkspace, {
    isLocalAuthDisabled,
  });
  // Which steps to show and what progress to claim. See `lib/setup-flow.ts`, where
  // the rule that an *unknown* step is not an *outstanding* step is written down and
  // tested: while the connections query is loading or has errored, "اربط حساب نشر"
  // stays on the card and tappable but leaves the count, so a merchant who has
  // already linked a page is not told they owe it for as long as the network is bad.
  const checklist = setupChecklistProgress(
    setupSteps.map(({ key, done }) => ({ key, done })),
    {
      canEditBusinessInfo,
      connectionsStateKnown: !(connectionsLoading || connectionsUnavailable),
    },
  );
  const visibleSetupSteps = setupSteps.filter((step) =>
    checklist.visibleKeys.includes(step.key),
  );
  const requiredSetupSteps = setupSteps.filter((step) =>
    checklist.requiredKeys.includes(step.key),
  );
  const completedSetupSteps = checklist.completed;
  const showSetupChecklist =
    ready && !setupChecklistDismissed && !checklist.isComplete;

  // The nine-branch decision about what the merchant is told to do next lives in
  // `lib/home-hero.ts`, where the *order* of the branches — the product decision —
  // is tested. It returns words and an action descriptor; the handlers stay here.
  const hero = homeHero({
    connectionsLoading,
    connectionsUnavailable,
    retryingConnections: retryingHeroConnections,
    connectionsFetching: connectionsQuery.isFetching,
    accountNeedingReauthorization,
    whatsappConnecting,
    whatsappUnavailable,
    whatsappNeedsReconnection,
    hasAnyConnection,
    postsReady: ready,
    postCount: posts.length,
    pendingPostStatus: pendingPost?.status ?? null,
  });
  const heroPrimary = {
    ...hero.primary,
    onPress: () => {
      switch (hero.primary.action) {
        case "retry-connections":
          setRetryingHeroConnections(true);
          void connectionsQuery.refetch().finally(() => {
            setRetryingHeroConnections(false);
          });
          return;
        case "reauthorize-meta":
          openReconnect(hero.primary.platform ?? "instagram", true);
          return;
        case "manage-whatsapp":
        case "link-account":
          openPublishing();
          return;
        case "reconnect-whatsapp":
          openReconnect("whatsapp", true);
          return;
        case "open-post-queue":
          // Narrowed rather than cast: the hero only ever asks for one of the three
          // queues it has wording for, and a future status it does not know lands on
          // drafts instead of navigating with a value the screen cannot render.
          router.push({
            pathname: "/(tabs)/content",
            params: { status: postQueueStatus(hero.primary.postStatus) },
          });
          return;
        default:
          createContent();
      }
    },
  };
  const heroEyebrow = hero.eyebrow;
  const heroTitle = hero.title;
  const heroBody = hero.body;

  return (
    <Page
      refreshControl={
        <RefreshControl
          refreshing={refreshing || syncing}
          onRefresh={onRefresh}
          tintColor={colors.primary}
        />
      }
      contentMaxWidth={1280}
    >
      <BrandHeader title="الرئيسية" />
      {showSetupBanner ? (
        <View
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={[
            styles.setupBanner,
            { backgroundColor: colors.accent, borderColor: colors.primary },
          ]}
        >
          <Icon name="check" size={18} color={colors.primary} />
          <View style={styles.setupBannerCopy}>
            <Text style={[styles.setupBannerTitle, { color: colors.foreground }]}>
              مساحة عملك جاهزة
            </Text>
            <Text
              style={[
                styles.setupBannerBody,
                { color: colors.mutedForeground },
              ]}
            >
              يمكنك البدء بأول منشور الآن، أو استكشاف باقي الأقسام.
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إنشاء أول منشور"
            onPress={() => {
              setShowSetupBanner(false);
              createContent();
            }}
            style={[styles.setupBannerAction, { backgroundColor: colors.primary }]}
          >
            <Text
              style={[
                styles.setupBannerActionText,
                { color: colors.primaryForeground },
              ]}
            >
              ابدأ
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إغلاق رسالة الإعداد"
            onPress={() => setShowSetupBanner(false)}
            hitSlop={8}
            style={styles.setupBannerDismiss}
          >
            <Icon name="x" size={16} color={colors.mutedForeground} />
          </Pressable>
        </View>
      ) : null}
      {showSetupChecklist ? (
        <Panel style={styles.setupCard}>
          <View style={styles.setupCardHeader}>
            <View style={styles.setupCardTitleGroup}>
              <Text style={[styles.setupCardTitle, { color: colors.foreground }]}>
                خطوات البدء
              </Text>
              <Text
                style={[
                  styles.setupCardProgress,
                  { color: colors.mutedForeground },
                ]}
              >
                {`${completedSetupSteps} من ${requiredSetupSteps.length}`}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إخفاء خطوات البدء"
              onPress={() => {
                setSetupChecklistDismissed(true);
                void dismissSetupChecklist();
              }}
              hitSlop={8}
            >
              <Icon name="x" size={16} color={colors.mutedForeground} />
            </Pressable>
          </View>
          {visibleSetupSteps.map((step) => (
            <Pressable
              key={step.key}
              accessibilityRole="button"
              accessibilityLabel={
                step.done ? `${step.label}: مكتمل` : step.label
              }
              accessibilityState={{ disabled: step.done }}
              disabled={step.done}
              onPress={step.onPress}
              style={styles.setupStepRow}
            >
              <Icon
                name={step.done ? "check" : "chevron-left"}
                size={16}
                color={step.done ? colors.primary : colors.mutedForeground}
              />
              <Text
                style={[
                  styles.setupStepLabel,
                  {
                    color: step.done ? colors.mutedForeground : colors.foreground,
                  },
                ]}
              >
                {step.label}
              </Text>
            </Pressable>
          ))}
        </Panel>
      ) : null}
      {orderSummaryQuery.data?.metaDrafts ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${orderSummaryQuery.data.metaDrafts} مسودة طلب من محادثات Meta بانتظار المراجعة. افتح الطلبات.`}
          onPress={() => router.push("/(tabs)/more/orders")}
          style={({ pressed }) => [
            styles.orderNotification,
            {
              backgroundColor: colors.accent,
              borderColor: colors.primary,
              opacity: pressed ? 0.78 : 1,
            },
          ]}
        >
          <View
            style={[
              styles.orderNotificationIcon,
              { backgroundColor: colors.card },
            ]}
          >
            <Icon name="shopping-bag" size={18} color={colors.primary} />
          </View>
          <View style={styles.orderNotificationCopy}>
            <Text
              style={[
                styles.orderNotificationTitle,
                { color: colors.foreground },
              ]}
            >
              طلبات جديدة بانتظار المراجعة
            </Text>
            <Text
              style={[
                styles.orderNotificationText,
                { color: colors.mutedForeground },
              ]}
            >
              {orderSummaryQuery.data.metaDrafts} مسودة من محادثات Meta. راجع
              التفاصيل وأكّد الطلبات من صفحة الطلبات.
            </Text>
          </View>
          <Icon name="chevron-left" size={18} color={colors.primary} />
        </Pressable>
      ) : null}
      {orderSummaryQuery.data?.whatsappDrafts ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${orderSummaryQuery.data.whatsappDrafts} مسودة طلب من محادثات WhatsApp بانتظار المراجعة. افتح الطلبات.`}
          onPress={() => router.push("/(tabs)/more/orders")}
          style={({ pressed }) => [
            styles.orderNotification,
            {
              backgroundColor: colors.greenSoft,
              borderColor: colors.whatsapp,
              opacity: pressed ? 0.78 : 1,
            },
          ]}
        >
          <View
            style={[
              styles.orderNotificationIcon,
              { backgroundColor: colors.card },
            ]}
          >
            <Icon name="whatsapp" size={18} color={colors.whatsapp} />
          </View>
          <View style={styles.orderNotificationCopy}>
            <Text
              style={[
                styles.orderNotificationTitle,
                { color: colors.foreground },
              ]}
            >
              طلبات WhatsApp بانتظار المراجعة
            </Text>
            <Text
              style={[
                styles.orderNotificationText,
                { color: colors.mutedForeground },
              ]}
            >
              {orderSummaryQuery.data.whatsappDrafts} مسودة. راجع البيانات وأكّد
              الطلب قبل إرسال تأكيد WhatsApp.
            </Text>
          </View>
          <Icon name="chevron-left" size={18} color={colors.whatsapp} />
        </Pressable>
      ) : null}
      <View
        style={[
          styles.hero,
          width < 420 && styles.heroPhone,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
          },
        ]}
      >
        <View
          style={[
            styles.heroContent,
            width < 420 && styles.heroContentPhone,
            width < 360 && styles.heroContentCompact,
          ]}
        >
          <View style={styles.heroText}>
            <Text style={[styles.heroEyebrow, { color: colors.primary }]}>{heroEyebrow}</Text>
            <Text
              style={[
                styles.heroTitle,
                width >= 360 && width < 420 && styles.heroTitlePhone,
                width < 360 && styles.heroTitleCompact,
                { color: colors.foreground },
              ]}
            >
              {heroTitle}
            </Text>
            <Text style={[styles.heroBody, { color: colors.mutedForeground }]}>
              {heroBody}
            </Text>
          </View>
          <ActionButton
            label={heroPrimary.label}
            icon={heroPrimary.icon}
            onPress={heroPrimary.onPress}
            disabled={heroPrimary.disabled}
          />
        </View>
      </View>

      {(() => {
        // Attention board: only work that has a real, named action behind it.
        // No vanity metrics, no invented "engagement". When there is nothing
        // to decide the board says so in one calm line instead of showing
        // four zeroes.
        const reviewCount = posts.filter(
          (post) => post.status === "review",
        ).length;
        const failedCount = posts.filter(
          (post) => post.status === "failed",
        ).length;
        const draftOrders = orderSummaryQuery.data?.draft ?? 0;
        // Same helper the inbox uses, so this number and the inbox slice can
        // never disagree.
        const awaitingReplies = inboxQuery.data
          ? inboxQuery.data.items.filter(metaInboxAwaitingReply).length
          : 0;
        const scheduledCount = posts.filter(
          (post) => post.status === "scheduled",
        ).length;
        const items = [
          reviewCount > 0
            ? {
                key: "review",
                icon: "list-checks" as const,
                label: "منشورات بانتظار اعتمادك",
                count: reviewCount,
                tone: "primary" as const,
                onPress: () =>
                  router.push({
                    pathname: "/(tabs)/content",
                    params: { status: "review" },
                  } as never),
              }
            : null,
          failedCount > 0
            ? {
                key: "failed",
                icon: "alert-circle" as const,
                label: "منشورات فشل نشرها",
                count: failedCount,
                tone: "destructive" as const,
                onPress: () =>
                  router.push({
                    pathname: "/(tabs)/content",
                    params: { status: "failed" },
                  } as never),
              }
            : null,
          awaitingReplies > 0
            ? {
                key: "replies",
                icon: "message-circle" as const,
                label: "رسائل وتعليقات بانتظار رد",
                count: awaitingReplies,
                tone: "primary" as const,
                onPress: () => router.push("/(tabs)/inbox" as never),
              }
            : null,
          draftOrders > 0
            ? {
                key: "orders",
                icon: "shopping-bag" as const,
                label: "طلبات مسودة تحتاج تأكيداً",
                count: draftOrders,
                tone: "warning" as const,
                onPress: () => router.push("/(tabs)/more/orders" as never),
              }
            : null,
          scheduledCount > 0
            ? {
                key: "scheduled",
                icon: "calendar-clock" as const,
                label: "منشورات مجدولة قادمة",
                count: scheduledCount,
                tone: "muted" as const,
                onPress: () =>
                  router.push({
                    pathname: "/(tabs)/content",
                    params: { status: "scheduled" },
                  } as never),
              }
            : null,
        ].filter((item): item is NonNullable<typeof item> => item !== null);
        return (
          <Panel>
            <SectionTitle
              title="يحتاج قرارك"
              action={
                items.length > 0 ? (
                  <Text style={[styles.attentionHint, { color: colors.mutedForeground }]}>
                    {`${items.length} ${items.length === 1 ? "بند" : "بنود"}`}
                  </Text>
                ) : undefined
              }
            />
            {items.length === 0 ? (
              <View style={styles.attentionEmpty}>
                <Icon name="check-circle" size={18} color={colors.primary} />
                <Text
                  style={[styles.attentionEmptyText, { color: colors.mutedForeground }]}
                >
                  لا شيء ينتظر قرارك الآن. كل المنشورات والطلبات تحت السيطرة.
                </Text>
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                {items.map((item) => {
                  const accent =
                    item.tone === "destructive"
                      ? colors.destructive
                      : item.tone === "warning"
                        ? colors.warning
                        : item.tone === "primary"
                          ? colors.primary
                          : colors.mutedForeground;
                  const soft =
                    item.tone === "destructive"
                      ? colors.destructiveSoft
                      : item.tone === "warning"
                        ? colors.warningSoft
                        : colors.accent;
                  return (
                    <Pressable
                      key={item.key}
                      accessibilityRole="button"
                      accessibilityLabel={`${item.label}: ${item.count}`}
                      onPress={item.onPress}
                      style={({ pressed }) => [
                        styles.attentionRow,
                        {
                          backgroundColor: colors.card,
                          borderColor: colors.border,
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <View style={[styles.attentionIcon, { backgroundColor: soft }]}>
                        <Icon name={item.icon} size={17} color={accent} />
                      </View>
                      <Text
                        numberOfLines={2}
                        style={[styles.attentionLabel, { color: colors.foreground }]}
                      >
                        {item.label}
                      </Text>
                      <Text style={[styles.attentionCount, { color: accent }]}>
                        {item.count}
                      </Text>
                      <Icon
                        name="chevron-left"
                        size={16}
                        color={colors.mutedForeground}
                      />
                    </Pressable>
                  );
                })}
              </View>
            )}
          </Panel>
        );
      })()}

      <View style={styles.metricsRow}>
        {[
          {
            label: "المحادثات",
            description: inboxQuery.isError
              ? "تعذر تحميل البيانات"
              : "من الوارد المتاح",
            icon: "message-circle" as const,
            value:
              conversationCount === null
                ? inboxQuery.isError
                  ? "—"
                  : "…"
                : conversationCountIsFloor
                  ? `${conversationCount}+`
                  : conversationCount,
            loading: conversationCount === null && !inboxQuery.isError,
            href: "/(tabs)/inbox" as const,
            disabled: false,
          },
          {
            label: "المنشورات",
            description: ready ? "ضمن المحتوى المتاح" : "جارٍ تحميل المحتوى",
            icon: "file-text" as const,
            value: ready ? (hasMorePosts ? `${posts.length}+` : posts.length) : "…",
            loading: !ready,
            href: "/(tabs)/content" as const,
            disabled: false,
          },
          {
            label: "منتجات فعّالة",
            description: catalogQuery.isError
              ? "تعذر تحميل البيانات"
              : catalogQuery.data
                ? `من أصل ${catalogQuery.data.length} منتج`
                : "جارٍ تحميل البيانات",
            icon: "package" as const,
            value:
              activeProductCount === null
                ? catalogQuery.isError
                  ? "—"
                  : "…"
                : activeProductCount,
            loading: activeProductCount === null && !catalogQuery.isError,
            href: "/(tabs)/products" as const,
            disabled: false,
          },
          {
            label: "الطلبات",
            description: orderSummaryQuery.isError
              ? "تعذّر تحميل ملخص الطلبات"
              : orderSummaryQuery.data
                ? `${orderSummaryQuery.data.draft + orderSummaryQuery.data.confirmed + orderSummaryQuery.data.preparing} بحاجة إلى متابعة`
                : "جارٍ تحميل الطلبات",
            icon: "shopping-bag" as const,
            value: orderSummaryQuery.isLoading
              ? "…"
              : orderSummaryQuery.isError
                ? "—"
                : (orderSummaryQuery.data?.total ?? 0),
            loading: orderSummaryQuery.isLoading,
            href: "/(tabs)/more/orders" as const,
            disabled: false,
          },
        ].map((metric) => (
          <Pressable
            key={metric.label}
            accessibilityRole="button"
            accessibilityLabel={`${metric.label}: ${metric.value}. ${metric.description}`}
            accessibilityState={{ disabled: metric.disabled }}
            disabled={metric.disabled}
            onPress={() => {
              if (metric.href) router.push(metric.href);
            }}
            style={({ pressed }) => [
              styles.metricPressable,
              width >= 520 && styles.metricPressableWide,
              { opacity: pressed && !metric.disabled ? 0.78 : 1 },
            ]}
          >
            <View
              style={[
                styles.metricCard,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.border,
                },
              ]}
            >
              <View style={styles.metricHeading}>
                <Text
                  numberOfLines={2}
                  style={[styles.metricLabel, { color: colors.foreground }]}
                >
                  {metric.label}
                </Text>
                <View
                  style={[styles.metricIcon, { backgroundColor: colors.accent }]}
                >
                  <Icon name={metric.icon} size={17} color={colors.primary} />
                </View>
              </View>
              {metric.loading ? (
                <>
                  <Skeleton width={64} height={26} radius={9} />
                  <Skeleton width="82%" height={10} radius={5} />
                </>
              ) : (
                <>
                  <Text
                    style={[
                      styles.metricNumber,
                      { color: colors.foreground },
                    ]}
                  >
                    {metric.value}
                  </Text>
                  <Text
                    numberOfLines={2}
                    style={[
                      styles.metricDescription,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    {metric.description}
                  </Text>
                </>
              )}
            </View>
          </Pressable>
        ))}
      </View>

      <View
        style={[
          styles.contentGrid,
          width < 480 && styles.contentGridPhone,
          isWideScreen && styles.contentGridWide,
        ]}
      >
        <View
          style={[
            styles.contentColumn,
            isWideScreen && styles.contentColumnWide,
          ]}
        >
          <Panel>
            <View style={styles.channelHeading}>
              <SectionTitle
                title="حساباتك الاجتماعية"
                action={
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      router.push("/(tabs)/more/accounts")
                    }
                    style={({ pressed }) => ({
                      opacity: pressed ? 0.7 : 1,
                    })}
                  >
                    <Text style={[styles.link, { color: colors.primary }]}>
                      إدارة حسابات النشر
                    </Text>
                  </Pressable>
                }
              />
              <Text
                style={[
                  styles.channelSectionSubtitle,
                  { color: colors.mutedForeground },
                ]}
              >
                حالة ربط منصاتك في لمحة واحدة
              </Text>
            </View>
            <View
              style={[styles.channelRow, width < 480 && styles.channelRowPhone]}
            >
              {channelsData.map((channel) => {
                const isRetrying =
                  retryingConnectionsFor[channel.platform] === true;
                const status = connectionsLoading
                  ? {
                      label: "جارٍ التحقق",
                      icon: "clock" as const,
                      color: colors.mutedForeground,
                      background: colors.secondary,
                    }
                  : connectionsUnavailable
                    ? {
                        label: isRetrying ? "جارٍ التحقق" : "إعادة المحاولة",
                        icon: isRetrying
                          ? ("clock" as const)
                          : ("refresh-cw" as const),
                        color: colors.blue,
                        background: colors.blueSoft,
                      }
                    : channel.isConnecting
                      ? {
                          label: "جارٍ الاتصال",
                          icon: "clock" as const,
                          color: colors.primary,
                          background: colors.accent,
                        }
                      : channel.isUnavailable
                        ? {
                            label: "الخدمة غير متاحة",
                            icon: "alert-circle" as const,
                            color: colors.warning,
                            background: colors.secondary,
                          }
                        : channel.connected
                          ? {
                              label: "متصل",
                              icon: "check-circle" as const,
                              color: colors.green,
                              background: colors.accent,
                            }
                          : channel.needsReauthorization
                            ? {
                                label: "أعد التفويض",
                                icon: "refresh-cw" as const,
                                color: colors.warning,
                                background: colors.secondary,
                              }
                            : channel.needsReconnection
                              ? {
                                  label: "أعد الاتصال",
                                  icon: "link-2" as const,
                                  color: colors.primary,
                                  background: colors.accent,
                                }
                              : {
                                  label: "ربط الحساب",
                                  icon: "plus" as const,
                                  color: colors.primary,
                                  background: colors.accent,
                                };

                return (
                  <Pressable
                    key={channel.name}
                    accessibilityRole="button"
                    accessibilityHint={
                      connectionsUnavailable
                        ? "اضغط لإعادة التحقق من حالة هذا الحساب"
                        : undefined
                    }
                    accessibilityLabel={
                      connectionsLoading
                        ? `جارٍ التحقق من حالة حساب ${channel.name}`
                        : connectionsUnavailable
                          ? retryingConnectionsFor[channel.platform]
                            ? `جارٍ إعادة التحقق من حساب ${channel.name}`
                            : `تعذر التحقق من حساب ${channel.name}. إعادة المحاولة`
                          : channel.connected
                            ? `حساب ${channel.name} متصل${channel.accountName ? `: ${channel.accountName}` : ""}. عرض التفاصيل`
                            : channel.needsReauthorization
                              ? `إعادة تفويض حساب ${channel.name}`
                              : channel.isConnecting
                                ? `جارٍ الاتصال بحساب ${channel.name}`
                                : channel.isUnavailable
                                  ? "فتح إعدادات واتساب"
                                  : channel.needsReconnection
                                    ? `إعادة اتصال حساب ${channel.name}`
                                    : `ربط حساب ${channel.name}`
                    }
                    accessibilityState={{
                      disabled: connectionsLoading || isRetrying,
                      busy:
                        connectionsLoading ||
                        retryingConnectionsFor[channel.platform] === true,
                    }}
                    disabled={connectionsLoading || isRetrying}
                    onPress={() => {
                      if (connectionsUnavailable) {
                        void retryConnections(channel.platform);
                        return;
                      }
                      if (channel.platform === "whatsapp") {
                        router.push("/(tabs)/more/sources");
                        return;
                      }
                      if (channel.connected) {
                        router.push({
                          pathname: "/account/[platform]",
                          params: { platform: channel.platform },
                        });
                        return;
                      }
                      router.push({
                        pathname: "/(tabs)/more/accounts",
                        ...(channel.isConnecting || channel.isUnavailable
                          ? {}
                          : {
                              params: {
                                connect: channel.platform,
                                ...(channel.needsReauthorization
                                  ? { reconnect: "true" }
                                  : {}),
                              },
                            }),
                      });
                    }}
                    style={({ pressed }) => [
                      styles.channelTile,
                      width < 480 && styles.channelTilePhone,
                      {
                        borderColor: connectionsUnavailable
                          ? colors.blue
                          : channel.needsReauthorization ||
                              channel.isUnavailable
                            ? colors.warning
                            : channel.connected
                              ? colors.greenSoft
                              : colors.border,
                        backgroundColor: colors.card,
                        opacity: pressed ? 0.82 : 1,
                        transform: [{ scale: pressed ? 0.99 : 1 }],
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.channelIdentity,
                        width < 480 && styles.channelIdentityPhone,
                      ]}
                    >
                      <View style={styles.channelIdentityTitle}>
                        <SocialPlatformIcon
                          platform={channel.platform}
                          size={24}
                        />
                        <Text
                          style={[
                            styles.channelName,
                            { color: colors.foreground },
                          ]}
                        >
                          {channel.name}
                        </Text>
                      </View>
                      {channel.connected && channel.accountName ? (
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.channelAccount,
                            { color: colors.mutedForeground },
                          ]}
                        >
                          {channel.accountName}
                        </Text>
                      ) : null}
                    </View>
                    <View
                      style={[
                        styles.channelDetails,
                        width < 480 && styles.channelDetailsPhone,
                        { backgroundColor: status.background },
                      ]}
                    >
                      <Icon name={status.icon} size={13} color={status.color} />
                      <Text
                        numberOfLines={1}
                        style={[styles.channelState, { color: status.color }]}
                      >
                        {status.label}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
            {connectionsUnavailable ? (
              <View
                style={[
                  styles.channelHint,
                  { backgroundColor: colors.blueSoft },
                ]}
              >
                <Icon name="info" size={16} color={colors.blue} />
                <Text style={[styles.channelHintText, { color: colors.blue }]}>
                  تحقق من اتصال الإنترنت، ثم أعد المحاولة.
                </Text>
              </View>
            ) : whatsappUnavailable ? (
              <View
                style={[
                  styles.channelHint,
                  { backgroundColor: colors.secondary },
                ]}
              >
                <Icon name="alert-circle" size={16} color={colors.warning} />
                <Text
                  style={[
                    styles.channelHintText,
                    { color: colors.mutedForeground },
                  ]}
                >
                  راجع إعدادات واتساب من إدارة حسابات النشر.
                </Text>
              </View>
            ) : null}
          </Panel>
        </View>

        <View
          style={[
            styles.contentColumn,
            isWideScreen && styles.contentColumnWide,
          ]}
        >
          <Panel>
            <SectionTitle
              title="أحدث الأنشطة"
              action={
                <Pressable
                  accessibilityRole="button"
                  onPress={() => router.push("/activities" as Href)}
                  hitSlop={10}
                >
                  <Text style={[styles.link, { color: colors.primary }]}>
                    عرض الكل
                  </Text>
                </Pressable>
              }
            />
            {inboxQuery.isError || catalogQuery.isError ? (
              <View style={styles.activityError}>
                <Text
                  style={[
                    styles.activityErrorText,
                    { color: colors.mutedForeground },
                  ]}
                >
                  تعذّر تحميل {inboxQuery.isError ? "الرسائل والتعليقات" : null}
                  {inboxQuery.isError && catalogQuery.isError ? " و" : null}
                  {catalogQuery.isError ? "المنتجات" : null}. قد تظهر الأنشطة
                  جزئيًا.
                </Text>
                <ActionButton
                  label="إعادة المحاولة"
                  icon="refresh-cw"
                  secondary
                  compact
                  disabled={
                    (inboxQuery.isError && inboxQuery.isFetching) ||
                    (catalogQuery.isError && catalogQuery.isFetching)
                  }
                  onPress={() => {
                    void Promise.all([
                      inboxQuery.isError ? inboxQuery.refetch() : undefined,
                      catalogQuery.isError ? catalogQuery.refetch() : undefined,
                    ]);
                  }}
                />
              </View>
            ) : null}
            {!ready ? (
              <EmptyState
                icon={storageError ? "alert-circle" : "clock"}
                title={storageError ? "محتواك غير جاهز" : "جارٍ تحميل المحتوى"}
                body={
                  storageError || "نحمّل بيانات مساحة العمل قبل عرض المنشورات."
                }
              />
            ) : recentActivities.length === 0 &&
              ((catalogQuery.isPending && !catalogQuery.isFetched) ||
                (inboxQuery.isPending && !inboxQuery.isFetched)) ? (
              <View
                accessible
                accessibilityLabel="جارٍ تحميل الأنشطة"
                style={styles.activityList}
              >
                {[0, 1, 2].map((index) => (
                  <View
                    key={`activity-skeleton-${index}`}
                    style={[
                      styles.activityRow,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <Skeleton width={38} height={38} radius={13} />
                    <View style={styles.activityCopy}>
                      <Skeleton width="45%" height={11} radius={6} />
                      <Skeleton width="80%" height={10} radius={5} />
                      <Skeleton width="35%" height={9} radius={5} />
                    </View>
                  </View>
                ))}
              </View>
            ) : recentActivities.length === 0 ? (
              <EmptyState
                icon={
                  catalogQuery.isError || inboxQuery.isError
                    ? "alert-circle"
                    : "bell"
                }
                title={
                  catalogQuery.isError || inboxQuery.isError
                    ? "تعذر تحميل الأنشطة"
                    : "لا توجد أنشطة بعد"
                }
                body={
                  catalogQuery.isError || inboxQuery.isError
                    ? "تعذر تحميل بعض الأنشطة. اسحب للأسفل لإعادة المحاولة."
                    : "ستظهر هنا أحدث الرسائل والتعليقات والمنتجات والمنشورات في مساحة عملك."
                }
              />
            ) : (
              <View style={styles.activityList}>
                {recentActivities.map((activity) => {
                  if (activity.type === "inbox") {
                    const media = activity.item.media.find(
                      (item) =>
                        item.thumbnailUrl ||
                        (item.type === "image" && item.url),
                    );
                    const thumbnailUrl = media?.thumbnailUrl ?? media?.url;
                    const label =
                      activity.item.kind === "comment"
                        ? "تعليق جديد"
                        : "رسالة جديدة";
                    const platformLabel =
                      activity.item.platform === "facebook"
                        ? "فيسبوك"
                        : "إنستغرام";
                    const actorName = activity.item.actorName || "اسم غير متاح";
                    const itemDate = formatArabicDateTime(
                      activity.item.occurredAt,
                    );
                    return (
                      <Pressable
                        key={`inbox-${activity.id}`}
                        accessibilityRole="button"
                        accessibilityLabel={`${label} من ${actorName} على ${platformLabel}`}
                        accessibilityHint="فتح المحادثة المرتبطة بهذا النشاط"
                        onPress={() =>
                          router.push({
                            pathname: "/inbox/[conversationId]",
                            params: {
                              conversationId: metaInboxPersonId(activity.item),
                              platform: activity.item.platform,
                            },
                          })
                        }
                        style={({ pressed }) => [
                          styles.activityRow,
                          {
                            backgroundColor: colors.card,
                            borderColor: colors.border,
                            opacity: pressed ? 0.72 : 1,
                          },
                        ]}
                      >
                        {thumbnailUrl ? (
                          <ActivityMediaThumbnail uri={thumbnailUrl} />
                        ) : (
                          <View
                            style={[
                              styles.activityIcon,
                              { backgroundColor: colors.blueSoft },
                            ]}
                          >
                            <Icon
                              name={
                                activity.item.kind === "comment"
                                  ? "message-circle"
                                  : "message-square"
                              }
                              size={19}
                              color={colors.blue}
                            />
                          </View>
                        )}
                        <View style={styles.activityCopy}>
                          <View style={styles.activityTopline}>
                            <StatusPill
                              style={styles.activityStatus}
                              label={label}
                              tone="blue"
                            />
                            {itemDate ? (
                              <Text
                                numberOfLines={1}
                                style={[
                                  styles.activityDate,
                                  { color: colors.mutedForeground },
                                ]}
                              >
                                {itemDate}
                              </Text>
                            ) : null}
                          </View>
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.activityTitle,
                              { color: colors.foreground },
                            ]}
                          >
                            {actorName}
                          </Text>
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.activityDescription,
                              { color: colors.mutedForeground },
                            ]}
                          >
                            {activity.item.text || "عنصر بدون نص"}
                          </Text>
                          <View style={styles.activityPlatform}>
                            <SocialPlatformIcon
                              platform={activity.item.platform}
                              size={14}
                            />
                            <Text
                              style={[
                                styles.activityDate,
                                { color: colors.mutedForeground },
                              ]}
                            >
                              {platformLabel}
                            </Text>
                          </View>
                        </View>
                      </Pressable>
                    );
                  }

                  if (activity.type === "product") {
                    const thumbnailUrl = activity.product.mediaPreviews.find(
                      (media) => media.mediaType === "image",
                    )?.url;
                    const productDate = formatArabicDateTime(
                      activity.product.createdAt,
                    );
                    return (
                      <Pressable
                        key={`product-${activity.id}`}
                        accessibilityRole="button"
                        accessibilityLabel={`تمت إضافة المنتج: ${activity.product.name}`}
                        accessibilityHint="عرض كتالوج المنتجات"
                        onPress={() => router.push("/(tabs)/products")}
                        style={({ pressed }) => [
                          styles.activityRow,
                          {
                            backgroundColor: colors.card,
                            borderColor: colors.border,
                            opacity: pressed ? 0.72 : 1,
                          },
                        ]}
                      >
                        {thumbnailUrl ? (
                          <ActivityMediaThumbnail uri={thumbnailUrl} />
                        ) : (
                          <View
                            style={[
                              styles.activityIcon,
                              { backgroundColor: colors.greenSoft },
                            ]}
                          >
                            <Icon name="package" size={19} color={colors.green} />
                          </View>
                        )}
                        <View style={styles.activityCopy}>
                          <View style={styles.activityTopline}>
                            <StatusPill
                              style={styles.activityStatus}
                              label="منتج جديد"
                              tone="green"
                            />
                            {productDate ? (
                              <Text
                                numberOfLines={1}
                                style={[
                                  styles.activityDate,
                                  { color: colors.mutedForeground },
                                ]}
                              >
                                {productDate}
                              </Text>
                            ) : null}
                          </View>
                          <Text
                            numberOfLines={2}
                            style={[
                              styles.activityTitle,
                              { color: colors.foreground },
                            ]}
                          >
                            {activity.product.name}
                          </Text>
                          <Text
                            style={[
                              styles.activityDescription,
                              { color: colors.mutedForeground },
                            ]}
                          >
                            أُضيف إلى كتالوج المنتجات
                          </Text>
                        </View>
                      </Pressable>
                    );
                  }

                  const { post } = activity;
                  const displayTitle = getActivityPostTitle(post);
                  const statusLabel = getActivityPostStatusLabel(post);
                  const statusTone = getActivityPostStatusTone(post);
                  const statusColor =
                    statusTone === "green"
                      ? colors.green
                      : statusTone === "amber"
                        ? colors.warning
                        : statusTone === "blue"
                          ? colors.blue
                          : colors.mutedForeground;
                  const statusBackground =
                    statusTone === "green"
                      ? colors.greenSoft
                      : statusTone === "blue"
                        ? colors.blueSoft
                        : colors.secondary;
                  const thumbnailUrl = postThumbnailUrl(post);
                  return (
                    <Pressable
                      key={post.id}
                      accessibilityRole="button"
                      accessibilityLabel={`${statusLabel}: ${displayTitle}`}
                      accessibilityHint="عرض المحتوى المرتبط بهذا النشاط"
                      onPress={() =>
                        router.push({
                          pathname: "/(tabs)/content",
                          params: { status: post.status },
                        })
                      }
                      style={({ pressed }) => [
                        styles.activityRow,
                        {
                          backgroundColor: colors.card,
                          borderColor: colors.border,
                          opacity: pressed ? 0.72 : 1,
                        },
                      ]}
                    >
                      {thumbnailUrl ? (
                        <ActivityMediaThumbnail uri={thumbnailUrl} />
                      ) : (
                        <View
                          style={[
                            styles.activityIcon,
                            { backgroundColor: statusBackground },
                          ]}
                        >
                          <Icon name="file-text" size={19} color={statusColor} />
                        </View>
                      )}
                      <View style={styles.activityCopy}>
                        <View style={styles.activityTopline}>
                          <StatusPill
                            style={styles.activityStatus}
                            label={statusLabel}
                            tone={statusTone}
                          />
                        </View>
                        <Text
                          numberOfLines={2}
                          style={[
                            styles.activityTitle,
                            { color: colors.foreground },
                          ]}
                        >
                          {displayTitle}
                        </Text>
                        <Text
                          style={[
                            styles.activityDescription,
                            { color: colors.mutedForeground },
                          ]}
                        >
                          {getActivityPostMeta(post)}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            )}
            {!ready && storageError ? (
              <ActionButton
                label="إعادة المحاولة"
                icon="refresh-cw"
                secondary
                onPress={() => void onRefresh()}
              />
            ) : null}
          </Panel>
        </View>
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  setupBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
  },
  setupBannerCopy: { flex: 1, gap: 2 },
  setupBannerTitle: { fontSize: 15, fontWeight: "800" },
  setupBannerBody: { fontSize: 13.5, lineHeight: 20 },
  setupBannerAction: {
    minHeight: 44,
    justifyContent: "center",
    borderRadius: 10,
    paddingHorizontal: 14,
  },
  setupBannerActionText: { fontSize: 13.5, fontWeight: "700" },
  setupBannerDismiss: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center", padding: 4 },
  setupCard: { gap: 10 },
  setupCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  setupCardTitleGroup: { flexDirection: "row", alignItems: "center", gap: 8 },
  setupCardTitle: { fontSize: 15, fontWeight: "800" },
  setupCardProgress: { fontSize: 12.5, fontWeight: "700" },
  setupStepRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 6,
  },
  setupStepLabel: { fontSize: 14, fontWeight: "600" },
  orderNotification: {
    minHeight: 72,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
  },
  orderNotificationIcon: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 13,
  },
  orderNotificationCopy: { flex: 1, minWidth: 0, gap: 4 },
  orderNotificationTitle: {
    fontSize: 14,
    fontWeight: "800",
    textAlign: "right",
  },
  orderNotificationText: { fontSize: 13.5, lineHeight: 20, textAlign: "right" },
  hero: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 20,
  },
  heroPhone: { padding: 12 },
  heroContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
  },
  heroContentPhone: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: 12,
  },
  heroContentCompact: {
    gap: 8,
  },
  heroText: { flex: 1, minWidth: 0, alignItems: "flex-start", gap: 4 },
  heroEyebrow: { fontSize: 13, fontWeight: "700" },
  heroTitle: { fontSize: 22, fontWeight: "800", textAlign: "right" },
  heroTitlePhone: { fontSize: 17 },
  heroTitleCompact: { fontSize: 16 },
  heroBody: {
    alignSelf: "stretch",
    fontSize: 14,
    lineHeight: 21,
    textAlign: "right",
    maxWidth: 560,
  },
  metricsRow: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  contentGrid: { gap: 18 },
  contentGridPhone: { gap: 10 },
  contentGridWide: { flexDirection: "row", alignItems: "flex-start" },
  contentColumn: { minWidth: 0 },
  contentColumnWide: { flex: 1 },
  metricPressable: { flexBasis: "48%", flexGrow: 0, minWidth: 0 },
  metricPressableWide: { flexBasis: "23%", flexGrow: 1 },
  metricCard: {
    minHeight: 122,
    alignItems: "stretch",
    borderWidth: 1,
    borderRadius: 18,
    padding: 12,
    gap: 4,
  },
  metricHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  metricIcon: {
    width: 32,
    height: 32,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  metricNumber: { fontSize: 27, fontWeight: "800", textAlign: "right" },
  metricLabel: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    textAlign: "right",
    fontWeight: "700",
  },
  metricDescription: { fontSize: 13, lineHeight: 18, textAlign: "right" },
  link: { fontSize: 13.5, fontWeight: "700" },
  channelHeading: { gap: 3 },
  channelSectionSubtitle: { fontSize: 13.5, lineHeight: 20, textAlign: "right" },
  channelRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    alignItems: "stretch",
  },
  channelRowPhone: {
    flexDirection: "column",
    rowGap: 6,
  },
  channelTile: {
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: 180,
    minHeight: 76,
    borderRadius: 15,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "space-between",
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 11,
    paddingVertical: 10,
  },
  channelTilePhone: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: "auto",
    width: "100%",
    minHeight: 56,
    paddingVertical: 7,
  },
  channelIdentity: {
    flex: 1,
    minWidth: 0,
    alignItems: "flex-start",
    gap: 4,
  },
  channelIdentityPhone: {
    flexShrink: 1,
  },
  channelIdentityTitle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  channelDetails: {
    minHeight: 32,
    maxWidth: "55%",
    flexDirection: "row-reverse",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    paddingHorizontal: 9,
    gap: 5,
  },
  channelDetailsPhone: {
    flexShrink: 1,
  },
  channelName: { fontSize: 14, fontWeight: "700", flexShrink: 1 },
  channelState: {
    fontSize: 12.5,
    lineHeight: 16,
    textAlign: "center",
    flexShrink: 1,
  },
  channelHint: {
    minHeight: 40,
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginTop: 10,
  },
  channelHintText: {
    flex: 1,
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: "right",
  },
  channelAccount: {
    maxWidth: "100%",
    fontSize: 12.5,
    lineHeight: 16,
    textAlign: "center",
  },
  activityRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    padding: 12,
    borderWidth: 1,
    borderRadius: 16,
  },
  activityList: { gap: 10 },
  activityIcon: {
    width: 38,
    height: 38,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  activityThumbnail: {
    width: 54,
    height: 54,
    borderRadius: 13,
    overflow: "hidden",
  },
  activityThumbnailFallback: {
    width: 54,
    height: 54,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  activityCopy: { flex: 1, minWidth: 0, alignItems: "stretch", gap: 5 },
  activityTopline: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  activityStatus: { alignSelf: "flex-start" },
  activityTitle: { fontSize: 14, fontWeight: "700", textAlign: "right" },
  activityDescription: { fontSize: 13.5, lineHeight: 20, textAlign: "right" },
  activityPlatform: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  activityDate: { fontSize: 12, lineHeight: 17, textAlign: "right" },
  activityError: { gap: 8, paddingVertical: 10 },
  activityErrorText: { fontSize: 14, lineHeight: 21, textAlign: "center" },
  reviewButton: {
    minHeight: 44,
    justifyContent: "center",
    borderRadius: 10,
    paddingHorizontal: 14,
  },
  reviewButtonLabel: { fontSize: 13, fontWeight: "700" },
  attentionHint: { fontSize: 12, fontWeight: "700" },
  attentionEmpty: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingVertical: 6,
  },
  attentionEmptyText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 20,
    textAlign: "right",
  },
  attentionRow: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  attentionIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  attentionLabel: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: "700",
    lineHeight: 20,
    textAlign: "right",
  },
  attentionCount: { fontSize: 18, fontWeight: "800" },
});
