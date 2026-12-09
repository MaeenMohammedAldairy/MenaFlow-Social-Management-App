import pino from "pino";

const isProduction = process.env.NODE_ENV === "production";

/**
 * Pino only serializes an Error under the `err` key by default, so a call like
 * `logger.error({ error }, "…")` would emit `{"error":{}}` and lose both the
 * message and the stack. These serializers keep the stack for the key names
 * this codebase actually uses, so converting a `console.error("…", error)` call
 * to the logger does not silently drop what an operator needs.
 */
export const serializeError = (value: unknown) => {
  if (!(value instanceof Error)) return value;
  // A spent quota is a billing state, not a fault: the meter refused before
  // the provider was called, so the stack has no line of this code to point at
  // — only twenty frames of async plumbing that read like a crash. Keep the
  // name, the code and the numbers an operator needs to tell it from a real
  // failure, and drop the rest. The name is matched rather than the class so
  // the logger does not import the metering and provider modules.
  if (value.name === "SubscriptionAiQuotaError") {
    const { used, limit } = value as Error & {
      used?: unknown;
      limit?: unknown;
    };
    return {
      type: value.name,
      message: value.message,
      ...(typeof used === "number" ? { used } : {}),
      ...(typeof limit === "number" ? { limit } : {}),
    };
  }
  return {
    type: value.name,
    message: value.message,
    stack: value.stack,
  };
};

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  serializers: {
    err: serializeError,
    error: serializeError,
    // Names used by specific catch blocks in whatsapp-sync and the worker loop.
    contextError: serializeError,
    productError: serializeError,
    unlockError: serializeError,
  },
  redact: [
    "req.headers.authorization",
    "req.headers.cookie",
    "res.headers['set-cookie']",
  ],
  ...(isProduction
    ? {}
    : {
        transport: {
          target: "pino-pretty",
          options: { colorize: true },
        },
      }),
});
