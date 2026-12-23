import { Router, type IRouter } from "express";
import { and, eq, or } from "drizzle-orm";
import { db, menaWhatsAppConnections, menaWhatsAppGroupSelections } from "@workspace/db";
import { requireProductWriter } from "../lib/product-intake-service";
import { mediaRequestOrigin } from "./product-route-helpers";
import { requireWorkspace, requestWorkspaceId, requestWorkspaceUserId } from "../lib/workspace-context";
import {
  LINK_REVIEW_PAGE_MAX,
  listWhatsAppLinkReviews,
} from "../lib/whatsapp-link-review-queries.ts";
import {
  type BundleUpdate,
  setWhatsAppBundleMemberOverrides,
  WhatsAppBundleOverrideError,
} from "../lib/whatsapp-bundle-member-overrides.ts";
import {
  listWhatsAppGroupSenders,
  updateWhatsAppSenderPolicy,
} from "../lib/whatsapp-sender-registry.ts";
import { GROUP_REOPEN_MEMBER_LIMIT } from "../lib/whatsapp-product-group-reopen.ts";
import { logger } from "../lib/logger.ts";
import {
  listWhatsAppDeadLetterDeliveries,
  replayWhatsAppDeadLetterDeliveries,
} from "../lib/whatsapp-webhook-inbox.ts";
import { parseDeadLetterReplayInput } from "../lib/whatsapp-webhook-inbox-policy.ts";

async function resolveGroupConnection(input: {
  workspaceId: string;
  groupId: string;
  instanceName?: string;
}): Promise<
  | { connection: { instanceName: string; ownerId: string } }
  | { error: "NOT_FOUND" | "INSTANCE_REQUIRED" }
> {
  const conditions = [
    eq(menaWhatsAppGroupSelections.workspaceId, input.workspaceId),
    eq(menaWhatsAppGroupSelections.groupId, input.groupId),
    ...(input.instanceName
      ? [eq(menaWhatsAppGroupSelections.instanceName, input.instanceName)]
      : []),
  ];
  const selections = await db
    .selectDistinct({ instanceName: menaWhatsAppGroupSelections.instanceName })
    .from(menaWhatsAppGroupSelections)
    .where(and(...conditions));
  if (selections.length > 1) return { error: "INSTANCE_REQUIRED" };
  const instanceFilter = input.instanceName ?? selections[0]?.instanceName;
  const connections = await db
    .select({
      instanceName: menaWhatsAppConnections.instanceName,
      ownerId: menaWhatsAppConnections.ownerId,
    })
    .from(menaWhatsAppConnections)
    .where(
      and(
        eq(menaWhatsAppConnections.workspaceId, input.workspaceId),
        ...(instanceFilter
          ? [eq(menaWhatsAppConnections.instanceName, instanceFilter)]
          : []),
      ),
    );
  if (connections.length > 1) return { error: "INSTANCE_REQUIRED" };
  if (!connections[0]) return { error: "NOT_FOUND" };
  return { connection: connections[0] };
}

const router: IRouter = Router();

const LINK_STATUSES = new Set(["pending", "accepted", "dismissed", "superseded"]);
const LINK_AUTOMATION_MODES = new Set(["auto", "suggest", "manual"]);
const SENDER_ROLES = new Set(["supplier", "buyer", "unknown"]);
const SENDER_TRUSTS = new Set(["trusted", "normal", "muted"]);

/**
 * Dumb paginated read over persisted link candidates. Candidate generation
 * happens on the queue pass — never on page load.
 */
router.get(
  "/social/whatsapp/link-reviews",
  requireWorkspace,
  async (req, res) => {
    const workspaceId = requestWorkspaceId(req);
    const rawStatus = typeof req.query.status === "string" ? req.query.status : "pending";
    if (!LINK_STATUSES.has(rawStatus)) {
      res.status(400).json({ error: "حالة مراجعة الربط غير صالحة." });
      return;
    }
    const rawLimit = typeof req.query.limit === "string" ? Number(req.query.limit) : 25;
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > LINK_REVIEW_PAGE_MAX) {
      res.status(400).json({ error: `الحد الأقصى لعدد العناصر في الصفحة هو ${LINK_REVIEW_PAGE_MAX}.` });
      return;
    }
    const groupId = typeof req.query.groupId === "string" && req.query.groupId.trim()
      ? req.query.groupId.trim()
      : undefined;
    const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;

    try {
      const result = await listWhatsAppLinkReviews({
        workspaceId,
        status: rawStatus as "pending" | "accepted" | "dismissed" | "superseded",
        groupId,
        limit: rawLimit,
        cursor,
        requestOrigin: mediaRequestOrigin(req),
      });
      res.json(result);
    } catch (error) {
      logger.error({ error }, "Failed to list WhatsApp link reviews");
      res.status(500).json({ error: "تعذّر تحميل قائمة مراجعة الربط." });
    }
  },
);

/** Split or re-include individual photos of an accepted bundle (A7). */
router.patch(
  "/social/whatsapp/bundles/:bundleId/members",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      res.status(400).json({ error: "بيانات صور الحزمة غير صالحة." });
      return;
    }
    const bundleId = typeof req.params.bundleId === "string" ? req.params.bundleId.trim() : "";
    const rawUpdates = (req.body as Record<string, unknown>).updates;
    if (!bundleId || !Array.isArray(rawUpdates) || rawUpdates.length < 1 || rawUpdates.length > GROUP_REOPEN_MEMBER_LIMIT) {
      res.status(400).json({ error: "بيانات صور الحزمة غير صالحة." });
      return;
    }
    const destination = req.body.moveToBundleId;
    if (destination !== undefined && (typeof destination !== "string" || !destination.trim())) {
      res.status(400).json({error:"اختر حزمة صالحة للنقل."});
      return;
    }
    const updates: BundleUpdate[] = [];
    for (const item of rawUpdates) {
      if (
        !item || typeof item !== "object" ||
        typeof (item as Record<string, unknown>).messageId !== "string" ||
        typeof (item as Record<string, unknown>).included !== "boolean"
      ) {
        res.status(400).json({ error: "بيانات صور الحزمة غير صالحة." });
        return;
      }
      // Trim before accepting: a blank id used to pass validation, reach the
      // service as `""`, and fail there as «no such message in this bundle» —
      // a 404 that sent the merchant looking for a photo instead of at the
      // client bug that sent an empty name.
      const messageId = (item as { messageId: string }).messageId.trim();
      const {coverMediaId, primaryAd} = item;
      if (!messageId || (coverMediaId !== undefined && (typeof coverMediaId !== "string" || !coverMediaId.trim())) ||
          (primaryAd !== undefined && primaryAd !== true)) {
        res.status(400).json({ error: "بيانات صور الحزمة غير صالحة." });
        return;
      }
      updates.push({
        messageId,
        included: (item as { included: boolean }).included,
        ...(coverMediaId ? {coverMediaId:coverMediaId.trim()} : {}),
        ...(primaryAd ? {primaryAd:true} : {}),
      });
    }

    try {
      const result = await setWhatsAppBundleMemberOverrides({
        workspaceId: requestWorkspaceId(req),
        decidedBy: requestWorkspaceUserId(req),
        bundleId,
        ...(destination ? {moveToBundleId:destination.trim()} : {}),
        updates,
      });
      res.json(result);
    } catch (error) {
      if (error instanceof WhatsAppBundleOverrideError) {
        // One Arabic sentence per refusal rule, each naming the fix. The
        // machine-readable `code` rides along so the mobile editor can map
        // it to its own copy; INVALID_CHOICE is the stale-state fallback.
        const refusals: Record<string, { status: number; message: string }> = {
          BUNDLE_NOT_FOUND: { status: 404, message: "لم يُعثر على حزمة الرسائل." },
          MESSAGE_NOT_IN_BUNDLE: { status: 404, message: "إحدى الصور لا تنتمي إلى هذه الحزمة." },
          BUNDLE_TOO_LARGE: { status: 409, message: "تتجاوز الحزمة الحد الأقصى للرسائل." },
          INVALID_CHOICE: { status: 409, message: "تغيّرت الحزمة منذ فتحتها. حدّث الرسائل ثم أعد المحاولة." },
          MOVE_TARGET_NOT_FOUND: { status: 404, message: "لم تُعثر على الحزمة المصدر أو الوجهة. حدّث الرسائل ثم أعد المحاولة." },
          MOVE_SENDER_MISMATCH: { status: 409, message: "النقل متاح فقط بين رسائل من المرسل نفسه." },
          MOVE_BLOCKED_BY_REJECTION: { status: 409, message: "رفضتَ سابقًا ربط هذه الرسائل بالحزمة الوجهة، فلا يمكن نقلها إليها." },
          MOVE_WITH_TEXT_NOT_ALLOWED: { status: 409, message: "لا يمكن نقل رسالة تحمل نصًّا. افصلها بدلًا من نقلها." },
          MOVE_WITH_CAPTION_NOT_ALLOWED: { status: 409, message: "لا يمكن نقل رسالة تحمل تعليقًا على الصورة. افصلها بدلًا من نقلها." },
          MOVE_MEDIA_NOT_STORED: { status: 409, message: "يمكن نقل الصور المخزّنة فقط. هذه الرسالة لا تحمل صورة مخزّنة صالحة للنقل." },
          BUNDLE_TOO_SMALL_TO_REMOVE: { status: 409, message: "النقل سيترك الحزمة الأصلية بأقل من رسالتين. افصل الرسائل بدلًا من نقلها." },
          PRIMARY_AD_REQUIRES_TEXT: { status: 409, message: "الإعلان الأساسي يجب أن يكون رسالة نصية أو رسالة معلّقة." },
          COVER_MEDIA_INVALID: { status: 409, message: "صورة الغلاف المختارة ليست صورة مخزّنة في هذه الرسالة." },
          MULTIPLE_PRIMARY_ADS: { status: 409, message: "يمكن تعيين إعلان أساسي واحد فقط في الحزمة." },
          MULTIPLE_COVERS: { status: 409, message: "يمكن تعيين صورة غلاف واحدة فقط في الحزمة." },
        };
        const refusal = refusals[error.code] ?? {
          status: 409,
          message: "تعذّر تطبيق الاختيار. تحقّق من الحزمة والصور والمورّد ثم حدّث الرسائل.",
        };
        res.status(refusal.status).json({ error: refusal.message, code: error.code });
        return;
      }
      logger.error({ error }, "Failed to update WhatsApp bundle members");
      res.status(500).json({ error: "تعذّر تحديث صور الحزمة." });
    }
  },
);

/** Per-group link automation mode: auto | suggest | manual. */
router.patch(
  "/social/whatsapp/group-selections/:groupId/link-automation",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    const workspaceId = requestWorkspaceId(req);
    const groupId = typeof req.params.groupId === "string" ? req.params.groupId.trim() : "";
    const body = (req.body ?? {}) as Record<string, unknown>;
    const mode = body.linkAutomation;
    const requestedInstance =
      typeof body.instanceName === "string" ? body.instanceName.trim() : "";
    if (
      !groupId ||
      typeof mode !== "string" ||
      !LINK_AUTOMATION_MODES.has(mode) ||
      (body.instanceName !== undefined && !requestedInstance)
    ) {
      res.status(400).json({ error: "وضع الربط التلقائي غير صالح." });
      return;
    }
    try {
      const groupIdentity = or(
        eq(menaWhatsAppGroupSelections.groupId, groupId),
        eq(menaWhatsAppGroupSelections.groupJid, groupId),
      );
      const matching = await db
        .selectDistinct({ instanceName: menaWhatsAppGroupSelections.instanceName })
        .from(menaWhatsAppGroupSelections)
        .where(and(eq(menaWhatsAppGroupSelections.workspaceId, workspaceId), groupIdentity));
      if (matching.length > 1 && !requestedInstance) {
        res.status(400).json({
          error: "حدّد حساب واتساب (instanceName) لهذه المجموعة.",
          code: "INSTANCE_REQUIRED",
        });
        return;
      }
      const updated = await db
        .update(menaWhatsAppGroupSelections)
        .set({
          linkAutomation: mode as "auto" | "suggest" | "manual",
          updatedAt: new Date(),
        })
        .where(and(
          eq(menaWhatsAppGroupSelections.workspaceId, workspaceId),
          groupIdentity,
          ...(requestedInstance
            ? [eq(menaWhatsAppGroupSelections.instanceName, requestedInstance)]
            : []),
        ))
        .returning({
          groupId: menaWhatsAppGroupSelections.groupId,
          linkAutomation: menaWhatsAppGroupSelections.linkAutomation,
        });
      if (updated.length === 0) {
        res.status(404).json({
          error: "لم يُعثر على تحديد لهذه المجموعة. المجموعات الفرعية للمجتمع تتبع إعداد المجتمع الأم.",
        });
        return;
      }
      res.json({
        groupId: updated[0].groupId ?? groupId,
        linkAutomation: updated[0].linkAutomation,
      });
    } catch (error) {
      logger.error({ error }, "Failed to update group link automation");
      res.status(500).json({ error: "تعذّر تحديث وضع الربط للمجموعة." });
    }
  },
);

/** List known senders (and their supplier/buyer/trust policy) for a group. */
router.get(
  "/social/whatsapp/senders",
  requireWorkspace,
  async (req, res) => {
    const workspaceId = requestWorkspaceId(req);
    const groupId = typeof req.query.groupId === "string" ? req.query.groupId.trim() : "";
    if (!groupId) {
      res.status(400).json({ error: "معرّف المجموعة مطلوب." });
      return;
    }
    const requestedInstance =
      typeof req.query.instanceName === "string" ? req.query.instanceName.trim() : "";
    try {
      const resolved = await resolveGroupConnection({
        workspaceId,
        groupId,
        ...(requestedInstance ? { instanceName: requestedInstance } : {}),
      });
      if ("error" in resolved) {
        res
          .status(resolved.error === "INSTANCE_REQUIRED" ? 400 : 404)
          .json({
            error:
              resolved.error === "INSTANCE_REQUIRED"
                ? "حدّد حساب واتساب (instanceName) لهذه المجموعة."
                : "حساب واتساب المرتبط غير موجود.",
          });
        return;
      }
      const senders = await listWhatsAppGroupSenders({
        workspaceId,
        instanceName: resolved.connection.instanceName,
        groupId,
      });
      res.json({ senders });
    } catch (error) {
      logger.error({ error }, "Failed to list WhatsApp group senders");
      res.status(500).json({ error: "تعذّر تحميل مُرسلي المجموعة." });
    }
  },
);

router.patch(
  "/social/whatsapp/senders",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      res.status(400).json({ error: "بيانات المُرسل غير صالحة." });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const workspaceId = requestWorkspaceId(req);
    const groupId = typeof body.groupId === "string" ? body.groupId.trim() : "";
    const senderId = typeof body.senderId === "string" ? body.senderId.trim() : "";
    const role = body.role;
    const trust = body.trust;
    if (
      !groupId || !senderId ||
      (role !== undefined && (typeof role !== "string" || !SENDER_ROLES.has(role))) ||
      (trust !== undefined && (typeof trust !== "string" || !SENDER_TRUSTS.has(trust))) ||
      (role === undefined && trust === undefined)
    ) {
      res.status(400).json({ error: "بيانات المُرسل غير صالحة." });
      return;
    }
    const requestedInstance =
      typeof body.instanceName === "string" ? body.instanceName.trim() : "";
    if (body.instanceName !== undefined && !requestedInstance) {
      res.status(400).json({ error: "اسم حساب واتساب غير صالح." });
      return;
    }
    try {
      const resolved = await resolveGroupConnection({
        workspaceId,
        groupId,
        ...(requestedInstance ? { instanceName: requestedInstance } : {}),
      });
      if ("error" in resolved) {
        res
          .status(resolved.error === "INSTANCE_REQUIRED" ? 400 : 404)
          .json({
            error:
              resolved.error === "INSTANCE_REQUIRED"
                ? "حدّد حساب واتساب (instanceName) لهذه المجموعة."
                : "حساب واتساب المرتبط غير موجود.",
          });
        return;
      }
      const connection = resolved.connection;
      const sender = await updateWhatsAppSenderPolicy({
        workspaceId,
        ownerId: connection.ownerId,
        instanceName: connection.instanceName,
        groupId,
        senderId,
        ...(typeof role === "string" ? { role: role as "supplier" | "buyer" | "unknown" } : {}),
        ...(typeof trust === "string" ? { trust: trust as "trusted" | "normal" | "muted" } : {}),
      });
      if (!sender) {
        res.status(404).json({ error: "لم يُعثر على المُرسل." });
        return;
      }
      res.json({ sender });
    } catch (error) {
      logger.error({ error }, "Failed to update WhatsApp sender policy");
      res.status(500).json({ error: "تعذّر تحديث صلاحية المُرسل." });
    }
  },
);

/** Metadata-only dead-letter inbox for this workspace (Finding 10). */
router.get(
  "/social/whatsapp/webhook-inbox/dead-letters",
  requireWorkspace,
  async (req, res) => {
    const workspaceId = requestWorkspaceId(req);
    const instanceName =
      typeof req.query.instanceName === "string" ? req.query.instanceName.trim() : "";
    const rawLimit =
      typeof req.query.limit === "string" ? Number(req.query.limit) : 50;
    if (
      (req.query.instanceName !== undefined && !instanceName) ||
      !Number.isInteger(rawLimit) ||
      rawLimit < 1 ||
      rawLimit > 100
    ) {
      res.status(400).json({ error: "معاملات قائمة الرسائل المتعثرة غير صالحة." });
      return;
    }
    try {
      const items = await listWhatsAppDeadLetterDeliveries(workspaceId, {
        ...(instanceName ? { instanceName } : {}),
        limit: rawLimit,
      });
      res.json({ items });
    } catch (error) {
      logger.error({ error }, "Failed to list WhatsApp webhook dead letters");
      res.status(500).json({ error: "تعذّر تحميل الرسائل المتعثرة." });
    }
  },
);

/** Authenticated batch replay of dead-letter deliveries (Finding 10). */
router.post(
  "/social/whatsapp/webhook-inbox/replay",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    const workspaceId = requestWorkspaceId(req);
    const input = parseDeadLetterReplayInput(req.body);
    if (!input) {
      res.status(400).json({
        error: "أرسل deliveryKeys (1–50) أو instanceName لإعادة معالجة الرسائل المتعثرة.",
      });
      return;
    }
    try {
      const result = await replayWhatsAppDeadLetterDeliveries(workspaceId, input);
      res.json(result);
    } catch (error) {
      logger.error({ error }, "Failed to replay WhatsApp webhook dead letters");
      res.status(500).json({ error: "تعذّرت إعادة جدولة الرسائل المتعثرة." });
    }
  },
);

export default router;
