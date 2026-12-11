import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(
  new URL("./workspace-deletion.ts", import.meta.url),
  "utf8",
);
const workspaceCreationSource = await readFile(
  new URL("./workspace-context.ts", import.meta.url),
  "utf8",
);

test("Clerk deletion claims use an attempt fence, not a lossy timestamp lease", () => {
  assert.match(
    source,
    /attempts = j\.attempts \+ 1[\s\S]*?lease_expires_at = now\(\)/,
  );
  assert.match(source, /status = 'processing' AND attempts = \$2/);
  assert.doesNotMatch(source, /lease_expires_at = \$2/);
});

test("an expired final Clerk deletion attempt becomes terminal after a worker crash", () => {
  assert.match(
    source,
    /SET status = 'failed',[\s\S]*?WHERE status = 'processing' AND attempts >= \$1[\s\S]*?lease_expires_at < now\(\)/,
  );
  assert.match(source, /CLERK_DELETE_MAX_ATTEMPTS = 5/);
});

test("Clerk deletion serializes with new-workspace creation and rechecks membership", () => {
  assert.match(
    workspaceCreationSource,
    /pg_advisory_xact_lock\(hashtextextended\(\$\{userId\}, 0\)\)/,
  );
  assert.match(source, /pg_advisory_xact_lock\(hashtextextended\(\$1, 0\)\)/);
  assert.match(
    source,
    /FROM public\.mena_workspace_members WHERE user_id = \$1 LIMIT 1/,
  );
});
