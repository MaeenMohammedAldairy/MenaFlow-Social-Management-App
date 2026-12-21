#!/usr/bin/env node
/**
 * B6b — revive the dead extraction jobs (the approved «إعادة إحياء الـ233 من
 * 245 وظيفة ميتة»), under the B6a rate limits (batches of at most
 * PRODUCT_EXTRACTION_MAX_BATCH, default 20).
 *
 * A dead job is a `failed` job with a `dead_letter_at` stamp whose message
 * was never read into a card. Revival reactivates the SAME job row through
 * the approved reprocess path (`requestGeneration` + 1, `dead_letter_at`
 * cleared, back to `pending`) — nothing is deleted or rewritten behind it.
 *
 * ## Usage
 *   node scripts/revive-dead-extraction-jobs.mjs [--url <postgres-url>] \
 *     [--batch-size N] [--apply]
 *
 *   --url           PostgreSQL connection string (default: DATABASE_URL).
 *   --batch-size    Jobs per revival batch (default: the PRODUCT_EXTRACTION_MAX_BATCH
 *                   flag, 20). Capped by the flag's own maximum (50).
 *   --apply         Actually revive. Without it the script is a DRY RUN:
 *                   it prints the plan and writes nothing.
 *
 * The dry-run is the default because a revival plan is reviewable in a way a
 * finished requeue is not. Exit code is 0 for a clean plan (including an
 * empty one), 1 for usage or execution errors.
 */
import { parseArgs } from "node:util";

const usage = () => {
  console.error(
    "usage: node scripts/revive-dead-extraction-jobs.mjs [--url <postgres-url>] [--batch-size N] [--apply]",
  );
  process.exit(1);
};

let values;
try {
  ({ values } = parseArgs({
    options: {
      url: { type: "string" },
      "batch-size": { type: "string" },
      apply: { type: "boolean", default: false },
    },
    strict: true,
  }));
} catch {
  usage();
}

if (values.url) process.env.DATABASE_URL = values.url;
if (!process.env.DATABASE_URL) {
  console.error("error: no database URL (pass --url or set DATABASE_URL)");
  process.exit(1);
}

const { planDeadJobRevival, loadDeadJobRevivalCandidates, reviveDeadJobBatch } =
  await import("../artifacts/api-server/src/lib/whatsapp-dead-job-revival.ts");

const candidates = await loadDeadJobRevivalCandidates();
const plan = planDeadJobRevival(candidates, {
  batchSize: values["batch-size"]
    ? Number.parseInt(values["batch-size"], 10)
    : undefined,
});

const exclusionCounts = {};
for (const item of plan.excluded) {
  exclusionCounts[item.reason] = (exclusionCounts[item.reason] ?? 0) + 1;
}
const eligible = plan.batches.reduce(
  (count, batch) => count + batch.messageIds.length,
  0,
);

console.log(
  JSON.stringify(
    {
      mode: values.apply ? "apply" : "dry-run",
      deadJobsFound: candidates.length,
      eligible,
      excluded: plan.excluded.length,
      exclusionCounts,
      batches: plan.batches.length,
      batchSize: plan.batchSize,
      workspaces: [...new Set(plan.batches.map((batch) => batch.workspaceId))],
    },
    null,
    2,
  ),
);

if (!values.apply) {
  console.log(
    "dry-run: nothing was written. Re-run with --apply to revive these jobs.",
  );
  process.exit(0);
}

for (let index = 0; index < plan.batches.length; index += 1) {
  const batch = plan.batches[index];
  const result = await reviveDeadJobBatch(batch, index);
  console.log(
    `batch ${index + 1}/${plan.batches.length} workspace=${batch.workspaceId} requested=${result.requested} ` +
      `reopened=${result.results.reduce((n, r) => n + (r.reopened ?? 0), 0)} ` +
      `created=${result.results.reduce((n, r) => n + (r.created ?? 0), 0)} ` +
      `deferred=${result.results.reduce((n, r) => n + (r.deferred ?? 0), 0)}`,
  );
}
console.log("apply: done.");
