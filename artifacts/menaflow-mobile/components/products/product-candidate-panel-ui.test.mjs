import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const screen = readFileSync(
  new URL("./ProductCatalogScreen.tsx", import.meta.url),
  "utf8",
);
const panel = readFileSync(
  new URL("./ProductCandidatePostsPanel.tsx", import.meta.url),
  "utf8",
);

test("candidate browsing owns the deferred search and paged query state", () => {
  assert.match(screen, /<ProductCandidatePostsPanel/);
  assert.doesNotMatch(screen, /const candidates = useInfiniteQuery/);
  assert.match(panel, /const \[open, setOpen\] = useState/);
  assert.match(panel, /const \[search, setSearch\] = useState/);
  assert.match(panel, /useDeferredValue\(search\.trim\(\)\)/);
  assert.match(panel, /const query = useInfiniteQuery/);
  assert.match(panel, /query\.data\?\.pages\.flatMap/);
});

test("candidate query does not run until the disclosure, focus, and workspace are ready", () => {
  assert.match(panel, /visible &&\s*isFocused &&\s*open &&\s*scopeReady/);
  assert.match(panel, /if \(!visible\) return null/);
  assert.match(panel, /isLocalAuthDisabled \|\| Boolean\(userId\)/);
  assert.match(panel, /query\.isError && !query\.data/);
  assert.match(panel, /query\.hasNextPage/);
});
