import { and, eq, isNull } from "drizzle-orm";
import { Router } from "express";
import {
  GetOnboardingStatusResponse,
  UpdateOnboardingProgressBody,
  UpdateOnboardingProgressResponse,
  hasEligibleSocialConnection,
  type EligibleSocialConnections,
} from "@workspace/api-zod";
import {
  db,
  menaMetaConnections,
  menaWhatsAppConnections,
} from "@workspace/db";
import { metaAuthorizationStatus } from "../lib/meta-oauth";
import {
  applyOnboardingAction,
  getWorkspaceOnboardingStatus,
  socialAccountsCompletedForWorkspace,
} from "../lib/onboarding-status";
import {
  EvolutionApiError,
  evolutionConnectionState,
} from "../lib/whatsapp-evolution";
import {
  requireWorkspace,
  requestWorkspaceId,
  requestWorkspaceUserId,
} from "../lib/workspace-context";
import { mayReactivateWhatsAppConnection } from "../lib/whatsapp-connection-reactivation.ts";
import { logger } from "../lib/logger.ts";

const router = Router();

router.get("/onboarding", requireWorkspace, async (req, res, next) => {
  try {
    res.json(
      await getWorkspaceOnboardingStatus(
        requestWorkspaceId(req),
        requestWorkspaceUserId(req),
      ),
    );
  } catch (error) {
    next(error);
  }
});

router.post(
  "/onboarding/progress",
  requireWorkspace,
  async (req, res, next) => {
    const input = UpdateOnboardingProgressBody.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: "إجراء التقدم غير صالح." });
      return;
    }
    const { action, expectedStep } = input.data;

    try {
      const workspaceId = requestWorkspaceId(req);
      const progress = await applyOnboardingAction({
        workspaceId,
        userId: requestWorkspaceUserId(req),
        action,
        expectedStep,
      });

      if (!progress) {
        res
          .status(409)
          .json({ error: "تعذر العثور على تقدم الجولة التعريفية." });
        return;
      }

      if (progress.changed) {
        // Aggregate funnel metrics without names, account identifiers or tokens.
        logger.info(
          {
            event: "onboarding_progress",
            action,
            step: progress.step,
            completed: progress.completed,
          },
          "Onboarding progress changed",
        );
      }
      res.json(
        UpdateOnboardingProgressResponse.parse({
          started: !progress.completed,
          currentStep: progress.step,
          completed: progress.completed,
          socialAccountsCompleted:
            await socialAccountsCompletedForWorkspace(workspaceId),
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  "/onboarding/social-accounts/complete",
  requireWorkspace,
  async (req, res, next) => {
    try {
      const workspaceId = requestWorkspaceId(req);
      const userId = requestWorkspaceUserId(req);
      const [metaConnection] = await db
        .select()
        .from(menaMetaConnections)
        .where(eq(menaMetaConnections.workspaceId, workspaceId))
        .limit(1);
      const now = new Date();
      const facebook = metaConnection
        ? {
            authorizationStatus: metaAuthorizationStatus(
              metaConnection,
              "facebook",
              now,
            ).authorizationStatus,
          }
        : null;
      const instagram =
        metaConnection?.instagramUserId && metaConnection.instagramUsername
          ? {
              authorizationStatus: metaAuthorizationStatus(
                metaConnection,
                "instagram",
                now,
              ).authorizationStatus,
            }
          : null;
      let eligibleConnections: EligibleSocialConnections = {
        facebook,
        instagram,
        whatsapp: null,
      };
      if (!hasEligibleSocialConnection(eligibleConnections)) {
        const [whatsappConnection] = await db
          .select()
          .from(menaWhatsAppConnections)
          .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
          .limit(1);
        if (whatsappConnection) {
          let whatsappState: string;
          // A session under this name counts only if it is still this
          // workspace's; the number may have been linked elsewhere since.
          const ownsSession =
            await mayReactivateWhatsAppConnection(whatsappConnection);
          try {
            whatsappState = ownsSession
              ? await evolutionConnectionState(whatsappConnection.instanceName)
              : "close";
          } catch (error) {
            if (
              error instanceof EvolutionApiError &&
              error.statusCode === 404
            ) {
              whatsappState = "missing";
            } else {
              logger.warn(
                {
                  workspaceId,
                  statusCode:
                    error instanceof EvolutionApiError
                      ? error.statusCode
                      : null,
                },
                "Unable to verify WhatsApp for onboarding completion",
              );
              res.status(503).json({
                error:
                  "تعذر التحقق من اتصال WhatsApp الآن. حاول مرة أخرى بعد استقرار الخدمة.",
              });
              return;
            }
          }
          if (
            whatsappState === "open" &&
            whatsappConnection.status !== "connected"
          ) {
            await db
              .update(menaWhatsAppConnections)
              .set({ status: "connected", connectedAt: now })
              .where(
                and(
                  eq(menaWhatsAppConnections.workspaceId, workspaceId),
                  // A disconnect that landed since the read wins.
                  eq(menaWhatsAppConnections.status, whatsappConnection.status),
                  isNull(menaWhatsAppConnections.unlinkedAt),
                ),
              );
          }
          eligibleConnections = {
            ...eligibleConnections,
            whatsapp: {
              connectionState:
                whatsappState === "open" ? "connected" : whatsappState,
            },
          };
        }
      }
      if (!hasEligibleSocialConnection(eligibleConnections)) {
        res.status(409).json({
          error:
            "اربط حساب Facebook أو Instagram بصلاحيات صالحة، أو حساب WhatsApp متصلًا، قبل إكمال الإعداد.",
        });
        return;
      }

      // The check above is what "complete" means now: the flag used to be stored
      // here, but it was only ever set and never reset, so the status is derived
      // from the live connections (`socialAccountsCompletedForWorkspace`) and the
      // column is gone.
      //
      // This used to fail with 409 unless a *completed* row already existed,
      // which made the endpoint unusable for exactly the merchant who needs it
      // most: one linked to a workspace this code never provisioned (so no
      // onboarding row — see the heal in `applyOnboardingAction`). The answer is
      // now the status itself: an unfinished funnel reads `completed: false`,
      // and the screen that called this shows the funnel instead of an error
      // naming a row the merchant cannot see, let alone create.
      const progress = await getWorkspaceOnboardingStatus(workspaceId, userId);

      res.json(
        GetOnboardingStatusResponse.parse({
          started: progress.started,
          currentStep: progress.currentStep,
          completed: progress.completed,
          socialAccountsCompleted: progress.socialAccountsCompleted,
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

export default router;
