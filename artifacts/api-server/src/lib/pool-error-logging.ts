/**
 * Keeps an idle PostgreSQL client failure from ending the process.
 *
 * `pg.Pool` emits `error` when a client that is sitting idle in the pool breaks
 * (a pooler restart, or the server closing idle connections). EventEmitter treats
 * an `error` event with no listener as an uncaught exception, so one dropped idle
 * connection would take the API down and release the queue advisory lock with it.
 * The pool already discards the broken client and opens a new one on demand; the
 * only thing missing was a listener that says it happened.
 */
export interface PoolErrorSource {
  on(event: "error", listener: (error: Error) => void): unknown;
}

export interface PoolErrorLog {
  error(obj: Record<string, unknown>, msg: string): void;
}

export function logPoolErrors(pool: PoolErrorSource, log: PoolErrorLog): void {
  pool.on("error", (error) => {
    log.error(
      { err: error },
      "PostgreSQL pool client failed while idle; the client was discarded and the pool will reconnect on demand",
    );
  });
}
