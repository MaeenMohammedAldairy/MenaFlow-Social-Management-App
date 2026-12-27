import { createHash } from "node:crypto";
import { isConfirmedWhatsAppMediaGroupSource, whatsappScopedAlbumKey } from "./whatsapp-album-relations.ts";

/**
 * `accepted`: confirmed bundle edge.
 * `rejected`: hard exclusion between two components (blocks inferred merges).
 * `dismissed`: reversible "hide this suggestion" — never suggested/auto-linked
 * again, but does NOT poison transitive merges of otherwise valid components.
 * Every non-accepted decision can be changed or cleared (`reset`) by a human.
 */
export type WhatsAppContentAssociationDecision = "accepted" | "rejected" | "dismissed";

type AssociationEdge = {
  leftMessageId: string;
  rightMessageId: string;
  decision: WhatsAppContentAssociationDecision;
};

/**
 * The part of a suggestion's evidence a decision can record: the rule that
 * fired, the confidence it reported, and the rest of the blob (matched words,
 * codes, coverage, note, cause, gap).
 *
 * Structural rather than imported so this module stays free of the heavier
 * suggestion/vision imports, and so a caller can pass a partial blob.
 */
export type WhatsAppAssociationEvidenceLike = {
  rule?: string | null;
  confidence?: number | null;
  [key: string]: unknown;
};

export type WhatsAppAssociationEvidenceColumns = {
  evidence: Record<string, unknown> | null;
  confidence: number | null;
  rule: string | null;
};

/**
 * What to store alongside a decision so the decision can still be explained
 * later — the fields written to `evidence`, `confidence` and `rule`.
 *
 * Only an *acceptance* carries why-two-messages-belong-together: a rejected or
 * dismissed pair has no such justification, and clearing the columns on one is
 * deliberate — a merchant who overturns an automatic link must not leave the
 * machine's reasons attached to a link that no longer exists.
 *
 * Everything is nullable and total: a blob with a missing/NaN confidence or an
 * empty rule still records whatever it does have, and no blob records nothing.
 * Storing a half-filled reason beats throwing away the acceptance path because
 * a diagnostic field was absent.
 */
export function whatsappAssociationEvidenceColumns(
  decision: WhatsAppContentAssociationDecision,
  evidence?: WhatsAppAssociationEvidenceLike | null,
): WhatsAppAssociationEvidenceColumns {
  if (decision !== "accepted" || !evidence) {
    return { evidence: null, confidence: null, rule: null };
  }
  const rule =
    typeof evidence.rule === "string" && evidence.rule.trim() !== ""
      ? evidence.rule.trim()
      : null;
  const confidence =
    typeof evidence.confidence === "number" && Number.isFinite(evidence.confidence)
      ? Math.min(1, Math.max(0, evidence.confidence))
      : null;
  // JSON round-trip rather than the object itself: the column is `jsonb`, so
  // `undefined` members and `NaN`s must not reach the driver, which would either
  // reject the row or write an invalid JSON literal and fail the whole link.
  let payload: Record<string, unknown> | null = null;
  try {
    const serialized = JSON.stringify(evidence);
    payload =
      serialized && serialized !== "{}"
        ? (JSON.parse(serialized) as Record<string, unknown>)
        : null;
  } catch {
    payload = null;
  }
  return { evidence: payload, confidence, rule };
}

export function areWhatsAppMessagesInSameContentScope(
  first: {
    workspaceId: string;
    ownerId: string;
    instanceName: string;
    groupId: string | null;
    groupJid: string;
  },
  second: {
    workspaceId: string;
    ownerId: string;
    instanceName: string;
    groupId: string | null;
    groupJid: string;
  },
): boolean {
  return Boolean(
    first.groupId &&
      first.workspaceId === second.workspaceId &&
      first.ownerId === second.ownerId &&
      first.instanceName === second.instanceName &&
      first.groupId === second.groupId &&
      first.groupJid === second.groupJid,
  );
}

/** Deterministic identity for a newly accepted product bundle. */
export function whatsappProductBundleId(scope: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
}, messageIds: readonly string[]): string {
  // Replayed webhooks and reversed decision order must resolve to the same id.
  const ordered = [...new Set(messageIds)].sort();
  const identity = createHash("sha256")
    .update(`${scope.workspaceId}\u0000${scope.instanceName}\u0000${scope.groupId}\u0000`)
    .update(ordered.join("\u0000"))
    .digest("hex")
    .slice(0, 24);
  return `bundle-${identity}`;
}

/**
 * The identity an extracted product group is stored under.
 *
 * Extraction used to key a suggestion by the *message ids it read*, so the same
 * offer written across four messages had four possible keys and any regrouping
 * minted a fifth — which is how one album became three review cards, and how a
 * second version of the same group could never be written (a unique index on
 * that key blocked it). Keying by the group instead — the bundle id once an
 * association is accepted, the WhatsApp album id while it is forming, and the
 * message itself when it stands alone — keeps the identity stable while the
 * group grows, so versions chain and one group stays one suggestion per version.
 *
 * Ordered and scope-qualified like {@link whatsappProductBundleId}, so a replayed
 * webhook and a reversed decision order resolve to the same key.
 */
export function whatsappProductExtractionGroupKey(scope: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
}, identity: {
  bundleId?: string | null;
  mediaGroupId?: string | null;
  messageId: string;
}): string {
  const kind = identity.bundleId
    ? "bundle"
    : identity.mediaGroupId
      ? "album"
      : "message";
  const member = identity.bundleId ?? identity.mediaGroupId ?? identity.messageId;
  const digest = createHash("sha256")
    .update(`${scope.workspaceId}\u0000${scope.instanceName}\u0000${scope.groupId ?? ""}`)
    .update(`\u0000${kind}\u0000${member}`)
    .digest("hex")
    .slice(0, 32);
  return `${kind}:${digest}`;
}

export function normalizeWhatsAppAssociationPair(
  firstMessageId: string,
  secondMessageId: string,
): [string, string] {
  return firstMessageId < secondMessageId
    ? [firstMessageId, secondMessageId]
    : [secondMessageId, firstMessageId];
}

export function whatsappAssociationPairKey(
  firstMessageId: string,
  secondMessageId: string,
): string {
  return normalizeWhatsAppAssociationPair(
    firstMessageId,
    secondMessageId,
  ).join("\u0000");
}

export function connectedWhatsAppMessageIds(
  messageId: string,
  edges: readonly AssociationEdge[],
): string[] {
  const adjacent = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (edge.decision !== "accepted") continue;
    const left = adjacent.get(edge.leftMessageId) ?? new Set<string>();
    const right = adjacent.get(edge.rightMessageId) ?? new Set<string>();
    left.add(edge.rightMessageId);
    right.add(edge.leftMessageId);
    adjacent.set(edge.leftMessageId, left);
    adjacent.set(edge.rightMessageId, right);
  }

  const connected = new Set([messageId]);
  const pending = [messageId];
  while (pending.length > 0) {
    for (const candidate of adjacent.get(pending.pop()!) ?? []) {
      if (connected.has(candidate)) continue;
      connected.add(candidate);
      pending.push(candidate);
    }
  }
  return [...connected].sort();
}


/** Partition a bounded message set by the accepted edges that remain. */
export function whatsAppContentAssociationComponents(
  messageIds: readonly string[],
  edges: readonly AssociationEdge[],
): string[][] {
  const unvisited = new Set(messageIds);
  const components: string[][] = [];
  while (unvisited.size > 0) {
    const seed = [...unvisited].sort()[0]!;
    const component = connectedWhatsAppMessageIds(seed, edges)
      .filter((id) => unvisited.has(id))
      .sort();
    for (const id of component) unvisited.delete(id);
    components.push(component.length > 0 ? component : [seed]);
  }
  return components;
}

/** Resolve accepted components once per scope, without database access. */
export function groupWhatsAppContentAssociations(
  messageIds: readonly string[],
  edges: readonly (AssociationEdge & { contentBundleId: string | null; createdAt: Date })[],
): Map<string, { id: string; messageIds: string[] }> {
  const adjacent = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.decision !== "accepted") continue;
    for (const [from, to] of [[edge.leftMessageId, edge.rightMessageId], [edge.rightMessageId, edge.leftMessageId]]) {
      const neighbours = adjacent.get(from) ?? [];
      neighbours.push(to);
      adjacent.set(from, neighbours);
    }
  }
  const components = new Map<string, string[]>();
  const wantedComponents = new Set<string[]>();
  for (const id of messageIds) {
    if (!components.has(id)) {
      const visited = new Set([id]);
      const pending = [id];
      while (pending.length) {
        for (const next of adjacent.get(pending.pop()!) ?? []) {
          if (!visited.has(next)) {
            visited.add(next);
            pending.push(next);
          }
        }
      }
      const members = [...visited].sort();
      for (const member of members) components.set(member, members);
    }
    const members = components.get(id)!;
    if (members.length > 1) wantedComponents.add(members);
  }
  // Preserve the existing earliest-created bundle identity, including stable ties.
  const firstEdge = new Map<string[], { id: string; time: number }>();
  for (const edge of edges) {
    if (edge.decision !== "accepted" || !edge.contentBundleId) continue;
    const members = components.get(edge.leftMessageId);
    if (!members || !wantedComponents.has(members)) continue;
    const previous = firstEdge.get(members);
    const time = edge.createdAt.getTime();
    if (!previous || time < previous.time) firstEdge.set(members, { id: edge.contentBundleId, time });
  }
  const result = new Map<string, { id: string; messageIds: string[] }>();
  for (const members of wantedComponents) {
    const id = firstEdge.get(members)?.id;
    if (!id) throw new Error("WHATSAPP_CONTENT_BUNDLE_MISSING");
    const bundle = { id, messageIds: members };
    for (const member of members) result.set(member, bundle);
  }
  return result;
}


type ContentBundle = { id: string; messageIds: string[] };
type AlbumMember = {
  id: string;
  groupId: string | null;
  mediaGroupId: string | null;
  mediaGroupSource: string | null;
};

/** A merchant rejection blocks inferred propagation, not an existing decision. */
export function canAttachWhatsAppAlbumMember(
  messageId: string,
  bundle: ContentBundle,
  decisions: ReadonlyMap<string, WhatsAppContentAssociationDecision> | undefined,
): boolean {
  return !bundle.messageIds.some((id) =>
    id !== messageId && decisions?.get(whatsappAssociationPairKey(id, messageId)) === "rejected",
  );
}

/** Resolve confirmed album siblings without choosing arbitrarily between bundles. */
export function expandWhatsAppAlbumBundles(
  albumMembers: readonly AlbumMember[],
  explicitBundles: ReadonlyMap<string, ContentBundle>,
  decisionsByGroup: ReadonlyMap<string, ReadonlyMap<string, WhatsAppContentAssociationDecision>>,
): Map<string, ContentBundle> {
  const expanded = new Map(explicitBundles);
  const albums = new Map<string, { groupId: string; members: string[]; bundles: Map<string, ContentBundle> }>();
  for (const member of albumMembers) {
    if (!member.groupId || !member.mediaGroupId || !isConfirmedWhatsAppMediaGroupSource(member.mediaGroupSource)) continue;
    const key = whatsappScopedAlbumKey(member.groupId, member.mediaGroupId);
    const album = albums.get(key) ?? { groupId: member.groupId, members: [] as string[], bundles: new Map<string, ContentBundle>() };
    album.members.push(member.id);
    const bundle = explicitBundles.get(member.id);
    if (bundle) {
      const existing = album.bundles.get(bundle.id);
      if (existing) {
        // Two edge-components unified under the same `contentBundleId` belong
        // to one logical bundle; merge their member lists cleanly.
        const mergedIds = [...new Set([...existing.messageIds, ...bundle.messageIds])].sort();
        album.bundles.set(bundle.id, { id: bundle.id, messageIds: mergedIds });
      } else {
        album.bundles.set(bundle.id, bundle);
      }
    }
    albums.set(key, album);
  }
  for (const album of albums.values()) {
    // Multiple accepted bundle identities for one album need review; never
    // overwrite a merchant decision based on database or pagination order.
    if (album.bundles.size !== 1) continue;
    const bundle = album.bundles.values().next().value!;
    const decisions = decisionsByGroup.get(album.groupId);
    for (const id of bundle.messageIds) {
      const current = expanded.get(id);
      if (current && current.id === bundle.id) {
        expanded.set(id, bundle);
      }
    }
    for (const id of album.members) {
      if (!expanded.has(id) && canAttachWhatsAppAlbumMember(id, bundle, decisions)) {
        expanded.set(id, bundle);
      }
    }
  }
  return expanded;
}

/**
 * True when an optional WhatsApp link-review table (candidates, sender
 * registry, member overrides, or telemetry events) has not been migrated yet
 * (`42P01`) or a unit test supplies a minimal query fake (`TypeError`).
 */
export function isOptionalWhatsAppTableUnavailable(error: unknown): boolean {
  const code = (error as { code?: string; cause?: { code?: string } } | null)?.code ??
    (error as { cause?: { code?: string } } | null)?.cause?.code;
  return code === "42P01" || error instanceof TypeError;
}
