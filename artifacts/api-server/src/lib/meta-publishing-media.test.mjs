import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { selectFacebookPhotoMedia } from "./meta-publishing-media.ts";
import { createMediaJpeg } from "./whatsapp-media-storage.ts";

test("Instagram image conversion produces an oriented JPEG", async () => {
  const png = await sharp({
    create: {
      width: 2,
      height: 3,
      channels: 4,
      background: { r: 255, g: 0, b: 0, alpha: 0.5 },
    },
  })
    .png()
    .toBuffer();

  const jpeg = await createMediaJpeg(png);
  const metadata = await sharp(jpeg).metadata();

  assert.equal(metadata.format, "jpeg");
  assert.deepEqual([metadata.width, metadata.height], [3, 3]);
});

test("Instagram images are padded without cropping into the supported aspect range", async () => {
  for (const [width, height] of [
    [100, 400],
    [400, 100],
    [100, 100],
    [100, 125],
    [190, 100],
  ]) {
    const source = await sharp({
      create: {
        width,
        height,
        channels: 3,
        background: { r: 200, g: 20, b: 20 },
      },
    })
      .png()
      .toBuffer();
    const { data, info } = await sharp(await createMediaJpeg(source))
      .raw()
      .toBuffer({ resolveWithObject: true });
    const ratio = info.width / info.height;
    assert.ok(ratio >= 0.8 && ratio <= 1.91, `${width}x${height}: ${ratio}`);
    // Opposite corners of the original red image remain visible after padding.
    const x = Math.floor((info.width - width) / 2);
    const y = Math.floor((info.height - height) / 2);
    for (const [px, py] of [
      [x + 2, y + 2],
      [x + width - 3, y + height - 3],
    ]) {
      const offset = (py * info.width + px) * info.channels;
      assert.ok(
        data[offset] > 150 && data[offset + 1] < 80,
        `${width}x${height} content cropped`,
      );
    }
    if (width === 100 && height === 100)
      assert.deepEqual([info.width, info.height], [100, 100]);
  }
});

test("Instagram image dimensions account for EXIF orientation and limit extreme canvases", async () => {
  const rotated = await sharp({
    create: { width: 400, height: 100, channels: 3, background: "red" },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const result = await sharp(await createMediaJpeg(rotated)).metadata();
  assert.ok(result.width / result.height >= 0.8);
  assert.equal(result.height, 400);
  const extreme = await sharp({
    create: { width: 1, height: 5000, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  const bounded = await sharp(await createMediaJpeg(extreme)).metadata();
  assert.ok(bounded.height <= 4096 && bounded.width <= 4096);
  assert.ok(bounded.width / bounded.height >= 0.8);
});

test("Facebook album selection excludes video and unsupported image formats", () => {
  const media = [
    { id: "one", mediaType: "image", mimeType: "image/jpeg" },
    { id: "two", mediaType: "video", mimeType: "video/mp4" },
    { id: "three", mediaType: "image", mimeType: "image/webp" },
    { id: "four", mediaType: "image", mimeType: "image/png" },
  ];

  const selection = selectFacebookPhotoMedia(media);
  assert.deepEqual(
    selection.photos.map((item) => item.id),
    ["one", "four"],
  );
  assert.equal(selection.omittedCount, 2);
});

test("Facebook albums are capped at ten supported photos and report omissions", () => {
  const media = Array.from({ length: 12 }, (_, index) => ({
    id: String(index),
    mediaType: "image",
    mimeType: "image/jpeg",
  }));

  const selection = selectFacebookPhotoMedia(media);
  assert.equal(selection.photos.length, 10);
  assert.equal(selection.omittedCount, 2);
});
