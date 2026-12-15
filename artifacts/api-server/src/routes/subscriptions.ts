import { Router } from "express";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  db,
  menaOperatorAuditEvents,
  workspaceSubscriptionUsage,
  workspaceSubscriptions,
} from "@workspace/db";
import {
  requireWorkspace,
  requestWorkspaceContext,
  requestWorkspaceId,
} from "../lib/workspace-context";
import { ensureSubscription } from "../lib/entitlement-store";
import { entitlementsForRow } from "../lib/entitlements";
import { logger } from "../lib/logger";
import {
  computePlanChange,
  selfServicePaidPlansEnabled,
} from "../lib/plan-change";
import { getSubscriptionOverview } from "../lib/subscriptions";
import { recoverExtractionQuotaPause } from "../lib/whatsapp-extraction-quota-recovery.ts";

const router = Router();

router.get("/subscription", requireWorkspace, async (req, res, next) => {
  try {
    const context = requestWorkspaceContext(req);
    res.json({
      ...(await getSubscriptionOverview(requestWorkspaceId(req))),
      // The settings screen hides the plan-switch affordance from members;
      // this route enforces it again below, so the flag is presentation only.
      canManagePlan: context?.role === "owner",
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Self-service plan switch — the merchant-facing half of what
 * `POST /owner/workspaces/:id/subscription` is for the operator. Rules live in
 * `lib/plan-change.ts`; this handler only locks the row, applies them, and
 * appends the audit row in the same transaction, so a switch without a trace
 * is not possible through the API either.
 */
router.post("/subscription/plan", requireWorkspace, async (req, res, next) => {
  try {
    const context = requestWorkspaceContext(req);
    if (!context) {
      res.status(500).json({ error: "تعذر تحديد مساحة العمل." });
      return;
    }
    if (context.role !== "owner") {
      res.status(403).json({
        error: "يقتصر تغيير الخطة على مالك مساحة العمل.",
        code: "PLAN_CHANGE_FORBIDDEN",
      });
      return;
    }
    const workspaceId = context.workspaceId;
    // Fresh workspaces get their trialing row on first use; make sure it
    // exists so the locked read below cannot miss it.
    await ensureSubscription(workspaceId);
    const now = new Date();

    const outcome = await db.transaction(async (transaction) => {
      const [row] = await transaction
        .select()
        .from(workspaceSubscriptions)
        .where(eq(workspaceSubscriptions.workspaceId, workspaceId))
        .for("update")
        .limit(1);
      if (!row) return { kind: "missing" as const };

      const entitlements = entitlementsForRow(row, now);
      const [usage] = await transaction
        .select()
        .from(workspaceSubscriptionUsage)
        .where(
          and(
            eq(workspaceSubscriptionUsage.workspaceId, workspaceId),
            eq(workspaceSubscriptionUsage.periodKey, entitlements.periodKey),
          ),
        )
        .limit(1);

      const change = computePlanChange({
        row,
        targetPlanId: req.body?.planId,
        usage: {
          postsCreated: usage?.postsCreated ?? 0,
          aiGenerations: usage?.aiGenerations ?? 0,
        },
        now,
        allowSelfServicePaid: selfServicePaidPlansEnabled(),
      });
      if (!change.ok) return { kind: "rejected" as const, change };

      const [after] = await transaction
        .update(workspaceSubscriptions)
        .set({ ...change.patch, updatedAt: now })
        .where(eq(workspaceSubscriptions.workspaceId, workspaceId))
        .returning();

      await recoverExtractionQuotaPause(transaction, workspaceId, after, now);

      await transaction.insert(menaOperatorAuditEvents).values({
        // Random suffix: two switches in the same millisecond would collide on
        // the primary key and turn a retry into a 500.
        id: `audit:${workspaceId}:${randomUUID()}`,
        actor: `workspace:${context.userId}`,
        action: "plan.self_change",
        workspaceId,
        before: row,
        after,
        reference: null,
        createdAt: now,
      });
      return {
        kind: "ok" as const,
        planId: change.patch.planId,
        usageExceedsNewLimit: change.usageExceedsNewLimit,
      };
    });

    if (outcome.kind === "missing") {
      res.status(404).json({ error: "الاشتراك غير موجود." });
      return;
    }
    if (outcome.kind === "rejected") {
      // 402 for the one refusal that is about money: the plan exists and is
      // not current, but this deployment collects no payment for it.
      const status =
        outcome.change.code === "PLAN_UNKNOWN"
          ? 422
          : outcome.change.code === "PLAN_PAID_REQUIRES_PAYMENT"
            ? 402
            : 409;
      res.status(status).json({
        error:
          outcome.change.code === "PLAN_UNKNOWN"
            ? "الخطة غير معروفة."
            : outcome.change.code === "PLAN_PAID_REQUIRES_PAYMENT"
              ? "هذه الخطة تتطلب دفعة."
              : "هذه هي خطتك الحالية.",
        code: outcome.change.code,
      });
      return;
    }
    logger.info(
      {
        event: "subscription.plan_self_changed",
        workspaceId,
        userId: context.userId,
        planId: outcome.planId,
      },
      "Workspace owner switched their own plan",
    );
    res.json({
      ok: true,
      planId: outcome.planId,
      usageExceedsNewLimit: outcome.usageExceedsNewLimit,
    });
  } catch (error) {
    next(error);
  }
});

export default router;
