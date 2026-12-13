import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { LINK_REVIEW_UNDO_WINDOW_MS } from "@/lib/whatsapp-link-review-copy";
import type { GroupMessagesInlineNotice } from "./WhatsAppGroupWorkspaceModal";

// Only the decorative line ticks. The live text and message list stay stable.
function UndoProgress({ start, color }: { start: number; color: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, [start]);
  const fraction = Math.max(
    0,
    Math.min(1, 1 - (now - start) / LINK_REVIEW_UNDO_WINDOW_MS),
  );
  return (
    <View accessible={false} style={styles.track}>
      <View
        style={{
          backgroundColor: color,
          height: 3,
          width: `${100 * fraction}%`,
        }}
      />
    </View>
  );
}

export function WhatsAppWorkspaceNotice({
  notice,
  onDismiss,
  undoStart,
  bottom,
  disabled,
}: {
  notice: GroupMessagesInlineNotice;
  onDismiss: () => void;
  undoStart?: number;
  bottom: number;
  disabled?: boolean;
}) {
  const colors = useColors();
  const { width, fontScale } = useWindowDimensions();
  const { tone, message, actionLabel, onAction } = notice;
  const palette = {
    success: [colors.accent, colors.primary, "check-circle"],
    info: [colors.blueSoft, colors.blue, "info"],
    warning: [colors.warningSoft, colors.warning, "alert-circle"],
    error: [colors.destructiveSoft, colors.destructive, "x-circle"],
  } as const;
  const [fill, stroke, icon] = palette[tone];
  const stacked = !!onAction && width / fontScale < (undoStart ? 300 : 380);
  const action =
    actionLabel && onAction ? (
      <Pressable
        accessibilityRole="button"
        accessibilityHint={
          undoStart ? "متاح لمدة خمس ثوانٍ بعد الحفظ" : undefined
        }
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onAction}
        style={({ pressed }) => [
          styles.action,
          {
            backgroundColor: colors.card,
            borderColor: stroke,
            opacity: disabled ? 0.55 : pressed ? 0.75 : 1,
          },
        ]}
      >
        <Text style={[styles.actionText, { color: colors.foreground }]}>
          {actionLabel}
        </Text>
      </Pressable>
    ) : null;
  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: fill,
          borderColor: stroke,
          marginBottom: Math.max(6, bottom),
        },
      ]}
    >
      <View style={styles.row}>
        <Icon
          name={icon}
          size={18}
          color={tone === "success" ? colors.accentForeground : stroke}
        />
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion={tone === "error" ? "assertive" : "polite"}
          style={[styles.message, { color: colors.foreground }]}
        >
          {message}
        </Text>
        {!stacked && action}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إخفاء الإشعار"
          onPress={onDismiss}
          style={styles.close}
        >
          <Icon name="x" size={18} color={colors.foreground} />
        </Pressable>
      </View>
      {stacked && <View style={styles.secondRow}>{action}</View>}
      {undoStart !== undefined && (
        <UndoProgress start={undoStart} color={stroke} />
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  card: {
    marginHorizontal: 10,
    marginTop: 4,
    borderWidth: 1,
    borderRadius: 14,
    overflow: "hidden",
    paddingVertical: 4,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    gap: 6,
  },
  message: {
    flex: 1,
    textAlign: "right",
    fontSize: 14,
    fontWeight: "700",
    lineHeight: 21,
  },
  close: {
    height: 44,
    width: 44,
    justifyContent: "center",
    alignItems: "center",
  },
  action: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    maxWidth: "48%",
  },
  secondRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingHorizontal: 9,
    paddingBottom: 4,
  },
  actionText: { fontWeight: "800", fontSize: 13, textAlign: "center" },
  track: { position: "absolute", bottom: 0, start: 0, end: 0, height: 3 },
});
