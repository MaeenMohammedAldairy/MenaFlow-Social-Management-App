/**
 * whatsapp-sender-registry.ts
 *
 * Durable per-group sender registry (`mena_whatsapp_senders`).
 *
 * Two responsibilities:
 * 1. Persist LID <-> phone aliases observed on the same WhatsApp payload so
 *    messages stored before/after an alt-phone field was present still compare
 *    as the same author.
 * 2. Hold merchant-configured sender policy (`role`, `trust`) so a known buyer
 *    or muted sender is never auto-linked into a supplier bundle.
 */

import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  menaWhatsAppMessages,
  menaWhatsAppSenders,
  type WhatsAppSenderRole,
  type WhatsAppSenderTrust,
} from "@workspace/db/schema";
import {
  canonicalWhatsAppSenderId,
  isWhatsAppNumericLid,
  parseWhatsAppSenderIdentity,
  resolveMessageSenderId,
} from "./whatsapp-message-sender.ts";
import { isOptionalWhatsAppTableUnavailable } from "./whatsapp-content-association-logic.ts";

type SenderDb = Pick<typeof db, "insert" | "select"> & Partial<Pick<typeof db, "update">>;

export type SenderObservationInput = {
  workspaceId: string;
  ownerId: string;
  instanceName: string;
  groupId: string;
  fromMe?: unknown;
  participant?: unknown;
  participantAlt?: unknown;
  senderPn?: unknown;
  sender?: unknown;
  businessPhone?: string | null;
  displayName?: string | null;
  seenAt?: Date | null;
};

function observationIdentities(input: SenderObservationInput) {
  const all = [
    parseWhatsAppSenderIdentity(input.participant),
    parseWhatsAppSenderIdentity(input.participantAlt),
    parseWhatsAppSenderIdentity(input.senderPn),
    parseWhatsAppSenderIdentity(input.sender),
    ...(input.fromMe === true ? [parseWhatsAppSenderIdentity(input.businessPhone)] : []),
  ].filter((item): item is NonNullable<typeof item> => Boolean(item));
  const phoneDigits = all.find((item) => item.phoneDigits)?.phoneDigits ?? null;
  const lidId = all.find((item) => item.lidId)?.lidId ?? null;
  return { phoneDigits, lidId };
}

export async function recordWhatsAppSenderObservation(
  input: SenderObservationInput,
  client: SenderDb = db,
): Promise<void> {
  if (typeof (client as { insert?: unknown }).insert !== "function") return;
  // `to_regclass` returns NULL instead of raising 42P01, so probing on the
  // caller's own transaction connection never aborts the ingest transaction.
  const executor = client as unknown as {
    execute?: (query: unknown) => Promise<{ rows?: { present?: boolean }[] }>;
  };
  if (typeof executor.execute === "function") {
    try {
      const probe = await executor.execute(
        sql`select to_regclass('mena_whatsapp_senders') is not null as present`,
      );
      if (!probe.rows?.[0]?.present) return;
    } catch (error) {
      if (!isOptionalWhatsAppTableUnavailable(error)) throw error;
      return;
    }
  }
  const senderKey = resolveMessageSenderId(input, input.businessPhone);
  if (!senderKey) return;
  const { phoneDigits, lidId } = observationIdentities(input);
  const seenAt = input.seenAt && Number.isFinite(input.seenAt.getTime())
    ? input.seenAt
    : new Date();
  const displayName = input.displayName?.trim().slice(0, 255) || null;

  try {
    // Store one canonical row carrying both `phoneDigits` and `lidId`. Both
    // `getWhatsAppSenderAliasMap` and `getWhatsAppSenderPolicies` index every
    // row by `senderKey`, `phone:<digits>`, and `lid:<id>`, so inserting a
    // second twin `lid:` row would duplicate the same person in the registry.
    await client
      .insert(menaWhatsAppSenders)
      .values({
        id: randomUUID(),
        ownerId: input.ownerId,
        workspaceId: input.workspaceId,
        instanceName: input.instanceName,
        groupId: input.groupId,
        senderKey,
        phoneDigits,
        lidId,
        displayName,
        lastSeenAt: seenAt,
        updatedAt: seenAt,
      })
      .onConflictDoUpdate({
        target: [
          menaWhatsAppSenders.workspaceId,
          menaWhatsAppSenders.instanceName,
          menaWhatsAppSenders.groupId,
          menaWhatsAppSenders.senderKey,
        ],
        set: {
          phoneDigits: sql`coalesce(${phoneDigits}, ${menaWhatsAppSenders.phoneDigits})`,
          lidId: sql`coalesce(${lidId}, ${menaWhatsAppSenders.lidId})`,
          displayName: sql`coalesce(${displayName}, ${menaWhatsAppSenders.displayName})`,
          lastSeenAt: sql`greatest(${menaWhatsAppSenders.lastSeenAt}, ${seenAt})`,
          updatedAt: seenAt,
        },
      });
    // Backfill an existing historical `lid:` row if one was persisted earlier
    // before the alt-phone was known, without inserting a new duplicate twin.
    if (lidId && phoneDigits && senderKey !== `lid:${lidId}` && typeof client.update === "function") {
      await client
        .update(menaWhatsAppSenders)
        .set({
          phoneDigits: sql`coalesce(${menaWhatsAppSenders.phoneDigits}, ${phoneDigits})`,
          displayName: sql`coalesce(${displayName}, ${menaWhatsAppSenders.displayName})`,
          lastSeenAt: sql`greatest(${menaWhatsAppSenders.lastSeenAt}, ${seenAt})`,
          updatedAt: seenAt,
        })
        .where(and(
          eq(menaWhatsAppSenders.workspaceId, input.workspaceId),
          eq(menaWhatsAppSenders.instanceName, input.instanceName),
          eq(menaWhatsAppSenders.groupId, input.groupId),
          eq(menaWhatsAppSenders.senderKey, `lid:${lidId}`),
        ));
    }
  } catch (error) {
    if (!isOptionalWhatsAppTableUnavailable(error)) throw error;
  }
}

/**
 * `lid:<id>` -> `phone:<digits>` (and reverse) for `sameWhatsAppSender`.
 * Scoped to workspace + instance + group so a reused LID id in another group
 * can never alias two unrelated people together.
 */
export async function getWhatsAppSenderAliasMap(
  workspaceId: string,
  instanceName?: string,
  groupId?: string,
): Promise<Map<string, string>> {
  let rows: { phoneDigits: string | null; lidId: string | null }[];
  try {
    rows = await db
      .select({
        phoneDigits: menaWhatsAppSenders.phoneDigits,
        lidId: menaWhatsAppSenders.lidId,
      })
      .from(menaWhatsAppSenders)
      .where(and(
        eq(menaWhatsAppSenders.workspaceId, workspaceId),
        ...(instanceName ? [eq(menaWhatsAppSenders.instanceName, instanceName)] : []),
        ...(groupId ? [eq(menaWhatsAppSenders.groupId, groupId)] : []),
        isNotNull(menaWhatsAppSenders.phoneDigits),
        isNotNull(menaWhatsAppSenders.lidId),
      ));
  } catch (error) {
    if (!isOptionalWhatsAppTableUnavailable(error)) throw error;
    return new Map();
  }
  const map = new Map<string, string>();
  for (const row of rows) {
    if (!row.phoneDigits || !row.lidId) continue;
    map.set(`lid:${row.lidId}`, `phone:${row.phoneDigits}`);
    map.set(`phone:${row.phoneDigits}`, `phone:${row.phoneDigits}`);
  }
  return map;
}

/**
 * The registry's answer about a numeric LID: who it is, and what to call them.
 *
 * Both halves come from one query because they are the same question. The LID
 * arrives in `pushName` — a number where a name belongs — so resolving the
 * identity without resolving the name is what left 984 messages attributed to
 * `phone:…` while still displaying a bare 14–15 digit number to the merchant.
 */
export type WhatsAppNumericLidIdentity = {
  /** `phone:<digits>`, `lid:<id>`, or null when this group cannot say. */
  senderId: string | null;
  /** The registry's display name for that LID, when it knows exactly one. */
  displayName: string | null;
};

/**
 * A display name is prose. A LID written in a name column is an identity that
 * has not been resolved yet, and choosing between two recorded names would be a
 * guess — so an ambiguous or numeric-only set resolves to `null`, never to one
 * of them.
 */
export function whatsAppRegistryDisplayName(
  rows: readonly { displayName?: string | null }[],
): string | null {
  const names = new Set<string>();
  for (const row of rows) {
    const name = typeof row.displayName === "string" ? row.displayName.trim() : "";
    if (!name || isWhatsAppNumericLid(name)) continue;
    names.add(name);
  }
  return names.size === 1 ? [...names][0]! : null;
}

/**
 * Resolve a sender — and the name to show for them — when Evolution's history
 * endpoint omits `key.participant` and puts the raw 14–15 digit LID into
 * `pushName` (`senderName`).
 *
 * The sender ID is returned only when the exact
 * `(workspaceId, instanceName, groupId)` registry resolves to a single
 * unambiguous `phone:<digits>` (or, if no phone has ever been observed for that
 * LID in this group, `lid:<digits>`). The name is independent of that: a LID
 * whose phone is still unknown can already have a name, and a LID with a known
 * phone may have none. `null` means "nothing better than the number".
 */
export async function resolveWhatsAppSenderByNumericLidIdentity(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
  numericLid: string;
}): Promise<WhatsAppNumericLidIdentity | null> {
  const trimmed = input.numericLid.trim();
  if (!isWhatsAppNumericLid(trimmed)) return null;
  let rows: {
    senderKey: string;
    phoneDigits: string | null;
    displayName: string | null;
  }[];
  try {
    rows = await db
      .select({
        senderKey: menaWhatsAppSenders.senderKey,
        phoneDigits: menaWhatsAppSenders.phoneDigits,
        displayName: menaWhatsAppSenders.displayName,
      })
      .from(menaWhatsAppSenders)
      .where(and(
        eq(menaWhatsAppSenders.workspaceId, input.workspaceId),
        eq(menaWhatsAppSenders.instanceName, input.instanceName),
        eq(menaWhatsAppSenders.groupId, input.groupId),
        eq(menaWhatsAppSenders.lidId, trimmed),
      ));
  } catch (error) {
    if (!isOptionalWhatsAppTableUnavailable(error)) throw error;
    return null;
  }
  if (rows.length === 0) return null;
  const distinctPhones = new Set(
    rows
      .map((row) => row.phoneDigits)
      .filter((phone): phone is string => Boolean(phone)),
  );
  const lidKey = `lid:${trimmed}`;
  const senderId =
    distinctPhones.size === 1
      ? `phone:${[...distinctPhones][0]}`
      : distinctPhones.size > 1
        ? null
        : rows.some((row) => row.senderKey === lidKey)
          ? lidKey
          : null;
  return { senderId, displayName: whatsAppRegistryDisplayName(rows) };
}

/** The identity alone, for callers that only need to compare authors. */
export async function resolveWhatsAppSenderByNumericLid(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
  numericLid: string;
}): Promise<string | null> {
  const identity = await resolveWhatsAppSenderByNumericLidIdentity(input);
  return identity?.senderId ?? null;
}

export type SenderPolicy = {
  senderKey: string;
  role: WhatsAppSenderRole;
  trust: WhatsAppSenderTrust;
};

export async function getWhatsAppSenderPolicies(
  workspaceId: string,
  instanceName: string,
  groupId: string,
): Promise<Map<string, SenderPolicy>> {
  let rows: {
    senderKey: string;
    lidId: string | null;
    phoneDigits: string | null;
    role: WhatsAppSenderRole;
    trust: WhatsAppSenderTrust;
  }[];
  try {
    rows = await db
      .select({
        senderKey: menaWhatsAppSenders.senderKey,
        lidId: menaWhatsAppSenders.lidId,
        phoneDigits: menaWhatsAppSenders.phoneDigits,
        role: menaWhatsAppSenders.role,
        trust: menaWhatsAppSenders.trust,
      })
      .from(menaWhatsAppSenders)
      .where(and(
        eq(menaWhatsAppSenders.workspaceId, workspaceId),
        eq(menaWhatsAppSenders.instanceName, instanceName),
        eq(menaWhatsAppSenders.groupId, groupId),
      ));
  } catch (error) {
    if (!isOptionalWhatsAppTableUnavailable(error)) throw error;
    return new Map();
  }
  const result = new Map<string, SenderPolicy>();
  const setMerged = (key: string, next: SenderPolicy) => {
    const prior = result.get(key);
    result.set(
      key,
      prior
        ? {
            senderKey: prior.senderKey.startsWith("phone:") ? prior.senderKey : next.senderKey,
            role: mergeSenderRole(prior.role, next.role),
            trust: mergeSenderTrust(prior.trust, next.trust),
          }
        : next,
    );
  };
  for (const row of rows) {
    const policy: SenderPolicy = { senderKey: row.senderKey, role: row.role, trust: row.trust };
    setMerged(row.senderKey, policy);
    if (row.lidId) setMerged(`lid:${row.lidId}`, policy);
    if (row.phoneDigits) setMerged(`phone:${row.phoneDigits}`, policy);
  }
  return result;
}

export function senderPolicyBlocksAutoLink(
  rawSenderId: string | null | undefined,
  policies: ReadonlyMap<string, SenderPolicy> | undefined,
): boolean {
  if (!policies || policies.size === 0) return false;
  const key = canonicalWhatsAppSenderId(rawSenderId);
  if (!key) return false;
  const policy = policies.get(key);
  return Boolean(policy && (policy.role === "buyer" || policy.trust === "muted"));
}

const ROLE_PRIORITY: Record<WhatsAppSenderRole, number> = {
  unknown: 0,
  supplier: 1,
  buyer: 2,
};
const TRUST_PRIORITY: Record<WhatsAppSenderTrust, number> = {
  normal: 0,
  trusted: 1,
  muted: 2,
};

function mergeSenderRole(left: WhatsAppSenderRole, right: WhatsAppSenderRole): WhatsAppSenderRole {
  return ROLE_PRIORITY[right] > ROLE_PRIORITY[left] ? right : left;
}

function mergeSenderTrust(left: WhatsAppSenderTrust, right: WhatsAppSenderTrust): WhatsAppSenderTrust {
  return TRUST_PRIORITY[right] > TRUST_PRIORITY[left] ? right : left;
}

/**
 * Collapse historical `phone:` + `lid:` twin rows representing the same human
 * into one canonical entry (preferring the `phone:` key, keeping the most
 * explicit/conservative policy, non-empty displayName, and latest lastSeenAt).
 */
export function dedupeWhatsAppSenderRows<
  T extends {
    senderKey: string;
    phoneDigits: string | null;
    lidId: string | null;
    displayName: string | null;
    role: WhatsAppSenderRole;
    trust: WhatsAppSenderTrust;
    lastSeenAt: Date | null;
    updatedAt: Date;
  },
>(rows: readonly T[]): T[] {
  const lidToPhone = new Map<string, string>();
  for (const row of rows) {
    if (row.lidId && row.phoneDigits) {
      lidToPhone.set(row.lidId, row.phoneDigits);
    }
  }
  const byIdentity = new Map<string, T>();
  const keyFor = (row: T) => {
    const resolvedPhone = row.phoneDigits ?? (row.lidId ? lidToPhone.get(row.lidId) ?? null : null);
    if (resolvedPhone) return `phone:${resolvedPhone}`;
    if (row.lidId) return `lid:${row.lidId}`;
    return row.senderKey;
  };

  // Prefer canonical `phone:` rows as the base record.
  const ordered = [...rows].sort((a, b) => {
    const aPhone = a.senderKey.startsWith("phone:") ? 0 : 1;
    const bPhone = b.senderKey.startsWith("phone:") ? 0 : 1;
    return aPhone - bPhone || a.senderKey.localeCompare(b.senderKey);
  });
  for (const row of ordered) {
    const key = keyFor(row);
    const existing = byIdentity.get(key);
    if (!existing) {
      byIdentity.set(key, { ...row });
      continue;
    }
    byIdentity.set(key, {
      ...existing,
      phoneDigits: existing.phoneDigits ?? row.phoneDigits,
      lidId: existing.lidId ?? row.lidId,
      displayName: existing.displayName?.trim() ? existing.displayName : row.displayName,
      role: mergeSenderRole(existing.role, row.role),
      trust: mergeSenderTrust(existing.trust, row.trust),
      lastSeenAt:
        !existing.lastSeenAt
          ? row.lastSeenAt
          : !row.lastSeenAt
            ? existing.lastSeenAt
            : existing.lastSeenAt >= row.lastSeenAt
              ? existing.lastSeenAt
              : row.lastSeenAt,
      updatedAt: existing.updatedAt >= row.updatedAt ? existing.updatedAt : row.updatedAt,
    });
  }
  return [...byIdentity.values()].sort((a, b) => a.senderKey.localeCompare(b.senderKey));
}

export async function listWhatsAppGroupSenders(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
}) {
  const rows = await db
    .select()
    .from(menaWhatsAppSenders)
    .where(and(
      eq(menaWhatsAppSenders.workspaceId, input.workspaceId),
      eq(menaWhatsAppSenders.instanceName, input.instanceName),
      eq(menaWhatsAppSenders.groupId, input.groupId),
    ))
    .orderBy(asc(menaWhatsAppSenders.senderKey));
  const senders = dedupeWhatsAppSenderRows(rows);
  if (!senders.length) return [];
  const m = menaWhatsAppMessages;
  const counts = await db.select({ sender: m.senderId, total: sql<number>`count(*)::int` })
    .from(m).where(and(
      eq(m.workspaceId, input.workspaceId), eq(m.instanceName, input.instanceName),
      eq(m.groupId, input.groupId), isNotNull(m.senderId),
    )).groupBy(m.senderId);
  // Resolve aliases before summing; the registry may contain both phone and LID rows.
  const aliases = new Map<string, string>(rows.flatMap(row => row.lidId && row.phoneDigits
    ? [[`lid:${row.lidId}`, `phone:${row.phoneDigits}`] as const] : []));
  const totals = new Map<string, number>();
  for (const { sender, total } of counts) {
    const id = canonicalWhatsAppSenderId(sender);
    if (!id) continue;
    const key = aliases.get(id) ?? id;
    totals.set(key, (totals.get(key) ?? 0) + total);
  }
  return senders.map(sender => ({
    ...sender,
    messageCount: totals.get(sender.phoneDigits ? `phone:${sender.phoneDigits}`
      : sender.lidId ? `lid:${sender.lidId}` : sender.senderKey) ?? 0,
  }));
}

export async function updateWhatsAppSenderPolicy(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
  senderId: string;
  ownerId: string;
  role?: WhatsAppSenderRole;
  trust?: WhatsAppSenderTrust;
}): Promise<typeof menaWhatsAppSenders.$inferSelect | null> {
  const parsed = parseWhatsAppSenderIdentity(input.senderId);
  if (!parsed) return null;
  const candidates = [...new Set([
    parsed.canonical,
    input.senderId.trim(),
    ...(parsed.phoneDigits ? [`${parsed.phoneDigits}@s.whatsapp.net`] : []),
    ...(parsed.lidId ? [`${parsed.lidId}@lid`] : []),
  ])];
  const existing = await db
    .select()
    .from(menaWhatsAppSenders)
    .where(and(
      eq(menaWhatsAppSenders.workspaceId, input.workspaceId),
      eq(menaWhatsAppSenders.instanceName, input.instanceName),
      eq(menaWhatsAppSenders.groupId, input.groupId),
    ));
  const matches = existing.filter((row) =>
    candidates.includes(row.senderKey) ||
    (parsed.phoneDigits !== null && row.phoneDigits === parsed.phoneDigits) ||
    (parsed.lidId !== null && row.lidId === parsed.lidId),
  );
  const primary = matches.find((row) => row.senderKey === parsed.canonical) ?? matches[0] ?? null;
  const role = input.role ?? primary?.role ?? "unknown";
  const trust = input.trust ?? primary?.trust ?? "normal";

  if (!primary) {
    const [created] = await db
      .insert(menaWhatsAppSenders)
      .values({
        id: randomUUID(),
        ownerId: input.ownerId,
        workspaceId: input.workspaceId,
        instanceName: input.instanceName,
        groupId: input.groupId,
        senderKey: parsed.canonical,
        phoneDigits: parsed.phoneDigits,
        lidId: parsed.lidId,
        role,
        trust,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [
          menaWhatsAppSenders.workspaceId,
          menaWhatsAppSenders.instanceName,
          menaWhatsAppSenders.groupId,
          menaWhatsAppSenders.senderKey,
        ],
        set: { role, trust, updatedAt: new Date() },
      })
      .returning();
    return created ?? null;
  }

  const ids = matches.map((row) => row.id);
  if (ids.length > 0) {
    await db
      .update(menaWhatsAppSenders)
      .set({ role, trust, updatedAt: new Date() })
      .where(and(
        eq(menaWhatsAppSenders.workspaceId, input.workspaceId),
        inArray(menaWhatsAppSenders.id, ids),
      ));
  }
  const [updated] = await db
    .select()
    .from(menaWhatsAppSenders)
    .where(and(
      eq(menaWhatsAppSenders.workspaceId, input.workspaceId),
      eq(menaWhatsAppSenders.id, primary.id),
    ));
  return updated ?? null;
}
