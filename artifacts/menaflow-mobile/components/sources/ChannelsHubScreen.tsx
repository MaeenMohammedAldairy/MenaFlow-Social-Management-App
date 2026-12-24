import { useState } from "react";
import { Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@clerk/expo";
import {
  getGetSocialConnectionsQueryKey,
  getSocialConnections,
  getWhatsAppAutoReplySettings,
} from "@workspace/api-client-react";
import { BrandHeader, Page, Panel, StatusPill } from "@/components/Ui";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { useColors } from "@/hooks/useColors";
import { useStudio } from "@/context/StudioContext";
import { useWorkspace } from "@/context/WorkspaceContext";
import { isLocalAuthDisabled } from "@/constants/auth";
import { getMetaAutoReplySettings } from "@/lib/meta-inbox-api";
import { formatArabicNumber } from "@/lib/formatting";

/**
 * One door for everything that connects the workspace to a channel: publishing
 * accounts, the WhatsApp source, publishing automation, and replies. Each row
 * shows the live state next to the action, so the answer to "is WhatsApp
 * connected?" does not require walking three screens.
 */
export function ChannelsHubScreen() {
  if (isLocalAuthDisabled) return <ChannelsHubContent userId={null} />;
  return <AuthenticatedChannelsHub />;
}

function AuthenticatedChannelsHub() {
  const { userId } = useAuth();
  return <ChannelsHubContent userId={userId ?? null} />;
}

function ChannelsHubContent({ userId }: { userId: string | null }) {
  const colors = useColors();
  const { autoPublishSettings } = useStudio();
  const { activeWorkspaceId, scopeReady } = useWorkspace();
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
  const metaReplyQuery = useQuery({
    queryKey: [
      "meta-auto-reply-settings",
      userId ?? "local",
      activeWorkspaceId,
    ] as const,
    queryFn: getMetaAutoReplySettings,
    enabled: scopeReady && (isLocalAuthDisabled || Boolean(userId)),
    retry: false,
    meta: { suppressGlobalServerError: true },
  });
  const whatsAppReplyQuery = useQuery({
    queryKey: [
      "whatsappAutoReplySettings",
      userId ?? "local",
      activeWorkspaceId,
    ] as const,
    queryFn: getWhatsAppAutoReplySettings,
    enabled: scopeReady && (isLocalAuthDisabled || Boolean(userId)),
    retry: false,
    meta: { suppressGlobalServerError: true },
  });

  const connections = connectionsQuery.data;
  const facebookReady = connections?.facebook?.authorizationStatus === "ready";
  const instagramReady =
    connections?.instagram?.authorizationStatus === "ready";
  const whatsAppConnected =
    connections?.whatsapp?.connectionState === "connected";
  const metaReplyEnabled = metaReplyQuery.data?.settings.enabled === true;
  const whatsAppReplyEnabled =
    whatsAppReplyQuery.data?.connected === true &&
    whatsAppReplyQuery.data?.settings.enabled === true;
  const connectionsLoading = !scopeReady || connectionsQuery.isLoading;
  const connectionsUnavailable = connectionsQuery.isError;
  const repliesLoading =
    !scopeReady || metaReplyQuery.isLoading || whatsAppReplyQuery.isLoading;
  const repliesUnavailable =
    metaReplyQuery.isError || whatsAppReplyQuery.isError;
  const statusUnavailable = connectionsUnavailable || repliesUnavailable;

  // Facebook and Instagram are separate publishing accounts; counting either
  // one as the whole accounts category overstated readiness in the hub summary.
  const readyCount = [
    facebookReady,
    instagramReady,
    whatsAppConnected,
    autoPublishSettings.enabled,
    metaReplyEnabled || whatsAppReplyEnabled,
  ].filter(Boolean).length;

  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => {
    if (!scopeReady) return;
    setRefreshing(true);
    try {
      await Promise.all([
        connectionsQuery.refetch(),
        metaReplyQuery.refetch(),
        whatsAppReplyQuery.refetch(),
      ]);
    } finally {
      setRefreshing(false);
    }
  };
  const open = (href: Parameters<typeof router.push>[0]) => router.push(href);

  return (
    <Page
      refreshControl={
        <RefreshControl
          refreshing={
            refreshing ||
            connectionsQuery.isRefetching ||
            metaReplyQuery.isRefetching ||
            whatsAppReplyQuery.isRefetching
          }
          onRefresh={() => void onRefresh()}
          tintColor={colors.primary}
        />
      }
    >
      <BrandHeader
        title="القنوات"
        back={{ href: "/(tabs)", label: "العودة إلى الرئيسية" }}
      />
      <Text style={[styles.progress, { color: colors.mutedForeground }]}>
        {connectionsLoading
          ? "جارٍ التحقق من حالة القنوات…"
          : statusUnavailable
            ? "تعذّر التحقق من حالة بعض القنوات أو إعداداتها."
            : `${formatArabicNumber(readyCount)} من ${formatArabicNumber(5)} جاهزة`}
      </Text>
      {statusUnavailable ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إعادة التحقق من القنوات والإعدادات"
          accessibilityState={{ disabled: refreshing, busy: refreshing }}
          disabled={refreshing}
          onPress={() => void onRefresh()}
          style={[
            styles.retryButton,
            {
              borderColor: colors.controlBorder,
              backgroundColor: colors.card,
              opacity: refreshing ? 0.6 : 1,
            },
          ]}
        >
          <Icon
            name={refreshing ? "clock" : "refresh-cw"}
            size={16}
            color={colors.primary}
          />
          <Text style={[styles.secondaryLabel, { color: colors.primary }]}>
            {refreshing ? "جارٍ التحقق…" : "إعادة المحاولة"}
          </Text>
        </Pressable>
      ) : null}

      <Panel style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.cardTitleGroup}>
            <View style={[styles.cardIcon, { backgroundColor: colors.accent }]}>
              <Icon name="share-2" size={17} color={colors.primary} />
            </View>
            <Text style={[styles.cardTitle, { color: colors.foreground }]}>
              حسابات النشر
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إدارة حسابات النشر"
            onPress={() => open("/(tabs)/more/accounts")}
            style={styles.headerAction}
          >
            <Text style={[styles.link, { color: colors.primary }]}>إدارة</Text>
          </Pressable>
        </View>
        <ChannelRow
          platform="facebook"
          label="فيسبوك"
          account={connections?.facebook?.accountName ?? null}
          connected={facebookReady}
          needsReconnect={
            connections?.facebook?.authorizationStatus ===
            "needs_reauthorization"
          }
          loading={connectionsLoading}
          unavailable={connectionsUnavailable}
        />
        <ChannelRow
          platform="instagram"
          label="إنستغرام"
          account={connections?.instagram?.accountName ?? null}
          connected={instagramReady}
          needsReconnect={
            connections?.instagram?.authorizationStatus ===
            "needs_reauthorization"
          }
          loading={connectionsLoading}
          unavailable={connectionsUnavailable}
        />
      </Panel>

      <Panel style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.cardTitleGroup}>
            <View style={[styles.cardIcon, { backgroundColor: colors.accent }]}>
              <Icon name="message-square" size={17} color={colors.primary} />
            </View>
            <Text style={[styles.cardTitle, { color: colors.foreground }]}>
              واتساب
            </Text>
          </View>
          <StatusPill
            label={
              connectionsLoading
                ? "جارٍ التحقق"
                : connectionsUnavailable
                  ? "تعذّر التحقق"
                  : whatsAppConnected
                    ? "متصل"
                    : "غير مرتبط"
            }
            tone={
              connectionsLoading || connectionsUnavailable
                ? "muted"
                : whatsAppConnected
                  ? "green"
                  : "amber"
            }
          />
        </View>
        <Text style={[styles.cardBody, { color: colors.mutedForeground }]}>
          {connectionsLoading
            ? "جارٍ التحقق من حالة اتصال واتساب…"
            : connectionsUnavailable
              ? "تعذّر التحقق من اتصال واتساب. اسحب للتحديث قبل تغيير الإعدادات."
              : whatsAppConnected
                ? `المصدر: ${connections?.whatsapp?.accountName || "حساب واتساب"}. اختر المجموعات التي تُستورد رسائلها.`
                : "اربط واتساب لاستيراد رسائل المجموعات وتحويلها إلى منشورات."}
        </Text>
        <View style={styles.cardActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="الانتقال إلى مصدر واتساب والمزامنة"
            accessibilityState={{
              disabled: connectionsLoading || connectionsUnavailable,
            }}
            disabled={connectionsLoading || connectionsUnavailable}
            onPress={() =>
              open(
                whatsAppConnected
                  ? "/(tabs)/more/sources"
                  : {
                      pathname: "/(tabs)/more/sources",
                      params: { section: "connections" },
                    },
              )
            }
            style={[
              styles.secondaryButton,
              {
                borderColor: colors.controlBorder,
                backgroundColor: colors.card,
                opacity: connectionsLoading || connectionsUnavailable ? 0.5 : 1,
              },
            ]}
          >
            <Text style={[styles.secondaryLabel, { color: colors.primary }]}>
              {whatsAppConnected ? "المجموعات والمزامنة" : "ربط واتساب"}
            </Text>
            <Icon name="chevron-left" size={15} color={colors.primary} />
          </Pressable>
          {whatsAppConnected ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إدارة حساب واتساب"
              onPress={() =>
                open({
                  pathname: "/(tabs)/more/sources",
                  params: { section: "connections" },
                })
              }
              style={[
                styles.secondaryButton,
                { borderColor: colors.controlBorder, backgroundColor: colors.card },
              ]}
            >
              <Text style={[styles.secondaryLabel, { color: colors.primary }]}>
                إدارة الحساب
              </Text>
            </Pressable>
          ) : null}
        </View>
      </Panel>

      <Panel style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.cardTitleGroup}>
            <View style={[styles.cardIcon, { backgroundColor: colors.accent }]}>
              <Icon name="zap" size={17} color={colors.primary} />
            </View>
            <Text style={[styles.cardTitle, { color: colors.foreground }]}>
              النشر التلقائي
            </Text>
          </View>
          <StatusPill
            label={autoPublishSettings.enabled ? "مفعّل" : "متوقف"}
            tone={autoPublishSettings.enabled ? "green" : "amber"}
          />
        </View>
        <Text style={[styles.cardBody, { color: colors.mutedForeground }]}>
          {autoPublishSettings.enabled
            ? "المنشورات المعتمدة تُنشر تلقائيًا على القنوات المختارة."
            : "عند التفعيل، يُنشر المحتوى المعتمد دون تدخل يدوي."}
        </Text>
        <View style={styles.cardActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إدارة إعدادات النشر التلقائي"
            onPress={() => open("/publishing-settings")}
            style={[
              styles.secondaryButton,
              { borderColor: colors.controlBorder, backgroundColor: colors.card },
            ]}
          >
            <Text style={[styles.secondaryLabel, { color: colors.primary }]}>
              {autoPublishSettings.enabled
                ? "إدارة الإعدادات"
                : "تفعيل النشر التلقائي"}
            </Text>
            <Icon name="chevron-left" size={15} color={colors.primary} />
          </Pressable>
        </View>
      </Panel>

      <Panel style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.cardTitleGroup}>
            <View style={[styles.cardIcon, { backgroundColor: colors.accent }]}>
              <Icon name="message-circle" size={17} color={colors.primary} />
            </View>
            <Text style={[styles.cardTitle, { color: colors.foreground }]}>
              الرد الآلي
            </Text>
          </View>
          <StatusPill
            label={
              repliesLoading
                ? "جارٍ التحقق"
                : repliesUnavailable
                  ? "تعذّر التحقق"
                  : metaReplyEnabled || whatsAppReplyEnabled
                    ? "مفعّل"
                    : "متوقف"
            }
            tone={
              repliesLoading || repliesUnavailable
                ? "muted"
                : metaReplyEnabled || whatsAppReplyEnabled
                  ? "green"
                  : "amber"
            }
          />
        </View>
        <Text style={[styles.cardBody, { color: colors.mutedForeground }]}>
          {`فيسبوك وإنستغرام: ${
            !scopeReady || metaReplyQuery.isLoading
              ? "جارٍ التحقق"
              : metaReplyQuery.isError
                ? "تعذّر التحقق"
                : metaReplyEnabled
                  ? "مفعّل"
                  : "متوقف"
          } · واتساب: ${
            !scopeReady || whatsAppReplyQuery.isLoading
              ? "جارٍ التحقق"
              : whatsAppReplyQuery.isError
                ? "تعذّر التحقق"
                : whatsAppReplyEnabled
                  ? "مفعّل"
                  : "متوقف"
          }`}
        </Text>
        <View style={styles.cardActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إعداد الرد الآلي للقنوات"
            onPress={() => open("/inbox/reply-settings")}
            style={[
              styles.secondaryButton,
              { borderColor: colors.controlBorder, backgroundColor: colors.card },
            ]}
          >
            <Text style={[styles.secondaryLabel, { color: colors.primary }]}>
              إعداد الردود
            </Text>
            <Icon name="chevron-left" size={15} color={colors.primary} />
          </Pressable>
        </View>
      </Panel>
    </Page>
  );
}

function ChannelRow({
  platform,
  label,
  account,
  connected,
  needsReconnect,
  loading,
  unavailable,
}: {
  platform: "facebook" | "instagram";
  label: string;
  account: string | null;
  connected: boolean;
  needsReconnect: boolean;
  loading: boolean;
  unavailable: boolean;
}) {
  const colors = useColors();
  return (
    <View style={[styles.channelRow, { borderColor: colors.border }]}>
      <SocialPlatformIcon platform={platform} size={20} />
      <View style={styles.channelCopy}>
        <Text style={[styles.channelName, { color: colors.foreground }]}>
          {label}
        </Text>
        <Text
          numberOfLines={1}
          style={[styles.channelAccount, { color: colors.mutedForeground }]}
        >
          {loading
            ? "جارٍ التحقق…"
            : unavailable
              ? "تعذّر التحقق"
              : account
                ? `@${account}`
                : "لم يُربط بعد"}
        </Text>
      </View>
      <StatusPill
        label={
          loading
            ? "جارٍ التحقق"
            : unavailable
              ? "تعذّر التحقق"
              : connected
                ? "متصل"
                : needsReconnect
                  ? "يحتاج ربطًا"
                  : "غير مرتبط"
        }
        tone={loading || unavailable ? "muted" : connected ? "green" : "amber"}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  progress: { fontSize: 13, fontWeight: "700", textAlign: "right" },
  retryButton: {
    minHeight: 44,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
  },
  card: { gap: 10 },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  cardTitleGroup: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  cardIcon: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 11,
  },
  cardTitle: { flexShrink: 1, fontSize: 15, fontWeight: "800" },
  cardBody: { fontSize: 14, lineHeight: 21, textAlign: "right" },
  cardActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-start",
    gap: 8,
  },
  link: { fontSize: 14, fontWeight: "700" },
  headerAction: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  channelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
  },
  channelCopy: { flex: 1, gap: 2 },
  channelName: { fontSize: 14, fontWeight: "700", textAlign: "right" },
  channelAccount: { fontSize: 13, textAlign: "right" },
  secondaryButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 13,
  },
  secondaryLabel: { fontSize: 14, fontWeight: "700" },
});
