import React from "react";
import { whatsAppSessionState } from "@/lib/sources-status";
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { StatusPill } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { formatArabicGroupsGenitive } from "@/lib/formatting";

export type WhatsAppConnectionCheckResult = {
  tone: "success" | "error";
  message: string;
};

interface WhatsAppConnectionSheetProps {
  visible: boolean;
  accountName?: string | null;
  groupCount?: number;
  connectionState?: string | null;
  unavailable: boolean;
  checking: boolean;
  checked: boolean;
  onCheckConnection: () => void;
  onReconnect: () => void;
  onDisconnect: () => void;
  onClose: () => void;
}

export function WhatsAppConnectionSheet({
  visible,
  accountName,
  groupCount,
  connectionState,
  unavailable,
  checking,
  checked,
  onCheckConnection,
  onReconnect,
  onDisconnect,
  onClose,
}: WhatsAppConnectionSheetProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const displayIdentity = accountName?.trim() || "حساب واتساب المرتبط";
  const looksLikePhone = /^\+?[\d\s\-()]{6,}$/.test(displayIdentity);

  if (!visible) return null;
  const state = whatsAppSessionState(connectionState, checking, unavailable);
  const result: WhatsAppConnectionCheckResult | null =
    state === "unknown"
      ? {
          tone: "error",
          message: "تعذّر التحقق من الجلسة. تحقق من الاتصال ثم أعد الفحص.",
        }
      : state === "inactive"
        ? {
            tone: "error",
            message: "جلسة واتساب غير نشطة حاليًا وتحتاج إلى إعادة ربط.",
          }
        : state === "connected" && checked
          ? { tone: "success", message: "تم التحقق من اتصال الجلسة." }
          : null;
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.root,
          {
            paddingTop: insets.top + 6,
            paddingHorizontal: Math.max(insets.left, insets.right),
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إغلاق إدارة اتصال واتساب"
          onPress={onClose}
          style={[styles.backdrop, { backgroundColor: colors.overlay }]}
        />
        <View
          accessibilityViewIsModal
          style={[
            styles.sheet,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              paddingBottom: Math.max(20, insets.bottom + 12),
            },
          ]}
        >
          <View style={[styles.handle, { backgroundColor: colors.border }]} />
          <View style={styles.header}>
            <Text style={[styles.title, { color: colors.foreground }]}>
              إدارة اتصال واتساب
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إغلاق"
              hitSlop={8}
              onPress={onClose}
              style={({ pressed }) => [
                styles.closeButton,
                {
                  backgroundColor: colors.secondary,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Icon name="x" size={18} color={colors.foreground} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={{ gap: 14 }}>
            <View
              style={[
                styles.identityCard,
                {
                  backgroundColor: colors.background,
                  borderColor: colors.border,
                },
              ]}
            >
              <View style={styles.identityMain}>
                <View
                  style={[
                    styles.phoneBadge,
                    { backgroundColor: colors.accent },
                  ]}
                >
                  <Icon
                    name="phone"
                    size={18}
                    color={colors.accentForeground}
                  />
                </View>
                <View style={styles.identityCopy}>
                  <Text
                    style={[styles.identityTitle, { color: colors.foreground }]}
                  >
                    حساب واتساب للأعمال
                  </Text>
                  <Text
                    style={[
                      styles.identitySubtitle,
                      {
                        color: colors.mutedForeground,
                        writingDirection: looksLikePhone ? "ltr" : "rtl",
                      },
                    ]}
                    numberOfLines={2}
                  >
                    {displayIdentity}
                  </Text>
                </View>
              </View>
              <StatusPill
                label={
                  state === "connected"
                    ? "متصل"
                    : state === "inactive"
                      ? "غير متصل"
                      : checking
                        ? "جارٍ الفحص"
                        : state === "connecting"
                          ? "بانتظار الربط"
                          : "غير مؤكّد"
                }
                tone={
                  state === "connected"
                    ? "green"
                    : state === "inactive"
                      ? "red"
                      : "amber"
                }
              />
            </View>

            {state === "connected" ? (
              <Text
                style={[styles.helperText, { color: colors.mutedForeground }]}
              >
                {groupCount === undefined
                  ? "الجلسة نشطة. حالة المجموعات غير متاحة حاليًا."
                  : groupCount
                    ? `الجلسة نشطة ومرتبطة بـ ${formatArabicGroupsGenitive(groupCount)}.`
                    : "الجلسة نشطة ولم يتم اختيار مجموعات بعد."}
              </Text>
            ) : null}
            {result ? (
              <View
                accessibilityRole={result.tone === "error" ? "alert" : "text"}
                accessibilityLiveRegion={
                  result.tone === "success" ? "polite" : undefined
                }
                style={[
                  styles.checkBanner,
                  {
                    backgroundColor:
                      result.tone === "error"
                        ? colors.destructiveSoft
                        : colors.accent,
                    borderColor:
                      result.tone === "error"
                        ? colors.destructive
                        : colors.primary,
                  },
                ]}
              >
                <Icon
                  name={
                    result.tone === "error" ? "alert-circle" : "check-circle"
                  }
                  size={16}
                  color={
                    result.tone === "error"
                      ? colors.destructive
                      : colors.accentForeground
                  }
                />
                <Text
                  style={[
                    styles.checkBannerText,
                    {
                      color:
                        result.tone === "error"
                          ? colors.destructive
                          : colors.accentForeground,
                    },
                  ]}
                >
                  {result.message}
                </Text>
              </View>
            ) : null}

            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                disabled={checking}
                onPress={onCheckConnection}
                style={({ pressed }) => [
                  styles.actionRow,
                  {
                    backgroundColor: colors.background,
                    borderColor: colors.controlBorder,
                    opacity: checking ? 0.6 : pressed ? 0.84 : 1,
                  },
                ]}
              >
                <View style={styles.actionRowStart}>
                  {checking ? (
                    <ActivityIndicator size="small" color={colors.primary} />
                  ) : (
                    <Icon name="refresh-cw" size={16} color={colors.primary} />
                  )}
                  <Text
                    style={[styles.actionLabel, { color: colors.foreground }]}
                  >
                    {checking ? "جارٍ فحص حالة الاتصال…" : "فحص حالة الاتصال"}
                  </Text>
                </View>
                <Icon
                  name="chevron-left"
                  size={16}
                  color={colors.mutedForeground}
                />
              </Pressable>

              <Pressable
                accessibilityRole="button"
                disabled={checking}
                onPress={onReconnect}
                style={({ pressed }) => [
                  styles.actionRow,
                  {
                    backgroundColor: colors.background,
                    borderColor: colors.controlBorder,
                    opacity: pressed ? 0.84 : 1,
                  },
                ]}
              >
                <View style={styles.actionRowStart}>
                  <Icon name="link-2" size={16} color={colors.blue} />
                  <Text
                    style={[styles.actionLabel, { color: colors.foreground }]}
                  >
                    {state === "inactive"
                      ? "إعادة ربط واتساب"
                      : state === "connecting"
                        ? "متابعة ربط واتساب"
                        : "إعادة الربط أو تغيير الرقم"}
                  </Text>
                </View>
                <Icon
                  name="chevron-left"
                  size={16}
                  color={colors.mutedForeground}
                />
              </Pressable>

              <Pressable
                accessibilityRole="button"
                disabled={checking}
                onPress={onDisconnect}
                style={({ pressed }) => [
                  styles.actionRow,
                  {
                    backgroundColor: colors.destructiveSoft,
                    borderColor: colors.destructive,
                    opacity: pressed ? 0.84 : 1,
                  },
                ]}
              >
                <View style={styles.actionRowStart}>
                  <Icon name="log-out" size={16} color={colors.destructive} />
                  <Text
                    style={[styles.actionLabel, { color: colors.destructive }]}
                  >
                    إلغاء ربط واتساب
                  </Text>
                </View>
                <Icon
                  name="chevron-left"
                  size={16}
                  color={colors.destructive}
                />
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    // Web inherits `dir="rtl"` from the root document; RNW rejects this key.
    ...(Platform.OS === "web" ? {} : { direction: "rtl" as const }),
    justifyContent: "flex-end",
  },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  sheet: {
    maxHeight: "100%",
    flexShrink: 1,
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    borderTopStartRadius: 24,
    borderTopEndRadius: 24,
    borderTopWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 10,
    gap: 14,
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 999,
    alignSelf: "center",
    marginBottom: 2,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  title: {
    fontSize: 16,
    fontWeight: "800",
    textAlign: "right",
  },
  closeButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  identityCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  identityMain: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
    minWidth: 0,
  },
  phoneBadge: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  identityCopy: {
    flex: 1,
    minWidth: 0,
    alignItems: "flex-start",
    gap: 2,
  },
  identityTitle: {
    fontSize: 14,
    fontWeight: "800",
    textAlign: "right",
  },
  identitySubtitle: {
    fontSize: 12,
    fontWeight: "600",
    textAlign: "right",
  },
  helperText: {
    fontSize: 12,
    lineHeight: 20,
    textAlign: "right",
  },
  checkBanner: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  checkBannerText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 19,
    fontWeight: "700",
    textAlign: "right",
  },
  actions: {
    gap: 9,
  },
  actionRow: {
    minHeight: 48,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  actionRowStart: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  actionLabel: {
    fontSize: 14,
    fontWeight: "800",
    textAlign: "right",
  },
});
