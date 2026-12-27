/**
 * whatsapp-product-association-questions.ts
 *
 * "Is there a question about this message that nobody has answered?"
 *
 * Extraction refuses to read a message that is still part of an open association
 * question: pairing a caption with a photo that may belong to another offer is
 * exactly the guess the reviewer exists to prevent. This is that veto, and it is
 * the whole of it — moved out of `whatsapp-product-extraction.ts` (which is at its
 * file-length ceiling) without changing a line of its logic.
 *
 * The question is answered from what the auto-linker already proposed and what the
 * merchant has already decided: a proposal counts only if it involves this message,
 * crosses the boundary of the confirmed bundle, and no earlier explicit rejection
 * already cut the two sides apart.
 */

import { connectedWhatsAppMessageIds } from "./whatsapp-content-association-logic.ts";
import {
  getWhatsAppContentAssociationDecisions,
  whatsappAssociationPairKey,
} from "./whatsapp-content-associations.ts";
import { loadAssociationContextRows } from "./whatsapp-association-context.ts";
import {
  findWhatsAppProductBundleSuggestions,
  selectAutoAcceptableProductBundleSuggestions,
  WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS,
  WHATSAPP_BUNDLE_REASON,
} from "./whatsapp-association-suggestions.ts";

export async function hasUnresolvedAssociation(
  message: {
    id: string;
    workspaceId: string;
    instanceName: string;
    groupId: string | null;
    remoteMessageId: string;
    replyToRemoteId: string | null;
    messageTimestamp: Date | null;
    createdAt: Date;
  },
  confirmedMembers: ReadonlySet<string>,
): Promise<boolean> {
  if (!message.groupId) return false;
  const rows = await loadAssociationContextRows(
    message,
    WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS,
  );
  const suggestions = findWhatsAppProductBundleSuggestions(rows);
  const candidates = selectAutoAcceptableProductBundleSuggestions(suggestions)
    .concat(
      [...suggestions.values()]
        .flat()
        .filter(
          (item) =>
            item.reason === WHATSAPP_BUNDLE_REASON.reply &&
            item.evidence?.autoAcceptable === false,
        ),
    )
    .filter(
      (suggestion) =>
        suggestion.sourceMessageId === message.id ||
        suggestion.candidateMessageId === message.id,
    );
  if (candidates.length === 0) return false;
  const decisions = await getWhatsAppContentAssociationDecisions({
    workspaceId: message.workspaceId,
    instanceName: message.instanceName,
    groupId: message.groupId,
  });
  const edges = [...decisions].map(([pair, decision]) => {
    const [leftMessageId, rightMessageId] = pair.split("\u0000");
    return { leftMessageId, rightMessageId, decision };
  });
  return candidates.some((candidate) => {
    if (
      confirmedMembers.has(candidate.sourceMessageId) &&
      confirmedMembers.has(candidate.candidateMessageId)
    )
      return false;
    if (
      decisions.has(
        whatsappAssociationPairKey(
          candidate.sourceMessageId,
          candidate.candidateMessageId,
        ),
      )
    )
      return false;
    const outsideId = confirmedMembers.has(candidate.sourceMessageId)
      ? candidate.candidateMessageId
      : candidate.sourceMessageId;
    const outside = connectedWhatsAppMessageIds(outsideId, edges);
    // An earlier explicit rejection across components prevents automatic
    // linking. Do not wait forever for a decision the auto-linker cannot make.
    return ![...confirmedMembers].some((id) =>
      outside.some(
        (other) =>
          decisions.get(whatsappAssociationPairKey(id, other)) === "rejected",
      ),
    );
  });
}
