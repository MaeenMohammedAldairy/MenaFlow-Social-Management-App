import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";
import { useLocalSearchParams, router } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@clerk/expo";
import { isLocalAuthDisabled } from "@/constants/auth";
import { POLL_ACTIVE_CONVERSATION_MS } from "@/lib/poll-intervals";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import {
  BrandHeader,
  EmptyState,
  ActionButton,
  Page,
  Panel,
} from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { useWorkspace } from "@/context/WorkspaceContext";
import { formatArabicDateTime, formatArabicNumber } from "@/lib/formatting";
import { apiErrorCode } from "@/lib/api-error-notice";
import { patchOlderMetaInboxPages } from "@/lib/inbox-helpers";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import { posthog } from "@/lib/posthog";
import {
  confirmMetaInboxReplyNotSent,
  dismissMetaAutoReplyDraft,
  getMetaInbox,
  retryMetaAutoReply,
  sendMetaInboxReply,
  type MetaInboxItem,
  type MetaInboxPlatform,
} from "@/lib/meta-inbox-api";
import { MetaInboxItemCard } from "@/components/inbox/MetaInboxItemCard";

function isMetaPlatform(value: string | undefined): value is MetaInboxPlatform {
  return value === "facebook" || value === "instagram";
}

export default function InboxConversationRoute() {
  return isLocalAuthDisabled ? (
    <InboxConversationContent userId={null} />
  ) : (
    <AuthenticatedInboxConversation />
  );
}

function AuthenticatedInboxConversation() {
  const { userId } = useAuth();
  return <InboxConversationContent userId={userId ?? null} />;
}

function InboxConversationContent({ userId }: { userId: string | null }) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const { conversationId: rawPersonId, platform: rawPlatform } =
    useLocalSearchParams<{
      conversationId?: string | string[];
      platform?: string | string[];
    }>();
  const personId = Array.isArray(rawPersonId) ? rawPersonId[0] : rawPersonId;
  const platformParam = Array.isArray(rawPlatform)
    ? rawPlatform[0]
    : rawPlatform;
  const platform = isMetaPlatform(platformParam) ? platformParam : null;
  const inboxListQueryKey = [
    "meta-inbox",
    userId ?? "local",
    activeWorkspaceId,
  ] as const;
  const queryKey = [
    "meta-inbox",
    userId ?? "local",
    activeWorkspaceId,
    personId,
    platform,
  ] as const;
  const [olderPages, setOlderPages] = useState<
    Awaited<ReturnType<typeof getMetaInbox>>[]
  >([]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const olderRequestGeneration = useRef(0);
  const inbox = useQuery({
    queryKey,
    queryFn: () =>
      getMetaInbox({
        personId,
        platform: platform ?? undefined,
      }),
    enabled: Boolean(
      scopeReady &&
      personId &&
      platform &&
      (isLocalAuthDisabled || Boolean(userId)),
    ),
    refetchInterval: POLL_ACTIVE_CONVERSATION_MS,
    refetchOnWindowFocus: true,
    meta: { suppressGlobalServerError: true },
  });
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  useEffect(() => {
    // Ignore an older-page request that resolves after the reader switches
    // workspace or conversation; otherwise its messages can leak into the new
    // thread and its loading state can remain stuck.
    olderRequestGeneration.current += 1;
    setOlderPages([]);
    setLoadingOlder(false);
    setOlderError(null);
    setActionError(null);
  }, [activeWorkspaceId, personId, platform]);

  const reply = useMutation({
    meta: { suppressGlobalServerError: true },
    mutationFn: ({ item, text }: { item: MetaInboxItem; text: string }) =>
      sendMetaInboxReply(item.id, text),
    onSuccess: (result, variables) => {
      posthog?.capture("inbox_reply_sent", {
        platform: variables.item.platform,
        reply_length: variables.text.length,
      });
      setDrafts((current) => ({ ...current, [variables.item.id]: "" }));
      setActionError(null);
      setOlderPages((current) =>
        patchOlderMetaInboxPages(current, variables.item.id, {
          replyText: result.replyText ?? variables.text,
          repliedAt: result.repliedAt ?? new Date().toISOString(),
          replyStatus: null,
        }),
      );
    },
    onError: (error, variables) => {
      setActionError(formatUserErrorMessage(error, "تعذر إرسال الرد."));
      if (apiErrorCode(error) === "META_SEND_RESULT_UNKNOWN") {
        setOlderPages((current) =>
          patchOlderMetaInboxPages(current, variables.item.id, {
            replyStatus: "unknown",
            autoReplyStatus: "unknown",
            autoReplyErrorCode: "MANUAL_SEND_RESULT_UNKNOWN",
          }),
        );
      }
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: inboxListQueryKey }),
  });
  const confirmRetry = useMutation({
    meta: { suppressGlobalServerError: true },
    mutationFn: (item: MetaInboxItem) => confirmMetaInboxReplyNotSent(item.id),
    onSuccess: (_result, item) => {
      setActionError(null);
      setOlderPages((current) =>
        patchOlderMetaInboxPages(current, item.id, {
          replyStatus: null,
          autoReplyStatus:
            item.autoReplyStatus === "unknown"
              ? "failed"
              : item.autoReplyStatus,
        }),
      );
    },
    onError: (error) =>
      setActionError(
        formatUserErrorMessage(error, "تعذر تأكيد نتيجة محاولة الرد."),
      ),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: inboxListQueryKey }),
  });

  const dismissAutoReplyDraft = useMutation({
    mutationFn: (item: MetaInboxItem) => dismissMetaAutoReplyDraft(item.id),
    onSuccess: () => setActionError(null),
    onError: (error) =>
      setActionError(formatUserErrorMessage(error, "تعذر تجاهل الاقتراح.")),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: inboxListQueryKey }),
  });

  const retryAutoReply = useMutation({
    meta: { suppressGlobalServerError: true },
    mutationFn: (item: MetaInboxItem) => retryMetaAutoReply(item.id),
    onSuccess: (result, item) => {
      setActionError(null);
      setOlderPages((current) =>
        patchOlderMetaInboxPages(current, item.id, {
          autoReplyStatus:
            result.autoReplyStatus as MetaInboxItem["autoReplyStatus"],
          autoReplyErrorCode: null,
        }),
      );
    },
    onError: (error) =>
      setActionError(
        formatUserErrorMessage(error, "تعذر إعادة محاولة الرد الآلي."),
      ),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: inboxListQueryKey }),
  });

  const loadedItems = [
    ...(inbox.data?.items ?? []),
    ...olderPages.flatMap((page) => page.items),
  ].filter(
    (item, index, items) =>
      items.findIndex((candidate) => candidate.id === item.id) === index,
  );
  const items = loadedItems.sort((first, second) => {
    const byDate = Date.parse(second.occurredAt) - Date.parse(first.occurredAt);
    return byDate || second.id.localeCompare(first.id);
  });
  const lastPage = olderPages.at(-1);
  const hasMore = lastPage?.hasMore ?? inbox.data?.hasMore ?? false;
  const nextCursor = lastPage?.nextCursor ?? inbox.data?.nextCursor ?? null;
  const canLoadOlder = hasMore && Boolean(nextCursor);
  const loadOlder = async () => {
    if (!nextCursor || !personId || !platform || loadingOlder) return;
    const requestGeneration = olderRequestGeneration.current;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const page = await getMetaInbox({
        cursor: nextCursor,
        personId,
        platform,
      });
      if (olderRequestGeneration.current !== requestGeneration) return;
      const loadedIds = new Set(loadedItems.map((item) => item.id));
      const hasNewItems = page.items.some((item) => !loadedIds.has(item.id));
      setOlderPages((current) => [
        ...current,
        hasNewItems && page.hasMore && page.nextCursor
          ? page
          : { ...page, hasMore: false, nextCursor: null },
      ]);
    } catch (error) {
      if (olderRequestGeneration.current === requestGeneration)
        setOlderError(
          formatUserErrorMessage(error, "تعذر تحميل العناصر الأقدم."),
        );
    } finally {
      if (olderRequestGeneration.current === requestGeneration)
        setLoadingOlder(false);
    }
  };
  const refreshInbox = () => {
    olderRequestGeneration.current += 1;
    setLoadingOlder(false);
    setOlderPages([]);
    setOlderError(null);
    void inbox.refetch();
  };
  const title =
    items.find((item) => item.actorName)?.actorName || "اسم غير متاح";
  const platformLabel = platform === "facebook" ? "فيسبوك" : "إنستغرام";
  const latestItem = items[0];
  const messageCount = items.filter((item) => item.kind === "message").length;
  const commentCount = items.length - messageCount;

  return (
    <Page
      refreshControl={
        <RefreshControl
          refreshing={inbox.isRefetching}
          onRefresh={refreshInbox}
          tintColor={colors.primary}
        />
      }
      scrollEventThrottle={16}
      onScroll={(event) => {
        const { contentOffset, contentSize, layoutMeasurement } =
          event.nativeEvent;
        // Anything above the top means the reader has started moving the thread.
        if (contentOffset.y <= 0) return;
        if (olderError || layoutMeasurement.height <= 0) return;
        const distanceToEnd =
          contentSize.height - (contentOffset.y + layoutMeasurement.height);
        if (distanceToEnd > 240) return;
        void loadOlder();
      }}
    >
      <BrandHeader
        title={title}
        subtitle={
          platform
            ? `محادثة ${platformLabel} · الأحدث أولًا`
            : "تعذر تحديد المنصة لهذه المحادثة."
        }
        back={{ href: "/(tabs)/inbox", label: "العودة إلى صندوق الوارد" }}
      />

      {actionError ? (
        <Panel style={[styles.errorPanel, { borderColor: colors.destructive }]}>
          <Text
            accessibilityRole="alert"
            style={{ color: colors.destructive, textAlign: "right" }}
          >
            {actionError}
          </Text>
        </Panel>
      ) : null}

      {(!scopeReady || inbox.isPending) && personId && platform ? (
        <Text style={[styles.notice, { color: colors.mutedForeground }]}>
          جارٍ تحميل المحادثة...
        </Text>
      ) : !personId || !platform ? (
        <EmptyState
          icon="message-square"
          title="رابط المحادثة غير صالح"
          body="ارجع إلى صندوق الوارد وافتح المحادثة من القائمة."
        />
      ) : inbox.isError && items.length === 0 ? (
        <View style={styles.retryPanel}>
          <EmptyState
            icon="alert-circle"
            title="تعذر تحميل المحادثة"
            body={formatUserErrorMessage(
              inbox.error,
              "تحقق من اتصال الإنترنت ثم أعد المحاولة.",
            )}
          />
          <ActionButton
            label={inbox.isFetching ? "جارٍ التحقق..." : "إعادة المحاولة"}
            icon={inbox.isFetching ? "clock" : "refresh-cw"}
            disabled={inbox.isFetching}
            onPress={() => void inbox.refetch()}
          />
        </View>
      ) : items.length === 0 && !inbox.isPending ? (
        <EmptyState
          icon="message-square"
          title="لا توجد رسائل أو تعليقات"
          body="قد تكون المحادثة حُذفت أو لم تعد ضمن العناصر المحمّلة."
        />
      ) : (
        <View style={styles.thread}>
          {inbox.isError ? (
            <Panel style={styles.retryPanel}>
              <Text
                accessibilityRole="alert"
                style={{ color: colors.destructive, textAlign: "right" }}
              >
                تعذر تحديث المحادثة. ما تم تحميله ما زال ظاهرًا.
              </Text>
              <ActionButton
                label={inbox.isFetching ? "جارٍ التحقق..." : "إعادة المحاولة"}
                icon={inbox.isFetching ? "clock" : "refresh-cw"}
                disabled={inbox.isFetching}
                onPress={() => void inbox.refetch()}
              />
            </Panel>
          ) : null}
          <Panel style={styles.summary}>
            <View style={styles.summaryTop}>
              <View style={styles.summaryCopy}>
                <Text
                  style={[styles.summaryName, { color: colors.foreground }]}
                >
                  سجل المحادثة المحمّل
                </Text>
                <Text
                  style={[
                    styles.summaryMeta,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {platformLabel}
                  {latestItem
                    ? ` · آخر تفاعل ${formatArabicDateTime(latestItem.occurredAt) ?? "غير محدد"}`
                    : ""}
                </Text>
              </View>
              <Icon
                name="message-circle"
                size={21}
                color={
                  platform === "instagram" ? colors.instagram : colors.facebook
                }
              />
            </View>
            <View style={styles.counts}>
              <View
                style={[
                  styles.countBadge,
                  { backgroundColor: colors.secondary },
                ]}
              >
                <Icon name="message-circle" size={14} color={colors.primary} />
                <Text style={[styles.count, { color: colors.foreground }]}>
                  {formatArabicNumber(messageCount)} رسالة محمّلة
                </Text>
              </View>
              <View
                style={[
                  styles.countBadge,
                  { backgroundColor: colors.secondary },
                ]}
              >
                <Icon name="message-square" size={14} color={colors.primary} />
                <Text style={[styles.count, { color: colors.foreground }]}>
                  {formatArabicNumber(commentCount)} تعليق محمّل
                </Text>
              </View>
            </View>
          </Panel>

          {latestItem ? (
            <ActionButton
              label="إنشاء طلب من هذه المحادثة"
              icon="shopping-bag"
              onPress={() =>
                router.push({
                  pathname: "/(tabs)/more/orders",
                  params: {
                    sourceMetaInboxItemId: latestItem.id,
                    customerName: title,
                  },
                })
              }
            />
          ) : null}

          <View style={styles.timeline}>
            {items.map((item, index) => (
              <View
                key={`${item.platform}:${item.externalId}`}
                style={styles.timelineItem}
              >
                <View
                  style={[
                    styles.timelineMarker,
                    {
                      backgroundColor:
                        item.platform === "instagram"
                          ? colors.instagram
                          : colors.facebook,
                    },
                  ]}
                />
                <MetaInboxItemCard
                  item={item}
                  replyText={drafts[item.id] ?? ""}
                  onChangeReply={(text) =>
                    setDrafts((current) => ({ ...current, [item.id]: text }))
                  }
                  onReply={() => {
                    setActionError(null);
                    reply.mutate({ item, text: drafts[item.id]?.trim() ?? "" });
                  }}
                  onSendAutoReplyDraft={(text) => {
                    setActionError(null);
                    reply.mutate({ item, text });
                  }}
                  onDismissAutoReplyDraft={() => {
                    setActionError(null);
                    dismissAutoReplyDraft.mutate(item);
                  }}
                  dismissingAutoReplyDraft={
                    dismissAutoReplyDraft.isPending &&
                    dismissAutoReplyDraft.variables?.id === item.id
                  }
                  onConfirmUnknown={() => {
                    setActionError(null);
                    confirmRetry.mutate(item);
                  }}
                  onRetryAutoReply={() => {
                    setActionError(null);
                    retryAutoReply.mutate(item);
                  }}
                  retryingAutoReply={
                    retryAutoReply.isPending &&
                    retryAutoReply.variables?.id === item.id
                  }
                  sending={
                    reply.isPending && reply.variables?.item.id === item.id
                  }
                  confirmingUnknown={
                    confirmRetry.isPending &&
                    confirmRetry.variables?.id === item.id
                  }
                />
                {index < items.length - 1 ? (
                  <View
                    style={[
                      styles.timelineConnector,
                      { backgroundColor: colors.border },
                    ]}
                  />
                ) : null}
              </View>
            ))}
          </View>
          {olderError ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إعادة محاولة تحميل رسائل أقدم"
              accessibilityState={{
                disabled: loadingOlder,
                busy: loadingOlder,
              }}
              disabled={loadingOlder}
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
              accessibilityRole="status"
              accessibilityLiveRegion="polite"
              accessibilityLabel="جارٍ تحميل رسائل أقدم"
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
        </View>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  errorPanel: { borderWidth: 1 },
  retryPanel: { gap: 10, padding: 14 },
  notice: { textAlign: "center", paddingVertical: 16 },
  thread: { gap: 12 },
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
  summary: { gap: 10, padding: 14 },
  summaryTop: { flexDirection: "row", alignItems: "center", gap: 10 },
  summaryCopy: { flex: 1, gap: 3 },
  summaryName: { fontSize: 15, fontWeight: "700", textAlign: "right" },
  summaryMeta: { fontSize: 13, textAlign: "right" },
  counts: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  countBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 9,
    paddingHorizontal: 9,
    paddingVertical: 6,
  },
  count: { fontSize: 12, textAlign: "right", fontWeight: "700" },
  timeline: { gap: 0 },
  /*
   * The timeline rail is interleaved RTL content, so its gutter must be
   * logical: `paddingLeft`/`left` are physical, and under the app's forced RTL
   * they put the coloured dot and connector on the *end* side of the card, where
   * they overlapped nothing and read as a stray dot floating between cards.
   */
  timelineItem: { position: "relative", paddingStart: 12, paddingBottom: 14 },
  timelineMarker: {
    position: "absolute",
    start: 0,
    top: 17,
    width: 7,
    height: 7,
    borderRadius: 4,
    zIndex: 1,
  },
  timelineConnector: {
    position: "absolute",
    start: 3,
    top: 27,
    bottom: 0,
    width: 1,
  },
});
