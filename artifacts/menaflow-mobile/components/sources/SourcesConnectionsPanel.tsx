import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import type { SocialConnectionsResponse } from "@workspace/api-client-react";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { ActionButton, Panel, SectionTitle, StatusPill } from "@/components/Ui";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { useColors } from "@/hooks/useColors";
import { useAuthTheme } from "@/hooks/useAuthTheme";
import { formatUserErrorMessage } from "@/lib/user-error-message";

export type SourceKey = "instagram" | "facebook" | "whatsapp";

type SourceDefinition = {
  key: SourceKey;
  name: string;
  description: string;
};

// Onboarding copy from the approved setup design (shown only in the
// onboarding variant; the regular sources view keeps its own descriptions).
const onboardingDescriptions: Record<SourceKey, string> = {
  facebook: "ربط حساب فيسبوك لإدارة صفحاتك والنشر عليها",
  instagram: "ربط حساب إنستغرام لمشاركة محتواك تلقائيًا",
  whatsapp: "ربط حساب واتساب للرد على العملاء وتأكيد الطلبيات",
};

const sources: SourceDefinition[] = [
  {
    key: "facebook",
    name: "فيسبوك",
    description: "صفحة فيسبوك تملك صلاحية إدارتها.",
  },
  {
    key: "instagram",
    name: "إنستغرام",
    description: "حساب احترافي مرتبط بصفحة فيسبوك.",
  },
  {
    key: "whatsapp",
    name: "واتساب",
    description: "واتساب أعمال لاستيراد رسائل المجموعات.",
  },
];

interface SourcesConnectionsPanelProps {
  compactLayout: boolean;
  onboarding?: boolean;
  sourceKeys: SourceKey[];
  /** Omitted when the page title already names what the cards below are. */
  sectionTitle?: string;
  refreshLabel: string;
  isRefreshing: boolean;
  connections?: SocialConnectionsResponse;
  busySources: Record<SourceKey, boolean>;
  disconnectingSource: SourceKey | null;
  connectionError: string | null;
  isConnected: (key: SourceKey) => boolean;
  sourceStatus: (key: SourceKey) => string;
  sourceDetail: (key: SourceKey) => string | null;
  buttonLabel: (key: SourceKey) => string;
  onSourceCardPress: (key: SourceKey) => void;
  onSourceAction: (key: SourceKey) => void;
  onOpenWhatsAppSetup: () => void;
  onConnectWhatsApp: () => void;
  onDisconnectWhatsApp: () => void;
  onRefresh: () => void;
}

export function SourcesConnectionsPanel({
  compactLayout,
  onboarding = false,
  sourceKeys,
  sectionTitle,
  refreshLabel,
  isRefreshing,
  connections,
  busySources,
  disconnectingSource,
  connectionError,
  isConnected,
  sourceStatus,
  sourceDetail,
  buttonLabel,
  onSourceCardPress,
  onSourceAction,
  onOpenWhatsAppSetup,
  onConnectWhatsApp,
  onDisconnectWhatsApp,
  onRefresh,
}: SourcesConnectionsPanelProps) {
  const colors = useColors();
  const theme = useAuthTheme();
  const visibleSources = sources.filter((source) =>
    sourceKeys.includes(source.key),
  );
  const readableConnectionError = connectionError
    ? formatUserErrorMessage(
        new Error(connectionError),
        "تعذر الاتصال بالخادم. تحقق من اتصال الإنترنت ثم أعد المحاولة.",
      )
    : null;

  return (
    <Panel style={[styles.panel, onboarding && { backgroundColor: "transparent", borderWidth: 0, padding: 0, shadowOpacity: 0, elevation: 0 } ]}>
      {sectionTitle ? (
        <View style={styles.sectionHeader}>
          <View style={styles.sectionTitleGroup}>
            <View
              style={[styles.sectionIcon, { backgroundColor: colors.accent }]}
            >
              <Icon name="share-2" size={17} color={colors.primary} />
            </View>
            <SectionTitle title={sectionTitle} />
          </View>
        </View>
      ) : null}
      {readableConnectionError ? (
        <View
          accessibilityRole="alert"
          style={[
            styles.errorPanel,
            {
              backgroundColor: colors.secondary,
              borderColor: colors.destructive,
            },
          ]}
        >
          <View
            style={[
              styles.errorIcon,
              { backgroundColor: colors.card },
            ]}
          >
            <Icon name="alert-circle" size={18} color={colors.destructive} />
          </View>
          <View style={styles.errorCopy}>
            <Text style={[styles.errorTitle, { color: colors.foreground }]}>
              تعذر تحديث حالة المصادر
            </Text>
            <Text style={[styles.error, { color: colors.mutedForeground }]}>
              {readableConnectionError}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إعادة محاولة تحميل حالة المصادر"
              disabled={isRefreshing}
              onPress={onRefresh}
              style={[
                styles.errorRetry,
                {
                  borderColor: colors.destructive,
                  opacity: isRefreshing ? 0.6 : 1,
                },
              ]}
            >
              <Icon name="refresh-cw" size={13} color={colors.destructive} />
              <Text
                style={[styles.errorRetryLabel, { color: colors.destructive }]}
              >
                {isRefreshing ? "جارٍ المحاولة…" : "إعادة المحاولة"}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {visibleSources.map((source) => {
        const connected = isConnected(source.key);
        const sourceBusy =
          busySources[source.key] || disconnectingSource === source.key;
        const reauthorizationRequired =
          source.key === "facebook"
            ? connections?.facebook?.authorizationStatus ===
              "needs_reauthorization"
            : source.key === "instagram" &&
              connections?.instagram?.authorizationStatus ===
                "needs_reauthorization";
        const connectionNeedsAttention =
          reauthorizationRequired ||
          (source.key === "whatsapp" &&
            Boolean(connections?.whatsapp) &&
            !connected);
        const whatsappConnecting =
          source.key === "whatsapp" &&
          connections?.whatsapp?.connectionState === "connecting";
        const whatsappActionLabel = busySources.whatsapp
          ? "جارٍ الربط…"
          : connected
            ? "إعدادات المجموعات"
            : whatsappConnecting
              ? "متابعة الربط"
              : "إعادة الربط";
        const statusTone = sourceBusy || whatsappConnecting
          ? "blue"
          : connected && !reauthorizationRequired
            ? "green"
            : connectionNeedsAttention
              ? "amber"
              : "muted";
        const statusLabel = sourceStatus(source.key);
        const detail = sourceDetail(source.key);

        return (
          <View
            key={source.key}
            style={[
              styles.sourceCard,
              compactLayout && !onboarding && styles.sourceCardCompact,
              onboarding && styles.onboardingCard,
              {
                backgroundColor: onboarding ? theme.card : colors.background,
                borderColor: connected
                  ? colors.primary
                  : connectionNeedsAttention
                    ? colors.warning
                    : colors.border,
              },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${source.name}، ${statusLabel}`}
              accessibilityHint={
                connected ? "يفتح تفاصيل الحساب" : "يبدأ ربط الحساب"
              }
              onPress={() => onSourceCardPress(source.key)}
              disabled={sourceBusy}
              style={[
                styles.sourceIdentity,
                compactLayout && !onboarding && styles.sourceIdentityCompact,
                onboarding && styles.onboardingIdentity,
                sourceBusy && styles.disabledSource,
              ]}
            >
              <View
                style={[styles.sourceIcon, { backgroundColor: onboarding ? "transparent" : colors.accent }]}
              >
                <SocialPlatformIcon platform={source.key} size={onboarding ? 38 : 28} />
              </View>
              <View style={[styles.sourceCopy, onboarding && { alignItems: "flex-end" }]}>
                <View style={[styles.sourceTitleLine, onboarding && { justifyContent: "flex-end" }]}>
                  <Text
                    style={[styles.sourceName, { color: colors.foreground }]}
                  >
                    {source.name}
                  </Text>
                  <StatusPill label={statusLabel} tone={statusTone} />
                </View>
                <Text
                  numberOfLines={2}
                  style={[
                    styles.sourceDescription,
                    { color: colors.secondaryForeground },
                  ]}
                >
                  {detail ?? (onboarding ? onboardingDescriptions[source.key] : source.description)}
                </Text>
              </View>
            </Pressable>

            {source.key === "whatsapp" && connections?.whatsapp ? (
              <View style={styles.cardActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={whatsappActionLabel}
                  accessibilityState={{
                    disabled: sourceBusy,
                    busy:
                      busySources.whatsapp && disconnectingSource !== "whatsapp",
                  }}
                  disabled={sourceBusy}
                  onPress={connected ? onOpenWhatsAppSetup : onConnectWhatsApp}
                  style={({ pressed }) => [
                    styles.connectButton,
                    {
                      borderColor: sourceBusy ? colors.border : colors.primary,
                      backgroundColor: sourceBusy ? colors.disabled : colors.primary,
                      opacity: !sourceBusy && pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  {busySources.whatsapp &&
                  disconnectingSource !== "whatsapp" ? (
                    <ActivityIndicator
                      size="small"
                      color={sourceBusy ? colors.disabledForeground : colors.primaryForeground}
                    />
                  ) : (
                    <Icon
                      name={connected ? "settings" : "link-2"}
                      size={14}
                      color={sourceBusy ? colors.disabledForeground : colors.primaryForeground}
                    />
                  )}
                  <Text
                    style={[
                      styles.connectLabel,
                      { color: sourceBusy ? colors.disabledForeground : colors.primaryForeground },
                    ]}
                  >
                    {whatsappActionLabel}
                  </Text>
                </Pressable>
                {connected ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="إلغاء ربط واتساب"
                    accessibilityState={{
                      disabled: sourceBusy,
                      busy: disconnectingSource === "whatsapp",
                    }}
                    disabled={sourceBusy}
                    onPress={onDisconnectWhatsApp}
                    style={({ pressed }) => [
                      styles.disconnectButton,
                      {
                        borderColor: colors.border,
                        backgroundColor: sourceBusy ? colors.disabled : "transparent",
                        opacity: !sourceBusy && pressed ? 0.76 : 1,
                      },
                    ]}
                  >
                    <Icon
                      name="x-circle"
                      size={15}
                      color={sourceBusy ? colors.disabledForeground : colors.destructive}
                    />
                    <Text
                      style={[
                        styles.disconnectLabel,
                        { color: sourceBusy ? colors.disabledForeground : colors.destructive },
                      ]}
                    >
                      إلغاء الربط
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : connected && !reauthorizationRequired ? (
              <View style={styles.cardActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`إدارة حساب ${source.name}`}
                  accessibilityState={{ disabled: sourceBusy, busy: sourceBusy }}
                  disabled={sourceBusy}
                  onPress={() => onSourceCardPress(source.key)}
                  style={({ pressed }) => [
                    styles.connectButton,
                    {
                      borderColor: sourceBusy ? colors.border : colors.primary,
                      backgroundColor: sourceBusy ? colors.disabled : colors.primary,
                      opacity: !sourceBusy && pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Icon
                    name="settings"
                    size={14}
                    color={sourceBusy ? colors.disabledForeground : colors.primaryForeground}
                  />
                  <Text
                    style={[
                      styles.connectLabel,
                      { color: sourceBusy ? colors.disabledForeground : colors.primaryForeground },
                    ]}
                  >
                    إدارة الحساب
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`إلغاء ربط ${source.name}`}
                  disabled={sourceBusy}
                  onPress={() => onSourceAction(source.key)}
                  style={[
                    styles.disconnectButton,
                    {
                      borderColor: colors.border,
                      backgroundColor: sourceBusy ? colors.disabled : "transparent",
                    },
                  ]}
                >
                  {sourceBusy ? (
                    <ActivityIndicator
                      size="small"
                      color={colors.disabledForeground}
                    />
                  ) : (
                    <Icon
                      name="x-circle"
                      size={15}
                      color={colors.destructive}
                    />
                  )}
                  <Text
                    style={[
                      styles.disconnectLabel,
                      { color: sourceBusy ? colors.disabledForeground : colors.destructive },
                    ]}
                  >
                    {disconnectingSource === source.key
                      ? "جارٍ الفصل…"
                      : "إلغاء الربط"}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  reauthorizationRequired
                    ? `إعادة تفويض ${source.name}`
                    : `ربط ${source.name}`
                }
                disabled={sourceBusy}
                onPress={() => onSourceAction(source.key)}
                style={[
                  styles.connectButton,
                  {
                    borderColor: sourceBusy
                      ? colors.border
                      : onboarding
                        ? colors.accent
                        : colors.primary,
                    backgroundColor: sourceBusy
                      ? colors.disabled
                      : onboarding
                        ? colors.accent
                        : colors.primary,
                  },
                ]}
              >
                {sourceBusy ? (
                  <ActivityIndicator
                    size="small"
                    color={colors.disabledForeground}
                  />
                ) : (
                  <Icon
                    name="link"
                    size={14}
                    color={onboarding ? colors.accentForeground : colors.primaryForeground}
                  />
                )}
                <Text
                  style={[
                    styles.connectLabel,
                    {
                      color: sourceBusy
                        ? colors.disabledForeground
                        : onboarding
                          ? colors.accentForeground
                          : colors.primaryForeground,
                    },
                  ]}
                >
                  {buttonLabel(source.key)}
                </Text>
              </Pressable>
            )}
          </View>
        );
        })}
      <ActionButton
        label={isRefreshing ? "جارٍ التحديث…" : refreshLabel}
        icon={isRefreshing ? "clock" : "refresh-cw"}
        secondary
        disabled={isRefreshing}
        onPress={onRefresh}
      />
    </Panel>
  );
}

const styles = StyleSheet.create({
  panel: { gap: 14 },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  sectionTitleGroup: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  sectionIcon: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
  },
  errorPanel: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
  },
  errorIcon: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
  },
  errorCopy: { flex: 1, gap: 3 },
  errorTitle: { fontSize: 14, fontWeight: "800", textAlign: "right" },
  sourceCard: {
    borderWidth: 1,
    borderRadius: 17,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  onboardingCard: { flexDirection: "row", borderRadius: 22, minHeight: 104 },
  onboardingIdentity: { flexDirection: "row" },
  sourceCardCompact: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: 12,
  },
  sourceIdentity: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  sourceIdentityCompact: { width: "100%" },
  disabledSource: { opacity: 0.6 },
  sourceIcon: {
    width: 46,
    height: 46,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  sourceCopy: { flex: 1, alignItems: "flex-start", gap: 3 },
  sourceTitleLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
  },
  sourceName: { fontSize: 15, fontWeight: "800" },
  sourceDescription: { fontSize: 13.5, lineHeight: 20, textAlign: "right" },
  cardActions: {
    gap: 7,
    alignItems: "stretch",
    minWidth: 132,
    flexShrink: 0,
  },
  connectButton: {
    borderWidth: 1,
    borderRadius: 14,
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  connectLabel: { fontSize: 13.5, fontWeight: "800" },
  disconnectButton: {
    borderWidth: 1,
    borderRadius: 14,
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 7,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "transparent",
    gap: 5,
  },
  disconnectLabel: { fontSize: 13.5, fontWeight: "700" },
  error: { fontSize: 13.5, lineHeight: 20, textAlign: "right" },
  errorRetry: {
    marginTop: 6,
    alignSelf: "flex-start",
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  errorRetryLabel: { fontSize: 13, fontWeight: "800" },
});
