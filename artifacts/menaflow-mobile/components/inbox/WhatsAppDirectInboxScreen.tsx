import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import { useAuth } from "@clerk/expo";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { isLocalAuthDisabled } from "@/constants/auth";
import {
  POLL_ACTIVE_CONVERSATION_MS,
  POLL_LIST_MS,
} from "@/lib/poll-intervals";
import { CairoText as Text, CairoTextInput } from "@/components/CairoTypography";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { Skeleton } from "@/components/Skeleton";
import { WhatsAppDirectMedia } from "@/components/inbox/WhatsAppDirectMedia";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import { ActionButton, EmptyState, IconButton, Page, Panel } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { useWorkspace } from "@/context/WorkspaceContext";
import { formatArabicDate, formatArabicNumber } from "@/lib/formatting";
import {
  whatsAppAutoReplyLimitFailureMessage,
  whatsAppAutoReplyPausedMessage,
} from "@/lib/whatsapp-auto-reply-copy";
import {
  confirmWhatsAppDirectReplyNotSent,
  getWhatsAppDirectConversations,
  getWhatsAppDirectMessages,
  sendWhatsAppDirectReply,
  whatsappDirectConversationLabel,
  whatsappDirectMessagePlaceholder,
  type WhatsAppDirectMessage,
  type WhatsAppDirectMessageCursor,
} from "@/lib/whatsapp-direct-inbox-api";

function directConversationLabel(remoteJid: string): string {
  return remoteJid.endsWith("@lid")
    ? `معرّف ${remoteJid.replace(/@lid$/, "")}`
    : remoteJid.replace(/@s\.whatsapp\.net$/, "");
}

function AuthenticatedWhatsAppDirectInbox() {
  const { userId } = useAuth();
  return <WhatsAppDirectInboxContent userId={userId ?? null} />;
}

export default function WhatsAppDirectInboxScreen() {
  return isLocalAuthDisabled ? (
    <WhatsAppDirectInboxContent userId={null} />
  ) : (
    <AuthenticatedWhatsAppDirectInbox />
  );
}

function makeRequestId(): string {
  return `whatsapp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}

/**
 * Replies we deliberately did not send. They are recorded as `failed` in the
 * queue so nothing retries them, but nothing went wrong for the merchant, so
 * they are shown as information instead of an error.
 */
function suppressedAutoReplyMessage(
  message: WhatsAppDirectMessage,
): string | null {
  if (
    message.direction !== "inbound" ||
    message.autoReplyStatus !== "failed"
  ) {
    return null;
  }
  if (message.autoReplyErrorCode === "SUPERSEDED_BY_NEWER_MESSAGE") {
    return "لم يُرسل هذا الرد لأن رسالة أحدث وصلت من العميل، ويجري الرد عليها.";
  }
  if (message.autoReplyErrorCode === "AUTO_REPLY_LOOP_GUARD") {
    return "أوقفنا الرد الآلي في هذه المحادثة مؤقتًا لتجاوزها حد الردود التلقائية في الساعة الأخيرة. يمكنك الرد يدويًا.";
  }
  if (message.autoReplyErrorCode === "AUTO_REPLY_WINDOW_EXPIRED") {
    return "لم يُرسل الرد الآلي لأن الرسالة أقدم من المدة المسموحة للرد التلقائي. يمكنك الرد يدويًا.";
  }
  if (message.autoReplyErrorCode === "AUTO_REPLY_DISABLED") {
    return "الرد الآلي غير مفعّل لهذه الرسالة. يمكنك الرد يدويًا.";
  }
  return null;
}

function sendFailureMessage(message: WhatsAppDirectMessage): string | null {
  if (
    message.direction === "inbound" &&
    message.autoReplyStatus === "failed"
  ) {
    if (suppressedAutoReplyMessage(message)) return null;
    // Rows stored before the queue could postpone a limited reply are terminal;
    // the advice for them is a manual reply, not "wait for the quota".
    const limitFailure = whatsAppAutoReplyLimitFailureMessage(
      message.autoReplyErrorCode,
    );
    if (limitFailure) return limitFailure;
    return "تعذّر إرسال الرد الآلي. يمكنك الرد يدويًا أو مراجعة إعداداته.";
  }
  if (message.direction === "outbound" && message.status === "failed") {
    return message.errorCode === "MANUAL_CONFIRMED_NOT_SENT"
      ? "تأكد أن الرد اليدوي لم يصل إلى العميل. يمكنك إعادة المحاولة."
      : "تعذّر إرسال الرد اليدوي. تحقق من اتصال واتساب ثم أعد المحاولة.";
  }
  return null;
}

function WhatsAppDirectInboxContent({ userId }: { userId: string | null }) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const { remoteJid: routeRemoteJid } = useLocalSearchParams<{
    remoteJid?: string | string[];
  }>();
  const initialRemoteJid = Array.isArray(routeRemoteJid)
    ? routeRemoteJid[0]
    : routeRemoteJid;
  const [selectedRemoteJid, setSelectedRemoteJid] = useState<string | null>(
    initialRemoteJid ?? null,
  );
  const [draft, setDraft] = useState("");
  const [requestId, setRequestId] = useState<string | null>(null);
  useEffect(() => {
    setSelectedRemoteJid(initialRemoteJid ?? null);
    setDraft("");
    setRequestId(null);
  }, [initialRemoteJid, activeWorkspaceId]);
  const inboxKey = [
    "whatsapp-direct-inbox",
    userId ?? "local",
    activeWorkspaceId,
  ] as const;
  const conversations = useQuery({
    queryKey: inboxKey,
    queryFn: getWhatsAppDirectConversations,
    enabled: scopeReady && (isLocalAuthDisabled || Boolean(userId)),
    refetchInterval: POLL_LIST_MS,
    refetchOnWindowFocus: true,
    meta: { suppressGlobalServerError: true },
  });
  const messagesKey = [
    "whatsapp-direct-messages",
    userId ?? "local",
    activeWorkspaceId,
    selectedRemoteJid,
  ] as const;
  const messages = useInfiniteQuery({
    queryKey: messagesKey,
    initialPageParam: undefined as WhatsAppDirectMessageCursor | undefined,
    queryFn: ({ pageParam }) =>
      getWhatsAppDirectMessages(selectedRemoteJid!, pageParam),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: Boolean(
      scopeReady && selectedRemoteJid && (isLocalAuthDisabled || userId),
    ),
    refetchInterval: POLL_ACTIVE_CONVERSATION_MS,
    refetchOnWindowFocus: true,
    meta: { suppressGlobalServerError: true },
  });
  const reply = useMutation({
    meta: { suppressGlobalServerError: true },
    mutationFn: sendWhatsAppDirectReply,
    onSuccess: async () => {
      setDraft("");
      setRequestId(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: inboxKey }),
        queryClient.invalidateQueries({ queryKey: messagesKey }),
      ]);
    },
    onError: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: inboxKey }),
        queryClient.invalidateQueries({ queryKey: messagesKey }),
      ]);
    },
  });
  const confirmNotSent = useMutation({
    meta: { suppressGlobalServerError: true },
    mutationFn: confirmWhatsAppDirectReplyNotSent,
    onSuccess: async () => {
      setRequestId(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: inboxKey }),
        queryClient.invalidateQueries({ queryKey: messagesKey }),
      ]);
    },
  });
  const selectedConversation = conversations.data?.conversations.find(
    (conversation) => conversation.remoteJid === selectedRemoteJid,
  );
  const orderedMessages = messages.data
    ? [...messages.data.pages].reverse().flatMap((page) => page.messages)
    : [];
  const canReply = selectedRemoteJid?.endsWith("@s.whatsapp.net") ?? false;
  const hasUnknownSend = orderedMessages.some(
    (message) =>
      message.status === "unknown" || message.autoReplyStatus === "unknown",
  );
  const hasPendingAutoReply = orderedMessages.some(
    (message) =>
      message.direction === "inbound" &&
      ["queued", "processing", "sending"].includes(
        message.autoReplyStatus ?? "",
      ),
  );

  const sendReply = () => {
    if (
      !selectedRemoteJid ||
      !canReply ||
      !draft.trim() ||
      reply.isPending ||
      hasUnknownSend ||
      hasPendingAutoReply
    ) return;
    const clientRequestId = requestId ?? makeRequestId();
    setRequestId(clientRequestId);
    reply.mutate({
      remoteJid: selectedRemoteJid,
      text: draft.trim(),
      clientRequestId,
    });
  };

  if (!selectedRemoteJid) {
    return (
      <Redirect
        href={{ pathname: "/(tabs)/inbox", params: { platform: "whatsapp" } }}
      />
    );
  }

  return (
    <Page scroll={false} bottomPadding={84}>
      <View style={[styles.chatHeader, { borderColor: colors.border }]}>
        <View style={styles.conversationHeading}>
          <IconButton
            icon="chevron-right"
            label="العودة إلى قائمة المحادثات"
            color={colors.primary}
            onPress={() => {
              if (router.canGoBack()) {
                router.back();
                return;
              }
              router.replace({
                pathname: "/(tabs)/inbox",
                params: { platform: "whatsapp" },
              });
            }}
          />
          <View style={[styles.avatar, { backgroundColor: colors.accent }]}>
            <Icon name="whatsapp" size={18} color={colors.primary} />
          </View>
          <View style={styles.conversationCopy}>
            <Text style={{ color: colors.foreground, fontWeight: "800" }}>
              {selectedConversation
                ? whatsappDirectConversationLabel(selectedConversation)
                : directConversationLabel(selectedRemoteJid)}
            </Text>
            <Text numberOfLines={1} style={{ color: colors.mutedForeground, fontSize: 12 }}>
              تنتهي صلاحية الرسائل بعد {formatArabicNumber(90)} يومًا.
            </Text>
          </View>
          <IconButton
            icon="shopping-bag"
            label="إنشاء طلب لهذا العميل"
            color={colors.primary}
            onPress={() => {
              const label = selectedConversation
                ? whatsappDirectConversationLabel(selectedConversation)
                : directConversationLabel(selectedRemoteJid);
              const phone = selectedRemoteJid.endsWith("@s.whatsapp.net")
                ? selectedRemoteJid.replace(/@s\.whatsapp\.net$/, "")
                : "";
              router.push({
                pathname: "/(tabs)/more/orders",
                params: {
                  customerName: label,
                  ...(phone ? { customerPhone: phone } : {}),
                },
              });
            }}
          />
          <IconButton
            icon="settings"
            label="إعدادات الرد الآلي"
            color={colors.primary}
            onPress={() =>
              router.push({
                pathname: "/inbox/reply-settings",
                params: { channel: "whatsapp" },
              })
            }
          />
        </View>
      </View>
      {/*
       * The page does not scroll (`scroll={false}`), so nothing was moving the
       * reply box out of the keyboard's way: on iOS the composer and its send
       * button sat underneath it while typing. The wrapper lifts the dock by the
       * keyboard height on iOS and stays inert on Android, where the window
       * already resizes and a second offset would double it.
       */}
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.chatBody}
      >
      <ScrollView
        style={styles.chatScroll}
        contentContainerStyle={styles.chatMessages}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={messages.isRefetching}
            onRefresh={() => void messages.refetch()}
            tintColor={colors.primary}
          />
        }
      >
        {messages.isError ? (
          <View style={styles.loadError}>
            <Text accessibilityRole="alert" style={{ color: colors.destructive }}>
              {formatUserErrorMessage(messages.error, "تعذر تحميل المحادثة.")}
            </Text>
            <ActionButton
              label={messages.isFetching ? "جارٍ التحقق..." : "إعادة المحاولة"}
              icon={messages.isFetching ? "clock" : "refresh-cw"}
              secondary
              compact
              disabled={messages.isFetching}
              onPress={() => void messages.refetch()}
            />
          </View>
        ) : null}
        {(!scopeReady || messages.isPending) && orderedMessages.length === 0 ? (
          <View
            accessible
            accessibilityLabel="جارٍ تحميل رسائل المحادثة"
            style={styles.messageList}
          >
            {[0, 1, 2].map((index) => (
              <Panel
                key={`message-skeleton-${index}`}
                style={[
                  styles.messageBubble,
                  {
                    alignSelf: index % 2 === 0 ? "flex-end" : "flex-start",
                    borderColor: colors.border,
                  },
                ]}
              >
                <View style={styles.messageHeader}>
                  <Skeleton width={64} height={9} radius={5} />
                  <Skeleton width={88} height={9} radius={5} />
                </View>
                <Skeleton width="100%" height={10} radius={5} />
                <Skeleton width="64%" height={10} radius={5} />
              </Panel>
            ))}
          </View>
        ) : orderedMessages.length > 0 ? (
          <View style={styles.messageList}>
            {messages.hasNextPage ? (
              <ActionButton
                label={
                  messages.isFetchingNextPage
                    ? "جارٍ تحميل الرسائل الأقدم..."
                    : "تحميل رسائل أقدم"
                }
                icon={messages.isFetchingNextPage ? "clock" : "chevron-up"}
                secondary
                compact
                disabled={messages.isFetchingNextPage}
                onPress={() => void messages.fetchNextPage()}
              />
            ) : null}
            {orderedMessages.map((message) => (
              <DirectMessageBubble
                key={message.id}
                message={message}
                onConfirmNotSent={() => confirmNotSent.mutate(message.id)}
                onUseSuggestion={(text) => setDraft(text)}
                confirming={
                  confirmNotSent.isPending &&
                  confirmNotSent.variables === message.id
                }
              />
            ))}
          </View>
        ) : messages.isError ? null : (
          <EmptyState
            icon="whatsapp"
            title="لا توجد رسائل محفوظة"
            body="ستظهر هنا الرسائل الواردة بعد وصولها إلى الحساب المرتبط."
          />
        )}
      </ScrollView>
      <View style={[styles.chatDock, { borderTopColor: colors.border }]}>
        {reply.error ? (
          <Text accessibilityRole="alert" style={{ color: colors.destructive }}>
            {formatUserErrorMessage(reply.error, "تعذر إرسال الرد.")}
          </Text>
        ) : null}
        {confirmNotSent.error ? (
          <Text accessibilityRole="alert" style={{ color: colors.destructive }}>
            {formatUserErrorMessage(
              confirmNotSent.error,
              "تعذر تحديث حالة الإرسال.",
            )}
          </Text>
        ) : null}
        {hasUnknownSend ? (
          <Text accessibilityRole="alert" style={{ color: colors.warning }}>
            تحقق من واتساب قبل إرسال رد جديد؛ توجد محاولة لم تتأكد نتيجتها.
          </Text>
        ) : null}
        {hasPendingAutoReply ? (
          <Text style={{ color: colors.mutedForeground, textAlign: "right" }}>
            جارٍ تجهيز الرد الآلي أو إرساله؛ انتظر تحديث الحالة قبل الرد اليدوي.
          </Text>
        ) : null}
        {canReply ? (
          <View style={styles.composer}>
            <CairoTextInput
              accessibilityLabel="اكتب ردًا خاصًا على واتساب"
              value={draft}
              onChangeText={(text) => {
                setDraft(text.slice(0, 2000));
                setRequestId(null);
              }}
              editable={!hasUnknownSend && !hasPendingAutoReply && !reply.isPending}
              maxLength={2000}
              multiline
              textAlign="right"
              placeholder="اكتب ردًا خاصًا..."
              placeholderTextColor={colors.mutedForeground}
              style={[
                styles.input,
                {
                  color: colors.foreground,
                  borderColor: colors.controlBorder,
                  backgroundColor: colors.background,
                },
              ]}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إرسال رد واتساب"
              accessibilityState={{
                disabled:
                  !draft.trim() ||
                  reply.isPending ||
                  hasUnknownSend ||
                  hasPendingAutoReply,
                busy: reply.isPending,
              }}
              disabled={
                !draft.trim() ||
                reply.isPending ||
                hasUnknownSend ||
                hasPendingAutoReply
              }
              onPress={sendReply}
              style={({ pressed }) => [
                styles.sendButton,
                {
                  backgroundColor: colors.primary,
                  opacity:
                    !draft.trim() || reply.isPending || hasUnknownSend || hasPendingAutoReply
                      ? 0.45
                      : pressed
                        ? 0.78
                        : 1,
                },
              ]}
            >
              {reply.isPending ? (
                <ActivityIndicator size="small" color={colors.primaryForeground} />
              ) : (
                <Icon name="send" size={17} color={colors.primaryForeground} />
              )}
            </Pressable>
          </View>
        ) : (
          <Text accessibilityRole="alert" style={{ color: colors.warning, textAlign: "right" }}>
            وصلت هذه المحادثة بمعرّف خاص من واتساب دون رقم هاتف متاح؛ يمكنك قراءة الرسائل هنا لكن لا يمكن إرسال رد مباشر منها.
          </Text>
        )}
      </View>
      </KeyboardAvoidingView>
    </Page>
  );
}

function DirectMessageBubble({
  message,
  onConfirmNotSent,
  confirming,
  onUseSuggestion,
}: {
  message: WhatsAppDirectMessage;
  onConfirmNotSent: () => void;
  confirming: boolean;
  onUseSuggestion?: (text: string) => void;
}) {
  const colors = useColors();
  const isSuggestion =
    message.direction === "outbound" &&
    message.status === "failed" &&
    message.errorCode === "AUTO_REPLY_FACTS_UNVERIFIED";
  const isBusiness = message.direction === "outbound";
  const isUnknown =
    message.status === "unknown" || message.autoReplyStatus === "unknown";
  const failureMessage = isSuggestion ? null : sendFailureMessage(message);
  const suppressedMessage = suppressedAutoReplyMessage(message);
  const pausedReplyMessage = whatsAppAutoReplyPausedMessage(
    message.autoReplyErrorCode,
  );
  const messageTypeLabel = whatsappDirectMessagePlaceholder(message.messageType);
  return (
    <Panel
      accessibilityLabel={isBusiness ? "رد مُرسل من النشاط" : "رسالة واردة من العميل"}
      style={[
        styles.messageBubble,
        {
          alignSelf: isBusiness ? "flex-start" : "flex-end",
          backgroundColor: isBusiness ? colors.accent : colors.card,
          borderColor: colors.border,
        },
      ]}
    >
      <View style={styles.messageHeader}>
        <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>
          {formatArabicDate(message.occurredAt, { dateStyle: "short" }) ?? ""}
        </Text>
        <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>
          {formatArabicDate(message.occurredAt, { timeStyle: "short" }) ?? ""}
        </Text>
      </View>
      {message.text || (message.attachments?.length ?? 0) === 0 ? (
        <Text
          selectable
          style={{ color: colors.foreground, textAlign: "right", lineHeight: 22 }}
        >
          {message.text || messageTypeLabel}
        </Text>
      ) : null}
      <WhatsAppDirectMedia attachments={message.attachments ?? []} />
      {message.text && message.messageType !== "text" ? (
        <Text style={{ color: colors.mutedForeground, textAlign: "right", fontSize: 12 }}>
          {messageTypeLabel}
        </Text>
      ) : null}
      {isSuggestion ? (
        <View style={styles.suggestionBlock}>
          <Text
            accessibilityRole="alert"
            style={{ color: colors.warning, textAlign: "right", fontSize: 12 }}
          >
            اقتراح رد آلي — لم يُرسل لعدم مطابقته الكتالوج
          </Text>
          <ActionButton
            label="استخدم هذا الاقتراح في الرد"
            icon="sparkles"
            onPress={() => onUseSuggestion?.(message.text ?? "")}
          />
        </View>
      ) : null}
      {isUnknown ? (
        <View style={styles.unknownBlock}>
          <Text accessibilityRole="alert" style={{ color: colors.warning, textAlign: "right" }}>
            نتيجة الإرسال غير مؤكدة. تحقق من المحادثة قبل محاولة أخرى.
          </Text>
          <ActionButton
            label={confirming ? "جارٍ التحديث..." : "تحققت، لم يصل الرد"}
            icon="check"
            disabled={confirming}
            onPress={onConfirmNotSent}
          />
        </View>
      ) : null}
      {message.direction === "inbound" &&
      ["queued", "processing", "sending"].includes(
        message.autoReplyStatus ?? "",
      ) ? (
        pausedReplyMessage ? (
          // Waiting on a limit, not on the worker: saying "preparing" here
          // would hide the one thing the merchant can act on.
          <Text style={{ color: colors.warning, textAlign: "right" }}>
            {pausedReplyMessage}
          </Text>
        ) : (
          <Text style={{ color: colors.mutedForeground, textAlign: "right" }}>
            {message.autoReplyStatus === "sending"
              ? "جارٍ إرسال الرد الآلي..."
              : "جارٍ إعداد الرد الآلي..."}
          </Text>
        )
      ) : null}
      {suppressedMessage ? (
        <Text style={{ color: colors.mutedForeground, textAlign: "right" }}>
          {suppressedMessage}
        </Text>
      ) : null}
      {failureMessage ? (
        <Text accessibilityRole="alert" style={{ color: colors.destructive, textAlign: "right" }}>
          {failureMessage}
        </Text>
      ) : null}
    </Panel>
  );
}

const styles = StyleSheet.create({
  loadError: { gap: 9 },
  chatHeader: { flexDirection: "row", alignItems: "center", gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 8 },
  chatBody: { flex: 1 },
  chatScroll: { flex: 1 },
  chatMessages: { gap: 10, paddingVertical: 10 },
  chatDock: { gap: 8, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8 },

  conversationHeading: { flexDirection: "row", alignItems: "center", gap: 10 },
  avatar: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  conversationCopy: { flex: 1, gap: 4 },
  messageList: { gap: 10 },
  messageBubble: { maxWidth: "80%", gap: 6, borderWidth: 1, borderRadius: 12, padding: 10 },
  messageHeader: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  suggestionBlock: { gap: 8 },
  unknownBlock: { gap: 8 },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 120,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    writingDirection: "rtl",
  },
  sendButton: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
});