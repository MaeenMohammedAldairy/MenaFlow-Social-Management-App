import assert from "node:assert/strict";
import test from "node:test";
import {
  extractMediaItemsFromMessage,
  extractWhatsAppReplyToRemoteId,
  hasWhatsAppQuotedReplyStructure,
  extractWhatsAppTextFromMessage,
  extractWhatsAppWebhookMessageId,
  filterHistoryRecordsForGroup,
  getWhatsAppRecordRemoteJids,
  isWhatsAppRevokeProtocolMessage,
} from "./whatsapp-message-scope.ts";

test("unwraps ephemeralMessage, viewOnceMessageV2, and documentWithCaptionMessage for media and text", () => {
  const ephemeralImage = {
    ephemeralMessage: {
      message: {
        imageMessage: {
          mimetype: "image/jpeg",
          url: "https://mmg.whatsapp.net/img-1",
          caption: "عطر عود فاخر 250 ريال",
          fileLength: 42_000,
        },
      },
    },
  };
  assert.equal(extractWhatsAppTextFromMessage(ephemeralImage), "عطر عود فاخر 250 ريال");
  const ephemeralMedia = extractMediaItemsFromMessage(ephemeralImage);
  assert.equal(ephemeralMedia.length, 1);
  assert.equal(ephemeralMedia[0].mediaType, "image");
  assert.equal(ephemeralMedia[0].caption, "عطر عود فاخر 250 ريال");
  assert.equal(ephemeralMedia[0].sourceMessage, ephemeralImage);

  const viewOnceVideo = {
    viewOnceMessageV2: {
      message: {
        videoMessage: {
          mimetype: "video/mp4",
          url: "https://mmg.whatsapp.net/vid-1",
          caption: "فيديو المنتج",
        },
      },
    },
  };
  assert.equal(extractWhatsAppTextFromMessage(viewOnceVideo), "فيديو المنتج");
  const viewOnceMedia = extractMediaItemsFromMessage(viewOnceVideo);
  assert.equal(viewOnceMedia.length, 1);
  assert.equal(viewOnceMedia[0].mediaType, "video");

  const docWithCaption = {
    documentWithCaptionMessage: {
      message: {
        documentMessage: {
          mimetype: "application/pdf",
          fileName: "catalog.pdf",
          url: "https://mmg.whatsapp.net/doc-1",
          caption: "كتالوج الأسعار",
        },
      },
    },
  };
  assert.equal(extractWhatsAppTextFromMessage(docWithCaption), "كتالوج الأسعار");
  const docMedia = extractMediaItemsFromMessage(docWithCaption);
  assert.equal(docMedia.length, 1);
  assert.equal(docMedia[0].mediaType, "document");
  assert.equal(docMedia[0].fileName, "catalog.pdf");
});

test("extracts text from editedMessage and protocolMessage.editedMessage wrappers", () => {
  const edited = {
    editedMessage: {
      message: {
        protocolMessage: {
          type: 14,
          key: { id: "ORIG-123" },
          editedMessage: {
            conversation: "السعر الجديد 199 ريال",
          },
        },
      },
    },
  };
  assert.equal(extractWhatsAppTextFromMessage(edited), "السعر الجديد 199 ريال");
});

test("extracts replyToRemoteId from nested Baileys contextInfo wrappers", () => {
  assert.equal(
    extractWhatsAppReplyToRemoteId({
      message: {
        extendedTextMessage: {
          text: "متوفر الآن",
          contextInfo: { stanzaId: "QUOTED-TEXT-1" },
        },
      },
    }),
    "QUOTED-TEXT-1",
  );
  assert.equal(
    extractWhatsAppReplyToRemoteId({
      message: {
        ephemeralMessage: {
          message: {
            imageMessage: {
              mimetype: "image/jpeg",
              contextInfo: { stanzaId: "QUOTED-IMG-2" },
            },
          },
        },
      },
    }),
    "QUOTED-IMG-2",
  );
  assert.equal(
    extractWhatsAppReplyToRemoteId({ replyTo: "DIRECT-REPLY-3" }),
    "DIRECT-REPLY-3",
  );
});

test("reads a reply that rides on quotedMessage instead of contextInfo", () => {
  // Baileys and Evolution both carry the answered message under `quotedMessage`,
  // and some builds keep the stanza id inside it. The old walk read only
  // `contextInfo`, so a reply shaped this way produced no link at all — and the
  // reply rule is the strongest evidence the association engine has.
  assert.equal(
    extractWhatsAppReplyToRemoteId({
      message: {
        extendedTextMessage: {
          text: "بكم هذا؟",
          quotedMessage: {
            conversation: "منتج أ",
            contextInfo: { stanzaId: "QUOTED-INNER-1" },
          },
        },
      },
    }),
    "QUOTED-INNER-1",
  );
  // The id beside the quoted body, which is the other common layout.
  assert.equal(
    extractWhatsAppReplyToRemoteId({
      message: {
        imageMessage: {
          quotedMessage: { stanzaId: "QUOTED-SIDE-2" },
        },
      },
    }),
    "QUOTED-SIDE-2",
  );
  // The protocol name the same payload travels under. `conversation` is a plain
  // string in a real payload, so the quote rides on a typed message beside it —
  // the shape a provider actually sends for a quoted plain-text reply.
  assert.equal(
    extractWhatsAppReplyToRemoteId({
      message: {
        conversation: "متوفر",
        extendedTextMessage: {
          text: "متوفر",
          quotedMessagePayload: { stanzaId: "QUOTED-PROTOCOL-3" },
        },
      },
    }),
    "QUOTED-PROTOCOL-3",
  );
  // An explicit reply still wins without any of that structure.
  assert.equal(
    extractWhatsAppReplyToRemoteId({ replyTo: "DIRECT-REPLY-4" }),
    "DIRECT-REPLY-4",
  );
});

test("tells «not a reply» apart from «a reply with no stanza id»", () => {
  // The distinction is the whole point: the first is a fact about the message,
  // the second is a defect in what we read. They used to look identical — every
  // reply in production reads as «not a reply» — so the channel could be dead
  // and nothing would say so.
  assert.equal(hasWhatsAppQuotedReplyStructure(null), false, "no payload");
  assert.equal(
    hasWhatsAppQuotedReplyStructure({ message: { conversation: "منتج أ" } }),
    false,
    "a plain message is not a reply",
  );
  assert.equal(
    hasWhatsAppQuotedReplyStructure({
      message: { extendedTextMessage: { text: "x", contextInfo: {} } },
    }),
    false,
    "context info without a quoted message is not a reply",
  );
  // Now a real reply shape, resolvable and not.
  assert.equal(
    hasWhatsAppQuotedReplyStructure({
      message: { extendedTextMessage: { contextInfo: { stanzaId: "OK" } } },
    }),
    true,
  );
  assert.equal(
    hasWhatsAppQuotedReplyStructure({
      message: { extendedTextMessage: { quotedMessage: { stanzaId: "OK" } } },
    }),
    true,
  );
  // A quoted body with no id anywhere: the reply exists, the target does not.
  assert.equal(
    hasWhatsAppQuotedReplyStructure({
      message: { extendedTextMessage: { quotedMessage: { conversation: "منتج" } } },
    }),
    true,
  );
  assert.equal(
    hasWhatsAppQuotedReplyStructure({
      message: { imageMessage: { contextInfo: { quotedMessage: { conversation: "x" } } } },
    }),
    true,
  );
});

test("detects protocolMessage REVOKE payloads and resolves target message ID", () => {
  const revokeNumeric = {
    message: {
      protocolMessage: {
        type: 0,
        key: { id: "TARGET-MSG-1", remoteJid: "120363012345678901@g.us" },
      },
    },
  };
  const revokeNamed = {
    protocolMessage: {
      type: "REVOKE",
      key: { id: "TARGET-MSG-2" },
    },
  };
  const editProtocol = {
    protocolMessage: {
      type: 14,
      key: { id: "TARGET-MSG-3" },
      editedMessage: { conversation: "معدل" },
    },
  };
  assert.equal(isWhatsAppRevokeProtocolMessage(revokeNumeric), true);
  assert.equal(isWhatsAppRevokeProtocolMessage(revokeNamed), true);
  assert.equal(isWhatsAppRevokeProtocolMessage(editProtocol), false);

  assert.equal(
    extractWhatsAppWebhookMessageId(
      { id: "REVOKE-ENVELOPE-ID" },
      { id: "db-uuid-1" },
      revokeNumeric,
    ),
    "TARGET-MSG-1",
  );
  // Normal messages strictly prefer key.id over internal DB UUIDs on payload/candidate.
  assert.equal(
    extractWhatsAppWebhookMessageId(
      { id: "WA-STANZA-ID" },
      { id: "internal-db-uuid" },
      { id: "candidate-uuid", conversation: "مرحبا" },
    ),
    "WA-STANZA-ID",
  );
});

test("getWhatsAppRecordRemoteJids and filterHistoryRecordsForGroup ignore quotedMessage JIDs", () => {
  const targetGroup = "120363012345678901@g.us";
  const otherGroup = "120363099999999999@g.us";
  const crossQuotedRecord = {
    key: { remoteJid: otherGroup, id: "msg-other" },
    message: {
      extendedTextMessage: {
        text: "رد من مجموعة أخرى",
        contextInfo: {
          remoteJid: targetGroup,
          stanzaId: "quoted-from-target",
        },
      },
    },
  };
  const altMatchedRecord = {
    key: { remoteJid: "12345@lid", remoteJidAlt: targetGroup, id: "msg-alt" },
  };
  assert.deepEqual(getWhatsAppRecordRemoteJids(crossQuotedRecord), {
    primary: otherGroup,
    alternates: [],
  });
  assert.deepEqual(
    filterHistoryRecordsForGroup([crossQuotedRecord, altMatchedRecord], targetGroup),
    [altMatchedRecord],
  );
});
