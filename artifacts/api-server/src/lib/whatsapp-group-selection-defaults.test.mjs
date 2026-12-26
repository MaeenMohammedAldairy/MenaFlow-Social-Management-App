import assert from "node:assert/strict";
import test from "node:test";
import "./test-support/ts-extension-hooks.mjs";
import {
  PRODUCT_AUTO_EXTRACT_DEFAULT,
  resolveProductAutoExtractForSelection,
} from "./whatsapp-group-selection-defaults.ts";

test("automatic product extraction is manual first", () => {
  // `docs/HOW_IT_WORKS.md`: «الافتراضي يدوي منذ الترحيل 20261128010000».
  // Turning it on spends AI credit on every message of the group, so it may only
  // ever be a value a person chose.
  assert.equal(PRODUCT_AUTO_EXTRACT_DEFAULT, false);
});

test("a brand-new group is not opted into automatic extraction by being selected", () => {
  // The live case: a merchant ticks a supplier group to read it and presses save
  // without touching the auto switch. Before this default, an older client that
  // omitted the list made every such group extract automatically.
  assert.equal(
    resolveProductAutoExtractForSelection({
      groupJid: "120363430177130458@g.us",
      savedValue: undefined,
      explicitJids: null,
    }),
    false,
  );
});

test("omitting the list retains what the group already had, on and off", () => {
  const explicitJids = null;
  assert.equal(
    resolveProductAutoExtractForSelection({
      groupJid: "a@g.us",
      savedValue: true,
      explicitJids,
    }),
    true,
    "a group the merchant turned on stays on when another save omits the field",
  );
  assert.equal(
    resolveProductAutoExtractForSelection({
      groupJid: "b@g.us",
      savedValue: false,
      explicitJids,
    }),
    false,
  );
  assert.equal(
    resolveProductAutoExtractForSelection({
      groupJid: "c@g.us",
      savedValue: null,
      explicitJids,
    }),
    false,
    "a stored null is no setting at all",
  );
});

test("an explicit list is the whole truth, including its absences", () => {
  const on = new Set(["on@g.us"]);
  assert.equal(
    resolveProductAutoExtractForSelection({
      groupJid: "on@g.us",
      explicitJids: on,
    }),
    true,
  );
  assert.equal(
    resolveProductAutoExtractForSelection({
      groupJid: "off@g.us",
      explicitJids: on,
    }),
    false,
  );
  // A group that was on and is missing from the list was turned off in the
  // app the merchant was looking at; the list wins over the stored value.
  assert.equal(
    resolveProductAutoExtractForSelection({
      groupJid: "was-on@g.us",
      savedValue: true,
      explicitJids: on,
    }),
    false,
  );
  // An empty list is a decision too ("nothing is automatic"), not an omission.
  assert.equal(
    resolveProductAutoExtractForSelection({
      groupJid: "was-on@g.us",
      savedValue: true,
      explicitJids: new Set(),
    }),
    false,
  );
});
