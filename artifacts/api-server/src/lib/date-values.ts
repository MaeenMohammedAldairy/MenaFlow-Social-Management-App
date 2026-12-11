/**
 * Timestamps read from PostgreSQL are not guaranteed to be `Date` objects.
 * Columns selected through drizzle get the column's decoder, but raw SQL
 * expressions (COALESCE, max(), date_trunc, …) are returned untouched by the
 * driver: node-postgres hands back a Date, other drivers a timestamp string.
 * Calling `toISOString()` on one of those values used to throw a TypeError and
 * turn a whole analytics request into a 500.
 *
 * Use these helpers for every date-like value that is serialized into an API
 * response, so the route is correct regardless of driver or expression.
 */
export function dateValue(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

export function isoOrNull(value: unknown): string | null {
  return dateValue(value)?.toISOString() ?? null;
}
