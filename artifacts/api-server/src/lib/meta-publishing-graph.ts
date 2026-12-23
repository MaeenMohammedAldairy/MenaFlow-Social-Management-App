import { getMetaGraphVersion } from "./meta-graph-config.ts";

const GRAPH_VERSION = getMetaGraphVersion();

// The two error classes below declare their fields explicitly instead of using
// TypeScript parameter properties. The test runner loads this module with
// strip-only type stripping, which cannot erase a parameter property, and a
// module the engine's tests cannot import is a module nobody can characterize.

export class MetaApiError extends Error {
  readonly details: {
    status: number;
    code?: number;
    subcode?: number;
    type?: string;
  };

  constructor(
    message: string,
    details: {
      status: number;
      code?: number;
      subcode?: number;
      type?: string;
    },
  ) {
    super(message);
    this.details = details;
  }
}

export function isTransientMetaApiError(details: {
  status: number;
  code?: number;
}): boolean {
  // Meta codes 1/2 = temporary unknown/service issue; 4/17/32/613 = rate limits.
  return (
    details.status === 429 ||
    details.status >= 500 ||
    details.code === 1 ||
    details.code === 2 ||
    details.code === 4 ||
    details.code === 17 ||
    details.code === 32 ||
    details.code === 613
  );
}

export class MetaNetworkError extends Error {
  readonly stage: string;
  readonly causeName: string;
  readonly causeCode?: string;

  constructor(stage: string, cause: unknown) {
    super("META_GRAPH_NETWORK_FAILED");
    this.name = "MetaNetworkError";
    this.stage = stage;
    this.causeName = cause instanceof Error ? cause.name : "UnknownError";
    const nestedCause =
      cause && typeof cause === "object" && "cause" in cause
        ? cause.cause
        : cause;
    if (
      nestedCause &&
      typeof nestedCause === "object" &&
      "code" in nestedCause &&
      (typeof nestedCause.code === "string" ||
        typeof nestedCause.code === "number")
    ) {
      this.causeCode = String(nestedCause.code);
    }
  }
}

export async function graphRequest(
  stage:
    | "facebook_feed_publish"
    | "post_lookup"
    | "media_creation"
    | "media_publish"
    | "container_status",
  endpoint: string,
  accessToken: string,
  form: Record<string, string | number | boolean | undefined> = {},
  method: "GET" | "POST" = "POST",
  timeoutMs = 30_000,
): Promise<Record<string, unknown>> {
  const url = new URL(
    `https://graph.facebook.com/${GRAPH_VERSION}/${endpoint}`,
  );
  const params = new URLSearchParams();
  if (method === "POST") params.set("access_token", accessToken);
  for (const [key, value] of Object.entries(form)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const performFetch = () =>
    fetch(method === "GET" ? `${url}?${params}` : url.toString(), {
      method,
      headers:
        method === "POST"
          ? { "Content-Type": "application/x-www-form-urlencoded" }
          : { Authorization: `Bearer ${accessToken}` },
      body: method === "POST" ? params : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  // Container creation is preparatory. Never replay a final publish after
  // a transport failure: the first request may have reached Meta.
  const retryCount = method === "GET" || stage === "media_creation" ? 2 : 0;
  let response: Response | undefined;
  for (let attempt = 0; attempt <= retryCount; attempt += 1) {
    try {
      response = await performFetch();
      break;
    } catch (error) {
      if (attempt === retryCount) {
        throw new MetaNetworkError(stage, error);
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 500 * (attempt + 1));
      });
    }
  }
  if (!response) throw new Error("META_GRAPH_RESPONSE_MISSING");
  return readGraphResponse(response, stage);
}

async function readGraphResponse(
  response: Response,
  stage: string,
): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError))
      throw new MetaNetworkError(stage, error);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    // An unreadable response does not prove that Meta rejected a write.
    throw new Error(`META_INVALID_JSON_RESPONSE:${stage}:${response.status}`);
  }
  const payload = body as Record<string, unknown>;
  if (!response.ok) {
    const error =
      payload.error && typeof payload.error === "object"
        ? (payload.error as Record<string, unknown>)
        : {};
    const message =
      typeof error.message === "string"
        ? error.message
        : `META_HTTP_${response.status}`;
    throw new MetaApiError(message, {
      status: response.status,
      ...(typeof error.code === "number" ? { code: error.code } : {}),
      ...(typeof error.error_subcode === "number"
        ? { subcode: error.error_subcode }
        : {}),
      ...(typeof error.type === "string" ? { type: error.type } : {}),
    });
  }
  return payload;
}

export async function graphUpload(
  endpoint: string,
  accessToken: string,
  fields: Record<string, string>,
  media: { buffer: Buffer; mimeType: string; fileName: string },
): Promise<Record<string, unknown>> {
  const form = new FormData();
  form.set("access_token", accessToken);
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  // Blob snapshots its input. View only the file's slice of a pooled Buffer.
  const { buffer, byteOffset, byteLength } = media.buffer;
  const fileBytes =
    buffer instanceof ArrayBuffer
      ? new Uint8Array(buffer, byteOffset, byteLength)
      : new Uint8Array(media.buffer);
  form.set(
    "source",
    new Blob([fileBytes], { type: media.mimeType }),
    media.fileName,
  );
  const response = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${endpoint}`,
    {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(120_000),
    },
  ).catch((error: unknown) => {
    throw new MetaNetworkError("facebook_media_upload", error);
  });
  return readGraphResponse(response, "facebook_media_upload");
}
