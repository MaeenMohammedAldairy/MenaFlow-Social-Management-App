import { useState } from "react";
import { useApi } from "../lib/api";
import {
  formatAge,
  formatDateTime,
  formatNumber,
  formatStatus,
  statusTone,
} from "../lib/format";
import type {
  AutoRepliesResponse,
  AutoReplyDecisions,
  AutoReplyFailure,
} from "../lib/types";
import { Badge, BarList, Card, Empty, StateNote } from "../components/ui";

const windows = [
  { key: "24h", label: "24 ساعة" },
  { key: "7d", label: "7 أيام" },
  { key: "30d", label: "30 يومًا" },
] as const;

const statusBarColors: Record<string, string> = {
  [formatStatus("sent")]: "bg-emerald-400/70",
  [formatStatus("failed")]: "bg-rose-400/70",
  [formatStatus("unknown")]: "bg-amber-400/70",
  [formatStatus("skipped")]: "bg-sky-400/60",
};

const errorCodeLabels: Record<string, string> = {
  AUTO_REPLY_FACTS_UNVERIFIED: "أرقام غير مطابقة للكتالوج (مسحوب للمراجعة)",
  AUTO_REPLY_LOOP_GUARD: "تجاوز حد الساعة للمراجعة",
  SUPERSEDED_BY_NEWER_MESSAGE: "سبقته رسالة أحدث",
};
function errorCodeLabel(code: string): string {
  return errorCodeLabels[code] ?? code;
}

type ChannelAutoReplyData = AutoRepliesResponse["whatsapp"];

const decisionChips: Array<{
  key: keyof AutoReplyDecisions;
  label: string;
  className: string;
}> = [
  {
    key: "grounded",
    label: "من أول محاولة",
    className: "border-emerald-400/20 bg-emerald-400/5 text-emerald-200",
  },
  {
    key: "corrected",
    label: "صُحّح ذاتيًا",
    className: "border-sky-400/20 bg-sky-400/5 text-sky-200",
  },
  {
    key: "clarification",
    label: "طلب توضيح من العميل",
    className: "border-violet-400/20 bg-violet-400/5 text-violet-200",
  },
  {
    key: "withheld",
    label: "مسحوب للمراجعة",
    className: "border-amber-400/20 bg-amber-400/5 text-amber-200",
  },
];

function DecisionStrip({ decisions }: { decisions: AutoReplyDecisions }) {
  const total =
    decisions.grounded +
    decisions.corrected +
    decisions.clarification +
    decisions.withheld;
  if (total === 0) return null;
  return (
    <div className="mb-4">
      <p
        className="mb-2 text-xs text-slate-400"
        title="قرار خط المعالجة افهم ← أنشئ ← تحقق ← صحّح لكل رد آلي في النافذة."
      >
        قرار خط المعالجة
      </p>
      <div className="flex flex-wrap gap-2">
        {decisionChips.map((chip) => (
          <span
            key={chip.key}
            className={`tabular rounded-lg border px-2 py-1 text-xs ${chip.className}`}
          >
            {chip.label}: {formatNumber(decisions[chip.key])}
          </span>
        ))}
      </div>
    </div>
  );
}

function ChannelSummaryCard({
  title,
  windowLabel,
  channel,
  emptyLabel,
}: {
  title: string;
  windowLabel: string;
  channel: ChannelAutoReplyData;
  emptyLabel: string;
}) {
  return (
    <Card title={title} hint={`النافذة: ${windowLabel}`}>
      <dl className="mb-4 grid grid-cols-3 gap-3 text-sm">
        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
          <dt className="text-xs text-slate-400">مستحق الآن</dt>
          <dd className="tabular mt-1 text-lg text-slate-100">
            {formatNumber(channel.backlog)}
          </dd>
        </div>
        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
          <dt className="text-xs text-slate-400">أقدم انتظار</dt>
          <dd className="mt-1 text-lg text-slate-100">
            {formatAge(channel.oldestPendingAt)}
          </dd>
        </div>
        <div
          className="rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-3"
          title="ردود وُلّدت لكنها فشلت في فحص الحقائق — لم تُرسل، وتنتظر اعتماد التاجر من داخل الوارد."
        >
          <dt className="text-xs text-amber-200/80">بانتظار الاعتماد</dt>
          <dd className="tabular mt-1 text-lg text-amber-100">
            {formatNumber(channel.withheld)}
          </dd>
        </div>
      </dl>

      {channel.decisions ? <DecisionStrip decisions={channel.decisions} /> : null}

      <p className="mb-2 text-xs text-slate-400">توزيع الحالات</p>
      <BarList
        items={channel.byStatus.map((row) => ({
          label: formatStatus(row.status),
          value: row.total,
        }))}
        emptyLabel={emptyLabel}
        colors={statusBarColors}
      />

      <p className="mt-5 mb-2 text-xs text-slate-400">أكثر الرموز تكرارًا</p>
      <ul className="space-y-2 text-sm">
        {channel.topErrors.length === 0 ? (
          <Empty>لا أخطاء</Empty>
        ) : (
          channel.topErrors.map((row) => (
            <li
              key={row.errorCode}
              className="flex items-center justify-between gap-3 rounded-lg border border-white/5 bg-white/[0.02] px-3 py-2"
            >
              <span className="text-xs text-slate-300">
                {errorCodeLabel(row.errorCode)}
              </span>
              <span className="tabular text-xs text-slate-400">
                {formatNumber(row.total)}
              </span>
            </li>
          ))
        )}
      </ul>
    </Card>
  );
}

function FailureTable({
  rows,
  emptyLabel,
}: {
  rows: AutoReplyFailure[];
  emptyLabel: string;
}) {
  if (rows.length === 0) return <Empty>{emptyLabel}</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-right text-sm">
        <thead className="text-xs text-slate-400">
          <tr>
            <th className="pb-2 font-normal">المساحة</th>
            <th className="pb-2 font-normal">الحالة</th>
            <th className="pb-2 font-normal">الرمز</th>
            <th className="pb-2 font-normal">الوقت</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-white/5">
          {rows.map((row) => (
            <tr key={row.id}>
              <td className="py-2 text-slate-200">
                {row.workspaceName ?? row.workspaceId.slice(0, 8)}
              </td>
              <td className="py-2">
                <Badge tone={statusTone(row.status)}>
                  {formatStatus(row.status)}
                </Badge>
              </td>
              <td className="py-2 text-xs text-slate-400">
                {row.errorCode ?? "—"}
              </td>
              <td className="py-2 text-xs text-slate-500">
                {formatDateTime(row.completedAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AutoReplies({ token }: { token: string }) {
  const [windowKey, setWindowKey] =
    useState<(typeof windows)[number]["key"]>("24h");
  const { data, error, loading } = useApi<AutoRepliesResponse>(
    `/auto-replies?window=${windowKey}`,
    token,
    30_000,
  );

  const backlog = (data?.whatsapp.backlog ?? 0) + (data?.meta.backlog ?? 0);
  const windowLabel =
    windows.find((entry) => entry.key === windowKey)?.label ?? windowKey;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-end gap-3">
        <div className="flex gap-1 rounded-xl border border-white/10 bg-white/[0.03] p-1">
          {windows.map((entry) => (
            <button
              key={entry.key}
              type="button"
              onClick={() => setWindowKey(entry.key)}
              className={`rounded-lg px-3 py-1.5 text-xs transition ${
                windowKey === entry.key
                  ? "bg-emerald-500/20 text-emerald-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>

      {!data ? (
        <StateNote loading={loading} error={error} />
      ) : (
        <>
          <div
            className={`rounded-2xl border px-5 py-4 text-sm ${
              backlog > 0
                ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
            }`}
          >
            {backlog > 0
              ? `يوجد ${formatNumber(backlog)} رد مستحق لم يُنفّذ بعد — تحقّق من صفحة العمال.`
              : "لا تراكم في الطوابير: العمال يستهلكون العمل المستحق."}
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            <ChannelSummaryCard
              title="واتساب"
              windowLabel={windowLabel}
              channel={data.whatsapp}
              emptyLabel="لا أحداث في هذه النافذة"
            />
            <ChannelSummaryCard
              title="فيسبوك / إنستغرام"
              windowLabel={windowLabel}
              channel={data.meta}
              emptyLabel="لا مهام في هذه النافذة"
            />
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            <Card title="آخر إخفاقات واتساب">
              <FailureTable
                rows={data.whatsapp.recentFailures}
                emptyLabel="لا إخفاقات"
              />
            </Card>
            <Card title="آخر إخفاقات ميتا">
              <FailureTable rows={data.meta.recentFailures} emptyLabel="لا إخفاقات" />
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
