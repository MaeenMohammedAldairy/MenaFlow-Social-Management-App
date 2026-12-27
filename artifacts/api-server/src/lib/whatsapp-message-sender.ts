/**
 * Canonical identity of the WhatsApp account that authored a message.
 *
 * WhatsApp reports the same human under several spellings:
 * - `967777187184@s.whatsapp.net` (or with a device suffix `:12@`),
 * - `+967 77 718 7184` / `00967777187184` on the linked business connection,
 * - `184920173645@lid` (a privacy-preserving LID) alongside `participantAlt`
 *   or `senderPn` carrying the phone JID in the very same payload.
 *
 * Comparing those raw strings with `!==` splits one supplier into two people —
 * so their text never matches their own photos — while omitting a sender check
 * merges a buyer's reply into the supplier's offer. Every comparison in the
 * grouping pipeline goes through the helpers here.
 */

import { normalizeArabicDigits } from "./arabic-digits.ts";

export type WhatsAppSenderIdentity = {
  /** Stable comparison key: `phone:<digits>`, `lid:<id>`, or trimmed legacy id. */
  canonical: string;
  kind: "phone" | "lid" | "other";
  phoneDigits: string | null;
  lidId: string | null;
};

/** Fold Arabic/Persian digits and strip punctuation, matching DB `phone_digits`. */
export function normalizeWhatsAppPhoneDigits(value: string): string | null {
  const digits = normalizeArabicDigits(value)
    .replace(/[^0-9]/g, "")
    .replace(/^00(?=[1-9])/, "");
  if (digits.length < 7 || digits.length > 15 || /^0+$/.test(digits)) return null;
  return digits.replace(/^0(?=[1-9])/, "");
}

/**
 * A privacy identifier, not a name.
 *
 * Evolution's history endpoint sometimes omits the author JID entirely and puts
 * the raw 14–15 digit LID in `pushName`, so the importer had to store it in
 * `sender_name` to keep the only trace of who spoke. Once the group registry
 * knows that LID, the number is no longer evidence — it is a number where the
 * merchant expects a name. `isWhatsAppNumericLid` is the one definition of that
 * shape, used by the resolver, the importer and the backfill migration's guard.
 */
export const WHATSAPP_NUMERIC_LID_PATTERN = /^[0-9]{14,15}$/;

export function isWhatsAppNumericLid(value: unknown): value is string {
  return (
    typeof value === "string" && WHATSAPP_NUMERIC_LID_PATTERN.test(value.trim())
  );
}

/**
 * What to store in `sender_name` for one imported message.
 *
 * The name a payload carries is not always a name: Evolution puts the raw LID in
 * `pushName` when it omits the author JID, so the value is an identity wearing a
 * name's clothes. Three outcomes, and each is a decision rather than a fallback:
 *
 * - the registry knows what to call this LID → that name, because a number where
 *   a merchant expects a name is the defect 984 messages carried;
 * - the registry knows the LID but not a name → the number stays, because it is
 *   the only trace a later pass can attribute the row from (`20261226170000`
 *   recovered 1,161 rows exactly that way);
 * - the payload carried a real name → it is kept as sent, trimmed, and never
 *   replaced by the registry's older spelling of it.
 */
export function chooseStoredSenderName(input: {
  rawName: string | null | undefined;
  identity?: { displayName: string | null } | null;
}): string | null {
  const registryName =
    typeof input.identity?.displayName === "string"
      ? input.identity.displayName.trim()
      : "";
  if (registryName) return registryName;
  const rawName = typeof input.rawName === "string" ? input.rawName.trim() : "";
  return rawName || null;
}

export function parseWhatsAppSenderIdentity(raw: unknown): WhatsAppSenderIdentity | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("phone:")) {
    const phoneDigits = normalizeWhatsAppPhoneDigits(trimmed.slice("phone:".length));
    return phoneDigits
      ? { canonical: `phone:${phoneDigits}`, kind: "phone", phoneDigits, lidId: null }
      : { canonical: trimmed, kind: "other", phoneDigits: null, lidId: null };
  }
  if (trimmed.startsWith("lid:")) {
    const lidId = trimmed.slice("lid:".length).split(":")[0]?.trim() ?? "";
    return lidId
      ? { canonical: `lid:${lidId}`, kind: "lid", phoneDigits: null, lidId }
      : null;
  }

  const atIndex = trimmed.indexOf("@");
  if (atIndex > 0) {
    const user = trimmed.slice(0, atIndex).split(":")[0] ?? "";
    const host = trimmed.slice(atIndex + 1).toLowerCase();
    if (host === "lid") {
      const lidId = user.replace(/[^0-9A-Za-z_-]/g, "");
      return lidId
        ? { canonical: `lid:${lidId}`, kind: "lid", phoneDigits: null, lidId }
        : null;
    }
    if (host === "s.whatsapp.net" || host === "c.us" || host === "whatsapp.net") {
      const phoneDigits = normalizeWhatsAppPhoneDigits(user);
      return phoneDigits
        ? { canonical: `phone:${phoneDigits}`, kind: "phone", phoneDigits, lidId: null }
        : null;
    }
    // Group JIDs and newsletters are never product senders.
    if (host === "g.us" || host === "broadcast" || host === "newsletter") return null;
    return { canonical: trimmed.toLowerCase(), kind: "other", phoneDigits: null, lidId: null };
  }

  // A phone number written as `+967…`, `00967…` or digits (at least 9 so short
  // legacy labels such as "seller-1" are never mistaken for a phone number).
  if (/^[+0-9\u0660-\u0669\u06f0-\u06f9()\s.-]+$/.test(trimmed)) {
    const phoneDigits = normalizeWhatsAppPhoneDigits(trimmed);
    if (phoneDigits && phoneDigits.length >= 9) {
      return { canonical: `phone:${phoneDigits}`, kind: "phone", phoneDigits, lidId: null };
    }
  }
  return { canonical: trimmed, kind: "other", phoneDigits: null, lidId: null };
}

export function canonicalWhatsAppSenderId(raw: unknown): string | null {
  return parseWhatsAppSenderIdentity(raw)?.canonical ?? null;
}

/**
 * Whether two message senders are the same author.
 *
 * Two unknown senders (`null`) are NEVER the same author: an unattributed row
 * must not auto-claim another row's photos. When an optional alias map (from
 * `mena_whatsapp_senders`) links a LID to a phone, both resolve through it.
 */
export function sameWhatsAppSender(
  left: unknown,
  right: unknown,
  aliases?: ReadonlyMap<string, string>,
): boolean {
  const a = canonicalWhatsAppSenderId(left);
  const b = canonicalWhatsAppSenderId(right);
  if (!a || !b) return false;
  const resolvedA = aliases?.get(a) ?? a;
  const resolvedB = aliases?.get(b) ?? b;
  if (resolvedA === resolvedB) return true;
  const idA = parseWhatsAppSenderIdentity(resolvedA);
  const idB = parseWhatsAppSenderIdentity(resolvedB);
  // Local 9-digit national number vs full international CC+NSN for the same line.
  if (idA?.phoneDigits && idB?.phoneDigits) {
    const [shorter, longer] = idA.phoneDigits.length <= idB.phoneDigits.length
      ? [idA.phoneDigits, idB.phoneDigits]
      : [idB.phoneDigits, idA.phoneDigits];
    if (shorter.length >= 9 && longer.length > shorter.length && longer.endsWith(shorter)) {
      return true;
    }
  }
  return false;
}

/**
 * Collapse a stored `senderId` to its aliased canonical key at row-load time.
 * A historical `lid:1849…` row becomes `phone:967…` once `mena_whatsapp_senders`
 * has observed that LID alongside the phone on another payload.
 */
export function resolveWhatsAppSenderWithAliases(
  raw: unknown,
  aliases?: ReadonlyMap<string, string>,
): string | null {
  const canonical = canonicalWhatsAppSenderId(raw);
  if (!canonical) return null;
  return aliases?.get(canonical) ?? canonical;
}

/**
 * All raw/canonical spellings that could represent `raw` in a legacy row, for
 * SQL `inArray(senderId, …)` pre-filters that run before canonical comparison.
 */
export function expandWhatsAppSenderIds(
  raw: unknown,
  aliases?: ReadonlyMap<string, string>,
): string[] {
  const parsed = parseWhatsAppSenderIdentity(raw);
  const canonical = parsed?.canonical ?? (typeof raw === "string" ? raw.trim() : "");
  if (!canonical) return [];
  const resolved = aliases?.get(canonical) ?? canonical;
  const target = parseWhatsAppSenderIdentity(resolved) ?? parsed;
  const values = new Set<string>([canonical, resolved]);
  if (typeof raw === "string" && raw.trim()) values.add(raw.trim());
  for (const phone of new Set([parsed?.phoneDigits, target?.phoneDigits])) {
    if (!phone) continue;
    values.add(`phone:${phone}`);
    values.add(`${phone}@s.whatsapp.net`);
    values.add(`+${phone}`);
  }
  for (const lid of new Set([parsed?.lidId, target?.lidId])) {
    if (!lid) continue;
    values.add(`lid:${lid}`);
    values.add(`${lid}@lid`);
  }
  if (target?.phoneDigits && aliases) {
    for (const [from, to] of aliases) {
      if (to === target.canonical && from.startsWith("lid:")) {
        values.add(from);
        values.add(`${from.slice(4)}@lid`);
      }
    }
  }
  return [...values];
}

function firstIdentity(
  ...identities: (WhatsAppSenderIdentity | null)[]
): WhatsAppSenderIdentity | null {
  for (const identity of identities) {
    if (identity) return identity;
  }
  return null;
}

/**
 * Resolve the stored `senderId` at ingest.
 *
 * Preference order:
 * 1. `fromMe` → the linked business phone (falling back to participantAlt/participant).
 * 2. Phone identity from `participant` / `participantAlt` / `senderPn` / `sender` —
 *    when a payload carries both a LID and its phone alt, the phone wins so the
 *    sender matches their own `@s.whatsapp.net` messages and `fromMe` posts.
 * 3. LID identity when no phone alt was supplied.
 */
export function resolveMessageSenderId(input: {
  fromMe?: unknown;
  participant?: unknown;
  participantAlt?: unknown;
  senderPn?: unknown;
  sender?: unknown;
}, businessPhone: string | null | undefined): string | null {
  const participant = parseWhatsAppSenderIdentity(input.participant);
  const participantAlt = parseWhatsAppSenderIdentity(input.participantAlt);
  const senderPn = parseWhatsAppSenderIdentity(input.senderPn);
  const sender = parseWhatsAppSenderIdentity(input.sender);
  const business = parseWhatsAppSenderIdentity(businessPhone);

  if (input.fromMe === true) {
    const own = business ??
      firstIdentity(participant, participantAlt, senderPn, sender);
    return own?.canonical ?? null;
  }

  const phone = [participant, participantAlt, senderPn, sender].find(
    (identity) => identity?.kind === "phone",
  );
  if (phone) {
    if (business?.phoneDigits && phone.phoneDigits && sameWhatsAppSender(phone.canonical, business.canonical)) {
      return business.canonical;
    }
    return phone.canonical;
  }
  return firstIdentity(participant, participantAlt, senderPn, sender)?.canonical ?? null;
}
