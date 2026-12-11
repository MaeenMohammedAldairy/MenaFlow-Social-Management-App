import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  AUTO_REPLY_CONTEXT_MAX_AGE_MS,
  AUTO_REPLY_SESSION_GAP_MS,
} from "./auto-reply-policy.ts";
import {
  decryptSensitiveValue,
  encryptSensitiveValue,
} from "./meta-token-crypto.ts";

export type WhatsAppDirectMessageType =
  | "text"
  | "image"
  | "video"
  | "audio"
  | "document"
  | "sticker"
  | "album"
  | "location"
  | "contact"
  | "unknown";

export const WHATSAPP_DIRECT_MESSAGE_RETENTION_DAYS = 90;
const maximumDirectMessageLength = 4000;

export function normalizeWhatsAppDirectJid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{7,20})(?::\d+)?@(s\.whatsapp\.net|lid)$/.exec(
    value.trim(),
  );
  return match ? `${match[1]}@${match[2]}` : null;
}

export function selectWhatsAppDirectJid(
  remoteJid: unknown,
  remoteJidAlt?: unknown,
): string | null {
  const primary = normalizeWhatsAppDirectJid(remoteJid);
  const alternate = normalizeWhatsAppDirectJid(remoteJidAlt);
  if (primary?.endsWith("@s.whatsapp.net")) return primary;
  if (alternate?.endsWith("@s.whatsapp.net")) return alternate;
  return primary ?? alternate;
}

export function isWhatsAppDirectPhoneJid(value: unknown): value is string {
  return normalizeWhatsAppDirectJid(value)?.endsWith("@s.whatsapp.net") ?? false;
}

export function whatsappDirectPhoneNumber(value: unknown): string {
  const jid = normalizeWhatsAppDirectJid(value);
  if (!jid?.endsWith("@s.whatsapp.net")) {
    throw new Error("WHATSAPP_RECIPIENT_PHONE_REQUIRED");
  }
  return jid.replace(/@s\.whatsapp\.net$/, "");
}

export function whatsappDirectMessagePlaceholder(
  messageType: WhatsAppDirectMessageType,
): string {
  const labels: Record<WhatsAppDirectMessageType, string> = {
    text: "رسالة بدون نص محفوظ",
    image: "صورة — المرفق غير محفوظ في صندوق الخاص",
    video: "مقطع فيديو — المرفق غير محفوظ في صندوق الخاص",
    audio: "رسالة صوتية — المرفق غير محفوظ في صندوق الخاص",
    document: "ملف — المرفق غير محفوظ في صندوق الخاص",
    sticker: "ملصق — المرفق غير محفوظ في صندوق الخاص",
    album: "ألبوم وسائط — المرفقات غير محفوظة في صندوق الخاص",
    location: "موقع جغرافي",
    contact: "جهة اتصال",
    unknown: "رسالة واتساب بدون محتوى نصي",
  };
  return labels[messageType] ?? labels.unknown;
}

export function classifyWhatsAppDirectMessage(
  value: unknown,
  textBody: string | null,
): WhatsAppDirectMessageType {
  const pending: Record<string, unknown>[] = [];
  const seen = new Set<Record<string, unknown>>();
  const root = asRecord(value);
  if (root) pending.push(root);

  for (let cursor = 0; cursor < pending.length; cursor += 1) {
    const current = pending[cursor];
    if (!current || seen.has(current)) continue;
    seen.add(current);

    if (current.imageMessage) return "image";
    if (current.videoMessage) return "video";
    if (current.audioMessage || current.pttMessage || current.voiceMessage) {
      return "audio";
    }
    if (current.documentMessage) return "document";
    if (current.stickerMessage) return "sticker";
    if (current.albumMessage) return "album";
    if (current.locationMessage || current.liveLocationMessage) {
      return "location";
    }
    if (current.contactMessage || current.contactsArrayMessage) return "contact";

    for (const key of [
      "message",
      "ephemeralMessage",
      "viewOnceMessage",
      "viewOnceMessageV2",
      "viewOnceMessageV2Extension",
    ]) {
      const nested = asRecord(current[key]);
      const wrapped = nested && key !== "message"
        ? asRecord(nested.message)
        : nested;
      if (wrapped) pending.push(wrapped);
    }
  }

  return textBody?.trim() ? "text" : "unknown";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function whatsappDirectConversationKeys(
  workspaceId: string,
  instanceName: string,
  remoteJid: string,
): string[] {
  const secrets = [
    process.env.ENCRYPTION_KEY,
    process.env.ENCRYPTION_KEY_PREVIOUS,
  ].filter((secret): secret is string => Boolean(secret));
  if (!secrets.length) throw new Error("MISSING_ENCRYPTION_KEY");
  const value = `${workspaceId}\u0000${instanceName}\u0000${remoteJid}`;
  return [...new Set(secrets)].map((secret) =>
    createHmac(
      "sha256",
      createHash("sha256").update(secret, "utf8").digest(),
    )
      .update(value, "utf8")
      .digest("hex"),
  );
}

export function encryptWhatsAppDirectMessageValue(value: string): string {
  return encryptSensitiveValue(value);
}

export function decryptWhatsAppDirectMessageValue(value: string): string {
  return decryptSensitiveValue(value);
}

export function normalizeWhatsAppDirectMessageText(value: string): string {
  return value.trim().slice(0, maximumDirectMessageLength);
}

const maximumDirectSenderNameLength = 120;

/**
 * Evolution already sends the customer's display name as `pushName` (and
 * sometimes `senderName`). Reuse those exact fields — and the same
 * `sender_name` column the group messages use — instead of inventing another
 * contact-name vocabulary. A JID, a phone number or an empty/control-character
 * string is not a usable display name: callers fall back to the phone number.
 */
export function normalizeWhatsAppDirectSenderName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maximumDirectSenderNameLength) return null;
  // eslint-disable-next-line no-control-regex -- intentionally rejects C0/DEL control characters in WhatsApp sender names
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (/^\d{7,20}(?::\d+)?@(?:s\.whatsapp\.net|lid)$/.test(trimmed)) return null;
  if (/^\d{7,20}$/.test(trimmed)) return null;
  return trimmed;
}

/** `pushName` wins, matching the existing group-message extraction path. */
export function whatsappDirectSenderNameFromPayload(
  ...payloads: unknown[]
): string | null {
  for (const payload of payloads) {
    const record = asRecord(payload);
    if (!record) continue;
    const name =
      normalizeWhatsAppDirectSenderName(record.pushName) ??
      normalizeWhatsAppDirectSenderName(record.senderName);
    if (name) return name;
  }
  return null;
}

// WhatsApp customers write digits in Latin, Arabic-Indic (٠..٩) and Extended
// Arabic-Indic (۰..۹) forms. Every phone/number pattern below has to accept
// all three, otherwise a number like ٠٥٥٠٠٠٠٠٠٠ leaks into the prompt while a
// latin twin is redacted.
const AR_INDIC_DIGITS = "٠-٩";
const EXT_AR_INDIC_DIGITS = "۰-۹";
const ALL_DIGITS = `0-9${AR_INDIC_DIGITS}${EXT_AR_INDIC_DIGITS}`;

/** Converts any Unicode decimal digits in `value` to ASCII digits. */
export function normalizeAutoReplyDigits(value: string): string {
  return value.replace(/[٠-٩]/g, (digit) =>
    String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)),
  ).replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)));
}

function countDigits(value: string): number {
  const ascii = normalizeAutoReplyDigits(value);
  let count = 0;
  for (const char of ascii) if (char >= "0" && char <= "9") count += 1;
  return count;
}

const CURRENCY_CONTEXT =
  /(?:ريال|ر\s*\.\s*س|ر\s*\.\s*ي|سعودي|يمني|جنيه|درهم|دينار|دولار|sar|yer|aed|egp|usd|﷼|\$)/iu;

/**
 * Whether a digit run that survived the phone patterns is a price rather than a
 * number worth removing.
 *
 * A currency word within a couple of tokens is what makes a number a price. A
 * fixed character window is not enough: «سعر الباب 250 ريال، رقمي 967777123456»
 * would hand the phone number the price exemption and send it to the provider,
 * which is precisely the leak this function exists to prevent. So the currency
 * word must be adjacent to the number — Arabic and English put it either side —
 * and the number itself must not be a phone shape (a leading `+`, or 9+ digits
 * with no decimal part).
 */
const PRICE_TOKEN_MAX_ADJACENT_CHARS = 12;
function isPriceWithCurrency(
  before: string,
  candidate: string,
  after: string,
): boolean {
  const ascii = normalizeAutoReplyDigits(candidate);
  const digits = countDigits(candidate);
  if (ascii.startsWith("+")) return false;
  const hasFraction = /[.,٫٬]/u.test(ascii);
  // A phone number written next to a price is still a phone number.
  if (digits > 8 && !hasFraction) return false;
  const windowBefore = before.slice(-PRICE_TOKEN_MAX_ADJACENT_CHARS);
  const windowAfter = after.slice(0, PRICE_TOKEN_MAX_ADJACENT_CHARS);
  return (
    CURRENCY_CONTEXT.test(windowBefore) || CURRENCY_CONTEXT.test(windowAfter)
  );
}

const PHONE_CANDIDATE = new RegExp(
  `[+]?[${ALL_DIGITS}][${ALL_DIGITS}\\s().-]{5,25}[${ALL_DIGITS}]`,
  "gu",
);
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu;
const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>()"']+/giu;
const WHATSAPP_JID_PATTERN = new RegExp(
  `[${ALL_DIGITS}]{5,20}(?:-[${ALL_DIGITS}]+)?@(?:s\\.whatsapp\\.net|g\\.us|lid|c\\.us|newsletter)`,
  "giu",
);

/**
 * Scrubs private customer data from free text before it is handed to an AI
 * provider. Applied by both automatic-reply queues (Meta and WhatsApp) and by
 * any code that serializes a customer message into a prompt.
 *
 * Deliberately conservative on *labels* (name, phone, delivery address): a
 * labelled field is redacted wholesale, whatever it contains. Unlabelled
 * content is redacted only when it unambiguously looks private — an email, a
 * URL, a WhatsApp JID or a phone-shaped run of 7–15 digits.
 */
export function redactWhatsAppPrivateData(value: string): string {
  const labeled = value
    .replace(
      /(?:اسم\s*(?:العميل|المستلم|المستخدم)?|الاسم|customer\s*name|name)\s*[:：=-]\s*[^\n,]+/giu,
      "الاسم: [محذوف]",
    )
    .replace(
      new RegExp(
        `(?:رقم\\s*(?:الهاتف|الجوال|التواصل|الهاتف الجوال)|الهاتف|الجوال|رقم\\s*التواصل|phone(?:\\s*number)?)\\s*[:：=-]?\\s*[+]?[${ALL_DIGITS}][${ALL_DIGITS}\\s().-]{5,23}[${ALL_DIGITS}]`,
        "giu",
      ),
      "رقم الهاتف: [محذوف]",
    )
    .replace(
      /(?:عنوان\s*التوصيل(?:\s*بالتفصيل)?|العنوان|مكان\s*التوصيل|delivery\s*address|address)\s*[:：=-]\s*[^\n]+/giu,
      "عنوان التوصيل: [محذوف]",
    );
  return labeled
    .replace(EMAIL_PATTERN, "[بريد محذوف]")
    .replace(URL_PATTERN, "[رابط محذوف]")
    .replace(WHATSAPP_JID_PATTERN, "[رقم محذوف]")
    .replace(PHONE_CANDIDATE, (candidate, offset, whole) => {
      const digits = countDigits(candidate);
      if (digits < 7 || digits > 15) return candidate;
      // A price written next to a currency word is catalog information the
      // reply needs — redacting it would teach the model the wrong price.
      const before = whole.slice(Math.max(0, offset - 24), offset);
      const after = whole.slice(offset + candidate.length);
      if (isPriceWithCurrency(before, candidate, after)) return candidate;
      return "[رقم محذوف]";
    });
}

/** Channel-neutral alias used by the Meta automatic-reply path. */
export const redactPrivateOrderData = redactWhatsAppPrivateData;

/** Redacts every turn of a conversation before it enters an AI prompt. */
export function redactPrivateDataTurns<
  T extends { role: "customer" | "business"; text: string },
>(turns: readonly T[]): T[] {
  return turns.map((turn) => ({ ...turn, text: redactPrivateOrderData(turn.text) }));
}

export function whatsappDirectMessageExpiry(
  timestamp: Date,
): Date {
  return new Date(
    timestamp.getTime() +
      WHATSAPP_DIRECT_MESSAGE_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  );
}

/**
 * The stored form of one outbound direct message.
 *
 * Every outbound row — an automatic reply, an order confirmation, a manual
 * reply from the inbox — is keyed, encrypted and given its expiry the same way,
 * and getting any of it wrong is silent: a wrong conversation key breaks the
 * thread's grouping, unencrypted text defeats the protection at rest, a missing
 * expiry keeps the message forever. The three writers spelled this out
 * separately; now they don't.
 *
 * Only the row's shape. When it is written — before the send so the inbox can
 * show a pending reply, or after it so nothing is recorded that did not go —
 * stays the caller's decision.
 */
export function outboundWhatsAppDirectMessageValues(input: {
  ownerId: string;
  workspaceId: string;
  instanceName: string;
  remoteJid: string;
  text: string;
  status: "sending" | "sent" | "failed";
  messageTimestamp: Date;
  providerMessageId?: string | null;
  clientRequestId?: string | null;
  /** Machine code for failed rows (e.g. the withheld auto-reply marker). */
  errorCode?: string | null;
}) {
  const conversationKey = whatsappDirectConversationKeys(
    input.workspaceId,
    input.instanceName,
    input.remoteJid,
  )[0]!;
  return {
    id: randomUUID(),
    ownerId: input.ownerId,
    workspaceId: input.workspaceId,
    instanceName: input.instanceName,
    remoteJidHash: conversationKey,
    encryptedRemoteJid: encryptWhatsAppDirectMessageValue(input.remoteJid),
    ...(input.providerMessageId === undefined
      ? {}
      : { providerMessageId: input.providerMessageId }),
    ...(input.clientRequestId === undefined
      ? {}
      : { clientRequestId: input.clientRequestId }),
    direction: "outbound" as const,
    status: input.status,
    ...(input.errorCode === undefined ? {} : { errorCode: input.errorCode }),
    encryptedTextBody: encryptWhatsAppDirectMessageValue(
      normalizeWhatsAppDirectMessageText(input.text),
    ),
    messageTimestamp: input.messageTimestamp,
    expiresAt: whatsappDirectMessageExpiry(input.messageTimestamp),
  };
}

export function buildWhatsAppDirectMessageContext(
  messages: Array<{
    direction: "inbound" | "outbound";
    textBody: string;
    messageTimestamp?: Date | null;
  }>,
  options?: {
    currentTimestamp?: Date | null;
    sessionGapMs?: number;
    maxAgeMs?: number;
    maxTurns?: number;
  },
) {
  const maxTurns = options?.maxTurns ?? 10;
  const sessionGapMs = options?.sessionGapMs ?? AUTO_REPLY_SESSION_GAP_MS;
  const maxAgeMs = options?.maxAgeMs ?? AUTO_REPLY_CONTEXT_MAX_AGE_MS;
  const nonEmpty = messages
    .map((message) => ({
      role:
        message.direction === "outbound"
          ? ("business" as const)
          : ("customer" as const),
      text: normalizeWhatsAppDirectMessageText(message.textBody),
      timestamp:
        message.messageTimestamp instanceof Date &&
        !Number.isNaN(message.messageTimestamp.getTime())
          ? message.messageTimestamp.getTime()
          : null,
    }))
    .filter((message) => message.text.length > 0);

  const anchorTime =
    options?.currentTimestamp instanceof Date &&
    !Number.isNaN(options.currentTimestamp.getTime())
      ? options.currentTimestamp.getTime()
      : nonEmpty.at(-1)?.timestamp ?? null;

  const selected: Array<{ role: "customer" | "business"; text: string }> = [];
  let nextTime = anchorTime;
  for (let index = nonEmpty.length - 1; index >= 0; index -= 1) {
    if (selected.length >= maxTurns) break;
    const entry = nonEmpty[index]!;
    if (anchorTime !== null && entry.timestamp !== null) {
      if (nextTime !== null && nextTime - entry.timestamp > sessionGapMs) break;
      if (anchorTime - entry.timestamp > maxAgeMs) break;
      nextTime = entry.timestamp;
    }
    selected.unshift({ role: entry.role, text: entry.text });
  }
  return selected;
}