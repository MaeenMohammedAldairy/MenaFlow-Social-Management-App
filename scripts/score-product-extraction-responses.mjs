/**
 * Score independently produced TEXT-ONLY model responses against a held-out
 * labeled JSONL corpus. Does not print source text, model output, or answers.
 * See docs/WHATSAPP_PRODUCT_REVIEW_ROLLOUT.md for privacy and quota notes.
 */
import { readFile } from "node:fs/promises";
import { normalizeProductExtractionResponse } from "../artifacts/api-server/src/lib/product-extraction.ts";
import { scorePredictionsAgainstCorpus } from "../artifacts/api-server/src/lib/product-extraction-corpus-eval.ts";

const args = process.argv.slice(2);
const option = (name) =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
if (args.includes("--help")) {
  console.log(
    "node --experimental-strip-types scripts/score-product-extraction-responses.mjs --corpus=held-out.jsonl (--responses=responses.jsonl | --live --workspace=ID --confirm-quota)",
  );
  process.exit(0);
}
const corpusPath = option("corpus");
const responsesPath = option("responses");
const live = args.includes("--live");
if (
  !corpusPath ||
  Boolean(responsesPath) === live ||
  (live && (!option("workspace") || !args.includes("--confirm-quota")))
) {
  throw new Error(
    "Provide --corpus and either --responses or --live with --workspace and --confirm-quota. Use --help.",
  );
}
const jsonl = async (path) =>
  (await readFile(path, "utf8"))
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
const cases = await jsonl(corpusPath);
if (
  !cases.length ||
  new Set(cases.map((item) => item.caseId)).size !== cases.length ||
  cases.some(
    (item) =>
      !item.caseId ||
      !Array.isArray(item.messages) ||
      !item.target ||
      !Array.isArray(item.target.products) ||
      !Array.isArray(item.target.nonProductMessageIds),
  )
) {
  throw new Error(
    "Corpus must contain unique caseIds, messages, and labeled targets.",
  );
}
// Exported merchant verdicts are not corrected ground truth: an incorrect or
// unrated field can still contain the model's original value. An independent
// curator must explicitly certify each target before it is scored.
if (cases.some((item) => item.independentlyLabeled !== true)) {
  throw new Error(
    "Every case must be independently labeled and marked independentlyLabeled=true; raw review exports are not corrected ground truth.",
  );
}
const responses = new Map();
if (!live) {
  const rows = await jsonl(responsesPath);
  for (const row of rows) {
    if (
      !row.caseId ||
      typeof row.content !== "string" ||
      responses.has(row.caseId)
    )
      throw new Error(
        "Responses must have unique caseId and raw content strings.",
      );
    responses.set(row.caseId, row.content);
  }
  if (
    responses.size !== cases.length ||
    cases.some((item) => !responses.has(item.caseId))
  )
    throw new Error("Response caseIds must exactly match the held-out corpus.");
}
const predictions = new Map();
let rejected = 0;
const models = new Set();
for (const item of cases) {
  try {
    if (live) {
      const { extractWhatsAppProductCandidates } =
        await import("../artifacts/api-server/src/lib/product-extraction.ts");
      const result = await extractWhatsAppProductCandidates(
        option("workspace"),
        item.messages,
      );
      models.add(result.model);
      // The normal application assigns an internal SKU after extraction; score
      // only the model's evidenced SKU, not that catalog-generated identifier.
      const candidates = result.candidates.map((candidate) =>
        candidate.classification === "product" && !candidate.evidence.sku
          ? { ...candidate, data: { ...candidate.data, sku: null } }
          : candidate,
      );
      predictions.set(item.caseId, {
        candidates,
        nonProductMessageIds: candidates
          .filter((candidate) => candidate.classification === "not_product")
          .flatMap((candidate) => candidate.sourceMessageIds),
      });
    } else {
      predictions.set(
        item.caseId,
        normalizeProductExtractionResponse(
          responses.get(item.caseId),
          item.messages,
        ),
      );
    }
  } catch {
    // Count the failure as a missing prediction without logging private content.
    rejected++;
    predictions.set(item.caseId, { candidates: [], nonProductMessageIds: [] });
  }
}
const score = scorePredictionsAgainstCorpus(cases, (item) =>
  predictions.get(item.caseId),
);
let tp = 0,
  fp = 0,
  fn = 0;
for (const item of cases) {
  const expected = new Set(
    item.target.products.flatMap((product) => product.sourceMessageIds),
  );
  const actual = new Set(
    predictions
      .get(item.caseId)
      .candidates.filter((candidate) => candidate.classification === "product")
      .flatMap((candidate) => candidate.sourceMessageIds),
  );
  for (const id of actual) expected.has(id) ? tp++ : fp++;
  for (const id of expected) if (!actual.has(id)) fn++;
}
console.log(
  JSON.stringify(
    {
      cases: cases.length,
      rejected,
      models: [...models],
      exactMatches: score.matchedFields,
      comparisons: score.totalFields,
      exactMatchRate: score.accuracy,
      productSourcePrecision: tp + fp ? tp / (tp + fp) : null,
      productSourceRecall: tp + fn ? tp / (tp + fn) : null,
      productSourceCounts: { tp, fp, fn },
    },
    null,
    2,
  ),
);
