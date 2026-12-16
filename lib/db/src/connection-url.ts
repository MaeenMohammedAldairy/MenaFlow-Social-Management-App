/**
 * Parses the database connection string at startup.
 *
 * Split out of `index.ts` because that module builds the connection pool on
 * import, which makes anything defined there untestable in isolation. This one
 * is pure: a string in, a `URL` or a readable error out.
 *
 * The error message is the point. `new URL()` on a connection string whose
 * password contains un-encoded special characters throws Node's bare
 * `ERR_INVALID_URL`, and — worse — Node's error object echoes the entire input,
 * so the raw `TypeError` printed the database password into the deployment log
 * the first time this happened (Render, 2026-11-23: a password containing `?`
 * terminated the URL's authority early, the parse failed, and the crash report
 * carried the credential). A misconfigured connection string must therefore fail
 * with guidance and without the secret.
 *
 * Why such strings fail at all: in a URL, the authority (user:password@host) ends
 * at the first `/`, `?` or `#`. A password containing one of those, un-encoded,
 * cuts the authority short, so the host never parses. Percent-encoding the
 * password (`encodeURIComponent`) when assembling the string is the fix; choosing
 * a password made of URL-safe characters avoids the question entirely.
 */
export function parseDatabaseUrl(value: string): URL {
  if (!value || !value.trim()) {
    throw new Error("DATABASE_URL must be set. Did you forget to provision a database?");
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(
      "DATABASE_URL is not a valid URL. If the password contains special " +
        "characters (?, #, /, :, [, ], @, …) they must be percent-encoded in the " +
        "connection string — assemble it with encodeURIComponent(password), or " +
        "use a URL-safe password. Also check the value was not pasted twice. " +
        "The invalid value is deliberately not included in this message because " +
        "it contains the database password.",
    );
  }
  if (!/^postgres(ql)?:$/i.test(parsed.protocol)) {
    throw new Error(
      "DATABASE_URL must use the postgres:// or postgresql:// scheme.",
    );
  }
  return parsed;
}

export function isSupabaseHost(hostname: string): boolean {
  return (
    /(^|\.)supabase\.co$/i.test(hostname) ||
    /(^|\.)pooler\.supabase\.com$/i.test(hostname)
  );
}

/**
 * Enforces the managed-Supabase database policy outside tests and explicit local
 * development (`MENA_ALLOW_LOCAL_DB=true`). Local databases can never be opted
 * into in production, where media objects live in Supabase Storage.
 */
export function assertAllowedDatabaseUrl(
  url: URL,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.NODE_ENV === "production" && env.MENA_ALLOW_LOCAL_DB === "true") {
    throw new Error("MENA_ALLOW_LOCAL_DB must not be enabled in production.");
  }
  if (
    env.NODE_ENV !== "production" &&
    (env.NODE_ENV === "test" || env.MENA_ALLOW_LOCAL_DB === "true")
  ) {
    return;
  }
  if (!isSupabaseHost(url.hostname)) {
    throw new Error(
      "DATABASE_URL must point to Supabase; set MENA_ALLOW_LOCAL_DB=true only for a local development database.",
    );
  }
  if (/(^|\.)pooler\.supabase\.com$/i.test(url.hostname) && url.port === "6543") {
    throw new Error(
      "DATABASE_URL must not use the Supabase transaction pooler on port 6543: " +
        "session-level advisory locks (pg_try_advisory_lock) and the persistent pg pool " +
        "require the session pooler on port 5432 or a direct connection.",
    );
  }
}
