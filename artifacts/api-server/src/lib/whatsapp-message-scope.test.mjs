import assert from "node:assert/strict";
import test from "node:test";
import {
  extractMediaItemsFromMessage,
  extractWhatsAppReplyToRemoteId,
  extractWhatsAppTextFromMessage,
  extractWhatsAppWebhookBatch,
  extractWhatsAppWebhookMessageId,
  filterHistoryRecordsForGroup,
  getWhatsAppRecordRemoteJids,
  hasWhatsAppImportedContentChanged,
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
  assert.equal(
    extractWhatsAppTextFromMessage(ephemeralImage),
    "عطر عود فاخر 250 ريال",
  );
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
  assert.equal(
    extractWhatsAppTextFromMessage(docWithCaption),
    "كتالوج الأسعار",
  );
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
    filterHistoryRecordsForGroup(
      [crossQuotedRecord, altMatchedRecord],
      targetGroup,
    ),
    [altMatchedRecord],
  );
});

test("history reply variants never substitute the current or quoted content key", () => {
  for (const ref of [
    { replyTo: { key: { id: "parent" } } },
    { quotedMsgId: "parent" },
    { message: { imageMessage: { contextInfo: { stanzaID: "parent" } } } },
  ]) {
    assert.equal(
      extractWhatsAppReplyToRemoteId({ key: { id: "self" }, ...ref }),
      "parent",
    );
  }
  assert.equal(
    extractWhatsAppReplyToRemoteId({
      key: { id: "self" },
      quotedMessage: { contextInfo: { stanzaId: "ancestor" } },
    }),
    null,
  );
});

test("classifies stickerMessage (even image/webp), documentMessage, and audio/ptt/voice nodes accurately", () => {
  const sticker = extractMediaItemsFromMessage({
    stickerMessage: { mimetype: "image/webp", directPath: "/s/1" },
  });
  assert.equal(sticker.length, 1);
  assert.equal(sticker[0].mediaType, "sticker");

  const docWithImageMime = extractMediaItemsFromMessage({
    documentMessage: {
      mimetype: "image/jpeg",
      fileName: "scan.jpg",
      directPath: "/d/1",
    },
  });
  assert.equal(docWithImageMime.length, 1);
  assert.equal(docWithImageMime[0].mediaType, "document");

  for (const key of ["audioMessage", "pttMessage", "voiceMessage"]) {
    const audio = extractMediaItemsFromMessage({
      [key]: { mimetype: "audio/ogg; codecs=opus", directPath: `/a/${key}` },
    });
    assert.equal(audio.length, 1, key);
    assert.equal(audio[0].mediaType, "audio", key);
  }
});

test("classifies imageMessage and videoMessage without mimetype without inventing a MIME type", () => {
  const img = extractMediaItemsFromMessage({
    imageMessage: { directPath: "/i/no-mime", fileLength: 1024 },
  });
  assert.equal(img.length, 1);
  assert.equal(img[0].mediaType, "image");
  assert.equal(img[0].mimeType, null);

  const vid = extractMediaItemsFromMessage({
    videoMessage: { directPath: "/v/no-mime", fileLength: 2048 },
  });
  assert.equal(vid.length, 1);
  assert.equal(vid[0].mediaType, "video");
  assert.equal(vid[0].mimeType, null);

  // An imageMessage claiming a video MIME still keeps mediaType "image" so
  // download-time validation catches the mediaType/mimeType mismatch.
  const spoofed = extractMediaItemsFromMessage({
    imageMessage: { mimetype: "video/mp4", directPath: "/i/spoof" },
  });
  assert.equal(spoofed[0].mediaType, "image");
  assert.equal(spoofed[0].mimeType, "video/mp4");
});

test("extracts ptvMessage as video with caption and reply reference, and merges distinct captions with direct text", () => {
  const ptv = {
    ptvMessage: {
      mimetype: "video/mp4",
      url: "https://mmg.whatsapp.net/ptv-1",
      caption: "شرح سريع للساعة 150 ريال",
      contextInfo: { stanzaId: "ORIG-PTV-1" },
    },
  };
  assert.equal(extractWhatsAppTextFromMessage(ptv), "شرح سريع للساعة 150 ريال");
  assert.equal(extractWhatsAppReplyToRemoteId({ message: ptv }), "ORIG-PTV-1");
  const media = extractMediaItemsFromMessage(ptv);
  assert.equal(media.length, 1);
  assert.equal(media[0].mediaType, "video");

  // Distinct direct text and caption are merged without dropping either.
  assert.equal(
    extractWhatsAppTextFromMessage({
      text: "عرض اليوم",
      videoMessage: { caption: "سعر خاص 2500 ريال" },
    }),
    "عرض اليوم\nسعر خاص 2500 ريال",
  );

  // Identical text and caption are deduplicated.
  assert.equal(
    extractWhatsAppTextFromMessage({
      conversation: "عرض اليوم",
      videoMessage: { caption: "عرض اليوم" },
    }),
    "عرض اليوم",
  );
});

test("extractWhatsAppWebhookBatch expands data.keys delete batches and inherits remoteJid", () => {
  const expanded = extractWhatsAppWebhookBatch({
    event: "messages.delete",
    data: {
      remoteJid: "123@g.us",
      keys: [
        { id: "m1", fromMe: false },
        { id: "m2", remoteJid: "456@g.us" },
        { key: { id: "m3", remoteJid: "789@g.us" } },
      ],
    },
  });
  assert.equal(expanded?.length, 3);
  assert.deepEqual(expanded?.[0].key, {
    id: "m1",
    fromMe: false,
    remoteJid: "123@g.us",
  });
  assert.equal(expanded?.[0].remoteJid, "123@g.us");
  assert.equal(expanded?.[1].remoteJid, "456@g.us");
  assert.deepEqual(expanded?.[2], { key: { id: "m3", remoteJid: "789@g.us" } });

  assert.deepEqual(extractWhatsAppWebhookBatch({ data: { keys: [] } }), []);
});

test("edited-message detection: identical replays are no-ops, text/caption edits are changes", () => {
  const stored = { textBody: "السعر 4750 ريال", caption: null };
  // Duplicate webhook replay: same effective content.
  assert.equal(hasWhatsAppImportedContentChanged(stored, { ...stored }), false);
  // A price correction changes textBody.
  assert.equal(
    hasWhatsAppImportedContentChanged(stored, {
      textBody: "السعر 4500 ريال",
      caption: null,
    }),
    true,
  );
  // A caption-only edit (text null coalesced to stored) still counts.
  assert.equal(
    hasWhatsAppImportedContentChanged(stored, {
      textBody: "السعر 4750 ريال",
      caption: "تعديل: السعر للجنوب مختلف",
    }),
    true,
  );
  // First sighting is never a "change" — the initial job insert handles it.
  assert.equal(hasWhatsAppImportedContentChanged(null, stored), false);
  assert.equal(hasWhatsAppImportedContentChanged(undefined, stored), false);
  // Null and empty are the same readable content.
  assert.equal(
    hasWhatsAppImportedContentChanged(
      { textBody: null, caption: "" },
      { textBody: "", caption: null },
    ),
    false,
  );
});
