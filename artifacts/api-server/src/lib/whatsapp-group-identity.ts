import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  menaWhatsAppGroupJids,
  menaWhatsAppGroups,
  type WhatsAppGroupKind,
  type WhatsAppGroupStatus,
} from "@workspace/db";
import type { WhatsAppGroup } from "./whatsapp-groups";
import {
  buildWhatsAppGroupIdentityCandidates,
  type GroupIdentityCandidate,
} from "./whatsapp-group-identity-core.ts";

export { resolveWhatsAppGroupSyncTargets } from "./whatsapp-group-identity-core.ts";

export interface WhatsAppGroupIdentity {
  id: string;
  workspaceId: string;
  ownerId: string;
  instanceName: string;
  kind: WhatsAppGroupKind;
  name: string;
  parentGroupId: string | null;
  groupJid: string;
}

export async function reconcileWhatsAppGroupDirectory(
  workspaceId: string,
  ownerId: string,
  instanceName: string,
  groups: readonly WhatsAppGroup[],
): Promise<WhatsAppGroupIdentity[]> {
  const candidates = buildWhatsAppGroupIdentityCandidates(groups);
  if (candidates.length === 0) return [];
  return db.transaction(async (transaction) => {
    await transaction.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${`whatsapp-group-directory:${workspaceId}:${instanceName}`}, 0)
      )
    `);

    const existingRows = await transaction
      .select({
        id: menaWhatsAppGroups.id,
        workspaceId: menaWhatsAppGroups.workspaceId,
        ownerId: menaWhatsAppGroups.ownerId,
        instanceName: menaWhatsAppGroups.instanceName,
        kind: menaWhatsAppGroups.kind,
        name: menaWhatsAppGroups.name,
        parentGroupId: menaWhatsAppGroups.parentGroupId,
        groupJid: menaWhatsAppGroupJids.groupJid,
      })
      .from(menaWhatsAppGroupJids)
      .innerJoin(
        menaWhatsAppGroups,
        and(
          eq(menaWhatsAppGroups.id, menaWhatsAppGroupJids.groupId),
          eq(menaWhatsAppGroups.workspaceId, workspaceId),
          eq(menaWhatsAppGroups.instanceName, instanceName),
        ),
      )
      .where(
        and(
          eq(menaWhatsAppGroupJids.workspaceId, workspaceId),
          eq(menaWhatsAppGroupJids.instanceName, instanceName),
          inArray(
            menaWhatsAppGroupJids.groupJid,
            candidates.map((candidate) => candidate.groupJid),
          ),
        ),
      );
    const existingByJid = new Map(
      existingRows.map((identity) => [identity.groupJid, identity]),
    );
    const directoryIsCurrent =
      existingByJid.size === candidates.length &&
      candidates.every((candidate) => {
        const identity = existingByJid.get(candidate.groupJid);
        if (!identity) return false;
        const parentGroupId = candidate.parentJid
          ? existingByJid.get(candidate.parentJid)?.id
          : null;
        return (
          identity.kind === candidate.kind &&
          identity.name === candidate.name &&
          identity.parentGroupId === (parentGroupId ?? null)
        );
      });
    if (directoryIsCurrent) {
      return candidates.map((candidate) =>
        existingByJid.get(candidate.groupJid)!,
      );
    }

    if (existingByJid.size === 0) {
      const idByJid = new Map(
        candidates.map((candidate) => [candidate.groupJid, randomUUID()]),
      );
      const createdAt = new Date();
      await transaction.insert(menaWhatsAppGroups).values(
        candidates.map((candidate) => ({
          id: idByJid.get(candidate.groupJid)!,
          workspaceId,
          ownerId,
          instanceName,
          kind: candidate.kind,
          name: candidate.name,
          parentGroupId: candidate.parentJid
            ? (idByJid.get(candidate.parentJid) ?? null)
            : null,
          createdAt,
          updatedAt: createdAt,
        })),
      );
      await transaction.insert(menaWhatsAppGroupJids).values(
        candidates.map((candidate) => ({
          workspaceId,
          instanceName,
          groupJid: candidate.groupJid,
          groupId: idByJid.get(candidate.groupJid)!,
          kind: candidate.kind,
        })),
      );
      return candidates.map((candidate) => ({
        id: idByJid.get(candidate.groupJid)!,
        workspaceId,
        ownerId,
        instanceName,
        kind: candidate.kind,
        name: candidate.name,
        parentGroupId: candidate.parentJid
          ? (idByJid.get(candidate.parentJid) ?? null)
          : null,
        groupJid: candidate.groupJid,
      }));
    }

    const identityByJid = new Map(
      candidates.map((candidate) => {
        const existing = existingByJid.get(candidate.groupJid);
        return [
          candidate.groupJid,
          {
            id: existing?.id ?? randomUUID(),
            workspaceId,
            ownerId,
            instanceName,
            kind: candidate.kind,
            name: candidate.name,
            parentGroupId: null,
            groupJid: candidate.groupJid,
          },
        ] as const;
      }),
    );
    const missingCandidates = candidates.filter(
      (candidate) => !existingByJid.has(candidate.groupJid),
    );
    const now = new Date();
    if (missingCandidates.length > 0) {
      await transaction.insert(menaWhatsAppGroups).values(
        missingCandidates.map((candidate) => ({
          id: identityByJid.get(candidate.groupJid)!.id,
          workspaceId,
          ownerId,
          instanceName,
          kind: candidate.kind,
          name: candidate.name,
          createdAt: now,
          updatedAt: now,
        })),
      );
      await transaction.insert(menaWhatsAppGroupJids).values(
        missingCandidates.map((candidate) => ({
          workspaceId,
          instanceName,
          groupJid: candidate.groupJid,
          groupId: identityByJid.get(candidate.groupJid)!.id,
          kind: candidate.kind,
          createdAt: now,
          updatedAt: now,
        })),
      );
    }

    const kindCases = candidates.map((candidate) => {
      const identity = identityByJid.get(candidate.groupJid);
      if (!identity) throw new Error("WHATSAPP_GROUP_IDENTITY_CREATE_FAILED");
      return sql`WHEN ${identity.id} THEN ${candidate.kind}`;
    });
    const nameCases = candidates.map((candidate) => {
      const identity = identityByJid.get(candidate.groupJid);
      if (!identity) throw new Error("WHATSAPP_GROUP_IDENTITY_CREATE_FAILED");
      return sql`WHEN ${identity.id} THEN ${candidate.name}`;
    });
    const parentCases = candidates.map((candidate) => {
      const identity = identityByJid.get(candidate.groupJid);
      if (!identity) throw new Error("WHATSAPP_GROUP_IDENTITY_CREATE_FAILED");
      const parentGroupId = candidate.parentJid
        ? identityByJid.get(candidate.parentJid)?.id
        : null;
      if (candidate.parentJid && !parentGroupId) {
        throw new Error("WHATSAPP_GROUP_PARENT_IDENTITY_NOT_FOUND");
      }
      return sql`WHEN ${identity.id} THEN ${parentGroupId}`;
    });
    const groupIds = [...identityByJid.values()].map(({ id }) => id);
    const updatedGroups = await transaction
      .update(menaWhatsAppGroups)
      .set({
        kind: sql`CASE ${menaWhatsAppGroups.id} ${sql.join(kindCases, sql` `)} ELSE ${menaWhatsAppGroups.kind} END`,
        name: sql`CASE ${menaWhatsAppGroups.id} ${sql.join(nameCases, sql` `)} ELSE ${menaWhatsAppGroups.name} END`,
        parentGroupId: sql`CASE ${menaWhatsAppGroups.id} ${sql.join(parentCases, sql` `)} ELSE ${menaWhatsAppGroups.parentGroupId} END`,
        updatedAt: now,
      })
      .where(
        and(
          eq(menaWhatsAppGroups.workspaceId, workspaceId),
          eq(menaWhatsAppGroups.instanceName, instanceName),
          inArray(menaWhatsAppGroups.id, groupIds),
        ),
      )
      .returning({ id: menaWhatsAppGroups.id });
    if (updatedGroups.length !== candidates.length) {
      throw new Error("WHATSAPP_GROUP_IDENTITY_NOT_FOUND");
    }

    const jidCases = candidates.map(
      (candidate) => sql`WHEN ${candidate.groupJid} THEN ${candidate.kind}`,
    );
    await transaction
      .update(menaWhatsAppGroupJids)
      .set({
        kind: sql`CASE ${menaWhatsAppGroupJids.groupJid} ${sql.join(jidCases, sql` `)} ELSE ${menaWhatsAppGroupJids.kind} END`,
        updatedAt: now,
      })
      .where(
        and(
          eq(menaWhatsAppGroupJids.workspaceId, workspaceId),
          eq(menaWhatsAppGroupJids.instanceName, instanceName),
          inArray(
            menaWhatsAppGroupJids.groupJid,
            candidates.map((candidate) => candidate.groupJid),
          ),
        ),
      );

    return candidates.map((candidate) => {
      const identity = identityByJid.get(candidate.groupJid);
      if (!identity) throw new Error("WHATSAPP_GROUP_IDENTITY_CREATE_FAILED");
      return {
        ...identity,
        parentGroupId: candidate.parentJid
          ? (identityByJid.get(candidate.parentJid)?.id ?? null)
          : null,
      };
    });
  });
}

/**
 * B1a (MF-AUD-01): register a group JID that the webhook path sees for the
 * first time, instead of silently dropping the event. The identity is created
 * as `discovered` — messages and media inventory are retained, but product
 * extraction and AI calls stay locked until the merchant verifies the group
 * (see `WhatsAppGroupStatus`). The database trigger records the registration
 * in `mena_whatsapp_group_status_events` automatically.
 *
 * Serialized through the SAME advisory lock key as
 * `reconcileWhatsAppGroupDirectory` so the webhook path and the directory-sync
 * path cannot race each other on the unique
 * (workspace_id, instance_name, group_jid) index.
 */
export async function ensureWhatsAppGroupJidIdentity(input: {
  workspaceId: string;
  ownerId: string;
  instanceName: string;
  groupJid: string;
}): Promise<{
  groupId: string;
  groupJid: string;
  status: WhatsAppGroupStatus;
} | null> {
  const groupJid = input.groupJid.trim();
  // Defensive: only WhatsApp group JIDs may auto-register. Direct chat JIDs
  // must keep their previous early-return behaviour — creating group rows for
  // customer DMs would corrupt the group directory.
  if (!groupJid.endsWith("@g.us")) return null;
  return db.transaction(async (transaction) => {
    await transaction.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${`whatsapp-group-directory:${input.workspaceId}:${input.instanceName}`}, 0)
      )
    `);
    const [existing] = await transaction
      .select({
        groupId: menaWhatsAppGroupJids.groupId,
        groupJid: menaWhatsAppGroupJids.groupJid,
        status: menaWhatsAppGroupJids.status,
      })
      .from(menaWhatsAppGroupJids)
      .where(
        and(
          eq(menaWhatsAppGroupJids.workspaceId, input.workspaceId),
          eq(menaWhatsAppGroupJids.instanceName, input.instanceName),
          eq(menaWhatsAppGroupJids.groupJid, groupJid),
        ),
      )
      .limit(1);
    if (existing) return existing;

    const groupId = randomUUID();
    const now = new Date();
    await transaction.insert(menaWhatsAppGroups).values({
      id: groupId,
      workspaceId: input.workspaceId,
      ownerId: input.ownerId,
      instanceName: input.instanceName,
      // Placeholder name from the JID local part; the next directory sync
      // (`reconcileWhatsAppGroupDirectory`) replaces it with the real group
      // name. NOT NULL means it can never wait for that sync.
      name: groupJid.split("@")[0] ?? groupJid,
      parentGroupId: null,
      createdAt: now,
      updatedAt: now,
    });
    // Feature-detected like `link_automation` in the selection-save path: on a
    // schema that predates the M1 migration there is no trust column yet and
    // registration preserves pre-M1 behaviour.
    const statusColumn = await transaction.execute(sql`
      SELECT 1 AS present FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'mena_whatsapp_group_jids'
        AND column_name = 'status'
    `);
    const hasStatusColumn =
      ((statusColumn as unknown as { rows?: unknown[] }).rows?.length ?? 0) > 0;
    await transaction.insert(menaWhatsAppGroupJids).values({
      workspaceId: input.workspaceId,
      instanceName: input.instanceName,
      groupJid,
      groupId,
      kind: "unknown",
      ...(hasStatusColumn
        ? {
            status: "discovered" as const,
            statusChangedAt: now,
            statusChangedBy: "system:webhook",
            statusReason: "first_seen",
          }
        : {}),
      createdAt: now,
      updatedAt: now,
    });
    return { groupId, groupJid, status: "discovered" as const };
  });
}

/**
 * M1 explicit trust transition (B1b). Every call is audited by the database
 * trigger; this function only validates the edge and the actor.
 *
 * Invariants encoded here (approved M1 decision, 2026-12-17):
 * - **No automatic verification, ever**: moving TO `verified` requires a
 *   `user:<id>` actor. The one grandfathering exception lives in the migration
 *   itself, not in application code.
 * - Rejection and re-open are explicit merchant/policy acts; nothing in the
 *   webhook path calls this function.
 * - Same-state writes are no-ops (no audit noise).
 *
 * `verified → rejected` is allowed as the natural merchant act of withdrawing a
 * group the same way `discovered → rejected` is; the approved transition table
 * lists it as the pair of the re-open edge.
 */
export async function setWhatsAppGroupStatus(input: {
  workspaceId: string;
  instanceName: string;
  groupJid: string;
  toStatus: WhatsAppGroupStatus;
  /** `user:<id>` for merchant acts; `system:<source>` for policy-driven ones. */
  changedBy: string;
  reason?: string | null;
}): Promise<{
  changed: boolean;
  fromStatus: WhatsAppGroupStatus | null;
  toStatus: WhatsAppGroupStatus;
}> {
  if (input.toStatus === "verified" && !input.changedBy.startsWith("user:")) {
    throw new Error("WHATSAPP_GROUP_VERIFY_REQUIRES_USER_ACTOR");
  }
  return db.transaction(async (transaction) => {
    await transaction.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${`whatsapp-group-directory:${input.workspaceId}:${input.instanceName}`}, 0)
      )
    `);
    const [current] = await transaction
      .select({ status: menaWhatsAppGroupJids.status })
      .from(menaWhatsAppGroupJids)
      .where(
        and(
          eq(menaWhatsAppGroupJids.workspaceId, input.workspaceId),
          eq(menaWhatsAppGroupJids.instanceName, input.instanceName),
          eq(menaWhatsAppGroupJids.groupJid, input.groupJid),
        ),
      )
      .limit(1);
    if (!current) throw new Error("WHATSAPP_GROUP_JID_NOT_FOUND");
    if (current.status === input.toStatus) {
      return {
        changed: false,
        fromStatus: current.status,
        toStatus: current.status,
      };
    }
    // Under the advisory lock the read above is authoritative; the WHERE guard
    // on the old status keeps the audit transition honest even if the lock is
    // ever bypassed.
    await transaction
      .update(menaWhatsAppGroupJids)
      .set({
        status: input.toStatus,
        statusChangedAt: new Date(),
        statusChangedBy: input.changedBy,
        statusReason: input.reason ?? null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(menaWhatsAppGroupJids.workspaceId, input.workspaceId),
          eq(menaWhatsAppGroupJids.instanceName, input.instanceName),
          eq(menaWhatsAppGroupJids.groupJid, input.groupJid),
          eq(menaWhatsAppGroupJids.status, current.status),
        ),
      );
    return {
      changed: true,
      fromStatus: current.status,
      toStatus: input.toStatus,
    };
  });
}

export type WhatsAppGroupTrustStatus = {
  status: "discovered" | "verified" | "rejected";
  statusReason: string | null;
  statusChangedAt: string | null;
  statusChangedBy: string | null;
};

/**
 * The trust tri-state for a set of group JIDs — the read side of M1, surfaced
 * to the merchant (دليل الواجهة): every directory row can show WHY it is
 * trusted or refused. Feature-detected like the write side, so a pre-M1 schema
 * simply returns nothing and the API omits the fields.
 */
export async function loadWhatsAppGroupTrustStatuses(input: {
  workspaceId: string;
  instanceName: string;
  groupJids: readonly string[];
  reader?: Pick<typeof db, "execute">;
}): Promise<Map<string, WhatsAppGroupTrustStatus>> {
  const out = new Map<string, WhatsAppGroupTrustStatus>();
  if (input.groupJids.length === 0) return out;
  const reader = input.reader ?? db;
  const probe = await reader.execute(sql`
    SELECT (to_regclass('mena_whatsapp_group_jids') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'mena_whatsapp_group_jids'
          AND column_name = 'status'
      )) AS active
  `);
  const probeRows =
    (probe as unknown as { rows?: Array<{ active: boolean }> }).rows ?? [];
  if (!probeRows[0]?.active) return out;
  const jidParams = sql.join(
    [...input.groupJids].map((jid) => sql`${jid}`),
    sql`, `,
  );
  const rows = await reader.execute(sql`
    SELECT group_jid, status, status_reason, status_changed_at, status_changed_by
    FROM mena_whatsapp_group_jids
    WHERE workspace_id = ${input.workspaceId}
      AND instance_name = ${input.instanceName}
      AND group_jid IN (${jidParams})
  `);
  for (const row of (
    rows as unknown as { rows?: Array<Record<string, unknown>> }
  ).rows ?? []) {
    const rawChangedAt = row.status_changed_at;
    const statusChangedAt =
      rawChangedAt instanceof Date
        ? rawChangedAt.toISOString()
        : typeof rawChangedAt === "string" &&
            !Number.isNaN(Date.parse(rawChangedAt))
          ? new Date(rawChangedAt).toISOString()
          : null;
    out.set(String(row.group_jid), {
      status: row.status as WhatsAppGroupTrustStatus["status"],
      statusReason: (row.status_reason as string | null) ?? null,
      statusChangedAt,
      statusChangedBy: (row.status_changed_by as string | null) ?? null,
    });
  }
  return out;
}
