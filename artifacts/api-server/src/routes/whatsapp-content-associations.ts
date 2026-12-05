import { Router, type IRouter, type Response } from "express";
import { requireProductWriter } from "../lib/product-intake-service";
import {
  decideWhatsAppContentAssociation,
  decideWhatsAppContentAssociationsBatch,
  resetWhatsAppContentAssociation,
  undoWhatsAppContentAssociation,
  WHATSAPP_ASSOCIATION_BATCH_LIMIT,
  WhatsAppContentAssociationError,
  type WhatsAppAssociationBatchItem,
  type WhatsAppContentAssociationErrorCode,
} from "../lib/whatsapp-content-associations";
import { requireWorkspace, requestWorkspaceId, requestWorkspaceUserId } from "../lib/workspace-context";
import { logger } from "../lib/logger.ts";

const router: IRouter = Router();

const ERROR_MESSAGES: Record<WhatsAppContentAssociationErrorCode, string> = {
  GROUP_NOT_SELECTED: "لا يمكن تعديل ارتباط رسائل من مجموعة غير محددة.",
  MESSAGE_NOT_AVAILABLE: "إحدى الرسالتين لم تعد متاحة.",
  ASSOCIATION_DECISION_CONFLICT:
    "يتعارض هذا القرار مع استبعاد محفوظ بين المجموعتين؛ يمكنك إعادة تعيين الاستبعاد أولاً ثم المحاولة.",
  ASSOCIATION_DECISION_NOT_FOUND: "لم يُعثر على ارتباط محفوظ بين الرسالتين.",
  ASSOCIATION_BUNDLE_TOO_LARGE:
    "تعذّر الربط: المجموعة الناتجة مع صور الألبوم تتجاوز 50 رسالة.",
  CROSS_SENDER_AUTO_LINK_FORBIDDEN:
    "لا يمكن الربط التلقائي بين رسائل من مُرسلَين مختلفين.",
  MESSAGE_SCOPE_MISMATCH: "الرسائل لا تنتمي إلى المجموعة ومساحة العمل نفسيهما.",
};

function associationErrorStatus(code: WhatsAppContentAssociationErrorCode, isDelete: boolean): number {
  if (code === "MESSAGE_SCOPE_MISMATCH") return 404;
  if (isDelete && code === "ASSOCIATION_DECISION_NOT_FOUND") return 404;
  if (code === "MESSAGE_NOT_AVAILABLE") return 409;
  return 409;
}

function sendAssociationError(
  res: Response,
  error: unknown,
  context: { isDelete: boolean; message: string; logMessage: string },
): void {
  if (error instanceof WhatsAppContentAssociationError) {
    res.status(associationErrorStatus(error.code, context.isDelete)).json({
      error: ERROR_MESSAGES[error.code],
      code: error.code,
    });
    return;
  }
  logger.error({ error }, context.logMessage);
  res.status(500).json({ error: context.message });
}

function readPair(body: Record<string, unknown>): { firstMessageId: string; secondMessageId: string } | null {
  const firstMessageId = typeof body.firstMessageId === "string" ? body.firstMessageId.trim() : "";
  const secondMessageId = typeof body.secondMessageId === "string" ? body.secondMessageId.trim() : "";
  if (!firstMessageId || !secondMessageId || firstMessageId === secondMessageId) return null;
  return { firstMessageId, secondMessageId };
}

const SINGLE_DECISIONS = new Set(["accepted", "rejected", "dismissed", "reset"]);

router.post(
  "/social/whatsapp/content-associations",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      res.status(400).json({ error: "بيانات قرار ارتباط الرسائل غير صالحة." });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const pair = readPair(body);
    const decision = body.decision;
    if (!pair || typeof decision !== "string" || !SINGLE_DECISIONS.has(decision)) {
      res.status(400).json({ error: "بيانات قرار ارتباط الرسائل غير صالحة." });
      return;
    }

    try {
      const actor = {
        decidedBy: requestWorkspaceUserId(req),
        workspaceId: requestWorkspaceId(req),
        ...pair,
      };
      if (decision === "reset") {
        const result = await resetWhatsAppContentAssociation(actor);
        res.json({ decision: "undecided" as const, contentBundleId: null, ...result });
        return;
      }
      const result = await decideWhatsAppContentAssociation({
        ...actor,
        decision: decision as "accepted" | "rejected" | "dismissed",
      });
      res.json(result);
    } catch (error) {
      sendAssociationError(res, error, {
        isDelete: false,
        message: "تعذّر حفظ قرار ارتباط الرسائل.",
        logMessage: "Failed to save WhatsApp content association decision",
      });
    }
  },
);

router.post(
  "/social/whatsapp/content-associations/batch",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      res.status(400).json({ error: "بيانات القرارات غير صالحة." });
      return;
    }
    const raw = (req.body as Record<string, unknown>).decisions;
    if (
      !Array.isArray(raw) ||
      raw.length === 0 ||
      raw.length > WHATSAPP_ASSOCIATION_BATCH_LIMIT
    ) {
      res.status(400).json({
        error: `أرسل بين 1 و ${WHATSAPP_ASSOCIATION_BATCH_LIMIT} قراراً في الدفعة.`,
        code: "INVALID_BATCH_SIZE",
      });
      return;
    }
    const decisions: WhatsAppAssociationBatchItem[] = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        res.status(400).json({ error: "أحد قرارات الدفعة غير صالح.", code: "INVALID_BATCH_ITEM" });
        return;
      }
      const record = entry as Record<string, unknown>;
      const pair = readPair(record);
      if (
        !pair ||
        typeof record.decision !== "string" ||
        !SINGLE_DECISIONS.has(record.decision)
      ) {
        res.status(400).json({ error: "أحد قرارات الدفعة غير صالح.", code: "INVALID_BATCH_ITEM" });
        return;
      }
      decisions.push({ ...pair, decision: record.decision as WhatsAppAssociationBatchItem["decision"] });
    }

    try {
      const results = await decideWhatsAppContentAssociationsBatch({
        decidedBy: requestWorkspaceUserId(req),
        workspaceId: requestWorkspaceId(req),
        decisions,
      });
      res.json({ results, applied: results.filter((item) => item.ok).length });
    } catch (error) {
      sendAssociationError(res, error, {
        isDelete: false,
        message: "تعذّر حفظ دفعة قرارات الارتباط.",
        logMessage: "Failed to save WhatsApp content association batch",
      });
    }
  },
);

router.delete(
  "/social/whatsapp/content-associations",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      res.status(400).json({ error: "بيانات إلغاء ارتباط الرسائل غير صالحة." });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const pair = readPair(body);
    if (!pair) {
      res.status(400).json({ error: "بيانات إلغاء ارتباط الرسائل غير صالحة." });
      return;
    }
    const mode = body.mode === "reset" ? "reset" : "auto";

    try {
      const actor = {
        decidedBy: requestWorkspaceUserId(req),
        workspaceId: requestWorkspaceId(req),
        ...pair,
      };
      if (mode === "reset") {
        const result = await resetWhatsAppContentAssociation(actor);
        res.json({ undone: result.reset, groupMembershipChanged: result.groupMembershipChanged });
        return;
      }
      const result = await undoWhatsAppContentAssociation(actor);
      res.json(result);
    } catch (error) {
      sendAssociationError(res, error, {
        isDelete: true,
        message: "تعذّر إلغاء ارتباط الرسائل.",
        logMessage: "Failed to undo WhatsApp content association",
      });
    }
  },
);

export default router;
