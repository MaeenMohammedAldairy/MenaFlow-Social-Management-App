import assert from "node:assert/strict";
import test from "node:test";
import { resolveMessageSenderId } from "./whatsapp-message-sender.ts";

test("outgoing group messages with fromMe set use the linked business phone", () => {
  const businessPhone = "+967777187184";
  assert.equal(
    resolveMessageSenderId(
      { fromMe: true, participant: undefined },
      businessPhone,
    ),
    businessPhone,
  );
  assert.equal(
    resolveMessageSenderId(
      { fromMe: false, participant: "967700000001@s.whatsapp.net" },
      businessPhone,
    ),
    "967700000001@s.whatsapp.net",
  );
});

test("fromMe without a linked number falls back to participant, then sender, then null", () => {
  assert.equal(resolveMessageSenderId({ fromMe: true }, null), null);
  assert.equal(
    resolveMessageSenderId(
      { fromMe: false, sender: "967700000002@s.whatsapp.net" },
      "+967777187184",
    ),
    "967700000002@s.whatsapp.net",
  );
  assert.equal(resolveMessageSenderId({ fromMe: false }, "+967777187184"), null);
});
