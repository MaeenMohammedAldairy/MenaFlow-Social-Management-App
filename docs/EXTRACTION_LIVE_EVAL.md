# Extraction live evaluation

Golden-corpus measurement of the WhatsApp product-extraction chain
(model + prompt + deterministic normalizer) against known answers.

## Why

The deterministic replay corpus
(`product-extraction-corpus-eval.ts`) proves the normalizer honors a
well-formed model answer. It cannot say whether the **model** answers
well. Before this eval existed, «is extraction accurate?» had no numeric
answer, and any prompt/model change was flying blind. This harness is
the gate: run it before and after a prompt or model change and compare
per-field rates.

## Corpus

`artifacts/api-server/src/lib/product-extraction-live-eval-corpus.ts` —
13 Arabic merchant messages with independently known expected outputs,
including the verbatim reference ad from the 2026-12-21 audit (two
prices, regional label). Coverage: Arabic-Indic digits, thousands words,
country-derived vs explicit currencies (`ريال` vs `ريال سعودي`),
no-price inquiries, out-of-stock, greetings, purchase requests,
price-drop announcements, multi-product bundles, grounded SKUs,
currency-less bare amounts, bare promo banners, and the known
shipping-as-price-option gap (documented in the case title).

Expected values encode **intended current behavior**, including known
gaps (binary product/not-product classification; shipping counted as an
option). A case failing after a deliberate behavior change means
"update the expectation consciously", not "the model broke".

## Run

```bash
# Live (needs OPENAI_API_KEY and/or GEMINI_API_KEY in the environment;
# provider choice + fallback are the extractor's own production logic):
pnpm run eval:extraction -- --live

# One case, machine-readable report:
pnpm run eval:extraction -- --only=reference --json=eval-report.json

# Gate (exit 1 unless every case passes):
pnpm run eval:extraction -- --strict
```

Without keys the command runs a loudly-bannered **simulated** pass:
perfect answers built from the expected fields are replayed through the
production normalizer. That proves corpus/scorer/normalizer consistency
offline (and is what CI unit tests assert); it is not a model
measurement and the report says so (`"mode": "simulated"`).

## Reading the report

Per case: PASS/FAIL plus one line per failed field check
(expected vs actual). Summary: pass rates per field — `name`,
`description`, `price`, `priceStatus`, `currency`, `options`,
`availability`, `sku`, `classification` — and, in live mode, the model,
prompt version, and provider token usage per case. Compare the summary
table across runs (pin the JSON reports) rather than eyeballing single
cases: a prompt change that lifts `price` but tanks `description` is a
regression even if total pass count is unchanged.

## Adding cases

Author expectations first, then the message text. Rules enforced by
`product-extraction-live-eval.test.mjs` through the simulated pass:
expected names and `descriptionIncludes` fragments must be verbatim
substrings of a source sentence, and the evidence quotes
(`priceEvidence`, `currencyEvidence`, …) must be real substrings —
otherwise the simulated perfect answer could not ground, and the corpus
would be demanding what the normalizer rejects.

Limits of v1: variants are not scored; image/vision cases are not
included (the runner is text-only); one run per case (no sampling of
model variance — a flaky case should be investigated, not averaged).
