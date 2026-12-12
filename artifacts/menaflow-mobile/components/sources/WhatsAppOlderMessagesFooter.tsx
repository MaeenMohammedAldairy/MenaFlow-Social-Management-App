import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { formatArabicNumber as num } from "@/lib/formatting";
import { WHATSAPP_GROUP_MESSAGES_PAGE_SIZE } from "@/lib/whatsapp-group-messages-cache";

type Props = {
  count: number;
  total: number;
  oldestDay?: string;
  filtered: boolean;
  hasMore: boolean;
  loading: boolean;
  refreshing: boolean;
  error?: string | null;
  onLoadMore: () => void;
};

function loadLabel(remaining: number) {
  const next = Math.min(WHATSAPP_GROUP_MESSAGES_PAGE_SIZE, remaining);
  if (!next) return "تحميل رسائل أقدم";
  if (next === 1) return "تحميل رسالة أقدم";
  if (next === 2) return "تحميل رسالتين أقدم";
  return `تحميل ${num(next)} ${next <= 10 ? "رسائل" : "رسالة"} أقدم`;
}

export function WhatsAppOlderMessagesFooter({
  count,
  total,
  oldestDay,
  filtered,
  hasMore,
  loading,
  refreshing,
  error,
  onLoadMore,
}: Props) {
  const colors = useColors();
  // The cursor, not a potentially stale total, determines whether another page exists.
  const remaining = Math.max(0, total - count);
  const knownTotal = remaining > 0 && hasMore;
  const percent = knownTotal
    ? Math.min(99, Math.round((count / total) * 100))
    : 0;
  const busy = loading || refreshing;
  const failure = busy ? null : error || null;
  const label = loading
    ? "جارٍ تحميل رسائل أقدم…"
    : refreshing
      ? "جارٍ تحديث الرسائل…"
      : failure
        ? "إعادة المحاولة"
        : loadLabel(remaining);
  const title = filtered ? "نهاية النتائج" : "وصلت إلى بداية السجل المحفوظ";
  const summary = knownTotal
    ? `تم عرض ${num(count)} من ${num(total)} رسالة`
    : `الرسائل المعروضة: ${num(count)}`;
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: colors.card, borderColor: colors.border },
      ]}
    >
      {!hasMore && !failure && (
        <View style={styles.done}>
          <Icon name="check-circle" size={21} color={colors.primary} />
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.title, { color: colors.foreground }]}
          >
            {title}
          </Text>
        </View>
      )}
      {hasMore && (
        <View style={styles.row}>
          <Text style={[styles.title, { color: colors.foreground }]}>
            {summary}
          </Text>
          {knownTotal && (
            <Text
              style={[
                styles.percent,
                {
                  color: colors.accentForeground,
                  backgroundColor: colors.accent,
                },
              ]}
            >
              {num(percent)}٪
            </Text>
          )}
        </View>
      )}
      {/* Replace the metadata on failure so retry stays within the visible footer. */}
      {failure ? (
        <View
          style={[styles.error, { backgroundColor: colors.destructiveSoft }]}
        >
          <Icon name="alert-circle" color={colors.destructive} size={18} />
          <Text
            accessibilityRole="alert"
            style={[styles.meta, { color: colors.foreground }]}
          >
            {failure}
          </Text>
        </View>
      ) : (
        <View style={hasMore && styles.progress}>
          {knownTotal && (
            <View
              accessibilityRole="progressbar"
              accessibilityLabel="تقدّم عرض الرسائل المحفوظة"
              accessibilityValue={{
                min: 0,
                max: total,
                now: count,
                text: summary,
              }}
              style={[styles.track, { backgroundColor: colors.border }]}
            >
              <View
                style={[
                  styles.fill,
                  {
                    width: `${(count / total) * 100}%`,
                    backgroundColor: colors.primary,
                  },
                ]}
              />
            </View>
          )}
          <View style={styles.row}>
            {oldestDay ? (
              <View style={styles.date}>
                <Icon
                  name="calendar"
                  size={15}
                  color={colors.mutedForeground}
                />
                <Text style={[styles.meta, { color: colors.mutedForeground }]}>
                  أقدم رسالة: {oldestDay}
                </Text>
              </View>
            ) : null}
            {knownTotal || !hasMore ? (
              <Text style={[styles.meta, { color: colors.mutedForeground }]}>
                {knownTotal ? `المتبقي: ${num(remaining)}` : summary}
              </Text>
            ) : null}
          </View>
        </View>
      )}
      {hasMore && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ busy, disabled: busy }}
          disabled={busy}
          onPress={onLoadMore}
          style={({ pressed }) => [
            styles.action,
            {
              borderColor: colors.primary,
              backgroundColor: pressed || busy ? colors.accent : colors.card,
            },
          ]}
        >
          {busy ? (
            <ActivityIndicator size="small" color={colors.primary} />
          ) : (
            <Icon
              name={failure ? "refresh-cw" : "chevron-down"}
              size={19}
              color={colors.primary}
            />
          )}
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.title, { color: colors.accentForeground }]}
          >
            {label}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 540,
    padding: 14,
    gap: 10,
    borderWidth: 1,
    borderRadius: 16,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 6,
  },
  title: {
    fontSize: 14,
    fontWeight: "800",
    flexShrink: 1,
    textAlign: "center",
  },
  percent: {
    fontSize: 13,
    fontWeight: "700",
    paddingHorizontal: 10,
    paddingVertical: 2,
    borderRadius: 20,
  },
  progress: { minHeight: 48, justifyContent: "center", gap: 10 },
  track: {
    height: 6,
    borderRadius: 3,
    overflow: "hidden",
    alignItems: "flex-start",
  },
  fill: { height: "100%", borderRadius: 3 },
  date: { flexDirection: "row", gap: 5, alignItems: "center", flexShrink: 1 },
  meta: { fontSize: 13, flexShrink: 1, textAlign: "right" },
  error: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
  },
  done: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  action: {
    width: "100%",
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderWidth: 1.5,
    borderRadius: 12,
  },
});
