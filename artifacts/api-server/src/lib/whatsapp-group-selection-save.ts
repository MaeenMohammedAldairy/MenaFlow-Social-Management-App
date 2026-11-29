import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, menaWhatsAppGroupSelections } from "@workspace/db";

type SelectionToSave = { groupId: string; groupJid: string; name: string };

/** Serialize replacement saves for the same connection. An older client omitting
 * auto settings preserves the values visible after preceding saves commit. */
export async function saveWhatsAppGroupSelections(input: {
  workspaceId: string;
  instanceName: string;
  ownerId: string;
  groups: readonly SelectionToSave[];
  autoJids?: readonly string[];
  verifiedAt: Date;
}): Promise<Map<string, boolean>> {
  return db.transaction(async (transaction) => {
    await transaction.execute(sql`
      SELECT pg_advisory_xact_lock(hashtextextended(
        ${`whatsapp-group-selections:${input.workspaceId}:${input.instanceName}`}, 0
      ))
    `);
    const existing = await transaction.select({
      groupJid: menaWhatsAppGroupSelections.groupJid,
      productAutoExtract: menaWhatsAppGroupSelections.productAutoExtract,
    }).from(menaWhatsAppGroupSelections).where(and(
      eq(menaWhatsAppGroupSelections.workspaceId, input.workspaceId),
      eq(menaWhatsAppGroupSelections.instanceName, input.instanceName),
    ));
    const savedAuto = new Map(existing.map((row) => [row.groupJid, row.productAutoExtract]));
    const explicitAuto = input.autoJids === undefined ? null : new Set(input.autoJids);
    const autoFor = (jid: string) => explicitAuto ? explicitAuto.has(jid) : (savedAuto.get(jid) ?? false);
    await transaction.delete(menaWhatsAppGroupSelections).where(and(
      eq(menaWhatsAppGroupSelections.workspaceId, input.workspaceId),
      eq(menaWhatsAppGroupSelections.instanceName, input.instanceName),
    ));
    if (input.groups.length) {
      await transaction.insert(menaWhatsAppGroupSelections).values(input.groups.map((group) => ({
        id: randomUUID(), ownerId: input.ownerId, workspaceId: input.workspaceId,
        instanceName: input.instanceName, groupId: group.groupId,
        groupJid: group.groupJid, groupName: group.name, selected: true,
        productAutoExtract: autoFor(group.groupJid), canPublish: true,
        participantRole: "unknown" as const, announcementOnly: true,
        participantCount: null, verifiedAt: input.verifiedAt, updatedAt: input.verifiedAt,
      })));
    }
    return new Map(input.groups.map((group) => [group.groupJid, autoFor(group.groupJid)]));
  });
}
