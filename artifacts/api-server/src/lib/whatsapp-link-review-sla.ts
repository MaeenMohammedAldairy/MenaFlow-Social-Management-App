/**
 * whatsapp-link-review-sla.ts
 *
 * How long a link suggestion may wait before it has to say so.
 *
 * A review card is a question the machine cannot answer: two messages look like
 * they belong together, and only the merchant knows whether they do. There is
 * deliberately no automatic answer after a timeout — turning "unknown" into "no"
 * on the merchant's behalf would be a decision nobody made, and the pair could
 * never be suggested again.
 *
 * What the card *can* do is stop pretending it is new. The live workspace holds
 * 311 pending cards, 300 of them older than two days and the oldest three weeks
 * old, every one of them rendered exactly like a suggestion made ten minutes
 * ago. A queue whose items never age cannot be triaged: the merchant scrolls,
 * sees «اقتراحات الربط» and no reason to pick one over another.
 *
 * So past this window a card is *overdue*: still open, still one tap away, but
 * labelled with how long it has been waiting, and countable as a backlog
 * (`overdueCount` on the review summary) instead of being indistinguishable
 * from fresh work.
 *
 * The clock starts at `updatedAt`, not `firstSeenAt`: a candidate is only
 * rewritten when its evidence actually changed (the upsert refuses to move an
 * unchanged row, precisely so a cached pass cannot reorder the inbox), so
 * `updatedAt` is «when this question last changed» — which is the right anchor,
 * because a card whose evidence improved yesterday genuinely is fresh work.
 *
 * Pure: no database, no clock beyond an injectable `now`.
 */

/**
 * Two days. Long enough that a card is only ever called overdue after the
 * merchant has plausibly seen it (the inbox is opened daily, not hourly), short
 * enough that the label means something while the messages are still on screen
 * in WhatsApp.
 */
export const LINK_REVIEW_WAITING_SLA_MS = 48 * 60 * 60_000;

/**
 * How long this card has been waiting for a decision, in milliseconds.
 *
 * `null` when the card carries no usable timestamp: an unknown age must never
 * be reported as an old one.
 */
export function linkReviewWaitedMs(
  waitingSince: Date | string | null | undefined,
  now: Date = new Date(),
): number | null {
  if (waitingSince === null || waitingSince === undefined || waitingSince === "") {
    return null;
  }
  const since =
    waitingSince instanceof Date ? waitingSince.getTime() : new Date(waitingSince).getTime();
  if (!Number.isFinite(since)) return null;
  // A clock-skewed future timestamp is a card that just arrived, not one that
  // has been waiting a negative amount of time.
  return Math.max(0, now.getTime() - since);
}

/**
 * Whether this card has outlived the SLA.
 *
 * Unknown or malformed ages answer `false` — the same rule the media expiry
 * policy uses: refusing to accuse on the strength of a missing field.
 */
export function isLinkReviewOverdue(
  waitingSince: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  const waited = linkReviewWaitedMs(waitingSince, now);
  return waited !== null && waited > LINK_REVIEW_WAITING_SLA_MS;
}

/** The instant before which a still-pending card counts as overdue. */
export function linkReviewOverdueCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - LINK_REVIEW_WAITING_SLA_MS);
}
