import { createHash, createHmac } from "node:crypto";
import { Readable } from "node:stream";

/**
 * Cloudflare R2 object storage (S3-compatible) behind the same operations
 * `whatsapp-media-storage.ts` exposes for Supabase Storage.
 *
 * Why R2 exists next to Supabase: Supabase bills egress per gigabyte, and on
 * the Free plan exhausting it restricts the whole organization (every read,
 * sign and upload returns HTTP 402). Media previews are the dominant egress
 * source — the same photo is re-served to phones and re-read for AI vision
 * analysis many times over. R2 charges nothing for egress, so serving and
 * re-reading media stops moving any bill and can never trigger a quota
 * restriction. Supabase keeps the database and auth; only the big bytes move.
 *
 * Provider selection lives in `whatsapp-media-storage.ts`: when the R2
 * variables below are present and complete, writes go to R2 and reads try
 * R2 first, falling back to Supabase for objects stored before the switch.
 * When they are absent, behavior is exactly the historical Supabase-only
 * path.
 *
 * Signing is hand-rolled SigV4 over `fetch`, matching the style of the
 * Supabase client it sits beside — no new dependency, and unit tests can
 * stub `globalThis.fetch` the same way they already do for Supabase.
 */

const DEFAULT_R2_BUCKET = "whatsapp-media";
const R2_REGION = "auto";

export type R2StorageConfig = {
  /** Origin only, e.g. https://<account-id>.r2.cloudflarestorage.com */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
};

export type R2StorageStatus =
  | { present: false }
  | { present: true; configured: true }
  | {
      present: true;
      configured: false;
      reason: "incomplete" | "invalid" | "insecure";
    };

function r2Env() {
  return {
    accountId: process.env.R2_ACCOUNT_ID?.trim() || "",
    endpoint: process.env.R2_ENDPOINT?.trim() || "",
    accessKeyId: process.env.R2_ACCESS_KEY_ID?.trim() || "",
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY?.trim() || "",
    bucket: process.env.R2_BUCKET?.trim() || DEFAULT_R2_BUCKET,
  };
}

/**
 * Whether R2 variables are present and usable, without throwing. Mirrors the
 * Supabase status contract in `whatsapp-media-storage.ts` so startup
 * validation can compose the two providers.
 */
export function r2StorageStatus(): R2StorageStatus {
  const env = r2Env();
  const present = Boolean(
    env.accountId ||
    env.endpoint ||
    env.accessKeyId ||
    env.secretAccessKey ||
    process.env.R2_BUCKET?.trim(),
  );
  if (!present) return { present: false };
  if (
    !env.accessKeyId ||
    !env.secretAccessKey ||
    (!env.accountId && !env.endpoint)
  ) {
    return { present: true, configured: false, reason: "incomplete" };
  }
  if (!/^[A-Za-z0-9._-]+$/.test(env.bucket)) {
    return { present: true, configured: false, reason: "invalid" };
  }
  if (env.endpoint) {
    try {
      const parsed = new URL(env.endpoint);
      if (parsed.username || parsed.password) {
        return { present: true, configured: false, reason: "invalid" };
      }
      if (parsed.protocol !== "https:") {
        return { present: true, configured: false, reason: "insecure" };
      }
    } catch {
      return { present: true, configured: false, reason: "invalid" };
    }
  } else if (!/^[a-f0-9]{32}$/.test(env.accountId)) {
    return { present: true, configured: false, reason: "invalid" };
  }
  return { present: true, configured: true };
}

/**
 * The live R2 config, or null when no R2 variables are set at all (the
 * historical Supabase-only deployment). Partial or malformed R2 settings
 * throw instead of silently falling back: an operator who configured R2
 * expects media in R2, and quietly writing to Supabase would re-enter the
 * egress trap they just left.
 */
export function r2StorageConfig(): R2StorageConfig | null {
  const status = r2StorageStatus();
  if (!status.present) return null;
  if (!status.configured) {
    if (status.reason === "incomplete") {
      throw new Error("R2_STORAGE_CONFIGURATION_INCOMPLETE");
    }
    if (status.reason === "insecure") {
      if (process.env.NODE_ENV !== "development") {
        throw new Error("R2_STORAGE_REQUIRES_HTTPS");
      }
    } else {
      throw new Error("R2_STORAGE_CONFIGURATION_INVALID");
    }
  }
  const env = r2Env();
  const endpoint = env.endpoint
    ? new URL(env.endpoint).origin
    : `https://${env.accountId}.r2.cloudflarestorage.com`;
  return {
    endpoint,
    bucket: env.bucket,
    accessKeyId: env.accessKeyId,
    secretAccessKey: env.secretAccessKey,
    region: R2_REGION,
  };
}

// ---------------------------------------------------------------------------
// SigV4 signing
// ---------------------------------------------------------------------------

function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function amzDates(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function credentialScope(config: R2StorageConfig, dateStamp: string): string {
  return `${dateStamp}/${config.region}/s3/aws4_request`;
}

function signingKey(config: R2StorageConfig, dateStamp: string): Buffer {
  const kDate = hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, config.region);
  const kService = hmacSha256(kRegion, "s3");
  return hmacSha256(kService, "aws4_request");
}

/** Path-style object URL: /<bucket>/<key with each segment percent-encoded>. */
function canonicalObjectUri(
  config: R2StorageConfig,
  objectPath: string,
): string {
  const encodedKey = objectPath.split("/").map(encodeURIComponent).join("/");
  return `/${encodeURIComponent(config.bucket)}/${encodedKey}`;
}

function canonicalQueryString(
  params: ReadonlyArray<readonly [string, string]>,
): string {
  return [...params]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
}

type SignedRequestSpec = {
  method: string;
  /** Canonical URI (path only). */
  uri: string;
  /** Canonical (already sorted) query string, "" when none. */
  query: string;
  /** Lowercase header name -> value. Must include host, x-amz-date, x-amz-content-sha256. */
  headers: Record<string, string>;
  payloadHash: string;
};

function signRequest(
  config: R2StorageConfig,
  spec: SignedRequestSpec,
  now: Date,
): { authorization: string; amzDate: string } {
  const { amzDate, dateStamp } = amzDates(now);
  const scope = credentialScope(config, dateStamp);
  const signedHeaderNames = Object.keys(spec.headers).sort();
  const canonicalHeaders = signedHeaderNames
    .map((name) => `${name}:${spec.headers[name].trim()}\n`)
    .join("");
  const signedHeaders = signedHeaderNames.join(";");
  const canonicalRequest = [
    spec.method,
    spec.uri,
    spec.query,
    canonicalHeaders,
    signedHeaders,
    spec.payloadHash,
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signature = createHmac("sha256", signingKey(config, dateStamp))
    .update(stringToSign)
    .digest("hex");
  return {
    amzDate,
    authorization:
      `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/**
 * Builds the fetch-ready headers for one signed request. The `host` header
 * participates in signing (its value is the endpoint host the fetch will
 * send to) but is not set explicitly — fetch derives it from the URL. The
 * `x-amz-date` header is minted here, before signing, so it is always part
 * of the SignedHeaders set the server verifies against.
 */
function signedFetch(
  config: R2StorageConfig,
  spec: SignedRequestSpec & { url: string },
  extraHeaders: Record<string, string> = {},
): { url: string; headers: Record<string, string> } {
  const now = new Date();
  const { amzDate } = amzDates(now);
  const signingHeaders = { ...spec.headers, "x-amz-date": amzDate };
  const { authorization } = signRequest(
    config,
    { ...spec, headers: signingHeaders },
    now,
  );
  const headers: Record<string, string> = { ...extraHeaders };
  for (const [name, value] of Object.entries(signingHeaders)) {
    if (name !== "host") headers[name] = value;
  }
  headers.Authorization = authorization;
  return { url: spec.url, headers };
}

function baseSignedHeaders(
  config: R2StorageConfig,
  payloadHash: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    host: new URL(config.endpoint).host,
    "x-amz-content-sha256": payloadHash,
    ...extra,
  };
}

const EMPTY_PAYLOAD_HASH = sha256Hex("");

/**
 * Hashed-payload placeholder for pre-signed URLs. Unlike header-signed
 * requests (which transmit `x-amz-content-sha256`), a pre-signed URL carries
 * no payload hash, so S3/R2 servers reconstruct the canonical request with
 * `UNSIGNED-PAYLOAD`. Signing a pre-signed URL with the empty-body hash
 * therefore fails verification with SignatureDoesNotMatch.
 */
const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export async function r2PutObject(
  config: R2StorageConfig,
  objectPath: string,
  buffer: Buffer,
  contentType: string,
): Promise<void> {
  const uri = canonicalObjectUri(config, objectPath);
  const payloadHash = sha256Hex(buffer);
  const { url, headers } = signedFetch(
    config,
    {
      method: "PUT",
      uri,
      query: "",
      url: `${config.endpoint}${uri}`,
      payloadHash,
      headers: baseSignedHeaders(config, payloadHash, {
        "content-type": contentType,
      }),
    },
    { "cache-control": "31536000" },
  );
  const response = await fetch(url, {
    method: "PUT",
    headers,
    body: buffer,
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`R2_STORAGE_UPLOAD_HTTP_${response.status}`);
  }
}

export async function r2HeadObject(
  config: R2StorageConfig,
  objectPath: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const uri = canonicalObjectUri(config, objectPath);
  const { url, headers } = signedFetch(config, {
    method: "HEAD",
    uri,
    query: "",
    url: `${config.endpoint}${uri}`,
    payloadHash: EMPTY_PAYLOAD_HASH,
    headers: baseSignedHeaders(config, EMPTY_PAYLOAD_HASH),
  });
  const deadline = AbortSignal.timeout(10_000);
  const response = await fetch(url, {
    method: "HEAD",
    headers,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  if (response.status === 404) return false;
  if (!response.ok) {
    throw new Error(`R2_STORAGE_CHECK_HTTP_${response.status}`);
  }
  return true;
}

export type R2StreamResult =
  | {
      kind: "object";
      stream: Readable;
      contentLength: string | null;
      contentRange: string | null;
    }
  | { kind: "missing" }
  | { kind: "unsatisfied"; contentRange: string | null };

export async function r2StreamObject(
  config: R2StorageConfig,
  objectPath: string,
  options: { range?: string; signal?: AbortSignal } = {},
): Promise<R2StreamResult> {
  const uri = canonicalObjectUri(config, objectPath);
  const { url, headers } = signedFetch(config, {
    method: "GET",
    uri,
    query: "",
    url: `${config.endpoint}${uri}`,
    payloadHash: EMPTY_PAYLOAD_HASH,
    headers: baseSignedHeaders(config, EMPTY_PAYLOAD_HASH, {
      ...(options.range ? { range: options.range } : {}),
    }),
  });
  const deadline = AbortSignal.timeout(120_000);
  const response = await fetch(url, {
    headers,
    signal: options.signal
      ? AbortSignal.any([options.signal, deadline])
      : deadline,
  });
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return { kind: "missing" };
  }
  if (options.range && response.status === 416) {
    await response.body?.cancel().catch(() => undefined);
    return {
      kind: "unsatisfied",
      contentRange: response.headers.get("content-range"),
    };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`R2_STORAGE_READ_HTTP_${response.status}`);
  }
  if (!response.body) throw new Error("R2_STORAGE_RESPONSE_BODY_MISSING");
  return {
    kind: "object",
    stream: Readable.fromWeb(response.body),
    contentRange:
      response.status === 206 ? response.headers.get("content-range") : null,
    contentLength: response.headers.get("content-length"),
  };
}

/**
 * A pre-signed GET URL for direct client delivery. Minting one is pure
 * local crypto — no network round-trip, unlike Supabase's sign endpoint —
 * so listing screens can sign thousands of thumbnails without extra calls.
 */
export function r2CreateSignedGetUrl(
  config: R2StorageConfig,
  objectPath: string,
  expiresInSeconds: number,
  now: Date = new Date(),
): string {
  const uri = canonicalObjectUri(config, objectPath);
  const { amzDate, dateStamp } = amzDates(now);
  const scope = credentialScope(config, dateStamp);
  const queryParams: Array<readonly [string, string]> = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${config.accessKeyId}/${scope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(Math.max(60, Math.trunc(expiresInSeconds)))],
    ["X-Amz-SignedHeaders", "host"],
  ];
  const query = canonicalQueryString(queryParams);
  const canonicalRequest = [
    "GET",
    uri,
    query,
    `host:${new URL(config.endpoint).host}\n`,
    "host",
    UNSIGNED_PAYLOAD,
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signature = createHmac("sha256", signingKey(config, dateStamp))
    .update(stringToSign)
    .digest("hex");
  return `${config.endpoint}${uri}?${query}&X-Amz-Signature=${signature}`;
}

export async function r2DeleteObject(
  config: R2StorageConfig,
  objectPath: string,
): Promise<void> {
  const uri = canonicalObjectUri(config, objectPath);
  const { url, headers } = signedFetch(config, {
    method: "DELETE",
    uri,
    query: "",
    url: `${config.endpoint}${uri}`,
    payloadHash: EMPTY_PAYLOAD_HASH,
    headers: baseSignedHeaders(config, EMPTY_PAYLOAD_HASH),
  });
  const response = await fetch(url, {
    method: "DELETE",
    headers,
    signal: AbortSignal.timeout(30_000),
  });
  if (response.ok || response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return;
  }
  throw new Error(`R2_STORAGE_DELETE_HTTP_${response.status}`);
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function xmlUnescape(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

async function r2ListKeysByPrefix(
  config: R2StorageConfig,
  prefix: string,
): Promise<string[]> {
  const keys: string[] = [];
  let continuationToken: string | null = null;
  do {
    const params: Array<readonly [string, string]> = [
      ["list-type", "2"],
      ["prefix", prefix],
    ];
    if (continuationToken)
      params.push(["continuation-token", continuationToken]);
    const query = canonicalQueryString(params);
    const uri = `/${encodeURIComponent(config.bucket)}`;
    const { url, headers } = signedFetch(config, {
      method: "GET",
      uri,
      query,
      url: `${config.endpoint}${uri}?${query}`,
      payloadHash: EMPTY_PAYLOAD_HASH,
      headers: baseSignedHeaders(config, EMPTY_PAYLOAD_HASH),
    });
    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`R2_STORAGE_LIST_HTTP_${response.status}`);
    }
    const xml = await response.text();
    for (const match of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
      keys.push(xmlUnescape(match[1]));
    }
    const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
    const next = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(
      xml,
    );
    continuationToken = truncated && next ? xmlUnescape(next[1]) : null;
  } while (continuationToken);
  return keys;
}

async function r2DeleteObjects(
  config: R2StorageConfig,
  keys: string[],
): Promise<void> {
  for (let offset = 0; offset < keys.length; offset += 1000) {
    const batch = keys.slice(offset, offset + 1000);
    const body = `<Delete>${batch
      .map((key) => `<Object><Key>${xmlEscape(key)}</Key></Object>`)
      .join("")}</Delete>`;
    const payloadHash = sha256Hex(body);
    const contentMd5 = createHash("md5").update(body).digest("base64");
    const uri = `/${encodeURIComponent(config.bucket)}`;
    const { url, headers } = signedFetch(config, {
      method: "POST",
      uri,
      query: "delete",
      url: `${config.endpoint}${uri}?delete`,
      payloadHash,
      headers: baseSignedHeaders(config, payloadHash, {
        "content-type": "application/xml",
        "content-md5": contentMd5,
      }),
    });
    const response = await fetch(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`R2_STORAGE_DELETE_HTTP_${response.status}`);
    }
    const text = await response.text().catch(() => "");
    if (text.includes("<Error>")) {
      throw new Error("R2_STORAGE_DELETE_RESPONSE_ERROR");
    }
  }
}

/**
 * Deletes every object under each folder prefix (workspace teardown).
 * Prefixes arrive validated and slash-trimmed from
 * `deleteMediaObjectsByPrefixes`; listing `prefix + "/"` scopes the sweep
 * to the folder contents, mirroring the Supabase bulk-delete semantics.
 */
export async function r2DeleteObjectsByPrefixes(
  config: R2StorageConfig,
  prefixes: readonly string[],
): Promise<void> {
  const keys: string[] = [];
  for (const prefix of prefixes) {
    keys.push(...(await r2ListKeysByPrefix(config, `${prefix}/`)));
  }
  if (keys.length > 0) await r2DeleteObjects(config, keys);
}
