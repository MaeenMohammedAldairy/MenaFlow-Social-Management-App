import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, menaWhatsAppGroupSelections } from "@workspace/db";
import { resolveProductAutoExtractForSelection } from "./whatsapp-group-selection-defaults.ts";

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
    const existing = await transaction
      .select({
        groupJid: menaWhatsAppGroupSelections.groupJid,
        productAutoExtract: menaWhatsAppGroupSelections.productAutoExtract,
      })
      .from(menaWhatsAppGroupSelections)
      .where(
        and(
          eq(menaWhatsAppGroupSelections.workspaceId, input.workspaceId),
          eq(menaWhatsAppGroupSelections.instanceName, input.instanceName),
        ),
      );
    const savedAuto = new Map(
      existing.map((row) => [row.groupJid, row.productAutoExtract]),
    );
    const explicitAuto =
      input.autoJids === undefined ? null : new Set(input.autoJids);
    // Manual first: selecting a group for product work is not consent to spend
    // AI credit on every message in it. An explicit client list states the
    // merchant's intent completely; without one the stored value is kept, and a
    // brand-new group gets the documented default rather than an inferred yes.
    // See `whatsapp-group-selection-defaults.ts` for the evidence behind it.
    const autoFor = (jid: string) =>
      resolveProductAutoExtractForSelection({
        groupJid: jid,
        savedValue: savedAuto.get(jid),
        explicitJids: explicitAuto,
      });
    const linkColumn = await transaction.execute(sql`
      SELECT 1 AS present FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'mena_whatsapp_group_selections'
        AND column_name = 'link_automation'
    `);
    const hasLinkAutomation =
      ((linkColumn as unknown as { rows?: unknown[] }).rows?.length ?? 0) > 0;
    const savedLinkModes = new Map<string, string>();
    if (hasLinkAutomation) {
      const priorModes = await transaction.execute(sql`
        SELECT group_jid, link_automation FROM mena_whatsapp_group_selections
        WHERE workspace_id = ${input.workspaceId}
          AND instance_name = ${input.instanceName}
          AND link_automation <> 'auto'
      `);
      for (const row of (
        priorModes as unknown as {
          rows?: Array<{ group_jid: string; link_automation: string }>;
        }
      ).rows ?? []) {
        if (["auto", "suggest", "manual"].includes(row.link_automation)) {
          savedLinkModes.set(row.group_jid, row.link_automation);
        }
      }
    }
    await transaction
      .delete(menaWhatsAppGroupSelections)
      .where(
        and(
          eq(menaWhatsAppGroupSelections.workspaceId, input.workspaceId),
          eq(menaWhatsAppGroupSelections.instanceName, input.instanceName),
        ),
      );
    if (input.groups.length) {
      await transaction.insert(menaWhatsAppGroupSelections).values(
        input.groups.map((group) => ({
          id: randomUUID(),
          ownerId: input.ownerId,
          workspaceId: input.workspaceId,
          instanceName: input.instanceName,
          groupId: group.groupId,
          groupJid: group.groupJid,
          groupName: group.name,
          selected: true,
          productAutoExtract: autoFor(group.groupJid),
          canPublish: true,
          participantRole: "unknown" as const,
          announcementOnly: true,
          participantCount: null,
          verifiedAt: input.verifiedAt,
          updatedAt: input.verifiedAt,
        })),
      );

      // Restore per-group link automation preserved across delete+reinsert.
      if (hasLinkAutomation) {
        for (const group of input.groups) {
          const mode = savedLinkModes.get(group.groupJid);
          if (!mode) continue;
          await transaction.execute(sql`
            UPDATE mena_whatsapp_group_selections
            SET link_automation = ${mode}
            WHERE workspace_id = ${input.workspaceId}
              AND instance_name = ${input.instanceName}
              AND group_jid = ${group.groupJid}
          `);
        }
      }

      // M1: saving a group selection is the merchant's explicit verification
      // act (approved decision 2 — "the merchant only, via card/settings").
      // Selected groups move to `verified`; the database trigger appends each
      // transition to mena_whatsapp_group_status_events. Guarded with
      // to_regclass in the same defensive style as the backfill below, because
      // this code can run before the M1 migration lands.
      const statusTable = await transaction.execute(sql`
        SELECT to_regclass('mena_whatsapp_group_jids') IS NOT NULL AS present
      `);
      const hasStatusTable = Boolean(
        (statusTable as unknown as { rows?: Array<{ present: boolean }> })
          .rows?.[0]?.present,
      );
      if (hasStatusTable) {
        const selectedGroupIds = input.groups.map((group) => group.groupId);
        await transaction.execute(sql`
          UPDATE mena_whatsapp_group_jids
          SET status = 'verified',
              status_changed_at = ${input.verifiedAt}::timestamptz,
              status_changed_by = ${`user:${input.ownerId}`},
              status_reason = 'selection_saved'
          WHERE workspace_id = ${input.workspaceId}
            AND instance_name = ${input.instanceName}
            AND group_id IN (${sql.join(
              selectedGroupIds.map((id) => sql`${id}`),
              sql`, `,
            )})
            AND status <> 'verified'
        `);
      }

      // Backfill pre-selection messages retained before this group was chosen.
      const backfillTable = await transaction.execute(sql`
        SELECT to_regclass('mena_whatsapp_messages') IS NOT NULL
           AND to_regclass('mena_whatsapp_groups') IS NOT NULL AS present
      `);
      const hasMessages = Boolean(
        (backfillTable as unknown as { rows?: Array<{ present: boolean }> })
          .rows?.[0]?.present,
      );
      if (hasMessages) {
        const groupIds = input.groups.map((group) => group.groupId);
        const autoGroupIds = input.groups
          .filter((group) => autoFor(group.groupJid))
          .map((group) => group.groupId);
        const groupScope = sql`(
          m.group_id IN (${sql.join(
            groupIds.map((id) => sql`${id}`),
            sql`, `,
          )})
          OR m.group_id IN (
            SELECT g.id FROM mena_whatsapp_groups g
            WHERE g.workspace_id = ${input.workspaceId}
              AND g.instance_name = ${input.instanceName}
              AND g.parent_group_id IN (${sql.join(
                groupIds.map((id) => sql`${id}`),
                sql`, `,
              )})
          )
        )`;
        // Wake dormant media within WhatsApp's ~21-day upstream window.
        //
        // Only `received` messages: the download worker filters deleted ones out,
        // so waking a deleted photo would park it in `pending` with nobody to
        // clear it. Extraction reads `pending` as «may still arrive» and would
        // wait on an album that can never complete — the exact confusion the
        // delete-seal state exists to end.
        await transaction.execute(sql`
          UPDATE mena_whatsapp_messages m
          SET media_download_status = 'pending', updated_at = ${input.verifiedAt}
          WHERE m.workspace_id = ${input.workspaceId}
            AND m.instance_name = ${input.instanceName}
            AND m.media_available = true
            AND m.media_download_status = 'not_required'
            AND m.message_status = 'received'
            AND m.message_timestamp >= ${input.verifiedAt}::timestamptz - interval '21 days'
            AND ${groupScope}
        `);
        if (autoGroupIds.length > 0) {
          const jobsTable = await transaction.execute(sql`
            SELECT to_regclass('mena_whatsapp_product_extraction_jobs') IS NOT NULL AS present
          `);
          if (
            (jobsTable as unknown as { rows?: Array<{ present: boolean }> })
              .rows?.[0]?.present
          ) {
            await transaction.execute(sql`
              INSERT INTO mena_whatsapp_product_extraction_jobs (
                id, owner_id, workspace_id, message_id, idempotency_key,
                status, stage, attempts, next_run_at, created_at, updated_at
              )
              SELECT
                'selection-backfill:' || m.id,
                ${input.ownerId},
                ${input.workspaceId},
                m.id,
                'selection-backfill:' || m.id,
                'pending',
                'received',
                0,
                ${input.verifiedAt}::timestamptz + interval '15 seconds',
                ${input.verifiedAt},
                ${input.verifiedAt}
              FROM mena_whatsapp_messages m
              WHERE m.workspace_id = ${input.workspaceId}
                AND m.instance_name = ${input.instanceName}
                AND m.message_status = 'received'
                AND m.message_timestamp >= ${input.verifiedAt}::timestamptz - interval '7 days'
                AND (m.media_available = true OR nullif(btrim(coalesce(m.text_body, '')), '') IS NOT NULL OR nullif(btrim(coalesce(m.caption, '')), '') IS NOT NULL)
                AND (m.group_id IN (${sql.join(
                  autoGroupIds.map((id) => sql`${id}`),
                  sql`, `,
                )})
                  OR m.group_id IN (
                    SELECT g.id FROM mena_whatsapp_groups g
                    WHERE g.workspace_id = ${input.workspaceId}
                      AND g.instance_name = ${input.instanceName}
                      AND g.parent_group_id IN (${sql.join(
                        autoGroupIds.map((id) => sql`${id}`),
                        sql`, `,
                      )})
                  ))
              ON CONFLICT (workspace_id, message_id) DO NOTHING
            `);
          }
        }
      }
    }
    return new Map(
      input.groups.map((group) => [group.groupJid, autoFor(group.groupJid)]),
    );
  });
}
