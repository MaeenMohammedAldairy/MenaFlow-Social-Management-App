import { timingSafeEqual } from "node:crypto";
import { logger } from "./logger.ts";
import { asRecord as record } from "./value-utils.ts";

const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

export class EvolutionApiError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * The secret Evolution sends back in `x-evolution-api-key` on every webhook
 * event, and the value this API configures on the provider.
 *
 * Both callers must resolve it identically, or the provider would be
 * configured with one secret while events are verified against another.
 *
 * Production requires a dedicated `WHATSAPP_EVOLUTION_WEBHOOK_SECRET`. Falling
 * back to `WHATSAPP_EVOLUTION_API_KEY` would hand Evolution's *admin* key to
 * the webhook path and store it in the provider's webhook configuration, so
 * leaking that configuration or its logs would grant full control over every
 * WhatsApp instance — reading and sending messages, deleting instances — and
 * not merely the ability to forge webhook events. Development keeps the
 * fallback for convenience.
 */
export function resolveWhatsAppWebhookSecret(): string | null {
  const dedicated = process.env.WHATSAPP_EVOLUTION_WEBHOOK_SECRET?.trim();
  if (dedicated) return dedicated;
  if (process.env.NODE_ENV === "production") return null;
  return process.env.WHATSAPP_EVOLUTION_API_KEY?.trim() || null;
}

export function verifyWhatsAppWebhookSecret(
  provided: string | string[] | undefined,
): boolean {
  const supplied = Array.isArray(provided) ? provided[0] : provided;
  const expected = resolveWhatsAppWebhookSecret();
  if (!supplied || !expected) return false;
  const suppliedBytes = Buffer.from(supplied);
  const expectedBytes = Buffer.from(expected);
  return (
    suppliedBytes.length === expectedBytes.length &&
    timingSafeEqual(suppliedBytes, expectedBytes)
  );
}

export function isExclusiveWhatsAppInstance(
  ownerId: string,
  connectionOwnerIds: string[],
): boolean {
  return connectionOwnerIds.length === 1 && connectionOwnerIds[0] === ownerId;
}

function evolutionApiConfig(): { baseUrl: URL; apiKey: string } {
  const configuredUrl = process.env.WHATSAPP_EVOLUTION_BASE_URL?.trim();
  const apiKey = process.env.WHATSAPP_EVOLUTION_API_KEY?.trim();
  if (!configuredUrl || !apiKey) {
    throw new EvolutionApiError(503, "EVOLUTION_API_NOT_CONFIGURED");
  }

  let baseUrl: URL;
  try {
    baseUrl = new URL(
      configuredUrl.endsWith("/") ? configuredUrl : `${configuredUrl}/`,
    );
  } catch {
    throw new EvolutionApiError(503, "EVOLUTION_API_URL_INVALID");
  }
  if (baseUrl.protocol !== "http:" && baseUrl.protocol !== "https:") {
    throw new EvolutionApiError(503, "EVOLUTION_API_URL_INVALID");
  }
  const internalHttpAllowed = new Set([
    "localhost",
    "127.0.0.1",
    "::1",
    "[::1]",
    "host.docker.internal",
    "evolution",
  ]);
  if (
    process.env.NODE_ENV === "production" &&
    baseUrl.protocol !== "https:" &&
    !internalHttpAllowed.has(baseUrl.hostname.toLowerCase())
  ) {
    throw new EvolutionApiError(503, "EVOLUTION_API_URL_INVALID");
  }

  return { baseUrl, apiKey };
}

export async function evolutionRequest(
  path: string,
  options: RequestInit = {},
  timeoutMs = 15_000,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
): Promise<unknown> {
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1) {
    throw new RangeError("EVOLUTION_API_RESPONSE_LIMIT_INVALID");
  }
  const { baseUrl, apiKey } = evolutionApiConfig();
  const controller = new AbortController();
  const requestSignal = options.signal;
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const abortWithRequest = () => controller.abort(requestSignal?.reason);
  if (requestSignal?.aborted) {
    abortWithRequest();
  } else {
    requestSignal?.addEventListener("abort", abortWithRequest, { once: true });
  }

  try {
    const response = await fetch(new URL(path, baseUrl), {
      ...options,
      headers: {
        Accept: "application/json",
        apikey: apiKey,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      if (response.status === 404) {
        throw new EvolutionApiError(404, "EVOLUTION_INSTANCE_NOT_FOUND");
      }
      if (response.status === 401) {
        // WhatsApp drops Baileys sessions with 401 "logged out" when the
        // companion browser identity is rejected — most often a
        // non-standard platform name in the Evolution instance config, which
        // makes numeric pairing codes fail instantly while QR keeps working.
        // Surface it distinctly so operators can alert on this log event
        // instead of debugging it as a user-side code-entry problem.
        logger.warn(
          { path, statusCode: response.status },
          "Evolution API returned 401; instance may be logged out or its browser identity rejected by WhatsApp",
        );
      }
      // Preserve the upstream status so confirmation/auto-reply queues can
      // distinguish permanent 4xx rejections from retryable 429/5xx failures.
      throw new EvolutionApiError(
        response.status >= 400 && response.status <= 599 ? response.status : 502,
        "EVOLUTION_API_REQUEST_FAILED",
      );
    }
    const contentLength = Number(response.headers.get("content-length"));
    if (
      Number.isFinite(contentLength) &&
      contentLength > maxResponseBytes
    ) {
      controller.abort();
      throw new EvolutionApiError(502, "EVOLUTION_API_RESPONSE_TOO_LARGE");
    }
    if (!response.body) return null;
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let responseBytes = 0;
    let done = false;
    try {
      while (!done) {
        const result = await reader.read();
        done = result.done;
        if (result.value) {
          responseBytes += result.value.byteLength;
          if (responseBytes > maxResponseBytes) {
            controller.abort();
            throw new EvolutionApiError(
              502,
              "EVOLUTION_API_RESPONSE_TOO_LARGE",
            );
          }
          chunks.push(Buffer.from(result.value));
        }
      }
    } finally {
      reader.releaseLock();
    }
    const responseText = Buffer.concat(chunks, responseBytes).toString("utf8");
    if (responseText.trim() === "") return null;
    if (!response.headers.get("content-type")?.includes("application/json")) {
      throw new EvolutionApiError(502, "EVOLUTION_API_INVALID_RESPONSE");
    }

    let payload: unknown;
    try {
      payload = JSON.parse(responseText);
    } catch {
      throw new EvolutionApiError(502, "EVOLUTION_API_INVALID_RESPONSE");
    }
    if (
      payload &&
      typeof payload === "object" &&
      "error" in payload &&
      payload.error
    ) {
      throw new EvolutionApiError(502, "EVOLUTION_API_REQUEST_FAILED");
    }
    return payload;
  } catch (error) {
    if (error instanceof EvolutionApiError) throw error;
    if (timedOut || (error instanceof Error && error.name === "TimeoutError")) {
      throw new EvolutionApiError(504, "EVOLUTION_API_TIMEOUT");
    }
    if (requestSignal?.aborted) throw error;
    throw new EvolutionApiError(502, "EVOLUTION_API_UNREACHABLE");
  } finally {
    clearTimeout(timeout);
    requestSignal?.removeEventListener("abort", abortWithRequest);
  }
}

function connectionStateFrom(payload: unknown): string | null {
  const body = record(payload);
  const instance = record(body?.instance);
  const data = record(body?.data);
  const dataInstance = record(data?.instance);
  const state =
    instance?.state ?? dataInstance?.state ?? body?.state ?? data?.state;
  return typeof state === "string" ? state.toLowerCase() : null;
}

export type WhatsAppConnectionState =
  | "connected"
  | "connecting"
  | "disconnected"
  | "failed"
  | "unavailable";

export function mapEvolutionConnectionState(
  state: string,
  setupFailed = false,
): WhatsAppConnectionState {
  if (state === "open") return "connected";
  if (setupFailed) return "failed";
  if (state === "connecting") return "connecting";
  if (["close", "closed", "refused", "logout"].includes(state)) {
    return "disconnected";
  }
  return "unavailable";
}

// Short-lived cache so read-heavy screens (connections list, account details)
// do not block on a synchronous Evolution API round trip on every request.
// Errors are cached briefly too, to avoid stampeding a failing provider.
const CONNECTION_STATE_CACHE_TTL_MS = 10_000;
const ERROR_CACHE_TTL_MS = 3_000;
const connectionStateCache = new Map<
  string,
  { expiresAt: number; value: string | EvolutionApiError }
>();

export function clearConnectionStateCache(): void {
  connectionStateCache.clear();
}

export async function evolutionConnectionState(
  instanceName: string,
): Promise<string> {
  const cached = connectionStateCache.get(instanceName);
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    if (cached.value instanceof EvolutionApiError) throw cached.value;
    return cached.value;
  }
  try {
    const payload = await evolutionRequest(
      `instance/connectionState/${encodeURIComponent(instanceName)}`,
    );
    const state = connectionStateFrom(payload);
    if (!state) throw new EvolutionApiError(502, "EVOLUTION_API_INVALID_RESPONSE");
    connectionStateCache.set(instanceName, {
      value: state,
      expiresAt: now + CONNECTION_STATE_CACHE_TTL_MS,
    });
    return state;
  } catch (error) {
    if (error instanceof EvolutionApiError) {
      connectionStateCache.set(instanceName, {
        value: error,
        expiresAt: now + ERROR_CACHE_TTL_MS,
      });
    }
    throw error;
  }
}

export function whatsappWebhookUrl(): string {
  const configuredUrl = process.env.WHATSAPP_EVOLUTION_WEBHOOK_URL?.trim();
  const development = process.env.NODE_ENV !== "production";
  const domain = development ? process.env.EXPO_PUBLIC_DOMAIN?.trim() : undefined;
  const port = Number(process.env.PORT ?? 5000);

  if (configuredUrl) {
    let url: URL;
    try {
      url = new URL(configuredUrl);
    } catch {
      throw new EvolutionApiError(503, "WHATSAPP_WEBHOOK_URL_INVALID");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new EvolutionApiError(503, "WHATSAPP_WEBHOOK_URL_INVALID");
    }
    if (
      !development &&
      (url.protocol !== "https:" ||
        ["localhost", "127.0.0.1", "::1", "host.docker.internal"].includes(
          url.hostname,
        ))
    ) {
      throw new EvolutionApiError(503, "WHATSAPP_WEBHOOK_URL_INVALID");
    }
    return url.toString();
  }

  if (domain) {
    let baseUrl: URL;
    try {
      baseUrl = new URL(domain.includes("://") ? domain : `https://${domain}`);
    } catch {
      throw new EvolutionApiError(503, "WHATSAPP_WEBHOOK_URL_INVALID");
    }
    if (baseUrl.protocol !== "http:" && baseUrl.protocol !== "https:") {
      throw new EvolutionApiError(503, "WHATSAPP_WEBHOOK_URL_INVALID");
    }
    baseUrl.pathname = "/api/social/whatsapp/webhook";
    baseUrl.search = "";
    baseUrl.hash = "";
    return baseUrl.toString();
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new EvolutionApiError(503, "WHATSAPP_WEBHOOK_URL_INVALID");
  }

  if (!development) {
    throw new EvolutionApiError(503, "WHATSAPP_WEBHOOK_URL_REQUIRED");
  }
  return `http://host.docker.internal:${port}/api/social/whatsapp/webhook`;
}

export async function configureWhatsAppWebhook(
  instanceName: string,
): Promise<void> {
  const webhookSecret = resolveWhatsAppWebhookSecret();
  if (!webhookSecret) {
    throw new EvolutionApiError(503, "WHATSAPP_WEBHOOK_SECRET_REQUIRED");
  }
  await evolutionRequest(
    `webhook/set/${encodeURIComponent(instanceName)}`,
    {
      method: "POST",
      body: JSON.stringify({
        webhook: {
          enabled: true,
          url: whatsappWebhookUrl(),
          headers: { "x-evolution-api-key": webhookSecret },
          webhookByEvents: false,
          webhookBase64: false,
          events: [
            "MESSAGES_UPSERT",
            "MESSAGES_UPDATE",
            "MESSAGES_DELETE",
          ],
        },
      }),
    },
  );
}
