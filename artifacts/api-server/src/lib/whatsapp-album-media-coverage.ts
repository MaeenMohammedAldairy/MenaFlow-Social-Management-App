/**
 * whatsapp-album-media-coverage.ts
 *
 * How much of a photo group the vision pass can actually expect to read.
 *
 * The vision pass refuses to auto-link an album it has not fully read: a
 * missing fourth photo could be the one that shows a different product, so the
 * group becomes a review card instead. That guard is right when the photo is
 * still on its way — and wrong when the photo no longer exists anywhere.
 *
 * WhatsApp stops serving a message's media a few weeks after it was sent, and
 * `whatsapp-media-expiry-policy.ts` already records `WHATSAPP_MEDIA_EXPIRED_UPSTREAM`
 * on the rows that asked too late. Those rows are terminal: no retry, no
 * revival, nothing to wait for. Counting them as `expectedImages` made the pass
 * wait forever — the live workspace carried forty-four `incomplete_album` review
 * cards, most of them with `analyzedImages: 0`, asking a merchant to adjudicate
 * photos that can never arrive.
 *
 * So this module splits the denominator:
 *
 *   expectedImages — photos the pass can still read (stored, pending, or
 *                    transiently failed and revivable)
 *   expiredImages  — photos WhatsApp no longer serves. Reported so the UI can
 *                    say why the album is thinner than it was posted, never
 *                    used to block a link.
 *
 * An album whose only shortfall is expired photos is complete.
 *
 * Pure: no database, no network, no clock beyond an injectable `now`.
 */

import {
  incompleteWhatsAppAlbumMembers,
  isSkippedWhatsAppAlbumVideo,
  whatsAppSuggestionGroupKey,
  type WhatsAppSuggestionMessage,
} from "./whatsapp-association-suggestions.ts";
import {
  MEDIA_UPSTREAM_EXPIRY_AGE_MS,
  isExpiredWhatsAppMediaFailure,
  messageAgeMs,
} from "./whatsapp-media-expiry-policy.ts";

/** The media columns this accounting needs. */
export type AlbumCoverageMediaRow = {
  id: string;
  messageId: string;
  mediaType: string | null;
  mimeType: string | null;
  downloadStatus: string;
  failureReason?: string | null;
};

/** One message's view of its group's coverage. */
export type AlbumMediaCoverage = {
  analyzedImages: number;
  expectedImages: number;
  expiredImages: number;
  /** Photos are still outstanding and could still arrive. */
  incomplete: boolean;
  /** Reading is paused by quota/fault while photos remain unread. */
  analysisPaused?: boolean;
  /** Set only for an incomplete album; never for expired-only shortfall. */
  note?: "incomplete_album";
};

type GroupTally = {
  analyzed: number;
  expected: number;
  expired: number;
  /** Whether every message of the group is past the upstream serving window. */
  beyondExpiry: boolean;
  /** Declared by the album envelope: how many photos it announced. */
  declared: number;
  /** Album items that are not images and never needed reading. */
  nonImage: number;
};

function isImageRow(row: AlbumCoverageMediaRow): boolean {
  const type = row.mediaType?.toLowerCase() ?? "";
  const mime = row.mimeType?.toLowerCase() ?? "";
  return type === "image" || mime.startsWith("image/");
}

function messageTimeMs(message: WhatsAppSuggestionMessage): number | null {
  const raw = message.messageTimestamp ?? message.createdAt;
  if (!raw) return null;
  const parsed = new Date(raw).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Per-message coverage for every message that belongs to a tallied group.
 *
 * Messages outside any group (a text offer with no photos) get no entry, which
 * is what the caller already expects: coverage is only meaningful for groups.
 */
export function buildAlbumMediaCoverage(input: {
  messages: readonly WhatsAppSuggestionMessage[];
  media: readonly AlbumCoverageMediaRow[];
  /** Media ids the pass has already read this run. */
  read: ReadonlySet<string>;
  paused?: boolean;
  now?: Date;
}): Map<string, AlbumMediaCoverage> {
  const now = input.now ?? new Date();
  const byMessage = new Map(input.messages.map((message) => [message.id, message]));
  const messagesWithRows = new Set(input.media.map((row) => row.messageId));
  const tallies = new Map<string, GroupTally>();

  const tallyFor = (key: string): GroupTally => {
    const existing = tallies.get(key);
    if (existing) return existing;
    const created: GroupTally = {
      analyzed: 0,
      expected: 0,
      expired: 0,
      beyondExpiry: true,
      declared: 0,
      nonImage: 0,
    };
    tallies.set(key, created);
    return created;
  };

  // A photo the pass has read is evidence, whatever the media row says now.
  const readByMessage = new Set<string>();
  for (const row of input.media) {
    if (input.read.has(row.id)) readByMessage.add(row.messageId);
  }

  for (const row of input.media) {
    const message = byMessage.get(row.messageId);
    if (!message) continue;
    const tally = tallyFor(whatsAppSuggestionGroupKey(message));
    if (!isImageRow(row)) {
      // Only albums subtract non-image siblings from the declared count; a loose
      // video on its own message is not a slot anybody was waiting for.
      if (whatsAppSuggestionGroupKey(message).startsWith("album:")) {
        tally.nonImage += 1;
      }
      continue;
    }
    const isRead = input.read.has(row.id);
    const expired = !isRead && isExpiredWhatsAppMediaFailure({
      downloadStatus: row.downloadStatus,
      failureReason: row.failureReason ?? null,
      messageTimestamp: message.messageTimestamp ?? message.createdAt,
      now,
    });
    if (expired) {
      // Gone from WhatsApp: reported, never waited on.
      tally.expired += 1;
      continue;
    }
    tally.expected += 1;
    if (isRead) tally.analyzed += 1;
  }

  for (const message of input.messages) {
    const key = whatsAppSuggestionGroupKey(message);
    const isAlbum = key.startsWith("album:");
    if (isAlbum) {
      const tally = tallyFor(key);
      tally.declared = Math.max(
        tally.declared,
        message.mediaGroupExpectedCount ?? 0,
      );
      if (isSkippedWhatsAppAlbumVideo(message)) tally.nonImage += 1;
    }
    // A message that announced an attachment no media row covers yet. It is
    // still coming — unless the whole group is older than the serving window,
    // in which case nothing new will ever appear for it.
    if (!message.mediaAvailable || messagesWithRows.has(message.id)) continue;
    const tally = tallies.get(key);
    if (tally) tally.expected += 1;
  }

  // Whether a group can still receive photos. Unknown age counts as "could":
  // guessing "old" from a missing timestamp would stop blocks that should hold.
  for (const message of input.messages) {
    const tally = tallies.get(whatsAppSuggestionGroupKey(message));
    if (!tally) continue;
    const sent = messageTimeMs(message);
    const age = sent === null ? null : messageAgeMs(new Date(sent), now);
    if (age === null || age <= MEDIA_UPSTREAM_EXPIRY_AGE_MS) {
      tally.beyondExpiry = false;
    }
  }

  // The album envelope can declare more photos than any message brought. When
  // the group is still inside the serving window that is a real gap; past it,
  // the gap is permanent and blocking the card would help nobody.
  for (const [key, tally] of tallies) {
    if (!key.startsWith("album:") || tally.declared <= 0) continue;
    const remainingSlots = Math.max(
      0,
      tally.declared - tally.nonImage - tally.expired,
    );
    tally.expected = Math.max(tally.expected, remainingSlots);
    if (tally.beyondExpiry) tally.expected = tally.analyzed;
  }

  const missingAttachments = incompleteWhatsAppAlbumMembers(input.messages);
  const coverage = new Map<string, AlbumMediaCoverage>();
  for (const message of input.messages) {
    const key = whatsAppSuggestionGroupKey(message);
    const tally = tallies.get(key);
    if (!tally) continue;
    const isAlbum = key.startsWith("album:");
    const shortfall = missingAttachments.has(message.id) && !tally.beyondExpiry;
    const incomplete =
      isAlbum && (shortfall || tally.expected > tally.analyzed);
    coverage.set(message.id, {
      analyzedImages: tally.analyzed,
      expectedImages: tally.expected,
      expiredImages: tally.expired,
      incomplete,
      ...(input.paused && tally.analyzed < tally.expected
        ? { analysisPaused: true }
        : {}),
      ...(incomplete ? { note: "incomplete_album" as const } : {}),
    });
  }
  return coverage;
}
