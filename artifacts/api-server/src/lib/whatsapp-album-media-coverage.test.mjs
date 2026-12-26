import assert from "node:assert/strict";
import test from "node:test";

import { buildAlbumMediaCoverage } from "./whatsapp-album-media-coverage.ts";

const now = new Date("2026-12-26T12:00:00Z");
const days = (count) => count * 24 * 60 * 60 * 1000;
const ago = (count) => new Date(now.getTime() - days(count)).toISOString();
const ALBUM = "album:7f00c0ffee";

let seq = 0;
function message(overrides = {}) {
  const id = overrides.id ?? `m${(seq += 1)}`;
  return {
    id,
    remoteMessageId: id,
    senderId: "phone:967700000000",
    textBody: null,
    caption: null,
    mediaAvailable: true,
    mediaGroupId: "7f00c0ffee",
    mediaGroupSource: "protocol_association",
    mediaGroupExpectedCount: 0,
    messageTimestamp: ago(1),
    createdAt: ago(1),
    replyToRemoteId: null,
    mediaCount: 1,
    ...overrides,
  };
}

function image(overrides = {}) {
  const id = overrides.id ?? `media${(seq += 1)}`;
  return {
    id,
    messageId: overrides.messageId,
    mediaType: "image",
    mimeType: "image/jpeg",
    downloadStatus: "stored",
    failureReason: null,
    ...overrides,
  };
}

const EXPIRED = "WHATSAPP_MEDIA_EXPIRED_UPSTREAM";
const TRANSPORT = "EVOLUTION_API_REQUEST_FAILED";

test("a fully stored album is complete once every photo is read", () => {
  const first = message();
  const second = message();
  const rows = [
    image({ messageId: first.id, id: "a" }),
    image({ messageId: second.id, id: "b" }),
  ];

  const unread = buildAlbumMediaCoverage({
    messages: [first, second],
    media: rows,
    read: new Set(),
    now,
  });
  assert.deepEqual(
    {
      analyzed: unread.get(first.id).analyzedImages,
      expected: unread.get(first.id).expectedImages,
      expired: unread.get(first.id).expiredImages,
      incomplete: unread.get(first.id).incomplete,
      note: unread.get(first.id).note,
    },
    {
      analyzed: 0,
      expected: 2,
      expired: 0,
      incomplete: true,
      note: "incomplete_album",
    },
  );

  const read = buildAlbumMediaCoverage({
    messages: [first, second],
    media: rows,
    read: new Set(["a", "b"]),
    now,
  });
  assert.equal(read.get(second.id).incomplete, false);
  assert.equal(read.get(second.id).note, undefined);
});

test("an album whose only shortfall is expired photos is complete, not incomplete", () => {
  // The live case: four posted photos, every one expired before it could be
  // downloaded, so a pass that waited on them could never finish.
  const messages = [message(), message(), message(), message()];
  const rows = messages.map((item) =>
    image({
      messageId: item.id,
      id: `lost-${item.id}`,
      downloadStatus: "failed",
      failureReason: EXPIRED,
    }),
  );

  const coverage = buildAlbumMediaCoverage({
    messages,
    media: rows,
    read: new Set(),
    now,
  });

  for (const item of messages) {
    const entry = coverage.get(item.id);
    assert.equal(entry.expectedImages, 0, "expired photos are not awaited");
    assert.equal(
      entry.expiredImages,
      4,
      "the album's four lost photos, reported per message",
    );
    assert.equal(entry.incomplete, false);
    assert.equal(entry.note, undefined);
  }
});

test("a transient failure is still awaited, and does not read as expired", () => {
  const album = [message(), message()];
  const rows = [
    image({ messageId: album[0].id, id: "ok" }),
    image({
      messageId: album[1].id,
      id: "retryable",
      downloadStatus: "failed",
      failureReason: TRANSPORT,
    }),
  ];

  const coverage = buildAlbumMediaCoverage({
    messages: album,
    media: rows,
    read: new Set(["ok"]),
    now,
  });

  assert.equal(coverage.get(album[0].id).expectedImages, 2);
  assert.equal(coverage.get(album[0].id).expiredImages, 0);
  assert.equal(coverage.get(album[0].id).incomplete, true);
  assert.equal(coverage.get(album[0].id).note, "incomplete_album");
});

test("a failed row on an old message counts as expired even without a recorded reason", () => {
  const old = message({ messageTimestamp: ago(40), createdAt: ago(40) });
  const coverage = buildAlbumMediaCoverage({
    messages: [old],
    media: [
      image({
        messageId: old.id,
        id: "unlabeled",
        downloadStatus: "failed",
        failureReason: TRANSPORT,
      }),
    ],
    read: new Set(),
    now,
  });

  const entry = coverage.get(old.id);
  assert.equal(entry.expiredImages, 1);
  assert.equal(entry.expectedImages, 0);
  assert.equal(
    entry.incomplete,
    false,
    "a single-photo group is never an album gap",
  );
});

test("a photo already read stays evidence even when its row now reads expired", () => {
  const album = [message(), message()];
  const coverage = buildAlbumMediaCoverage({
    messages: album,
    media: [
      image({ messageId: album[0].id, id: "read" }),
      image({
        messageId: album[1].id,
        id: "gone",
        downloadStatus: "failed",
        failureReason: EXPIRED,
      }),
    ],
    read: new Set(["read"]),
    now,
  });

  const entry = coverage.get(album[0].id);
  assert.equal(entry.analyzedImages, 1);
  assert.equal(entry.expectedImages, 1);
  assert.equal(entry.expiredImages, 1);
  assert.equal(entry.incomplete, false);
});

test("a declared-but-missing photo blocks a recent album and is excused on an old one", () => {
  const recent = [message({ mediaGroupExpectedCount: 3 }), message()];
  const recentCoverage = buildAlbumMediaCoverage({
    messages: recent,
    media: [
      image({ messageId: recent[0].id, id: "r1" }),
      image({ messageId: recent[1].id, id: "r2" }),
    ],
    read: new Set(["r1", "r2"]),
    now,
  });
  assert.equal(recentCoverage.get(recent[0].id).expectedImages, 3);
  assert.equal(recentCoverage.get(recent[0].id).incomplete, true);

  const old = [
    message({
      mediaGroupExpectedCount: 3,
      messageTimestamp: ago(45),
      createdAt: ago(45),
    }),
    message({ messageTimestamp: ago(45), createdAt: ago(45) }),
  ];
  const oldCoverage = buildAlbumMediaCoverage({
    messages: old,
    media: [
      image({ messageId: old[0].id, id: "o1" }),
      image({ messageId: old[1].id, id: "o2" }),
    ],
    read: new Set(["o1", "o2"]),
    now,
  });
  assert.equal(
    oldCoverage.get(old[0].id).incomplete,
    false,
    "past the upstream window the missing slot can never arrive",
  );
});

test("a video sibling does not count as an unread photo", () => {
  const first = message({ mediaGroupExpectedCount: 2 });
  const second = message({
    mediaCount: 0,
    mediaAvailable: false,
    messageType: "video",
    mediaDownloadStatus: "not_required",
  });
  const coverage = buildAlbumMediaCoverage({
    messages: [first, second],
    media: [
      image({ messageId: first.id, id: "only-image" }),
      {
        ...image({ messageId: second.id, id: "clip" }),
        mediaType: "video",
        mimeType: "video/mp4",
      },
    ],
    read: new Set(["only-image"]),
    now,
  });

  const entry = coverage.get(first.id);
  assert.equal(entry.expectedImages, 1);
  assert.equal(entry.incomplete, false);
});

test("a loose photo outside an album is never reported as an incomplete album", () => {
  const loose = message({
    mediaGroupId: null,
    mediaGroupSource: null,
    mediaGroupExpectedCount: 0,
  });
  const coverage = buildAlbumMediaCoverage({
    messages: [loose],
    media: [image({ messageId: loose.id, id: "single" })],
    read: new Set(),
    now,
  });

  assert.equal(coverage.get(loose.id).incomplete, false);
  assert.equal(coverage.get(loose.id).note, undefined);
});

test("a paused pass marks only groups that still hold unread photos", () => {
  const pendingAlbum = [message({ mediaGroupId: "album-pending" })];
  const expiredAlbum = [message({ mediaGroupId: "album-expired" })];
  const coverage = buildAlbumMediaCoverage({
    messages: pendingAlbum.concat(expiredAlbum),
    media: [
      image({ messageId: pendingAlbum[0].id, id: "pending" }),
      image({
        messageId: expiredAlbum[0].id,
        id: "expired",
        downloadStatus: "failed",
        failureReason: EXPIRED,
      }),
    ],
    read: new Set(),
    paused: true,
    now,
  });

  assert.equal(coverage.get(pendingAlbum[0].id).analysisPaused, true);
  assert.equal(coverage.get(expiredAlbum[0].id).analysisPaused, undefined);
});

test("every message of an album reports the album's own tallies", () => {
  const album = [message(), message(), message()];
  const coverage = buildAlbumMediaCoverage({
    messages: album,
    media: [
      image({ messageId: album[0].id, id: "1" }),
      image({ messageId: album[1].id, id: "2" }),
      image({
        messageId: album[2].id,
        id: "3",
        downloadStatus: "failed",
        failureReason: EXPIRED,
      }),
    ],
    read: new Set(["1"]),
    now,
  });

  for (const item of album) {
    assert.deepEqual(coverage.get(item.id), {
      analyzedImages: 1,
      expectedImages: 2,
      expiredImages: 1,
      incomplete: true,
      note: "incomplete_album",
    });
  }
});
