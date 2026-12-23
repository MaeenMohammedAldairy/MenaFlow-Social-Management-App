/**
 * product-extraction-prompt-version.ts
 *
 * The version of the instruction the model was given.
 *
 * 37 of 47 stored suggestions in the live workspace recorded no model at all,
 * so there was no way to ask «did the rows before this date come from the old
 * instruction?» after changing one. Writing the version on every suggestion and
 * job makes a prompt change measurable instead of folklore: the metrics can
 * group by it, and a regression can be dated to a number.
 *
 * Bump it in one place, whenever the wording of the instruction changes in a way
 * that can change an answer — including a change to how the group's images are
 * described to it, since they now ride in this same request.
 *
 * `v3` is the single-call instruction. `v2` names the version whose photos were
 * read by a separate request and merged over the text answer, and `v1` anything
 * older; rows keep whatever version wrote them, so a comparison across the
 * change is a `group by`, not a guess.
 */
// v4 supplies the message identity for each image in attachment order.
// v5 adds WhatsApp markdown/emoji-resilient grounding, ISO-4217 currency instruction,
// decorative-vs-product vision guidance, multi-price options, and album-wide visual grouping.
// v6 asks for a display name built from the literal title, a cleaned description
// beside the literal offer text, and per-size variants with their own prices.
// v7 attributes transcribed image text to the attachment that was actually read.
// v8 distinguishes regional payment options from priced product variants.
// v9 asks for a literal source category and a message intent (offer/inquiry/
// complaint/chat) beside the product facts; normalization grounds the former
// and derives the latter when the model omits or invents it.
// v10 spells out that a full thousands amount with a trailing «الف» stays
// unscaled even when it is not a whole multiple of 1,000 («9500 الف» = 9500).
export const PRODUCT_EXTRACTION_PROMPT_VERSION = "v10";
