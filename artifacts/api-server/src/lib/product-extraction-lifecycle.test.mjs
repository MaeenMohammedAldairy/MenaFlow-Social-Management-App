// ---------------------------------------------------------------------------
// The lifecycle of a WhatsApp product-extraction job.
//
// Three production incidents in three weeks were the same bug wearing three
// costumes: a job reached a state that nothing ever looked at again. The vision
// break failed every image job while 1095 tests stayed green; a currency gap made
// the accept step discard the merchant's own number; and 13 jobs sat in
// `waiting_media` with `next_run_at` an hour past, because the claim query reads
// `pending` and nothing else. The state names all said "later". No code promised
// the later would come.
//
// So the taxonomy lives in `product-extraction-lifecycle.ts` and these tests pin
// the rule that was missing: **every status names who looks at it next**, a wait
// is re-claimed and does not spend an attempt, and a closed state names what the
// merchant can do about it. A status added without an owner fails here, in the
// cheapest place it can fail.
//
// The last three tests read the production source on purpose. A taxonomy that
// the code does not import is decoration — which is exactly how `requiresReason
// ForTransition` ended up written down while two call sites still free-handed it.
// ---------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (relative) => readFileSync(path.join(HERE, relative), "utf8");
import { effectiveCheckValues } from "./test-support/migration-checks.mjs";

const {
  PRODUCT_EXTRACTION_STATUSES,
  CLAIMABLE_JOB_STATUSES,
  deadLetterAtForJobTransition,
  describeProductExtractionStatus,
  productExtractionStuckStatuses,
  FRESH_WORK_JOB_STATUS,
} = await import("./product-extraction-lifecycle.ts");
const { requiresReasonForTransition, EXTRACTION_REASON_CODES } =
  await import("./product-extraction-reasons.ts");

/**
 * The seven values `mena_whatsapp_product_extraction_jobs_status_check` allows,
 * read from the live database on 2026-11-27. Written out here so a status added
 * to the module without a CHECK — or the other way round — is a failing test
 * rather than a row nobody can insert.
 */
const DATABASE_STATUSES = [
  "pending",
  "processing",
  "waiting_media",
  "waiting_association",
  "complete",
  "review",
  "failed",
];

test("the taxonomy covers the database's statuses and nothing else", () => {
  assert.deepEqual(
    [...PRODUCT_EXTRACTION_STATUSES].sort(),
    [...DATABASE_STATUSES].sort(),
  );
});

test("every status names who looks at it next", () => {
  for (const status of DATABASE_STATUSES) {
    const described = describeProductExtractionStatus(status);
    assert.ok(described, `${status} has no description`);
    assert.ok(
      ["queue", "run", "event", "human", "none"].includes(described.nextBy),
      `${status} does not say who looks next (got ${described.nextBy})`,
    );
    assert.ok(
      described.actor?.length > 0,
      `${status} names no actor, which is how a wait becomes a tomb`,
    );
  }
});

test("the three waiting-looking states are claimed by the queue, not parked", () => {
  // `pending` plus both waits: the whole point. A job that wrote its own
  // `next_run_at` has to be picked up by whatever honours that timestamp.
  assert.deepEqual(
    [...CLAIMABLE_JOB_STATUSES].sort(),
    ["pending", "waiting_association", "waiting_media"].sort(),
  );
  for (const status of CLAIMABLE_JOB_STATUSES) {
    assert.equal(describeProductExtractionStatus(status).claimable, true);
  }
  for (const status of ["processing", "review", "complete", "failed"]) {
    assert.equal(describeProductExtractionStatus(status).claimable, false);
  }
});

test("a wait does not spend an attempt; a failure does", () => {
  // The queue claims with `attempts + 1`. If the pass only decided to look
  // again later, the wait refunds that attempt — otherwise five minutes of
  // photos arriving slowly dead-letters a bundle for no fault of its own, and
  // the merchant's re-run button is the only way back.
  assert.equal(
    describeProductExtractionStatus("waiting_media").spendsAttempt,
    false,
  );
  assert.equal(
    describeProductExtractionStatus("waiting_association").spendsAttempt,
    false,
  );
  assert.equal(describeProductExtractionStatus("complete").spendsAttempt, true);
  assert.equal(describeProductExtractionStatus("failed").spendsAttempt, true);
});

test("a closed state says what the merchant can do about it", () => {
  // `failed` is reachable again with one button press; `complete` is not a
  // problem to solve. Without this field the review queue cannot tell the
  // merchant "we are done" from "we stopped", which was the original complaint.
  assert.equal(
    describeProductExtractionStatus("failed").merchantAction,
    "requeue",
  );
  assert.equal(
    describeProductExtractionStatus("complete").merchantAction,
    null,
  );
  assert.equal(
    describeProductExtractionStatus("waiting_media").merchantAction,
    null,
  );
});

test("the lifecycle and the reason table agree on what must be labelled", () => {
  // Two modules describe the same rule — `reasonRequired` here,
  // `requiresReasonForTransition` at the write site. They must not drift: a
  // status that needs a label but is not enforced is an uncountable conclusion,
  // and a status enforced but not listed hides a state from the metrics.
  for (const status of DATABASE_STATUSES) {
    assert.equal(
      describeProductExtractionStatus(status).reasonRequired,
      requiresReasonForTransition({ status }),
      `${status} disagrees about whether a reason is required`,
    );
  }
});

test("every wait names the event that releases it", () => {
  // Waiting is only safe while something is still trying. A wait without a
  // named release event is the 13 parked jobs of 2026-11-27.
  assert.equal(
    describeProductExtractionStatus("waiting_media").releaseEvent,
    "whatsapp-media-settled",
  );
  assert.equal(
    describeProductExtractionStatus("waiting_association").releaseEvent,
    "whatsapp-association-decided",
  );
  for (const status of [
    "pending",
    "processing",
    "complete",
    "review",
    "failed",
  ]) {
    assert.equal(
      describeProductExtractionStatus(status).releaseEvent,
      null,
      `${status} must not claim to be waiting`,
    );
  }
});

test("the only states a merchant can be stuck in are the ones we can count", () => {
  // A job in `review` is a card on the screen; a job in `complete`/`failed` is
  // labelled. Anything else that is neither claimable nor owned by a human is
  // by definition a tomb, so the list must stay empty.
  assert.deepEqual(productExtractionStuckStatuses(), []);
});

test("every reason code is one the database will accept", () => {
  // `mena_whatsapp_product_extraction_job_reason_check` is the authority, and it
  // has been widened by a later migration: a code in the module but not in the
  // newest CHECK is a job that fails on write, which is how six re-extractions
  // died for days. So read the chain, not the first file that mentions it.
  const { values: allowed, declaredIn } = effectiveCheckValues(
    "mena_whatsapp_product_extraction_job_reason_check",
  );
  assert.ok(declaredIn, "no migration declares the reason CHECK");
  assert.ok(allowed.length > 10, "the reason CHECK parsed empty");
  for (const code of EXTRACTION_REASON_CODES) {
    assert.ok(
      allowed.includes(code),
      `${code} is not in the database CHECK as of ${declaredIn}`,
    );
  }
});

/* ------------------------------------------------------------------ *
 * The taxonomy has to be the one the code uses.
 * ------------------------------------------------------------------ */

test("the claim query asks the taxonomy instead of naming pending", () => {
  const source = read("./whatsapp-product-extraction.ts");
  // The claim block lives in `claimNextWhatsAppProductExtractionJobs` since the
  // M1 trust gate made the claim boundary testable; the anchors follow it.
  const claim = source.slice(
    source.indexOf(
      "export async function claimNextWhatsAppProductExtractionJobs",
    ),
    source.indexOf("let productQueueRunning"),
  );
  assert.ok(claim.length > 80, "the claim block moved; update this guard");
  assert.match(claim, /CLAIMABLE_JOB_STATUSES/);
  assert.doesNotMatch(
    claim,
    /eq\(\s*whatsappProductExtractionJobs\.status,\s*"pending"/,
    "the claim hard-codes `pending`, which re-opens every waiting state",
  );
  assert.match(claim, /lte\(\s*whatsappProductExtractionJobs\.nextRunAt/);
});

test("a re-check never starves fresh work", () => {
  // Making waits claimable has a cost: `limit(3)` is the entire throughput of the
  // queue, and a waiting job is, by definition, older than anything pending.
  // Reclaimed in `createdAt` order alone, thirteen parked jobs would spend every
  // pass re-deciding themselves and a merchant's new message would never be read.
  // So the claim serves `pending` first, and the priority is the module's
  // business — not a magic `case` someone copies.
  assert.equal(CLAIMABLE_JOB_STATUSES[0], FRESH_WORK_JOB_STATUS);
  assert.equal(FRESH_WORK_JOB_STATUS, "pending");

  const source = read("./whatsapp-product-extraction.ts");
  const claim = source.slice(
    source.indexOf(
      "export async function claimNextWhatsAppProductExtractionJobs",
    ),
    source.indexOf("let productQueueRunning"),
  );
  assert.match(claim, /orderBy\(/);
  assert.match(
    claim,
    /case when .*status.* = \$\{FRESH_WORK_JOB_STATUS\} then 0 else 1 end/,
  );
  assert.match(claim, /asc\(whatsappProductExtractionJobs\.createdAt\)/);
});

test("both waits give the attempt back", () => {
  const source = read("./whatsapp-product-extraction.ts");
  for (const status of ["waiting_media", "waiting_association"]) {
    const at = source.indexOf(`status: "${status}",`);
    assert.ok(at > 0, `${status} is no longer written in words`);
    const block = source.slice(at, at + 900);
    assert.match(
      block,
      /attempts: sql`greatest\(/,
      `${status} spends an attempt, so waiting five minutes exhausts a job`,
    );
  }
});

test("settled media wakes the bundle, not only the message that finished", () => {
  // A bundle is one offer, and a job is keyed by one message. Reviving only the
  // settling message is what left six of thirteen parked forever.
  const source = read("./whatsapp-media-download.ts");
  const calls = source.match(/requeueWhatsAppProductBundle\(/g) ?? [];
  assert.equal(
    calls.length,
    5,
    "the media worker has five settle points (already stored, deduplicated, newly stored, terminal failure, filtered-out not_required), each must wake the bundle",
  );
  assert.doesNotMatch(
    source,
    /await requeueWhatsAppProductMessage\(/,
    "a settle point still wakes a single message's job",
  );
});

test("manual requests are queued and the worker waits for incomplete provider albums", () => {
  const source = read("./whatsapp-product-extraction.ts");
  // The worker still refuses to read a short album as if it were whole: the
  // wait lives in the `else` of this comparison.
  assert.match(
    source,
    /albumStored = mediaTimestamps\.length \+ skippedAlbumVideos/,
  );
  assert.match(source, /albumStored >= expectedAlbumMedia/);
  assert.match(source, /WHATSAPP_ALBUM_MEDIA_INCOMPLETE/);
  const request = read("./whatsapp-product-group-request.ts");
  assert.match(request, /reason: "manual_reprocess",\s*skipActive: true/);
  // The queueing half moved to its own module when the worker crossed the
  // line ceiling; the manual-request call is guarded there now.
  const queue = read("./whatsapp-product-queue.ts");
  assert.match(queue, /requestWhatsAppProductGroupsReview\(/);
});

test("a deleted album member seals the job instead of parking it on a photo that cannot arrive", () => {
  const source = read("./whatsapp-product-extraction.ts");
  // The worker must look for deleted members at all — without this the album is
  // judged only on counts, and a deleted photo's slot never clears.
  assert.match(source, /albumMemberDeleted = sourceMessages\.some/);
  assert.match(source, /item\.messageStatus === "deleted"/);
  // ...and it must pass that fact into the completion decision.
  assert.match(source, /albumMemberDeleted,[\s\S]{0,40}idleMs/);
  // The seal branch has to accept the new state. Parking it would leave the job
  // in `waiting_media` forever, which is precisely what the state was added to
  // prevent, so this guard is about the failure coming back, not about style.
  const sealStart = source.indexOf(
    'albumCompletion === "sealed_partial" \u007c\u007c',
  );
  const sealEnd = source.indexOf("const mediaGate = decideWhatsAppMediaGate");
  assert.ok(
    sealStart >= 0 && sealEnd > sealStart,
    "the seal branch must exist for this guard to mean anything",
  );
  const seal = source.slice(sealStart, sealEnd);
  assert.match(seal, /albumCompletion === "sealed_member_deleted"/);
  assert.ok(
    seal.indexOf("sealed_member_deleted") < seal.indexOf("} else {"),
    "the deleted state must be inside the sealing branch, not the waiting one",
  );
  // And the recorded reason names it, so the card stops calling it a deadline.
  assert.match(
    source,
    /albumCompletion === "sealed_member_deleted"\s*\n\s*\? "RECORDED_ALBUM_MEMBER_DELETED"/,
  );
});

test("a failed album download is named instead of parking the job on it", () => {
  const source = read("./whatsapp-product-extraction.ts");
  // The evidence passed to the decision must carry the failure. It used to be
  // dropped, and the guard `!albumMemberFailed` skipped the whole block — so the
  // one state that exists to describe a failed download could never be produced.
  assert.match(source, /mediaFailed: albumMemberFailed/);
  assert.doesNotMatch(
    source,
    /expectedAlbumMedia > 0 && !albumMemberFailed/,
    "a failed download must reach the decision, not skip it",
  );
  // `unknown` is a verdict, not a limbo: it seals like the other incomplete
  // endings instead of being rewritten into `awaiting_media`.
  const sealStart = source.indexOf(
    'albumCompletion === "sealed_partial" \u007c\u007c',
  );
  const sealEnd = source.indexOf("const mediaGate = decideWhatsAppMediaGate");
  const seal = source.slice(sealStart, sealEnd);
  assert.match(seal, /albumCompletion === "unknown"/);
  assert.match(
    seal,
    /RECORDED_ALBUM_MEDIA_UNKNOWN|PRODUCT_EXTRACTION_ALBUM_SEALED_MEDIA_UNKNOWN/,
  );
  assert.doesNotMatch(
    source,
    /albumCompletion === "unknown"\) \{\s*\/\/[\s\S]{0,200}?"awaiting_media"/,
    "unknown must not be resolved into another wait",
  );
  // And the reason code is one the constraint accepts.
  assert.match(source, /"RECORDED_ALBUM_MEDIA_UNKNOWN"/);
});

test("an orphaned album photo ends with a reason a person can see", () => {
  const source = read("./whatsapp-product-extraction.ts");
  // The sync path stores `albumMediaUnresolved` and nothing else ever looked at
  // it: the value was written in one place and read in none, so the photo could
  // never be grouped and the merchant was never told why.
  assert.match(source, /message\.messageType === "albumMediaUnresolved"/);
  assert.match(source, /reasonCode: "SKIPPED_ALBUM_MEDIA_ORPHANED"/);
  // It must be decided before any grouping work: every album path filters on a
  // confirmed source, so reaching them would only produce a misleading offer.
  const orphanAt = source.indexOf('messageType === "albumMediaUnresolved"');
  const groupAt = source.indexOf("const group = await resolveProductGroup");
  assert.ok(
    orphanAt >= 0 && groupAt > orphanAt,
    "the orphan check must precede grouping",
  );
});

test("a merge between two bundles is reported instead of replaced silently", () => {
  const source = read("./whatsapp-content-associations.ts");
  // An accepted edge is supposed to merge — blocking it would be wrong. What was
  // wrong is that the caller was told only the surviving bundle id, so two cards
  // became one and nothing said so.
  assert.match(source, /mergedBundleCount = bundleIdsToMerge\.length > 1/);
  assert.match(source, /WHATSAPP_CONTENT_ASSOCIATION_BUNDLES_MERGED/);
  assert.match(source, /mergedBundleCount: decided\.mergedBundleCount/);
  // The count must describe absorbed bundles, not bundles involved: an ordinary
  // extension of one bundle is not a merge and must not be reported as one.
  assert.match(source, /bundleIdsToMerge\.length - 1/);
});

test("a bundle read walks only its own component, not the whole group", () => {
  const source = read("./whatsapp-content-associations.ts");
  // M12: reading one bundle used to pull every accepted edge in the group and
  // then search for the component, which made each interaction O(group history).
  assert.match(source, /const WHATSAPP_BUNDLE_WALK_EDGE_LIMIT = \d+/);
  assert.match(source, /async function walkAcceptedComponent/);
  const bundleFn = source.slice(
    source.indexOf("export async function getWhatsAppContentBundle"),
    source.indexOf("export const WHATSAPP_AUTO_ASSOCIATION_DECIDED_BY"),
  );
  assert.match(bundleFn, /walkAcceptedComponent\(db, scope, \[messageId\]\)/);
  // The old shape — one query for the whole group — must not come back.
  assert.doesNotMatch(
    bundleFn,
    /from\(menaWhatsAppContentAssociations\)\s*\.where\(and\([\s\S]{0,400}?eq\(menaWhatsAppContentAssociations\.decision, "accepted"\)\s*\)\)/,
  );
  // The other whole-group read in the same file is scoped too.
  const affected = source.slice(
    source.indexOf("async function affectedAssociationMessageIds"),
    source.indexOf("export async function getWhatsAppContentBundle"),
  );
  assert.match(
    affected,
    /walkAcceptedComponent\(transaction, scope, endpoints\)/,
  );
});

test("a source read has a tiebreaker, so the same bundle is numbered the same way twice", () => {
  const source =
    read("./whatsapp-product-extraction.ts") +
    "\n" +
    read("./whatsapp-product-queue.ts");
  // C11: messages of one album share a timestamp, and PostgreSQL may return ties
  // in any order. The reading is what a version number is supposed to describe,
  // so an order that can change between reads makes «the same bundle» a lie.
  // Match each `.orderBy(` up to the statement's semicolon: the argument list
  // contains nested parentheses (`asc(...)`, `sql\`...\``), so stopping at the
  // first `)` would cut the clause short and lose the tiebreakers.
  const orderings = [...source.matchAll(/\.orderBy\(([\s\S]{0,500}?);/g)].map(
    (m) => m[1],
  );
  const sourceOrders = orderings.filter((clause) =>
    clause.includes("menaWhatsAppMessages.messageTimestamp"),
  );
  assert.ok(sourceOrders.length >= 2, "expected the source reads to be found");
  for (const clause of sourceOrders) {
    assert.match(
      clause,
      /mediaGroupIndex/,
      "an album index tiebreaker keeps siblings in the provider's own order",
    );
    assert.match(
      clause,
      /menaWhatsAppMessages\.id/,
      "a primary-key tiebreaker makes the order total, not just better",
    );
  }
});

test("the manual reprocess route requests a manual rerun rather than group growth", () => {
  const route = read("../routes/product-extractions.ts");
  const start = route.indexOf(
    '"/social/products/whatsapp-extractions/:id/reprocess"',
  );
  const end = route.indexOf(
    '"/social/products/whatsapp-extractions/:id/propose-update"',
    start,
  );
  assert.ok(start >= 0 && end > start);
  assert.match(route.slice(start, end), /requestWhatsAppProductGroupReview\(/);
});

test("waiting_association parking backs off with job age instead of fixed 1-minute/1-hour spins", () => {
  const source = read("./whatsapp-product-extraction.ts");
  assert.match(source, /export function waitingAssociationNextRunAt\(/);
  // B6a (approved decision #4): the aged ladder is flag-governed — the
  // re-check gaps come from the ≤6-24h flags and reach their maximum at the
  // job-age horizon flag (72h), never a fixed spin.
  assert.match(source, /ageMs >= resolveExtractionJobAgeHorizonMs\(\)/);
  assert.match(source, /ageMs >= RESCHEDULE_MIN_AGE_MS/);
  assert.match(source, /resolveExtractionRescheduleBounds\(\)/);
  const matches =
    source.match(/waitingAssociationNextRunAt\(job\.createdAt\)/g) ?? [];
  assert.equal(matches.length, 8);
});

test("deadLetterAtForJobTransition stamps only terminal failed transitions and clears on requeue", async () => {
  const { planExtractionFailure } =
    await import("./extraction-quota-policy.ts");
  const now = new Date("2026-12-16T10:00:00.000Z");
  const earlier = new Date("2026-12-15T08:00:00.000Z");
  const explicit = new Date("2026-12-16T12:00:00.000Z");

  assert.equal(deadLetterAtForJobTransition("failed", { now }), now);
  assert.equal(
    deadLetterAtForJobTransition("failed", { existing: earlier, now }),
    earlier,
  );
  assert.equal(
    deadLetterAtForJobTransition("failed", { existing: earlier, explicit }),
    explicit,
  );
  assert.equal(
    deadLetterAtForJobTransition("failed", { explicit: null, now }),
    null,
  );
  assert.equal(deadLetterAtForJobTransition(undefined, { now }), undefined);
  assert.equal(deadLetterAtForJobTransition(null, { now }), undefined);

  for (const status of PRODUCT_EXTRACTION_STATUSES.filter(
    (item) => item !== "failed",
  )) {
    assert.equal(
      deadLetterAtForJobTransition(status, { existing: earlier, now }),
      null,
      `transition to ${status} must clear deadLetterAt`,
    );
  }

  // Transient failure plans (retry, provider_backoff, quota_pause) never dead-letter.
  for (const plan of [
    planExtractionFailure({
      reason: "OPENAI_HTTP_502",
      attempts: 1,
      quotaPauseMs: 60_000,
      now,
    }),
    planExtractionFailure({
      reason: "OPENAI_HTTP_429",
      attempts: 1,
      quotaPauseMs: 60_000,
      now,
    }),
    planExtractionFailure({
      reason: "AI_QUOTA_EXCEEDED",
      attempts: 1,
      quotaPauseMs: 60_000,
      now,
    }),
  ]) {
    assert.equal(plan.status, "pending");
    assert.equal(deadLetterAtForJobTransition(plan.status, { now }), null);
  }

  // Terminal failure plans (auth error and exhausted retries) set deadLetterAt.
  for (const plan of [
    planExtractionFailure({
      reason: "OPENAI_HTTP_401",
      attempts: 1,
      quotaPauseMs: 60_000,
      now,
    }),
    planExtractionFailure({
      reason: "PRODUCT_EXTRACTION_INVALID_JSON",
      attempts: 5,
      quotaPauseMs: 60_000,
      now,
    }),
    planExtractionFailure({
      reason: "OPENAI_HTTP_429",
      attempts: 10,
      quotaPauseMs: 60_000,
      now,
    }),
  ]) {
    assert.equal(plan.status, "failed");
    assert.equal(deadLetterAtForJobTransition(plan.status, { now }), now);
  }
});

test("every job status update across extraction modules handles deadLetterAt", () => {
  const files = [
    "./whatsapp-product-extraction.ts",
    "./whatsapp-product-group-reopen.ts",
    "./whatsapp-content-associations.ts",
    "./whatsapp-product-extraction-maintenance.ts",
    "./whatsapp-product-group-claim.ts",
  ];
  for (const file of files) {
    const source = read(file);
    const matches = [
      ...source.matchAll(
        /\.update\(whatsappProductExtractionJobs\)\s*\.set\(([\s\S]{0,650}?)\)\s*\.where\(/g,
      ),
    ];
    for (const match of matches) {
      const setBody = match[1];
      if (!/\bstatus\s*:/.test(setBody) && !/\.\.\.columns\b/.test(setBody)) {
        continue;
      }
      assert.match(
        setBody,
        /\bdeadLetterAt\b/,
        `${file} updates job status without handling deadLetterAt: ${setBody.slice(0, 120)}`,
      );
    }
  }
  const mainSource = read("./whatsapp-product-extraction.ts");
  assert.match(mainSource, /deadLetterAtForJobTransition\(columns\.status/);
});
