/**
 * Clerk Frontend API Proxy Middleware.
 *
 * The production proxy lets Clerk serve its Frontend API from the app's own
 * domain. In development Clerk is accessed directly.
 */
import type { IncomingHttpHeaders } from "http";
import type { RequestHandler } from "express";
import { createProxyMiddleware } from "http-proxy-middleware";

const CLERK_FAPI = "https://frontend-api.clerk.dev";
export const CLERK_PROXY_PATH = "/api/__clerk";

function normalizeHost(value: string | undefined): string | undefined {
  const host = value?.trim().toLowerCase().replace(/:443$/, "").replace(/\.$/, "");
  if (!host || !/^[a-z0-9._-]+(?::\d{1,5})?$/.test(host)) return undefined;
  return host;
}

/**
 * Uses the last `x-forwarded-host` hop (written by the edge proxy, whereas the
 * first hop can be prepended by the client) and falls back to `Host`.
 */
export function getClerkProxyHost(req: {
  headers: IncomingHttpHeaders;
}): string | undefined {
  const forwarded = req.headers["x-forwarded-host"];
  const raw = Array.isArray(forwarded) ? forwarded[forwarded.length - 1] : forwarded;
  const hops = raw?.split(",").map((hop) => hop.trim()).filter(Boolean);
  const edgeHost = hops?.[hops.length - 1];
  return normalizeHost(edgeHost) || normalizeHost(req.headers.host);
}

/**
 * The client address to hand Clerk. Uses the last `x-forwarded-for` hop, which is
 * the one the edge proxy appended. The first hop is whatever the client sent, so
 * forwarding it would let a caller choose the address Clerk sees — the same reason
 * `getClerkProxyHost` takes the last `x-forwarded-host` hop.
 */
export function getClerkClientIp(req: {
  headers: IncomingHttpHeaders;
  socket?: { remoteAddress?: string };
}): string {
  const forwarded = req.headers["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded.join(",") : forwarded;
  const hops = raw?.split(",").map((hop) => hop.trim()).filter(Boolean);
  return hops?.[hops.length - 1] || req.socket?.remoteAddress || "";
}

function hostFromUrl(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? normalizeHost(url.host) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Hosts Clerk may be told this proxy serves. Without an allowlist, a forged
 * `Host` / `x-forwarded-host` makes us send `Clerk-Proxy-Url` pointing at an
 * attacker domain alongside `Clerk-Secret-Key`.
 */
export function allowedClerkProxyHosts(
  env: NodeJS.ProcessEnv = process.env,
): Set<string> {
  const hosts = new Set<string>();
  for (const origin of (env.MENA_CORS_ORIGINS ?? "").split(",")) {
    const host = hostFromUrl(origin);
    if (host) hosts.add(host);
  }
  const mediaHost = hostFromUrl(env.MENA_PUBLIC_MEDIA_BASE_URL);
  if (mediaHost) hosts.add(mediaHost);
  for (const explicit of (env.MENA_CLERK_PROXY_HOSTS ?? "").split(",")) {
    const host = normalizeHost(explicit);
    if (host) hosts.add(host);
  }
  return hosts;
}

export function clerkProxyMiddleware(): RequestHandler {
  if (process.env.NODE_ENV !== "production") {
    return (_req, _res, next) => next();
  }

  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) {
    return (_req, _res, next) => next();
  }

  const allowedHosts = allowedClerkProxyHosts();
  if (allowedHosts.size === 0) {
    return (_req, res, _next) => {
      res.status(503).json({ error: "CLERK_PROXY_ALLOWED_HOSTS_MISSING" });
    };
  }
  const proxy = createProxyMiddleware({
    target: CLERK_FAPI,
    changeOrigin: true,
    selfHandleResponse: true,
    pathRewrite: (path: string) =>
      path.replace(new RegExp(`^${CLERK_PROXY_PATH}`), ""),
    on: {
      proxyReq: (proxyReq, req) => {
        const protocol = "https";
        const host = getClerkProxyHost(req) || "";
        proxyReq.setHeader(
          "Clerk-Proxy-Url",
          `${protocol}://${host}${CLERK_PROXY_PATH}`,
        );
        proxyReq.setHeader("Clerk-Secret-Key", secretKey);

        const clientIp = getClerkClientIp(req);
        if (clientIp) proxyReq.setHeader("X-Forwarded-For", clientIp);
      },
      proxyRes: (proxyRes, req, res) => {
        const headers = { ...proxyRes.headers };
        delete headers["transfer-encoding"];
        delete headers.connection;
        delete headers["keep-alive"];

        const status = proxyRes.statusCode ?? 502;
        if (status < 200 || status === 204) delete headers["content-length"];

        const bodyless =
          req.method === "HEAD" ||
          status < 200 ||
          status === 204 ||
          status === 304;
        if (headers["content-length"] !== undefined || bodyless) {
          res.writeHead(status, headers);
          proxyRes.on("error", () => res.destroy());
          proxyRes.pipe(res);
          return;
        }

        const chunks: Buffer[] = [];
        proxyRes.on("data", (chunk: Buffer) => chunks.push(chunk));
        proxyRes.on("end", () => {
          const body = Buffer.concat(chunks);
          headers["content-length"] = String(body.length);
          res.writeHead(status, headers);
          res.end(body);
        });
        proxyRes.on("error", () => {
          if (!res.headersSent) {
            res.writeHead(502, { "content-length": "0" });
          }
          res.end();
        });
      },
    },
  }) as RequestHandler;

  return (req, res, next) => {
    const host = getClerkProxyHost(req);
    if (!host || !allowedHosts.has(host)) {
      res.status(403).json({ error: "CLERK_PROXY_HOST_NOT_ALLOWED" });
      return;
    }
    proxy(req, res, next);
  };
}
