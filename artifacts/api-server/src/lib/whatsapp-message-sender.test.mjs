import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalWhatsAppSenderId,
  chooseStoredSenderName,
  isWhatsAppNumericLid,
  resolveMessageSenderId,
  sameWhatsAppSender,
} from "./whatsapp-message-sender.ts";

test("outgoing group messages with fromMe set use the canonical linked business phone", () => {
  const businessPhone = "+967777187184";
  assert.equal(
    resolveMessageSenderId(
      { fromMe: true, participant: undefined },
      businessPhone,
    ),
    "phone:967777187184",
  );
  assert.equal(
    resolveMessageSenderId(
      { fromMe: false, participant: "967700000001@s.whatsapp.net" },
      businessPhone,
    ),
    "phone:967700000001",
  );
  // The linked business number speaking as a participant JID (or with a device
  // suffix / local trunk zero) resolves to the exact same identity as fromMe.
  assert.equal(
    resolveMessageSenderId(
      { fromMe: false, participant: "967777187184:12@s.whatsapp.net" },
      businessPhone,
    ),
    "phone:967777187184",
  );
  assert.equal(
    resolveMessageSenderId(
      { fromMe: false, participant: "777187184@s.whatsapp.net" },
      businessPhone,
    ),
    "phone:967777187184",
  );
});

test("fromMe without a linked number falls back to participant, then sender, then null", () => {
  assert.equal(resolveMessageSenderId({ fromMe: true }, null), null);
  assert.equal(
    resolveMessageSenderId(
      { fromMe: false, sender: "967700000002@s.whatsapp.net" },
      "+967777187184",
    ),
    "phone:967700000002",
  );
  assert.equal(
    resolveMessageSenderId({ fromMe: false }, "+967777187184"),
    null,
  );
});

test("LID participant with participantAlt or senderPn collapses to the phone identity", () => {
  assert.equal(
    resolveMessageSenderId(
      {
        fromMe: false,
        participant: "184920173645@lid",
        participantAlt: "967777187184@s.whatsapp.net",
      },
      null,
    ),
    "phone:967777187184",
  );
  assert.equal(
    resolveMessageSenderId(
      {
        fromMe: false,
        participant: "184920173645@lid",
        senderPn: "967777187184:4@s.whatsapp.net",
      },
      null,
    ),
    "phone:967777187184",
  );
  assert.equal(
    resolveMessageSenderId(
      { fromMe: false, participant: "184920173645@lid" },
      null,
    ),
    "lid:184920173645",
  );
});

test("canonicalWhatsAppSenderId folds Arabic digits, 00 prefix, and device suffixes", () => {
  assert.equal(
    canonicalWhatsAppSenderId("٠٠٩٦٧٧٧٧١٨٧١٨٤"),
    "phone:967777187184",
  );
  assert.equal(
    canonicalWhatsAppSenderId("+967 77 718 7184"),
    "phone:967777187184",
  );
  assert.equal(canonicalWhatsAppSenderId("120363@g.us"), null);
  assert.equal(canonicalWhatsAppSenderId("seller-1"), "seller-1");
  assert.equal(canonicalWhatsAppSenderId(null), null);
});

test("sameWhatsAppSender never equates unknown senders or different authors", () => {
  assert.equal(sameWhatsAppSender(null, null), false);
  assert.equal(sameWhatsAppSender(null, "967777187184@s.whatsapp.net"), false);
  assert.equal(
    sameWhatsAppSender(
      "967777187184@s.whatsapp.net",
      "967700000001@s.whatsapp.net",
    ),
    false,
  );
  assert.equal(
    sameWhatsAppSender("184920173645@lid", "967777187184@s.whatsapp.net"),
    false,
  );
  assert.equal(
    sameWhatsAppSender(
      "184920173645@lid",
      "+967777187184",
      new Map([["lid:184920173645", "phone:967777187184"]]),
    ),
    true,
  );
});

test("a bare 14-15 digit LID is an identity, and only that shape counts", () => {
  // The shape Evolution puts in `pushName` when it omits `key.participant`.
  assert.equal(isWhatsAppNumericLid("12345678901234"), true);
  assert.equal(isWhatsAppNumericLid("123456789012345"), true);
  assert.equal(isWhatsAppNumericLid("  123456789012345  "), true);
  // A phone number, a short id, a name, or a LID JID are not this shape: a
  // 9-13 digit value may be a real number, and treating it as a LID would strip
  // a merchant's own phone out of a name column.
  assert.equal(isWhatsAppNumericLid("967777187184"), false);
  assert.equal(isWhatsAppNumericLid("1234567890123"), false);
  assert.equal(isWhatsAppNumericLid("1234567890123456"), false);
  assert.equal(isWhatsAppNumericLid("123456789012345@lid"), false);
  assert.equal(isWhatsAppNumericLid("ابو محمد"), false);
  assert.equal(isWhatsAppNumericLid(""), false);
  assert.equal(isWhatsAppNumericLid(null), false);
  assert.equal(isWhatsAppNumericLid(undefined), false);
  assert.equal(isWhatsAppNumericLid(123456789012345), false);
});

test("the name stored for a message is the registry's, the payload's, or none", () => {
  // The registry knows what to call this LID: a number must not survive.
  assert.equal(
    chooseStoredSenderName({
      rawName: "123456789012345",
      identity: { displayName: "ابو محمد" },
    }),
    "ابو محمد",
  );
  // The registry knows the LID but not a name: the number stays, because it is
  // the only trace a later pass can attribute the row from.
  assert.equal(
    chooseStoredSenderName({
      rawName: "123456789012345",
      identity: { displayName: null },
    }),
    "123456789012345",
  );
  // No registry answer at all — same rule.
  assert.equal(
    chooseStoredSenderName({ rawName: "123456789012345", identity: null }),
    "123456789012345",
  );
  // A real name from the payload is kept as sent and trimmed.
  assert.equal(
    chooseStoredSenderName({
      rawName: "  متجر صنعاء ",
      identity: { displayName: "متجر صنعاء" },
    }),
    "متجر صنعاء",
  );
  assert.equal(
    chooseStoredSenderName({ rawName: "متجر صنعاء", identity: null }),
    "متجر صنعاء",
  );
  // Nothing to store is stored as nothing, not as an empty string.
  assert.equal(
    chooseStoredSenderName({ rawName: "   ", identity: null }),
    null,
  );
  assert.equal(chooseStoredSenderName({ rawName: null, identity: null }), null);
  assert.equal(
    chooseStoredSenderName({ rawName: null, identity: { displayName: "  " } }),
    null,
  );
});
