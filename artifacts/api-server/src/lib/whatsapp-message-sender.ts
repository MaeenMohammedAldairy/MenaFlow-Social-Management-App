/**
 * Which WhatsApp account authored a group message.
 *
 * Evolution reports group senders in two shapes: `participant` (the JID that
 * spoke) for other members, and `fromMe` for the linked business number itself,
 * whose JID the payload omits. The stored `senderId` is what the product
 * pipeline uses to tell a supplier's post from the merchant's own reply, so the
 * business number must be filled in explicitly rather than left null.
 */
export function resolveMessageSenderId(input: {
  fromMe: unknown;
  participant?: unknown;
  sender?: unknown;
}, businessPhone: string | null | undefined): string | null {
  if (input.fromMe === true && businessPhone) return businessPhone;
  if (typeof input.participant === "string") return input.participant;
  if (typeof input.sender === "string") return input.sender;
  return null;
}
