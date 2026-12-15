/**
 * Tests for the post channel vocabulary.
 *
 * `mena_posts.channels` is a JSON array with no database constraint, so what
 * counts as a channel is decided here and nowhere else. The behaviour that
 * matters: an unknown or malformed entry is dropped, never rejected, because a
 * row written by an older client must not make a post unpublishable; and
 * `whatsapp` is a channel a post can carry but never one Meta is asked to
 * publish to.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { normalizeChannels, publishableChannels } from "./post-channels.ts";

test("a value that is not an array has no channels", () => {
  for (const value of [
    null,
    undefined,
    "facebook",
    7,
    {},
    { facebook: true },
  ]) {
    assert.deepEqual(normalizeChannels(value), []);
    assert.deepEqual(publishableChannels(value), []);
  }
});

test("an empty array has no channels", () => {
  assert.deepEqual(normalizeChannels([]), []);
  assert.deepEqual(publishableChannels([]), []);
});

test("channels are trimmed and lower-cased", () => {
  assert.deepEqual(normalizeChannels([" Facebook ", "INSTAGRAM\t"]), [
    "facebook",
    "instagram",
  ]);
  // Arabic-Indic and full-width digits are not channel names; only the
  // whitespace around a name is removed.
  assert.deepEqual(normalizeChannels(["\u00a0whatsapp\u2003"]), ["whatsapp"]);
});

test("a repeated channel is kept once, in its first position", () => {
  assert.deepEqual(
    normalizeChannels(["instagram", "facebook", "Instagram", "FACEBOOK"]),
    ["instagram", "facebook"],
  );
});

test("blank and non-string entries are dropped", () => {
  assert.deepEqual(
    normalizeChannels([
      "",
      "   ",
      null,
      undefined,
      0,
      1,
      true,
      {},
      ["facebook"],
      "facebook",
    ]),
    ["facebook"],
  );
});

test("an unknown channel is dropped without taking the known ones with it", () => {
  assert.deepEqual(
    normalizeChannels(["tiktok", "facebook", "x", "snapchat", "instagram"]),
    ["facebook", "instagram"],
  );
  assert.deepEqual(publishableChannels(["tiktok", "facebook", "x"]), [
    "facebook",
  ]);
});

test("whatsapp is a channel a post carries but never a publish target", () => {
  assert.deepEqual(normalizeChannels(["whatsapp"]), ["whatsapp"]);
  assert.deepEqual(publishableChannels(["whatsapp"]), []);
  assert.deepEqual(
    publishableChannels(["whatsapp", "facebook", "whatsapp", "instagram"]),
    ["facebook", "instagram"],
  );
});

test("publishableChannels only ever answers facebook or instagram", () => {
  const candidates = [
    "facebook",
    "instagram",
    "whatsapp",
    "tiktok",
    "Facebook",
    " INSTAGRAM ",
    "face book",
    "facebook\n",
    "meta",
  ];
  for (const value of publishableChannels(candidates)) {
    assert.ok(
      value === "facebook" || value === "instagram",
      `unexpected publish target ${value}`,
    );
  }
  assert.deepEqual(publishableChannels(candidates), ["facebook", "instagram"]);
});

test("normalizing does not modify the array it was given", () => {
  const input = [" Facebook ", "facebook", "tiktok"];
  const copy = [...input];
  normalizeChannels(input);
  publishableChannels(input);
  assert.deepEqual(input, copy);
});
