/** Return Drizzle columns absent from a migrated database. Extra database columns
 * and tables are allowed because SQL migrations may retain legacy fields. This
 * deliberately checks presence only, not type, default, constraints, or RLS. */
export function missingSnapshotColumns(snapshot, rows) {
  const actual = new Set(rows.map(({ table_name, column_name }) => `${table_name}.${column_name}`));
  const missing = [];
  for (const table of Object.values(snapshot.tables ?? {})) {
    if (table.schema && table.schema !== "public") continue;
    for (const column of Object.values(table.columns ?? {})) {
      const name = `${table.name}.${column.name}`;
      if (!actual.has(name)) missing.push(name);
    }
  }
  return missing.sort();
}
