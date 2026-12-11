import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { autoReplySettingsHash } from "../lib/whatsapp-auto-reply-policy";
import {
  db,
  menaWhatsAppAutoReplyEvents,
  menaWhatsAppConnections,
  menaWhatsAppDirectMessages,
} from "@workspace/db";
import { Router, type IRouter, type Response } from "express";
import { requireOwnerId } from "../lib/owner-access";
import { generateWhatsAppAutoReply } from "../lib/whatsapp-auto-reply";
import { metaPostSearchText } from "../lib/meta-auto-reply";
import {
  resolveAutoReplyCatalogContext,
  toWhatsAppAutoReplyProductContext,
} from "../lib/auto-reply-catalog";
import type {
  WhatsAppAutoReplyLanguage,
  WhatsAppAutoReplyTone,
} from "../lib/whatsapp-auto-reply-policy";
import {
  EvolutionApiError,
  evolutionConnectionState,
  resolveWhatsAppWebhookSecret,
  whatsappWebhookUrl,
} from "../lib/whatsapp-evolution";
import { whatsAppInboundDiagnostics } from "../lib/inbound-diagnostics";
import { fetchInboundWebhookAttempts } from "../lib/inbound-delivery-log";
import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context";
import { isRecord } from "../lib/value-utils.ts";
import { evolutionErrorResponse } from "./whatsapp-route-errors";
import { classifyAiRouteError } from "../lib/ai-route-error";
import { logger } from "../lib/logger.ts";

const router: IRouter = Router();
const testRequestTimes = new Map<string, number[]>();
const testWindowMs = 60_000;
const maxTestRequests = 5;

const languages = new Set<WhatsAppAutoReplyLanguage>(["ar", "match_customer"]);
const tones = new Set<WhatsAppAutoReplyTone>([
  "friendly_professional",
  "concise",
  "formal",
]);

function parseAutoReplySettings(value: unknown): {
  enabled: boolean;
  language: WhatsAppAutoReplyLanguage;
  tone: WhatsAppAutoReplyTone;
  instructions: string;
} | null {
  if (!isRecord(value)) return null;
  const { enabled, language, tone, instructions } = value;
  if (
    typeof enabled !== "boolean" ||
    typeof language !== "string" ||
    !languages.has(language as WhatsAppAutoReplyLanguage) ||
    typeof tone !== "string" ||
    !tones.has(tone as WhatsAppAutoReplyTone) ||
    typeof instructions !== "string" ||
    instructions.length > 2000
  ) {
    return null;
  }
  return {
    enabled,
    language: language as WhatsAppAutoReplyLanguage,
    tone: tone as WhatsAppAutoReplyTone,
    instructions: instructions.trim(),
  };
}

async function connectionForRequest(workspaceId: string) {
  const [connection] = await db
    .select()
    .from(menaWhatsAppConnections)
    .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
    .limit(1);
  return connection ?? null;
}

async function readOnlyConnectionState(
  workspaceId: string,
  connection: typeof menaWhatsAppConnections.$inferSelect,
): Promise<boolean> {
  try {
    const providerState = await evolutionConnectionState(
      connection.instanceName,
    );
    return providerState === "open";
  } catch (error) {
    if (error instanceof EvolutionApiError && error.statusCode === 404) {
      return false;
    }
    logger.warn(
      {
        workspaceId,
        statusCode: error instanceof EvolutionApiError ? error.statusCode : null,
      },
      "Unable to verify live WhatsApp state for auto-reply settings; falling back to stored status",
    );
    return connection.status === "connected";
  }
}

async function liveConnectionState(
  res: Response,
  instanceName: string,
  operation: string,
): Promise<string | null> {
  try {
    return await evolutionConnectionState(instanceName);
  } catch (error) {
    evolutionErrorResponse(
      res,
      error instanceof EvolutionApiError
        ? error
        : new EvolutionApiError(502, "EVOLUTION_API_REQUEST_FAILED"),
      operation,
    );
    return null;
  }
}

function allowTestRequest(workspaceId: string): boolean {
  const now = Date.now();
  const recent = (testRequestTimes.get(workspaceId) ?? []).filter(
    (time) => now - time < testWindowMs,
  );
  if (recent.length >= maxTestRequests) {
    testRequestTimes.set(workspaceId, recent);
    return false;
  }
  recent.push(now);
  testRequestTimes.set(workspaceId, recent);
  if (testRequestTimes.size > 2_000) {
    for (const [key, times] of testRequestTimes) {
      if (times.every((time) => now - time >= testWindowMs)) {
        testRequestTimes.delete(key);
      }
    }
  }
  return true;
}

function aiErrorResponse(
  res: Response,
  error: unknown,
): void {
  const classified = classifyAiRouteError(
    error,
    "تعذّر إنشاء الرد التجريبي الآن. أعد المحاولة بعد قليل.",
  );
  if (classified.status !== 503) {
    logger.error(
      {
        reason: classified.reason.slice(0, 80),
      },
      "WhatsApp auto-reply generation failed",
    );
  }
  res.status(classified.status).json({ error: classified.message });
}

/**
 * Inbound facts for the reply-settings screen: whether any customer message ever
 * reached the server, what the automatic replies did with them, and whether the
 * webhook is configured on our side. "Replies are on but nothing arrives" and
 * "replies are off" need different fixes, and the screen cannot tell them apart
 * without this.
 */
async function whatsAppInboundForWorkspace(
  workspaceId: string,
  instanceNames: readonly string[] = [],
) {
  const [
    [directSummary],
    autoReplyEventCounts,
    webhookAttempts,
    waitingReplyRows,
  ] = await Promise.all([
    db
      .select({
        lastAt: sql<string | null>`max(${menaWhatsAppDirectMessages.messageTimestamp})`,
        total: sql<number>`count(*)::int`,
      })
      .from(menaWhatsAppDirectMessages)
      .where(
        and(
          eq(menaWhatsAppDirectMessages.workspaceId, workspaceId),
          eq(menaWhatsAppDirectMessages.direction, "inbound"),
        ),
      ),
    db
      .select({
        status: menaWhatsAppAutoReplyEvents.status,
        total: sql<number>`count(*)::int`,
      })
      .from(menaWhatsAppAutoReplyEvents)
      .where(eq(menaWhatsAppAutoReplyEvents.workspaceId, workspaceId))
      .groupBy(menaWhatsAppAutoReplyEvents.status),
      // Recorded webhook calls. The instance name is passed in because a
      // refused secret is rejected before any workspace lookup, so the row
      // carries the instance name from the payload and nothing else.
      fetchInboundWebhookAttempts({
        workspaceId,
        platforms: ["whatsapp"],
        instanceNames,
      }),
      // Error codes of the replies still waiting. A reply postponed by a limit
      // is `queued` like any other, and the settings screen cannot tell "the
      // worker is busy" from "the AI quota ran out" without reading the code.
      db
        .select({ errorCode: menaWhatsAppAutoReplyEvents.errorCode })
        .from(menaWhatsAppAutoReplyEvents)
        .where(
          and(
            eq(menaWhatsAppAutoReplyEvents.workspaceId, workspaceId),
            inArray(menaWhatsAppAutoReplyEvents.status, [
              "queued",
              "processing",
            ]),
          ),
        )
        .limit(500),
    ]);
  let webhookUrl: string | null = null;
  let webhookUrlError: string | null = null;
  try {
    webhookUrl = whatsappWebhookUrl();
  } catch (error) {
    webhookUrlError =
      error instanceof EvolutionApiError ? error.message : "WHATSAPP_WEBHOOK_URL_INVALID";
  }
  return whatsAppInboundDiagnostics({
    lastDirectMessageAt: directSummary?.lastAt
      ? new Date(directSummary.lastAt)
      : null,
    directMessageCount: directSummary?.total ?? 0,
    autoReplyEventCounts,
    webhookSecretConfigured: Boolean(resolveWhatsAppWebhookSecret()),
    webhookUrl,
    webhookUrlError,
    webhookAttempts,
    queuedReplyErrorCodes: waitingReplyRows.map((row) => row.errorCode),
  });
}

router.get(
  "/social/whatsapp/auto-reply-settings",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    const workspaceId = requestWorkspaceId(req);
    if (!ownerId) return;
    const connection = await connectionForRequest(workspaceId);
    if (!connection) {
      res.status(404).json({ error: "لا يوجد حساب واتساب مربوط بهذه المساحة." });
      return;
    }
    const [connected, inbound] = await Promise.all([
      readOnlyConnectionState(workspaceId, connection),
      whatsAppInboundForWorkspace(workspaceId, [connection.instanceName]),
    ]);
    res.json({
      connected,
      phoneNumber: connection.phoneNumber,
      settings: {
        enabled: connection.autoReplyEnabled,
        language: connection.autoReplyLanguage,
        tone: connection.autoReplyTone,
        instructions: connection.autoReplyInstructions ?? "",
      },
      inbound,
    });
  },
);

router.put(
  "/social/whatsapp/auto-reply-settings",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    const workspaceId = requestWorkspaceId(req);
    if (!ownerId) return;
    const settings = parseAutoReplySettings(req.body);
    if (!settings) {
      res.status(400).json({
        error: "تحقق من حالة التفعيل واللغة والأسلوب، على ألا تتجاوز التعليمات 2000 حرف.",
      });
      return;
    }
    const connection = await connectionForRequest(workspaceId);
    if (!connection) {
      res.status(404).json({ error: "لا يوجد حساب واتساب مربوط بهذه المساحة." });
      return;
    }
    const state = await liveConnectionState(
      res,
      connection.instanceName,
      "Error validating WhatsApp connection before saving auto replies",
    );
    if (state === null) return;
    if (state !== "open") {
      res.status(409).json({
        error: "حساب واتساب غير متصل الآن. أعد ربطه قبل حفظ إعدادات الردود.",
      });
      return;
    }
    if (
      settings.enabled &&
      !process.env.OPENAI_API_KEY?.trim() &&
      !process.env.GEMINI_API_KEY?.trim()
    ) {
      res.status(503).json({
        error: "خدمة الذكاء الاصطناعي غير مهيأة. لا يمكن تفعيل الردود الآلية الآن.",
      });
      return;
    }
    if (
      settings.enabled &&
      connection.autoReplyTestedHash !== autoReplySettingsHash(settings)
    ) {
      res.status(409).json({
        error: "اختبر الرد بهذه الإعدادات أولاً قبل تفعيل الإرسال الآلي.",
      });
      return;
    }
    const settingsChanged =
      connection.autoReplyLanguage !== settings.language ||
      connection.autoReplyTone !== settings.tone ||
      (connection.autoReplyInstructions ?? "") !== settings.instructions;
    const [updated] = await db
      .update(menaWhatsAppConnections)
      .set({
        autoReplyEnabled: settings.enabled,
        autoReplyLanguage: settings.language,
        autoReplyTone: settings.tone,
        autoReplyInstructions: settings.instructions || null,
        ...(settingsChanged && !settings.enabled
          ? { autoReplyTestedHash: null }
          : {}),
      })
      .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
      .returning({
        autoReplyEnabled: menaWhatsAppConnections.autoReplyEnabled,
        autoReplyLanguage: menaWhatsAppConnections.autoReplyLanguage,
        autoReplyTone: menaWhatsAppConnections.autoReplyTone,
        autoReplyInstructions: menaWhatsAppConnections.autoReplyInstructions,
      });
    if (!updated) {
      res.status(409).json({ error: "تغيّر اتصال واتساب. حدّث الصفحة وحاول مرة أخرى." });
      return;
    }
    if (!updated.autoReplyEnabled) {
      // Nothing queued should be sent after the merchant turned replies off.
      await db
        .update(menaWhatsAppAutoReplyEvents)
        .set({
          status: "failed",
          errorCode: "AUTO_REPLY_DISABLED",
          leaseExpiresAt: null,
          completedAt: new Date(),
        })
        .where(
          and(
            eq(menaWhatsAppAutoReplyEvents.workspaceId, workspaceId),
            eq(menaWhatsAppAutoReplyEvents.instanceName, connection.instanceName),
            eq(menaWhatsAppAutoReplyEvents.status, "queued"),
          ),
        );
    }
    res.json({
      enabled: updated.autoReplyEnabled,
      language: updated.autoReplyLanguage,
      tone: updated.autoReplyTone,
      instructions: updated.autoReplyInstructions ?? "",
    });
  },
);

router.post(
  "/social/whatsapp/auto-reply-test",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    const workspaceId = requestWorkspaceId(req);
    if (!ownerId) return;
    const settings = parseAutoReplySettings({
      ...req.body,
      enabled: false,
    });
    const customerMessage =
      typeof req.body?.customerMessage === "string"
        ? req.body.customerMessage.trim()
        : "";
    if (!settings || !customerMessage || customerMessage.length > 1000) {
      res.status(400).json({
        error: "أدخل رسالة اختبار صحيحة، مع إعدادات لا تتجاوز حدود الحقول.",
      });
      return;
    }
    if (!allowTestRequest(workspaceId)) {
      res.status(429).json({
        error: "وصلت إلى حد الاختبارات المؤقت. انتظر دقيقة ثم حاول مرة أخرى.",
      });
      return;
    }
    const connection = await connectionForRequest(workspaceId);
    if (!connection) {
      res.status(404).json({ error: "لا يوجد حساب واتساب مربوط بهذه المساحة." });
      return;
    }
    const state = await liveConnectionState(
      res,
      connection.instanceName,
      "Error validating WhatsApp connection before testing auto replies",
    );
    if (state === null) return;
    if (state !== "open") {
      res.status(409).json({
        error: "حساب واتساب غير متصل الآن. أعد ربطه قبل اختبار الرد.",
      });
      return;
    }
    try {
      let matchingProduct = null;
      let catalogSummary: Awaited<
        ReturnType<typeof resolveAutoReplyCatalogContext>
      >["catalogSummary"] = [];
      let matchingProductCandidates: Awaited<
        ReturnType<typeof resolveAutoReplyCatalogContext>
      >["matchingProductCandidates"] = [];
      let totalVerifiedProducts: number | null = null;
      let isNewArrivalsQuery = false;
      try {
        const catalogContext = await resolveAutoReplyCatalogContext({
          workspaceId,
          currentMessage: customerMessage,
          searchText: metaPostSearchText(customerMessage, [
            { role: "customer", text: customerMessage },
          ]),
          allowBrowseSummary: true,
        });
        matchingProduct = catalogContext.matchingProduct
          ? toWhatsAppAutoReplyProductContext(catalogContext.matchingProduct)
          : null;
        catalogSummary = catalogContext.catalogSummary;
        matchingProductCandidates = catalogContext.matchingProductCandidates;
        totalVerifiedProducts = catalogContext.totalVerifiedProducts;
        isNewArrivalsQuery = catalogContext.isNewArrivalsQuery;
      } catch {
        // ignore product lookup failure in test
      }

      const reply = await generateWhatsAppAutoReply(
        workspaceId,
        customerMessage,
        settings,
        [],
        matchingProduct,
        {
          catalogSummary,
          matchingProductCandidates,
          totalVerifiedProducts,
          isNewArrivalsQuery,
        },
      );
      await db
        .update(menaWhatsAppConnections)
        .set({ autoReplyTestedHash: autoReplySettingsHash(settings) })
        .where(eq(menaWhatsAppConnections.workspaceId, workspaceId));
      res.json({ reply });
    } catch (error) {
      aiErrorResponse(res, error);
    }
  },
);

export default router;
