/**
 * whatsapp-sender-reconciliation-plan.ts
 *
 * The decision half of `whatsapp-sender-reconciliation.ts`: given the rows whose
 * name is a LID and each group's registry answer, which rows move and to what.
 *
 * It lives apart from the runner for one reason: it must be readable and
 * testable without a database. Every rule here has already been applied to the
 * live project by hand, so the pass and the migrations cannot drift into two
 * different opinions about who a number belongs to.
 */

import { isWhatsAppNumericLid } from "./whatsapp-message-sender.ts";
import type { WhatsAppNumericLidIdentity } from "./whatsapp-sender-registry.ts";

/** One stored message the pass is allowed to look at. */
export type SenderReconciliationRow = {
  id: string;
  workspaceId: string;
  instanceName: string;
  groupId: string | null;
  senderId: string | null;
  senderName: string | null;
};

/** Everything the two update statements need, for one group's one LID. */
export type SenderReconciliationAction = {
  /** Every row in this group still named by the LID. */
  ids: string[];
  /** The subset with no identity yet — the only rows `sender_id` may change. */
  idsWithoutSenderId: string[];
  workspaceId: string;
  instanceName: string;
  groupId: string;
  lid: string;
  /** `null` when the resolver could not name a single author. */
  senderId: string | null;
  /** `null` when the registry holds no single name — never a guess. */
  senderName: string | null;
};

export function tupleKey(row: {
  workspaceId: string;
  instanceName: string;
  groupId: string | null;
  lid: string;
}): string {
  return [row.workspaceId, row.instanceName, row.groupId ?? "", row.lid].join(
    "\u0000",
  );
}

type PendingGroup = SenderReconciliationAction;

/**
 * Which rows a pass would change, and to what.
 *
 * `identityFor` is injected so the policy is tested against a fixed registry
 * instead of a database. Rows whose name is not a LID are ignored even if a
 * caller passes them: the query already filters, and the second guard costs
 * nothing next to overwriting a merchant's name.
 */
export function planWhatsAppSenderReconciliation(
  rows: readonly SenderReconciliationRow[],
  identityFor: (input: {
    workspaceId: string;
    instanceName: string;
    groupId: string;
    lid: string;
  }) => WhatsAppNumericLidIdentity | null,
): SenderReconciliationAction[] {
  const groups = new Map<string, PendingGroup>();
  for (const row of rows) {
    const lid = typeof row.senderName === "string" ? row.senderName.trim() : "";
    if (!isWhatsAppNumericLid(lid) || !row.groupId) continue;
    const key = tupleKey({
      workspaceId: row.workspaceId,
      instanceName: row.instanceName,
      groupId: row.groupId,
      lid,
    });
    // One LID can only be one person inside a group, so every row of that tuple
    // moves together — the registry is scoped the same way the importer scopes it.
    const group = groups.get(key) ?? {
      ids: [],
      idsWithoutSenderId: [],
      workspaceId: row.workspaceId,
      instanceName: row.instanceName,
      groupId: row.groupId,
      lid,
      senderId: null,
      senderName: null,
    };
    group.ids.push(row.id);
    if (!row.senderId) group.idsWithoutSenderId.push(row.id);
    groups.set(key, group);
  }

  const actions: SenderReconciliationAction[] = [];
  for (const group of groups.values()) {
    const identity = identityFor({
      workspaceId: group.workspaceId,
      instanceName: group.instanceName,
      groupId: group.groupId,
      lid: group.lid,
    });
    if (!identity) continue;
    const canAttribute =
      Boolean(identity.senderId) && group.idsWithoutSenderId.length > 0;
    if (!canAttribute && !identity.displayName) continue;
    actions.push({
      ...group,
      senderId: identity.senderId,
      senderName: identity.displayName,
    });
  }
  return actions;
}
