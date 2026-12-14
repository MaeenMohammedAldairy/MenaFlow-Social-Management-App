import { createHash } from "node:crypto";
/**
 * What a refused fingerprint model call means for the next pass.
 *
 * The vision pass reads photos with the same metered call the buyer-facing
 * features use, so it is refused for the same two reasons, and they need
 * opposite answers. A provider fault — a timeout, a malformed answer, a missing
 * key — is worth another attempt in a quarter of an hour. An exhausted AI quota
 * is a billing state that lifts at the next period: retrying it every fifteen
 * minutes cannot succeed, and every attempt adds a refused call to the log that
 * reads like a fault in the grouping pass.
 *
 * The refusal is also not a fault of this pass. `callMeteredAiProvider` charges
 * before it calls the provider, so a spent quota costs nothing and changes
 * nothing: the photos stay unread and are grouped from the fingerprints already
 * stored. The plan therefore separates the two, so the caller logs the second
 * without a stack trace and waits for hours, not minutes.
 *
 * The defaults follow the product-extraction queue (`DEFAULT_EXTRACTION_QUOTA_PAUSE_MS`),
 * which pauses the same meter for the same reason.
 */

import { isQuotaExhaustedReason } from "./extraction-quota-policy.ts";

export const VISION_GROUPING_QUOTA_PAUSE_ENV_KEY =
  "AI_VISION_GROUPING_QUOTA_PAUSE_MS";

/** How long a workspace waits after its AI quota refuses a fingerprint call. */
export const DEFAULT_VISION_GROUPING_QUOTA_PAUSE_MS = 6 * 60 * 60_000;

/** How long a workspace waits after an ordinary failed fingerprint call. */
export const VISION_GROUPING_CALL_RETRY_MS = 15 * 60_000;

const MIN_VISION_GROUPING_QUOTA_PAUSE_MS = 5 * 60_000;

export function resolveVisionGroupingQuotaPauseMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const parsed = Number.parseInt(
    env[VISION_GROUPING_QUOTA_PAUSE_ENV_KEY]?.trim() ?? "",
    10,
  );
  if (!Number.isFinite(parsed) || parsed < 1) {
    return DEFAULT_VISION_GROUPING_QUOTA_PAUSE_MS;
  }
  return Math.max(MIN_VISION_GROUPING_QUOTA_PAUSE_MS, parsed);
}

/**
 * True when the model call was refused because the workspace's AI quota is
 * spent, as opposed to failing on the way to an answer.
 *
 * Both halves are checked because the error reaches this pass two ways: as the
 * `SubscriptionAiQuotaError` the meter throws, and as a re-thrown or logged copy
 * that kept only its message. A provider fault carries neither.
 */
export function isVisionGroupingQuotaError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return (
    name === "SubscriptionAiQuotaError" ||
    isQuotaExhaustedReason(typeof message === "string" ? message : "")
  );
}

export type VisionGroupingCallFailurePlan =
  | {
      /** The quota, not the call, is spent: wait for the next period. */
      kind: "quota_pause";
      retryAt: Date;
      /**
       * What the meter reported. `used` is measured against the denied ceiling;
       * `shareLimit` is the ceiling that refused — the vision share or the full plan. Quoted separately so a `2/2` never reads as a spent plan.
       */
      quota: { used: number; shareLimit: number } | null;
    }
  | {
      /** An ordinary fault: worth another attempt soon. */
      kind: "retry";
      retryAt: Date;
    };

/** What the counters say the meter would compare a vision call against. */
export type VisionGroupingQuotaHeadroom = {
  /** Vision calls this period, or total calls if the plan is exhausted. */
  used: number;
  /** The corresponding vision or total ceiling. */
  shareLimit: number;
};

/**
 * Whether the counters say the meter would refuse a vision call right now.
 *
 * The meter decides under the subscription row's lock by taking a unit only
 * while `used < limit`; this is the same comparison, made from a read. It is a
 * pre-check, not a replacement: when it says there is room the meter is still
 * asked, and still refuses if the room was taken in between.
 */
export function isVisionGroupingShareSpent(
  headroom: VisionGroupingQuotaHeadroom | null,
): boolean {
  return headroom !== null && headroom.used >= headroom.shareLimit;
}

export function planVisionGroupingCallFailure(input: {
  error: unknown;
  now?: Date;
  quotaPauseMs?: number;
  retryMs?: number;
}): VisionGroupingCallFailurePlan {
  const now = input.now ?? new Date();
  // The dispatcher tried no provider. Preserve its absolute cooldown deadline
  // through the metering/refund path instead of adding a fresh 15-minute delay.
  if (input.error && typeof input.error === "object") {
    const { name, retryAtMs } = input.error as { name?: unknown; retryAtMs?: unknown };
    if (name === "AiProvidersCoolingDownError" && typeof retryAtMs === "number" &&
        Number.isFinite(retryAtMs)) {
      return { kind: "retry", retryAt: new Date(Math.max(now.getTime() + 1_000, retryAtMs)) };
    }
  }
  if (!isVisionGroupingQuotaError(input.error)) {
    return {
      kind: "retry",
      retryAt: new Date(
        now.getTime() + (input.retryMs ?? VISION_GROUPING_CALL_RETRY_MS),
      ),
    };
  }
  const { used, limit } = input.error as { used?: unknown; limit?: unknown };
  return {
    kind: "quota_pause",
    retryAt: new Date(
      now.getTime() +
        (input.quotaPauseMs ?? resolveVisionGroupingQuotaPauseMs()),
    ),
    quota:
      typeof used === "number" && typeof limit === "number"
        ? { used, shareLimit: limit }
        : null,
  };
}

// Stable nested cohorts. A rollout can only lower an existing permission;
// it never opts a workspace or a group into automation or model spending.
export function allowsAutomaticGrouping(
  scope: {workspaceId: string; instanceName: string; groupId: string},
  configured = process.env.WHATSAPP_AUTO_LINK_PERCENT,
): boolean {
  if (configured == null || !configured.trim()) return true;
  if (!/^(?:100|[1-9]?\d)$/.test(configured.trim())) return false;
  const percentage = Number(configured);
  if (percentage === 0 || percentage === 100) return percentage === 100;
  const bucket = createHash("sha256")
    .update(JSON.stringify([scope.workspaceId, scope.instanceName, scope.groupId]))
    .digest().readUInt32BE(0) % 100;
  return bucket < percentage;
}
