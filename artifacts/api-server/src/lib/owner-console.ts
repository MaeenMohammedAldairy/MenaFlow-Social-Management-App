import { createHash, timingSafeEqual } from "node:crypto";
import {
  calendarPeriodKey,
  entitlementsForRow,
  type SubscriptionRow,
} from "./entitlements.ts";

/**
 * Access rules for the owner console.
 *
 * The console is an internal surface: it must never become reachable with a
 * normal customer session. Access is granted either by a signed-in Clerk user
 * listed in `MENA_OWNER_USER_IDS`, or by a static console token configured in
 * `MENA_OWNER_CONSOLE_TOKEN` (comma-separated, so a token can be rotated
 * without downtime). With neither configured the console is disabled, and every
 * request is answered as if the route did not exist.
 */
export type OwnerConsoleMode = "clerk" | "token" | "dev" | "disabled";

export type OwnerConsoleAccess = {
  allowed: boolean;
  mode: OwnerConsoleMode;
  reason: "ok" | "disabled" | "missing" | "rejected";
  userId: string | null;
};

function splitList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function ownerUserIds(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return splitList(env.MENA_OWNER_USER_IDS);
}

export function ownerConsoleTokens(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return splitList(env.MENA_OWNER_CONSOLE_TOKEN).filter(
    (token) => token.length >= 24,
  );
}

function localDevOwnerConfigured(env: NodeJS.ProcessEnv): boolean {
  return (
    env.NODE_ENV === "development" &&
    env.MENA_AUTH_DISABLED === "true" &&
    Boolean(env.MENA_OWNER_EMAIL?.trim())
  );
}

export function ownerConsoleMode(
  env: NodeJS.ProcessEnv = process.env,
): OwnerConsoleMode {
  if (ownerConsoleTokens(env).length > 0) return "token";
  if (ownerUserIds(env).length > 0) return "clerk";
  if (localDevOwnerConfigured(env)) return "dev";
  return "disabled";
}

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  // Parsed by hand instead of a regular expression so a hostile header such as
  // "bearer" followed by thousands of spaces stays linear.
  const separator = header.indexOf(" ");
  if (separator <= 0) return null;
  if (header.slice(0, separator).toLowerCase() !== "bearer") return null;
  const token = header.slice(separator + 1).trim();
  return token.length > 0 ? token : null;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Compares a console token against the configured ones in constant time. */
export function matchesOwnerConsoleToken(
  candidate: string | null | undefined,
  tokens: string[] = ownerConsoleTokens(),
): boolean {
  if (!candidate || tokens.length === 0) return false;
  const provided = digest(candidate);
  return tokens.some((token) => timingSafeEqual(digest(token), provided));
}

export function resolveOwnerConsoleAccess(input: {
  userId: string | null;
  authorization: string | undefined;
  env?: NodeJS.ProcessEnv;
}): OwnerConsoleAccess {
  const env = input.env ?? process.env;
  const mode = ownerConsoleMode(env);
  if (mode === "disabled") {
    return { allowed: false, mode, reason: "disabled", userId: null };
  }
  if (mode === "dev") {
    return { allowed: true, mode, reason: "ok", userId: input.userId };
  }
  const token = bearerToken(input.authorization);
  if (token && matchesOwnerConsoleToken(token, ownerConsoleTokens(env))) {
    return { allowed: true, mode: "token", reason: "ok", userId: input.userId };
  }
  if (input.userId && ownerUserIds(env).includes(input.userId)) {
    return { allowed: true, mode: "clerk", reason: "ok", userId: input.userId };
  }
  return {
    allowed: false,
    mode,
    reason: input.userId || token ? "rejected" : "missing",
    userId: input.userId,
  };
}

/**
 * Formats the operator identifier persisted in `mena_operator_audit_events`.
 * Clerk sessions include the concrete `userId` so multiple owners can be told
 * apart; token and dev sessions keep their mode label.
 */
export function formatOwnerActor(
  mode: OwnerConsoleMode | string,
  userId: string | null | undefined,
): string {
  const normalizedMode = String(mode || "unknown");
  if (normalizedMode === "clerk" && userId?.trim()) {
    return `operator:clerk:${userId.trim()}`;
  }
  return `operator:${normalizedMode}`;
}

export type OwnerWindowKey = "24h" | "7d" | "30d";

export const ownerWindowHours: Record<OwnerWindowKey, number> = {
  "24h": 24,
  "7d": 24 * 7,
  "30d": 24 * 30,
};

export function parseOwnerWindow(value: unknown): {
  key: OwnerWindowKey;
  hours: number;
  since: Date;
} {
  const key =
    typeof value === "string" && value in ownerWindowHours
      ? (value as OwnerWindowKey)
      : "24h";
  const hours = ownerWindowHours[key];
  return { key, hours, since: new Date(Date.now() - hours * 60 * 60 * 1000) };
}

export function clampOwnerLimit(
  value: unknown,
  fallback = 25,
  max = 100,
): number {
  const parsed =
    typeof value === "string" ? Number.parseInt(value, 10) : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.trunc(parsed), max);
}

/** Current billing period key, matching `mena_workspace_subscription_usage`. */
export function ownerUsagePeriodKey(now: Date = new Date()): string {
  return calendarPeriodKey(now);
}

/**
 * Period key for a single workspace's active usage bucket — `billing:YYYY-MM-DD`
 * during an open paid billing period, UTC `YYYY-MM` otherwise — matching
 * `/owner/overview`, `consumeSubscriptionUsage`, and database quota enforcement.
 */
export function workspaceUsagePeriodKeyForSubscription(
  subscription: SubscriptionRow | null | undefined,
  now: Date = new Date(),
): string {
  if (!subscription) return ownerUsagePeriodKey(now);
  return entitlementsForRow(subscription, now).periodKey;
}

/**
 * Escapes PostgreSQL `LIKE`/`ILIKE` wildcards using its default backslash escape,
 * so searching `%` or `_` matches those literal characters instead of everything.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export const OWNER_AUTH_MAX_FAILURES = 10;
export const OWNER_AUTH_WINDOW_MS = 5 * 60_000;
export const OWNER_AUTH_BLOCK_MS = 10 * 60_000;
export const OWNER_AUTH_MAX_TRACKED_KEYS = 5_000;

type AuthAttempt = { firstFailureAt: number; count: number; blockedUntil: number };

/**
 * Sliding-window brute-force gate for the owner console.
 *
 * Previously failures below the block threshold were never expired (`windowMs`
 * was unused): one typo per week eventually locked the operator out, and every
 * unique source IP stayed in an unbounded `Map` for the life of the process.
 */
export function createAuthAttemptTracker(options: {
  now?: () => number;
  maxFailures?: number;
  windowMs?: number;
  blockMs?: number;
  maxKeys?: number;
} = {}) {
  const now = options.now ?? Date.now;
  const maxFailures = options.maxFailures ?? OWNER_AUTH_MAX_FAILURES;
  const windowMs = options.windowMs ?? OWNER_AUTH_WINDOW_MS;
  const blockMs = options.blockMs ?? OWNER_AUTH_BLOCK_MS;
  const maxKeys = options.maxKeys ?? OWNER_AUTH_MAX_TRACKED_KEYS;
  const attempts = new Map<string, AuthAttempt>();

  function prune(timestamp: number): void {
    for (const [key, entry] of attempts) {
      const expiredBlock = entry.blockedUntil !== 0 && entry.blockedUntil <= timestamp;
      const expiredWindow =
        entry.blockedUntil === 0 && timestamp - entry.firstFailureAt >= windowMs;
      if (expiredBlock || expiredWindow) attempts.delete(key);
    }
  }

  return {
    get size(): number {
      return attempts.size;
    },
    isBlocked(key: string): boolean {
      const entry = attempts.get(key);
      if (!entry) return false;
      const timestamp = now();
      if (entry.blockedUntil > timestamp) return true;
      if (
        entry.blockedUntil !== 0 ||
        timestamp - entry.firstFailureAt >= windowMs
      ) {
        attempts.delete(key);
      }
      return false;
    },
    /** Records a failure and returns true when this failure triggered a block. */
    recordFailure(key: string): boolean {
      const timestamp = now();
      if (attempts.size >= maxKeys && !attempts.has(key)) {
        prune(timestamp);
        // Map iterates in insertion order; evict the oldest tracked key if every
        // entry is still inside its window so memory stays strictly bounded.
        while (attempts.size >= maxKeys) {
          const oldest = attempts.keys().next().value as string | undefined;
          if (oldest === undefined) break;
          attempts.delete(oldest);
        }
      }
      const previous = attempts.get(key);
      const entry: AuthAttempt =
        previous &&
        previous.blockedUntil === 0 &&
        timestamp - previous.firstFailureAt < windowMs
          ? { ...previous, count: previous.count + 1 }
          : { firstFailureAt: timestamp, count: 1, blockedUntil: 0 };
      if (entry.count >= maxFailures) {
        entry.count = 0;
        entry.blockedUntil = timestamp + blockMs;
      }
      attempts.set(key, entry);
      return entry.blockedUntil > timestamp;
    },
    clear(key: string): void {
      attempts.delete(key);
    },
  };
}
