// ---------------------------------------------------------------------------
// The tone picker and the generation endpoint must agree on the same four
// voices. The picker lives in the publish modal; the list the endpoint accepts
// lives in `TONE_LABELS` on the server. A tone the modal offers but the server
// rejects is a 400 the merchant cannot act on, and a tone the server supports
// but the modal never offers is a feature nobody can reach.
//
// Checked by reading both files rather than importing them: one is a React
// Native component and the other opens a database pool, and neither is
// loadable in a plain test process. The check is about the strings matching,
// which is exactly what a source read can see.
// ---------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = new URL("..", import.meta.url).pathname;

const modal = readFileSync(
  join(root, "components", "products", "ProductPublishModal.tsx"),
  "utf8",
);
const server = readFileSync(
  join(root, "..", "api-server", "src", "routes", "product-post-text.ts"),
  "utf8",
);

/** The `value:` strings of the modal's picker. */
function modalTones() {
  const block = /const POST_TEXT_TONES[\s\S]*?\];/.exec(modal);
  assert.ok(block, "could not find POST_TEXT_TONES in the publish modal");
  return [...block[0].matchAll(/value:\s*"([a-z]+)"/g)].map(([, tone]) => tone);
}

/** The keys of the server's TONE_LABELS map. */
function serverTones() {
  const block = /const TONE_LABELS[^{]*\{([\s\S]*?)\n\};/.exec(server);
  assert.ok(block, "could not find TONE_LABELS on the server");
  return [...block[1].matchAll(/^\s{2}([a-z]+):/gm)].map(([, tone]) => tone);
}

test("the picker offers exactly the tones the endpoint accepts", () => {
  const offered = modalTones().sort();
  const accepted = serverTones().sort();
  assert.deepEqual(offered, accepted);
});

test("the picker has no duplicate chips and a default that is one of them", () => {
  const offered = modalTones();
  assert.equal(new Set(offered).size, offered.length, "duplicate tone chip");
  const fallback = /useState<ProductPostTone>\("([a-z]+)"\)/.exec(modal);
  assert.ok(fallback, "the picker has no explicit default");
  assert.ok(
    offered.includes(fallback[1]),
    `default ${fallback[1]} is not offered`,
  );
});

test("every tone carries a label a merchant can read", () => {
  const block = /const POST_TEXT_TONES[\s\S]*?\];/.exec(modal)[0];
  const pairs = [
    ...block.matchAll(/value:\s*"([a-z]+)",\s*label:\s*"([^"]+)"/g),
  ];
  assert.equal(pairs.length, modalTones().length, "a tone chip has no label");
  for (const [, tone, label] of pairs) {
    assert.ok(label.trim().length > 0, `${tone} has an empty label`);
  }
});

test("the generation call site passes the chosen tone through", () => {
  // `tone: "promotional"` hardcoded was the bug this picker fixes; a regression
  // would put it back without failing anything else. Both the catalog and the
  // product detail screen call the endpoint through the shared workflow.
  const workflow = readFileSync(
    join(root, "hooks", "use-product-publish-workflow.ts"),
    "utf8",
  );
  const dialog = readFileSync(
    join(root, "components", "products", "ProductPublishDialog.tsx"),
    "utf8",
  );
  for (const callSite of [workflow, dialog]) {
    assert.ok(
      !/tone:\s*"promotional"/.test(callSite),
      "the call site hardcodes a tone again, so the picker does nothing",
    );
  }
  assert.ok(
    /generatePostTextFor\.mutate\(\{[\s\S]*?\btone,/.test(workflow),
    "the call site does not forward the chosen tone",
  );
  assert.match(dialog, /onGeneratePostText=\{workflow\.generatePostText\}/);
});

test("the AI quota note reflects the active tone instead of hardcoding promotional", () => {
  assert.doesNotMatch(
    modal,
    /النبرة:\s*تسويقية\s*·/,
    "the AI quota note still hardcodes «تسويقية» instead of the selected tone",
  );
  assert.match(modal, /النبرة:\s*\{selectedToneLabel\}\s*·/);
});

test("the publish review modal uses CairoTextInput, brand platform icons, and safe-area sheet layout", () => {
  assert.match(modal, /<CairoTextInput/);
  assert.doesNotMatch(modal, /<TextInput\b/);
  assert.match(modal, /<SocialPlatformIcon\s+platform=\{account\.channel\}/);
  assert.match(modal, /useSafeAreaInsets/);
  assert.match(modal, /accessibilityViewIsModal/);
});
