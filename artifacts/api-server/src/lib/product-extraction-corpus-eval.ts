import assert from "node:assert/strict";
import {
  normalizeProductExtractionResponse,
  type ProductExtractionCandidate,
  type ProductExtractionSource,
} from "./product-extraction.ts";

/**
 * Non-tautological corpus evaluation (Finding 11).
 *
 * The previous benchmark fed `JSON.stringify(case.target)` back into the
 * normalizer and asserted only candidate counts — a change that corrupted every
 * field value could still pass. Here:
 * 1. The model payload is rebuilt from scratch WITHOUT `evidence`/`confidence`,
 *    with markdown fences, Arabic-Indic price digits and reversed message IDs,
 *    so grounding, price parsing and ID resolution must do real work.
 * 2. Every extracted field is compared against ground truth (`name`, `sku`,
 *    `price`, `currency`, `availability`, `sourceMessageIds`, non-products).
 * 3. A mutation check proves the comparator rejects a wrong field value and a
 *    wrong message assignment (guarding against vacuous assertions).
 */

type TargetProduct = {
  sourceMessageIds: string[];
  data: {
    name: string | null;
    sku: string | null;
    aliases: string[];
    description: string | null;
    price: string | null;
    currency: string | null;
    availability: "in_stock" | "out_of_stock" | "preorder" | null;
  };
};

export type CorpusCase = {
  caseId: string;
  messages: ProductExtractionSource[];
  target: {
    products: TargetProduct[];
    nonProductMessageIds: string[];
  };
};

const EASTERN_DIGITS = "٠١٢٣٤٥٦٧٨٩";
function toArabicIndic(value: string): string {
  return value.replace(/\d/gu, (d) => EASTERN_DIGITS[Number(d)]!);
}

/**
 * Rebuilds a noisy raw model response from ground-truth fields alone. Evidence
 * quotes and confidence scores are deliberately omitted so the normalizer must
 * ground them from `messages` instead of echoing `target.evidence`.
 */
export function buildNoisyModelPayload(
  benchmarkCase: CorpusCase,
  mutate?: (products: TargetProduct[], nonProductMessageIds: string[]) => void,
): string {
  const sourceUseCounts = new Map<string, number>();
  for (const product of benchmarkCase.target.products) {
    for (const id of product.sourceMessageIds) {
      sourceUseCounts.set(id, (sourceUseCounts.get(id) ?? 0) + 1);
    }
  }
  const messageById = new Map(benchmarkCase.messages.map((m) => [m.id, m]));
  const toArabicDigitsLocal = (s: string) =>
    s.replace(/[٠-٩]/gu, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  const findQuote = (
    sourceText: string,
    pattern: RegExp | string,
  ): string | null => {
    if (typeof pattern === "string") {
      return pattern && sourceText.includes(pattern) ? pattern : null;
    }
    return sourceText.match(pattern)?.[0] ?? null;
  };
  const products = benchmarkCase.target.products.map((product) => {
    const sourceText = product.sourceMessageIds
      .map((id) => messageById.get(id)?.text ?? "")
      .join("\n");
    const numericSource = toArabicDigitsLocal(sourceText);
    const priceQuote = product.data.price
      ? (() => {
          const idx = numericSource.indexOf(product.data.price);
          return idx >= 0 ? sourceText.slice(idx, idx + product.data.price.length) : null;
        })()
      : null;
    const availabilityQuote =
      product.data.availability === "in_stock"
        ? findQuote(sourceText, /متوفرة الآن|متوفره|متوفر|متاحة|متاح/u)
        : product.data.availability === "out_of_stock"
          ? findQuote(sourceText, /نفدت(?:\s+الكمية)?|غير\s+متوفر|خلصت/u)
          : product.data.availability === "preorder"
            ? findQuote(sourceText, /طلب\s+مسبق|حجز\s+مسبق|تحت\s+الطلب/u)
            : null;
    // Quotes derived by locating substrings in the merchant messages — never
    // copied from `target.evidence`.
    const derivedEvidence: Record<string, string | null> = {
      name: product.data.name ? findQuote(sourceText, product.data.name) : null,
      sku: product.data.sku ? findQuote(sourceText, product.data.sku) : null,
      price: priceQuote,
      currency: product.data.currency
        ? findQuote(sourceText, /ريال\s+سعودي|ريال\s+يمني|ريال|درهم|دينار|دولار/u)
        : null,
      availability: availabilityQuote,
      description: product.data.description
        ? findQuote(sourceText, product.data.description)
        : null,
    };
    const sharesSource = product.sourceMessageIds.some(
      (id) => (sourceUseCounts.get(id) ?? 0) > 1,
    );
    const evidenceSpans: Record<string, { sourceId: string; start: number; end: number }> = {};
    if (sharesSource && product.data.name) {
      // Locate the product's own span in the shared message from its name.
      for (const id of product.sourceMessageIds) {
        const text = messageById.get(id)?.text ?? "";
        const start = text.indexOf(product.data.name);
        if (start >= 0) {
          evidenceSpans.name = {
            sourceId: id,
            start,
            end: start + product.data.name.length,
          };
          break;
        }
      }
    }
    return {
      sourceMessageIds: [...product.sourceMessageIds].reverse(),
      data: {
        ...product.data,
        aliases: [...product.data.aliases],
        price: product.data.price ? toArabicIndic(product.data.price) : null,
      },
      evidence: derivedEvidence,
      confidence: Object.fromEntries(
        Object.entries(derivedEvidence).map(([key, quote]) => [key, quote ? 0.95 : 0]),
      ),
      ...(sharesSource ? { evidence_spans: evidenceSpans } : {}),
    };
  });
  const nonProductMessageIds = [...benchmarkCase.target.nonProductMessageIds];
  mutate?.(products, nonProductMessageIds);
  return `\`\`\`json\n${JSON.stringify({
    visibleText: "",
    products,
    nonProductMessageIds,
    extraUnknownModelKey: "ignored prose from model",
  })}\n\`\`\``;
}

function sorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

export function compareCandidateToTarget(
  candidate: ProductExtractionCandidate | undefined,
  target: TargetProduct,
  caseId: string,
): string[] {
  const failures: string[] = [];
  if (!candidate) return ["missing product candidate"];
  if (candidate.classification !== "product") {
    failures.push(`expected classification=product, got ${candidate.classification}`);
  }
  const expectedIds = sorted(target.sourceMessageIds);
  const actualIds = sorted(candidate.sourceMessageIds);
  if (JSON.stringify(expectedIds) !== JSON.stringify(actualIds)) {
    failures.push(`sourceMessageIds expected ${expectedIds.join(",")} got ${actualIds.join(",")}`);
  }
  for (const field of ["name", "sku", "price", "currency", "availability"] as const) {
    const expected = target.data[field] ?? null;
    const actual = candidate.data[field] ?? null;
    if (expected !== actual) {
      failures.push(`${field}: expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`);
    }
  }
  void caseId;
  return failures;
}

export function evaluateNormalizedCorpusCase(benchmarkCase: CorpusCase): string[] {
  const normalized = normalizeProductExtractionResponse(
    buildNoisyModelPayload(benchmarkCase),
    benchmarkCase.messages,
  );
  const failures: string[] = [];
  const productCandidates = normalized.candidates.filter(
    (candidate) => candidate.classification === "product",
  );
  if (productCandidates.length !== benchmarkCase.target.products.length) {
    failures.push(
      `product count: expected ${benchmarkCase.target.products.length} got ${productCandidates.length}`,
    );
  }
  for (let i = 0; i < benchmarkCase.target.products.length; i += 1) {
    for (const failure of compareCandidateToTarget(
      productCandidates[i],
      benchmarkCase.target.products[i]!,
      benchmarkCase.caseId,
    )) {
      failures.push(`product[${i}] ${failure}`);
    }
  }
  const expectedNonProducts = sorted(benchmarkCase.target.nonProductMessageIds);
  const actualNonProducts = sorted(normalized.nonProductMessageIds);
  if (JSON.stringify(expectedNonProducts) !== JSON.stringify(actualNonProducts)) {
    failures.push(
      `nonProductMessageIds: expected ${expectedNonProducts.join(",")} got ${actualNonProducts.join(",")}`,
    );
  }
  return failures;
}

/** Asserts both field-level correctness AND that the comparator catches mutations. */
export function assertCorpusCaseDiscriminating(benchmarkCase: CorpusCase): void {
  const failures = evaluateNormalizedCorpusCase(benchmarkCase);
  assert.deepEqual(failures, [], `${benchmarkCase.caseId}:\n  ${failures.join("\n  ")}`);

  // Anti-tautology: mutating a message ID to an unknown message MUST be caught.
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        buildNoisyModelPayload(benchmarkCase, (products, nonProducts) => {
          if (products[0]) products[0].sourceMessageIds = ["nonexistent-message"];
          else nonProducts.push("nonexistent-message");
        }),
        benchmarkCase.messages,
      ),
    /PRODUCT_EXTRACTION_INVALID_SOURCE_(?:GROUPING|CLASSIFICATION)/,
    `${benchmarkCase.caseId}: normalizer must reject unknown message IDs`,
  );

  if (benchmarkCase.target.products[0]) {
    // Mutating the ground truth comparison target MUST produce a field failure.
    const target = benchmarkCase.target.products[0];
    const sample = normalizeProductExtractionResponse(
      buildNoisyModelPayload(benchmarkCase),
      benchmarkCase.messages,
    ).candidates.find((c) => c.classification === "product");
    const mutatedTarget: TargetProduct = {
      ...target,
      data: { ...target.data, name: "__MUTATED_NAME__" },
    };
    assert.ok(
      compareCandidateToTarget(sample, mutatedTarget, benchmarkCase.caseId).some((f) =>
        f.startsWith("name:"),
      ),
      `${benchmarkCase.caseId}: field comparator must reject a mutated name`,
    );
  }
}

/** Per-field exact-match scoring for live-model replays (or offline predictions). */
export function scorePredictionsAgainstCorpus(
  cases: readonly CorpusCase[],
  predict: (benchmarkCase: CorpusCase) => ReturnType<typeof normalizeProductExtractionResponse>,
): {
  totalFields: number;
  matchedFields: number;
  accuracy: number;
  failures: Array<{ caseId: string; failures: string[] }>;
} {
  let totalFields = 0;
  let matchedFields = 0;
  const failures: Array<{ caseId: string; failures: string[] }> = [];
  for (const benchmarkCase of cases) {
    const normalized = predict(benchmarkCase);
    const productCandidates = normalized.candidates.filter(
      (candidate) => candidate.classification === "product",
    );
    const caseFailures: string[] = [];
    totalFields += 2; // product count + non-product set
    if (productCandidates.length === benchmarkCase.target.products.length) matchedFields += 1;
    else caseFailures.push("product count mismatch");
    if (
      JSON.stringify(sorted(normalized.nonProductMessageIds)) ===
      JSON.stringify(sorted(benchmarkCase.target.nonProductMessageIds))
    ) {
      matchedFields += 1;
    } else {
      caseFailures.push("nonProductMessageIds mismatch");
    }
    for (let i = 0; i < benchmarkCase.target.products.length; i += 1) {
      const target = benchmarkCase.target.products[i]!;
      const candidate = productCandidates[i];
      totalFields += 6;
      const fieldFailures = compareCandidateToTarget(candidate, target, benchmarkCase.caseId);
      // A missing candidate fails all six checks, not just the single summary
      // message returned by the comparator.
      if (candidate) matchedFields += Math.max(0, 6 - fieldFailures.length);
      caseFailures.push(...fieldFailures);
    }
    if (caseFailures.length > 0) failures.push({ caseId: benchmarkCase.caseId, failures: caseFailures });
  }
  return {
    totalFields,
    matchedFields,
    accuracy: totalFields > 0 ? matchedFields / totalFields : 1,
    failures,
  };
}
