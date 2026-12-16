import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import express, { type Express } from "express";
import { pool } from "@workspace/db";
import {
  isTransientDatabaseUnavailableError,
  PostgresRateLimitStore,
  resolveRateLimitStoreMode,
} from "./lib/postgres-rate-limit-store";
import cors from "cors";
import compression from "compression";
import helmet from "helmet";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import pinoHttp from "pino-http";
import { clerkMiddleware } from "@clerk/express";
import router from "./routes";
import healthRouter from "./routes/health";
import workerTickRouter from "./routes/worker-tick";
import legalPagesRouter from "./routes/legal-pages";
import { logger } from "./lib/logger";
import { processSchemaGate } from "./lib/schema-readiness";
import { apiNotFoundHandler } from "./lib/api-not-found";
import { resolveTrustProxy } from "./lib/trust-proxy";
import {
  assertProductionConfiguration,
  isLocalAuthDisabled,
  requestOwnerId,
} from "./lib/owner-access";
import {
  allowedClerkProxyHosts,
  CLERK_PROXY_PATH,
  clerkProxyMiddleware,
  resolveClerkPublishableKey,
} from "./middlewares/clerkProxyMiddleware";

assertProductionConfiguration();

const app: Express = express();

// Production always sits behind a proxy (Render/Vercel); without this, req.ip
// is the proxy's address and every IP-keyed rate limiter pools all
// unauthenticated traffic into one bucket. Bounded to a hop count, never
// `true`, so a client cannot invent its own apparent address. See
// lib/trust-proxy.ts — the decision is env-overridable via MENA_TRUST_PROXY.
app.set("trust proxy", resolveTrustProxy());

const requestIpKey = (req: express.Request): string => {
  const ip = req.ip ?? req.socket.remoteAddress;
  return ip ? ipKeyGenerator(ip) : "unknown";
};
const rateLimitKey = (req: express.Request): string => {
  const userId = requestOwnerId(req);
  return userId ? `user:${userId}` : requestIpKey(req);
};
// Production uses a shared store by default. Development and tests can use the
// in-memory store; an explicit setting also permits testing PostgreSQL locally.
const rateStoreMode = resolveRateLimitStoreMode();
const rateStore = (name: string) =>
  rateStoreMode === "postgres"
    ? new PostgresRateLimitStore(pool, name)
    : undefined;

const clerkAuthRateLimit = rateLimit({
  store: rateStore("clerk-auth"),
  windowMs: 15 * 60_000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: requestIpKey,
  handler: (_req, res) => {
    res.status(429).json({
      error: "محاولات المصادقة كثيرة جدًا. انتظر قليلًا ثم حاول مجددًا.",
      code: "AUTH_RATE_LIMITED",
    });
  },
});
const evolutionWebhookRateLimit = rateLimit({
  store: rateStore("evolution-webhook"),
  windowMs: 60_000,
  limit: 1_200,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: requestIpKey,
  handler: (_req, res) => {
    res.status(429).json({
      error: "تجاوز ويبهوك واتساب الحد المؤقت للطلبات. أعد المحاولة لاحقًا.",
      code: "EVOLUTION_WEBHOOK_RATE_LIMITED",
    });
  },
});
// In-memory store so an unauthenticated flood of invalid-signature requests
// drops in RAM without adding write pressure to PostgreSQL.
const metaWebhookRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 1_200,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: requestIpKey,
  handler: (_req, res) => {
    res.status(429).json({
      error: "تجاوز ويبهوك ميتا الحد المؤقت للطلبات. أعد المحاولة لاحقًا.",
      code: "META_WEBHOOK_RATE_LIMITED",
    });
  },
});
const workerTickRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: requestIpKey,
  handler: (_req, res) => {
    res.status(429).json({
      error: "طلبات كثيرة على مسار تشغيل العمال. انتظر دقيقة ثم أعد المحاولة.",
      code: "WORKER_TICK_RATE_LIMITED",
    });
  },
});
// In-memory store on purpose: during a PostgreSQL outage the owner console
// (/api/owner/alerts, /api/owner/workers) must remain reachable instead of
// failing closed with 503 inside the rate-limit store.
const ownerConsoleRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: requestIpKey,
  handler: (_req, res) => {
    res.status(429).json({
      error: "طلبات كثيرة على لوحة المالك. انتظر دقيقة ثم أعد المحاولة.",
      code: "OWNER_CONSOLE_RATE_LIMITED",
    });
  },
});
const workspaceExportRateLimit = rateLimit({
  store: rateStore("workspace-export"),
  windowMs: 60 * 60_000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey,
  handler: (_req, res) => {
    res.status(429).json({
      error: "تصدير البيانات محدود بخمس مرات في الساعة. حاول لاحقًا.",
      code: "WORKSPACE_EXPORT_RATE_LIMITED",
    });
  },
});
const productMediaUploadRateLimit = rateLimit({
  store: rateStore("product-media-upload"),
  windowMs: 60_000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey,
  handler: (_req, res) => {
    res.status(429).json({
      error: "رفعت الكثير من صور المنتجات خلال وقت قصير. انتظر قليلًا.",
      code: "PRODUCT_MEDIA_UPLOAD_RATE_LIMITED",
    });
  },
});
const apiRateLimit = rateLimit({
  store: rateStore("api"),
  windowMs: 60_000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey,
  skip: (req) =>
    req.path === "/owner" ||
    req.path.startsWith("/owner/") ||
    [
      "/healthz",
      "/readyz",
      "/social/meta/webhook",
      "/social/whatsapp/webhook",
    ].includes(req.path),
  handler: (_req, res) => {
    res.status(429).json({
      error: "أرسلت طلبات كثيرة خلال وقت قصير. حاول لاحقًا.",
      code: "RATE_LIMITED",
    });
  },
});
// Crash reports from the mobile error boundary are unauthenticated (a crash
// can happen before sign-in), so they key off IP rather than user. The
// payload is small and deduplicated server-side per (code, day).
const clientDiagnosticsRateLimit = rateLimit({
  store: rateStore("client-diagnostics"),
  windowMs: 60_000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: requestIpKey,
  handler: (_req, res) => {
    res.status(429).json({
      error: "تقارير أعطال كثيرة خلال وقت قصير. حاول لاحقًا.",
      code: "CLIENT_DIAGNOSTICS_RATE_LIMITED",
    });
  },
});
const aiContentRateLimit = rateLimit({
  store: rateStore("ai-content"),
  windowMs: 60_000,
  limit: 8,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey,
  handler: (_req, res) => {
    res.status(429).json({
      error: "وصلت إلى حد التوليد المؤقت. حاول بعد دقيقة.",
      code: "AI_RATE_LIMITED",
    });
  },
});
const configuredCorsOrigins = new Set(
  (process.env.MENA_CORS_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);

app.use(helmet());
app.use(
  compression({
    // Never buffer or compress Server-Sent Events (/api/posts/events): flush
    // frames immediately as emitted by the route handler.
    filter(req, res) {
      if (req.headers["x-no-compression"]) return false;
      const accept = req.headers.accept ?? "";
      if (accept.includes("text/event-stream")) return false;
      const contentType = String(res.getHeader("Content-Type") ?? "");
      if (contentType.includes("text/event-stream")) return false;
      const reqPath = (req.originalUrl ?? req.url ?? "").split("?")[0];
      if (reqPath === "/api/posts/events" || reqPath === "/posts/events") {
        return false;
      }
      return compression.filter(req, res);
    },
  }),
);
app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
if (!isLocalAuthDisabled()) {
  app.use(CLERK_PROXY_PATH, clerkAuthRateLimit);
  app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
}
app.use(
  cors({
    credentials: true,
    origin(origin, callback) {
      if (
        !origin ||
        process.env.NODE_ENV !== "production" ||
        configuredCorsOrigins.has(origin)
      ) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
  }),
);
app.use("/api", healthRouter);
/**
 * The scheduler's door. Mounted with the probes, deliberately *before* the
 * session middleware: a cron sends no Clerk session, and `MENA_WORKER_TICK_SECRET`
 * is the credential (`lib/worker-tick-policy.ts`). Without this route the queues
 * only move while a warm instance keeps its `setInterval` alive — which is how
 * media rows and extraction jobs sat past their own `next_run_at` on 2026-11-27.
 */
app.use("/api/internal/worker-tick", workerTickRateLimit);
app.use("/api/internal/worker-diagnostics", workerTickRateLimit);
app.use("/api", workerTickRouter);
/**
 * Legal pages, mounted before the session middleware for a reason that is not
 * cosmetic: a Meta reviewer, an app-store reviewer, or a shopper must be able to
 * open the privacy policy without an account. Behind `clerkMiddleware` they
 * returned 500 when Clerk keys were absent and demanded a session when they were
 * present — the one page that has to be public was the least reachable. The text
 * is a build-time constant; nothing here reads a workspace.
 */
app.use("/api", legalPagesRouter);

/**
 * Owner console: an internal dashboard (read-only UI; the API also exposes one
 * audited manual plan activation endpoint), built from `artifacts/owner-console`
 * and served before `clerkMiddleware` so static assets skip session handling.
 * Every `/api/owner/*` route still enforces owner credentials in `routes/owner.ts`.
 */
const ownerConsoleDir =
  process.env.MENA_OWNER_CONSOLE_DIST?.trim() ||
  fileURLToPath(new URL("../../owner-console/dist", import.meta.url));
const ownerConsoleIndex = `${ownerConsoleDir}/index.html`;
const ownerConsoleAvailable = existsSync(ownerConsoleIndex);

if (ownerConsoleAvailable) {
  app.use(
    "/owner",
    express.static(ownerConsoleDir, {
      index: false,
      maxAge: "1h",
      setHeaders(res, filePath) {
        res.setHeader("X-Robots-Tag", "noindex, nofollow");
        res.setHeader("Referrer-Policy", "no-referrer");
        if (filePath.endsWith("index.html")) {
          res.setHeader("Cache-Control", "no-store");
        }
      },
    }),
  );
  app.get(/^\/owner(?:\/.*)?$/, (req, res) => {
    const lastSegment = req.path.split("/").pop() ?? "";
    if (lastSegment.includes(".") && !lastSegment.endsWith(".html")) {
      // A missing asset must not be answered with the SPA shell.
      res.status(404).type("text/plain").send("Not found");
      return;
    }
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(ownerConsoleIndex);
  });
} else {
  app.get(/^\/owner(?:\/.*)?$/, (_req, res) => {
    res
      .status(503)
      .type("text/plain")
      .send(
        "Owner console is not built. Run `pnpm --filter @workspace/owner-console run build` and restart the API.",
      );
  });
}

if (!isLocalAuthDisabled()) {
  const allowedClerkHosts = allowedClerkProxyHosts();
  app.use(
    clerkMiddleware((req) => ({
      publishableKey: resolveClerkPublishableKey(
        req,
        process.env.CLERK_PUBLISHABLE_KEY ??
          process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
        process.env,
        allowedClerkHosts,
      ),
    })),
  );
}
app.use("/api/social/meta/webhook", metaWebhookRateLimit);
app.use("/api/social/whatsapp/webhook", evolutionWebhookRateLimit);
app.use("/api", apiRateLimit);
app.use("/api/diagnostics/client-errors", clientDiagnosticsRateLimit);
app.use("/api/ai/content", aiContentRateLimit);
app.use("/api/workspaces/current/export", workspaceExportRateLimit);
app.use("/api/social/products/media", (req, res, next) => {
  if (req.method === "POST") {
    productMediaUploadRateLimit(req, res, next);
    return;
  }
  next();
});
app.use(
  "/api/social/meta/webhook",
  express.raw({ type: "application/json", limit: "1mb" }),
);
app.use("/api/social/whatsapp/webhook", express.json({ limit: "1mb" }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api/owner", ownerConsoleRateLimit);
app.use("/api", router);

// Unknown API paths answer JSON with a code, like every other error, instead of
// Express's HTML 404 — the mobile error mapper has something to parse and a
// typo in a client path no longer reads as an outage. Mounted after the router
// and scoped to /api so the owner console keeps its own asset 404.
app.use("/api", apiNotFoundHandler);

app.use(
  (
    error: unknown,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    if (res.headersSent) {
      next(error);
      return;
    }

    const requestId = (req as express.Request & { id?: string | number }).id;
    const errorDetails =
      error && typeof error === "object"
        ? (error as { status?: unknown; statusCode?: unknown; type?: unknown })
        : null;
    if (
      errorDetails?.status === 413 ||
      errorDetails?.statusCode === 413 ||
      errorDetails?.type === "entity.too.large"
    ) {
      logger.warn(
        { requestId, method: req.method, path: req.path },
        "Request payload exceeded the configured size limit",
      );
      if (req.path === "/api/social/whatsapp/webhook") {
        res.status(413).json({
          ok: false,
          error: "Webhook payload exceeds the configured size limit.",
          code: "WHATSAPP_WEBHOOK_PAYLOAD_TOO_LARGE",
        });
        return;
      }
      res.status(413).json({
        error: "حجم البيانات المرسلة أكبر من الحد المسموح.",
        code: "PAYLOAD_TOO_LARGE",
        ...(requestId !== undefined ? { requestId: String(requestId) } : {}),
      });
      return;
    }

    if (
      errorDetails?.type === "entity.parse.failed" ||
      (error instanceof SyntaxError &&
        (errorDetails?.status === 400 || errorDetails?.statusCode === 400))
    ) {
      logger.warn(
        { requestId, method: req.method, path: req.path },
        "Malformed JSON request body",
      );
      res.status(400).json({
        error: "تنسيق البيانات المرسلة غير صالح.",
        code: "INVALID_JSON",
        ...(requestId !== undefined ? { requestId: String(requestId) } : {}),
      });
      return;
    }

    if (processSchemaGate.noteError(error)) {
      // Unapplied migration, not an application bug: trigger the single
      // rate-limited SCHEMA_BEHIND_MIGRATIONS log naming the missing columns
      // instead of dumping one stack trace per request.
      void processSchemaGate.shouldRun();
      res.status(503).json({
        error: "يجري تحديث قاعدة البيانات حاليًا. حاول مرة أخرى بعد قليل.",
        code: "SCHEMA_BEHIND_MIGRATIONS",
        ...(requestId !== undefined ? { requestId: String(requestId) } : {}),
      });
      return;
    }

    if (isTransientDatabaseUnavailableError(error)) {
      logger.warn(
        { err: error, requestId, method: req.method, path: req.path },
        "Database unavailable during API request",
      );
      res.status(503).json({
        error: "الخدمة غير متاحة مؤقتًا. حاول مرة أخرى بعد قليل.",
        code: "SERVICE_UNAVAILABLE",
        ...(requestId !== undefined ? { requestId: String(requestId) } : {}),
      });
      return;
    }

    logger.error(
      { err: error, requestId, method: req.method, path: req.path },
      "Unhandled API request error",
    );
    res.status(500).json({
      error: "حدث خطأ غير متوقع. حاول مرة أخرى لاحقًا.",
      code: "INTERNAL_SERVER_ERROR",
      ...(requestId !== undefined ? { requestId: String(requestId) } : {}),
    });
  },
);

export default app;
