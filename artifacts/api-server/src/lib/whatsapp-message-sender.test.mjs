import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalWhatsAppSenderId,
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
