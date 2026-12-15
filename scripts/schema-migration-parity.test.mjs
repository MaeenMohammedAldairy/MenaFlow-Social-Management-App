import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mismatchedSnapshotColumnTypes,
  mismatchedSnapshotDefaults,
  mismatchedSnapshotForeignKeys,
  mismatchedSnapshotNullability,
  missingSnapshotChecks,
  missingSnapshotColumns,
  missingSnapshotIndexes,
  normaliseDefaultExpression,
  referentialAction,
  rlsGaps,
} from "./schema-migration-parity.mjs";

test("detects missing tables and columns while allowing extra legacy columns", () => {
  const snapshot = {
    tables: {
      "public.example": {
        name: "example",
        schema: "",
        columns: { id: { name: "id" }, newField: { name: "new_field" } },
      },
      "public.absent": {
        name: "absent",
        schema: "public",
        columns: { id: { name: "id" } },
      },
    },
  };
  assert.deepEqual(
    missingSnapshotColumns(snapshot, [
      { table_name: "example", column_name: "id" },
      { table_name: "example", column_name: "legacy" },
    ]),
    ["absent.id", "example.new_field"],
  );
  assert.deepEqual(
    missingSnapshotColumns(snapshot, [
      { table_name: "example", column_name: "id" },
      { table_name: "example", column_name: "new_field" },
      { table_name: "absent", column_name: "id" },
    ]),
    [],
  );
});

test("nullability drift is reported in both directions and ignores absent columns", () => {
  const snapshot = {
    tables: {
      "public.example": {
        name: "example",
        schema: "",
        columns: {
          id: { name: "id", notNull: true },
          legacy: { name: "legacy", notNull: false },
          gone: { name: "gone", notNull: true },
        },
      },
    },
  };
  const rows = [
    { table_name: "example", column_name: "id", not_null: false },
    { table_name: "example", column_name: "legacy", not_null: true },
  ];
  assert.deepEqual(mismatchedSnapshotNullability(snapshot, rows), [
    "example.id: schema notNull=true, database notNull=false",
    "example.legacy: schema notNull=false, database notNull=true",
  ]);
  // A column the database does not have at all is the presence check's finding,
  // not a nullability mismatch — reporting it twice would send the reader to the
  // wrong comparison.
  assert.deepEqual(
    mismatchedSnapshotNullability(snapshot, [
      { table_name: "example", column_name: "id", not_null: true },
      { table_name: "example", column_name: "legacy", not_null: false },
    ]),
    [],
  );
});

test("type drift is compared with the modifier and tolerant of whitespace only", () => {
  const snapshot = {
    tables: {
      "public.example": {
        name: "example",
        schema: "",
        columns: {
          price: { name: "price", type: "numeric(12, 2)" },
          count: { name: "count", type: "integer" },
          name: { name: "name", type: "text" },
        },
      },
    },
  };
  // `format_type` renders `numeric(12,2)`; the snapshot writes `numeric(12, 2)`.
  assert.deepEqual(
    mismatchedSnapshotColumnTypes(snapshot, [
      {
        table_name: "example",
        column_name: "price",
        format_type: "numeric(12,2)",
      },
      { table_name: "example", column_name: "count", format_type: "integer" },
      {
        table_name: "example",
        column_name: "name",
        format_type: "character varying(64)",
      },
    ]),
    ["example.name: schema type=text, database type=character varying(64)"],
  );
  assert.deepEqual(
    mismatchedSnapshotColumnTypes(snapshot, [
      {
        table_name: "example",
        column_name: "price",
        format_type: "numeric(12,2)",
      },
      { table_name: "example", column_name: "count", format_type: "integer" },
      { table_name: "example", column_name: "name", format_type: "text" },
    ]),
    [],
  );
});

test("default expressions are compared after reducing the two spellings", () => {
  // The four differences that carry no meaning between Drizzle's rendering and
  // `pg_get_expr`'s.
  for (const [drizzle, postgres] of [
    ["'queued'", "'queued'::text"],
    ["1", "1"],
    ["'{}'::jsonb", "'{}'::jsonb"],
    ["now()", "now()"],
    ["now() + interval '15 minutes'", "(now() + '00:15:00'::interval)"],
    ["'0'", "0"],
  ]) {
    assert.equal(
      normaliseDefaultExpression(drizzle),
      normaliseDefaultExpression(postgres),
      `${drizzle} should reduce to the same expression as ${postgres}`,
    );
  }
  assert.notEqual(
    normaliseDefaultExpression("'queued'"),
    normaliseDefaultExpression("'sent'"),
  );
});

test("a default the migration dropped or changed is reported", () => {
  const snapshot = {
    tables: {
      "public.example": {
        name: "example",
        schema: "",
        columns: {
          status: { name: "status", default: "'queued'" },
          attempts: { name: "attempts", default: "0" },
          plain: { name: "plain" },
        },
      },
    },
  };
  assert.deepEqual(
    mismatchedSnapshotDefaults(snapshot, [
      {
        table_name: "example",
        column_name: "status",
        default_expression: "'sent'::text",
      },
      {
        table_name: "example",
        column_name: "attempts",
        default_expression: null,
      },
      { table_name: "example", column_name: "plain", default_expression: null },
    ]),
    [
      "example.attempts: schema default=0, database default=null",
      "example.status: schema default='queued', database default='sent'::text",
    ],
  );
  assert.deepEqual(
    mismatchedSnapshotDefaults(snapshot, [
      {
        table_name: "example",
        column_name: "status",
        default_expression: "'queued'::text",
      },
      {
        table_name: "example",
        column_name: "attempts",
        default_expression: "0",
      },
    ]),
    [],
  );
});

test("foreign keys are compared by shape, and referential actions by name", () => {
  assert.equal(referentialAction("c"), "cascade");
  assert.equal(referentialAction("r"), "restrict");
  assert.equal(referentialAction("a"), "no action");
  const snapshot = {
    tables: {
      "public.child": {
        name: "child",
        schema: "",
        columns: { id: { name: "id" } },
        foreignKeys: {
          child_parent_fk: {
            name: "child_parent_fk",
            tableFrom: "child",
            tableTo: "parent",
            columnsFrom: ["workspace_id", "instance_name"],
            columnsTo: ["workspace_id", "instance_name"],
            onDelete: "cascade",
            onUpdate: "cascade",
          },
        },
      },
    },
  };
  assert.deepEqual(
    mismatchedSnapshotForeignKeys(snapshot, [
      {
        table_from: "child",
        table_to: "parent",
        columns_from: ["workspace_id", "instance_name"],
        on_delete: "cascade",
        on_update: "cascade",
      },
    ]),
    [],
  );
  // The 2026-12-13 drift: the migration set ON UPDATE CASCADE and the schema
  // still said NO ACTION. Same columns, same target — a name comparison would
  // not have caught it, and a columns-only comparison would not have either.
  assert.deepEqual(
    mismatchedSnapshotForeignKeys(snapshot, [
      {
        table_from: "child",
        table_to: "parent",
        columns_from: ["workspace_id", "instance_name"],
        on_delete: "cascade",
        on_update: "no action",
      },
    ]),
    [
      "child_parent_fk: child|parent|workspace_id,instance_name|cascade|cascade (database has no constraint with this shape)",
    ],
  );
});

test("an index the migration dropped is reported, a UNIQUE constraint satisfies a unique index", () => {
  const snapshot = {
    tables: {
      "public.example": {
        name: "example",
        schema: "",
        columns: {
          id: { name: "id" },
          workspaceId: { name: "workspace_id" },
          periodKey: { name: "period_key" },
        },
        indexes: {
          example_workspace_idx: {
            name: "example_workspace_idx",
            columns: [{ expression: "workspace_id", isExpression: false }],
            isUnique: false,
            method: "btree",
          },
          example_period_key: {
            name: "example_period_key",
            columns: [
              { expression: "workspace_id", isExpression: false },
              { expression: "period_key", isExpression: false },
            ],
            isUnique: true,
            method: "btree",
          },
        },
      },
    },
  };
  assert.deepEqual(
    missingSnapshotIndexes(
      snapshot,
      [
        {
          table_name: "example",
          index_name: "example_workspace_idx",
          is_unique: false,
          method: "btree",
          columns: ["workspace_id"],
        },
      ],
      [
        {
          constraint_name: "example_pkey",
          table_name: "example",
          columns: ["workspace_id", "period_key"],
        },
      ],
    ),
    [],
  );
  // A unique index that is no longer unique is a duplicate row waiting.
  assert.deepEqual(
    missingSnapshotIndexes(
      snapshot,
      [
        {
          table_name: "example",
          index_name: "example_workspace_idx",
          is_unique: false,
          method: "btree",
          columns: ["workspace_id"],
        },
        {
          table_name: "example",
          index_name: "example_period_key",
          is_unique: false,
          method: "btree",
          columns: ["workspace_id", "period_key"],
        },
      ],
      [],
    ),
    ["example.example_period_key: schema unique=true, database unique=false"],
  );
  // And a missing index is a queue scan.
  assert.deepEqual(missingSnapshotIndexes(snapshot, [], []), [
    "example.example_period_key: index is absent from the database",
    "example.example_workspace_idx: index is absent from the database",
  ]);
});

test("a CHECK whose columns are no longer constrained is reported", () => {
  const snapshot = {
    tables: {
      "public.example": {
        name: "example",
        schema: "",
        columns: {
          deliveryFee: { name: "delivery_fee" },
          collectedAmount: { name: "collected_amount" },
        },
        checkConstraints: {
          example_money_check: {
            name: "example_money_check",
            value:
              '"example"."delivery_fee" >= 0 AND "example"."collected_amount" >= 0',
          },
        },
      },
    },
  };
  // The migrations split this into one CHECK per column; coverage still holds.
  assert.deepEqual(
    missingSnapshotChecks(snapshot, [
      {
        table_name: "example",
        definition: "CHECK ((delivery_fee >= (0)::numeric))",
      },
      {
        table_name: "example",
        definition: "CHECK ((collected_amount >= (0)::numeric))",
      },
    ]),
    [],
  );
  assert.deepEqual(
    missingSnapshotChecks(snapshot, [
      {
        table_name: "example",
        definition: "CHECK ((delivery_fee >= (0)::numeric))",
      },
    ]),
    [
      "example.example_money_check: no CHECK on example still constrains delivery_fee, collected_amount",
    ],
  );
});

test("row level security gaps are RLS off or a client grant, not a missing policy", () => {
  assert.deepEqual(
    rlsGaps([
      {
        table_name: "open",
        rls_enabled: false,
        has_policy: false,
        client_grants: false,
      },
      {
        table_name: "deny_all",
        rls_enabled: true,
        has_policy: false,
        client_grants: false,
      },
      {
        table_name: "granted",
        rls_enabled: true,
        has_policy: true,
        client_grants: true,
      },
    ]),
    [
      "granted: grants SELECT/INSERT/UPDATE/DELETE to anon or authenticated",
      "open: row level security is not enabled",
    ],
  );
});
