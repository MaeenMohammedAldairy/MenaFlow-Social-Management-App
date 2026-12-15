import assert from "node:assert/strict";
import test from "node:test";
import { productRequestGroupIds } from "./product-request-navigation.ts";

test("batch navigation retains every distinct group in its original order", () => {
  assert.deepEqual(productRequestGroupIds('["album-b","album-a","album-b"]'), [
    "album-b",
    "album-a",
  ]);
  assert.equal(
    productRequestGroupIds(
      JSON.stringify(
        Array.from({ length: 200 }, (_, index) => `group-${index}`),
      ),
    ).length,
    200,
  );
});

test("bad or oversized navigation parameters are ignored", () => {
  for (const input of [
    undefined,
    "invalid",
    '[" "]',
    "[123]",
    JSON.stringify(Array(201).fill("group")),
  ]) {
    assert.deepEqual(productRequestGroupIds(input), []);
  }
});
