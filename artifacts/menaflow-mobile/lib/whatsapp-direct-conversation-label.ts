/**
 * One label, two sources. Evolution supplies the customer's display name in
 * `pushName`/`senderName`; the DM inbox exposes the saved value as
 * `senderName`. When there is no usable name the phone-derived
 * `customerNumber` remains the label, exactly as before.
 */
export function whatsappDirectConversationLabel(conversation: {
  senderName?: string | null;
  customerNumber: string;
}): string {
  const name = conversation.senderName?.trim();
  // eslint-disable-next-line no-control-regex -- intentionally rejects C0/DEL control characters in WhatsApp sender names
  if (!name || name.length > 120 || /[\u0000-\u001f\u007f]/.test(name)) {
    return conversation.customerNumber;
  }
  return name;
}
