import React, { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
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
import { EmptyState, Panel } from "@/components/Ui";
import { isLocalAuthDisabled } from "@/constants/auth";
import { useWorkspace } from "@/context/WorkspaceContext";
import { useColors } from "@/hooks/useColors";
import {
  formatArabicDate,
  formatArabicDateTime,
  formatArabicNumber,
} from "@/lib/formatting";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import { AnalyticsBarChart } from "./AnalyticsBarChart";
import { DetailsSectionHeader } from "@/components/content/PostDetailSections";
import { radius, spacing } from "@/constants/design";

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
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const [days, setDays] = useState<"7" | "30" | "90">("30");
  const [channel, setChannel] = useState<"all" | "facebook" | "instagram">(
    "all",
  );
  const [accountId, setAccountId] = useState("all");
  const [metric, setMetric] = useState<MetricName>("reach");
  const [windowEnd, setWindowEnd] = useState(() => new Date().toISOString());
  const from = useMemo(
    () =>
      new Date(
        new Date(windowEnd).getTime() - Number(days) * 86_400_000,
      ).toISOString(),
    [days, windowEnd],
  );
  const params = useMemo<GetPostAnalyticsHistoryParams>(
    () => ({
      from,
      to: windowEnd,
      ...(channel === "all" ? {} : { channel }),
      ...(accountId === "all" ? {} : { accountId }),
    }),
    [from, windowEnd, channel, accountId],
  );
  const query = useQuery({
    queryKey: [
      ...getGetPostAnalyticsHistoryQueryKey(postId, params),
      userId ?? "local",
      activeWorkspaceId,
    ],
    queryFn: () => getPostAnalyticsHistory(postId, params),
    enabled:
      scopeReady && Boolean(postId) && (isLocalAuthDisabled || Boolean(userId)),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
    // This panel renders its own Arabic error and retry button; raising the
    // app-wide "server error" banner too would duplicate the same failure.
    meta: { suppressGlobalApiError: true, suppressGlobalServerError: true },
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
      <Panel>
        <View style={styles.headerRow}>
          <View style={{ flex: 1, gap: 4 }}>
            <DetailsSectionHeader icon="bar-chart-2" title="السجل التاريخي للأداء" />
            <Text style={[styles.caption, { color: colors.mutedForeground }]}>
              كل قراءة مرتبطة بحساب النشر الفعلي. المحور الزمني هو وقت الجمع؛ لا
              تُنشأ نقاط قبل أول قراءة محفوظة.
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="تحديث نافذة السجل التاريخي"
            accessibilityState={{ busy: query.isFetching, disabled: query.isFetching }}
            disabled={query.isFetching}
            onPress={() => {
              setWindowEnd(new Date().toISOString());
            }}
            style={({ pressed }) => [
              styles.refreshButton,
              { borderColor: colors.border, backgroundColor: colors.secondary, opacity: query.isFetching ? 0.55 : pressed ? 0.8 : 1 },
            ]}
          >
            {query.isFetching ? (
              <ActivityIndicator size="small" color={colors.mutedForeground} />
            ) : (
              <Icon name="refresh-cw" size={16} color={colors.mutedForeground} />
            )}
          </Pressable>
        </View>
        {chips(
          [
            { value: "7" as const, label: "7 أيام" },
            { value: "30" as const, label: "30 يوماً" },
            { value: "90" as const, label: "90 يوماً" },
          ],
          days,
          (value) => {
            setDays(value);
            setWindowEnd(new Date().toISOString());
          },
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

        {!scopeReady || query.isLoading ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8 }}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={[styles.caption, { color: colors.mutedForeground }]}>
              جارٍ تحميل سجل اللقطات…
            </Text>
          </View>
        ) : query.isError ? (
          <View style={styles.errorBlock}>
            <Text style={[styles.caption, { color: colors.destructive }]}>
              {formatUserErrorMessage(
                query.error,
                "تعذّر تحميل السجل التاريخي. أعد المحاولة بعد التحقق من الاتصال.",
              )}
            </Text>
            <Pressable
              onPress={() => void query.refetch()}
              accessibilityRole="button"
              accessibilityLabel="إعادة محاولة تحميل السجل التاريخي"
              disabled={query.isFetching}
              style={{ minHeight: 44, justifyContent: "center", alignSelf: "flex-start", paddingHorizontal: 4 }}
            >
              <Text style={[styles.retry, { color: colors.primary, opacity: query.isFetching ? 0.6 : 1 }]}>
                {query.isFetching ? "جارٍ التحميل…" : "إعادة المحاولة"}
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
                              ? AVAILABILITY_LABELS[last.availability] ?? "حالة قراءة غير معروفة"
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
  );
}

const styles = StyleSheet.create({
  caption: { fontSize: 12, lineHeight: 18, textAlign: "right" },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  refreshButton: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  chip: {
    borderWidth: 1,
    borderRadius: radius.pill,
    minHeight: 40,
    paddingHorizontal: spacing.md,
    justifyContent: "center",
  },
  chipLabel: { fontSize: 12, fontWeight: "700", textAlign: "center" },
  publication: {
    borderTopWidth: 1,
    marginTop: spacing.lg,
    paddingTop: spacing.md,
  },
  publicationHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  title: { fontSize: 14, fontWeight: "800", textAlign: "right" },
  metricGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  metricCard: {
    flexGrow: 1,
    flexBasis: "30%",
    minWidth: 90,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  metricLabel: { fontSize: 11, textAlign: "right" },
  metricValue: {
    fontSize: 18,
    fontWeight: "800",
    marginTop: spacing.sm,
    textAlign: "right",
  },
  metricState: {
    fontSize: 10,
    lineHeight: 15,
    marginTop: spacing.xs,
    textAlign: "right",
  },
  time: {
    fontSize: 10,
    lineHeight: 14,
    marginTop: spacing.xs,
    textAlign: "right",
  },
  errorBlock: { gap: spacing.sm, paddingTop: spacing.lg },
  retry: { fontSize: 13, fontWeight: "800", textAlign: "right" },
});
