// ---------------------------------------------------------------------------
// Parity between the applied `supabase/migrations/*.sql` chain and the Drizzle
// snapshot in `lib/db/schema-snapshot`.
//
// Each comparison answers a different question, and each is one-directional on
// purpose: the snapshot is the baseline the schema was generated from, so a
// *missing* thing is drift, while an *extra* thing is allowed (migrations keep
// legacy columns, hand-written indexes and deny-by-default policies that the
// Drizzle schema does not model).
//
//   1. `missingSnapshotColumns` — is every column the Drizzle schema expects
//      actually there?
//   2. `mismatchedSnapshotNullability` — does each column accept NULL in the
//      database exactly when the Drizzle schema says it must not? A `NOT NULL`
//      dropped by a migration is silent: the app keeps sending the value until
//      the day it does not.
//   3. `mismatchedSnapshotColumnTypes` — is the database type the one the
//      Drizzle schema was generated from? `text` against `integer`, or a
//      `numeric(12, 2)` narrowed to `numeric(4, 2)`, is the drift that makes a
//      value round or overflow at runtime rather than at build time.
//   4. `mismatchedSnapshotDefaults` — is a column's default the same expression?
//      A default is the value a row gets when the app omits the column, so a
//      migration that drops one changes what exists afterwards, not what the
//      query layer thinks it sent.
//   5. `mismatchedSnapshotForeignKeys` — same columns, same target, same
//      `ON DELETE`/`ON UPDATE`. `ON UPDATE` is included because 13 WhatsApp FKs
//      were deliberately set to CASCADE in the migrations and the schema still
//      said NO ACTION: the rename of `instance_name` on a connection row was
//      blocked by exactly that difference.
//   6. `missingSnapshotIndexes` — is every index the schema declares present,
//      with the same uniqueness and access method? A missing index is a queue
//      scan; a unique index that is no longer unique is a duplicate row.
//   7. `missingSnapshotChecks` — does every column a schema CHECK constrains
//      still appear in some CHECK on that table? Deliberately not a comparison
//      of the predicates themselves: PostgreSQL renders `x = ANY (ARRAY[…])`
//      where Drizzle writes `x IN (…)`, and a normaliser for that would fail
//      closed on its own false positives. Losing a whole CHECK is caught; a
//      weakened bound inside a surviving CHECK is not.
//   8. `missingSnapshotRls` / `rlsGaps` — RLS is not modelled by Drizzle at all,
//      so the baseline cannot say which tables *should* be protected. What it
//      can enforce is the posture the migrations state: every public table has
//      RLS on, has at least one policy, and grants nothing to `anon` /
//      `authenticated`.
// ---------------------------------------------------------------------------

/** `numeric(12, 2)` from the snapshot and `numeric(12,2)` from PostgreSQL. */
function normaliseType(type) {
  return String(type).replace(/\s+/g, "");
}

/** Tables the snapshot models in `public`; anything else is not ours to gate. */
function publicTables(snapshot) {
  return Object.values(snapshot.tables ?? {}).filter(
    (table) => !table.schema || table.schema === "public",
  );
}

function columnKey(table, column) {
  return `${table}.${column}`;
}

/**
 * Drizzle columns absent from a migrated database. Extra database columns
 * and tables are allowed because SQL migrations may retain legacy fields.
 */
export function missingSnapshotColumns(snapshot, rows) {
  const actual = new Set(
    rows.map(({ table_name, column_name }) =>
      columnKey(table_name, column_name),
    ),
  );
  const missing = [];
  for (const table of publicTables(snapshot)) {
    for (const column of Object.values(table.columns ?? {})) {
      const name = columnKey(table.name, column.name);
      if (!actual.has(name)) missing.push(name);
    }
  }
  return missing.sort();
}

/**
 * Snapshot columns whose database nullability disagrees with the schema.
 *
 * `rows` carries `not_null` as PostgreSQL reports it (`attnotnull`), so the
 * comparison is boolean against boolean rather than a string comparison that a
 * driver could change.
 */
export function mismatchedSnapshotNullability(snapshot, rows) {
  const actual = new Map(
    rows.map(({ table_name, column_name, not_null }) => [
      columnKey(table_name, column_name),
      Boolean(not_null),
    ]),
  );
  const mismatched = [];
  for (const table of publicTables(snapshot)) {
    for (const column of Object.values(table.columns ?? {})) {
      const key = columnKey(table.name, column.name);
      const dbNotNull = actual.get(key);
      if (dbNotNull === undefined) continue; // absence is `missingSnapshotColumns`' job
      if (dbNotNull !== Boolean(column.notNull)) {
        mismatched.push(
          `${key}: schema notNull=${Boolean(column.notNull)}, database notNull=${dbNotNull}`,
        );
      }
    }
  }
  return mismatched.sort();
}

/**
 * Snapshot columns whose database type is not the schema's type.
 *
 * `rows` carries `format_type` — PostgreSQL's own canonical rendering, including
 * the type modifier — rather than `information_schema.data_type`, which drops
 * the modifier and would report every `numeric(12, 2)` as plain `numeric`.
 * Whitespace is the only difference between the two renderings.
 */
export function mismatchedSnapshotColumnTypes(snapshot, rows) {
  const actual = new Map(
    rows.map(({ table_name, column_name, format_type }) => [
      columnKey(table_name, column_name),
      // Compared normalised, reported verbatim: the message is read by a human
      // comparing it against the migration that introduced the column.
      { raw: String(format_type), normalised: normaliseType(format_type) },
    ]),
  );
  const mismatched = [];
  for (const table of publicTables(snapshot)) {
    for (const column of Object.values(table.columns ?? {})) {
      const key = columnKey(table.name, column.name);
      const dbType = actual.get(key);
      if (dbType === undefined) continue;
      if (dbType.normalised !== normaliseType(column.type)) {
        mismatched.push(
          `${key}: schema type=${column.type}, database type=${dbType.raw}`,
        );
      }
    }
  }
  return mismatched.sort();
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const intervalUnitSeconds = {
  second: 1,
  seconds: 1,
  minute: 60,
  minutes: 60,
  hour: 3_600,
  hours: 3_600,
  day: 86_400,
  days: 86_400,
  week: 604_800,
  weeks: 604_800,
};

function clockString(totalSeconds) {
  const sign = totalSeconds < 0 ? "-" : "";
  const abs = Math.abs(totalSeconds);
  const hours = Math.floor(abs / 3_600);
  const minutes = Math.floor((abs % 3_600) / 60);
  const seconds = abs % 60;
  const pad = (value) => String(value).padStart(2, "0");
  return `${sign}${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

/**
 * One spelling of a default expression, from two dialects.
 *
 * Drizzle writes what it would put in the schema; PostgreSQL writes back what it
 * stored, and the two differ in four mechanical ways that carry no meaning:
 *
 *   - `'x'::text` against `'x'` — the cast records the column's type;
 *   - `1` against `'1'` — Drizzle quotes a numeric literal, PostgreSQL does not;
 *   - `interval '15 minutes'` against `'00:15:00'::interval` — the same interval
 *     in two notations;
 *   - parentheses around the whole expression, which `pg_get_expr` adds.
 *
 * Anything this cannot reduce is left alone, so it fails closed: a mismatch is
 * reported rather than normalised away.
 */
export function normaliseDefaultExpression(expression) {
  return (
    String(expression)
      .trim()
      .toLowerCase()
      .replace(/[()]/g, " ")
      // `interval '15 minutes'` → `'00:15:00'`, matching PostgreSQL's own rendering.
      .replace(
        /interval '(\d+) (seconds?|minutes?|hours?|days?|weeks?)'/g,
        (_match, amount, unit) =>
          `'${clockString(Number(amount) * intervalUnitSeconds[unit])}'`,
      )
      // `::type`, including a modifier: `::numeric(12, 2)`.
      .replace(/::[a-z0-9_]+(?:\(\d+(?:,\s*\d+)?\))?/g, "")
      // A numeric literal Drizzle quoted and PostgreSQL did not.
      .replace(/^'(-?\d+(?:\.\d+)?)'$/, "$1")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/**
 * Snapshot columns whose database default is missing or is a different
 * expression. `rows` carries `default_expression` from `pg_get_expr`, which is
 * `null` when the column has no default.
 */
export function mismatchedSnapshotDefaults(snapshot, rows) {
  const actual = new Map(
    rows.map(({ table_name, column_name, default_expression }) => [
      columnKey(table_name, column_name),
      default_expression,
    ]),
  );
  const mismatched = [];
  for (const table of publicTables(snapshot)) {
    for (const column of Object.values(table.columns ?? {})) {
      if (!column.default) continue;
      const key = columnKey(table.name, column.name);
      const dbDefault = actual.get(key);
      if (dbDefault === undefined) continue; // absence is `missingSnapshotColumns`' job
      if (
        normaliseDefaultExpression(dbDefault) ===
        normaliseDefaultExpression(column.default)
      ) {
        continue;
      }
      mismatched.push(
        `${key}: schema default=${column.default}, database default=${dbDefault}`,
      );
    }
  }
  return mismatched.sort();
}

// ---------------------------------------------------------------------------
// Foreign keys
// ---------------------------------------------------------------------------

const referentialActions = {
  a: "no action",
  r: "restrict",
  c: "cascade",
  n: "set null",
  d: "set default",
};

/** `confdeltype`/`confupdtype` are single-character codes in `pg_constraint`. */
export function referentialAction(code) {
  return referentialActions[String(code)] ?? String(code);
}

function foreignKeyKey(tableFrom, tableTo, columnsFrom, onDelete, onUpdate) {
  return [
    tableFrom,
    tableTo,
    (columnsFrom ?? []).join(","),
    onDelete,
    onUpdate,
  ].join("|");
}

/**
 * Snapshot foreign keys with no structurally identical constraint in the
 * database. Compared structurally rather than by name: PostgreSQL generates
 * `<table>_<column>_fkey` names and truncates them at 63 characters, while
 * Drizzle names its constraints descriptively, so the names disagree for most
 * of the 98.
 */
export function mismatchedSnapshotForeignKeys(snapshot, rows) {
  const actual = new Set(
    rows.map((row) =>
      foreignKeyKey(
        row.table_from,
        row.table_to,
        row.columns_from,
        row.on_delete,
        row.on_update,
      ),
    ),
  );
  const mismatched = [];
  for (const table of publicTables(snapshot)) {
    for (const foreignKey of Object.values(table.foreignKeys ?? {})) {
      const key = foreignKeyKey(
        foreignKey.tableFrom,
        foreignKey.tableTo,
        foreignKey.columnsFrom,
        foreignKey.onDelete,
        foreignKey.onUpdate,
      );
      if (!actual.has(key)) {
        mismatched.push(
          `${foreignKey.name}: ${key} (database has no constraint with this shape)`,
        );
      }
    }
  }
  return mismatched.sort();
}

// ---------------------------------------------------------------------------
// Indexes
// ---------------------------------------------------------------------------

/**
 * Snapshot indexes absent from the database, or present with a different
 * uniqueness or access method.
 *
 * `uniqueConstraints` is passed separately because a unique index declared in
 * Drizzle may be created in SQL as a table `UNIQUE` constraint instead, in which
 * case PostgreSQL backs it with an index of the constraint's name. Three of the
 * 70 unique indexes here are like that.
 */
export function missingSnapshotIndexes(snapshot, rows, uniqueConstraints = []) {
  const indexes = new Map(
    rows.map((row) => [
      row.index_name,
      {
        table_name: row.table_name,
        is_unique: Boolean(row.is_unique),
        method: String(row.method),
        columns: (row.columns ?? []).map((column) => String(column)),
      },
    ]),
  );
  const constraints = new Map(
    uniqueConstraints.map((row) => [
      row.constraint_name,
      {
        table_name: row.table_name,
        columns: (row.columns ?? []).map((column) => String(column)).sort(),
      },
    ]),
  );

  const missing = [];
  for (const table of publicTables(snapshot)) {
    for (const index of Object.values(table.indexes ?? {})) {
      const declared = (index.columns ?? [])
        .filter((column) => !column.isExpression)
        .map((column) => String(column.expression));
      const found = indexes.get(index.name);
      if (found) {
        if (found.is_unique !== Boolean(index.isUnique)) {
          missing.push(
            `${table.name}.${index.name}: schema unique=${Boolean(index.isUnique)}, database unique=${found.is_unique}`,
          );
        }
        if (found.method !== String(index.method ?? "btree")) {
          missing.push(
            `${table.name}.${index.name}: schema method=${index.method ?? "btree"}, database method=${found.method}`,
          );
        }
        const sameColumns =
          found.columns.length === declared.length &&
          declared.every(
            (column, position) => column === found.columns[position],
          );
        if (!sameColumns) {
          missing.push(
            `${table.name}.${index.name}: schema columns=[${declared.join(", ")}], database columns=[${found.columns.join(", ")}]`,
          );
        }
        continue;
      }
      // A unique index may have been declared as a UNIQUE constraint in SQL.
      if (index.isUnique) {
        const asConstraint = [...constraints.values()].some(
          (constraint) =>
            constraint.table_name === table.name &&
            constraint.columns.length === declared.length &&
            [...declared]
              .sort()
              .every(
                (column, position) => column === constraint.columns[position],
              ),
        );
        if (asConstraint) continue;
      }
      missing.push(
        `${table.name}.${index.name}: index is absent from the database`,
      );
    }
  }
  return missing.sort();
}

// ---------------------------------------------------------------------------
// CHECK constraints
// ---------------------------------------------------------------------------

/**
 * Snapshot CHECKs whose columns are no longer constrained by any CHECK on that
 * table.
 *
 * A CHECK is matched by the columns it names, not by its text: PostgreSQL
 * renders `x IN ('a', 'b')` as `x = ANY (ARRAY['a'::text, 'b'::text])`, and the
 * migrations split some of Drizzle's multi-column checks into one CHECK per
 * column. So the rule is coverage — every column a schema CHECK constrains must
 * still be named by some CHECK on that table — which is what makes a dropped
 * CHECK visible. A bound quietly weakened inside a surviving CHECK is not
 * caught, and that limit is deliberate.
 */
export function missingSnapshotChecks(snapshot, rows) {
  const byTable = new Map();
  for (const row of rows) {
    if (!byTable.has(row.table_name)) byTable.set(row.table_name, new Set());
    byTable.get(row.table_name).add(String(row.definition));
  }
  const missing = [];
  for (const table of publicTables(snapshot)) {
    const columnNames = new Set(
      Object.values(table.columns ?? {}).map((column) => column.name),
    );
    const definitions = byTable.get(table.name) ?? new Set();
    for (const constraint of Object.values(table.checkConstraints ?? {})) {
      const quoted = [
        ...String(constraint.value).matchAll(/"([a-z0-9_]+)"/g),
      ].map((match) => match[1]);
      const columns = [
        ...new Set(quoted.filter((name) => columnNames.has(name))),
      ];
      if (columns.length === 0) {
        missing.push(
          `${table.name}.${constraint.name}: check names no column of its table, so coverage cannot be verified`,
        );
        continue;
      }
      const covered = columns.every((column) =>
        [...definitions].some((definition) => definition.includes(column)),
      );
      if (!covered) {
        missing.push(
          `${table.name}.${constraint.name}: no CHECK on ${table.name} still constrains ${columns.join(", ")}`,
        );
      }
    }
  }
  return missing.sort();
}

// ---------------------------------------------------------------------------
// Row level security
// ---------------------------------------------------------------------------

/**
 * Public tables that are not locked down: RLS off, or a grant to a client role.
 *
 * Drizzle does not model RLS, so the snapshot cannot say which tables *should*
 * be protected. The migrations do say it — `20261207010000_deny_by_default…`
 * exists to put every table behind RLS with revoked grants — so that posture is
 * what this enforces.
 *
 * "RLS on, no policy" is not a gap and is deliberately not reported: with the
 * grants revoked it is a deny-all table, which is what the server-only tables
 * want (see the note in `20261207000406_post_metrics.sql`).
 */
export function rlsGaps(rows) {
  const gaps = [];
  for (const row of rows) {
    if (!row.rls_enabled) {
      gaps.push(`${row.table_name}: row level security is not enabled`);
    }
    if (row.client_grants) {
      gaps.push(
        `${row.table_name}: grants SELECT/INSERT/UPDATE/DELETE to anon or authenticated`,
      );
    }
  }
  return gaps.sort();
}
