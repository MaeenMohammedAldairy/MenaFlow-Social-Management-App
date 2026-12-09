import { sql } from "drizzle-orm";
import {
  check,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// ---------------------------------------------------------------------------
// Crash reports from the mobile app's error boundary.
//
// One row per (code, report_day): the intake endpoint is unauthenticated and
// deduplicates so the table stays small. `occurrence_count` is the real volume;
// `first_seen_at`/`last_seen_at` bound the window the owner alert reads.
// See supabase/migrations/20261209183347_client_error_reports.sql.
// ---------------------------------------------------------------------------

export const clientErrorReports = pgTable(
  "mena_client_error_reports",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    /** UTC day bucket, `YYYY-MM-DD`. Part of the dedupe key above. */
    reportDay: text("report_day").notNull(),
    name: text("name").notNull(),
    message: text("message").notNull(),
    stack: text("stack"),
    componentStack: text("component_stack"),
    platform: text("platform"),
    appVersion: text("app_version"),
    buildNumber: text("build_number"),
    occurrenceCount: integer("occurrence_count").notNull().default(1),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_client_error_reports_unique_day").on(
      table.code,
      table.reportDay,
    ),
    check(
      "mena_client_error_reports_occurrence_check",
      sql`${table.occurrenceCount} >= 1`,
    ),
  ],
);
