import React from "react";
import {
  ActivityIndicator,
  Modal,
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
  groupCount: number;
  checking: boolean;
  checkResult?: WhatsAppConnectionCheckResult | null;
  onCheckConnection: () => void;
  onReconnect: () => void;
  onDisconnect: () => void;
  onClose: () => void;
}

export function WhatsAppConnectionSheet({
  visible,
  accountName,
  groupCount,
  checking,
  checkResult = null,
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

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.root}>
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
                style={[styles.phoneBadge, { backgroundColor: colors.accent }]}
              >
                <Icon name="phone" size={18} color={colors.accentForeground} />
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
                  numberOfLines={1}
                >
                  {displayIdentity}
                </Text>
              </View>
            </View>
            <StatusPill label="متصل" tone="green" />
          </View>

          <Text style={[styles.helperText, { color: colors.mutedForeground }]}>
            {groupCount > 0
              ? `الجلسة نشطة ومرتبطة حاليًا بـ ${formatArabicGroupsGenitive(groupCount)}. يمكنك فحص الجلسة أو تغيير الرقم أو إلغاء الربط في أي وقت.`
              : "الجلسة نشطة ولم يتم اختيار مجموعات بعد. يمكنك فحص الجلسة أو تغيير الرقم أو إلغاء الربط في أي وقت."}
          </Text>

          {checkResult ? (
            <View
              accessibilityRole={
                checkResult.tone === "error" ? "alert" : "text"
              }
              accessibilityLiveRegion={
                checkResult.tone === "success" ? "polite" : undefined
              }
              style={[
                styles.checkBanner,
                {
                  backgroundColor:
                    checkResult.tone === "error"
                      ? colors.destructiveSoft
                      : colors.accent,
                  borderColor:
                    checkResult.tone === "error"
                      ? colors.destructive
                      : colors.primary,
                },
              ]}
            >
              <Icon
                name={
                  checkResult.tone === "error" ? "alert-circle" : "check-circle"
                }
                size={16}
                color={
                  checkResult.tone === "error"
                    ? colors.destructive
                    : colors.accentForeground
                }
              />
              <Text
                style={[
                  styles.checkBannerText,
                  {
                    color:
                      checkResult.tone === "error"
                        ? colors.destructive
                        : colors.accentForeground,
                  },
                ]}
              >
                {checkResult.message}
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
                  إعادة الربط أو تغيير الرقم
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
              <Icon name="chevron-left" size={16} color={colors.destructive} />
            </Pressable>
          </View>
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
    width: 40,
    height: 40,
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
