import test from "node:test";
import assert from "node:assert/strict";
import { guardAutoReplyFacts } from "./auto-reply-fact-guard.ts";

const fallback = "لا تتوفر لدي معلومة مؤكدة؛ يرجى التواصل مع المتجر للتحقق.";
test("prices must be present in verified catalog or business guidance", () => {
  const input = {
    products: [{ price: "4000.00" }],
    instructions: "التوصيل ١٬٠٠٠ ريال",
  };
  assert.equal(
    guardAutoReplyFacts("السعر ٤٠٠٠ ريال والتوصيل ١٠٠٠ ريال", input),
    "السعر ٤٠٠٠ ريال والتوصيل ١٠٠٠ ريال",
  );
  assert.equal(guardAutoReplyFacts("السعر 5000 ريال", input), fallback);
  assert.equal(guardAutoReplyFacts("سعرها 5000", input), fallback);
  assert.equal(
    guardAutoReplyFacts("السعر 4000 ريال", { products: [], instructions: "" }),
    fallback,
  );
});
test("does not confirm common product claims without a source", () => {
  assert.equal(
    guardAutoReplyFacts("يتوفر لدينا غلاية كهربائية", {
      products: [],
      instructions: "",
    }),
    fallback,
  );
  assert.equal(
    guardAutoReplyFacts("أهلاً، كيف يمكننا مساعدتك؟", {
      products: [],
      instructions: "",
    }),
    "أهلاً، كيف يمكننا مساعدتك؟",
  );
});

test("blocks unsupported confirmation, availability and currency claims", () => {
  const unavailable = { products: [{ price: "4000", currency: "YER", availability: "out_of_stock" }], instructions: "" };
  assert.equal(guardAutoReplyFacts("متوفر الآن", unavailable), fallback);
  assert.equal(guardAutoReplyFacts("غير متوفر الآن", unavailable), "غير متوفر الآن");
  assert.equal(guardAutoReplyFacts("4000 USD", unavailable), fallback);
  assert.match(guardAutoReplyFacts("تم تأكيد طلبك", unavailable), /يرجى التواصل/);
});
