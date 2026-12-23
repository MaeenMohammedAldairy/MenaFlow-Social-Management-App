import { useEffect, useState } from "react";
import { useApi } from "../lib/api";
import {
  formatDateTime,
  formatWait,
  formatNumber,
  formatPlan,
  formatSubscriptionStatus,
} from "../lib/format";
import type { WorkspaceDetailResponse, WorkspacesResponse } from "../lib/types";
import {
  Badge,
  Card,
  Empty,
  StateNote,
  StatusBadgeList,
} from "../components/ui";

export function Workspaces({ token }: { token: string }) {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const { data, error, loading } = useApi<WorkspacesResponse>(
    `/workspaces?limit=25${query ? `&search=${encodeURIComponent(query)}` : ""}`,
    token,
    60_000,
  );

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <Card
        title="المساحات"
        hint="الأحدث أولًا"
        action={
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="ابحث بالاسم"
            className="w-40 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-slate-200 outline-none placeholder:text-slate-400 focus:border-emerald-500/50"
          />
        }
      >
        {!data ? (
          <StateNote loading={loading} error={error} />
        ) : data.items.length === 0 ? (
          <Empty>لا مساحات مطابقة</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-sm">
              <thead className="text-xs text-slate-400">
                <tr>
                  <th className="pb-2 font-normal">الاسم</th>
                  <th className="pb-2 font-normal">الخطة</th>
                  <th className="pb-2 font-normal">الذكاء الاصطناعي</th>
                  <th className="pb-2 font-normal">واتساب</th>
                  <th className="pb-2 font-normal">أُنشئت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {data.items.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => setSelected(row.id)}
                    className={`cursor-pointer transition hover:bg-white/[0.04] ${
                      selected === row.id ? "bg-emerald-500/5" : ""
                    }`}
                  >
                    <td className="py-2.5 text-slate-200">
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelected(row.id);
                        }}
                        aria-current={selected === row.id ? "true" : undefined}
                        className="w-full rounded text-right font-medium text-slate-200 outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
                      >
                        {row.name}
                      </button>
                    </td>
                    <td className="py-2.5">
                      <div className="flex flex-col gap-1">
                        <span className="text-xs text-slate-300">
                          {formatPlan(row.planId)}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {formatSubscriptionStatus(row.subscriptionStatus)}
                        </span>
                      </div>
                    </td>
                    <td className="tabular py-2.5 text-xs text-slate-300">
                      {formatNumber(row.aiGenerations)}
                    </td>
                    <td className="py-2.5">
                      {row.whatsapp ? (
                        <Badge
                          tone={
                            row.whatsapp.autoReplyEnabled ? "good" : "neutral"
                          }
                        >
                          {row.whatsapp.autoReplyEnabled
                            ? "رد آلي مفعّل"
                            : "رد آلي متوقف"}
                        </Badge>
                      ) : (
                        <span className="text-xs text-slate-400">
                          غير مربوط
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 text-xs text-slate-400">
                      {formatDateTime(row.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.hasMore ? (
              <p className="mt-3 text-xs text-slate-400">
                تظهر أول 25 مساحة فقط. استخدم البحث لتضييق النتيجة.
              </p>
            ) : null}
          </div>
        )}
      </Card>

      {selected ? (
        <WorkspaceDetail key={selected} token={token} workspaceId={selected} />
      ) : (
        <Card title="تفاصيل مساحة">
          <Empty>اختر مساحة من الجدول لعرض تفاصيلها.</Empty>
        </Card>
      )}
    </div>
  );
}

function WorkspaceDetail({
  token,
  workspaceId,
}: {
  token: string;
  workspaceId: string;
}) {
  const { data, error, loading } = useApi<WorkspaceDetailResponse>(
    `/workspaces/${encodeURIComponent(workspaceId)}`,
    token,
    60_000,
  );

  if (!data)
    return (
      <Card title="تفاصيل مساحة">
        <StateNote loading={loading} error={error} />
      </Card>
    );

  const ai = data.usage.aiBreakdown;
  const grouping = data.grouping;
  const stats = grouping?.processing;
  const percent = (count: number, total: number) =>
    total > 0
      ? `${formatNumber(Math.round((1000 * count) / total) / 10)}%`
      : "—";
  return (
    <div className="space-y-5">
      <Card title={data.workspace.name} hint={`المعرّف: ${data.workspace.id}`}>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-xs text-slate-400">الخطة</dt>
            <dd className="mt-1 text-slate-200">
              {formatPlan(data.effectiveSubscription?.planId ?? data.subscription?.planId ?? null)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">حالة الاشتراك</dt>
            <dd className="mt-1 text-slate-200">
              {formatSubscriptionStatus(data.effectiveSubscription?.status ?? data.subscription?.status ?? null)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">توليدات AI (الفترة)</dt>
            <dd className="tabular mt-1 text-slate-200">
              {formatNumber(data.usage.aiGenerations)}
            </dd>
          </div>
          {ai ? (
            <div className="col-span-2">
              <dt className="text-xs text-slate-400">
                تفاصيل حصة الذكاء الاصطناعي المشتركة · المتبقي{" "}
                {formatNumber(ai.remaining)}
              </dt>
              <dd className="tabular mt-1 text-slate-200">
                ربط الصور: {formatNumber(ai.visionGrouping)} من{" "}
                {formatNumber(ai.visionLimit)} · استخراج المنتجات:{" "}
                {formatNumber(ai.productExtraction)} · الردود التلقائية:{" "}
                {formatNumber(ai.autoReply)} · إنشاء المحتوى:{" "}
                {formatNumber(ai.content)}
                {ai.unclassified > 0
                  ? ` · استخدام سابق غير مصنّف: ${formatNumber(ai.unclassified)}`
                  : null}
              </dd>
            </div>
          ) : null}
          <div>
            <dt className="text-xs text-slate-400">منشورات (الفترة)</dt>
            <dd className="tabular mt-1 text-slate-200">
              {formatNumber(data.usage.postsCreated)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">الأعضاء</dt>
            <dd className="tabular mt-1 text-slate-200">
              {formatNumber(data.members)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">الطلبات</dt>
            <dd className="tabular mt-1 text-slate-200">
              {formatNumber(data.orders)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">أُنشئت</dt>
            <dd className="mt-1 text-xs text-slate-300">
              {formatDateTime(data.workspace.createdAt)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">آخر تحديث</dt>
            <dd className="mt-1 text-xs text-slate-300">
              {formatDateTime(data.workspace.updatedAt)}
            </dd>
          </div>
        </dl>
      </Card>

      <Card
        title="تجميع منتجات واتساب"
        hint="رسائل المجموعات المستلمة خلال آخر 24 ساعة"
      >
        {grouping && stats ? (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>التحليل البصري على الخادم</span>
              <Badge tone={stats.visionMode === "live" ? "good" : "neutral"}>
                {
                  { live: "مفعّل", shadow: "محاكاة", off: "معطّل" }[
                    stats.visionMode
                  ]
                }
              </Badge>
            </div>
            <dl className="grid grid-cols-2 gap-3">
              {[
                ["رسائل مستلمة", formatNumber(stats.received)],
                ["صور محفوظة", formatNumber(stats.stored)],
                [
                  "نسبة المحفوظ من المحفوظ والفاشل",
                  percent(stats.stored, stats.stored + stats.failed),
                ],
                [
                  "رسائل صور تنتظر إنشاء سجل التنزيل",
                  formatNumber(stats.awaitingTracking),
                ],
                [
                  "أقدم انتظار قبل التسجيل",
                  formatWait(stats.oldestUntrackedSeconds ?? null),
                ],
                [
                  "تنزيل معلّق · منه سبق طلبه",
                  `${formatNumber(stats.pending)} · ${formatNumber(stats.retrying)}`,
                ],
                [
                  "تعذّر التنزيل · منها منتهية",
                  `${formatNumber(stats.failed)} · ${formatNumber(stats.expired)}`,
                ],
                [
                  "تغطية البصمات للصور المحفوظة",
                  percent(stats.analyzed, stats.stored),
                ],
                [
                  "صور محفوظة بلا بصمة",
                  formatNumber(stats.stored - stats.analyzed),
                ],
                ["عمر أقدم صورة بلا بصمة", formatWait(stats.oldestSeconds)],
              ].map(([title, value]) => (
                <div key={title}>
                  <dt className="text-xs text-slate-400">{title}</dt>
                  <dd className="tabular mt-1 text-slate-200">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="rounded-xl border border-white/10 p-3">
              <h3 className="font-medium">
                زمن الانتظار لـ 95% من الصور المقاسة
              </h3>
              <dl className="mt-2 space-y-2">
                {[
                  ["حفظ الرسالة ← إنشاء سجل التنزيل", stats.trackingP95Seconds],
                  [
                    "حفظ الرسالة ← بدء آخر محاولة تنزيل ناجحة",
                    stats.attemptP95Seconds,
                  ],
                  ["بدء المحاولة ← تسجيل البصمة", stats.afterAttemptP95Seconds],
                  ["حفظ الرسالة ← تسجيل البصمة", stats.p95Seconds],
                ].map(([label, seconds]) => (
                  <div key={label} className="flex justify-between gap-2">
                    <dt className="text-slate-400">{label}</dt>
                    <dd className="tabular shrink-0">
                      {formatWait(seconds as number | null)}
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="mt-2 text-xs text-slate-300">
                تأخر بدء آخر محاولة أكثر من 15 ثانية:{" "}
                {formatNumber(stats.delayedAttempt)} صورة. تأخر تسجيل البصمة
                أكثر من دقيقتين بعد آخر تحديث للوسيط:{" "}
                {formatNumber(stats.delayedReading)} صورة على الأقل.
              </p>
              <p className="mt-2 text-xs text-slate-400">
                متوسط الانتظار للبصمة: {formatWait(stats.meanSeconds)}. يشمل
                الجزء الثاني التنزيل والمعالجة، وتُحسب أزمنة المراحل بشكل مستقل.
              </p>
            </div>
            <p>
              روابط تلقائية باقية: {formatNumber(stats.automatic)} · تراجعات
              مبكرة مسجّلة: {formatNumber(grouping.autoLinksUndoneWithin24h)} ·
              نسبة التراجع للروابط المنشأة خلال الفترة:{" "}
              {grouping.recentAutoLinkUndoPercent == null
                ? "—"
                : `${formatNumber(grouping.recentAutoLinkUndoPercent)}%`}
            </p>
            <p>
              تعارضات معلّقة حُدّثت خلال الفترة: {formatNumber(stats.conflicts)} ·
              إجمالي الاقتراحات المعلّقة الآن:{" "}
              {formatNumber(grouping.pendingCount)}
            </p>
            {stats.fresh + stats.reused > 0 ? (
              <p>
                دفعات تحليل مسجّلة: {formatNumber(stats.batches)} · إعادة استخدام
                البصمات معلومة المصدر:{" "}
                {percent(stats.reused, stats.fresh + stats.reused)} (
                {formatNumber(stats.reused)} من{" "}
                {formatNumber(stats.fresh + stats.reused)})
              </p>
            ) : null}
            {grouping.sources?.length ? (
              <details className="rounded-xl border border-white/10 p-3">
                <summary className="cursor-pointer font-medium">
                  توزيع التحليل على أبرز المصادر
                </summary>
                <p className="my-2 text-xs text-slate-400">
                  رموز مختصرة للمجموعة والمرسل. توزّع حصة الدفعة على صورها، ولا
                  تمثل فاتورة. الشرطة تعني أن الحصة غير متاحة.
                </p>
                <table className="w-full text-start text-xs">
                  <thead>
                    <tr>
                      <th scope="col">المجموعة / المرسل</th>
                      <th scope="col">جديدة</th>
                      <th scope="col">معادة</th>
                      <th scope="col">حصة الدفعات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {grouping.sources.map((source) => (
                      <tr
                        key={`${source.channel}:${source.supplier}`}
                        className="border-t border-white/10 text-center"
                      >
                        <th scope="row" className="py-2 font-mono font-normal">
                          <bdi>{source.channel}</bdi>
                          <br />
                          <bdi>{source.supplier ?? "غير معروف"}</bdi>
                        </th>
                        <td>{formatNumber(source.fresh)}</td>
                        <td>{formatNumber(source.reused)}</td>
                        <td>{formatNumber(source.units)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            ) : null}
            {grouping.daily ? (
              <p
                className={
                  grouping.daily.used >= grouping.daily.limit
                    ? "text-amber-300"
                    : "text-slate-300"
                }
              >
                محاولات التحليل اليوم (UTC): {formatNumber(grouping.daily.used)}{" "}
                من {formatNumber(grouping.daily.limit)}
                {grouping.daily.used >= grouping.daily.limit
                  ? " · بلغ الحدّ اليومي"
                  : ""}
              </p>
            ) : null}
          </div>
        ) : (
          <Empty>تعذّر الحصول على مؤشرات التجميع.</Empty>
        )}
      </Card>

      <Card title="القنوات">
        <div className="space-y-3 text-sm">
          <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
            <p className="mb-1 text-xs text-slate-400">واتساب</p>
            {data.whatsapp ? (
              <p className="text-slate-200">
                <span className="font-mono text-xs">
                  {data.whatsapp.instanceName}
                </span>
                <span className="mx-2 text-slate-400">•</span>
                {data.whatsapp.status}
                <span className="mx-2 text-slate-400">•</span>
                {data.whatsapp.autoReplyEnabled
                  ? "رد آلي مفعّل"
                  : "رد آلي متوقف"}
                {data.whatsapp.autoReplyTested ? null : (
                  <span className="text-amber-300"> • لم يُختبر</span>
                )}
              </p>
            ) : (
              <Empty>غير مربوط</Empty>
            )}
          </div>
          <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
            <p className="mb-1 text-xs text-slate-400">ميتا</p>
            {data.meta.length === 0 ? (
              <Empty>لا صفحات مربوطة</Empty>
            ) : (
              <ul className="space-y-1">
                {data.meta.map((entry) => {
                  const expired =
                    entry.accessTokenExpiresAt !== null &&
                    new Date(entry.accessTokenExpiresAt).getTime() <=
                      Date.now();
                  return (
                    <li key={entry.pageName} className="text-slate-200">
                      {entry.pageName}
                      {entry.instagramUsername
                        ? ` / @${entry.instagramUsername}`
                        : ""}
                      {expired ? (
                        <Badge tone="bad">التوكن منتهٍ</Badge>
                      ) : (
                        <span className="ml-2 text-xs text-slate-400">
                          ينتهي {formatDateTime(entry.accessTokenExpiresAt)}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </Card>

      <Card title="الردود الآلية (7 أيام)">
        <div className="space-y-4">
          <div>
            <p className="mb-2 text-xs text-slate-400">واتساب</p>
            <StatusBadgeList
              rows={data.autoReplies7d.whatsapp}
              emptyLabel="لا نشاط"
            />
          </div>
          <div>
            <p className="mb-2 text-xs text-slate-400">ميتا</p>
            <StatusBadgeList
              rows={data.autoReplies7d.meta}
              emptyLabel="لا نشاط"
            />
          </div>
        </div>
      </Card>
    </div>
  );
}
