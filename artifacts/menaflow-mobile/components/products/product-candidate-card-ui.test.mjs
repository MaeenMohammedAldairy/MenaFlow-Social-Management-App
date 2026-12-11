import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const card = readFileSync(
  new URL("./ProductPostCandidateCard.tsx", import.meta.url),
  "utf8",
);
const screen = readFileSync(
  new URL("./ProductCatalogScreen.tsx", import.meta.url),
  "utf8",
);
const panel = readFileSync(
  new URL("./ProductCandidatePostsPanel.tsx", import.meta.url),
  "utf8",
);

test("candidate card keeps import feedback scoped to the pending post and disables duplicate imports", () => {
  assert.match(card, /importing && pendingPostId === post\.id/);
  assert.match(card, /disabled=\{importing\}/);
  assert.match(screen, /pendingPostId=\{importPost\.variables \?\? null\}/);
});

test("candidate browsing owns its search, paging, and query state outside the catalog screen", () => {
  assert.match(screen, /<ProductCandidatePostsPanel/);
  assert.doesNotMatch(screen, /const candidates = useInfiniteQuery/);
  assert.match(panel, /const \[search, setSearch\] = useState/);
  assert.match(panel, /useDeferredValue\(search\.trim\(\)\)/);
  assert.match(panel, /const query = useInfiniteQuery/);
  assert.match(panel, /query\.data\?\.pages\.flatMap/);
  assert.match(panel, /\[query\.data\]/);
  assert.match(panel, /query\.isFetchNextPageError/);
});

test("candidate card keeps media previews bounded and labeled accessibly", () => {
  assert.match(card, /mediaPreviews\.slice\(0, 4\)/);
  assert.match(card, /accessibilityLabel=\{`وسائط المنشور/);
  assert.match(card, /label="معاينة وسيط المنشور"/);
});
