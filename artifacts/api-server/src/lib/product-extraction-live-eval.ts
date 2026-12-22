/**
 * product-extraction-live-eval.ts
 *
 * Scoring and execution for the golden corpus in
 * `product-extraction-live-eval-corpus.ts`. The deterministic replay in
 * `product-extraction-corpus-eval.ts` proves the normalizer honors a
 * well-formed model answer; this module measures the whole chain — live
 * model, prompt, and normalizer — against known answers, per field.
 *
 * Run it with `pnpm eval:extraction`. Without provider keys the CLI falls
 * back to a clearly-labelled simulated mode that feeds a perfect model
 * answer (built from the expected fields) through the production
 * normalizer: that mode proves corpus/scorer/normalizer consistency
 * offline, but it is NOT a live measurement and never claims to be one.
 */

import {
  collapseWhitespace,
  foldArabicLetters,
  toLatinDigits,
} from "./arabic-text.ts";
import {
  extractWhatsAppProductCandidates,
  normalizeProductExtractionResponse,
  type ProductExtractionCandidate,
} from "./product-extraction.ts";
import type {
  LiveEvalCase,
  LiveEvalExpectedProduct,
} from "./product-extraction-live-eval-corpus.ts";

export type LiveEvalUsage = {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
};

export type LiveEvalCheck = {
  field: string;
  product: string | null;
  expected: string;
  actual: string;
  ok: boolean;
};

export type LiveEvalCaseResult = {
  caseId: string;
  title: string;
  passed: boolean;
  checks: LiveEvalCheck[];
  model?: string;
  promptVersion?: string;
  usage?: LiveEvalUsage | null;
};

export type LiveEvalFieldSummary = {
  passed: number;
  total: number;
  /** passed / total in [0, 1]; fields with no checks are omitted. */
  rate: number;
};

export type LiveEvalReport = {
  generatedAt: string;
  mode: "live" | "simulated";
  model?: string;
  promptVersion?: string;
  cases: LiveEvalCaseResult[];
  summary: {
    total: number;
    passed: number;
    fields: Record<string, LiveEvalFieldSummary>;
  };
};

function foldForEval(value: string): string {
  return collapseWhitespace(
    foldArabicLetters(toLatinDigits(value.normalize("NFKC"))),
  ).toLowerCase();
}

function nameMatches(expected: string, actual: string | null): boolean {
  if (!actual) return false;
  const wanted = foldForEval(expected);
  const got = foldForEval(actual);
  return got === wanted || got.includes(wanted) || wanted.includes(got);
}

function show(value: unknown): string {
  if (value === null || value === undefined || value === "") return "(null)";
  return String(value);
}

/**
 * Score one case's actual candidates against its expected products.
 * `nonProductSourceIds` are the sources no product candidate claimed.
 */
export function scoreLiveEvalCase(
  evalCase: LiveEvalCase,
  candidates: readonly ProductExtractionCandidate[],
  nonProductSourceIds: readonly string[],
): LiveEvalCaseResult {
  const checks: LiveEvalCheck[] = [];
  const push = (
    field: string,
    product: string | null,
    expected: string,
    actual: string,
    ok: boolean,
  ) => checks.push({ field, product, expected, actual, ok });

  const actualProducts = candidates.filter(
    (candidate) => candidate.classification === "product",
  );
  push(
    "classification",
    null,
    `${evalCase.expectedProducts.length} product(s)`,
    `${actualProducts.length} product(s)`,
    actualProducts.length === evalCase.expectedProducts.length,
  );
  for (const id of evalCase.expectedNonProductSourceIds ?? []) {
    push(
      "classification",
      null,
      `${id} not a product`,
      nonProductSourceIds.includes(id)
        ? `${id} not a product`
        : `${id} claimed as product`,
      nonProductSourceIds.includes(id),
    );
  }

  const pool = [...actualProducts];
  for (const expected of evalCase.expectedProducts) {
    const index = pool.findIndex((candidate) =>
      nameMatches(expected.name, candidate.data.name),
    );
    if (index < 0) {
      push("name", expected.name, expected.name, "(missing product)", false);
      continue;
    }
    const candidate = pool.splice(index, 1)[0]!;
    const data = candidate.data;
    scoreMatchedProduct(expected, data, push);
  }
  for (const leftover of pool) {
    push(
      "name",
      show(leftover.data.name),
      "(no such product)",
      show(leftover.data.name),
      false,
    );
  }

  return {
    caseId: evalCase.id,
    title: evalCase.title,
    passed: checks.every((check) => check.ok),
    checks,
  };
}

function scoreMatchedProduct(
  expected: LiveEvalExpectedProduct,
  data: ProductExtractionCandidate["data"],
  push: (
    field: string,
    product: string | null,
    expected: string,
    actual: string,
    ok: boolean,
  ) => void,
): void {
  const product = expected.name;
  push(
    "name",
    product,
    expected.name,
    show(data.name),
    nameMatches(expected.name, data.name),
  );

  if (
    (expected.descriptionIncludes && expected.descriptionIncludes.length > 0) ||
    (expected.descriptionExcludes && expected.descriptionExcludes.length > 0)
  ) {
    const folded = foldForEval(data.description ?? "");
    const missing = (expected.descriptionIncludes ?? []).filter(
      (fragment) => !folded.includes(foldForEval(fragment)),
    );
    const leaked = (expected.descriptionExcludes ?? []).filter((fragment) =>
      folded.includes(foldForEval(fragment)),
    );
    push(
      "description",
      product,
      [
        ...(missing.length ? [`missing: ${missing.join(" | ")}`] : []),
        ...(leaked.length ? [`leaked: ${leaked.join(" | ")}`] : []),
        ...((expected.descriptionIncludes ?? []).length && !missing.length
          ? ["includes expected"]
          : []),
      ].join("; ") || "includes expected",
      show((data.description ?? "").slice(0, 120)),
      missing.length === 0 && leaked.length === 0,
    );
  }

  const expectedPrices = expected.priceAnyOf ?? [expected.price];
  push(
    "price",
    product,
    expectedPrices.map(show).join(" | "),
    show(data.price),
    expectedPrices.includes(data.price),
  );
  if (expected.priceStatus !== undefined) {
    push(
      "priceStatus",
      product,
      expected.priceStatus,
      show(data.priceStatus),
      data.priceStatus === expected.priceStatus,
    );
  }
  push(
    "currency",
    product,
    show(expected.currency),
    show(data.currency),
    data.currency === expected.currency,
  );
  if (expected.availability !== undefined) {
    push(
      "availability",
      product,
      show(expected.availability),
      show(data.availability),
      data.availability === expected.availability,
    );
  }
  if (expected.sku !== undefined) {
    push(
      "sku",
      product,
      show(expected.sku),
      show(data.sku),
      data.sku === expected.sku,
    );
  }
  if (expected.options) {
    const actualOptions = data.priceOptions ?? [];
    const actualPrices = actualOptions.map((option) => option.price).sort();
    const wantedPrices = expected.options.map((option) => option.price).sort();
    let ok =
      actualPrices.length === wantedPrices.length &&
      actualPrices.every((price, i) => price === wantedPrices[i]);
    if (ok) {
      for (const wanted of expected.options) {
        const found = actualOptions.find(
          (option) => option.price === wanted.price,
        );
        if (!found) ok = false;
        if (wanted.label !== undefined && wanted.label !== null) {
          if (!found?.label || !nameMatches(wanted.label, found.label))
            ok = false;
        }
        if (
          wanted.currency !== undefined &&
          found?.currency !== wanted.currency
        ) {
          ok = false;
        }
      }
    }
    push(
      "options",
      product,
      wantedPrices.join(", "),
      actualPrices.join(", ") || "(none)",
      ok,
    );
  }
}

export function summarizeLiveEvalResults(
  results: readonly LiveEvalCaseResult[],
): LiveEvalReport["summary"] {
  const fields: Record<string, { passed: number; total: number }> = {};
  for (const result of results) {
    for (const check of result.checks) {
      const bucket = (fields[check.field] ??= { passed: 0, total: 0 });
      bucket.total += 1;
      if (check.ok) bucket.passed += 1;
    }
  }
  const summaryFields: Record<string, LiveEvalFieldSummary> = {};
  for (const [field, bucket] of Object.entries(fields)) {
    summaryFields[field] = {
      ...bucket,
      rate: bucket.total ? bucket.passed / bucket.total : 1,
    };
  }
  return {
    total: results.length,
    passed: results.filter((result) => result.passed).length,
    fields: summaryFields,
  };
}

// ---------------------------------------------------------------------------
// Simulated perfect answers (offline consistency mode)
// ---------------------------------------------------------------------------

const SENTENCE_BOUNDARY = /(?<=[.!?؟])\s+|\n+/u;

function expandIncludesToSentences(
  sourceText: string,
  includes: readonly string[],
): string[] {
  const sentences = sourceText
    .split(SENTENCE_BOUNDARY)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  const picked: string[] = [];
  for (const fragment of includes) {
    const folded = foldForEval(fragment);
    const sentence =
      sentences.find((candidate) => foldForEval(candidate).includes(folded)) ??
      fragment;
    if (!picked.includes(sentence)) picked.push(sentence);
  }
  return picked;
}

/**
 * Build the JSON a flawless model would have returned for this case:
 * expected fields as `data`, the authored verbatim quotes as `evidence`,
 * and the full cited source text as the whole-ad description quote. Fed
 * through the production normalizer offline, a passing score proves the
 * corpus expectations are reachable by the real grounding rules — the
 * corpus cannot silently demand what the normalizer would reject.
 */
export function buildSimulatedPerfectPayload(evalCase: LiveEvalCase): string {
  const sourceById = new Map(evalCase.sources.map((s) => [s.id, s]));
  const cited = new Set<string>();
  const products = evalCase.expectedProducts.map((expected) => {
    const source =
      (expected.sourceId ? sourceById.get(expected.sourceId) : undefined) ??
      evalCase.sources.find((candidate) =>
        foldForEval(candidate.text).includes(foldForEval(expected.name)),
      ) ??
      evalCase.sources[0]!;
    cited.add(source.id);
    const descriptionSentences = expandIncludesToSentences(
      source.text,
      expected.descriptionIncludes ?? [],
    );
    const hasEvidence = {
      name: true,
      sku: Boolean(expected.skuEvidence),
      aliases: false,
      description: true,
      price: Boolean(expected.priceEvidence),
      currency: Boolean(expected.currencyEvidence),
      availability: Boolean(expected.availabilityEvidence),
    };
    return {
      sourceMessageIds: [source.id],
      data: {
        name: expected.name,
        sku: expected.sku ?? null,
        aliases: [],
        description: descriptionSentences.length
          ? descriptionSentences.join(" ")
          : null,
        price: expected.price ?? expected.priceAnyOf?.[0] ?? null,
        currency: expected.currencyEvidence ?? expected.currency,
        availability: expected.availability ?? null,
        variants: [],
        features: [],
        specifications: [],
        accessories: [],
      },
      evidence: {
        name: expected.name,
        sku: expected.skuEvidence ?? null,
        aliases: null,
        description: source.text,
        price: expected.priceEvidence ?? null,
        currency: expected.currencyEvidence ?? null,
        availability: expected.availabilityEvidence ?? null,
      },
      confidence: {
        name: hasEvidence.name ? 0.9 : 0,
        sku: hasEvidence.sku ? 0.9 : 0,
        aliases: 0,
        description: hasEvidence.description ? 0.9 : 0,
        price: hasEvidence.price ? 0.9 : 0,
        currency: hasEvidence.currency ? 0.9 : 0,
        availability: hasEvidence.availability ? 0.9 : 0,
      },
    };
  });
  return JSON.stringify({
    products,
    nonProductMessageIds: evalCase.sources
      .map((source) => source.id)
      .filter((id) => !cited.has(id)),
  });
}

export function simulateLiveEvalCase(
  evalCase: LiveEvalCase,
): LiveEvalCaseResult {
  const payload = buildSimulatedPerfectPayload(evalCase);
  const sources = evalCase.sources.map((source) => ({
    id: source.id,
    groupId: "live-eval",
    messageTimestamp: "2026-12-21T00:00:00.000Z",
    replyToMessageId: null,
    text: source.text,
  }));
  const { candidates } = normalizeProductExtractionResponse(payload, sources, {
    workspaceCountry: evalCase.workspaceCountry ?? "YE",
  });
  const claimed = new Set(
    candidates
      .filter((candidate) => candidate.classification === "product")
      .flatMap((candidate) => candidate.sourceMessageIds),
  );
  return scoreLiveEvalCase(
    evalCase,
    candidates,
    evalCase.sources.map((s) => s.id).filter((id) => !claimed.has(id)),
  );
}

// ---------------------------------------------------------------------------
// Live execution
// ---------------------------------------------------------------------------

/**
 * Run every case through the production extraction call (real provider,
 * real prompt, real normalizer) and score the answers. One case failing
 * to execute records a failed `execution` check instead of aborting the
 * run, so a provider outage still yields a readable report.
 *
 * Provider selection is the extractor's own (env keys, with alternate-
 * provider fallback) — this runner deliberately does not invent its own.
 */
export async function runLiveExtractionEval(
  cases: readonly LiveEvalCase[],
  options: { workspaceId?: string } = {},
): Promise<LiveEvalReport> {
  const workspaceId = options.workspaceId ?? "live-eval-workspace";
  const results: LiveEvalCaseResult[] = [];
  for (const evalCase of cases) {
    try {
      const sources = evalCase.sources.map((source) => ({
        id: source.id,
        groupId: "live-eval",
        messageTimestamp: "2026-12-21T00:00:00.000Z",
        replyToMessageId: null,
        text: source.text,
      }));
      const extraction = await extractWhatsAppProductCandidates(
        workspaceId,
        sources,
        { workspaceCountry: evalCase.workspaceCountry ?? "YE" },
      );
      const claimed = new Set(
        extraction.candidates
          .filter((candidate) => candidate.classification === "product")
          .flatMap((candidate) => candidate.sourceMessageIds),
      );
      const scored = scoreLiveEvalCase(
        evalCase,
        extraction.candidates,
        evalCase.sources.map((s) => s.id).filter((id) => !claimed.has(id)),
      );
      scored.model = extraction.model;
      scored.promptVersion = extraction.promptVersion;
      scored.usage = extraction.usage;
      results.push(scored);
    } catch (error) {
      results.push({
        caseId: evalCase.id,
        title: evalCase.title,
        passed: false,
        checks: [
          {
            field: "execution",
            product: null,
            expected: "completed",
            actual:
              error instanceof Error
                ? error.message.slice(0, 200)
                : "unknown error",
            ok: false,
          },
        ],
      });
    }
  }
  return {
    generatedAt: new Date().toISOString(),
    mode: "live",
    model: results.find((result) => result.model)?.model,
    promptVersion: results.find((result) => result.promptVersion)
      ?.promptVersion,
    cases: results,
    summary: summarizeLiveEvalResults(results),
  };
}
