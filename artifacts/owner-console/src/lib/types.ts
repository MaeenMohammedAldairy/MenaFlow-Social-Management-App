export type StatusCount = { status: string; total: number };
export type ErrorCount = { errorCode: string; total: number };

export type SessionResponse = {
  mode: "clerk" | "token" | "dev";
  scope: string;
  serverTime: string;
};

export type OverviewResponse = {
  generatedAt: string;
  period: string;
  workspaces: {
    total: number;
    last30Days: number;
    byPlan: { planId: string; total: number }[];
    byStatus: StatusCount[];
  };
  usage: { aiGenerations: number; postsCreated: number };
  channels: {
    whatsapp: { total: number; autoReplyEnabled: number };
    meta: { total: number; expiredTokens: number };
  };
  orders: { total: number; last30Days: number };
  inbox: { metaItems24h: number; whatsappInbound24h: number };
  autoReplies: {
    whatsapp24h: StatusCount[];
    meta24h: StatusCount[];
    backlog: { whatsapp: number; meta: number };
  };
  extractions?: {
    queued: number;
    quotaPaused: number;
    failed24h: number;
    completed24h: number;
  };
  mediaDownloads?: {
    pending: number;
    failed24h: number;
  };
  push?: {
    activeTokens: number;
    outboxQueued: number;
    outboxFailed24h: number;
    outboxUnknown24h: number;
    receiptsPending: number;
    receiptsError24h: number;
    receiptsExpired24h: number;
  };
};

export type AutoReplyFailure = {
  id: string;
  workspaceId: string;
  workspaceName: string | null;
  status: string;
  errorCode: string | null;
  completedAt: string | null;
};

export type AutoReplyDecisions = {
  grounded: number;
  corrected: number;
  clarification: number;
  withheld: number;
};

export type AutoRepliesResponse = {
  window: "24h" | "7d" | "30d";
  since: string;
  whatsapp: {
    byStatus: StatusCount[];
    topErrors: ErrorCount[];
    withheld: number;
    /**
     * Pipeline decision telemetry for this window. The route answers `null`
     * only when the telemetry query itself fails (a database that has not had
     * `20261211031130_auto_reply_decision.sql` applied yet); the page hides the
     * row then rather than showing four zeroes as if nothing happened.
     */
    decisions?: AutoReplyDecisions | null;
    backlog: number;
    oldestPendingAt: string | null;
    recentFailures: AutoReplyFailure[];
  };
  meta: {
    byStatus: StatusCount[];
    topErrors: ErrorCount[];
    withheld: number;
    decisions?: AutoReplyDecisions | null;
    backlog: number;
    oldestPendingAt: string | null;
    recentFailures: AutoReplyFailure[];
  };
};

export type WorkerSnapshot = {
  name: string;
  intervalMs: number;
  startedAt: string;
  running: boolean;
  lastRunStartedAt: string | null;
  lastRunFinishedAt: string | null;
  lastRunDurationMs: number | null;
  consecutiveErrors: number;
  lastError: string | null;
  lastErrorAt: string | null;
  stale: boolean;
};

export type WorkersResponse = {
  generatedAt: string;
  database: { ok: boolean; latencyMs: number | null };
  workers: WorkerSnapshot[];
  attention: number;
};

export type WorkspaceRow = {
  id: string;
  name: string;
  createdAt: string;
  planId: string | null;
  subscriptionStatus: string | null;
  trialEndsAt: string | null;
  members: number;
  aiGenerations: number;
  postsCreated: number;
  whatsapp: {
    instanceName: string;
    status: string;
    autoReplyEnabled: boolean;
  } | null;
  metaPage: string | null;
};

export type WorkspacesResponse = {
  items: WorkspaceRow[];
  hasMore: boolean;
};

export type WorkspaceDetailResponse = {
  grouping?: {
    pendingCount: number;
    autoLinksUndoneWithin24h: number;
    recentAutoLinkUndoPercent: number | null;
    daily: { limit: number; used: number } | null;
    sources?: Array<{
      channel: string;
      supplier: string | null;
      fresh: number;
      reused: number;
      units: number | null;
    }>;
    processing?: {
      visionMode: "off" | "live" | "shadow";
      received: number;
      stored: number;
      analyzed: number;
      pending: number;
      retrying: number;
      failed: number;
      expired: number;
      automatic: number;
      conflicts: number;
      batches: number;
      reused: number;
      fresh: number;
      meanSeconds: number | null;
      oldestSeconds: number | null;
      awaitingTracking?: number;
      oldestUntrackedSeconds?: number | null;
      trackingP95Seconds?: number | null;
      delayedAttempt: number;
      delayedReading: number;
      attemptP95Seconds: number | null;
      afterAttemptP95Seconds: number | null;
      p95Seconds: number | null;
    };
  } | null;
  workspace: {
    id: string;
    name: string;
    createdAt: string;
    createdBy: string;
    updatedAt: string;
  };
  effectiveSubscription?: { planId: string; status: string };
  subscription: {
    planId: string;
    status: string;
    trialEndsAt: string | null;
    currentPeriodEnd: string | null;
  } | null;
  usage: {
    period: string;
    aiGenerations: number;
    postsCreated: number;
    aiBreakdown?: {
      visionGrouping: number;
      visionLimit: number;
      productExtraction: number;
      autoReply: number;
      content: number;
      unclassified: number;
      remaining: number;
    };
  };
  members: number;
  whatsapp: {
    instanceName: string;
    status: string;
    autoReplyEnabled: boolean;
    autoReplyLanguage: string;
    autoReplyTested: boolean;
    connectedAt: string | null;
  } | null;
  meta: {
    pageName: string;
    instagramUsername: string | null;
    accessTokenExpiresAt: string | null;
    authorizationVerifiedAt: string | null;
  }[];
  orders: number;
  autoReplies7d: { whatsapp: StatusCount[]; meta: StatusCount[] };
};

export type OwnerAlert = {
  code: string;
  severity: "critical" | "warning";
  message: string;
  hint: string;
};

export type AlertsResponse = {
  generatedAt: string;
  alerts: OwnerAlert[];
  critical: number;
  warnings: number;
};
