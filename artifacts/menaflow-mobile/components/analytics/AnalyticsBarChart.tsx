import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { useColors } from "@/hooks/useColors";
import { formatArabicNumber } from "@/lib/formatting";

export type AnalyticsChartValue = {
  label: string;
  value: number | null;
  incomplete?: boolean;
};

export function AnalyticsBarChart({
  values,
  caption,
}: {
  values: readonly AnalyticsChartValue[];
  caption: string;
}) {
  const colors = useColors();
  const usable = values
    .map((item) => item.value)
    .filter((value): value is number => value !== null && value >= 0);
  if (usable.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={[styles.caption, { color: colors.mutedForeground }]}>
          لا توجد نقاط متاحة كفاية لعرض هذا المؤشر بعد.
        </Text>
      </View>
    );
  }
  // `Math.max(...usable)` blows the stack for long custom ranges; reduce keeps
  // the chart linear in the number of buckets.
  const maximum = usable.reduce((max, value) => Math.max(max, value), 0);
  return (
    <View>
      <Text style={[styles.caption, { color: colors.mutedForeground }]}>
        {caption}
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
      >
        {values.map((item, index) => {
          const barHeight =
            item.value === null || item.value < 0
              ? 0
              : maximum === 0
                ? 4
                : Math.max(4, (item.value / maximum) * 112);
          return (
            <View
              key={`${item.label}:${index}`}
              accessible
              accessibilityRole="text"
              accessibilityLabel={`${item.label}: ${item.value === null ? "لا توجد مقارنة صالحة" : formatArabicNumber(item.value)}${item.incomplete ? ", بيانات جزئية" : ""}`}
              style={styles.bucket}
            >
              <Text
                numberOfLines={1}
                style={[styles.value, { color: colors.foreground }]}
              >
                {item.value === null
                  ? "—"
                  : formatArabicNumber(Math.round(item.value))}
              </Text>
              <View
                style={[styles.barTrack, { backgroundColor: colors.secondary }]}
              >
                {item.value !== null && item.value >= 0 ? (
                  <View
                    style={[
                      styles.bar,
                      {
                        height: barHeight,
                        backgroundColor: item.incomplete
                          ? colors.warning
                          : colors.primary,
                      },
                    ]}
                  />
                ) : null}
              </View>
              <Text
                numberOfLines={1}
                style={[styles.label, { color: colors.mutedForeground }]}
              >
                {item.label}
              </Text>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  empty: { minHeight: 96, justifyContent: "center" },
  row: {
    flexDirection: "row",
    gap: 14,
    paddingVertical: 12,
    paddingHorizontal: 2,
  },
  bucket: {
    width: 76,
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
  },
  value: { fontSize: 12, fontWeight: "700", maxWidth: "100%" },
  barTrack: {
    height: 120,
    width: 34,
    borderRadius: 10,
    justifyContent: "flex-end",
    overflow: "hidden",
  },
  bar: { width: "100%", borderRadius: 10 },
  label: { fontSize: 12, fontWeight: "600" },
  caption: { fontSize: 12, lineHeight: 18, textAlign: "right" },
});
