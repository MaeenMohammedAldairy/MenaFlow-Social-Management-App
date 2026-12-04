import { Router, type IRouter } from "express";
import { requireOwnerId } from "../lib/owner-access";
import {
  decideWhatsAppContentAssociation,
  undoWhatsAppContentAssociation,
  WhatsAppContentAssociationError,
} from "../lib/whatsapp-content-associations";
import { requireWorkspace, requestWorkspaceId, requestWorkspaceUserId } from "../lib/workspace-context";
import { logger } from "../lib/logger.ts";

const router: IRouter = Router();

router.post(
  "/social/whatsapp/content-associations",
  requireWorkspace,
  async (req, res) => {
    if (!requireOwnerId(req, res)) return;
    if (
      !req.body ||
      typeof req.body !== "object" ||
      Array.isArray(req.body)
    ) {
      res.status(400).json({ error: "بيانات قرار ارتباط الرسائل غير صالحة." });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const firstMessageId =
      typeof body?.firstMessageId === "string"
        ? body.firstMessageId.trim()
        : "";
    const secondMessageId =
      typeof body?.secondMessageId === "string"
        ? body.secondMessageId.trim()
        : "";
    const decision = body?.decision;
    if (
      !firstMessageId ||
      !secondMessageId ||
      firstMessageId === secondMessageId ||
      (decision !== "accepted" && decision !== "rejected")
    ) {
      res.status(400).json({ error: "بيانات قرار ارتباط الرسائل غير صالحة." });
      return;
    }

    try {
      const result = await decideWhatsAppContentAssociation({
        decidedBy: requestWorkspaceUserId(req),
        workspaceId: requestWorkspaceId(req),
        firstMessageId,
        secondMessageId,
        decision,
      });
      res.json(result);
    } catch (error) {
      if (error instanceof WhatsAppContentAssociationError) {
        const status = error.code === "MESSAGE_SCOPE_MISMATCH" ? 404 : 409;
        res.status(status).json({
          error:
            error.code === "GROUP_NOT_SELECTED"
              ? "لا يمكن ربط رسائل من مجموعة غير محددة."
              : error.code === "MESSAGE_NOT_AVAILABLE"
                ? "إحدى الرسالتين لم تعد متاحة."
                : error.code === "ASSOCIATION_DECISION_CONFLICT"
                  ? "يتعارض هذا القرار مع ارتباط أو رفض محفوظ سابقًا؛ راجع الروابط الحالية أولًا."
                  : error.code === "ASSOCIATION_BUNDLE_TOO_LARGE"
                    ? "تعذّر الربط: المجموعة الناتجة تتجاوز 50 رسالة. راجع الروابط الحالية قبل المحاولة."
                    : "الرسائل لا تنتمي إلى المجموعة ومساحة العمل نفسيهما.",
          code: error.code,
        });
        return;
      }
      logger.error(
        { error },
        "Failed to save WhatsApp content association decision",
      );
      res.status(500).json({ error: "تعذّر حفظ قرار ارتباط الرسائل." });
    }
  },
);

router.delete(
  "/social/whatsapp/content-associations",
  requireWorkspace,
  async (req, res) => {
    if (!requireOwnerId(req, res)) return;
    if (
      !req.body ||
      typeof req.body !== "object" ||
      Array.isArray(req.body)
    ) {
      res.status(400).json({ error: "بيانات إلغاء ارتباط الرسائل غير صالحة." });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const firstMessageId =
      typeof body.firstMessageId === "string"
        ? body.firstMessageId.trim()
        : "";
    const secondMessageId =
      typeof body.secondMessageId === "string"
        ? body.secondMessageId.trim()
        : "";
    if (!firstMessageId || !secondMessageId || firstMessageId === secondMessageId) {
      res.status(400).json({ error: "بيانات إلغاء ارتباط الرسائل غير صالحة." });
      return;
    }

    try {
      const result = await undoWhatsAppContentAssociation({
        decidedBy: requestWorkspaceUserId(req),
        workspaceId: requestWorkspaceId(req),
        firstMessageId,
        secondMessageId,
      });
      res.json(result);
    } catch (error) {
      if (error instanceof WhatsAppContentAssociationError) {
        const status =
          error.code === "MESSAGE_SCOPE_MISMATCH" ||
          error.code === "ASSOCIATION_DECISION_NOT_FOUND"
            ? 404
            : 409;
        res.status(status).json({
          error:
            error.code === "GROUP_NOT_SELECTED"
              ? "لا يمكن تعديل ارتباط رسائل من مجموعة غير محددة."
              : error.code === "ASSOCIATION_DECISION_NOT_FOUND"
                ? "لم يُعثر على ارتباط محفوظ بين الرسالتين."
                : error.code === "ASSOCIATION_BUNDLE_TOO_LARGE"
                  ? "تعذّر إلغاء الربط: المجموعة تتجاوز 50 رسالة. راجع الروابط الحالية أولًا."
                  : error.code === "ASSOCIATION_DECISION_CONFLICT"
                    ? "تغيّر الارتباط بالتزامن؛ حدّث القائمة وحاول مجددًا."
                    : "الرسائل لا تنتمي إلى المجموعة ومساحة العمل نفسيهما.",
          code: error.code,
        });
        return;
      }
      logger.error(
        { error },
        "Failed to undo WhatsApp content association",
      );
      res.status(500).json({ error: "تعذّر إلغاء ارتباط الرسائل." });
    }
  },
);

export default router;
