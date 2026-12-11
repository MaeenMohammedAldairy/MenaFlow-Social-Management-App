import { eq } from "drizzle-orm";
import {
  db,
  menaMetaConnections,
  menaWhatsAppConnections,
  workspaceSubscriptions,
} from "@workspace/db";
import { ensureSubscription } from "./entitlement-store.ts";
import { entitlementsForRow } from "./entitlements.ts";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type ChannelRequest =
  { kind: "whatsapp" } | { kind: "meta"; includesInstagram: boolean };

/**
 * Lock the subscription row while rechecking and persisting channel allocation.
 * Both connection paths use the same lock; network calls must stay outside it.
 */
export async function allocateChannel<T>(
  workspaceId: string,
  request: ChannelRequest,
  save: (tx: Transaction) => Promise<T>,
): Promise<
  { allowed: true; result: T } | { allowed: false; used: number; limit: number }
> {
  await ensureSubscription(workspaceId);
  return db.transaction(async (tx) => {
    const [subscription] = await tx
      .select()
      .from(workspaceSubscriptions)
      .where(eq(workspaceSubscriptions.workspaceId, workspaceId))
      .for("update")
      .limit(1);
    if (!subscription) throw new Error("WORKSPACE_SUBSCRIPTION_MISSING");
    const [meta] = await tx
      .select({
        pageId: menaMetaConnections.pageId,
        instagramUserId: menaMetaConnections.instagramUserId,
      })
      .from(menaMetaConnections)
      .where(eq(menaMetaConnections.workspaceId, workspaceId))
      .limit(1);
    const [whatsapp] = await tx
      .select({ workspaceId: menaWhatsAppConnections.workspaceId })
      .from(menaWhatsAppConnections)
      .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
      .limit(1);
    const current =
      Number(Boolean(meta?.pageId)) +
      Number(Boolean(meta?.instagramUserId)) +
      Number(Boolean(whatsapp));
    const limit = entitlementsForRow(subscription, new Date()).plan.limits
      .channels;
    const projected =
      request.kind === "whatsapp"
        ? current + Number(!whatsapp)
        : Number(Boolean(whatsapp)) + 1 + Number(request.includesInstagram);
    // Reconnecting an existing WhatsApp account must remain possible after a downgrade.
    if (projected > limit && !(request.kind === "whatsapp" && whatsapp)) {
      return { allowed: false as const, used: current, limit };
    }
    return { allowed: true as const, result: await save(tx) };
  });
}
