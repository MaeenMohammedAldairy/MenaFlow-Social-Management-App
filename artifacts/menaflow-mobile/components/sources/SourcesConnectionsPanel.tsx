import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import type { SocialConnectionsResponse } from "@workspace/api-client-react";
import { CairoText as Text } from "@/components/CairoTypography";
import {
  LucideIcon as Icon,
  type LucideIconName,
} from "@/components/LucideIcon";
import { Panel, SectionTitle, StatusPill } from "@/components/Ui";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { useColors } from "@/hooks/useColors";
import { useAuthTheme } from "@/hooks/useAuthTheme";
import { sourceDetailWritingDirection } from "@/lib/sources-status";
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
  facebook: "إدارة صفحتك والنشر عليها والرد على رسائلها وتعليقاتها",
  instagram: "مشاركة المحتوى والرد على الرسائل والتعليقات تلقائيًا",
  whatsapp: "الرد على العملاء واستيراد عروض المنتجات من المجموعات",
};

const onboardingRequirements: Record<SourceKey, string> = {
  facebook: "يتطلب صفحة تملك صلاحية إدارتها.",
  instagram: "يتطلب حسابًا احترافيًا مرتبطًا بصفحة فيسبوك.",
  whatsapp: "يتطلب واتساب أعمال وهاتفك لإتمام الربط.",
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
  /** Hide redundant manual refresh when the onboarding flow refreshes on return. */
  showRefresh?: boolean;
  sourceKeys: SourceKey[];
  /** Omitted when the page title already names what the cards below are. */
  sectionTitle?: string;
  refreshLabel: string;
  isRefreshing: boolean;
  /** Initial load: connections are still unknown, so connect actions wait. */
  isLoading?: boolean;
  /** Result of the latest manual refresh, announced politely beside the button. */
  refreshNotice?: string | null;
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
  showRefresh = true,
  sourceKeys,
  sectionTitle,
  refreshLabel,
  isRefreshing,
  isLoading = false,
  refreshNotice,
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
    <Panel style={[styles.panel, onboarding && styles.onboardingPanel]}>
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
              backgroundColor: colors.destructiveSoft,
              borderColor: colors.destructive,
            },
          ]}
        >
          <View style={[styles.errorIcon, { backgroundColor: colors.card }]}>
            <Icon name="alert-circle" size={18} color={colors.destructive} />
          </View>
          <View style={styles.errorCopy}>
            <Text style={[styles.errorTitle, { color: colors.foreground }]}>
              تعذر تحديث حالة الحسابات
            </Text>
            <Text style={[styles.error, { color: colors.foreground }]}>
              {readableConnectionError}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إعادة محاولة تحميل حالة الحسابات"
              accessibilityState={{
                disabled: isRefreshing,
                busy: isRefreshing,
              }}
              disabled={isRefreshing}
              onPress={onRefresh}
              style={({ pressed }) => [
                styles.errorRetry,
                {
                  borderColor: colors.destructive,
                  backgroundColor: colors.card,
                  opacity: isRefreshing ? 0.6 : pressed ? 0.8 : 1,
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
        const isDisconnecting = disconnectingSource === source.key;
        const sourceBusy = busySources[source.key] || isDisconnecting;
        const actionDisabled = sourceBusy || isLoading;
        const reauthorizationRequired =
          source.key === "facebook"
            ? connections?.facebook?.authorizationStatus ===
              "needs_reauthorization"
            : source.key === "instagram" &&
              connections?.instagram?.authorizationStatus ===
                "needs_reauthorization";
        const savedWhatsApp =
          source.key === "whatsapp" && Boolean(connections?.whatsapp);
        const whatsappConnecting =
          source.key === "whatsapp" &&
          connections?.whatsapp?.connectionState === "connecting";
        const connectionNeedsAttention =
          reauthorizationRequired ||
          (savedWhatsApp && !connected && !whatsappConnecting);
        const manageMode = connected && !reauthorizationRequired;
        const primaryBusy = sourceBusy && !isDisconnecting;
        const primaryLabel = manageMode
          ? source.key === "whatsapp"
            ? "إعدادات المجموعات"
            : "إدارة الحساب"
          : isLoading
            ? "جارٍ التحقق…"
            : buttonLabel(source.key);
        const primaryIcon: LucideIconName = manageMode
          ? source.key === "whatsapp"
            ? "users"
            : "settings"
          : reauthorizationRequired
            ? "refresh-cw"
            : whatsappConnecting
              ? "clock"
              : "link-2";
        const onPrimaryPress = manageMode
          ? source.key === "whatsapp"
            ? onOpenWhatsAppSetup
            : () => onSourceCardPress(source.key)
          : source.key === "whatsapp"
            ? onConnectWhatsApp
            : () => onSourceAction(source.key);
        const showDisconnect =
          manageMode || (savedWhatsApp && !whatsappConnecting);
        const onDisconnectPress =
          source.key === "whatsapp"
            ? onDisconnectWhatsApp
            : () => onSourceAction(source.key);
        const statusTone =
          primaryBusy || whatsappConnecting
            ? "blue"
            : manageMode
              ? "green"
              : connectionNeedsAttention
                ? "amber"
                : "muted";
        const statusLabel = sourceStatus(source.key);
        const detail = sourceDetail(source.key);
        const detailDirection = sourceDetailWritingDirection(detail);

        const primaryForeground = actionDisabled
          ? colors.disabledForeground
          : manageMode
            ? colors.primary
            : colors.primaryForeground;

        return (
          <View
            key={source.key}
            style={[
              styles.sourceCard,
              compactLayout ? styles.sourceCardStacked : styles.sourceCardWide,
              onboarding && styles.onboardingCard,
              {
                backgroundColor: onboarding ? theme.card : colors.background,
                borderColor: manageMode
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
                manageMode
                  ? "يفتح تفاصيل الحساب"
                  : onboarding && !connected
                    ? `يبدأ ربط الحساب. ${onboardingRequirements[source.key]}`
                    : "يبدأ ربط الحساب"
              }
              accessibilityState={{
                disabled: actionDisabled,
                busy: sourceBusy,
              }}
              onPress={() =>
                manageMode ? onSourceCardPress(source.key) : onPrimaryPress()
              }
              disabled={actionDisabled}
              style={({ pressed }) => [
                styles.sourceIdentity,
                compactLayout && styles.sourceIdentityStacked,
                actionDisabled && styles.disabledSource,
                !actionDisabled && pressed && styles.pressedIdentity,
              ]}
            >
              <View
                style={[
                  styles.sourceIcon,
                  {
                    backgroundColor: onboarding
                      ? colors.secondary
                      : colors.accent,
                  },
                ]}
              >
                <SocialPlatformIcon platform={source.key} size={30} />
              </View>
              <View style={styles.sourceCopy}>
                <View style={styles.sourceTitleLine}>
                  <Text
                    numberOfLines={1}
                    style={[styles.sourceName, { color: colors.foreground }]}
                  >
                    {source.name}
                  </Text>
                  <StatusPill
                    label={statusLabel}
                    tone={statusTone}
                    style={styles.statusPill}
                  />
                </View>
                <Text
                  numberOfLines={detailDirection === "ltr" ? 1 : 2}
                  style={[
                    styles.sourceDescription,
                    {
                      color: reauthorizationRequired
                        ? colors.warning
                        : colors.mutedForeground,
                      writingDirection: detailDirection,
                      textAlign: "right",
                    },
                  ]}
                >
                  {detail ??
                    (onboarding
                      ? onboardingDescriptions[source.key]
                      : source.description)}
                </Text>
                {onboarding && !connected && !isLoading ? (
                  <Text
                    style={[
                      styles.sourceRequirement,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    {onboardingRequirements[source.key]}
                  </Text>
                ) : null}
              </View>
            </Pressable>

            <View
              style={[
                styles.cardActions,
                compactLayout
                  ? styles.cardActionsStacked
                  : styles.cardActionsWide,
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  manageMode
                    ? source.key === "whatsapp"
                      ? "إعدادات مجموعات واتساب"
                      : `إدارة حساب ${source.name}`
                    : primaryLabel
                }
                accessibilityState={{
                  disabled: actionDisabled,
                  busy: primaryBusy,
                }}
                disabled={actionDisabled}
                onPress={onPrimaryPress}
                style={({ pressed }) => [
                  styles.actionButton,
                  compactLayout && styles.primaryCardActionStacked,
                  {
                    borderColor: actionDisabled
                      ? colors.border
                      : manageMode
                        ? colors.controlBorder
                        : colors.primary,
                    backgroundColor: actionDisabled
                      ? colors.disabled
                      : manageMode
                        ? colors.secondary
                        : colors.primary,
                    opacity: !actionDisabled && pressed ? 0.82 : 1,
                  },
                ]}
              >
                {primaryBusy ? (
                  <ActivityIndicator size="small" color={primaryForeground} />
                ) : (
                  <Icon
                    name={primaryIcon}
                    size={15}
                    color={primaryForeground}
                  />
                )}
                <Text
                  numberOfLines={1}
                  style={[styles.actionLabel, { color: primaryForeground }]}
                >
                  {primaryLabel}
                </Text>
              </Pressable>

              {showDisconnect ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`إلغاء ربط ${source.name}`}
                  testID={`source-disconnect-${source.key}`}
                  accessibilityState={{
                    disabled: actionDisabled,
                    busy: isDisconnecting,
                  }}
                  disabled={actionDisabled}
                  onPress={onDisconnectPress}
                  style={({ pressed }) => [
                    styles.actionButton,
                    styles.disconnectCardAction,
                    compactLayout && styles.disconnectCardActionStacked,
                    {
                      borderColor: actionDisabled
                        ? colors.border
                        : colors.controlBorder,
                      backgroundColor: actionDisabled
                        ? colors.disabled
                        : "transparent",
                      opacity: !actionDisabled && pressed ? 0.76 : 1,
                    },
                  ]}
                >
                  {isDisconnecting ? (
                    <ActivityIndicator
                      size="small"
                      color={colors.destructive}
                    />
                  ) : (
                    <Icon
                      name="x-circle"
                      size={15}
                      color={
                        actionDisabled
                          ? colors.disabledForeground
                          : colors.destructive
                      }
                    />
                  )}
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.actionLabel,
                      {
                        color: actionDisabled
                          ? colors.disabledForeground
                          : colors.destructive,
                      },
                    ]}
                  >
                    {isDisconnecting ? "جارٍ الفصل…" : "إلغاء الربط"}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        );
      })}

      {showRefresh ? (
        <View style={styles.refreshRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={refreshLabel}
            accessibilityState={{ disabled: isRefreshing, busy: isRefreshing }}
            disabled={isRefreshing}
            onPress={onRefresh}
            style={({ pressed }) => [
              styles.refreshButton,
              {
                borderColor: colors.controlBorder,
                backgroundColor: isRefreshing
                  ? colors.disabled
                  : onboarding
                    ? theme.card
                    : colors.card,
                opacity: !isRefreshing && pressed ? 0.8 : 1,
              },
            ]}
          >
            {isRefreshing ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <Icon name="refresh-cw" size={15} color={colors.primary} />
            )}
            <Text
              style={[
                styles.refreshLabel,
                {
                  color: isRefreshing
                    ? colors.disabledForeground
                    : colors.primary,
                },
              ]}
            >
              {isRefreshing ? "جارٍ التحديث…" : refreshLabel}
            </Text>
          </Pressable>
          {refreshNotice && !isRefreshing && !readableConnectionError ? (
            <View accessibilityLiveRegion="polite" style={styles.refreshNotice}>
              <Icon name="check-circle" size={15} color={colors.primary} />
              <Text
                style={[
                  styles.refreshNoticeText,
                  { color: colors.mutedForeground },
                ]}
              >
                {refreshNotice}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </Panel>
  );
}

const styles = StyleSheet.create({
  panel: { gap: 12 },
  onboardingPanel: {
    backgroundColor: "transparent",
    borderWidth: 0,
    padding: 0,
    shadowOpacity: 0,
    elevation: 0,
  },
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
    borderRadius: 18,
    padding: 14,
    gap: 12,
  },
  sourceCardStacked: {
    flexDirection: "column",
    alignItems: "stretch",
  },
  sourceCardWide: {
    flexDirection: "row",
    alignItems: "center",
  },
  onboardingCard: { borderRadius: 20 },
  sourceIdentity: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  sourceIdentityStacked: { width: "100%" },
  disabledSource: { opacity: 0.65 },
  pressedIdentity: { opacity: 0.82 },
  sourceIcon: {
    width: 46,
    height: 46,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  sourceCopy: { flex: 1, minWidth: 0, gap: 4 },
  sourceTitleLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexWrap: "nowrap",
  },
  sourceName: {
    fontSize: 16,
    fontWeight: "800",
    textAlign: "right",
    flexShrink: 1,
  },
  statusPill: { flexShrink: 0 },
  sourceDescription: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "right",
  },
  sourceRequirement: {
    fontSize: 11,
    lineHeight: 16,
    fontWeight: "600",
    textAlign: "right",
  },
  cardActions: { gap: 8 },
  cardActionsStacked: {
    width: "100%",
    flexDirection: "row",
    flexWrap: "wrap",
  },
  cardActionsWide: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
  },
  actionButton: {
    borderWidth: 1,
    borderRadius: 13,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  primaryCardActionStacked: { flexGrow: 1.25, flexBasis: 148 },
  disconnectCardAction: { backgroundColor: "transparent" },
  disconnectCardActionStacked: { flexGrow: 1, flexBasis: 108 },
  actionLabel: { fontSize: 13, fontWeight: "800", flexShrink: 1 },
  refreshRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 2,
  },
  refreshButton: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 13,
    paddingHorizontal: 14,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  refreshLabel: { fontSize: 13, fontWeight: "800" },
  refreshNotice: {
    flex: 1,
    minWidth: 180,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  refreshNoticeText: {
    flexShrink: 1,
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right",
  },
  error: { fontSize: 13, lineHeight: 20, textAlign: "right" },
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
