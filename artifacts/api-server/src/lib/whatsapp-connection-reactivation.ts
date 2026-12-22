import { and, eq, inArray, ne, or } from "drizzle-orm";

import { db, menaWhatsAppConnections, workspaceMembers } from "@workspace/db";

import {
  ACTIVE_WHATSAPP_CONNECTION_STATUSES,
  canJoinSharedWhatsAppInstance,
  isActiveWhatsAppConnectionStatus,
} from "./whatsapp-phone-ownership.ts";

type WhatsAppConnectionRow = typeof menaWhatsAppConnections.$inferSelect;

/**
 * Whether a live provider session may move this row back to an active status
 * without the merchant asking to link again.
 *
 * Instance names derive from the phone number, so an open instance only proves
 * that SOMEBODY is linked with this number. A row kept as history after an
 * unlink points at the same instance name; promoting it on "open" alone would
 * undo a deliberate disconnect and, when the number has since been linked from
 * another account, hand that account's messages to this workspace.
 *
 * - active rows only follow their own session;
 * - `unlinkedAt` marks an unlink that only an explicit connect may undo;
 * - an unmarked inactive row (the provider briefly reported `close`) recovers
 *   on its own, unless another workspace its owner does not own holds the
 *   number now.
 */
export async function mayReactivateWhatsAppConnection(
  connection: Pick<
    WhatsAppConnectionRow,
    | "workspaceId"
    | "ownerId"
    | "instanceName"
    | "phoneDigits"
    | "status"
    | "unlinkedAt"
  >,
): Promise<boolean> {
  if (isActiveWhatsAppConnectionStatus(connection.status)) return true;
  if (connection.unlinkedAt) return false;

  const otherActive = await db
    .select({
      workspaceId: menaWhatsAppConnections.workspaceId,
      status: menaWhatsAppConnections.status,
    })
    .from(menaWhatsAppConnections)
    .where(
      and(
        ne(menaWhatsAppConnections.workspaceId, connection.workspaceId),
        inArray(menaWhatsAppConnections.status, [
          ...ACTIVE_WHATSAPP_CONNECTION_STATUSES,
        ]),
        or(
          eq(menaWhatsAppConnections.instanceName, connection.instanceName),
          connection.phoneDigits
            ? eq(menaWhatsAppConnections.phoneDigits, connection.phoneDigits)
            : undefined,
        ),
      ),
    );
  if (otherActive.length === 0) return true;

  const owned = await db
    .select({ workspaceId: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.userId, connection.ownerId),
        eq(workspaceMembers.role, "owner"),
        inArray(
          workspaceMembers.workspaceId,
          otherActive.map((row) => row.workspaceId),
        ),
      ),
    );
  return canJoinSharedWhatsAppInstance({
    currentWorkspaceId: connection.workspaceId,
    existingRows: otherActive,
    callerOwnedWorkspaceIds: new Set(owned.map((row) => row.workspaceId)),
  });
}
