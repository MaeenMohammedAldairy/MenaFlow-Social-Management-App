import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import {
  getGetPostAnalyticsHistoryQueryKey,
  getPostAnalyticsHistory,
  type GetPostAnalyticsHistoryParams,
  type PostAnalyticsPublication,
  type PostMetricHistoryPoint,
} from "@workspace/api-client-react";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { EmptyState, Panel, SectionTitle } from "@/components/Ui";
import { isLocalAuthDisabled } from "@/constants/auth";
import { useColors } from "@/hooks/useColors";
import {
  formatArabicDate,
  formatArabicDateTime,
  formatArabicNumber,
} from "@/lib/formatting";
import { AnalyticsBarChart } from "./AnalyticsBarChart";

type MetricName = PostMetricHistoryPoint["name"];
const METRICS: readonly { value: MetricName; label: string }[] = [
  { value: "reach", label: "الوصول" },
  { value: "impressions", label: "الظهور" },
  { value: "video_views", label: "مشاهدات الفيديو" },
  { value: "likes", label: "الإعجابات" },
  { value: "comments", label: "التعليقات" },
  { value: "shares", label: "المشاركات" },
  { value: "saves", label: "الحفظ" },
  { value: "clicks", label: "النقرات" },
];
const AVAILABILITY_LABELS: Record<string, string> = {
  available: "قيمة متاحة",
  unsupported: "غير مدعوم على هذه المنصة",
  unavailable: "لم تُرجع المنصة قيمة",
  failed: "فشلت هذه المحاولة",
  not_collected: "لم يُجمع في هذا المسار",
};
const PLATFORM_LABELS: Record<string, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
};

function latestForMetric(
  rows: readonly PostMetricHistoryPoint[],
  name: MetricName,
): PostMetricHistoryPoint | null {
  return (
    rows
      .filter((row) => row.name === name)
      .sort((a, b) => b.collectedAt.localeCompare(a.collectedAt))[0] ?? null
  );
}

function dailyReadings(
  publication: PostAnalyticsPublication,
  metric: MetricName,
) {
  const byDay = new Map<string, PostMetricHistoryPoint>();
  for (const row of publication.metrics.filter(
    (item) => item.name === metric,
  )) {
    const day = row.collectedAt.slice(0, 10);
    const old = byDay.get(day);
    if (!old || old.collectedAt < row.collectedAt) byDay.set(day, row);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, row]) => ({
      label: day.slice(5),
      value: row.availability === "available" ? row.value : null,
      incomplete: row.availability !== "available",
    }));
}

function latestSuccessTime(
  publication: PostAnalyticsPublication,
): string | null {
  const times = publication.metrics
    .filter(
      (row) =>
        row.availability === "available" || row.availability === "unavailable",
    )
    .map((row) => row.collectedAt)
    .sort();
  return times.at(-1) ?? null;
}

export function PostAnalyticsHistoryPanel({
  postId,
  userId,
}: {
  postId: string;
  userId: string | null;
}) {
  const colors = useColors();
  const [days, setDays] = useState<"7" | "30" | "90">("30");
  const [channel, setChannel] = useState<"all" | "facebook" | "instagram">(
    "all",
  );
  const [accountId, setAccountId] = useState("all");
  const [metric, setMetric] = useState<MetricName>("reach");
  const from = useMemo(
    () => new Date(Date.now() - Number(days) * 86_400_000).toISOString(),
    [days],
  );
  const params = useMemo<GetPostAnalyticsHistoryParams>(
    () => ({
      from,
      to: new Date().toISOString(),
      ...(channel === "all" ? {} : { channel }),
      ...(accountId === "all" ? {} : { accountId }),
    }),
    [from, channel, accountId],
  );
  const query = useQuery({
    queryKey: [
      ...getGetPostAnalyticsHistoryQueryKey(postId, params),
      userId ?? "local",
    ],
    queryFn: () => getPostAnalyticsHistory(postId, params),
    enabled: Boolean(postId) && (isLocalAuthDisabled || Boolean(userId)),
    staleTime: 60_000,
  });
  const publications = query.data?.publications ?? [];

  const chips = <T extends string>(
    options: readonly { value: T; label: string }[],
    selected: T,
    onSelect: (value: T) => void,
  ) => (
    <View style={styles.chips}>
      {options.map((option) => (
        <Pressable
          key={option.value}
          accessibilityRole="button"
          accessibilityState={{ selected: selected === option.value }}
          onPress={() => onSelect(option.value)}
          style={[
            styles.chip,
            {
              backgroundColor:
                selected === option.value ? colors.primary : colors.secondary,
              borderColor:
                selected === option.value ? colors.primary : colors.border,
            },
          ]}
        >
          <Text
            style={[
              styles.chipLabel,
              {
                color:
                  selected === option.value
                    ? colors.primaryForeground
                    : colors.foreground,
              },
            ]}
          >
            {option.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );

  return (
    <>
      <SectionTitle title="السجل التاريخي للأداء" />
      <Panel>
        <Text style={[styles.caption, { color: colors.mutedForeground }]}>
          كل قراءة مرتبطة بحساب النشر الفعلي. المحور الزمني هو وقت الجمع؛ لا
          تُنشأ نقاط قبل أول قراءة محفوظة.
        </Text>
        {chips(
          [
            { value: "7" as const, label: "7 أيام" },
            { value: "30" as const, label: "30 يوماً" },
            { value: "90" as const, label: "90 يوماً" },
          ],
          days,
          setDays,
        )}
        {chips(
          [
            { value: "all" as const, label: "كل المنصات" },
            { value: "facebook" as const, label: "Facebook" },
            { value: "instagram" as const, label: "Instagram" },
          ],
          channel,
          (value) => {
            setChannel(value);
            setAccountId("all");
          },
        )}
        {publications.length > 1
          ? chips(
              [
                { value: "all", label: "كل الحسابات" },
                ...publications.map((publication) => ({
                  value: publication.accountId,
                  label: `${PLATFORM_LABELS[publication.channel]} · ${publication.accountId}`,
                })),
              ],
              accountId,
              setAccountId,
            )
          : null}
        {chips(METRICS, metric, setMetric)}

        {query.isLoading ? (
          <Text style={[styles.caption, { color: colors.mutedForeground }]}>
            جارٍ تحميل سجل اللقطات…
          </Text>
        ) : query.isError ? (
          <View style={styles.errorBlock}>
            <Text style={[styles.caption, { color: colors.destructive }]}>
              تعذّر تحميل السجل التاريخي.
            </Text>
            <Pressable
              onPress={() => void query.refetch()}
              accessibilityRole="button"
            >
              <Text style={[styles.retry, { color: colors.primary }]}>
                إعادة المحاولة
              </Text>
            </Pressable>
          </View>
        ) : publications.length === 0 ? (
          <EmptyState
            icon="bar-chart-2"
            title="لا يوجد سجل تاريخي لهذه الفترة"
            body="قد توجد قراءة حالية في بطاقة المنشور أعلاه، لكن لا توجد نقاط محفوظة في الفترة المحددة. لا نفترض تاريخاً سابقاً."
          />
        ) : (
          <>
            {query.data?.truncated ? (
              <Text style={[styles.caption, { color: colors.warning }]}>
                عُرض جزء من النقاط فقط بسبب حد الاستجابة. اختر فترة أقصر أو حساباً
                محدداً.
              </Text>
            ) : null}
            {publications.map((publication) => {
              const lastSuccess = latestSuccessTime(publication);
              return (
                <View
                  key={publication.id}
                  style={[styles.publication, { borderColor: colors.border }]}
                >
                  <View style={styles.publicationHeading}>
                    <View>
                      <Text
                        style={[styles.title, { color: colors.foreground }]}
                      >
                        {PLATFORM_LABELS[publication.channel]} ·{" "}
                        {publication.accountId}
                      </Text>
                      <Text
                        style={[
                          styles.caption,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        {publication.syncStatus === "failed"
                          ? "آخر محاولة فشلت"
                          : publication.syncStatus === "success"
                            ? "آخر محاولة نجحت"
                            : "لم تبدأ المزامنة"}
                      </Text>
                    </View>
                    <Icon
                      name={
                        publication.syncStatus === "failed"
                          ? "alert-circle"
                          : "check-circle"
                      }
                      size={17}
                      color={
                        publication.syncStatus === "failed"
                          ? colors.warning
                          : colors.primary
                      }
                    />
                  </View>
                  <Text
                    style={[styles.caption, { color: colors.mutedForeground }]}
                  >
                    آخر محاولة:{" "}
                    {publication.lastSyncedAt
                      ? formatArabicDateTime(publication.lastSyncedAt)
                      : "لا توجد"}{" "}
                    · آخر نجاح ضمن الفترة:{" "}
                    {lastSuccess
                      ? formatArabicDateTime(lastSuccess)
                      : "لا توجد"}
                  </Text>
                  <Text
                    style={[
                      styles.caption,
                      { color: colors.mutedForeground, marginTop: 12 },
                    ]}
                  >
                    اتجاه {METRICS.find((item) => item.value === metric)?.label}{" "}
                    · أحدث قراءة تراكمية لكل يوم، وليست مجموع snapshots.
                  </Text>
                  <AnalyticsBarChart
                    values={dailyReadings(publication, metric)}
                    caption="الفجوات والمحاولات الفاشلة لا تتحول إلى صفر ولا توصل خطاً وهمياً."
                  />
                  <View style={styles.metricGrid}>
                    {METRICS.map((definition) => {
                      const last = latestForMetric(
                        publication.metrics,
                        definition.value,
                      );
                      return (
                        <View
                          key={definition.value}
                          style={[
                            styles.metricCard,
                            {
                              backgroundColor: colors.background,
                              borderColor: colors.border,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.metricLabel,
                              { color: colors.mutedForeground },
                            ]}
                          >
                            {definition.label}
                          </Text>
                          <Text
                            style={[
                              styles.metricValue,
                              {
                                color:
                                  last?.availability === "available"
                                    ? colors.foreground
                                    : colors.mutedForeground,
                              },
                            ]}
                          >
                            {last?.availability === "available" &&
                            last.value !== null
                              ? formatArabicNumber(last.value)
                              : "—"}
                          </Text>
                          <Text
                            style={[
                              styles.metricState,
                              {
                                color:
                                  last?.availability === "unsupported"
                                    ? colors.mutedForeground
                                    : colors.warning,
                              },
                            ]}
                          >
                            {last
                              ? AVAILABILITY_LABELS[last.availability]
                              : "لا توجد لقطة"}
                          </Text>
                          {last ? (
                            <Text
                              style={[
                                styles.time,
                                { color: colors.mutedForeground },
                              ]}
                            >
                              جُمعت {formatArabicDate(last.collectedAt) ?? "—"}
                              {last.sourceAt
                                ? ` · وقت المصدر ${formatArabicDate(last.sourceAt) ?? "—"}`
                                : ""}
                            </Text>
                          ) : null}
                        </View>
                      );
                    })}
                  </View>
                </View>
              );
            })}
          </>
        )}
      </Panel>
    </>
  );
}

const styles = StyleSheet.create({
  caption: { fontSize: 11, lineHeight: 17, textAlign: "right" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 7, marginTop: 10 },
  chip: {
    borderWidth: 1,
    borderRadius: 16,
    minHeight: 32,
    paddingHorizontal: 10,
    justifyContent: "center",
  },
  chipLabel: { fontSize: 11, fontWeight: "700", textAlign: "center" },
  publication: { borderTopWidth: 1, marginTop: 16, paddingTop: 14 },
  publicationHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  title: { fontSize: 13, fontWeight: "800", textAlign: "right" },
  metricGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  metricCard: {
    flexGrow: 1,
    flexBasis: "30%",
    minWidth: 90,
    borderWidth: 1,
    borderRadius: 13,
    padding: 9,
  },
  metricLabel: { fontSize: 10, textAlign: "right" },
  metricValue: {
    fontSize: 17,
    fontWeight: "800",
    marginTop: 6,
    textAlign: "right",
  },
  metricState: {
    fontSize: 9,
    lineHeight: 14,
    marginTop: 4,
    textAlign: "right",
  },
  time: { fontSize: 9, lineHeight: 13, marginTop: 4, textAlign: "right" },
  errorBlock: { gap: 8, paddingTop: 16 },
  retry: { fontSize: 12, fontWeight: "800", textAlign: "right" },
});
