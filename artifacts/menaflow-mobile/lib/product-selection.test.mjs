import assert from "node:assert/strict";
import test from "node:test";
import { toggleSelectedId, toggleVisibleIds } from "./product-selection.ts";

test("single selection is immutable, toggles off, and respects the cap", () => {
  const selected = new Set(["a", "b"]);
  const removed = toggleSelectedId(selected, "a", 2);
  assert.deepEqual([...removed], ["b"]);
  assert.deepEqual([...selected], ["a", "b"]);
  assert.equal(toggleSelectedId(selected, "c", 2), null);
  assert.deepEqual([...toggleSelectedId(selected, "c", 3)], ["a", "b", "c"]);
  assert.deepEqual([...toggleSelectedId(selected, "c")], ["a", "b", "c"]);
});

test("bulk selection adds only what fits and reports omitted visible products", () => {
  const selected = new Set(["a", "b"]);
  const result = toggleVisibleIds(selected, ["b", "c", "d", "e"], false, 4);
  assert.deepEqual([...result.selected], ["a", "b", "c", "d"]);
  assert.equal(result.limitReached, true);
  assert.deepEqual([...selected], ["a", "b"]);
});

test("bulk deselection removes only visible products and preserves selections elsewhere", () => {
  const result = toggleVisibleIds(
    new Set(["a", "b", "c", "outside"]),
    ["a", "b", "c"],
    true,
    3,
  );
  assert.deepEqual([...result.selected], ["outside"]);
  assert.equal(result.limitReached, false);
});

test("bulk selection with duplicate visible IDs stays unique", () => {
  const result = toggleVisibleIds(
    new Set(["existing"]),
    ["a", "a", "b"],
    false,
    5,
  );
  assert.deepEqual([...result.selected], ["existing", "a", "b"]);
  assert.equal(result.limitReached, false);
});
