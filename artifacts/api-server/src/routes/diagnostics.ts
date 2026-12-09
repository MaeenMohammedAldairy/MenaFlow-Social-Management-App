import { Router, type IRouter, type Request, type Response } from "express";
import { logger } from "../lib/logger";
import { sanitizeClientErrorReport } from "../lib/client-error-sanitize.ts";
import { recordClientErrorReport } from "../lib/client-error-reports.ts";

const router: IRouter = Router();

/**
 * Intake for crash reports from the mobile app's error boundary.
 *
 * Unauthenticated by necessity: the crash screen renders before sign-in
 * completes, and a merchant staring at a broken app should never have to
 * authenticate to tell the operator about it. Writes are deduplicated to one
 * row per (code, UTC day) so spam produces one row per signature, not unbounded
 * storage; rate limiting lives in `app.ts` with the other endpoint limiters.
 *
 * Always answers 202 (once past validation) — the app treats reporting as
 * fire-and-forget and must never block or crash because telemetry failed.
 */
router.post(
  "/diagnostics/client-errors",
  async (req: Request, res: Response) => {
    const report = sanitizeClientErrorReport(req.body);
    if (!report) {
      res.status(400).json({
        error: "تقرير التعطل غير صالح.",
        code: "CLIENT_ERROR_REPORT_INVALID",
      });
      return;
    }

    // Even if the insert below fails (e.g. the migration has not been applied
    // yet), the report is visible in the server log — which is what the owner
    // console's alert history is built from in the meantime.
    logger.warn(
      {
        clientError: {
          code: report.code,
          name: report.name,
          platform: report.platform,
          appVersion: report.appVersion,
          buildNumber: report.buildNumber,
          message: report.message.slice(0, 200),
        },
      },
      "Client crash report received",
    );

    try {
      await recordClientErrorReport(report);
    } catch (error) {
      // Deliberately not a 5xx: the mobile treats reporting as best-effort
      // and a failing table must not look like an app outage to the client.
      logger.warn(
        { err: error, clientErrorCode: report.code },
        "Unable to persist the client crash report; it exists in the log only",
      );
    }

    res.status(202).json({ accepted: true });
  },
);

export default router;
