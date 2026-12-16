/**
 * Runs lazy async tasks in batches of at most `concurrency` so multi-query
 * handlers (workspace export, owner overview) cannot exhaust the default
 * 8-connection PostgreSQL pool and starve live traffic.
 */
export async function runWithConcurrency<
  const T extends ReadonlyArray<() => Promise<unknown>>,
>(
  tasks: T,
  concurrency: number,
): Promise<{ [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  const limit = Math.max(1, Math.trunc(concurrency));
  const results = new Array<unknown>(tasks.length);
  for (let start = 0; start < tasks.length; start += limit) {
    const slice = tasks.slice(start, start + limit);
    const settled = await Promise.all(slice.map((task) => task()));
    for (let offset = 0; offset < settled.length; offset += 1) {
      results[start + offset] = settled[offset];
    }
  }
  return results as { [K in keyof T]: Awaited<ReturnType<T[K]>> };
}
