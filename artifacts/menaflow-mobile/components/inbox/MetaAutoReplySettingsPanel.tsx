import { useEffect, useState } from "react";
import {
  getGetSocialConnectionsQueryKey,
  getSocialConnections,
} from "@workspace/api-client-react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { ActionButton, AppSwitch, Panel } from "@/components/Ui";
import {
  InboundDeliveryCard,
  type InboundDeliveryFact,
} from "@/components/inbox/InboundDeliveryCard";
import { describeMetaSubscriptionFailure } from "@/lib/meta-subscription-failure";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { formatArabicDateTime, formatArabicNumber } from "@/lib/formatting";
import {
  webhookAttemptFacts,
  webhookAttemptHeadline,
} from "@/lib/inbound-webhook-copy";
import { useColors } from "@/hooks/useColors";
import { useWorkspace } from "@/context/WorkspaceContext";
import { isLocalAuthDisabled } from "@/constants/auth";
import {
  activateMetaWebhookSubscriptions,
  getMetaAutoReplySettings,
  getMetaAutoReplyHistoricalPosts,
  queueMetaAutoReplyHistoricalComments,
  saveMetaAutoReplySettings,
  testMetaAutoReply,
  type MetaAutoReplySettings,
  type MetaInboxKind,
  type MetaInboxPlatform,
} from "@/lib/meta-inbox-api";

const initialSettings: MetaAutoReplySettings = {
  enabled: false,
  facebookMessagesEnabled: false,
  facebookCommentsEnabled: false,
  instagramMessagesEnabled: false,
  instagramCommentsEnabled: false,
  language: "ar",
  tone: "friendly_professional",
  instructions: "",
};

const platforms: Array<{
  key: MetaInboxPlatform;
  label: string;
  messagesKey: "facebookMessagesEnabled" | "instagramMessagesEnabled";
  commentsKey: "facebookCommentsEnabled" | "instagramCommentsEnabled";
}> = [
  {
    key: "facebook",
    label: "فيسبوك",
    messagesKey: "facebookMessagesEnabled",
    commentsKey: "facebookCommentsEnabled",
  },
  {
    key: "instagram",
    label: "إنستغرام",
    messagesKey: "instagramMessagesEnabled",
    commentsKey: "instagramCommentsEnabled",
  },
];

function readinessMessage(
  readiness: {
    connected: boolean;
    tokenReady: boolean;
    messagesSubscriptionReady: boolean;
    commentsSubscriptionReady: boolean;
    aiConfigured: boolean;
    missingPermissions: string[];
  },
  kind: "message" | "comment",
): string | null {
  if (!readiness.connected) return "اربط حساب المنصة أولًا.";
  if (!readiness.tokenReady) {
    return "تحقق من صلاحيات الحساب أو أعد ربطه من صفحة المصادر.";
  }
  if (
    kind === "message"
      ? !readiness.messagesSubscriptionReady
      : !readiness.commentsSubscriptionReady
  ) {
    return "فعّل اشتراك استقبال التفاعلات لهذا الحساب من صندوق الوارد.";
  }
  if (!readiness.aiConfigured) {
    return "خدمة الذكاء الاصطناعي غير مهيأة على الخادم حالياً. تواصل مع الدعم الفني لإكمال تفعيلها.";
  }
  const required =
    kind === "message"
      ? readiness.missingPermissions.find((permission) =>
          ["pages_messaging", "instagram_manage_messages"].includes(permission),
        )
      : readiness.missingPermissions.find((permission) =>
          ["pages_manage_engagement", "instagram_manage_comments"].includes(
            permission,
          ),
        );
  if (required) return `الصلاحية ${required} غير ممنوحة للحساب.`;
  return null;
}

export function MetaAutoReplySettingsPanel({
  userId,
  platform,
}: {
  userId: string | null;
  /** Each card owns a single Meta platform, so the editor is scoped to it. */
  platform: MetaInboxPlatform;
}) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const queryKey = [
    "meta-auto-reply-settings",
    userId ?? "local",
    activeWorkspaceId,
  ] as const;
  const query = useQuery({
    queryKey,
    queryFn: getMetaAutoReplySettings,
    enabled: scopeReady && (isLocalAuthDisabled || Boolean(userId)),
    retry: false,
    meta: { suppressGlobalServerError: true },
  });
  const [settings, setSettings] =
    useState<MetaAutoReplySettings>(initialSettings);
  const [isHistoricalModalOpen, setIsHistoricalModalOpen] = useState(false);
  const [isHistoricalConfirmationOpen, setIsHistoricalConfirmationOpen] =
    useState(false);
  const historicalPlatform = platform;
  const [historicalSelectionMode, setHistoricalSelectionMode] = useState<
    "selected" | "all"
  >("selected");
  const [selectedHistoricalPostIds, setSelectedHistoricalPostIds] = useState<
    Set<string>
  >(new Set());
  const [error, setError] = useState("");
  const [testMessage, setTestMessage] = useState("");
  const testPlatform = platform;
  const [testKind, setTestKind] = useState<MetaInboxKind>("message");
  const [testReply, setTestReply] = useState("");
  const [testMatchedProduct, setTestMatchedProduct] = useState<string | null>(
    null,
  );
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState("");
  const [historicalQueueMessage, setHistoricalQueueMessage] = useState("");
  const [subscriptionNote, setSubscriptionNote] = useState("");
  const historicalQueryKey = [
    "meta-auto-reply-historical-comments",
    userId ?? "local",
    activeWorkspaceId,
  ] as const;
  const historicalPosts = useQuery({
    queryKey: historicalQueryKey,
    queryFn: getMetaAutoReplyHistoricalPosts,
    enabled: scopeReady && isHistoricalModalOpen,
    retry: false,
    meta: { suppressGlobalServerError: true },
  });
  const connections = useQuery({
    queryKey: [
      ...getGetSocialConnectionsQueryKey(),
      userId ?? "local",
      activeWorkspaceId,
    ] as const,
    queryFn: getSocialConnections,
    enabled: scopeReady && isHistoricalModalOpen,
    retry: false,
    meta: { suppressGlobalServerError: true },
  });
  const hasSelectedChannel = platforms.some(
    ({ messagesKey, commentsKey }) =>
      settings[messagesKey] || settings[commentsKey],
  );
  const canSave =
    hasSelectedChannel ||
    Boolean(query.data?.settings.enabled && !settings.enabled);

  useEffect(() => {
    if (query.data) setSettings(query.data.settings);
  }, [query.data]);

  const save = useMutation({
    meta: { suppressGlobalServerError: true },
    mutationFn: saveMetaAutoReplySettings,
    onSuccess: async (saved) => {
      setSettings(saved);
      setError("");
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: (cause) => {
      if (query.data) setSettings(query.data.settings);
      setError(formatUserErrorMessage(cause, "تعذر حفظ إعدادات الرد الآلي."));
    },
  });
  const queueHistoricalComments = useMutation({
    meta: { suppressGlobalServerError: true },
    mutationFn: queueMetaAutoReplyHistoricalComments,
    onSuccess: async ({ queuedCount, batchCount }) => {
      setIsHistoricalModalOpen(false);
      setIsHistoricalConfirmationOpen(false);
      setSelectedHistoricalPostIds(new Set());
      setHistoricalQueueMessage(
        queuedCount
          ? `تمت إضافة ${formatArabicNumber(queuedCount)} تعليق إلى طابور الرد على ${formatArabicNumber(batchCount)} دفعة (20 تعليقًا كحد أقصى للدفعة). راجع حالة كل تعليق في صندوق الوارد.`
          : "لم تعد هناك تعليقات مؤهلة للرد.",
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: historicalQueryKey }),
        queryClient.invalidateQueries({
          queryKey: ["meta-inbox", userId ?? "local"],
        }),
      ]);
    },
    onError: (cause) => {
      setError(
        formatUserErrorMessage(cause, "تعذر جدولة الرد على التعليقات السابقة."),
      );
    },
  });

  /**
   * Meta subscriptions expire with the token or when the app leaves Development
   * mode, and nothing else in the UI shows that. Renewing them is the one action
   * a merchant can take without touching the Meta dashboard.
   */
  const renewSubscriptions = useMutation({
    meta: { suppressGlobalServerError: true },
    mutationFn: activateMetaWebhookSubscriptions,
    onSuccess: async () => {
      setError("");
      setSubscriptionNote(
        "تم تجديد اشتراك استقبال التفاعلات. أرسل رسالة تجريبية إلى الصفحة للتحقق من وصولها.",
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey }),
        queryClient.invalidateQueries({
          queryKey: ["meta-inbox", userId ?? "local"],
        }),
      ]);
    },
    onError: (cause) => {
      setSubscriptionNote("");
      setError(
        formatUserErrorMessage(cause, "تعذر تجديد اشتراك استقبال التفاعلات."),
      );
    },
  });

  const attemptFormatters = {
    formatNumber: formatArabicNumber,
    formatDateTime: formatArabicDateTime,
  };
  const inbound = query.data?.inbound;
  const inboundSubscription = inbound?.subscriptions.find(
    (subscription) => subscription.platform === platform,
  );
  const platformInboxCount = inbound?.inboxCountByPlatform[platform] ?? 0;
  const inboundFacts: InboundDeliveryFact[] = inbound
    ? [
        {
          label: "آخر تفاعل وصل",
          value:
            formatArabicDateTime(inbound.lastInboxItemAt ?? null) ?? "لا شيء",
        },
        {
          label:
            platform === "facebook"
              ? "تفاعلات فيسبوك المستلمة"
              : "تفاعلات إنستغرام المستلمة",
          value: formatArabicNumber(platformInboxCount),
        },
        {
          label: "ردود أُنجزت",
          value: formatArabicNumber(inbound.autoReplyJobs.completed),
        },
        {
          label: "ردود في الانتظار",
          value: formatArabicNumber(inbound.autoReplyJobs.queued),
        },
        ...(inbound.autoReplyJobs.postponedByLimit > 0
          ? [
              {
                label: "منها مؤجَّلة بسبب حدّ",
                value: formatArabicNumber(
                  inbound.autoReplyJobs.postponedByLimit,
                ),
              },
            ]
          : []),
        {
          label: "ردود فشلت",
          value: formatArabicNumber(inbound.autoReplyJobs.failed),
        },
        {
          label: "اشتراك هذا الحساب",
          value: inboundSubscription?.subscribedAt
            ? `مفعّل (${inboundSubscription.subscribedFields.join("، ") || "بدون حقول"})`
            : "غير مفعّل",
        },
        {
          label: "رمز التحقق من الويب هوك",
          value: inbound.verifyTokenConfigured ? "مهيأ" : "غير مهيأ",
        },
        ...webhookAttemptFacts(inbound.webhookAttempts, attemptFormatters),
      ]
    : [];
  const inboundSummary = webhookAttemptHeadline(
    inbound?.webhookAttempts,
    attemptFormatters,
  );

  const update = (changes: Partial<MetaAutoReplySettings>) => {
    setSettings((current) => {
      const next = { ...current, ...changes };
      next.enabled = platforms.some(
        ({ messagesKey, commentsKey }) =>
          next[messagesKey] || next[commentsKey],
      );
      return next;
    });
    setError("");
  };

  const runTest = async () => {
    const message = testMessage.trim();
    if (!message) return;
    setTesting(true);
    setTestError("");
    setTestReply("");
    setTestMatchedProduct(null);
    try {
      const res = await testMetaAutoReply({
        message,
        settings,
        platform: testPlatform,
        kind: testKind,
      });
      setTestReply(res.reply);
      setTestMatchedProduct(res.matchedProduct ?? null);
    } catch (err) {
      setTestError(
        formatUserErrorMessage(err, "تعذر إجراء اختبار الرد الآلي."),
      );
    } finally {
      setTesting(false);
    }
  };

  const historicalPlatformData =
    historicalPosts.data?.platforms[historicalPlatform];
  const allEligibleHistoricalPosts =
    historicalPlatformData?.posts.filter(
      (post) => post.eligibleCommentCount > 0,
    ) ?? [];
  const selectedHistoricalPosts =
    historicalSelectionMode === "all"
      ? allEligibleHistoricalPosts
      : (historicalPlatformData?.posts.filter((post) =>
          selectedHistoricalPostIds.has(post.id),
        ) ?? []);
  const selectedHistoricalCommentCount = selectedHistoricalPosts.reduce(
    (total, post) => total + post.eligibleCommentCount,
    0,
  );
  const historicalBatchCount = Math.ceil(selectedHistoricalCommentCount / 20);
  const toggleHistoricalPost = (postId: string) => {
    const post = historicalPlatformData?.posts.find(
      (candidate) => candidate.id === postId,
    );
    if (!post) return;
    setSelectedHistoricalPostIds((current) => {
      const next = new Set(current);
      if (next.has(postId)) {
        next.delete(postId);
      } else {
        const selectedCount = (historicalPlatformData?.posts ?? [])
          .filter((candidate) => next.has(candidate.id))
          .reduce(
            (total, selectedPost) => total + selectedPost.eligibleCommentCount,
            0,
          );
        if (selectedCount + post.eligibleCommentCount > 20) return current;
        next.add(postId);
      }
      return next;
    });
  };
  const selectAvailableHistoricalPosts = () => {
    const next = new Set<string>();
    let remaining = 20;
    for (const post of historicalPlatformData?.posts ?? []) {
      if (
        post.eligibleCommentCount <= 0 ||
        post.eligibleCommentCount > remaining
      ) {
        continue;
      }
      next.add(post.id);
      remaining -= post.eligibleCommentCount;
    }
    setSelectedHistoricalPostIds(next);
  };
  const confirmHistoricalQueue = () => {
    if (
      !historicalPlatformData?.ready ||
      (historicalSelectionMode === "all"
        ? !allEligibleHistoricalPosts.length
        : !selectedHistoricalPostIds.size) ||
      queueHistoricalComments.isPending
    ) {
      return;
    }
    setError("");
    setIsHistoricalConfirmationOpen(true);
  };

  return (
    <>
      <Panel style={styles.panel}>
        <View style={styles.editorBody}>
          <Text style={[styles.body, { color: colors.mutedForeground }]}>
            اختر أنواع الردود التي تريد تفعيلها على هذه القناة. تُحفظ الاختيارات
            عند الضغط على «حفظ»، وإيقاف جميعها يوقف الرد الآلي.
          </Text>

          {query.isError ? (
            <Text style={[styles.body, { color: colors.destructive }]}>
              {formatUserErrorMessage(
                query.error,
                "تعذر تحميل إعدادات الرد الآلي.",
              )}
            </Text>
          ) : null}

          {query.data ? (
            <>
              {platforms
                .filter((candidate) => candidate.key === platform)
                .map((candidate) => {
                  const readiness = query.data.readiness[candidate.key];
                  const messageBlock = readinessMessage(readiness, "message");
                  const commentBlock = readinessMessage(readiness, "comment");
                  const canQuickEnableMessages =
                    !messageBlock && !settings[candidate.messagesKey];
                  const canQuickEnableComments =
                    !commentBlock && !settings[candidate.commentsKey];
                  const canQuickEnableAny =
                    canQuickEnableMessages || canQuickEnableComments;
                  return (
                    <View
                      key={candidate.key}
                      style={[
                        styles.platform,
                        {
                          borderColor: colors.border,
                          backgroundColor: colors.background,
                        },
                      ]}
                    >
                      {canQuickEnableAny ? (
                        <ActionButton
                          label={
                            save.isPending
                              ? "جارٍ التفعيل والحفظ…"
                              : "تفعيل وحفظ الرد الآلي الجاهز بنقرة واحدة"
                          }
                          icon="zap"
                          compact
                          disabled={save.isPending}
                          onPress={() => {
                            const next: MetaAutoReplySettings = {
                              ...settings,
                              enabled: true,
                              ...(canQuickEnableMessages
                                ? { [candidate.messagesKey]: true }
                                : {}),
                              ...(canQuickEnableComments
                                ? { [candidate.commentsKey]: true }
                                : {}),
                            };
                            setSettings(next);
                            save.mutate(next);
                          }}
                        />
                      ) : null}
                      <SettingSwitch
                        label="الرد تلقائيًا على الرسائل الخاصة"
                        enabled={settings[candidate.messagesKey]}
                        busy={save.isPending}
                        disabled={
                          !settings[candidate.messagesKey] &&
                          Boolean(messageBlock)
                        }
                        reason={messageBlock}
                        onChange={(value) =>
                          update({ [candidate.messagesKey]: value })
                        }
                      />
                      <SettingSwitch
                        label="الرد علنًا على التعليقات"
                        enabled={settings[candidate.commentsKey]}
                        busy={save.isPending}
                        disabled={
                          !settings[candidate.commentsKey] &&
                          Boolean(commentBlock)
                        }
                        reason={commentBlock}
                        onChange={(value) =>
                          update({ [candidate.commentsKey]: value })
                        }
                      />
                    </View>
                  );
                })}

              {inbound ? (
                <InboundDeliveryCard
                  title={
                    platform === "facebook"
                      ? "استقبال تفاعلات فيسبوك"
                      : "استقبال تفاعلات إنستغرام"
                  }
                  delivered={inbound.deliveryConfirmed}
                  summary={inboundSummary}
                  facts={inboundFacts}
                  issues={inbound.issues}
                  action={{
                    label: "تجديد اشتراك استقبال التفاعلات",
                    icon: "refresh-cw",
                    busy: renewSubscriptions.isPending,
                    onPress: () => renewSubscriptions.mutate(),
                    result: subscriptionNote,
                    error:
                      inboundSubscription?.lastErrorCode && !subscriptionNote
                        ? describeMetaSubscriptionFailure(
                            inboundSubscription.lastErrorCode,
                          )
                        : null,
                  }}
                />
              ) : null}

              <View style={styles.field}>
                <Text style={[styles.label, { color: colors.foreground }]}>
                  معلومات النشاط والمنتجات
                </Text>
                <Text
                  style={[styles.bodySmall, { color: colors.mutedForeground }]}
                >
                  أضف معلومات مؤكدة فقط، مثل أسماء المنتجات وأسعارها وتوفرها
                  وسياسة التوصيل وبيانات التواصل. لن يخمّن الرد الآلي المعلومات
                  غير المذكورة.
                </Text>
                <CairoTextInput
                  accessibilityLabel="معلومات النشاط والمنتجات"
                  value={settings.instructions}
                  onChangeText={(instructions) => update({ instructions })}
                  placeholder="مثال: ساعات رجالية متوفرة، السعر 150 ريال. التوصيل خلال يومين..."
                  placeholderTextColor={colors.mutedForeground}
                  maxLength={2000}
                  multiline
                  textAlign="right"
                  textAlignVertical="top"
                  editable={!save.isPending}
                  style={[
                    styles.instructionsInput,
                    {
                      color: colors.foreground,
                      backgroundColor: colors.background,
                      borderColor: colors.controlBorder,
                    },
                  ]}
                />
                <Text
                  style={[styles.bodySmall, { color: colors.mutedForeground }]}
                >
                  {formatArabicNumber(settings.instructions.length)} /{" "}
                  {formatArabicNumber(2000)} حرف
                </Text>
              </View>

              <View style={styles.field}>
                <Text style={[styles.label, { color: colors.foreground }]}>
                  لغة الرد
                </Text>
                <View style={styles.choiceRow}>
                  {[
                    { value: "ar" as const, label: "العربية" },
                    {
                      value: "match_customer" as const,
                      label: "لغة العميل",
                    },
                  ].map((option) => {
                    const selected = settings.language === option.value;
                    return (
                      <Pressable
                        key={option.value}
                        accessibilityRole="button"
                        accessibilityLabel={option.label}
                        accessibilityState={{ selected }}
                        onPress={() => update({ language: option.value })}
                        style={[
                          styles.choice,
                          {
                            backgroundColor: selected
                              ? colors.primary
                              : colors.background,
                            borderColor: selected
                              ? colors.primary
                              : colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: selected
                              ? colors.primaryForeground
                              : colors.foreground,
                            fontSize: 13,
                            fontWeight: "700",
                          }}
                        >
                          {option.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View
                style={[
                  styles.testSimulatorBlock,
                  {
                    // secondary, not muted: the block's mutedForeground hint
                    // text is 4.39:1 on muted in light mode (below AA 4.5).
                    backgroundColor: colors.secondary,
                    borderColor: colors.border,
                  },
                ]}
              >
                <View style={styles.testSimulatorHeader}>
                  <Icon name="zap" size={18} color={colors.primary} />
                  <Text
                    style={[
                      styles.testSimulatorTitle,
                      { color: colors.foreground },
                    ]}
                  >
                    تجربة الرد الذكي المباشر (Simulator)
                  </Text>
                </View>
                <Text
                  style={[styles.bodySmall, { color: colors.mutedForeground }]}
                >
                  أدخل رسالة أو استفسار عميل لاختبار أسلوب الرد والتعليمات
                  المعينة قبل الحفظ.
                </Text>

                <View style={styles.testTargetGroup}>
                  <Text
                    style={[styles.bodySmall, { color: colors.foreground }]}
                  >
                    نوع التفاعل للاختبار
                  </Text>
                  <View style={styles.choiceRow}>
                    {(
                      [
                        ["message", "رسالة خاصة"],
                        ["comment", "تعليق عام"],
                      ] as const
                    ).map(([kind, label]) => {
                      const selected = testKind === kind;
                      return (
                        <Pressable
                          key={kind}
                          accessibilityRole="radio"
                          accessibilityLabel={`اختبار ${label}`}
                          accessibilityState={{ checked: selected }}
                          onPress={() => {
                            setTestKind(kind);
                            setTestReply("");
                            setTestError("");
                          }}
                          style={[
                            styles.testTargetOption,
                            {
                              backgroundColor: selected
                                ? colors.primary
                                : colors.card,
                              borderColor: selected
                                ? colors.primary
                                : colors.border,
                            },
                          ]}
                        >
                          <Text
                            style={{
                              color: selected
                                ? colors.primaryForeground
                                : colors.foreground,
                              fontSize: 14,
                              fontWeight: "700",
                            }}
                          >
                            {label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <View style={styles.presetChipsRow}>
                  {[
                    {
                      label: "سعر وتوفر",
                      text: "كم سعر هذا المنتج وهل متوفر الآن؟",
                    },
                    {
                      label: "مواصفات وألوان",
                      text: "هل يتوفر منه ألوان أو مقاسات ثانية؟",
                    },
                    {
                      label: "طلب وشراء",
                      text: "أريد طلب حبة، كيف طريقة الدفع والتوصيل؟",
                    },
                    {
                      label: "أوقات وعنوان",
                      text: "أين موقعكم ومتى أوقات دوامكم؟",
                    },
                  ].map((preset) => (
                    <Text
                      key={preset.label}
                      accessibilityRole="button"
                      onPress={() => setTestMessage(preset.text)}
                      style={[
                        styles.presetChip,
                        {
                          backgroundColor: colors.card,
                          borderColor: colors.controlBorder,
                          color: colors.foreground,
                        },
                      ]}
                    >
                      {preset.label}
                    </Text>
                  ))}
                </View>

                <CairoTextInput
                  value={testMessage}
                  onChangeText={setTestMessage}
                  placeholder="مثال: مرحباً، كم سعر هذا المنتج وهل متوفر لديكم؟"
                  placeholderTextColor={colors.mutedForeground}
                  style={[
                    styles.testInput,
                    {
                      backgroundColor: colors.background,
                      color: colors.foreground,
                      borderColor: colors.controlBorder,
                    },
                  ]}
                  maxLength={1000}
                />

                <View style={{ alignItems: "flex-start" }}>
                  <ActionButton
                    label={
                      testing ? "جارٍ توليد الرد التجريبي..." : "اختبار الرد"
                    }
                    icon={testing ? "refresh-cw" : "send"}
                    disabled={testing || !testMessage.trim()}
                    onPress={runTest}
                  />
                </View>

                {testError ? (
                  <Text
                    accessibilityRole="alert"
                    style={[styles.bodySmall, { color: colors.destructive }]}
                  >
                    {testError}
                  </Text>
                ) : null}

                {testReply ? (
                  <View
                    style={[
                      styles.testReplyPreview,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <View style={styles.testReplyHeader}>
                      <Icon name="zap" size={16} color={colors.primary} />
                      <Text
                        style={[
                          styles.testReplyLabel,
                          { color: colors.primary },
                        ]}
                      >
                        الرد المقترح من المساعد الذكي:
                      </Text>
                      {testMatchedProduct ? (
                        <Text
                          style={[
                            styles.bodySmall,
                            {
                              color: colors.mutedForeground,
                              fontSize: 12,
                            },
                          ]}
                        >
                          (تمت مطابقة منتج: {testMatchedProduct})
                        </Text>
                      ) : null}
                    </View>
                    <Text
                      style={[
                        styles.body,
                        { color: colors.foreground, lineHeight: 22 },
                      ]}
                    >
                      {testReply}
                    </Text>
                  </View>
                ) : null}
              </View>

              {error ? (
                <Text
                  accessibilityRole="alert"
                  style={{ color: colors.destructive }}
                >
                  {error}
                </Text>
              ) : null}
            </>
          ) : null}
          <View style={styles.editorFooter}>
            <ActionButton
              label={save.isPending ? "جارٍ الحفظ..." : "حفظ إعدادات الرد الآلي"}
              icon={save.isPending ? "refresh-cw" : "save"}
              disabled={
                save.isPending || query.isPending || query.isError || !canSave
              }
              onPress={() => save.mutate(settings)}
            />
          </View>
        </View>
      </Panel>

      {historicalQueueMessage ? (
        <Text
          accessibilityRole="alert"
          style={[styles.body, { color: colors.primary }]}
        >
          {historicalQueueMessage}
        </Text>
      ) : null}

      <Panel style={styles.panel}>
        <Text style={[styles.bodySmall, { color: colors.mutedForeground }]}>
          يمكنك جدولة الرد على التعليقات السابقة المحفوظة في صندوق الوارد ضمن
          نافذة الرد المسموحة.
        </Text>
        <SettingSwitch
          label="الرد على التعليقات السابقة"
          enabled={isHistoricalModalOpen}
          busy={queueHistoricalComments.isPending}
          disabled={query.isPending || query.isError}
          reason="عند التفعيل، اختر المنشورات ثم أكد جدولة الردود."
          onChange={(enabled) => {
            if (!enabled) return;
            setError("");
            setHistoricalQueueMessage("");
            setSelectedHistoricalPostIds(new Set());
            setHistoricalSelectionMode("selected");
            setIsHistoricalModalOpen(true);
          }}
        />
      </Panel>

      <Modal
        visible={isHistoricalModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!queueHistoricalComments.isPending) {
            setIsHistoricalModalOpen(false);
            setError("");
          }
        }}
      >
        <View
          style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}
        >
          <View
            accessibilityViewIsModal
            style={[
              styles.dialog,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <View
              style={[styles.modalHeader, { borderBottomColor: colors.border }]}
            >
              <View style={styles.modalHeading}>
                <Text style={[styles.modalTitle, { color: colors.foreground }]}>
                  الرد على التعليقات السابقة
                </Text>
                <Text
                  style={[styles.bodySmall, { color: colors.mutedForeground }]}
                >
                  اختر منصة ومنشورات مرتبطة بمنتجات فعالة وموثقة.
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إغلاق اختيار المنشورات"
                disabled={queueHistoricalComments.isPending}
                onPress={() => {
                  setIsHistoricalModalOpen(false);
                  setError("");
                }}
                style={[
                  styles.closeButton,
                  { backgroundColor: colors.background },
                ]}
              >
                <Icon name="x" size={18} color={colors.foreground} />
              </Pressable>
            </View>

            <ScrollView
              style={styles.modalScroll}
              contentContainerStyle={styles.modalContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator
            >
              <Text style={[styles.bodySmall, { color: colors.destructive }]}>
                ستظهر التعليقات المحفوظة مسبقًا في صندوق الوارد فقط، والواقعة ضمن
                نافذة الرد الحالية (24 ساعة). لا يجلب هذا الإجراء تعليقات قديمة
                غير محفوظة.
              </Text>
              <View style={styles.choiceRow}>
                {(
                  [
                    ["selected", "منشورات محددة"],
                    ["all", "جميع التعليقات المؤهلة"],
                  ] as const
                ).map(([mode, label]) => {
                  const selected = historicalSelectionMode === mode;
                  return (
                    <Pressable
                      key={mode}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: selected }}
                      disabled={queueHistoricalComments.isPending}
                      onPress={() => {
                        setHistoricalSelectionMode(mode);
                        setError("");
                      }}
                      style={[
                        styles.historicalModeOption,
                        {
                          backgroundColor: selected
                            ? colors.primary
                            : colors.background,
                          borderColor: selected
                            ? colors.primary
                            : colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.platformChoiceLabel,
                          {
                            color: selected
                              ? colors.primaryForeground
                              : colors.foreground,
                          },
                        ]}
                      >
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text
                style={[styles.bodySmall, { color: colors.mutedForeground }]}
              >
                خيار جميع التعليقات يعالج كل تعليق مؤهل محفوظ في صندوق الوارد
                خلال آخر 24 ساعة، ويضيفها إلى الطابور على دفعات بحد أقصى 20
                تعليقًا لكل دفعة.
              </Text>
              {historicalPosts.isPending ? (
                <Text style={[styles.body, { color: colors.mutedForeground }]}>
                  جارٍ تحميل المنشورات والتعليقات المؤهلة...
                </Text>
              ) : null}
              {historicalPosts.isError ? (
                <Text
                  accessibilityRole="alert"
                  style={[styles.body, { color: colors.destructive }]}
                >
                  {formatUserErrorMessage(
                    historicalPosts.error,
                    "تعذر تحميل المنشورات المؤهلة.",
                  )}
                </Text>
              ) : null}
              {historicalPlatformData?.reason ? (
                <Text style={[styles.bodySmall, { color: colors.warning }]}>
                  {historicalPlatformData.reason}
                </Text>
              ) : null}
              {historicalSelectionMode === "selected" &&
              selectedHistoricalCommentCount > 20 ? (
                <Text style={[styles.bodySmall, { color: colors.warning }]}>
                  الحد الأقصى للدفعة 20 تعليقًا. أزل بعض المنشورات للمتابعة أو
                  اختر جميع التعليقات المؤهلة.
                </Text>
              ) : null}
              {historicalPlatformData?.posts.length ? (
                <View style={styles.historicalSelectionHeader}>
                  <Text
                    accessibilityLiveRegion="polite"
                    style={[styles.body, { color: colors.foreground }]}
                  >
                    {historicalSelectionMode === "all"
                      ? "جميع التعليقات المؤهلة: "
                      : "المحدد للدفعة: "}
                    {formatArabicNumber(selectedHistoricalCommentCount)}
                    {historicalSelectionMode === "selected" ? " / 20" : ""}
                    {" تعليقًا"}
                  </Text>
                  <View style={styles.historicalSelectionActions}>
                    {historicalSelectionMode === "selected" ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={queueHistoricalComments.isPending}
                        onPress={selectAvailableHistoricalPosts}
                        style={styles.historicalSelectionAction}
                      >
                        <Text style={{ color: colors.primary }}>
                          تحديد دفعة حتى 20
                        </Text>
                      </Pressable>
                    ) : null}
                    {historicalSelectionMode === "selected" &&
                    selectedHistoricalPostIds.size ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={queueHistoricalComments.isPending}
                        onPress={() => setSelectedHistoricalPostIds(new Set())}
                        style={styles.historicalSelectionAction}
                      >
                        <Text style={{ color: colors.primary }}>
                          إلغاء التحديد
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              ) : null}
              {historicalPlatformData?.posts.map((post) => {
                const checked =
                  historicalSelectionMode === "all"
                    ? post.eligibleCommentCount > 0
                    : selectedHistoricalPostIds.has(post.id);
                const disabled =
                  post.eligibleCommentCount === 0 ||
                  historicalSelectionMode === "all" ||
                  (!checked &&
                    selectedHistoricalCommentCount + post.eligibleCommentCount >
                      20) ||
                  queueHistoricalComments.isPending;
                return (
                  <Pressable
                    key={post.id}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked, disabled }}
                    disabled={disabled}
                    onPress={() => toggleHistoricalPost(post.id)}
                    style={[
                      styles.historicalPost,
                      {
                        backgroundColor: colors.background,
                        borderColor: checked ? colors.primary : colors.border,
                        opacity: disabled ? 0.55 : 1,
                      },
                    ]}
                  >
                    {post.imageUrl ? (
                      <Image
                        source={{ uri: post.imageUrl }}
                        style={styles.historicalPostImage}
                        contentFit="cover"
                        cachePolicy="disk"
                        accessibilityLabel="معاينة صورة المنشور"
                      />
                    ) : (
                      <View
                        style={[
                          styles.historicalPostImage,
                          styles.historicalPostImagePlaceholder,
                          { backgroundColor: colors.accent },
                        ]}
                        accessibilityLabel="لا توجد صورة معاينة"
                      >
                        <Icon
                          name="image"
                          size={20}
                          color={colors.mutedForeground}
                        />
                      </View>
                    )}
                    <View style={styles.historicalPostCopy}>
                      <Text style={[styles.body, { color: colors.foreground }]}>
                        {post.title || "منشور بدون عنوان"}
                      </Text>
                      {post.body.trim() ? (
                        <Text
                          numberOfLines={2}
                          style={[
                            styles.bodySmall,
                            { color: colors.mutedForeground },
                          ]}
                        >
                          {post.body}
                        </Text>
                      ) : null}
                      <Text
                        style={[
                          styles.bodySmall,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        نُشر:{" "}
                        {formatArabicDateTime(post.createdAt) ??
                          "التاريخ غير متاح"}
                      </Text>
                      <Text
                        style={[
                          styles.bodySmall,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        المنتجات الفعالة: {post.products.join("، ")}
                      </Text>
                      <Text
                        style={[
                          styles.bodySmall,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        تعليقات مؤهلة للرد: {post.eligibleCommentCount}
                      </Text>
                      {post.eligibleCommentCount === 0 ? (
                        <Text
                          style={[
                            styles.bodySmall,
                            { color: colors.mutedForeground },
                          ]}
                        >
                          لا توجد تعليقات جديدة مؤهلة على هذا المنشور.
                        </Text>
                      ) : post.eligibleCommentCount > 20 ? (
                        <Text
                          style={[styles.bodySmall, { color: colors.warning }]}
                        >
                          يتجاوز عدد التعليقات حد الدفعة؛ اختر «جميع التعليقات
                          المؤهلة» لمعالجتها على دفعات.
                        </Text>
                      ) : null}
                    </View>
                    <View
                      style={[
                        styles.historicalCheckbox,
                        {
                          borderColor: checked
                            ? colors.primary
                            : colors.mutedForeground,
                          backgroundColor: checked
                            ? colors.primary
                            : "transparent",
                        },
                      ]}
                    >
                      {checked ? (
                        <Icon
                          name="check"
                          size={13}
                          color={colors.primaryForeground}
                        />
                      ) : null}
                    </View>
                  </Pressable>
                );
              })}
              {historicalPlatformData?.ready &&
              historicalPlatformData.posts.length === 0 ? (
                <Text style={[styles.body, { color: colors.mutedForeground }]}>
                  لا توجد منشورات مؤهلة مرتبطة بمنتجات فعالة وموثقة.
                </Text>
              ) : null}
              {error ? (
                <Text
                  accessibilityRole="alert"
                  style={[styles.body, { color: colors.destructive }]}
                >
                  {error}
                </Text>
              ) : null}
            </ScrollView>

            <View
              style={[styles.modalFooter, { borderTopColor: colors.border }]}
            >
              <ActionButton
                label="إغلاق"
                icon="x"
                secondary
                disabled={queueHistoricalComments.isPending}
                onPress={() => {
                  setIsHistoricalModalOpen(false);
                  setError("");
                }}
              />
              <ActionButton
                label={
                  queueHistoricalComments.isPending
                    ? "جارٍ الجدولة..."
                    : `جدولة ${selectedHistoricalCommentCount} تعليقًا`
                }
                icon="send"
                disabled={
                  queueHistoricalComments.isPending ||
                  !historicalPlatformData?.ready ||
                  selectedHistoricalCommentCount === 0 ||
                  selectedHistoricalCommentCount > 20
                }
                onPress={confirmHistoricalQueue}
              />
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={isHistoricalConfirmationOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!queueHistoricalComments.isPending) {
            setIsHistoricalConfirmationOpen(false);
          }
        }}
      >
        <View
          style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}
        >
          <View
            accessibilityViewIsModal
            accessibilityRole="alert"
            style={[
              styles.dialog,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <View
              style={[styles.modalHeader, { borderBottomColor: colors.border }]}
            >
              <View style={styles.modalHeading}>
                <Text style={[styles.modalTitle, { color: colors.foreground }]}>
                  تأكيد جدولة الردود
                </Text>
                <Text
                  style={[styles.bodySmall, { color: colors.mutedForeground }]}
                >
                  راجع تفاصيل الإرسال قبل التأكيد.
                </Text>
              </View>
            </View>
            <ScrollView
              style={styles.modalScroll}
              contentContainerStyle={styles.modalContent}
            >
              <View style={styles.confirmationPlatform}>
                <SocialPlatformIcon platform={historicalPlatform} size={28} />
                <View style={styles.platformChoiceCopy}>
                  <Text
                    style={[
                      styles.platformChoiceLabel,
                      { color: colors.foreground },
                    ]}
                  >
                    {historicalPlatform === "facebook" ? "فيسبوك" : "إنستغرام"}
                  </Text>
                  <Text
                    style={[
                      styles.bodySmall,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    {connections.data?.[historicalPlatform]?.accountName ??
                      "الحساب المتصل"}
                  </Text>
                </View>
              </View>
              <Text style={[styles.body, { color: colors.foreground }]}>
                {historicalSelectionMode === "all"
                  ? `ستتم معالجة جميع التعليقات المؤهلة (${formatArabicNumber(selectedHistoricalCommentCount)}) على ${formatArabicNumber(selectedHistoricalPosts.length)} منشور.`
                  : `سيتم إضافة ${formatArabicNumber(selectedHistoricalCommentCount)} تعليقًا من ${formatArabicNumber(selectedHistoricalPosts.length)} منشور.`}
                {" وتُضاف إلى الطابور على "}
                {formatArabicNumber(historicalBatchCount)}
                {" دفعة، بحد أقصى 20 تعليقًا للدفعة."}
              </Text>
              {selectedHistoricalPosts.slice(0, 5).map((post) => (
                <View key={post.id} style={styles.confirmationPost}>
                  <Text
                    style={[styles.bodySmall, { color: colors.foreground }]}
                  >
                    • {post.title || "منشور بدون عنوان"}
                  </Text>
                  <Text
                    style={[
                      styles.bodySmall,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    {formatArabicNumber(post.eligibleCommentCount)} تعليق
                  </Text>
                </View>
              ))}
              {selectedHistoricalPosts.length > 5 ? (
                <Text
                  style={[styles.bodySmall, { color: colors.mutedForeground }]}
                >
                  ومنشورات أخرى:{" "}
                  {formatArabicNumber(selectedHistoricalPosts.length - 5)}.
                </Text>
              ) : null}
              <Text style={[styles.bodySmall, { color: colors.warning }]}>
                بعد التأكيد، قد ينشئ الذكاء الاصطناعي ردودًا تُنشر علنًا أسفل
                التعليقات. لا يمكن التراجع عن الرد بعد إرساله.
              </Text>
              {error ? (
                <Text
                  accessibilityRole="alert"
                  style={[styles.bodySmall, { color: colors.destructive }]}
                >
                  {error}
                </Text>
              ) : null}
            </ScrollView>
            <View
              style={[styles.modalFooter, { borderTopColor: colors.border }]}
            >
              <ActionButton
                label="إلغاء"
                icon="x"
                secondary
                disabled={queueHistoricalComments.isPending}
                onPress={() => setIsHistoricalConfirmationOpen(false)}
              />
              <ActionButton
                label={
                  queueHistoricalComments.isPending
                    ? "جارٍ الإضافة للطابور..."
                    : "تأكيد وإرسال الردود"
                }
                icon={queueHistoricalComments.isPending ? "clock" : "send"}
                disabled={queueHistoricalComments.isPending}
                onPress={() =>
                  queueHistoricalComments.mutate({
                    platform: historicalPlatform,
                    ...(historicalSelectionMode === "all"
                      ? { allEligible: true }
                      : {
                          postIds: selectedHistoricalPosts.map(
                            (post) => post.id,
                          ),
                        }),
                  })
                }
              />
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

function SettingSwitch({
  label,
  enabled,
  busy,
  disabled,
  reason,
  onChange,
}: {
  label: string;
  enabled: boolean;
  busy: boolean;
  disabled: boolean;
  reason: string | null;
  onChange: (enabled: boolean) => void;
}) {
  const colors = useColors();
  return (
    <View style={styles.switchBlock}>
      <View style={styles.switchRow}>
        <Text style={[styles.body, { color: colors.foreground }]}>{label}</Text>
        <AppSwitch
          accessibilityLabel={label}
          value={enabled}
          disabled={disabled || busy}
          onValueChange={onChange}
        />
      </View>
      {!enabled && reason ? (
        <Text style={[styles.bodySmall, { color: colors.mutedForeground }]}>
          {reason}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: 14 },
  editorBody: { gap: 16 },
  editorFooter: { gap: 10 },
  modalOverlay: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  dialog: {
    width: "100%",
    maxWidth: 640,
    maxHeight: "92%",
    borderWidth: 1,
    borderRadius: 20,
    overflow: "hidden",
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
  },
  modalHeading: { flex: 1, gap: 4, alignItems: "flex-start" },
  modalTitle: { fontSize: 17, fontWeight: "700", textAlign: "right" },
  closeButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  modalScroll: { flexShrink: 1 },
  modalContent: { gap: 16, padding: 20 },
  confirmationPlatform: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  confirmationPost: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  modalFooter: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderTopWidth: 1,
  },
  body: { fontSize: 14, lineHeight: 22, textAlign: "right" },
  bodySmall: { fontSize: 14, lineHeight: 20, textAlign: "right" },
  platform: {
    gap: 10,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
  },
  platformChoiceCopy: { flex: 1, gap: 2, alignItems: "flex-start" },
  platformChoiceLabel: { fontSize: 14, fontWeight: "600" },
  switchBlock: { gap: 3 },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  field: { gap: 8 },
  label: { fontSize: 14, fontWeight: "600", textAlign: "right" },
  instructionsInput: {
    minHeight: 112,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    lineHeight: 22,
  },
  choiceRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  testTargetGroup: { gap: 8 },
  testTargetOption: {
    minHeight: 44,
    flexGrow: 1,
    flexBasis: "40%",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  historicalModeOption: {
    flex: 1,
    minWidth: 150,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  historicalPost: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  historicalPostImage: {
    width: 68,
    height: 68,
    borderRadius: 9,
    overflow: "hidden",
  },
  historicalPostImagePlaceholder: {
    alignItems: "center",
    justifyContent: "center",
  },
  historicalPostCopy: { flex: 1, gap: 4 },
  historicalSelectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  historicalSelectionActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  historicalSelectionAction: {
    minHeight: 44,
    justifyContent: "center",
  },
  historicalCheckbox: {
    width: 20,
    height: 20,
    borderWidth: 1,
    borderRadius: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  choice: {
    minHeight: 44,
    textAlignVertical: "center",
    overflow: "hidden",
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 13,
    paddingVertical: 10,
    fontSize: 14,
  },
  testSimulatorBlock: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    gap: 10,
    marginTop: 6,
  },
  testSimulatorHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  testSimulatorTitle: {
    fontSize: 15,
    fontWeight: "700",
    textAlign: "right",
  },
  testInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    minHeight: 44,
    textAlign: "right",
  },
  testReplyPreview: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    gap: 6,
    marginTop: 4,
  },
  testReplyHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  testReplyLabel: {
    fontSize: 13,
    fontWeight: "600",
  },
  presetChipsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 2,
  },
  presetChip: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 11,
    paddingVertical: 6,
    fontSize: 13,
    overflow: "hidden",
  },
});
