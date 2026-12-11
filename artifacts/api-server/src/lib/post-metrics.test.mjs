import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  parseFacebookInsights,
  parseInstagramInsights,
} from "./post-metrics-parse.ts";

const source = await readFile(
  new URL("./post-metrics.ts", import.meta.url),
  "utf8",
);

test("the due-post selector correlates against mena_posts, not a missing alias", () => {
  const dueSql = source.match(/sql`EXISTS \([\s\S]*?`,\n/)?.[0];
  assert.ok(dueSql, "the per-channel due selector must exist");
  // Interpolated columns become the real table name. Raw `posts.foo` text is
  // invalid because this query does not alias `mena_posts` as `posts`.
  const rawSql = dueSql.replace(/\$\{[^}]+\}/g, "");
  assert.doesNotMatch(rawSql, /\bposts\./);
});
/**
 * Graph is inconsistent about which shape an insight takes: `{value}` for a post
 * metric, `{values:[{value}]}` on the insights edge, and a bare number for some
 * counters. These tests pin each shape, because a parser that silently returns
 * null for a shape it does not recognise shows an empty metric card and nobody
 * notices until a merchant does.
 */

test("an insights edge shaped values:[{value}] reads the latest point", () => {
  const fields = parseInstagramInsights(
    { views: { values: [{ value: 40 }, { value: 120 }] } },
    {},
  );
  assert.equal(fields.impressions, 120);
});

test("a post metric shaped value reads directly", () => {
  const fields = parseInstagramInsights(
    {
      views: { value: 900 },
      reach: { value: 500 },
      shares: { value: 12 },
      saved: { value: 7 },
    },
    {},
  );
  assert.deepEqual(
    {
      impressions: fields.impressions,
      reach: fields.reach,
      shares: fields.shares,
      saves: fields.saves,
    },
    { impressions: 900, reach: 500, shares: 12, saves: 7 },
  );
});

test("instagram counts likes and comments off the media object", () => {
  const fields = parseInstagramInsights(
    {},
    { like_count: 88, comments_count: 9 },
  );
  assert.equal(fields.likes, 88);
  assert.equal(fields.comments, 9);
});

test("a bare number is accepted for a counter", () => {
  const fields = parseInstagramInsights({ shares: 4 }, { like_count: 2 });
  assert.equal(fields.shares, 4);
  assert.equal(fields.likes, 2);
});

test("a metric Graph did not return is null, never zero", () => {
  const fields = parseInstagramInsights({}, {});
  // Zero would claim "nobody saw this"; null says "we did not learn that".
  for (const [name, value] of Object.entries(fields)) {
    if (name === "sourceTimestamps") continue;
    assert.equal(value, null, `${name} must not become 0`);
  }
});

test("malformed insight payloads do not throw", () => {
  const fields = parseInstagramInsights(
    { views: null, reach: { values: [] }, shares: "12" },
    {},
  );
  assert.equal(fields.impressions, null);
  assert.equal(fields.reach, null);
  assert.equal(fields.shares, null, "a string is not a count");
});

test("facebook reads engagement summaries from the post object", () => {
  const fields = parseFacebookInsights(
    {
      post_impressions: { value: 2000 },
      post_impressions_unique: { value: 1400 },
      post_clicks: { value: 33 },
    },
    {
      likes: { summary: { total_count: 55 } },
      comments: { summary: { total_count: 6 } },
      shares: { count: 3 },
    },
  );
  assert.equal(fields.impressions, 2000);
  assert.equal(fields.reach, 1400);
  assert.equal(fields.likes, 55);
  assert.equal(fields.comments, 6);
  assert.equal(fields.shares, 3);
  assert.equal(fields.clicks, 33);
});

test("facebook leaves saves null rather than borrowing the Instagram field", () => {
  const fields = parseFacebookInsights({}, {});
  assert.equal(fields.saves, null);
});

test("a shares summary reads its total_count", () => {
  const fields = parseFacebookInsights(
    {},
    { shares: { summary: { total_count: 21 } } },
  );
  assert.equal(fields.shares, 21);
});

test("insights array points preserve source end times and distinct video views", () => {
  const fields = parseInstagramInsights(
    [
      {
        name: "views",
        values: [{ value: 140, end_time: "2026-12-09T11:00:00+0000" }],
      },
      {
        name: "reach",
        values: [{ value: 90, end_time: "2026-12-09T11:00:00+0000" }],
      },
    ],
    {},
  );
  assert.equal(
    fields.impressions,
    140,
    "legacy clients keep the views fallback",
  );
  assert.equal(fields.videoViews, 140);
  assert.equal(fields.nativeImpressions, null);
  assert.equal(fields.sourceTimestamps.views, "2026-12-09T11:00:00.000Z");
  assert.equal(fields.sourceTimestamps.reach, "2026-12-09T11:00:00.000Z");
});

test("an insights payload with no data object still parses", () => {
  const fields = parseInstagramInsights({ reach: { value: 5 } }, {});
  assert.equal(fields.reach, 5);
});
