/**
 * whatsapp-association-fallback.ts
 *
 * What happens to a bundle nobody has decided about yet.
 *
 * A conflicting bundle is a question only the merchant can answer: two printed
 * model codes in one album (`WHATSAPP_BUNDLE_MODEL_CONFLICT`), members that look
 * like separate offers (`…_SEPARATE_OFFERS`), a photo whose category contradicts
 * the caption. The extractor parks those jobs as `waiting_association` and does
 * not spend a model call, which is right — guessing which half is the product
 * would put a fabricated offer in front of a merchant.
 *
 * What it also did was stop dead. One hundred and four jobs have sat in
 * `waiting_association` since 2026-12-09 and nothing in the product ever moved
 * them, so an offer the merchant *did* send — usually with a caption, a price and
 * a written model code — was never recorded at all.
 *
 * This module answers the part that *is* answerable without a decision: read the
 * words, leave out the photos.
 *
 *   - The conflict is about **photos**. Two photos of one album printing different
 *     model codes, or a photo whose category is not the caption's, is what parks
 *     the job; the caption and the price line the sender wrote are not in dispute.
 *   - So the reading keeps every member's text and excludes the photos, and it
 *     names what it excluded.
 *   - The texts themselves must agree before they are read together. A caption
 *     that says «ساعة» next to one that says «خيمة» is a real conflict, and reading
 *     both would be the same guess one layer down — so the caller checks the texts
 *     with the same rule that parked the job (`bundleConflict` with no photo
 *     evidence) and passes the answer as `textsAgree`.
 *   - When the texts disagree but the anchor — the message whose extraction was
 *     requested — carries text, the anchor is read alone. That is not a preference
 *     between two halves; it is the merchant's own request.
 *   - The association question stays open. Nothing here answers it: the review card
 *     keeps waiting, and re-running extraction after the merchant decides reads the
 *     whole bundle properly.
 *
 * Two refusals matter as much as the permission: no text at all means nothing is
 * read (a bundle of photos has no half that can be described without choosing),
 * and nothing happens before the SLA (reading a bundle the merchant is about to
 * adjudicate ten minutes from now would spend credit twice).
 *
 * Only the caller can tell whether a bundle actually conflicts, so this module
 * never applies itself: it returns a decision, and the extractor uses it only when
 * `resolveProductGroup` or `bundleConflict` reported a conflict. An age-based
 * narrowing of a *healthy* bundle would silently drop the sibling price line — the
 * mistake `product-media-linking.test.mjs` caught.
 *
 * Pure: no database, no logger, no clock beyond an injectable `now`.
 */

import {
  LINK_REVIEW_WAITING_SLA_MS,
  linkReviewWaitedMs,
} from "./whatsapp-link-review-sla.ts";

/**
 * How long a conflicting bundle waits for a decision before its text is read.
 *
 * The same two days as the review SLA, and deliberately the same constant: both
 * answer "when may this system stop treating an unanswered question as new work".
 * One number, so a merchant who is told a card is overdue is also being told when
 * its offer will appear without its photos.
 */
export const ASSOCIATION_FALLBACK_SLA_MS = LINK_REVIEW_WAITING_SLA_MS;

/** One member of the disputed bundle, as the decision needs to see it. */
export interface WhatsAppAssociationFallbackMember {
  id: string;
  /** Whether this member carries text — a caption or a body — to be read. */
  hasText: boolean;
}

/**
 * `wait` keeps today's behaviour exactly: the job stays `waiting_association`.
 *
 * The reasons are separate because they need different answers. `not_settled` is
 * time passing; `no_undisputed_text` is a bundle with no words at all, which no
 * future reading of this module can help; `texts_disputed` is words that disagree,
 * which only a merchant can settle.
 */
export type WhatsAppAssociationFallbackDecision =
  | {
      action: "wait";
      reason: "not_settled" | "no_undisputed_text" | "texts_disputed";
    }
  | {
      action: "text-only";
      /** The members whose text is read; every other member is excluded. */
      sourceMessageIds: string[];
      /** The members left out — the disputed photos. Recorded, never guessed. */
      excludedMessageIds: string[];
      /** How long the bundle waited before this reading was allowed. */
      waitedMs: number;
      cause: "association_sla_passed";
    };

/**
 * Decide whether a conflicting bundle may be read from its text alone.
 *
 * Members are passed in as the caller resolved them (the confirmed album, or the
 * single anchor when nothing is grouped). Duplicates are tolerated: the caller may
 * hand over ids from more than one source, and an id counted twice must not look
 * like two texts.
 */
export function decideWhatsAppAssociationFallback(input: {
  /** `created_at` of the extraction job: the clock starts when the question did. */
  jobCreatedAt: Date | string | null | undefined;
  /** The message whose extraction was requested, when it is one of the members. */
  anchorMessageId: string | null | undefined;
  members: readonly WhatsAppAssociationFallbackMember[];
  /**
   * Whether the members' texts are compatible with one another, as judged by the
   * same rule that found the conflict in the first place. `false` keeps the
   * sibling texts out of the reading.
   */
  textsAgree: boolean;
  now?: Date;
  /** Overridable so tests need no fake timers. */
  slaMs?: number;
}): WhatsAppAssociationFallbackDecision {
  const waitedMs = linkReviewWaitedMs(input.jobCreatedAt, input.now);
  // An unknown age is not an old one — the same rule the media expiry policy and
  // the review SLA itself follow. A missing `created_at` keeps the job waiting.
  if (
    waitedMs === null ||
    waitedMs <= (input.slaMs ?? ASSOCIATION_FALLBACK_SLA_MS)
  ) {
    return { action: "wait", reason: "not_settled" };
  }

  const seen = new Set<string>();
  const members: WhatsAppAssociationFallbackMember[] = [];
  for (const member of input.members) {
    const id = typeof member?.id === "string" ? member.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    members.push({ id, hasText: member.hasText === true });
  }

  const withText = members.filter((member) => member.hasText);
  const anchorId =
    typeof input.anchorMessageId === "string" ? input.anchorMessageId : "";
  const read = (ids: string[]): WhatsAppAssociationFallbackDecision => ({
    action: "text-only",
    sourceMessageIds: ids,
    excludedMessageIds: members
      .filter((member) => !ids.includes(member.id))
      .map((member) => member.id),
    waitedMs,
    cause: "association_sla_passed",
  });

  if (withText.length === 0) {
    return { action: "wait", reason: "no_undisputed_text" };
  }
  // The normal shape of an ad: a caption plus a price line. Both are words the
  // sender wrote, and neither is what the conflict was about.
  if (input.textsAgree) {
    return read(withText.map((member) => member.id));
  }
  // The texts disagree. The anchor alone is still readable, because it is the
  // message whose extraction the merchant asked for — not a preference between
  // two halves of a bundle.
  if (withText.some((member) => member.id === anchorId))
    return read([anchorId]);
  return { action: "wait", reason: "texts_disputed" };
}
