import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { workspaces } from "./workspaces.ts";

/**
 * The record of privileged subscription changes (table defined in
 * `20261211003654_operator_audit_events.sql`, action list widened by
 * `20261214164500_plan_self_change_audit.sql`).
 *
 * Rows describe who changed a workspace's plan and how: the operator's manual
 * activation, the workspace owner switching from the settings screen, or an
 * operator requeueing a dead-lettered extraction job. Each
 * one is written in the same transaction as the change it describes, and
 * nothing updates or deletes them: a privileged change without a trace is the
 * failure this table exists to prevent.
 */
export const menaOperatorAuditEvents = pgTable(
  "mena_operator_audit_events",
  {
    id: text("id").primaryKey(),
    /**
     * `operator:token` / `operator:clerk:<userId>` / `operator:dev` for the
     * console's own identity strings; `workspace:<userId>` when the workspace
     * owner changed the plan themselves.
     */
    actor: text("actor").notNull(),
    action: text("action").$type<OperatorAuditAction>().notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** The subscription row as it was, or null when there was none. */
    before: jsonb("before"),
    /** The subscription row as the change left it. */
    after: jsonb("after").notNull(),
    /** What the operator was told: transfer number, message date, or "cash". */
    reference: text("reference"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("mena_operator_audit_events_workspace_time_idx").on(
      table.workspaceId,
      table.createdAt.desc(),
    ),
    index("mena_operator_audit_events_actor_time_idx").on(
      table.actor,
      table.createdAt.desc(),
    ),
    // Mirrors the CHECK in the migrations: an unlisted action is a bug in the
    // caller, and storing it would make the record lie about what happened.
    check(
      "mena_operator_audit_events_action_check",
      sql`${table.action} IN ('plan.activate', 'plan.self_change', 'extraction.job_requeue')`,
    ),
  ],
);

export type OperatorAuditAction =
  "plan.activate" | "plan.self_change" | "extraction.job_requeue";

export type OperatorAuditEvent = typeof menaOperatorAuditEvents.$inferSelect;
