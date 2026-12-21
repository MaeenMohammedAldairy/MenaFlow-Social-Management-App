/**
 * B6b — dead-job revival: planning is pure and printable, applying goes
 * through the approved reprocess path, and dead job rows are REVIVED IN PLACE
 * (never deleted or rewritten behind the path).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The module imports @workspace/db, which only needs the URL to EXIST at load
// (the pool connects lazily) — these tests never query it. The local-DB
// escape hatch is the repo's own opt-in for non-Supabase URLs.
process.env.DATABASE_URL ??= "postgres://user:pass@localhost:5432/dry-run";
process.env.MENA_ALLOW_LOCAL_DB ??= "true";

const { planDeadJobRevival } =
  await import("./whatsapp-dead-job-revival.ts?run=b6b");

const deadJob = (id, messageId, extra = {}) => ({
  jobId: id,
  workspaceId: "workspace",
  messageId,
  status: "failed",
  deadLetterAt: new Date("2026-12-01T00:00:00.000Z"),
  messageExists: true,
  ...extra,
});

test("the plan batches by the B6a flag (default 20) and keeps workspaces apart", () => {
  const candidates = Array.from({ length: 45 }, (_, index) =>
    deadJob(`job-${index}`, `message-${index}`),
  );
  candidates.push(
    deadJob("job-ws2", "message-ws2", { workspaceId: "workspace-2" }),
  );
  const plan = planDeadJobRevival(candidates);
  assert.equal(plan.batchSize, 20);
  assert.deepEqual(
    plan.batches.map((batch) => batch.messageIds.length),
    [20, 20, 5, 1],
    "45 workspace-1 jobs drain in batches of the flag; the workspace-2 job is its own batch",
  );
  assert.equal(
    plan.batches.every((batch) => batch.messageIds.length <= 20),
    true,
    "no batch exceeds the flag",
  );
  const withFlag = planDeadJobRevival(candidates, { batchSize: 7 });
  assert.equal(
    withFlag.batches.every((batch) => batch.messageIds.length <= 7),
    true,
  );
});

test("every exclusion carries a reason: not closed FAIL, missing message, duplicate", () => {
  const plan = planDeadJobRevival([
    deadJob("a", "message-a"),
    // A historical closed-FAIL row without the newer dead_letter_at stamp is
    // still a dead job — the status is the definition, the stamp is not.
    deadJob("legacy", "message-legacy", { deadLetterAt: null }),
    deadJob("b", "message-b", { status: "complete" }),
    deadJob("c", "message-c", { messageExists: false }),
    deadJob("d", "message-a"),
  ]);
  assert.deepEqual(plan.batches, [
    {
      workspaceId: "workspace",
      messageIds: ["message-a", "message-legacy"],
    },
  ]);
  const reasons = Object.fromEntries(
    plan.excluded.map((item) => [item.jobId, item.reason]),
  );
  assert.deepEqual(reasons, {
    b: "not_closed_fail",
    c: "message_missing",
    d: "duplicate_message",
  });
});

test("the revival module and script are read-only until explicitly applied (source guard)", () => {
  const module = readFileSync(
    new URL("./whatsapp-dead-job-revival.ts", import.meta.url),
    "utf8",
  );
  assert.ok(
    !/\.(update|delete)\(/.test(module),
    "the revival module must not write outside the approved reprocess path",
  );
  assert.ok(
    module.includes("requestWhatsAppProductGroupsReview"),
    "applying goes through the approved reprocess path",
  );
  const script = readFileSync(
    new URL(
      "../../../../scripts/revive-dead-extraction-jobs.mjs",
      import.meta.url,
    ),
    "utf8",
  );
  assert.ok(script.includes("dry-run"), "the script must default to a dry-run");
  assert.ok(script.includes("--apply"), "applying must be an explicit flag");
});
