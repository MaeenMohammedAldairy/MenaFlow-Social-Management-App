import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@clerk/expo";
import { isLocalAuthDisabled } from "@/constants/auth";
import { POLL_AGGREGATE_MS, POLL_LIST_MS } from "@/lib/poll-intervals";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import { Skeleton } from "@/components/Skeleton";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import {
  ActionButton,
  BrandHeader,
  EmptyState,
  IconButton,
  Page,
  Panel,
} from "@/components/Ui";
import {
  getGetSocialConnectionsQueryKey,
  getSocialConnections,
} from "@workspace/api-client-react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { useWorkspace } from "@/context/WorkspaceContext";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import {
  FilterBar,
  FilterChipGroup,
  FilterSheet,
} from "@/components/FilterBar";
import {
  formatArabicDateTime,
  formatArabicRelativeTime,
  formatArabicNumber,
  normalizeArabicDigits,
} from "@/lib/formatting";
import {
  countInboxFilterConversations,
  isWhatsAppUnlinkedError,
} from "@/lib/inbox-helpers";
import {
  getMetaInbox,
  metaInboxPersonId,
  type InboxPlatform,
  type MetaInboxItem,
  type MetaInboxKind,
  type MetaInboxPlatform,
} from "@/lib/meta-inbox-api";
import {
  getWhatsAppDirectConversations,
  whatsappDirectConversationLabel,
  type WhatsAppDirectConversation,
} from "@/lib/whatsapp-direct-inbox-api";

type InboxFilter = "all" | MetaInboxKind;

const filters: Array<{ key: InboxFilter; label: string }> = [
  { key: "all", label: "كل الأنواع" },
  { key: "message", label: "الرسائل" },
  { key: "comment", label: "التعليقات" },
];

type InboxGroup = {
  key: string;
  title: string;
  platform: MetaInboxPlatform;
  items: MetaInboxItem[];
  latestAt: number;
};

type InboxListRow =
  | { kind: "meta"; key: string; group: InboxGroup; latestAt: number }
  | {
      kind: "whatsapp";
      key: string;
      conversation: WhatsAppDirectConversation;
      latestAt: number;
    };

function groupInboxItems(items: MetaInboxItem[]): InboxGroup[] {
  const groups = new Map<string, InboxGroup>();
  for (const item of items) {
    const personId = metaInboxPersonId(item);
    const key = `${item.platform}:person:${personId}`;
    const group = groups.get(key);
    if (group) {
      group.items.push(item);
      if (!group.title || group.title === "اسم غير متاح") {
        group.title = item.actorName || group.title;
      }
      const occurredAt = Date.parse(item.occurredAt);
      if (Number.isFinite(occurredAt)) {
        group.latestAt = Math.max(group.latestAt, occurredAt);
      }
      continue;
    }
    const occurredAt = Date.parse(item.occurredAt);
    groups.set(key, {
      key,
      title: item.actorName || "اسم غير متاح",
      platform: item.platform,
      items: [item],
      latestAt: Number.isFinite(occurredAt) ? occurredAt : 0,
    });
  }
  return [...groups.values()].sort(
    (first, second) => second.latestAt - first.latestAt,
  );
}

function latestInboxItem(group: InboxGroup): MetaInboxItem {
  return group.items.reduce((latest, item) =>
    Date.parse(item.occurredAt) > Date.parse(latest.occurredAt) ? item : latest,
  );
}

function inboxErrorMessage(error: unknown): string {
  return formatUserErrorMessage(
    error,
    "تعذر تحميل الرسائل والتعليقات. تحقق من اتصالك ثم أعد المحاولة.",
  );
}

export function MetaInboxScreen() {
  return isLocalAuthDisabled ? (
    <MetaInboxContent userId={null} />
  ) : (
    <AuthenticatedMetaInbox />
  );
}

function AuthenticatedMetaInbox() {
  const { userId } = useAuth();
  return <MetaInboxContent userId={userId ?? null} />;
}

function MetaInboxContent({ userId }: { userId: string | null }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const { platform: routePlatform } = useLocalSearchParams<{
    platform?: string;
  }>();
  const initialPlatform: InboxPlatform =
    routePlatform === "whatsapp" ||
    routePlatform === "facebook" ||
    routePlatform === "instagram"
      ? routePlatform
      : "all";
  const [platform, setPlatform] = useState<InboxPlatform>(initialPlatform);
  const [filter, setFilter] = useState<InboxFilter>("all");
  useEffect(() => {
    setPlatform(initialPlatform);
    setFilter("all");
  }, [initialPlatform]);
  const showsWhatsApp = platform === "all" || platform === "whatsapp";
  const [search, setSearch] = useState("");
  const [olderPages, setOlderPages] = useState<
    Awaited<ReturnType<typeof getMetaInbox>>[]
  >([]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  // Older pages load as the list is scrolled. The flag keeps the first render
  // from firing a request before the reader has touched the list at all.
  const olderAutoLoadArmed = useRef(false);
  useEffect(() => {
    setOlderPages([]);
    setOlderError(null);
    olderAutoLoadArmed.current = false;
  }, [activeWorkspaceId]);

  const connectionsQuery = useQuery({
    queryKey: [
      ...getGetSocialConnectionsQueryKey(),
      userId ?? "local",
      activeWorkspaceId,
    ] as const,
    queryFn: getSocialConnections,
    enabled: scopeReady && (isLocalAuthDisabled || Boolean(userId)),
    meta: { suppressGlobalServerError: true },
  });
  const whatsAppConnected =
    connectionsQuery.data === undefined
      ? null
      : Boolean(connectionsQuery.data.whatsapp);

  const queryKey = [
    "meta-inbox",
    userId ?? "local",
    activeWorkspaceId,
  ] as const;
  const inbox = useQuery({
    queryKey,
    queryFn: () => getMetaInbox(),
    enabled: scopeReady && (isLocalAuthDisabled || Boolean(userId)),
    refetchInterval: POLL_LIST_MS,
    refetchOnWindowFocus: true,
    meta: { suppressGlobalServerError: true },
  });
  const whatsappInbox = useQuery({
    queryKey: ["whatsapp-direct-inbox", userId ?? "local", activeWorkspaceId],
    queryFn: getWhatsAppDirectConversations,
    enabled:
      scopeReady &&
      showsWhatsApp &&
      whatsAppConnected === true &&
      (isLocalAuthDisabled || Boolean(userId)),
    refetchInterval: POLL_LIST_MS,
    refetchOnWindowFocus: true,
    meta: { suppressGlobalServerError: true },
  });
  const whatsappError =
    showsWhatsApp &&
    whatsappInbox.isError &&
    !isWhatsAppUnlinkedError(whatsappInbox.error)
      ? whatsappInbox.error
      : showsWhatsApp && platform === "whatsapp" && connectionsQuery.isError
        ? connectionsQuery.error
        : null;
  const whatsappLoading =
    showsWhatsApp &&
    ((whatsAppConnected === null && connectionsQuery.isPending) ||
      (whatsAppConnected === true && whatsappInbox.isPending));
  const whatsappConversations = useMemo(
    () =>
      whatsAppConnected === false
        ? []
        : (whatsappInbox.data?.conversations ?? []),
    [whatsAppConnected, whatsappInbox.data?.conversations],
  );
  const loadedItems = useMemo(() => {
    const seen = new Set<string>();
    const result: MetaInboxItem[] = [];
    for (const item of [
      ...(inbox.data?.items ?? []),
      ...olderPages.flatMap((page) => page.items),
    ]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      result.push(item);
    }
    return result;
  }, [inbox.data?.items, olderPages]);
  const lastPage = olderPages.at(-1);
  const hasMore = lastPage?.hasMore ?? inbox.data?.hasMore ?? false;
  const nextCursor = lastPage?.nextCursor ?? inbox.data?.nextCursor ?? null;
  const canLoadOlder = hasMore && Boolean(nextCursor);
  const loadOlder = async () => {
    if (!nextCursor || loadingOlder) return;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const page = await getMetaInbox({ cursor: nextCursor });
      const loadedIds = new Set(loadedItems.map((item) => item.id));
      const hasNewItems = page.items.some((item) => !loadedIds.has(item.id));
      setOlderPages((current) => [
        ...current,
        hasNewItems && page.hasMore && page.nextCursor
          ? page
          : { ...page, hasMore: false, nextCursor: null },
      ]);
    } catch (error) {
      setOlderError(
        formatUserErrorMessage(error, "تعذر تحميل العناصر الأقدم."),
      );
    } finally {
      setLoadingOlder(false);
    }
  };
  const refreshInbox = () => {
    setOlderPages([]);
    setOlderError(null);
    if (platform !== "whatsapp") void inbox.refetch();
    if (showsWhatsApp) {
      void connectionsQuery.refetch();
      if (whatsAppConnected === true) void whatsappInbox.refetch();
    }
  };
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const asciiNormalizedSearch = normalizeArabicDigits(normalizedSearch);
  const rows: InboxListRow[] = useMemo(() => {
    const matchesSearch = (value: string | null | undefined) => {
      if (!value) return false;
      const lower = value.toLocaleLowerCase();
      if (lower.includes(normalizedSearch)) return true;
      if (asciiNormalizedSearch !== normalizedSearch) {
        return normalizeArabicDigits(lower).includes(asciiNormalizedSearch);
      }
      return false;
    };
    const filteredItems = loadedItems.filter((item) => {
      if (platform !== "all" && item.platform !== platform) return false;
      return filter === "all" || item.kind === filter;
    });
    const visibleItems = normalizedSearch
      ? filteredItems.filter(
          (item) => matchesSearch(item.actorName) || matchesSearch(item.text),
        )
      : filteredItems;
    const groups = groupInboxItems(visibleItems);
    const visibleWhatsAppConversations =
      showsWhatsApp && filter !== "comment"
        ? whatsappConversations.filter((conversation) =>
            normalizedSearch
              ? matchesSearch(whatsappDirectConversationLabel(conversation)) ||
                matchesSearch(conversation.customerNumber) ||
                matchesSearch(conversation.preview)
              : true,
          )
        : [];
    return [
      ...groups.map((group) => ({
        kind: "meta" as const,
        key: group.key,
        group,
        latestAt: group.latestAt,
      })),
      ...visibleWhatsAppConversations.map((conversation) => ({
        kind: "whatsapp" as const,
        key: `whatsapp:${conversation.remoteJid}`,
        conversation,
        latestAt: Date.parse(conversation.lastMessageAt) || 0,
      })),
    ].sort((first, second) => second.latestAt - first.latestAt);
  }, [
    asciiNormalizedSearch,
    filter,
    loadedItems,
    normalizedSearch,
    platform,
    showsWhatsApp,
    whatsappConversations,
  ]);
  const selectPlatform = (nextPlatform: InboxPlatform) => {
    setPlatform(nextPlatform);
    setFilter("all");
    router.setParams({ platform: nextPlatform });
  };
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterCounts = useMemo(
    () =>
      countInboxFilterConversations({
        items: loadedItems,
        platform,
        showsWhatsApp,
        whatsappConversationCount: whatsappConversations.length,
      }),
    [loadedItems, platform, showsWhatsApp, whatsappConversations.length],
  );
  const activeFilterCount =
    (filter !== "all" ? 1 : 0) + (platform !== "all" ? 1 : 0);

  const renderRow = (row: InboxListRow) => {
    if (row.kind === "whatsapp") {
      const { conversation } = row;
      return (
        <Pressable
          key={row.key}
          accessibilityRole="button"
          accessibilityLabel={`فتح محادثة واتساب مع ${whatsappDirectConversationLabel(conversation)}`}
          onPress={() =>
            router.push({
              pathname: "/inbox/whatsapp",
              params: { remoteJid: conversation.remoteJid },
            })
          }
          style={[
            styles.conversationCard,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <View
            style={[
              styles.conversationAvatar,
              { backgroundColor: colors.accent },
            ]}
          >
            <Icon name="whatsapp" size={21} color={colors.primary} />
          </View>
          <View style={styles.conversationHeading}>
            <View style={styles.conversationTopLine}>
              {platform === "all" ? (
                <Icon name="whatsapp" size={15} color={colors.primary} />
              ) : null}
              <Text
                style={[styles.conversationTitle, { color: colors.foreground }]}
                numberOfLines={1}
              >
                {whatsappDirectConversationLabel(conversation)}
              </Text>
              {/*
               * Relative, not exact. `formatArabicDateTime` renders ~128pt of
               * text at 12pt ("١٢ ديسمبر ٢٠٢٦، ٣:٤٥ م") and that text sets its
               * own width in this row, so the conversation name — the one thing
               * that identifies the row, capped at one line — was left 60pt
               * with the platform icon, about seven characters. «منذ ٣ ساعات»
               * is 72pt and says more: the rest of the app already uses it.
               */}
              <Text
                numberOfLines={1}
                style={[
                  styles.conversationDate,
                  { color: colors.mutedForeground },
                ]}
              >
                {formatArabicRelativeTime(conversation.lastMessageAt) ??
                  "غير محدد"}
              </Text>
            </View>
            <View style={styles.conversationPreviewRow}>
              <Icon
                name="message-circle"
                size={15}
                color={colors.mutedForeground}
              />
              <Text
                style={[
                  styles.conversationPreview,
                  { color: colors.mutedForeground },
                ]}
                numberOfLines={1}
              >
                {conversation.preview || "رسالة بدون نص"}
              </Text>
            </View>
          </View>
          <Icon name="chevron-left" size={19} color={colors.primary} />
        </Pressable>
      );
    }
    const { group } = row;
    const latestItem = latestInboxItem(group);
    const messageCount = group.items.filter(
      (item) => item.kind === "message",
    ).length;
    const commentCount = group.items.length - messageCount;
    return (
      <Pressable
        key={group.key}
        accessibilityRole="button"
        accessibilityLabel={`فتح محادثة ${group.title}، ${messageCount} رسالة محمّلة و${commentCount} تعليق محمّل`}
        onPress={() =>
          router.push({
            pathname: "/inbox/[conversationId]",
            params: {
              conversationId: metaInboxPersonId(group.items[0]),
              platform: group.platform,
            },
          })
        }
        style={[
          styles.conversationCard,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
          },
        ]}
      >
        <View
          style={[
            styles.conversationAvatar,
            { backgroundColor: colors.accent },
          ]}
        >
          <SocialPlatformIcon platform={group.platform} size={25} />
        </View>
        <View style={styles.conversationHeading}>
          <View style={styles.conversationTopLine}>
            <Text
              style={[styles.conversationTitle, { color: colors.foreground }]}
              numberOfLines={1}
            >
              {group.title}
            </Text>
            <Text
              numberOfLines={1}
              style={[
                styles.conversationDate,
                { color: colors.mutedForeground },
              ]}
            >
              {formatArabicRelativeTime(latestItem.occurredAt) ?? "غير محدد"}
            </Text>
          </View>
          <View style={styles.conversationPreviewRow}>
            <Icon
              name={
                latestItem.kind === "comment"
                  ? "message-square"
                  : "message-circle"
              }
              size={15}
              color={colors.mutedForeground}
            />
            <Text
              style={[
                styles.conversationPreview,
                { color: colors.mutedForeground },
              ]}
              numberOfLines={1}
            >
              {latestItem.text ||
                (latestItem.media.length > 0
                  ? "رسالة تحتوي على مرفق"
                  : latestItem.kind === "comment"
                    ? "تعليق بدون نص"
                    : "رسالة بدون نص")}
            </Text>
          </View>
          <View style={styles.conversationBottomLine}>
            {platform === "all" ? (
              <View
                style={[
                  styles.platformBadge,
                  { backgroundColor: colors.accent },
                ]}
              >
                <Text
                  style={[
                    styles.platformLabel,
                    {
                      color:
                        group.platform === "instagram"
                          ? colors.instagram
                          : colors.facebook,
                    },
                  ]}
                >
                  {group.platform === "facebook" ? "فيسبوك" : "إنستغرام"}
                </Text>
              </View>
            ) : null}
            <View style={styles.conversationCounts}>
              <View style={styles.countItem}>
                <Icon
                  name="message-circle"
                  size={13}
                  color={colors.mutedForeground}
                />
                <Text
                  style={[
                    styles.conversationMeta,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {formatArabicNumber(messageCount)}
                </Text>
              </View>
              <View style={styles.countItem}>
                <Icon
                  name="message-square"
                  size={13}
                  color={colors.mutedForeground}
                />
                <Text
                  style={[
                    styles.conversationMeta,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {formatArabicNumber(commentCount)}
                </Text>
              </View>
            </View>
          </View>
        </View>
        <Icon
          name="chevron-left"
          size={19}
          color={
            group.platform === "instagram" ? colors.instagram : colors.facebook
          }
        />
      </Pressable>
    );
  };

  return (
    <Page scroll={false}>
      <FlatList
        data={rows}
        keyExtractor={(row) => row.key}
        initialNumToRender={12}
        windowSize={7}
        renderItem={({ item }) => renderRow(item)}
        ItemSeparatorComponent={InboxRowSeparator}
        ListHeaderComponent={
          <View style={styles.listHeaderStack}>
            <BrandHeader
              title="المحادثات"
              action={
                <IconButton
                  icon="settings"
                  label="إدارة إعدادات الرد الآلي"
                  color={colors.primary}
                  onPress={() => router.push("/inbox/reply-settings")}
                />
              }
            />
            <FilterBar
              activeCount={activeFilterCount}
              onOpenFilters={() => setFiltersOpen(true)}
            >
              <CairoTextInput
                accessibilityLabel="ابحث في الرسائل والتعليقات"
                value={search}
                onChangeText={setSearch}
                placeholder="ابحث بالاسم أو نص الرسالة"
                placeholderTextColor={colors.mutedForeground}
                returnKeyType="search"
                style={[styles.searchInput, { color: colors.foreground }]}
              />
              {search ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="مسح البحث"
                  hitSlop={10}
                  onPress={() => setSearch("")}
                >
                  <Icon name="x" size={17} color={colors.mutedForeground} />
                </Pressable>
              ) : null}
            </FilterBar>

            <View style={styles.inboxMeta}>
              <Text
                style={[styles.resultCount, { color: colors.mutedForeground }]}
              >
                {formatArabicNumber(rows.length)} محادثة
              </Text>
              {inbox.data?.webhook.lastEventAt ? (
                <Text
                  style={[styles.lastEvent, { color: colors.mutedForeground }]}
                >
                  {`آخر نشاط: ${formatArabicDateTime(inbox.data.webhook.lastEventAt) ?? "غير محدد"}`}
                </Text>
              ) : null}
            </View>
            {platform !== "whatsapp" && inbox.isError ? (
              <Panel style={[styles.loadError, { borderColor: colors.border }]}>
                <View
                  style={[
                    styles.loadErrorIcon,
                    { backgroundColor: colors.secondary },
                  ]}
                >
                  <Icon
                    name="alert-circle"
                    size={22}
                    color={colors.destructive}
                  />
                </View>
                <Text
                  style={[styles.loadErrorTitle, { color: colors.foreground }]}
                >
                  تعذر تحميل صندوق الوارد
                </Text>
                <Text
                  accessibilityRole="alert"
                  style={[
                    styles.loadErrorText,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {inboxErrorMessage(inbox.error)}
                </Text>
                <ActionButton
                  label={inbox.isFetching ? "جارٍ التحقق..." : "إعادة المحاولة"}
                  icon={inbox.isFetching ? "clock" : "refresh-cw"}
                  disabled={inbox.isFetching}
                  onPress={() => void inbox.refetch()}
                />
              </Panel>
            ) : null}
            {whatsappError ? (
              <View style={{ gap: 8 }}>
                <Text
                  accessibilityRole="alert"
                  style={{ color: colors.destructive }}
                >
                  تعذر تحميل محادثات واتساب:{" "}
                  {inboxErrorMessage(whatsappError)}
                </Text>
                <ActionButton
                  label={
                    whatsappInbox.isFetching || connectionsQuery.isFetching
                      ? "جارٍ التحقق..."
                      : "إعادة تحميل واتساب"
                  }
                  icon={
                    whatsappInbox.isFetching || connectionsQuery.isFetching
                      ? "clock"
                      : "refresh-cw"
                  }
                  disabled={
                    whatsappInbox.isFetching || connectionsQuery.isFetching
                  }
                  onPress={() => {
                    void connectionsQuery.refetch();
                    if (whatsAppConnected === true) {
                      void whatsappInbox.refetch();
                    }
                  }}
                />
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          <>
            {rows.length === 0 &&
            (!scopeReady ||
              (platform !== "whatsapp" && inbox.isPending) ||
              whatsappLoading) ? (
              <View
                accessible
                accessibilityLabel="جارٍ تحميل الرسائل والتعليقات"
                style={styles.groups}
              >
                {[0, 1, 2].map((index) => (
                  <View
                    key={`inbox-skeleton-${index}`}
                    style={[
                      styles.conversationCard,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <Skeleton width={46} height={46} radius={16} />
                    <View style={styles.conversationHeading}>
                      <View style={styles.conversationTopLine}>
                        <Skeleton width="42%" height={12} radius={6} />
                        <Skeleton width={54} height={10} radius={5} />
                      </View>
                      <Skeleton width="86%" height={10} radius={5} />
                      <Skeleton width="60%" height={10} radius={5} />
                    </View>
                  </View>
                ))}
              </View>
            ) : rows.length === 0 &&
              ((platform !== "whatsapp" && inbox.isError) ||
                Boolean(whatsappError)) ? null : rows.length === 0 ? (
              <EmptyState
                icon="message-square"
                title={search ? "لا توجد نتائج" : "لا توجد محادثات بعد"}
                body={
                  search
                    ? "جرّب البحث باسم مختلف أو جزء من نص الرسالة."
                    : "ستظهر هنا الرسائل والتعليقات الواردة إلى حساباتك المتصلة."
                }
              />
            ) : null}
          </>
        }
        ListFooterComponent={
          <>
            {olderError ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إعادة محاولة تحميل عناصر أقدم"
                onPress={() => void loadOlder()}
                style={styles.loadOlderRetry}
              >
                <Text
                  accessibilityRole="alert"
                  style={[
                    styles.loadOlderRetryText,
                    { color: colors.destructive },
                  ]}
                >
                  {`${olderError} — إعادة المحاولة`}
                </Text>
              </Pressable>
            ) : canLoadOlder && loadingOlder ? (
              <View
                accessible
                accessibilityLabel="جارٍ تحميل المزيد من المحادثات"
                style={styles.loadOlderLoading}
              >
                <ActivityIndicator size="small" color={colors.primary} />
                <Text
                  style={[
                    styles.loadOlderLoadingText,
                    { color: colors.mutedForeground },
                  ]}
                >
                  جارٍ تحميل المزيد…
                </Text>
              </View>
            ) : null}
          </>
        }
        style={styles.listFill}
        contentContainerStyle={[
          styles.listContent,
          { paddingBottom: 112 + insets.bottom },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={
              inbox.isRefetching ||
              whatsappInbox.isRefetching ||
              connectionsQuery.isRefetching
            }
            onRefresh={refreshInbox}
            tintColor={colors.primary}
          />
        }
        onScroll={(event) => {
          // Arming on any real scroll covers touch drags and mouse wheels alike.
          if (event.nativeEvent.contentOffset.y > 0) {
            olderAutoLoadArmed.current = true;
          }
        }}
        scrollEventThrottle={16}
        onEndReached={() => {
          if (!olderAutoLoadArmed.current || olderError) return;
          void loadOlder();
        }}
        onEndReachedThreshold={0.4}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
      />
      <FilterSheet
        visible={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        onClear={() => {
          setFilter("all");
          selectPlatform("all");
        }}
      >
        <FilterChipGroup
          title="نوع التفاعل"
          selected={filter}
          onSelect={(key) => setFilter(key as InboxFilter)}
          options={filters.map((option) => ({
            key: option.key,
            label: option.label,
            count: filterCounts[option.key] ?? 0,
          }))}
        />
        <FilterChipGroup
          title="المنصة"
          selected={platform}
          onSelect={(key) => selectPlatform(key as InboxPlatform)}
          options={[
            { key: "all", label: "كل المنصات" },
            { key: "facebook", label: "فيسبوك" },
            { key: "instagram", label: "إنستغرام" },
            { key: "whatsapp", label: "واتساب" },
          ]}
        />
      </FilterSheet>
    </Page>
  );
}

function InboxRowSeparator() {
  return <View style={styles.rowSeparator} />;
}

const styles = StyleSheet.create({
  listFill: { flex: 1 },
  listContent: { gap: 10 },
  listHeaderStack: { gap: 18 },
  rowSeparator: { height: 10 },
  loadOlderLoading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
  },
  loadOlderLoadingText: { fontSize: 13, fontWeight: "700" },
  loadOlderRetry: {
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    paddingVertical: 14,
  },
  loadOlderRetryText: { fontSize: 14, fontWeight: "700", textAlign: "center" },
  loadError: { alignItems: "center", gap: 10, paddingVertical: 20 },
  loadErrorIcon: {
    width: 52,
    height: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 17,
  },
  loadErrorTitle: { fontSize: 16, fontWeight: "800", textAlign: "center" },
  loadErrorText: {
    maxWidth: 420,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
  },
  inboxMeta: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: 10,
  },
  resultCount: { fontSize: 13, fontWeight: "700" },
  searchInput: {
    flex: 1,
    minHeight: 46,
    textAlign: "right",
    writingDirection: "rtl",
    fontSize: 14,
  },
  groups: { gap: 10 },
  conversationCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
    minHeight: 96,
  },
  conversationAvatar: {
    width: 46,
    height: 46,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  conversationHeading: { flex: 1, minWidth: 0, gap: 9 },
  conversationTopLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  conversationTitle: {
    flex: 1,
    fontSize: 15,
    fontWeight: "800",
    textAlign: "right",
  },
  conversationDate: { fontSize: 12, textAlign: "right" },
  conversationPreviewRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  conversationPreview: { flex: 1, fontSize: 14, textAlign: "right" },
  conversationBottomLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  platformBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 4,
  },
  platformLabel: { fontSize: 12, fontWeight: "700" },
  conversationCounts: { flexDirection: "row", alignItems: "center", gap: 10 },
  countItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  conversationMeta: { fontSize: 12 },
  lastEvent: { fontSize: 13, textAlign: "right" },
});
