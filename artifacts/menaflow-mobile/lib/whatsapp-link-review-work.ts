import type {
  WhatsAppContentAssociationInput,
  decideWhatsAppContentAssociation,
  decideWhatsAppContentAssociationsBatch,
  updateWhatsAppBundleMembers,
} from "@workspace/api-client-react";
import { runLinkReviewDecisionBatches } from "./whatsapp-link-review-copy.ts";

export type PlannedLink = {
  input: WhatsAppContentAssociationInput;
  excluded: string[];
  reviewKey: string;
};
export type LinkWork = {
  links: PlannedLink[];
  exclusions: Map<string, Set<string>>;
  single: boolean;
  busyKey: string;
};

/** Keep album edits separate from link writes, so retrying an edit cannot relink a saved pair. */
export async function saveLinkWork(
  work: LinkWork,
  api: {
    single: typeof decideWhatsAppContentAssociation;
    batch: typeof decideWhatsAppContentAssociationsBatch;
    members: typeof updateWhatsAppBundleMembers;
  },
) {
  const { links } = work;
  const exclusions = new Map(work.exclusions);
  const saved: PlannedLink[] = [];
  const failed: PlannedLink[] = [];
  let merged = 0;
  const record = (link: PlannedLink, bundleId?: string | null) => {
    saved.push(link);
    if (!bundleId || !link.excluded.length) return;
    const ids = new Set(exclusions.get(bundleId));
    for (const id of link.excluded) ids.add(id);
    exclusions.set(bundleId, ids);
  };
  // A single review saves its primary edge before its independent siblings.
  const primary = work.single ? links[0] : undefined;
  if (primary) {
    try {
      const result = await api.single(primary.input);
      record(primary, result.contentBundleId);
    } catch {
      failed.push(...links);
    }
  }
  if (!failed.length) {
    const outcome = await runLinkReviewDecisionBatches(
      primary ? links.slice(1) : links,
      (chunk) =>
        api.batch({
          decisions: chunk.map((link) => link.input),
        }),
    );
    for (const entry of outcome.succeeded) {
      record(entry.decision, entry.result?.contentBundleId);
      merged += entry.result?.mergedBundleCount ?? 0;
    }
    for (const entry of outcome.failed) failed.push(entry.decision);
  }
  const pendingExclusions = new Map<string, Set<string>>();
  for (const [bundleId, ids] of exclusions) {
    try {
      await api.members(bundleId, {
        updates: [...ids].map((messageId) => ({
          messageId,
          included: false,
        })),
      });
    } catch {
      pendingExclusions.set(bundleId, ids);
    }
  }
  const changedIds = [
    ...new Set([
      ...links.flatMap(({ input, excluded }) => [
        input.firstMessageId,
        input.secondMessageId,
        ...excluded,
      ]),
      ...[...exclusions.values()].flatMap((ids) => [...ids]),
    ]),
  ];

  const retry: LinkWork | null =
    failed.length || pendingExclusions.size
      ? {
          links: failed,
          exclusions: pendingExclusions,
          single: work.single && !saved.length,
          busyKey: work.busyKey,
        }
      : null;
  return { saved, failed, merged, changedIds, retry };
}
