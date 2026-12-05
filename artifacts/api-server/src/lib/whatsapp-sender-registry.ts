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
  menaWhatsAppSenders,
  type WhatsAppSenderRole,
  type WhatsAppSenderTrust,
} from "@workspace/db/schema";
import {
  canonicalWhatsAppSenderId,
  parseWhatsAppSenderIdentity,
  resolveMessageSenderId,
} from "./whatsapp-message-sender.ts";

type SenderDb = Pick<typeof db, "insert" | "select">;

/**
 * Optional-enrichment guard: during a rolling deploy before the migration has
 * run (`42P01`) or in unit tests with a minimal in-memory query fake, alias /
 * policy enrichment is skipped rather than breaking canonical sender checks.
 * Every other database error is rethrown.
 */
function isOptionalTableUnavailable(error: unknown): boolean {
  const code = (error as { code?: string; cause?: { code?: string } } | null)?.code ??
    (error as { cause?: { code?: string } } | null)?.cause?.code;
  return code === "42P01" || error instanceof TypeError;
}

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
      if (!isOptionalTableUnavailable(error)) throw error;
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

  const keys = new Set<string>([senderKey]);
  // Persist the LID twin as well so a historical row stored under `lid:...`
  // resolves through the alias map to this phone.
  if (lidId && phoneDigits) keys.add(`lid:${lidId}`);

  try {
    for (const key of keys) {
      await client
        .insert(menaWhatsAppSenders)
        .values({
          id: randomUUID(),
          ownerId: input.ownerId,
          workspaceId: input.workspaceId,
          instanceName: input.instanceName,
          groupId: input.groupId,
          senderKey: key,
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
    }
  } catch (error) {
    if (!isOptionalTableUnavailable(error)) throw error;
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
    if (!isOptionalTableUnavailable(error)) throw error;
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
    if (!isOptionalTableUnavailable(error)) throw error;
    return new Map();
  }
  const result = new Map<string, SenderPolicy>();
  for (const row of rows) {
    const policy: SenderPolicy = { senderKey: row.senderKey, role: row.role, trust: row.trust };
    result.set(row.senderKey, policy);
    if (row.lidId) result.set(`lid:${row.lidId}`, policy);
    if (row.phoneDigits) result.set(`phone:${row.phoneDigits}`, policy);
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

export async function listWhatsAppGroupSenders(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
}): Promise<(typeof menaWhatsAppSenders.$inferSelect)[]> {
  return db
    .select()
    .from(menaWhatsAppSenders)
    .where(and(
      eq(menaWhatsAppSenders.workspaceId, input.workspaceId),
      eq(menaWhatsAppSenders.instanceName, input.instanceName),
      eq(menaWhatsAppSenders.groupId, input.groupId),
    ))
    .orderBy(asc(menaWhatsAppSenders.senderKey));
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
