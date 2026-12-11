import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const workspaces = pgTable(
  "mena_workspaces",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    businessType: text("business_type"),
    country: text("country"),
    /** IANA timezone for displaying/capturing scheduled times; UTC by default. */
    timezone: text("timezone").notNull().default("UTC"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("mena_workspaces_created_by_idx").on(table.createdBy),
    check(
      "mena_workspaces_country_format",
      sql`${table.country} IS NULL OR ${table.country} ~ '^[A-Z]{2}$'`,
    ),
  ],
);

export const workspaceOnboarding = pgTable(
  "mena_workspace_onboarding",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    currentStep: integer("current_step").notNull().default(3),
    completed: boolean("completed").notNull().default(true),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_workspace_onboarding_workspace_user_key").on(
      table.workspaceId,
      table.userId,
    ),
    index("mena_workspace_onboarding_user_idx").on(table.userId),
    check(
      "mena_workspace_onboarding_step_check",
      sql`${table.currentStep} BETWEEN 0 AND 3`,
    ),
  ],
);

export const workspaceMembers = pgTable(
  "mena_workspace_members",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    role: text("role").notNull().default("owner"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_workspace_members_workspace_user_key").on(
      table.workspaceId,
      table.userId,
    ),
    index("mena_workspace_members_user_idx").on(table.userId),
  ],
);

export const workspaceDeletionRequests = pgTable(
  "mena_workspace_deletion_requests",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    requestedBy: text("requested_by").notNull(),
    /**
     * pending → (30-day grace, worker) → completed → row deleted with the
     * workspace; 'failed' keeps the row with the reason after the retry
     * budget is exhausted.
     */
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    requestedAt: timestamp("requested_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_workspace_deletion_requests_workspace_key").on(
      table.workspaceId,
    ),
    index("mena_workspace_deletion_requests_due_idx").on(
      table.status,
      table.requestedAt,
    ),
    check(
      "mena_workspace_deletion_requests_status_check",
      sql`${table.status} IN ('pending', 'completed', 'failed')`,
    ),
  ],
);

export type Workspace = typeof workspaces.$inferSelect;
export type WorkspaceOnboarding = typeof workspaceOnboarding.$inferSelect;
export type WorkspaceMember = typeof workspaceMembers.$inferSelect;
export const clerkAccountDeletionJobs = pgTable(
  "mena_clerk_account_deletion_jobs",
  {
    userId: text("user_id").primaryKey(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextRunAt: timestamp("next_run_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("mena_clerk_account_deletion_jobs_due_idx").on(
      table.status,
      table.nextRunAt,
    ),
    check(
      "mena_clerk_account_deletion_jobs_status_check",
      sql`${table.status} IN ('pending', 'processing', 'failed')`,
    ),
  ],
);

export type WorkspaceDeletionRequest =
  typeof workspaceDeletionRequests.$inferSelect;
