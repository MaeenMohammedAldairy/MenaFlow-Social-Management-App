import { sql, type SQL } from "drizzle-orm";
import { logger } from "./logger.ts";

/**
 * Single source of truth for "has every migration this build needs been applied?".
 *
 * `/api/readyz` used to keep its own 10-column list inline. It was never updated
 * after `whatsapp_auto_reply_events`, so on 2026-12-05 Render deployed code that
 * queried `dead_lettered_at`, `thumbnail_lease_expires_at`,
 * `buyer_notify_next_attempt_at` and `link_automation` against a database still
 * at `product_post_text`: `/readyz` answered 200 OK while every queue logged a
 * Drizzle `Failed query` stack trace every 3–10 seconds.
 *
 * Both `/api/readyz` and the background-worker gate now read THIS map, and
 * `schema-readiness.test.mjs` diffs it against
 * `lib/db/schema-snapshot/meta/0000_snapshot.json` .. latest snapshot: any column
 * or table added since the baseline that is missing here fails CI before merge.
 *
 * Deliberately catalog-based (not `supabase_migrations.schema_migrations`
 * `max(version)`): migrations applied through the SQL editor or Supabase MCP get
 * wall-clock versions that sort *after* repo versions even when repo files were
 * skipped. Checking the columns themselves can never be fooled that way.
 */
export const REQUIRED_SCHEMA_COLUMNS: Readonly<
  Record<string, readonly string[]>
> = {
  mena_inbound_webhook_events: [
    "id",
    "workspace_id",
    "platform",
    "event",
    "delivery_confirmed",
    "instance_name",
    "account_id",
    "context",
    "created_at",
  ],
  mena_order_delivery_events: [
    "buyer_notified_at",
    "buyer_notify_attempts",
    "buyer_notify_next_attempt_at",
    "buyer_notify_status",
    "buyer_notify_lease_expires_at",
  ],
  mena_order_events: [
    "buyer_notified_at",
    "buyer_notify_attempts",
    "buyer_notify_next_attempt_at",
    "buyer_notify_status",
    "buyer_notify_lease_expires_at",
  ],
  mena_meta_inbox_items: ["auto_reply_scheduling_pending"],
  mena_meta_order_intakes: ["client_request_id"],
  mena_order_items: ["order_id"],
  mena_orders: [
    "source_whatsapp_instance_name",
    "whatsapp_confirmation_status",
  ],
  mena_posts: ["scheduled_at"],
  // Engagement snapshots. Every column is listed because the guard treats a
  // table that is new since the baseline as an all-or-nothing addition — a
  // partially created table is a worse failure than a missing one.
  mena_post_metrics: [
    "id",
    "workspace_id",
    "post_id",
    "channel",
    "account_id",
    "platform_post_id",
    "impressions",
    "reach",
    "likes",
    "comments",
    "shares",
    "saves",
    "clicks",
    "fetched_at",
    "error",
    "created_at",
    "updated_at",
  ],
  mena_post_publications: [
    "id",
    "workspace_id",
    "post_id",
    "channel",
    "account_id",
    "platform_post_id",
    "permalink_url",
    "published_at",
    "last_synced_at",
    "sync_status",
    "sync_error",
    "created_at",
    "updated_at",
  ],
  mena_post_metric_snapshots: [
    "id",
    "workspace_id",
    "publication_id",
    "metric_name",
    "metric_value",
    "availability",
    "collected_at",
    "source_at",
    "source_metric_name",
    "source_metadata",
  ],
  mena_product_change_proposals: [
    "id",
    "workspace_id",
    "product_id",
    "suggestion_id",
    "diff",
    "status",
    "decided_by",
    "decided_at",
    "created_at",
    "updated_at",
  ],
  mena_product_changes: [
    "id",
    "workspace_id",
    "product_id",
    "field",
    "before_value",
    "after_value",
    "source_type",
    "source_id",
    "actor_id",
    "created_at",
  ],
  mena_product_extraction_events: [
    "id",
    "workspace_id",
    "job_id",
    "suggestion_id",
    "event",
    "context",
    "created_at",
  ],
  mena_product_extraction_sources: ["item_index"],
  mena_product_extraction_suggestions: [
    "group_key",
    "version",
    "item_index",
    "previous_suggestion_id",
    "sender_role",
    "match_strategy",
    "matched_product_id",
    "match_score",
    "extraction_input_hash",
    "ruleset_version",
    "model_version",
    "prompt_version",
    "media_state",
    "override_reason",
    "dismissed_from_status",
  ],
  mena_product_match_candidates: [
    "id",
    "workspace_id",
    "suggestion_id",
    "product_id",
    "strategy",
    "score",
    "reasons",
    "created_at",
  ],
  mena_products: [
    "normalized_name",
    "source_trust",
    "last_extraction_suggestion_id",
    "updated_by",
    "updated_reason",
    "raw_price_text",
    "price_status",
    "features",
    "specifications",
    "accessories",
    "post_text",
    "post_text_source",
    "post_text_meta",
    "post_text_updated_at",
    // Read by the catalog's margin column and the product editor.
    "cost_price",
  ],
  mena_push_notification_outbox: [
    "id",
    "workspace_id",
    "event_type",
    "recipient_user_id",
    "title",
    "body",
    "data",
    "dedupe_key",
    "status",
    "attempts",
    "next_run_at",
    "lease_expires_at",
    "sent_at",
    "recipient_count",
    "retry_tokens",
    "last_error",
    "created_at",
    "updated_at",
  ],
  mena_rate_limit_counters: ["key_hash", "hits", "reset_at"],
  mena_push_receipts: [
    "ticket_id",
    "notification_id",
    "token",
    "status",
    "attempts",
    "next_run_at",
    "lease_expires_at",
    "last_error",
    "created_at",
    "updated_at",
  ],
  // New table: all columns are listed because the gate treats a table that is
  // new since the baseline as an all-or-nothing addition. The intake route
  // keeps working (202) before the migration is applied, but /readyz and the
  // worker gate keep the deploy visibly behind until it is.
  mena_client_error_reports: [
    "id",
    "code",
    "report_day",
    "name",
    "message",
    "stack",
    "component_stack",
    "platform",
    "app_version",
    "build_number",
    "occurrence_count",
    "first_seen_at",
    "last_seen_at",
  ],
  mena_push_notification_tokens: [
    "id",
    "user_id",
    "token",
    "platform",
    "device_id",
    "enabled",
    "last_seen_at",
    "created_at",
    "updated_at",
  ],
  mena_webhook_idempotency: [
    "id",
    "provider",
    "event_key",
    "workspace_id",
    "created_at",
  ],
  mena_meta_auto_reply_jobs: [
    "auto_reply_decision",
  ],
  mena_meta_auto_reply_settings: [
    "auto_reply_tested_hash",
  ],
  mena_whatsapp_auto_reply_events: [
    "attempts",
    "next_run_at",
    "lease_expires_at",
    "auto_reply_decision",
  ],
  mena_whatsapp_bundle_member_overrides: [
    "primary_ad",
    "cover_media_id",
    "moved_to_bundle_id",
    "id",
    "owner_id",
    "workspace_id",
    "bundle_id",
    "message_id",
    "included",
    "decided_by",
    "created_at",
    "updated_at",
  ],
  mena_whatsapp_connections: ["phone_digits"],
  mena_whatsapp_direct_message_media: [
    "id",
    "owner_id",
    "workspace_id",
    "instance_name",
    "direct_message_id",
    "provider_message_id",
    "remote_jid_hash",
    "media_index",
    "media_type",
    "mime_type",
    "file_name",
    "size_bytes",
    "source_url",
    "source_metadata",
    "sha256",
    "storage_key",
    "storage_path",
    "storage_provider",
    "thumbnail_path",
    "thumbnail_attempts",
    "thumbnail_next_attempt_at",
    "thumbnail_lease_expires_at",
    "thumbnail_error",
    "download_status",
    "error_code",
    "download_attempts",
    "last_attempt_at",
    "next_attempt_at",
    "last_error",
    "created_at",
    "updated_at",
  ],
  mena_whatsapp_direct_messages: [
    "sender_name",
    "encrypted_text_body",
    "expires_at",
  ],
  mena_whatsapp_group_selections: ["product_auto_extract", "link_automation"],
  mena_whatsapp_image_fingerprints: [
    "id",
    "owner_id",
    "workspace_id",
    "media_id",
    "message_id",
    "image_sha256",
    "prompt_version",
    "fingerprint",
    "provider",
    "model",
    "created_at",
    "updated_at",
  ],
  mena_whatsapp_link_candidates: [
    "id",
    "owner_id",
    "workspace_id",
    "instance_name",
    "group_id",
    "source_message_id",
    "candidate_message_id",
    "candidate_group_key",
    "candidate_media_group_id",
    "reason",
    "rule",
    "confidence",
    "auto_acceptable",
    "evidence",
    "status",
    "engine_version",
    "first_seen_at",
    "updated_at",
  ],
  mena_whatsapp_message_media: [
    "thumbnail_attempts",
    "thumbnail_next_attempt_at",
    "thumbnail_lease_expires_at",
    "thumbnail_error",
  ],
  mena_whatsapp_messages: ["from_me"],
  mena_whatsapp_opt_outs: [
    "id",
    "owner_id",
    "workspace_id",
    "customer_id",
    "opted_out_at",
    "opted_in_at",
    "created_at",
    "updated_at",
  ],
  mena_whatsapp_order_intakes: ["encrypted_customer_data", "expires_at"],
  mena_whatsapp_product_extraction_jobs: [
    "request_generation",
    "claim_token",
    "ruleset_version",
    "reason_code",
    "prompt_version",
    "raw_extraction_response",
    "dedupe_key",
    "idempotency_key",
    "last_attempt_at",
    "dead_letter_at",
  ],
  mena_whatsapp_senders: [
    "id",
    "owner_id",
    "workspace_id",
    "instance_name",
    "group_id",
    "sender_key",
    "phone_digits",
    "lid_id",
    "display_name",
    "role",
    "trust",
    "product_message_count",
    "last_seen_at",
    "created_at",
    "updated_at",
  ],
  mena_whatsapp_webhook_inbox: [
    "delivery_key",
    "instance_name",
    "encrypted_payload",
    "claim_token",
    "attempts",
    "dead_lettered_at",
    "last_error",
    "available_at",
    "created_at",
  ],
  mena_workspace_deletion_requests: ["attempts", "last_error", "completed_at"],
  mena_clerk_account_deletion_jobs: [
    "user_id",
    "status",
    "attempts",
    "next_run_at",
    "lease_expires_at",
    "last_error",
    "created_at",
    "updated_at",
  ],
  // Read by the unprojected `select()` in `consumeSubscriptionUsage`, so a
  // database without it refuses every metered call, not only vision grouping.
  mena_workspace_subscriptions: ["vision_quota_paused_until"],
  mena_workspace_subscription_usage: [
    "ai_vision_grouping", "ai_product_extraction", "ai_auto_reply", "ai_content",
  ],
  // The operator's audit ledger. The console writes here in the same transaction
  // as a manual plan activation, so a database without it turns every activation
  // into a 500 after the plan row already moved — the order matters, and the gate
  // is what enforces "migration first".
  mena_operator_audit_events: [
    "id",
    "actor",
    "action",
    "workspace_id",
    "before",
    "after",
    "reference",
    "created_at",
  ],
  mena_workspaces: ["business_type", "country", "timezone"],
};

/**
 * Migrations that only replace a function (no new column) still change runtime
 * behavior. `20261204120000` aligned post-quota enforcement with billing-period
 * buckets; without the `billing:` marker an unmigrated function is caught too.
 */
export const REQUIRED_SCHEMA_FUNCTIONS: ReadonlyArray<{
  signature: string;
  marker: string;
  label: string;
}> = [
  {
    signature: "public.mena_enforce_post_subscription_limit()",
    marker: "billing:",
    label: "function:mena_enforce_post_subscription_limit(billing-period)",
  },
  {
    signature: "public.mena_enforce_post_subscription_limit()",
    marker: "2000000000",
    label: "function:mena_enforce_post_subscription_limit(unlimited-free)",
  },
  {
    signature: "public.mena_post_publications_keep_published_at()",
    marker: "OLD.published_at",
    label: "function:mena_post_publications_keep_published_at",
  },
];

/** Constraint changes can affect workers without adding any columns. */
export const REQUIRED_SCHEMA_CONSTRAINTS = [
  {
    kind: "check",
    table: "mena_push_notification_outbox",
    name: "mena_push_notification_outbox_event_type_check",
    marker: "subscription_warning",
    label:
      "constraint:mena_push_notification_outbox_event_type_check(subscription_warning)",
  },
  {
    kind: "check",
    table: "mena_operator_audit_events",
    name: "mena_operator_audit_events_action_check",
    marker: "plan.self_change",
    label:
      "constraint:mena_operator_audit_events_action_check(plan.self_change)",
  },
  {
    kind: "deferred_fk",
    table: "mena_product_publication_jobs",
    name: "mena_product_publication_jobs_post_id_fkey",
    marker: null,
    label: "constraint:mena_product_publication_jobs_post_id_fkey(initially_deferred)",
  },
] as const;

export const MISSING_SCHEMA_HINT =
  "Apply pending migrations in supabase/migrations/ in filename order (npx supabase db push --linked). See docs/SUPABASE_DATABASE_SETUP.md.";

export function flattenRequiredSchemaColumns(
  map: Readonly<Record<string, readonly string[]>> = REQUIRED_SCHEMA_COLUMNS,
): Array<readonly [string, string]> {
  return Object.entries(map).flatMap(([table, columns]) =>
    columns.map((column) => [table, column] as const),
  );
}

/**
 * Catalog-only probe (~1–2 ms, touches no user rows).
 * Functions resolve through search_path (leading "public." stripped) and
 * columns through current_schemas(false), so isolated test schemas work too.
 */
export function missingSchemaRequirementsSql(
  map: Readonly<Record<string, readonly string[]>> = REQUIRED_SCHEMA_COLUMNS,
): SQL {
  const pairs = flattenRequiredSchemaColumns(map);
  const columnValues = sql.join(
    pairs.map(([table, column]) => sql`(${table}, ${column})`),
    sql`, `,
  );
  const functionValues = sql.join(
    REQUIRED_SCHEMA_FUNCTIONS.map(
      (fn) => sql`(${fn.signature}, ${fn.marker}, ${fn.label})`,
    ),
    sql`, `,
  );
  const constraintValues = sql.join(
    REQUIRED_SCHEMA_CONSTRAINTS.map(
      (item) =>
        sql`(${item.table}, ${item.name}, ${item.kind}, ${item.marker}, ${item.label})`,
    ),
    sql`, `,
  );
  return sql`
    SELECT
      (
        SELECT COALESCE(
          array_agg(required.table_name || '.' || required.column_name ORDER BY required.table_name, required.column_name),
          ARRAY[]::text[]
        )
        FROM (VALUES ${columnValues}) AS required(table_name, column_name)
        LEFT JOIN information_schema.columns AS installed
          ON installed.table_schema = ANY (current_schemas(false))
          AND installed.table_name = required.table_name
          AND installed.column_name = required.column_name
        WHERE installed.column_name IS NULL
      ) AS missing_columns,
      (
        SELECT COALESCE(array_agg(required.label), ARRAY[]::text[])
        FROM (VALUES ${functionValues}) AS required(signature, marker, label)
        LEFT JOIN LATERAL (
          SELECT to_regprocedure(
            CASE WHEN required.signature LIKE 'public.%'
                 THEN substr(required.signature, 8)
                 ELSE required.signature END
          ) AS proc
        ) AS resolved ON true
        WHERE resolved.proc IS NULL
          OR pg_get_functiondef(resolved.proc)
             NOT LIKE '%' || required.marker || '%'
      ) AS missing_functions,
      (
        SELECT COALESCE(array_agg(required.label), ARRAY[]::text[])
        FROM (VALUES ${constraintValues}) AS required(table_name, constraint_name, kind, marker, label)
        WHERE NOT EXISTS (
          SELECT 1 FROM pg_constraint AS c
          JOIN pg_class AS t ON t.oid = c.conrelid
          JOIN pg_namespace AS n ON n.oid = t.relnamespace
          WHERE n.nspname = ANY (current_schemas(false))
            AND t.relname = required.table_name
            AND c.conname = required.constraint_name
            AND c.convalidated
            AND (
              (required.kind = 'check' AND c.contype = 'c'
                AND pg_get_constraintdef(c.oid) LIKE '%' || required.marker || '%')
              OR (required.kind = 'deferred_fk' AND c.contype = 'f'
                AND c.condeferrable AND c.condeferred)
            )
        )
      ) AS missing_constraints
  `;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export async function findMissingSchemaRequirements(): Promise<string[]> {
  const { db } = await import("@workspace/db");
  const result = await db.execute(missingSchemaRequirementsSql());
  const row = result.rows[0] as
    | {
        missing_columns?: unknown;
        missing_functions?: unknown;
        missing_constraints?: unknown;
      }
    | undefined;
  return [
    ...asStringArray(row?.missing_columns),
    ...asStringArray(row?.missing_functions),
    ...asStringArray(row?.missing_constraints),
  ];
}

const MISSING_SCHEMA_PG_CODES = new Set(["42P01", "42703"]);

/**
 * Drizzle wraps node-postgres errors as `Error("Failed query: …", { cause })`.
 * Walk the cause chain for `undefined_table` (42P01) / `undefined_column`
 * (42703) so one unmigrated deploy is recognised everywhere instead of only in
 * the workers that happen to poll first.
 */
export function isMissingSchemaError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && MISSING_SCHEMA_PG_CODES.has(code))
      return true;
    current = (current as { cause?: unknown }).cause;
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /(?:column|relation) "[^"]+" (?:of relation "[^"]+" )?does not exist/i.test(
    message,
  );
}

export const SCHEMA_GATE_RECHECK_MS = 15_000;
export const SCHEMA_GATE_LOG_INTERVAL_MS = 60_000;

export type SchemaGateSnapshot = {
  status: "unknown" | "ready" | "behind";
  missing: readonly string[];
  lastCheckedAt: string | null;
};

type SchemaGateDeps = {
  probe: () => Promise<string[]>;
  now?: () => number;
  logError?: (fields: Record<string, unknown>, message: string) => void;
  logInfo?: (fields: Record<string, unknown>, message: string) => void;
  recheckMs?: number;
  logIntervalMs?: number;
};

/**
 * Process-wide pause shared by every queue loop and `/api/internal/worker-tick`.
 *
 * - Steady state costs ZERO queries: once `ready`, workers run without probing
 *   again unless a query actually throws 42P01/42703.
 * - Cold start costs ONE query: all 24 workers share one in-flight probe.
 * - While `behind`, workers skip their runs and re-probe at most every 15 s, log
 *   one actionable error per 60 s (not 24 stack traces every 3 s), and resume
 *   automatically the moment the migration commits — no restart needed.
 */
export function createSchemaGate(deps: SchemaGateDeps) {
  const now = deps.now ?? (() => Date.now());
  const recheckMs = deps.recheckMs ?? SCHEMA_GATE_RECHECK_MS;
  const logIntervalMs = deps.logIntervalMs ?? SCHEMA_GATE_LOG_INTERVAL_MS;
  const logError =
    deps.logError ?? ((fields, message) => logger.error(fields, message));
  const logInfo =
    deps.logInfo ?? ((fields, message) => logger.info(fields, message));

  let status: SchemaGateSnapshot["status"] = "unknown";
  let missing: readonly string[] = [];
  let lastCheckedAtMs: number | null = null;
  let lastLoggedAtMs: number | null = null;
  let lastLoggedKey = "";
  let inFlight: Promise<boolean> | null = null;

  const refresh = async (): Promise<boolean> => {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const wasBehind = status === "behind";
      try {
        const found = await deps.probe();
        lastCheckedAtMs = now();
        missing = found;
        if (found.length > 0) {
          status = "behind";
          const key = found.join(",");
          if (
            lastLoggedAtMs === null ||
            key !== lastLoggedKey ||
            lastCheckedAtMs - lastLoggedAtMs >= logIntervalMs
          ) {
            lastLoggedAtMs = lastCheckedAtMs;
            lastLoggedKey = key;
            logError(
              {
                event: "SCHEMA_BEHIND_MIGRATIONS",
                missingSchema: found,
                workersPaused: true,
                recheckMs,
                action: MISSING_SCHEMA_HINT,
              },
              "Database schema is behind this build; background queues are paused until pending migrations are applied",
            );
          }
          return false;
        }
        status = "ready";
        lastLoggedKey = "";
        if (wasBehind) {
          logInfo(
            { event: "SCHEMA_READY_RESUMING_WORKERS" },
            "Database schema matches this build; resuming background queues",
          );
        }
        return true;
      } catch {
        // A transient connection failure is not proof of a missing migration:
        // do not flip a ready gate to behind, and do not claim schema is behind
        // when we could not read the catalog — let the caller run and surface
        // its own connection error through the normal path.
        return status !== "behind";
      }
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  return {
    /** True when the caller may run its queue pass now. */
    async shouldRun(): Promise<boolean> {
      const at = now();
      if (status === "ready") return true;
      if (
        status === "behind" &&
        lastCheckedAtMs !== null &&
        at - lastCheckedAtMs < recheckMs
      ) {
        return false;
      }
      return refresh();
    },
    /** Call from error handlers so a dropped/altered column re-probes promptly. */
    noteError(error: unknown): boolean {
      if (!isMissingSchemaError(error)) return false;
      status = "unknown";
      return true;
    },
    /** Force the next `shouldRun()` to re-probe (e.g. right after DDL lands). */
    invalidate(): void {
      status = "unknown";
    },
    snapshot(): SchemaGateSnapshot {
      return {
        status,
        missing,
        lastCheckedAt:
          lastCheckedAtMs === null
            ? null
            : new Date(lastCheckedAtMs).toISOString(),
      };
    },
  };
}

export type SchemaGate = ReturnType<typeof createSchemaGate>;

export const processSchemaGate = createSchemaGate({
  probe: findMissingSchemaRequirements,
});
