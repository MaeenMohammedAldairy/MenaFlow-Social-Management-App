import assert from "node:assert/strict";
import test from "node:test";

import {
  WHATSAPP_SYNC_GROUP_PAGE_SIZE,
  whatsappSyncGroupPage,
} from "./whatsapp-sync-group-page.ts";

const groups = Array.from({ length: 63 }, (_, index) => `group-${index + 1}`);

test("sync group pages are bounded and preserve order", () => {
  assert.equal(WHATSAPP_SYNC_GROUP_PAGE_SIZE, 25);
  assert.deepEqual(whatsappSyncGroupPage(groups, 0).items, groups.slice(0, 25));
  assert.deepEqual(
    whatsappSyncGroupPage(groups, 1).items,
    groups.slice(25, 50),
  );
  assert.deepEqual(whatsappSyncGroupPage(groups, 2).items, groups.slice(50));
});

test("sync group page clamps invalid and out-of-range page indexes", () => {
  assert.equal(whatsappSyncGroupPage(groups, 99).page, 2);
  assert.equal(whatsappSyncGroupPage(groups, -4).page, 0);
  assert.equal(whatsappSyncGroupPage(groups, Number.NaN).page, 0);
  assert.equal(whatsappSyncGroupPage([], 0).pageCount, 1);
});
