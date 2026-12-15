import assert from "node:assert/strict";
import test from "node:test";
import {
  buildWhatsAppDirectMessageContext,
  classifyWhatsAppDirectMessage,
  decryptWhatsAppDirectMessageValue,
  encryptWhatsAppDirectMessageValue,
  isWhatsAppDirectPhoneJid,
  normalizeWhatsAppDirectJid,
  normalizeWhatsAppDirectMessageText,
  normalizeWhatsAppDirectSenderName,
  whatsappDirectSenderNameFromPayload,
  outboundWhatsAppDirectMessageValues,
  redactWhatsAppPrivateData,
  selectWhatsAppDirectJid,
  whatsappDirectMessageExpiry,
  whatsappDirectMessagePlaceholder,
  whatsappDirectPhoneNumber,
  whatsappDirectConversationKeys,
  WHATSAPP_DIRECT_MESSAGE_RETENTION_DAYS,
} from "./whatsapp-direct-messages.ts";

test("normalizes phone and LID JIDs and prefers a phone alternate for replies", () => {
  assert.equal(
    normalizeWhatsAppDirectJid("967777123456:4@s.whatsapp.net"),
    "967777123456@s.whatsapp.net",
  );
  assert.equal(
    selectWhatsAppDirectJid(
      "12345678901234@lid",
      "967777123456@s.whatsapp.net",
    ),
    "967777123456@s.whatsapp.net",
  );
  assert.equal(
    selectWhatsAppDirectJid("12345678901234@lid"),
    "12345678901234@lid",
  );
  assert.equal(isWhatsAppDirectPhoneJid("12345678901234@lid"), false);
  assert.equal(selectWhatsAppDirectJid("120363000000000000@g.us"), null);
  assert.equal(
    whatsappDirectPhoneNumber("967777123456:4@s.whatsapp.net"),
    "967777123456",
  );
  assert.throws(
    () => whatsappDirectPhoneNumber("12345678901234@lid"),
    /WHATSAPP_RECIPIENT_PHONE_REQUIRED/,
  );
});

test("classifies media-only messages for a non-empty inbox display", () => {
  assert.equal(
    classifyWhatsAppDirectMessage(
      {
        ephemeralMessage: {
          message: { imageMessage: { mimetype: "image/jpeg" } },
        },
      },
      null,
    ),
    "image",
  );
  assert.equal(
    classifyWhatsAppDirectMessage({ audioMessage: {} }, null),
    "audio",
  );
  assert.equal(
    classifyWhatsAppDirectMessage({ locationMessage: {} }, null),
    "location",
  );
  assert.equal(
    classifyWhatsAppDirectMessage({ conversation: "مرحبًا" }, "مرحبًا"),
    "text",
  );
  assert.match(whatsappDirectMessagePlaceholder("image"), /المرفق غير محفوظ/);
});

test("expires direct messages after the configured retention period", () => {
  const timestamp = new Date("2026-11-13T00:00:00.000Z");
  assert.equal(WHATSAPP_DIRECT_MESSAGE_RETENTION_DAYS, 90);
  assert.equal(
    whatsappDirectMessageExpiry(timestamp).toISOString(),
    "2027-02-11T00:00:00.000Z",
  );
});

test("builds ordered customer/business context and omits blank messages", () => {
  const context = buildWhatsAppDirectMessageContext([
    { direction: "inbound", textBody: "كم السعر؟" },
    { direction: "outbound", textBody: "السعر 6500 ريال." },
    { direction: "inbound", textBody: "   " },
  ]);

  assert.deepEqual(context, [
    { role: "customer", text: "كم السعر؟" },
    { role: "business", text: "السعر 6500 ريال." },
  ]);
});

test("drops WhatsApp context messages older than the session gap when timestamps are provided", () => {
  const context = buildWhatsAppDirectMessageContext(
    [
      {
        direction: "inbound",
        textBody: "رف منظم",
        messageTimestamp: new Date("2026-12-04T17:54:00.000Z"),
      },
      {
        direction: "outbound",
        textBody: "السعر 4000 ريال.",
        messageTimestamp: new Date("2026-12-04T17:54:30.000Z"),
      },
      {
        direction: "inbound",
        textBody: "السلام عليكم",
        messageTimestamp: new Date("2026-12-07T22:00:00.000Z"),
      },
      {
        direction: "outbound",
        textBody: "وعليكم السلام",
        messageTimestamp: new Date("2026-12-07T22:00:30.000Z"),
      },
    ],
    {
      currentTimestamp: new Date("2026-12-07T22:01:00.000Z"),
      maxTurns: 20,
    },
  );
  assert.deepEqual(context, [
    { role: "customer", text: "السلام عليكم" },
    { role: "business", text: "وعليكم السلام" },
  ]);
});

test("bounds stored direct message text", () => {
  assert.equal(normalizeWhatsAppDirectMessageText("  مرحبًا  "), "مرحبًا");
  assert.equal(
    normalizeWhatsAppDirectMessageText("x".repeat(5000)).length,
    4000,
  );
});

test("encrypts message content and finds conversations during key rotation", () => {
  const originalKey = process.env.ENCRYPTION_KEY;
  const originalPreviousKey = process.env.ENCRYPTION_KEY_PREVIOUS;
  try {
    process.env.ENCRYPTION_KEY = "old-direct-message-encryption-key";
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    const encrypted = encryptWhatsAppDirectMessageValue("نص خاص");
    const oldConversationKey = whatsappDirectConversationKeys(
      "workspace-1",
      "instance-1",
      "967777123456@s.whatsapp.net",
    )[0];

    process.env.ENCRYPTION_KEY = "new-direct-message-encryption-key";
    process.env.ENCRYPTION_KEY_PREVIOUS = "old-direct-message-encryption-key";
    const lookupKeys = whatsappDirectConversationKeys(
      "workspace-1",
      "instance-1",
      "967777123456@s.whatsapp.net",
    );

    assert.equal(decryptWhatsAppDirectMessageValue(encrypted), "نص خاص");
    assert.equal(lookupKeys[0] === oldConversationKey, false);
    assert.equal(lookupKeys.includes(oldConversationKey), true);
    assert.equal(lookupKeys[0]?.length, 64);
  } finally {
    if (originalKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = originalKey;
    if (originalPreviousKey === undefined)
      delete process.env.ENCRYPTION_KEY_PREVIOUS;
    else process.env.ENCRYPTION_KEY_PREVIOUS = originalPreviousKey;
  }
});

test("an outbound row is keyed, encrypted and expired the same way whoever writes it", () => {
  // Three writers used to spell this out — the automatic reply, the order
  // confirmation, the manual reply — and a slip in any one of them is silent.
  const originalKey = process.env.ENCRYPTION_KEY;
  try {
    process.env.ENCRYPTION_KEY = "outbound-row-encryption-key";
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    const sentAt = new Date("2026-11-24T08:00:00.000Z");
    const row = outboundWhatsAppDirectMessageValues({
      ownerId: "owner-1",
      workspaceId: "workspace-1",
      instanceName: "instance-1",
      remoteJid: "967777123456@s.whatsapp.net",
      text: "  تأكيد طلبك  ",
      status: "sent",
      messageTimestamp: sentAt,
      providerMessageId: "provider-message-1",
    });

    assert.equal(row.direction, "outbound");
    assert.equal(row.status, "sent");
    assert.equal(row.ownerId, "owner-1");
    assert.equal(row.instanceName, "instance-1");
    assert.match(row.id, /^[0-9a-f-]{36}$/u);
    assert.equal(
      row.remoteJidHash,
      whatsappDirectConversationKeys(
        "workspace-1",
        "instance-1",
        "967777123456@s.whatsapp.net",
      )[0],
    );
    // Neither the number nor the text is stored in the clear, and the text is
    // what the inbox will render back.
    assert.equal(
      decryptWhatsAppDirectMessageValue(row.encryptedRemoteJid),
      "967777123456@s.whatsapp.net",
    );
    assert.equal(
      decryptWhatsAppDirectMessageValue(row.encryptedTextBody),
      "تأكيد طلبك",
    );
    assert.equal(
      row.expiresAt.toISOString(),
      new Date(
        sentAt.getTime() +
          WHATSAPP_DIRECT_MESSAGE_RETENTION_DAYS * 24 * 60 * 60 * 1000,
      ).toISOString(),
    );

    // A manual reply is written before the send, so it has no provider id yet
    // and must not carry an `undefined` key the insert would reject.
    const pending = outboundWhatsAppDirectMessageValues({
      ownerId: "owner-1",
      workspaceId: "workspace-1",
      instanceName: "instance-1",
      remoteJid: "967777123456@s.whatsapp.net",
      text: "رد يدوي",
      status: "sending",
      messageTimestamp: sentAt,
      clientRequestId: "reply-1",
    });
    assert.equal("providerMessageId" in pending, false);
    assert.equal(pending.clientRequestId, "reply-1");
    assert.equal(pending.status, "sending");
  } finally {
    if (originalKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = originalKey;
  }
});

test("redacts private order details before building AI prompts", () => {
  const redacted = redactWhatsAppPrivateData(
    "المنتج: المصحف\nاسم المستلم: فاطمة علي\nرقم الهاتف: +967777123456\nعنوان التوصيل بالتفصيل: صنعاء، حدة",
  );

  assert.match(redacted, /المنتج: المصحف/);
  assert.doesNotMatch(redacted, /فاطمة علي|967777123456|صنعاء، حدة/);
  assert.match(redacted, /\[محذوف\]/);
});
test("uses Evolution's pushName/senderName fields and rejects non-names", () => {
  assert.equal(
    whatsappDirectSenderNameFromPayload({
      pushName: "  ميناء  ",
      senderName: "أخرى",
    }),
    "ميناء",
  );
  assert.equal(
    whatsappDirectSenderNameFromPayload({}, { senderName: "Sanaa Store" }),
    "Sanaa Store",
  );
  assert.equal(
    whatsappDirectSenderNameFromPayload({
      pushName: "   ",
      senderName: "ميناء",
    }),
    "ميناء",
  );
  assert.equal(
    whatsappDirectSenderNameFromPayload({
      pushName: "967777123456@s.whatsapp.net",
    }),
    null,
    "a JID is an identity, not a display name",
  );
  assert.equal(
    whatsappDirectSenderNameFromPayload({ pushName: "967777123456" }),
    null,
  );
  assert.equal(whatsappDirectSenderNameFromPayload({ pushName: " \n " }), null);
  assert.equal(normalizeWhatsAppDirectSenderName("x".repeat(121)), null);
  assert.equal(normalizeWhatsAppDirectSenderName(42), null);
});

test("redacts phone numbers written in Arabic-Indic and Extended Arabic-Indic digits", () => {
  const arabicDigits = redactWhatsAppPrivateData(
    "كلمني على ٠٩٦٧٧٧٧١٢٣٤٥٦ بسرعة",
  );
  assert.equal(arabicDigits.includes("٧٧٧١٢٣٤٥٦"), false);
  const extended = redactWhatsAppPrivateData("رقمي ۰۹۶۷۷۷۱۲۳۴۵۶");
  assert.equal(extended.includes("۷۷۷۱۲۳۴۵۶"), false);
});

test("conversation keys cover every configured key so a key rotation never strands a thread", () => {
  const configuredKey = process.env.ENCRYPTION_KEY;
  const configuredPrevious = process.env.ENCRYPTION_KEY_PREVIOUS;
  try {
    process.env.ENCRYPTION_KEY = "current-key";
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    const single = whatsappDirectConversationKeys(
      "ws",
      "inst",
      "967777123456@s.whatsapp.net",
    );
    assert.equal(single.length, 1);

    // A rotation rotates the lookup hash, so the worker must find the row that
    // was written under the previous key. Only the current key is written now;
    // both must be searched.
    process.env.ENCRYPTION_KEY_PREVIOUS = "previous-key";
    const rotated = whatsappDirectConversationKeys(
      "ws",
      "inst",
      "967777123456@s.whatsapp.net",
    );
    assert.equal(rotated.length, 2);
    assert.equal(rotated.includes(single[0]), true);
    assert.notEqual(rotated[0], rotated[1]);

    // Both keys configured but identical must not produce a duplicate lookup
    // (DISTINCT on a duplicate IN list would silently return two rows for one).
    process.env.ENCRYPTION_KEY_PREVIOUS = "current-key";
    assert.equal(
      whatsappDirectConversationKeys(
        "ws",
        "inst",
        "967777123456@s.whatsapp.net",
      ).length,
      1,
    );
  } finally {
    if (configuredKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = configuredKey;
    if (configuredPrevious === undefined)
      delete process.env.ENCRYPTION_KEY_PREVIOUS;
    else process.env.ENCRYPTION_KEY_PREVIOUS = configuredPrevious;
  }
});

test("redacts emails, URLs and WhatsApp JIDs anywhere in free text", () => {
  const redacted = redactWhatsAppPrivateData(
    "مراسلتي على fatima@example.com أو عبر https://wa.me/967777123456 أو 967777123456@s.whatsapp.net",
  );
  assert.equal(redacted.includes("fatima@example.com"), false);
  assert.equal(redacted.includes("wa.me"), false);
  assert.equal(redacted.includes("@s.whatsapp.net"), false);
});

test("keeps prices written next to a currency word while redacting phone-shaped runs", () => {
  const kept = redactWhatsAppPrivateData("السيارة بسعر 1250000 ريال فقط");
  assert.match(kept, /1250000 ريال/);
  const redacted = redactWhatsAppPrivateData(
    "رقمي المفضل 967777123456 متاح دائما",
  );
  assert.equal(redacted.includes("967777123456"), false);
});

test("a phone number beside a price is still redacted, while prices survive", () => {
  // The price exemption is what keeps catalog facts in the prompt; it must not
  // hand a phone number a free pass just because a currency word is nearby.
  const mixed = redactWhatsAppPrivateData(
    "سعر الباب 250 ريال، رقمي 967777123456",
  );
  assert.match(mixed, /250 ريال/);
  assert.equal(mixed.includes("967777123456"), false);

  // Arabic-Indic digits get the same treatment.
  const arabicIndic = redactWhatsAppPrivateData(
    "عطني سعرها ٦٥٠٠ ريال ورقه ٧٧٧١٢٣٤٥٦",
  );
  assert.match(arabicIndic, /٦٥٠٠ ريال/);
  assert.equal(arabicIndic.includes("٧٧٧١٢٣٤٥٦"), false);

  // A bare phone number with no currency word was always redacted.
  assert.equal(
    redactWhatsAppPrivateData("هاتفي 777123456").includes("777123456"),
    false,
  );

  // A long number next to a currency word is a price, not a phone: it stays.
  assert.match(
    redactWhatsAppPrivateData("السيارة بسعر 1250000 ريال فقط"),
    /1250000 ريال/,
  );
});

test("redactPrivateDataTurns scrubs every turn including business replies", async () => {
  const { redactPrivateDataTurns } =
    await import("./whatsapp-direct-messages.ts");
  const turns = redactPrivateDataTurns([
    { role: "customer", text: "رقم طلبي 967777123456" },
    { role: "business", text: "تم تسجيله على 967777123456 بنجاح" },
  ]);
  assert.ok(turns.every((turn) => !turn.text.includes("967777123456")));
});

test("redaction is idempotent on already-scrubbed text", () => {
  const once = redactWhatsAppPrivateData("رقم الهاتف: +967777123456");
  const twice = redactWhatsAppPrivateData(once);
  assert.equal(twice, once);
});
