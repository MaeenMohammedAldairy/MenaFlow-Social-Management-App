/**
 * Read a database CHECK constraint as it will exist after every migration.
 *
 * A widened constraint normally ships as its own migration (`ALTER TABLE … DROP
 * CONSTRAINT` + `ADD CONSTRAINT`), and then the file that first declared the
 * column is no longer the authority on what the column accepts. Tests that read
 * only the original migration keep passing while the database refuses the very
 * values the code writes — which is how six re-extractions failed silently in
 * the live workspace.
 *
 * So the question these helpers answer is not «what does migration N say?» but
 * «what does the chain say?»: the last migration that touches the constraint
 * wins, exactly as it does when the files are applied in order.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

/** Absolute path of `supabase/migrations`, from this file's location. */
export const MIGRATIONS_DIR = fileURLToPath(
  new URL("../../../../../supabase/migrations/", import.meta.url),
);

/** Every migration file, in the order the database applies them. */
export function migrationFiles(dir = MIGRATIONS_DIR) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(path.join(dir, name), "utf8") }));
}

/** The bare words inside a `CHECK (col IN ('a', 'b'))` list. */
export function quotedValues(block) {
  return [...block.matchAll(/'([A-Za-z_]+)'/g)].map((match) => match[1]);
}

/**
 * The values the named constraint accepts after the whole chain runs.
 *
 * `constraint` is the constraint's name, not the column's: two tables may guard
 * differently worded checks, and the name is what `ALTER TABLE … DROP
 * CONSTRAINT` actually targets — and therefore the only thing that reliably
 * says «this migration is about this constraint».
 */
export function effectiveCheckValues(constraint, dir = MIGRATIONS_DIR) {
  let values = null;
  let declaredIn = null;
  for (const { name, sql } of migrationFiles(dir)) {
    if (!sql.includes(constraint)) continue;
    const match = sql.match(
      new RegExp(
        `${constraint}[\\s\\S]*?CHECK \\([\\s\\S]*?IN \\(([\\s\\S]*?)\\)\\)`,
      ),
    );
    if (!match) continue;
    values = quotedValues(match[1]);
    declaredIn = name;
  }
  return { values, declaredIn };
}
