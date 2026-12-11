import React from "react";
import { View } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import {
  LucideIcon as Icon,
  type LucideIconName,
} from "@/components/LucideIcon";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { useColors } from "@/hooks/useColors";
import { formatArabicNumber } from "@/lib/formatting";
import { METRIC_ROWS } from "@/lib/post-detail-helpers";
import { platformLabel } from "@/lib/content-utils";
import {
  engagementRateByReach,
  metricErrorLabel,
  metricsFreshness,
  type PostMetricSnapshot,
} from "@/lib/post-engagement";
import { styles } from "./content-styles";

/**
 * Section heading with a small icon badge, so the six panels read as distinct
 * blocks (text, media, publishing, engagement…) instead of one long stack of
 * identically-titled cards. `destructive` recolors badge and title for the
 * delete panel.
 */
export function DetailsSectionHeader({
  icon,
  title,
  destructive = false,
}: {
  icon: LucideIconName;
  title: string;
  destructive?: boolean;
}) {
  const colors = useColors();
  return (
    <View style={styles.detailsSectionHeader}>
      <View
        style={[
          styles.detailsSectionIcon,
          {
            backgroundColor: destructive
              ? colors.destructiveSoft
              : colors.accent,
          },
        ]}
      >
        <Icon
          name={icon}
          size={17}
          color={destructive ? colors.destructive : colors.primary}
        />
      </View>
      <Text
        style={[
          styles.detailsSectionTitleText,
          { color: destructive ? colors.destructive : colors.foreground },
        ]}
      >
        {title}
      </Text>
    </View>
  );
}

export function MetaRow({
  label,
  value,
  colors,
  icon,
  divided = false,
  ltr = false,
}: {
  label: string;
  value: string;
  colors: ReturnType<typeof useColors>;
  icon: LucideIconName;
  divided?: boolean;
  ltr?: boolean;
}) {
  return (
    <View
      style={[
        styles.detailsMetaRow,
        divided
          ? { borderBottomWidth: 1, borderBottomColor: colors.border }
          : null,
      ]}
    >
      <View style={styles.dateChip}>
        <View
          style={[styles.metaRowIcon, { backgroundColor: colors.secondary }]}
        >
          <Icon name={icon} size={15} color={colors.mutedForeground} />
        </View>
        <Text
          style={[styles.detailsMetaLabel, { color: colors.mutedForeground }]}
        >
          {label}
        </Text>
      </View>
      <Text
        selectable
        style={[
          styles.detailsMetaValue,
          { color: colors.foreground },
          ltr ? { writingDirection: "ltr" as const } : null,
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

export function EngagementCard({
  metric,
  colors,
}: {
  metric: PostMetricSnapshot;
  colors: ReturnType<typeof useColors>;
}) {
  const engagementRate = engagementRateByReach(metric);
  const rows = METRIC_ROWS.flatMap(({ key, label, icon }) => {
    const value = metric[key];
    return typeof value === "number" && value >= 0
      ? [{ key, label, value, icon }]
      : [];
  });
  const freshness = metricsFreshness(metric, Date.now(), { hasValues: rows.length > 0 });
  return (
    <View
      style={[
        styles.detailsEngagementCard,
        {
          borderColor: colors.border,
          backgroundColor: colors.background,
        },
      ]}
    >
      <View style={styles.detailsChannelHeader}>
        <SocialPlatformIcon platform={metric.channel} size={18} />
        <Text style={[styles.detailsChannelName, { color: colors.foreground }]}>
          {platformLabel(metric.channel)}
        </Text>
        {freshness.label ? (
          <View
            style={[
              styles.metaChip,
              {
                backgroundColor: freshness.stale
                  ? colors.warningSoft
                  : colors.secondary,
                borderColor: freshness.stale ? colors.warning : colors.border,
              },
            ]}
          >
            <Icon
              name="clock"
              size={12}
              color={freshness.stale ? colors.warning : colors.mutedForeground}
            />
            <Text
              style={[
                styles.metaChipText,
                {
                  color: freshness.stale
                    ? colors.warning
                    : colors.mutedForeground,
                },
              ]}
            >
              {freshness.label}
            </Text>
          </View>
        ) : null}
      </View>
      {rows.length === 0 ? (
        <Text
          style={[styles.detailsCaption, { color: colors.mutedForeground }]}
        >
          {metric.error
            ? metricErrorLabel(metric.error)
            : "لم تُرجع المنصة أرقام تفاعل بعد."}
        </Text>
      ) : (
        <View style={styles.detailsMetricGrid}>
          {rows.map((row) => (
            <View
              key={row.key}
              accessible
              accessibilityLabel={`${row.label}: ${formatArabicNumber(row.value)}`}
              style={[
                styles.detailsMetric,
                {
                  borderColor: colors.border,
                  backgroundColor: colors.card,
                },
              ]}
            >
              <View
                style={[
                  styles.detailsMetricIconWrap,
                  { backgroundColor: colors.accent },
                ]}
              >
                <Icon name={row.icon} size={14} color={colors.primary} />
              </View>
              <Text
                style={[
                  styles.detailsMetricValue,
                  { color: colors.foreground },
                ]}
              >
                {formatArabicNumber(row.value)}
              </Text>
              <Text
                style={[
                  styles.detailsMetricLabel,
                  { color: colors.mutedForeground },
                ]}
              >
                {row.label}
              </Text>
            </View>
          ))}
        </View>
      )}
      {engagementRate !== null ? (
        <View
          style={[styles.engagementRateRow, { borderTopColor: colors.border }]}
        >
          <Text
            style={[
              styles.detailsMetricLabel,
              { color: colors.mutedForeground },
            ]}
          >
            معدل التفاعل حسب الوصول
          </Text>
          <Text style={[styles.engagementRateValue, { color: colors.primary }]}>
            {formatArabicNumber(Number(engagementRate.toFixed(1)))}٪
          </Text>
        </View>
      ) : null}
    </View>
  );
}
