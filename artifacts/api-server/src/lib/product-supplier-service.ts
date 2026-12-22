/**
 * product-supplier-service.ts
 *
 * Resolves the workspace-level supplier behind one extracted offer.
 *
 * WhatsApp reports one person as `phone:<digits>`, `lid:<id>`, a raw JID, or a
 * legacy label depending on the payload. The per-group sender registry already
 * records which phone and LID were observed together; this service uses that
 * evidence to keep one supplier per workspace instead of minting a new row for
 * every spelling/group. Group memberships preserve the concrete sender key
 * that was actually seen in each group.
 *
 * Resolution is lazy (during extraction persistence) rather than on every
 * ingested chat message: a supplier row is only needed once that sender has
 * produced a product offer.
 */

import { randomUUID } from "node:crypto";

import { and, eq, or } from "drizzle-orm";
import {
  db,
  menaProductSupplierGroupMemberships,
  menaProductSuppliers,
  menaWhatsAppSenders,
} from "@workspace/db";
import { parseWhatsAppSenderIdentity } from "./whatsapp-message-sender.ts";
import { supplierIdentityKeyFromSender } from "./product-supplier-policy.ts";

type SupplierClient = Pick<typeof db, "select" | "insert" | "update">;

export type ResolvedProductSupplier = {
  supplierId: string;
  identityKey: string;
  phoneDigits: string | null;
  lidId: string | null;
  created: boolean;
};

const ROLE_PRIORITY: Record<string, number> = {
  unknown: 0,
  supplier: 1,
  buyer: 2,
};

const TRUST_PRIORITY: Record<string, number> = {
  normal: 0,
  trusted: 1,
  muted: 2,
};

function mergeRole(left: string, right: string | null | undefined): string {
  if (!right) return left;
  return (ROLE_PRIORITY[right] ?? 0) > (ROLE_PRIORITY[left] ?? 0)
    ? right
    : left;
}

function mergeTrust(left: string, right: string | null | undefined): string {
  if (!right) return left;
  return (TRUST_PRIORITY[right] ?? 0) > (TRUST_PRIORITY[left] ?? 0)
    ? right
    : left;
}

function laterDate(
  left: Date | null | undefined,
  right: Date | null | undefined,
): Date | null {
  if (!left) return right ?? null;
  if (!right) return left;
  return left >= right ? left : right;
}

export type ProductOfferSenderMessage = {
  id: string;
  senderId?: string | null;
  senderName?: string | null;
  instanceName?: string | null;
  groupId?: string | null;
  messageTimestamp?: Date | string | null;
  fromMe?: boolean | null;
};

/**
 * Picks the sender who authored most of one candidate's source messages.
 * Ties keep the earliest candidate source, so a caption and its photos stay
 * with the account that posted the offer rather than a later reply.
 */
export function selectPrimaryProductOfferSender(
  messages: readonly ProductOfferSenderMessage[],
): {
  senderId: string;
  senderName: string | null;
  instanceName: string | null;
  groupId: string | null;
  seenAt: Date | null;
  productMessageCount: number;
} | null {
  type Bucket = {
    senderId: string;
    senderName: string | null;
    instanceName: string | null;
    groupId: string | null;
    seenAt: Date | null;
    count: number;
    firstIndex: number;
  };
  const buckets = new Map<string, Bucket>();
  messages.forEach((message, index) => {
    const parsed = parseWhatsAppSenderIdentity(message.senderId);
    if (!parsed) return;
    const seenAt =
      message.messageTimestamp instanceof Date
        ? message.messageTimestamp
        : message.messageTimestamp
          ? new Date(message.messageTimestamp)
          : null;
    const existing = buckets.get(parsed.canonical);
    if (!existing) {
      buckets.set(parsed.canonical, {
        senderId: parsed.canonical,
        senderName: message.senderName?.trim() || null,
        instanceName: message.instanceName ?? null,
        groupId: message.groupId ?? null,
        seenAt,
        count: 1,
        firstIndex: index,
      });
      return;
    }
    existing.count += 1;
    existing.senderName ??= message.senderName?.trim() || null;
    existing.seenAt = laterDate(existing.seenAt, seenAt);
  });
  const ranked = [...buckets.values()].sort(
    (a, b) => b.count - a.count || a.firstIndex - b.firstIndex,
  );
  const top = ranked[0];
  if (!top) return null;
  return {
    senderId: top.senderId,
    senderName: top.senderName,
    instanceName: top.instanceName,
    groupId: top.groupId,
    seenAt: top.seenAt,
    productMessageCount: top.count,
  };
}

export async function resolveOrCreateProductSupplier(
  client: SupplierClient,
  input: {
    ownerId: string;
    workspaceId: string;
    instanceName?: string | null;
    groupId?: string | null;
    senderId: string | null | undefined;
    senderName?: string | null;
    seenAt?: Date | null;
    productMessageCount?: number;
  },
): Promise<ResolvedProductSupplier | null> {
  const parsed = parseWhatsAppSenderIdentity(input.senderId);
  if (!parsed) return null;
  const canonicalSenderKey = parsed.canonical;
  const delta =
    typeof input.productMessageCount === "number" &&
    Number.isFinite(input.productMessageCount) &&
    input.productMessageCount > 0
      ? Math.floor(input.productMessageCount)
      : 1;
  const seenAt =
    input.seenAt && Number.isFinite(input.seenAt.getTime())
      ? input.seenAt
      : new Date();
  const displayName = input.senderName?.trim().slice(0, 255) || null;

  const registryConditions = [
    eq(menaWhatsAppSenders.senderKey, canonicalSenderKey),
  ];
  if (parsed.phoneDigits) {
    registryConditions.push(
      eq(menaWhatsAppSenders.phoneDigits, parsed.phoneDigits),
    );
  }
  if (parsed.lidId) {
    registryConditions.push(eq(menaWhatsAppSenders.lidId, parsed.lidId));
  }
  let registryRows: Array<{
    senderKey: string;
    phoneDigits: string | null;
    lidId: string | null;
    displayName: string | null;
    role: string;
    trust: string;
  }> = [];
  try {
    registryRows = await client
      .select({
        senderKey: menaWhatsAppSenders.senderKey,
        phoneDigits: menaWhatsAppSenders.phoneDigits,
        lidId: menaWhatsAppSenders.lidId,
        displayName: menaWhatsAppSenders.displayName,
        role: menaWhatsAppSenders.role,
        trust: menaWhatsAppSenders.trust,
      })
      .from(menaWhatsAppSenders)
      .where(
        and(
          eq(menaWhatsAppSenders.workspaceId, input.workspaceId),
          ...(input.instanceName
            ? [eq(menaWhatsAppSenders.instanceName, input.instanceName)]
            : []),
          or(...registryConditions),
        ),
      )
      .limit(20);
  } catch {
    registryRows = [];
  }

  const distinctPhones = [
    ...new Set(
      registryRows
        .map((row) => row.phoneDigits)
        .filter((value): value is string => Boolean(value)),
    ),
  ];
  const distinctLids = [
    ...new Set(
      registryRows
        .map((row) => row.lidId)
        .filter((value): value is string => Boolean(value)),
    ),
  ];
  const phoneDigits =
    parsed.phoneDigits ??
    (distinctPhones.length === 1 ? distinctPhones[0]! : null);
  const lidId =
    parsed.lidId ?? (distinctLids.length === 1 ? distinctLids[0]! : null);
  const identityKey =
    supplierIdentityKeyFromSender({
      phoneDigits,
      lidId,
      senderKey: canonicalSenderKey,
      senderId: input.senderId ?? null,
    }) ?? canonicalSenderKey;

  let role = "unknown";
  let trust = "normal";
  for (const row of registryRows) {
    role = mergeRole(role, row.role);
    trust = mergeTrust(trust, row.trust);
  }
  const registryDisplayName =
    displayName ??
    registryRows.find((row) => row.displayName?.trim())?.displayName?.trim() ??
    null;

  const supplierConditions = [
    eq(menaProductSuppliers.identityKey, identityKey),
  ];
  if (phoneDigits) {
    supplierConditions.push(eq(menaProductSuppliers.phoneDigits, phoneDigits));
  }
  if (lidId) {
    supplierConditions.push(eq(menaProductSuppliers.lidId, lidId));
  }
  const existingRows = await client
    .select({
      id: menaProductSuppliers.id,
      identityKey: menaProductSuppliers.identityKey,
      phoneDigits: menaProductSuppliers.phoneDigits,
      lidId: menaProductSuppliers.lidId,
      displayName: menaProductSuppliers.displayName,
      role: menaProductSuppliers.role,
      trust: menaProductSuppliers.trust,
      productMessageCount: menaProductSuppliers.productMessageCount,
      lastSeenAt: menaProductSuppliers.lastSeenAt,
    })
    .from(menaProductSuppliers)
    .where(
      and(
        eq(menaProductSuppliers.workspaceId, input.workspaceId),
        or(...supplierConditions),
      ),
    )
    .limit(10);
  const existing =
    existingRows.find((row) => row.identityKey === identityKey) ??
    (phoneDigits
      ? existingRows.find((row) => row.phoneDigits === phoneDigits)
      : undefined) ??
    (lidId ? existingRows.find((row) => row.lidId === lidId) : undefined) ??
    existingRows[0];

  let supplierId: string;
  let created = false;
  let resolvedPhone = phoneDigits;
  let resolvedLid = lidId;
  let resolvedIdentityKey = identityKey;
  if (!existing) {
    supplierId = randomUUID();
    created = true;
    await client.insert(menaProductSuppliers).values({
      id: supplierId,
      ownerId: input.ownerId,
      workspaceId: input.workspaceId,
      identityKey,
      phoneDigits,
      lidId,
      displayName: registryDisplayName,
      role: role as typeof menaProductSuppliers.$inferInsert.role,
      trust: trust as typeof menaProductSuppliers.$inferInsert.trust,
      productMessageCount: delta,
      lastSeenAt: seenAt,
      updatedAt: seenAt,
    });
  } else {
    supplierId = existing.id;
    resolvedPhone = existing.phoneDigits ?? phoneDigits;
    resolvedLid = existing.lidId ?? lidId;
    // A supplier first seen by LID only graduates to its phone identity once
    // the registry proves the twin. Updating the key here is the merge: later
    // LID-only and phone-only observations both resolve to this one row.
    if (!existing.phoneDigits && phoneDigits) {
      resolvedIdentityKey = `phone:${phoneDigits}`;
    } else {
      resolvedIdentityKey = existing.identityKey;
    }
    await client
      .update(menaProductSuppliers)
      .set({
        identityKey: resolvedIdentityKey,
        phoneDigits: resolvedPhone,
        lidId: resolvedLid,
        displayName: existing.displayName?.trim()
          ? existing.displayName
          : registryDisplayName,
        role: mergeRole(
          existing.role,
          role,
        ) as typeof menaProductSuppliers.$inferInsert.role,
        trust: mergeTrust(
          existing.trust,
          trust,
        ) as typeof menaProductSuppliers.$inferInsert.trust,
        productMessageCount: (existing.productMessageCount ?? 0) + delta,
        lastSeenAt: laterDate(existing.lastSeenAt, seenAt),
        updatedAt: seenAt,
      })
      .where(
        and(
          eq(menaProductSuppliers.workspaceId, input.workspaceId),
          eq(menaProductSuppliers.id, supplierId),
        ),
      );
  }

  if (input.instanceName && input.groupId) {
    const [membership] = await client
      .select({
        id: menaProductSupplierGroupMemberships.id,
        phoneDigits: menaProductSupplierGroupMemberships.phoneDigits,
        lidId: menaProductSupplierGroupMemberships.lidId,
        displayName: menaProductSupplierGroupMemberships.displayName,
        role: menaProductSupplierGroupMemberships.role,
        trust: menaProductSupplierGroupMemberships.trust,
        productMessageCount:
          menaProductSupplierGroupMemberships.productMessageCount,
        lastSeenAt: menaProductSupplierGroupMemberships.lastSeenAt,
      })
      .from(menaProductSupplierGroupMemberships)
      .where(
        and(
          eq(
            menaProductSupplierGroupMemberships.workspaceId,
            input.workspaceId,
          ),
          eq(menaProductSupplierGroupMemberships.supplierId, supplierId),
          eq(
            menaProductSupplierGroupMemberships.instanceName,
            input.instanceName,
          ),
          eq(menaProductSupplierGroupMemberships.groupId, input.groupId),
          eq(menaProductSupplierGroupMemberships.senderKey, canonicalSenderKey),
        ),
      )
      .limit(1);
    if (!membership) {
      await client.insert(menaProductSupplierGroupMemberships).values({
        id: randomUUID(),
        ownerId: input.ownerId,
        workspaceId: input.workspaceId,
        supplierId,
        instanceName: input.instanceName,
        groupId: input.groupId,
        senderKey: canonicalSenderKey,
        senderId: input.senderId ?? null,
        phoneDigits: resolvedPhone,
        lidId: resolvedLid,
        displayName: registryDisplayName,
        role: role as typeof menaProductSupplierGroupMemberships.$inferInsert.role,
        trust:
          trust as typeof menaProductSupplierGroupMemberships.$inferInsert.trust,
        productMessageCount: delta,
        lastSeenAt: seenAt,
        updatedAt: seenAt,
      });
    } else {
      await client
        .update(menaProductSupplierGroupMemberships)
        .set({
          senderId: input.senderId ?? null,
          phoneDigits: membership.phoneDigits ?? resolvedPhone,
          lidId: membership.lidId ?? resolvedLid,
          displayName: membership.displayName?.trim()
            ? membership.displayName
            : registryDisplayName,
          role: mergeRole(
            membership.role,
            role,
          ) as typeof menaProductSupplierGroupMemberships.$inferInsert.role,
          trust: mergeTrust(
            membership.trust,
            trust,
          ) as typeof menaProductSupplierGroupMemberships.$inferInsert.trust,
          productMessageCount: (membership.productMessageCount ?? 0) + delta,
          lastSeenAt: laterDate(membership.lastSeenAt, seenAt),
          updatedAt: seenAt,
        })
        .where(
          and(
            eq(
              menaProductSupplierGroupMemberships.workspaceId,
              input.workspaceId,
            ),
            eq(menaProductSupplierGroupMemberships.id, membership.id),
          ),
        );
    }
  }

  return {
    supplierId,
    identityKey: resolvedIdentityKey,
    phoneDigits: resolvedPhone,
    lidId: resolvedLid,
    created,
  };
}
