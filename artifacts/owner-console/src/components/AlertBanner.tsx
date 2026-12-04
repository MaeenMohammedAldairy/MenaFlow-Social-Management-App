import { useState } from "react";
import { useApi } from "../lib/api";
import type { AlertsResponse } from "../lib/types";

/**
 * The red banner.
 *
 * The owner console exists so the operator learns about a silent failure before
 * a merchant does. The Workers page already shows per-worker detail, but it is
 * one click away and only covers workers; this banner is the first thing on
 * every tab and covers the conditions that have no page of their own —
 * push notifications unconfigured, an environment still carrying a removed
 * feature flag, a database that does not have the tables it should.
 *
 * Renders nothing when the deployment is healthy, so a green console stays quiet.
 */
export function AlertBanner({ token }: { token: string }) {
  // Must send the operator bearer token: an empty token gets 401 on every
  // 30s poll (hiding critical alerts) and trips the server auth rate limiter.
  const { data } = useApi<AlertsResponse>("/alerts", token, 30_000);
  const [expanded, setExpanded] = useState(false);

  if (!data || data.alerts.length === 0) return null;

  const critical = data.critical > 0;
  const shown = expanded ? data.alerts : data.alerts.slice(0, 3);

  return (
    <section
      role="alert"
      aria-live="polite"
      className={`rounded-2xl border px-5 py-4 ${
        critical
          ? "border-rose-500/50 bg-rose-500/10 text-rose-100"
          : "border-amber-500/40 bg-amber-500/10 text-amber-100"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">
          {critical
            ? `${data.critical} مشكلة حرجة تحتاج إصلاحاً الآن`
            : `${data.warnings} تحذير تشغيلي`}
        </h2>
        {data.alerts.length > 3 ? (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            className="rounded-lg border border-white/15 px-2.5 py-1 text-xs"
          >
            {expanded ? "أقل" : `كل التنبيهات (${data.alerts.length})`}
          </button>
        ) : null}
      </div>
      <ul className="mt-3 space-y-2 text-xs leading-6">
        {shown.map((alert) => (
          <li key={alert.code} className="rounded-xl bg-black/20 px-3 py-2">
            <span className="font-semibold">{alert.message}</span>
            <span className="block opacity-80">{alert.hint}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-[11px] opacity-60">
        تُحسب الآن من هذه العملية مباشرة · تُحدَّث كل ٣٠ ثانية
      </p>
    </section>
  );
}
