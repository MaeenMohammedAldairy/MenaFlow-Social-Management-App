/**
 * eval-product-extraction.mjs
 *
 * Measures live extraction quality against the golden corpus in
 * artifacts/api-server/src/lib/product-extraction-live-eval-corpus.ts:
 * known-answer Arabic merchant messages (including the 2026-12-21
 * reference ad) are sent through the production extraction call, and the
 * answers are scored per field (name, description, price, currency,
 * options, availability, classification).
 *
 * Usage:
 *   pnpm run eval:extraction
 *   pnpm run eval:extraction -- --only=reference
 *   pnpm run eval:extraction -- --json=eval-report.json
 *   pnpm run eval:extraction -- --strict     (exit 1 unless every case passes)
 *   pnpm run eval:extraction -- --live       (require real provider keys)
 *   pnpm run eval:extraction -- --simulate   (offline perfect-answer replay)
 *
 * Live mode needs OPENAI_API_KEY and/or GEMINI_API_KEY in the environment
 * (the extractor picks a provider and falls back to the alternate exactly
 * as production does). Without keys — and without --live — the script
 * runs a loudly-bannered SIMULATED pass instead: perfect answers built from
 * the expected fields through the production normalizer. That proves the
 * corpus is self-consistent offline; it is not a model measurement.
 */

import { writeFile } from "node:fs/promises";
import { GOLDEN_EXTRACTION_CASES } from "../artifacts/api-server/src/lib/product-extraction-live-eval-corpus.ts";
import {
  runLiveExtractionEval,
  simulateLiveEvalCase,
  summarizeLiveEvalResults,
} from "../artifacts/api-server/src/lib/product-extraction-live-eval.ts";

function parseArgs(argv) {
  const options = {
    only: null,
    json: null,
    strict: false,
    live: false,
    simulate: false,
  };
  for (const arg of argv) {
    // `pnpm run eval:extraction -- --live` forwards the separator verbatim.
    if (arg === "--") continue;
    if (arg === "--strict") options.strict = true;
    else if (arg === "--live") options.live = true;
    else if (arg === "--simulate") options.simulate = true;
    else if (arg.startsWith("--only="))
      options.only = arg.slice("--only=".length);
    else if (arg.startsWith("--json="))
      options.json = arg.slice("--json=".length);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function hasProviderKeys() {
  return Boolean(
    process.env.OPENAI_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim(),
  );
}

function printReport(report) {
  const modeLabel =
    report.mode === "live"
      ? `LIVE model${report.model ? ` (${report.model})` : ""}` +
        `${report.promptVersion ? ` prompt ${report.promptVersion}` : ""}`
      : "SIMULATED (no live model was called)";
  console.log(`\nExtraction eval — ${modeLabel}`);
  console.log("=".repeat(72));
  for (const result of report.cases) {
    console.log(
      `${result.passed ? "PASS" : "FAIL"}  ${result.caseId} — ${result.title}`,
    );
    if (result.usage) {
      console.log(
        `      tokens: prompt=${result.usage.promptTokens ?? "?"} completion=${result.usage.completionTokens ?? "?"} total=${result.usage.totalTokens ?? "?"}`,
      );
    }
    for (const check of result.checks) {
      if (!check.ok) {
        console.log(
          `      ✗ ${check.field}${check.product ? ` [${check.product}]` : ""}: expected ${check.expected}, got ${check.actual}`,
        );
      }
    }
  }
  console.log("-".repeat(72));
  console.log(`Cases: ${report.summary.passed}/${report.summary.total} passed`);
  const fields = Object.entries(report.summary.fields).sort((a, b) =>
    a[0].localeCompare(b[0]),
  );
  for (const [field, bucket] of fields) {
    console.log(
      `  ${field.padEnd(14)} ${bucket.passed}/${bucket.total} (${Math.round(bucket.rate * 100)}%)`,
    );
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const cases = options.only
    ? GOLDEN_EXTRACTION_CASES.filter((evalCase) =>
        evalCase.id.includes(options.only),
      )
    : GOLDEN_EXTRACTION_CASES;
  if (cases.length === 0) {
    console.error(`No corpus cases match --only=${options.only}`);
    process.exit(2);
  }

  const keysPresent = hasProviderKeys();
  const simulate = options.simulate || (!options.live && !keysPresent);
  if (options.live && !keysPresent) {
    console.error(
      "Live eval needs OPENAI_API_KEY and/or GEMINI_API_KEY in the environment.",
    );
    console.error("Unset --live to run the offline simulated pass instead.");
    process.exit(2);
  }

  let report;
  if (simulate) {
    console.log(
      "⚠ SIMULATED MODE — no live model will be called. Set OPENAI_API_KEY " +
        "and/or GEMINI_API_KEY (or pass --live) for a real measurement.",
    );
    const results = cases.map((evalCase) => simulateLiveEvalCase(evalCase));
    report = {
      generatedAt: new Date().toISOString(),
      mode: "simulated",
      cases: results,
      summary: summarizeLiveEvalResults(results),
    };
  } else {
    report = await runLiveExtractionEval(cases);
  }

  printReport(report);

  if (options.json) {
    await writeFile(
      options.json,
      `${JSON.stringify(report, null, 2)}\n`,
      "utf8",
    );
    console.log(`\nReport written to ${options.json}`);
  }

  if (options.strict && report.summary.passed < report.summary.total) {
    console.error("\n--strict: at least one case failed.");
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
