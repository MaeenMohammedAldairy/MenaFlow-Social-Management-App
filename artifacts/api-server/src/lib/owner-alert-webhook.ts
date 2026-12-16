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
  ) => Promise<{ ok?: boolean; status?: number } | unknown>;
  now?: () => number;
  throttleMs?: number;
  log?: { warn: (obj: Record<string, unknown>, msg: string) => void };
};

export const WEBHOOK_THROTTLE_MS = 10 * 60 * 1000;
export const WEBHOOK_TIMEOUT_MS = 5_000;
const DISCORD_CONTENT_MAX_LENGTH = 2_000;
const DISCORD_HOSTS = new Set([
  "discord.com",
  "discordapp.com",
  "canary.discord.com",
  "ptb.discord.com",
]);

/**
 * Native Discord incoming webhooks expect `{ content }` (max 2,000 chars) and
 * reject `{ text }` with HTTP 400 unless the URL ends in `/slack`.
 */
export function isDiscordWebhookUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      DISCORD_HOSTS.has(parsed.hostname.toLowerCase()) &&
      parsed.pathname.startsWith("/api/webhooks/") &&
      !parsed.pathname.replace(/\/+$/, "").endsWith("/slack")
    );
  } catch {
    return false;
  }
}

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

    const payload = isDiscordWebhookUrl(url)
      ? { content: text.slice(0, DISCORD_CONTENT_MAX_LENGTH) }
      : {
          text,
          // Slack renders `text`; structured alerts stay attached for generic
          // webhook receivers (and Discord's `/slack` compatibility endpoint).
          alerts: critical.map(({ code, message }) => ({ code, message })),
        };

    try {
      const response = (await deps.fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      })) as { ok?: boolean; status?: number } | undefined;
      if (response && response.ok === false) {
        deps.log?.warn(
          { status: response.status },
          "Critical owner alert webhook returned non-OK status",
        );
        return "failed";
      }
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
