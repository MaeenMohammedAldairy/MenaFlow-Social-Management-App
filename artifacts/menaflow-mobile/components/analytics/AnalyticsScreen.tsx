import React, { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { router } from "expo-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useAuth } from "@clerk/expo";
import {
  getAnalyticsDashboard,
  getGetAnalyticsDashboardQueryKey,
  type AnalyticsMetricAggregate,
  type GetAnalyticsDashboardParams,
} from "@workspace/api-client-react";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import {
  ActionButton,
  BrandHeader,
  EmptyState,
  Page,
  Panel,
  SectionTitle,
} from "@/components/Ui";
import { isLocalAuthDisabled } from "@/constants/auth";
import { useWorkspace } from "@/context/WorkspaceContext";
import { useColors } from "@/hooks/useColors";
import { formatArabicDate, formatArabicNumber } from "@/lib/formatting";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import { AnalyticsBarChart } from "./AnalyticsBarChart";

type RangeKey = "7" | "30" | "90" | "custom";
type MetricKey =
  "reach" | "impressions" | "likes" | "comments" | "shares" | "video_views";
type Period = { from: Date; to: Date; valid: boolean };

const TOP_POSTS_LIMIT = 20;

const METRIC_LABELS: Record<MetricKey, string> = {
  reach: "الوصول",
  impressions: "مرات الظهور",
  likes: "الإعجابات",
  comments: "التعليقات",
  shares: "المشاركات",
  video_views: "مشاهدات الفيديو",
};
const AVAILABILITY_LABELS: Record<string, string> = {
  available: "متاح",
  partial: "بيانات جزئية",
  unsupported: "غير مدعوم",
  unavailable: "لم تُرجع المنصة قيمة",
  failed: "فشلت المزامنة",
  no_history: "لا يوجد تاريخ محفوظ",
};
const PLATFORM_LABELS: Record<string, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
};
const CONTENT_LABELS: Record<string, string> = {
  image: "صورة",
  video: "فيديو",
  text: "نصي",
};

function parseDateOnly(value: string, endOfDay = false): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(
    `${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`,
  );
  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
    ? date
    : null;
}

function rangePeriod(
  range: RangeKey,
  customFrom: string,
  customTo: string,
): Period {
  const now = new Date();
  if (range === "custom") {
    const from = parseDateOnly(customFrom);
    const to = parseDateOnly(customTo, true);
    return {
      from: from ?? now,
      to: to ?? now,
      valid: Boolean(from && to && from <= to),
    };
  }
  const from = new Date(now.getTime() - Number(range) * 86_400_000);
  return { from, to: now, valid: true };
}

function aggregateText(metric: AnalyticsMetricAggregate | undefined): string {
  if (!metric || metric.value === null) return "—";
  return formatArabicNumber(metric.value);
}

function rangeLabel(from: Date, to: Date): string {
  return `${formatArabicDate(from.toISOString()) ?? "—"} – ${formatArabicDate(to.toISOString()) ?? "—"}`;
}

export function AnalyticsScreen() {
  if (isLocalAuthDisabled) return <AnalyticsScreenContent userId={null} />;
  return <AuthenticatedAnalyticsScreen />;
}

function AuthenticatedAnalyticsScreen() {
  const { userId } = useAuth();
  return <AnalyticsScreenContent userId={userId ?? null} />;
}

function AnalyticsScreenContent({ userId }: { userId: string | null }) {
  const colors = useColors();
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const [range, setRange] = useState<RangeKey>("30");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [channel, setChannel] = useState<"all" | "facebook" | "instagram">(
    "all",
  );
  const [accountSelection, setAccountSelection] = useState("all");
  const [contentType, setContentType] = useState<
    "all" | "image" | "video" | "text"
  >("all");
  const [status, setStatus] = useState<
    "all" | "published" | "scheduled" | "failed"
  >("all");
  const [granularity, setGranularity] = useState<"day" | "week">("day");
  const [metric, setMetric] = useState<MetricKey>("reach");
  const [trendMode, setTrendMode] = useState<"delta" | "reading">("delta");
  const [comparePrevious, setComparePrevious] = useState(true);
  const [topPostsOffset, setTopPostsOffset] = useState(0);
  const period = useMemo(
    () => rangePeriod(range, customFrom, customTo),
    [range, customFrom, customTo],
  );
  const selectedAccount = useMemo(() => {
    if (accountSelection === "all") return null;
    const separator = accountSelection.indexOf(":");
    return separator < 0
      ? null
      : {
          platform: accountSelection.slice(0, separator) as
            "facebook" | "instagram",
          accountId: accountSelection.slice(separator + 1),
        };
  }, [accountSelection]);
  const effectiveChannel =
    channel === "all" ? selectedAccount?.platform : channel;
  useEffect(() => {
    setTopPostsOffset(0);
  }, [
    range,
    customFrom,
    customTo,
    channel,
    accountSelection,
    contentType,
    status,
  ]);
  const params = useMemo<GetAnalyticsDashboardParams>(
    () => ({
      from: period.valid ? period.from.toISOString() : "",
      to: period.valid ? period.to.toISOString() : "",
      topPostsOffset,
      topPostsLimit: TOP_POSTS_LIMIT,
      ...(effectiveChannel ? { channel: effectiveChannel } : {}),
      ...(selectedAccount ? { accountId: selectedAccount.accountId } : {}),
      ...(contentType === "all" ? {} : { contentType }),
      ...(status === "all" ? {} : { status }),
      granularity,
    }),
    [
      period,
      effectiveChannel,
      selectedAccount,
      contentType,
      status,
      granularity,
      topPostsOffset,
    ],
  );
  const queryEnabled =
    scopeReady && period.valid && (isLocalAuthDisabled || Boolean(userId));
  const dashboardQuery = useQuery({
    queryKey: [
      ...getGetAnalyticsDashboardQueryKey(params),
      userId ?? "local",
      activeWorkspaceId,
    ],
    queryFn: () => getAnalyticsDashboard(params),
    enabled: queryEnabled,
    staleTime: 60_000,
    // The dashboard is one of the heaviest API calls in the app. Keep the last
    // result visible while a filter changes, and do not turn a background tab
    // focus into two fresh full-range aggregations.
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
    retry: 1,
    meta: { suppressGlobalApiError: true, suppressGlobalServerError: true },
  });
  // The comparison query only needs `summary`. It must not inherit the top-post
  // page offset, or paging through results would refetch an entire second
  // dashboard on every click.
  const previousParams = useMemo<GetAnalyticsDashboardParams>(() => {
    const duration = period.to.getTime() - period.from.getTime();
    const previousTo = new Date(period.from.getTime() - 1);
    const previousFrom = new Date(previousTo.getTime() - duration);
    return {
      from: previousFrom.toISOString(),
      to: previousTo.toISOString(),
      granularity: params.granularity,
      channel: params.channel,
      accountId: params.accountId,
      contentType: params.contentType,
      status: params.status,
      topPostsOffset: 0,
      topPostsLimit: 1,
    };
  }, [
    period,
    params.granularity,
    params.channel,
    params.accountId,
    params.contentType,
    params.status,
  ]);
  const previousQuery = useQuery({
    queryKey: [
      ...getGetAnalyticsDashboardQueryKey(previousParams),
      userId ?? "local",
      activeWorkspaceId,
      "previous",
    ],
    queryFn: () => getAnalyticsDashboard(previousParams),
    enabled: queryEnabled && comparePrevious,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: 0,
    meta: { suppressGlobalApiError: true, suppressGlobalServerError: true },
  });
  const data = dashboardQuery.data;
  const accounts = data?.accounts ?? [];
  // A selected account can disappear when another filter changes; keeping the
  // stale id would silently query a group with no data.
  useEffect(() => {
    if (accountSelection === "all" || !data?.accounts) return;
    if (
      !data.accounts.some(
        (item) => `${item.platform}:${item.accountId}` === accountSelection,
      )
    ) {
      setAccountSelection("all");
    }
  }, [data?.accounts, accountSelection]);
  const collectedRange = data?.period
    ? rangeLabel(
        new Date(data.period.collectedFrom),
        new Date(data.period.collectedTo),
      )
    : rangeLabel(period.from, period.to);
  const series = (data?.timeseries ?? []).filter(
    (point) => point.metricName === metric,
  );

  const toggle = <T extends string>(
    choices: readonly { value: T; label: string }[],
    selected: T,
    onSelect: (value: T) => void,
  ) => (
    <View style={styles.chips}>
      {choices.map((choice) => (
        <Pressable
          key={choice.value}
          accessibilityRole="button"
          accessibilityState={{ selected: selected === choice.value }}
          onPress={() => onSelect(choice.value)}
          style={[
            styles.chip,
            {
              backgroundColor:
                selected === choice.value ? colors.primary : colors.secondary,
              borderColor:
                selected === choice.value
                  ? colors.primary
                  : colors.controlBorder,
            },
          ]}
        >
          <Text
            style={[
              styles.chipText,
              {
                color:
                  selected === choice.value
                    ? colors.primaryForeground
                    : colors.foreground,
              },
            ]}
          >
            {choice.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );

  const compareValue = (
    current: number | null,
    previous: number | null,
    percent = true,
  ) => {
    if (!comparePrevious) return "";
    if (previousQuery.isLoading) return "مقارنة الفترة السابقة…";
    if (previousQuery.isError) return "تعذّر تحميل بيانات الفترة السابقة";
    if (current === null || previous === null)
      return "لا تتوفر بيانات قابلة للمقارنة";
    if (previous === 0)
      return current === 0 ? "لم يتغير" : "أعلى من فترة بلا قراءات";
    const difference = ((current - previous) / Math.abs(previous)) * 100;
    return `${difference > 0 ? "+" : ""}${formatArabicNumber(Number(difference.toFixed(1)))}${percent ? "%" : ""} مقارنة بالفترة السابقة`;
  };

  const metricCard = (
    label: string,
    current: number | null,
    previous: number | null,
    suffix = "",
    availability?: string,
  ) => (
    <View
      key={label}
      style={[
        styles.metricCard,
        { backgroundColor: colors.card, borderColor: colors.border },
      ]}
    >
      <Text style={[styles.metricLabel, { color: colors.mutedForeground }]}>
        {label}
      </Text>
      <Text style={[styles.metricValue, { color: colors.foreground }]}>
        {current === null ? "—" : `${formatArabicNumber(current)}${suffix}`}
      </Text>
      {availability && availability !== "available" ? (
        <Text
          style={[
            styles.compareHint,
            {
              color:
                availability === "unsupported"
                  ? colors.mutedForeground
                  : colors.warning,
            },
          ]}
        >
          {AVAILABILITY_LABELS[availability] ?? "بيانات غير مكتملة"}
        </Text>
      ) : null}
      {comparePrevious ? (
        <Text style={[styles.compareHint, { color: colors.mutedForeground }]}>
          {compareValue(current, previous)}
        </Text>
      ) : null}
    </View>
  );

  const summary = data?.summary;
  const previous = previousQuery.data?.summary;
  const reach = summary?.metrics.reach.value ?? null;
  const impressions = summary?.metrics.impressions.value ?? null;
  const interactions = summary?.interactionSum ?? null;
  const engagementRate = summary?.averageEngagementRate ?? null;

  return (
    <Page>
      <BrandHeader
        title="التحليلات"
        subtitle="أداء المنشورات الفعلي حسب الحساب وفترة جمع البيانات."
        back={{ href: "/(tabs)", label: "العودة إلى الرئيسية" }}
      />

      <Panel>
        <SectionTitle title="الفلاتر" />
        {toggle(
          [
            { value: "7" as const, label: "7 أيام" },
            { value: "30" as const, label: "30 يوماً" },
            { value: "90" as const, label: "90 يوماً" },
            { value: "custom" as const, label: "مخصص" },
          ],
          range,
          setRange,
        )}
        {range === "custom" ? (
          <View style={styles.customDates}>
            <TextInput
              accessibilityLabel="بداية الفترة، سنة-شهر-يوم"
              value={customFrom}
              onChangeText={setCustomFrom}
              placeholder="من: YYYY-MM-DD"
              placeholderTextColor={colors.mutedForeground}
              style={[
                styles.dateInput,
                {
                  color: colors.foreground,
                  borderColor: colors.controlBorder,
                  backgroundColor: colors.background,
                },
              ]}
            />
            <TextInput
              accessibilityLabel="نهاية الفترة، سنة-شهر-يوم"
              value={customTo}
              onChangeText={setCustomTo}
              placeholder="إلى: YYYY-MM-DD"
              placeholderTextColor={colors.mutedForeground}
              style={[
                styles.dateInput,
                {
                  color: colors.foreground,
                  borderColor: colors.controlBorder,
                  backgroundColor: colors.background,
                },
              ]}
            />
          </View>
        ) : null}
        <Text style={[styles.filterLabel, { color: colors.mutedForeground }]}>
          المنصة
        </Text>
        {toggle(
          [
            { value: "all" as const, label: "الكل" },
            { value: "facebook" as const, label: "Facebook" },
            { value: "instagram" as const, label: "Instagram" },
          ],
          channel,
          (value) => {
            setChannel(value);
            setAccountSelection("all");
          },
        )}
        <Text style={[styles.filterLabel, { color: colors.mutedForeground }]}>
          نوع المحتوى
        </Text>
        {toggle(
          [
            { value: "all" as const, label: "كل الأنواع" },
            { value: "image" as const, label: "صورة" },
            { value: "video" as const, label: "فيديو" },
            { value: "text" as const, label: "نصي" },
          ],
          contentType,
          setContentType,
        )}
        <Text style={[styles.filterLabel, { color: colors.mutedForeground }]}>
          حالة المنشور
        </Text>
        {toggle(
          [
            { value: "all" as const, label: "الكل" },
            { value: "published" as const, label: "منشور" },
            { value: "scheduled" as const, label: "مجدول" },
            { value: "failed" as const, label: "فشل النشر" },
          ],
          status,
          setStatus,
        )}
        <View style={styles.filterRow}>
          <Text style={[styles.filterLabel, { color: colors.mutedForeground }]}>
            حساب النشر
          </Text>
          {toggle(
            [
              { value: "all", label: "كل الحسابات" },
              ...accounts
                .filter(
                  (item) => channel === "all" || item.platform === channel,
                )
                .map((item) => ({
                  value: `${item.platform}:${item.accountId}`,
                  label: `${PLATFORM_LABELS[item.platform]} · ${item.accountId}`,
                })),
            ],
            accountSelection,
            setAccountSelection,
          )}
        </View>
        <View style={styles.filterRow}>
          <Text style={[styles.filterLabel, { color: colors.mutedForeground }]}>
            تجميع الاتجاه
          </Text>
          {toggle(
            [
              { value: "day" as const, label: "يومي" },
              { value: "week" as const, label: "أسبوعي" },
            ],
            granularity,
            setGranularity,
          )}
        </View>
        <View style={styles.filterRow}>
          <Text style={[styles.filterLabel, { color: colors.mutedForeground }]}>
            المقارنة
          </Text>
          {toggle(
            [
              { value: "on" as const, label: "الفترة السابقة" },
              { value: "off" as const, label: "بدون مقارنة" },
            ],
            comparePrevious ? "on" : "off",
            (value) => setComparePrevious(value === "on"),
          )}
        </View>
        {comparePrevious && previousQuery.isError ? (
          <View style={styles.filterRow}>
            <Text style={[styles.note, { color: colors.warning }]}>
              تعذّر تحميل الفترة السابقة؛ المقارنة غير متاحة حالياً.
            </Text>
            <ActionButton
              label="إعادة محاولة المقارنة"
              icon="refresh-cw"
              secondary
              onPress={() => void previousQuery.refetch()}
            />
          </View>
        ) : null}
        {period.valid ? (
          <Text style={[styles.periodHint, { color: colors.mutedForeground }]}>
            تاريخ النشر: {rangeLabel(period.from, period.to)} · جمع اللقطات:{" "}
            {collectedRange}
          </Text>
        ) : (
          <Text style={[styles.periodHint, { color: colors.destructive }]}>
            أدخل فترة صحيحة بصيغة YYYY-MM-DD.
          </Text>
        )}
      </Panel>

      {dashboardQuery.isError && scopeReady ? (
        <Panel>
          <EmptyState
            icon="bar-chart-2"
            title="تعذّر تحميل التحليلات"
            body={formatUserErrorMessage(
              dashboardQuery.error,
              "لم تُحمّل بيانات المنشورات. أعد المحاولة بعد التحقق من الاتصال.",
            )}
          />
          <ActionButton
            label="إعادة المحاولة"
            icon="refresh-cw"
            secondary
            onPress={() => void dashboardQuery.refetch()}
          />
        </Panel>
      ) : !scopeReady || dashboardQuery.isLoading ? (
        <Panel>
          <Text style={{ color: colors.mutedForeground }}>
            {!scopeReady
              ? "جارٍ تجهيز مساحة العمل…"
              : "جارٍ تحميل البيانات التاريخية…"}
          </Text>
        </Panel>
      ) : data ? (
        <>
          <SectionTitle title="نظرة عامة على الأداء" />
          <View style={styles.metricGrid}>
            {metricCard(
              "الوصول · مجموع قراءات الحسابات",
              reach,
              previous?.metrics.reach.value ?? null,
              "",
              summary?.metrics.reach.availability,
            )}
            {metricCard(
              "مرات الظهور",
              impressions,
              previous?.metrics.impressions.value ?? null,
              "",
              summary?.metrics.impressions.availability,
            )}
            {metricCard(
              "التفاعلات المكتملة",
              interactions,
              previous?.interactionSum ?? null,
            )}
            {metricCard(
              "متوسط معدل التفاعل",
              engagementRate === null ? null : engagementRate * 100,
              previous?.averageEngagementRate == null
                ? null
                : previous.averageEngagementRate * 100,
              "%",
            )}
            {metricCard(
              "المنشورات المنشورة",
              summary?.uniquePublishedPostCount ?? null,
              previous?.uniquePublishedPostCount ?? null,
            )}
            {metricCard(
              "المنشورات المجدولة",
              summary?.scheduledPostCount ?? null,
              previous?.scheduledPostCount ?? null,
            )}
            {metricCard(
              "المنشورات الفاشلة",
              summary?.failedPostCount ?? null,
              previous?.failedPostCount ?? null,
            )}
          </View>
          <Text style={[styles.note, { color: colors.mutedForeground }]}>
            الوصول مجموع قراءات حسابات النشر وقد يتضمن الأشخاص أنفسهم أكثر من
            مرة. المؤشرات الجزئية لا تُحوّل إلى صفر.
          </Text>
          {summary?.statusCountsAvailability ===
          "not_comparable_with_account_filter" ? (
            <Text style={[styles.note, { color: colors.warning }]}>
              أعداد المجدول والفاشل غير متاحة مع فلتر حساب محدد.
            </Text>
          ) : null}

          <SectionTitle title="اتجاه الأداء" />
          <Panel>
            {toggle(
              (Object.keys(METRIC_LABELS) as MetricKey[]).map((key) => ({
                value: key,
                label: METRIC_LABELS[key],
              })),
              metric,
              setMetric,
            )}
            <View style={styles.filterRow}>
              <Text
                style={[styles.filterLabel, { color: colors.mutedForeground }]}
              >
                طريقة العرض
              </Text>
              {toggle(
                [
                  { value: "delta" as const, label: "التغير بين القراءات" },
                  { value: "reading" as const, label: "قيمة القراءة" },
                ],
                trendMode,
                setTrendMode,
              )}
            </View>
            <AnalyticsBarChart
              values={series.map((point) => ({
                label:
                  formatArabicDate(point.bucket) ?? point.bucket.slice(5, 10),
                value: trendMode === "delta" ? point.delta : point.value,
                incomplete: point.incomplete,
              }))}
              caption={
                trendMode === "delta"
                  ? "التغير محسوب بين قراءتين متاحتين متتاليتين للمنشور نفسه؛ الفشل والفجوات لا تُوصل."
                  : "كل عمود مجموع أحدث قراءة لكل publication في الفترة، وليس مجموع snapshots المتعاقبة."
              }
            />
            {data.completeness.trendHasGaps ? (
              <Text style={[styles.note, { color: colors.warning }]}>
                توجد فترات أو حسابات بلا قراءة صالحة؛ تظهر فجوات البيانات كما
                هي.
              </Text>
            ) : null}
          </Panel>

          <SectionTitle title="مقارنة المنصات" />
          {data.platforms.length ? (
            data.platforms.map((platform) => (
              <Panel key={platform.key}>
                <Text style={[styles.groupTitle, { color: colors.foreground }]}>
                  {PLATFORM_LABELS[platform.key] ?? platform.key}
                </Text>
                <Text style={[styles.note, { color: colors.mutedForeground }]}>
                  {formatArabicNumber(platform.publicationCount)} عملية نشر ·
                  متوسط معدل التفاعل من{" "}
                  {formatArabicNumber(platform.comparableRateCount)} عملية قابلة
                  للحساب
                </Text>
                <MetricSummaryRow
                  label="الوصول"
                  metric={platform.metrics.reach}
                  colors={colors}
                />
                <MetricSummaryRow
                  label="مرات الظهور"
                  metric={platform.metrics.impressions}
                  colors={colors}
                />
                <MetricSummaryRow
                  label="الإعجابات"
                  metric={platform.metrics.likes}
                  colors={colors}
                />
                <MetricSummaryRow
                  label="التعليقات"
                  metric={platform.metrics.comments}
                  colors={colors}
                />
                <MetricSummaryRow
                  label="المشاركات"
                  metric={platform.metrics.shares}
                  colors={colors}
                />
              </Panel>
            ))
          ) : (
            <Panel>
              <Text style={{ color: colors.mutedForeground }}>
                لا توجد بيانات منصات قابلة للمقارنة.
              </Text>
            </Panel>
          )}

          <SectionTitle title="مقارنة الحسابات" />
          {data.accounts.length ? (
            data.accounts.map((account) => (
              <Panel key={account.key}>
                <Text style={[styles.groupTitle, { color: colors.foreground }]}>
                  {PLATFORM_LABELS[account.platform]} · {account.accountId}
                </Text>
                <Text style={[styles.note, { color: colors.mutedForeground }]}>
                  {formatArabicNumber(account.publicationCount)} عملية نشر ·
                  متوسط معدل التفاعل من{" "}
                  {formatArabicNumber(account.comparableRateCount)} عملية قابلة
                  للحساب
                </Text>
                <MetricSummaryRow
                  label="الوصول"
                  metric={account.metrics.reach}
                  colors={colors}
                />
                <MetricSummaryRow
                  label="الظهور"
                  metric={account.metrics.impressions}
                  colors={colors}
                />
                <MetricSummaryRow
                  label="الإعجابات"
                  metric={account.metrics.likes}
                  colors={colors}
                />
                <MetricSummaryRow
                  label="التعليقات"
                  metric={account.metrics.comments}
                  colors={colors}
                />
                <MetricSummaryRow
                  label="المشاركات"
                  metric={account.metrics.shares}
                  colors={colors}
                />
                <MetricSummaryRow
                  label="الحفظ"
                  metric={account.metrics.saves}
                  colors={colors}
                />
                <MetricSummaryRow
                  label="مشاهدات الفيديو"
                  metric={account.metrics.video_views}
                  colors={colors}
                />
                <Text style={[styles.note, { color: colors.mutedForeground }]}>
                  آخر محاولة:{" "}
                  {data.lastAttemptAt
                    ? formatArabicDate(data.lastAttemptAt)
                    : "لا توجد"}{" "}
                  · آخر نجاح:{" "}
                  {data.lastSuccessfulAt
                    ? formatArabicDate(data.lastSuccessfulAt)
                    : "لا توجد"}
                </Text>
              </Panel>
            ))
          ) : (
            <Panel>
              <EmptyState
                icon="bar-chart-2"
                title="لا توجد عمليات نشر في هذه الفترة"
                body="ستظهر هنا بيانات الحسابات التي لديها منشورات منشورة ولقطات تاريخية ضمن الفترة المحددة."
              />
            </Panel>
          )}

          <SectionTitle title="أداء أنواع المحتوى" />
          {data.contentTypes.length ? (
            data.contentTypes.map((group) => {
              const averageReach =
                group.metrics.reach.value === null ||
                group.metrics.reach.availablePublicationCount === 0
                  ? null
                  : group.metrics.reach.value /
                    group.metrics.reach.availablePublicationCount;
              return (
                <Panel key={group.key} style={styles.contentTypeRow}>
                  <Text
                    style={[styles.groupTitle, { color: colors.foreground }]}
                  >
                    {CONTENT_LABELS[group.key] ?? group.key}
                  </Text>
                  <Text
                    style={[styles.note, { color: colors.mutedForeground }]}
                  >
                    {formatArabicNumber(group.publicationCount)} عملية نشر ·
                    متوسط الوصول لكل عملية:{" "}
                    {averageReach === null
                      ? "—"
                      : formatArabicNumber(Math.round(averageReach))}
                  </Text>
                </Panel>
              );
            })
          ) : (
            <Panel>
              <Text style={{ color: colors.mutedForeground }}>
                لا تتوفر بيانات كافية لأنواع المحتوى.
              </Text>
            </Panel>
          )}

          <SectionTitle title="أفضل المنشورات حسب أعلى وصول لنشر واحد" />
          {data.completeness.unrankedPosts > 0 ? (
            <Text style={[styles.note, { color: colors.mutedForeground }]}>
              الترتيب يعرض عمليات نشر بقراءات وصول صالحة؛{" "}
              {formatArabicNumber(data.completeness.topPostsTotal)} منشوراً مؤهلاً
              للترتيب، و{formatArabicNumber(data.completeness.unrankedPosts)}{" "}
              منشوراً بلا قراءة وصول قابلة للترتيب.
            </Text>
          ) : null}
          {data.topPosts.length ? (
            data.topPosts.map((post) => (
              <Pressable
                key={post.postId}
                accessibilityRole="link"
                accessibilityLabel={`تفاصيل المنشور: ${post.title || post.bodyExcerpt || "منشور"}`}
                onPress={() =>
                  router.push({
                    pathname: "/post/[id]",
                    params: { id: post.postId },
                  })
                }
              >
                <Panel>
                  <View style={styles.topPostHeader}>
                    <Text
                      style={[styles.groupTitle, { color: colors.foreground }]}
                    >
                      {post.title || post.bodyExcerpt || "منشور"}
                    </Text>
                    <Icon
                      name="chevron-left"
                      size={17}
                      color={colors.mutedForeground}
                    />
                  </View>
                  <Text
                    numberOfLines={2}
                    style={[styles.note, { color: colors.mutedForeground }]}
                  >
                    {post.bodyExcerpt}
                  </Text>
                  <Text
                    style={[styles.topPostValue, { color: colors.primary }]}
                  >
                    {PLATFORM_LABELS[post.rankedPublication.channel]} ·{" "}
                    {post.rankedPublication.accountId} · الوصول{" "}
                    {aggregateText(post.rankedPublication.reach)}
                  </Text>
                  <Text
                    style={[styles.note, { color: colors.mutedForeground }]}
                  >
                    ترتيب حسب أعلى وصول في عملية نشر واحدة، لا مجموع الوصول عبر
                    المنصات.
                  </Text>
                </Panel>
              </Pressable>
            ))
          ) : (
            <Panel>
              <Text style={{ color: colors.mutedForeground }}>
                لا توجد منشورات ذات وصول متاح لترتيبها.
              </Text>
            </Panel>
          )}
          {data.completeness.topPostsTotal > TOP_POSTS_LIMIT ? (
            <View style={styles.pagination}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: topPostsOffset === 0 }}
                disabled={topPostsOffset === 0}
                onPress={() =>
                  setTopPostsOffset((offset) =>
                    Math.max(0, offset - TOP_POSTS_LIMIT),
                  )
                }
                style={[
                  styles.pageButton,
                  {
                    backgroundColor: colors.secondary,
                    opacity: topPostsOffset === 0 ? 0.45 : 1,
                  },
                ]}
              >
                <Text
                  style={[styles.pageButtonText, { color: colors.foreground }]}
                >
                  السابق
                </Text>
              </Pressable>
              <Text
                style={[styles.pageText, { color: colors.mutedForeground }]}
              >
                {formatArabicNumber(topPostsOffset + 1)}–
                {formatArabicNumber(
                  Math.min(
                    topPostsOffset + data.topPosts.length,
                    data.completeness.topPostsTotal,
                  ),
                )}{" "}
                من {formatArabicNumber(data.completeness.topPostsTotal)}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{
                  disabled: !data.completeness.topPostsHasMore,
                }}
                disabled={!data.completeness.topPostsHasMore}
                onPress={() =>
                  setTopPostsOffset((offset) => offset + TOP_POSTS_LIMIT)
                }
                style={[
                  styles.pageButton,
                  {
                    backgroundColor: colors.secondary,
                    opacity: data.completeness.topPostsHasMore ? 1 : 0.45,
                  },
                ]}
              >
                <Text
                  style={[styles.pageButtonText, { color: colors.foreground }]}
                >
                  التالي
                </Text>
              </Pressable>
            </View>
          ) : null}
        </>
      ) : queryEnabled ? null : (
        <Panel>
          <EmptyState
            icon="bar-chart-2"
            title="التحليلات غير متاحة الآن"
            body={
              period.valid
                ? "سجّل الدخول لعرض بيانات التحليلات الخاصة بمساحة العمل."
                : "أدخل فترة صحيحة بصيغة YYYY-MM-DD لعرض التحليلات."
            }
          />
        </Panel>
      )}
    </Page>
  );
}

function MetricSummaryRow({
  label,
  metric,
  colors,
}: {
  label: string;
  metric: AnalyticsMetricAggregate;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <View style={[styles.metricRow, { borderBottomColor: colors.border }]}>
      <Text style={[styles.metricRowLabel, { color: colors.mutedForeground }]}>
        {label}
      </Text>
      <View style={styles.metricRowValueGroup}>
        <Text style={[styles.metricRowValue, { color: colors.foreground }]}>
          {aggregateText(metric)}
        </Text>
        {metric.availability !== "available" ? (
          <Text
            style={[
              styles.availability,
              {
                color:
                  metric.availability === "unsupported"
                    ? colors.mutedForeground
                    : colors.warning,
              },
            ]}
          >
            {AVAILABILITY_LABELS[metric.availability] ?? "بيانات غير مكتملة"}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  chip: {
    borderWidth: 1,
    borderRadius: 18,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 7,
    justifyContent: "center",
  },
  chipText: { fontSize: 12, fontWeight: "700", textAlign: "center" },
  filterLabel: {
    fontSize: 12,
    fontWeight: "700",
    marginTop: 14,
    textAlign: "right",
  },
  customDates: { flexDirection: "row", gap: 8, marginTop: 10 },
  dateInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 12,
    minHeight: 44,
    paddingHorizontal: 10,
    textAlign: "right",
    fontSize: 12,
  },
  periodHint: {
    fontSize: 11,
    lineHeight: 17,
    marginTop: 14,
    textAlign: "right",
  },
  metricGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  metricCard: {
    flexGrow: 1,
    flexBasis: "46%",
    borderWidth: 1,
    borderRadius: 18,
    padding: 14,
    minHeight: 102,
  },
  metricLabel: { fontSize: 12, textAlign: "right" },
  metricValue: {
    fontSize: 23,
    fontWeight: "800",
    marginTop: 8,
    textAlign: "right",
  },
  compareHint: {
    fontSize: 10,
    lineHeight: 15,
    marginTop: 5,
    textAlign: "right",
  },
  note: { fontSize: 11, lineHeight: 17, marginTop: 8, textAlign: "right" },
  groupTitle: { fontSize: 15, fontWeight: "800", textAlign: "right" },
  contentTypeRow: { marginBottom: 4 },
  topPostHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  topPostValue: {
    fontSize: 13,
    fontWeight: "700",
    textAlign: "right",
    marginTop: 8,
  },
  metricRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 8,
    gap: 10,
  },
  metricRowLabel: { fontSize: 12, textAlign: "right" },
  metricRowValueGroup: { alignItems: "flex-end" },
  metricRowValue: { fontSize: 13, fontWeight: "700" },
  availability: { fontSize: 10, marginTop: 2, textAlign: "right" },
  filterRow: { marginTop: 8 },
  pagination: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 8,
  },
  pageButton: {
    borderRadius: 14,
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  pageButtonText: { fontSize: 12, fontWeight: "700" },
  pageText: { flex: 1, textAlign: "center", fontSize: 11 },
});
