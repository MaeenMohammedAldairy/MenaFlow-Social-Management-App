/**
 * Fires a one-shot webhook when the owner alert rules turn critical.
 *
 * The owner banner answers "is anything silently broken right now?" only for
 * whoever has `/owner` open. A database that falls over at 03:00 stays red on a
 * tab nobody is watching until morning. This module closes that gap for the
 * deployments that opt in via `MENA_OWNER_ALERT_WEBHOOK_URL` (a Slack- or
 * Discord-compatible incoming webhook): one POST with the critical alerts, at
 * most once per `throttleMs`, fire-and-forget, never blocking the response.
 *
 * Deliberately narrow: it sends on critical only (warnings stay in the banner),
 * stamps the throttle before the send, and treats a webhook failure as a log
 * line — never as an error for the console.
 *
 * Pure factory + injected dependencies so the rules are testable without HTTP.
 */

export type WebhookAlert = {
  code: string;
  severity: "critical" | "warning";
  message: string;
  hint: string;
};

export type OwnerAlertNotifierDeps = {
  fetchImpl: (
    url: string,
    init: {
      method: string;
      headers: Record<string, string>;
      body: string;
      signal?: AbortSignal;
    },
  ) => Promise<unknown>;
  now?: () => number;
  throttleMs?: number;
  log?: { warn: (obj: Record<string, unknown>, msg: string) => void };
};

export const WEBHOOK_THROTTLE_MS = 10 * 60 * 1000;
export const WEBHOOK_TIMEOUT_MS = 5_000;

export type OwnerAlertNotifyResult =
  | "disabled"
  | "nothing-critical"
  | "throttled"
  | "sent"
  | "failed";

export function createOwnerAlertNotifier(deps: OwnerAlertNotifierDeps) {
  const now = deps.now ?? (() => Date.now());
  const throttleMs = deps.throttleMs ?? WEBHOOK_THROTTLE_MS;
  let lastSentAt = Number.NEGATIVE_INFINITY;

  return async function maybeNotifyCriticalAlerts(
    alerts: readonly WebhookAlert[],
    env: Record<string, string | undefined>,
  ): Promise<OwnerAlertNotifyResult> {
    const url = env.MENA_OWNER_ALERT_WEBHOOK_URL?.trim();
    if (!url) return "disabled";

    const critical = alerts.filter((alert) => alert.severity === "critical");
    if (critical.length === 0) return "nothing-critical";

    const at = now();
    if (at - lastSentAt < throttleMs) return "throttled";
    // Stamp before the send: two owner-console polls racing through the same
    // critical window must not both reach the webhook.
    lastSentAt = at;

    const lines = critical.map(
      (alert) => `• ${alert.message}\n  ${alert.hint}`,
    );
    const text = `MenaFlow — ${critical.length} مشكلة حرجة تحتاج الانتباه الآن\n${lines.join("\n")}`;

    try {
      await deps.fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text,
          // Slack renders only `text`; the structured copy is for webhooks
          // that do parse it (Discord ignores unknown fields too).
          alerts: critical.map(({ code, message }) => ({ code, message })),
        }),
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      return "sent";
    } catch (error) {
      deps.log?.warn(
        { err: error },
        "Critical owner alert webhook failed",
      );
      return "failed";
    }
  };
}
