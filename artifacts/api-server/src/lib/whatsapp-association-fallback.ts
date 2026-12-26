/**
 * whatsapp-association-fallback.ts
 *
 * What happens to a bundle nobody has decided about yet.
 *
 * A conflicting bundle is a question only the merchant can answer: two printed
 * model codes in one album (`WHATSAPP_BUNDLE_MODEL_CONFLICT`), members that look
 * like separate offers (`…_SEPARATE_OFFERS`), a photo that contradicts the
 * caption. The extractor parks those jobs as `waiting_association` and does not
 * spend a model call, which is right — guessing which half is the product would
 * put a fabricated offer in front of a merchant.
 *
 * What it also did was stop dead. One hundred and four jobs have sat in
 * `waiting_association` since 2026-12-09, the oldest three weeks old, eighty-nine
 * of them `…_MODEL_CONFLICT` or `…_SEPARATE_OFFERS`; nothing in the product ever
 * moved them, so an offer the merchant *did* send — usually with a caption, a
 * price and a written model code — was never recorded at all. The card that was
 * supposed to ask the question is not a queue anybody drains, so the wait was not
 * "pending a decision", it was "lost".
 *
 * This module answers the part that *is* answerable without a decision: read the
 * words that are not in dispute.
 *
 *   - The bundle's text is a single sentence written by the sender; whichever
 *     photo turns out to belong to the offer, the caption describes it.
 *   - The photos are what conflicts. They are excluded from the reading, not
 *     chosen between, and the exclusion is recorded by name.
 *   - The association question stays open. Nothing here answers it: the review
 *     card keeps waiting, and re-running extraction after the merchant decides
 *     reads the whole bundle properly.
 *
 * The three refusals are as important as the permission:
 *
 *   1. No undisputed text (`hasText` on nothing, or on two members with no anchor
 *      to prefer) means nothing is read. A bundle of photos with no words has no
 *      half that can be described without choosing, and this module never chooses.
 *   2. The anchor — the message the merchant actually asked to extract — wins over
 *      a sibling when both carry text. Preferring it is not a guess about which
 *      half is the product: it is the message whose extraction was requested.
 *   3. Nothing happens before the SLA. Reading a bundle the merchant is about to
 *      adjudicate ten minutes from now would spend credit twice and produce an
 *      offer from a partial bundle that a decision is about to replace.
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
 * The two reasons are separate because they need different answers. `not_settled`
 * is time passing; `no_undisputed_text` is a bundle that will never be readable
 * on its own, and a merchant (or a future feature) may want to know that a card
 * is not merely new but unanswerable by text.
 */
export type WhatsAppAssociationFallbackDecision =
  | { action: "wait"; reason: "not_settled" | "no_undisputed_text" }
  | {
      action: "text-only";
      /** The one member whose text is read; every other member is excluded. */
      sourceMessageId: string;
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
 * single anchor when nothing is grouped). Duplicates are tolerated: the caller
 * may hand over ids from more than one source, and an id counted twice must not
 * look like two texts.
 */
export function decideWhatsAppAssociationFallback(input: {
  /** `created_at` of the extraction job: the clock starts when the question did. */
  jobCreatedAt: Date | string | null | undefined;
  /** The message whose extraction was requested, when it is one of the members. */
  anchorMessageId: string | null | undefined;
  members: readonly WhatsAppAssociationFallbackMember[];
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
  // The anchor first: it is the message the merchant asked to extract, so reading
  // its caption is not a preference between two halves — it is the request.
  const chosen =
    withText.find((member) => member.id === anchorId) ??
    // Otherwise exactly one text is undisputed. Two texts and no anchor is the
    // one case that must keep waiting: picking either would be the guess this
    // whole module exists to avoid.
    (withText.length === 1 ? withText[0] : null);
  if (!chosen) return { action: "wait", reason: "no_undisputed_text" };

  return {
    action: "text-only",
    sourceMessageId: chosen.id,
    excludedMessageIds: members
      .filter((member) => member.id !== chosen.id)
      .map((member) => member.id),
    waitedMs,
    cause: "association_sla_passed",
  };
}
