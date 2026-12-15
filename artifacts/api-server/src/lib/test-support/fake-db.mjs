/**
 * An in-memory stand-in for the Drizzle `db` object, for tests that exercise a
 * module's own logic without a database.
 *
 * `lib/db` refuses to load without a Supabase `DATABASE_URL`, and the Postgres
 * suites (`*.postgres.test.mjs`) skip unless `MENAFLOW_TEST_PG_SOCKET` is set,
 * so anything that touches `db` has to be mocked. `node:test`'s `mock.module`
 * makes that possible before the module under test is imported; what was
 * missing was a fake that behaves like Drizzle's query builder instead of
 * returning canned rows, so a query's `where` clause actually decides what it
 * matches.
 *
 * What it supports: `select` (projection, `from`, `innerJoin`, `where`,
 * `orderBy`, `groupBy`, `limit`, `for`), `insert().values()`, `update().set()`,
 * `delete()`, `returning()`, and `transaction` (run inline, no isolation).
 *
 * How the pieces fit: a table is a Proxy that hands out column descriptors for
 * any property; the `drizzle-orm` mock turns `eq`, `and`, `inArray` and friends
 * into predicates over a row; the builders evaluate those predicates against
 * the arrays in `db.state.tables`.
 *
 * Rows are nested under their table name while a query runs (`{ posts: row }`),
 * which is what a join needs and what a projection reads from; a select with no
 * projection returns the bare row again.
 */

import { mock } from "node:test";

/** A table stand-in. `posts.id` is a column descriptor, `posts.__table` its name. */
export function table(name) {
  return new Proxy(
    { __table: name },
    {
      get(target, property) {
        if (property === "__table") return name;
        if (typeof property !== "string") return undefined;
        return { __column: true, table: name, field: property };
      },
    },
  );
}

function isColumn(value) {
  return Boolean(value) && typeof value === "object" && value.__column === true;
}

function isTable(value) {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof value.__table === "string"
  );
}

function isSql(value) {
  return Boolean(value) && typeof value === "object" && value.__sql === true;
}

function readValue(expression, row) {
  if (typeof expression === "function") return expression(row);
  if (isColumn(expression)) return row[expression.table]?.[expression.field];
  if (isTable(expression)) return row[expression.__table];
  return expression;
}

function same(left, right) {
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime();
  }
  return left === right;
}

function compare(left, right) {
  if (left === right) return 0;
  if (left === null || left === undefined) return -1;
  if (right === null || right === undefined) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** SQL three-valued logic: any comparison with NULL is unknown, so not a match. */
function unknown(left, right) {
  return (
    left === null || left === undefined || right === null || right === undefined
  );
}

/** The `drizzle-orm` operators, as predicates over a nested row. */
export const operators = {
  and:
    (...items) =>
    (row) =>
      items.filter(Boolean).every((predicate) => predicate(row)),
  or:
    (...items) =>
    (row) =>
      items.filter(Boolean).some((predicate) => predicate(row)),
  eq: (left, right) => (row) => {
    const value = readValue(left, row);
    const expected = readValue(right, row);
    // SQL `= NULL` is never true, and Drizzle's `eq` does not rewrite it.
    if (unknown(value, expected)) return false;
    return same(value, expected);
  },
  ne: (left, right) => (row) => {
    const value = readValue(left, row);
    const expected = readValue(right, row);
    if (unknown(value, expected)) return false;
    return !same(value, expected);
  },
  lt: (left, right) => (row) => {
    const value = readValue(left, row);
    const expected = readValue(right, row);
    if (unknown(value, expected)) return false;
    return compare(value, expected) < 0;
  },
  lte: (left, right) => (row) => {
    const value = readValue(left, row);
    const expected = readValue(right, row);
    if (unknown(value, expected)) return false;
    return compare(value, expected) <= 0;
  },
  gt: (left, right) => (row) => {
    const value = readValue(left, row);
    const expected = readValue(right, row);
    if (unknown(value, expected)) return false;
    return compare(value, expected) > 0;
  },
  gte: (left, right) => (row) => {
    const value = readValue(left, row);
    const expected = readValue(right, row);
    if (unknown(value, expected)) return false;
    return compare(value, expected) >= 0;
  },
  inArray: (column, values) => (row) =>
    values.some((value) => same(readValue(column, row), value)),
  notInArray: (column, values) => (row) =>
    !values.some((value) => same(readValue(column, row), value)),
  isNull: (column) => (row) => readValue(column, row) == null,
  isNotNull: (column) => (row) => readValue(column, row) != null,
  asc: (column) => ({ __order: true, column, direction: 1 }),
  desc: (column) => ({ __order: true, column, direction: -1 }),
};

/**
 * `sql` as a descriptor. Only the two aggregate shapes `post-change-poller.ts`
 * uses are evaluated (`count(*)`, `max(<column>)`); anything else throws, so a
 * test cannot quietly pass on an expression the fake did not understand.
 */
function sql(strings, ...values) {
  return { __sql: true, text: Array.from(strings).join("?"), values };
}
sql.raw = (text) => ({ __sql: true, text, values: [] });

function evaluateAggregate(expression, rows) {
  const text = expression.text.toLowerCase();
  if (text.includes("count(*)")) return rows.length;
  if (text.includes("max(") || text.includes("min(")) {
    const column = expression.values[0];
    let best;
    for (const row of rows) {
      const value = readValue(column, row);
      if (value === null || value === undefined) continue;
      if (
        best === undefined ||
        (text.includes("max(") ? value > best : value < best)
      ) {
        best = value;
      }
    }
    return best ?? null;
  }
  throw new Error(
    `fake-db: unsupported SQL in a projection: ${expression.text}`,
  );
}

function project(projection, row, rows) {
  if (projection === undefined) return row;
  const output = {};
  for (const [alias, expression] of Object.entries(projection)) {
    output[alias] = isSql(expression)
      ? evaluateAggregate(expression, rows)
      : readValue(expression, row);
  }
  return output;
}

/**
 * What `returning()` answers: the bare row when no projection was given, the
 * projected columns otherwise. (`project` is also used by `select`, where the
 * caller has already unwrapped the row.)
 */
function returned(projection, table, row) {
  return projection === undefined
    ? row
    : project(projection, { [table]: row }, [row]);
}

function settle(run, resolve, reject) {
  return Promise.resolve().then(run).then(resolve, reject);
}

class Select {
  constructor(state, projection) {
    this.state = state;
    this.projection = projection;
    this.predicates = [];
    this.joins = [];
    this.ordering = null;
    this.grouping = null;
    this.max = undefined;
  }

  from(target) {
    this.target = target;
    return this;
  }

  innerJoin(target, predicate) {
    this.joins.push({ target, predicate });
    return this;
  }

  where(predicate) {
    this.predicates.push(predicate);
    return this;
  }

  orderBy(...ordering) {
    this.ordering = ordering;
    return this;
  }

  groupBy(...columns) {
    this.grouping = columns;
    return this;
  }

  limit(max) {
    this.max = max;
    return this;
  }

  // `for("update", { skipLocked: true })` is a locking hint; a single-threaded
  // fake has nothing to lock, and the claim's real protection — the conditional
  // UPDATE — is still evaluated.
  for() {
    return this;
  }

  then(resolve, reject) {
    return settle(() => this.run(), resolve, reject);
  }

  run() {
    const source = this.state.tables[this.target.__table] ?? [];
    // Copies, like a real result set: a query hands back the row as it was when
    // the query ran, so a compare-and-set against a value read earlier fails
    // once another writer has moved the row on.
    let rows = source.map((row) => ({ [this.target.__table]: { ...row } }));
    for (const join of this.joins) {
      const joined = this.state.tables[join.target.__table] ?? [];
      rows = rows.flatMap((left) =>
        joined
          .map((right) => ({ ...left, [join.target.__table]: { ...right } }))
          .filter(join.predicate),
      );
    }
    for (const predicate of this.predicates) rows = rows.filter(predicate);

    let output;
    if (this.grouping) {
      const groups = new Map();
      for (const row of rows) {
        const key = JSON.stringify(
          this.grouping.map((column) => readValue(column, row)),
        );
        const group = groups.get(key) ?? [];
        group.push(row);
        groups.set(key, group);
      }
      output = [...groups.values()].map((group) =>
        project(this.projection, group[0], group),
      );
    } else {
      if (this.ordering) {
        rows = [...rows].sort((left, right) => {
          for (const order of this.ordering) {
            const result =
              compare(
                readValue(order.column, left),
                readValue(order.column, right),
              ) * order.direction;
            if (result !== 0) return result;
          }
          return 0;
        });
      }
      output = rows.map((row) =>
        this.projection === undefined
          ? row[this.target.__table]
          : project(this.projection, row, [row]),
      );
    }
    this.state.log.push({ op: "select", table: this.target.__table });
    return this.max === undefined ? output : output.slice(0, this.max);
  }
}

class Insert {
  constructor(state, target) {
    this.state = state;
    this.target = target;
    this.rows = [];
    this.returningProjection = undefined;
  }

  values(value) {
    this.rows = Array.isArray(value) ? value : [value];
    return this;
  }

  onConflictDoUpdate() {
    return this;
  }

  /**
   * The fake has no unique indexes, so it cannot decide which insert to drop.
   * Callers use this for a race that the real database resolves with an index,
   * and then re-read the row — which is why returning `this` is enough: the
   * re-read is what the caller trusts, and the test can assert on it.
   */
  onConflictDoNothing() {
    return this;
  }

  returning(projection) {
    this.returningProjection = projection;
    return this;
  }

  then(resolve, reject) {
    return settle(() => this.run(), resolve, reject);
  }

  run() {
    const tableRows = this.state.tables[this.target.__table];
    if (!tableRows)
      throw new Error(`fake-db: unknown table ${this.target.__table}`);
    const inserted = this.rows.map((row) => ({ ...row }));
    tableRows.push(...inserted);
    this.state.log.push({
      op: "insert",
      table: this.target.__table,
      rows: inserted,
    });
    return inserted.map((row) =>
      returned(this.returningProjection, this.target.__table, row),
    );
  }
}

class Update {
  constructor(state, target) {
    this.state = state;
    this.target = target;
    this.values = {};
    this.predicate = null;
    this.returningProjection = undefined;
  }

  set(values) {
    this.values = values;
    return this;
  }

  where(predicate) {
    this.predicate = predicate;
    return this;
  }

  returning(projection) {
    this.returningProjection = projection;
    return this;
  }

  then(resolve, reject) {
    return settle(() => this.run(), resolve, reject);
  }

  run() {
    const tableRows = this.state.tables[this.target.__table];
    if (!tableRows)
      throw new Error(`fake-db: unknown table ${this.target.__table}`);
    const matched = tableRows.filter((row) =>
      this.predicate ? this.predicate({ [this.target.__table]: row }) : true,
    );
    for (const row of matched) Object.assign(row, this.values);
    this.state.log.push({
      op: "update",
      table: this.target.__table,
      values: this.values,
      matched: matched.length,
    });
    return matched.map((row) =>
      returned(this.returningProjection, this.target.__table, row),
    );
  }
}

class Delete {
  constructor(state, target) {
    this.state = state;
    this.target = target;
    this.predicate = null;
    this.returningProjection = undefined;
  }

  where(predicate) {
    this.predicate = predicate;
    return this;
  }

  returning(projection) {
    this.returningProjection = projection;
    return this;
  }

  then(resolve, reject) {
    return settle(() => this.run(), resolve, reject);
  }

  run() {
    const tableRows = this.state.tables[this.target.__table];
    if (!tableRows)
      throw new Error(`fake-db: unknown table ${this.target.__table}`);
    const matched = tableRows.filter((row) =>
      this.predicate ? this.predicate({ [this.target.__table]: row }) : true,
    );
    this.state.tables[this.target.__table] = tableRows.filter(
      (row) => !matched.includes(row),
    );
    this.state.log.push({
      op: "delete",
      table: this.target.__table,
      matched: matched.length,
    });
    return matched.map((row) =>
      returned(this.returningProjection, this.target.__table, row),
    );
  }
}

/**
 * Replace `drizzle-orm` with predicate-returning operators. Everything the real
 * module exports is kept, so a module that imports an operator the fake does
 * not evaluate still links.
 */
export async function installDrizzleMock() {
  const real = await import("drizzle-orm");
  mock.module("drizzle-orm", {
    namedExports: { ...real, ...operators, sql },
  });
}

/**
 * Replace `@workspace/db` with a fake `db` and a table stand-in for every key.
 * `tableRows` maps an exported table name to the array that backs it; mutate
 * those arrays (or `db.state.tables`) to seed and inspect.
 */
export function installFakeDb(tableRows = {}) {
  const state = { tables: {}, log: [] };
  const tables = {};
  for (const [name, rows] of Object.entries(tableRows)) {
    state.tables[name] = rows;
    tables[name] = table(name);
  }
  const db = {
    state,
    /** The table stand-ins, for a mock that has to write through the fake. */
    tables,
    select: (projection) => new Select(state, projection),
    selectDistinct: (projection) => new Select(state, projection),
    insert: (target) => new Insert(state, target),
    update: (target) => new Update(state, target),
    delete: (target) => new Delete(state, target),
    // No isolation: the fake is single-threaded and a test that depends on
    // rollback would be testing the fake rather than the code.
    transaction: async (operation) => operation(db),
  };
  mock.module("@workspace/db", { namedExports: { db, ...tables } });
  return db;
}
