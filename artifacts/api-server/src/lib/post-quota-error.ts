/** Drizzle can wrap the PostgreSQL trigger exception in one or more causes. */
export function isPostQuotaError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (typeof current === "string")
      return current.includes("SUBSCRIPTION_LIMIT_REACHED:posts");
    if (typeof current !== "object") return false;
    const value = current as { message?: unknown; cause?: unknown };
    if (
      typeof value.message === "string" &&
      value.message.includes("SUBSCRIPTION_LIMIT_REACHED:posts")
    )
      return true;
    current = value.cause;
  }
  return false;
}
