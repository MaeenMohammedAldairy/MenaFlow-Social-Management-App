import assert from "node:assert/strict";
import test from "node:test";

import { variantProductSku } from "./product-draft-variants.ts";
import {
  PRODUCT_SKU_UNIQUE_CONSTRAINT,
  isProductSkuConflict,
} from "./product-validation.ts";

test("several sizes from one advertisement get distinct SKUs", () => {
  const skus = ["40", "42", "44"].map((label) =>
    variantProductSku("23505", label),
  );
  assert.deepEqual(skus, ["23505-40", "23505-42", "23505-44"]);
  assert.equal(new Set(skus).size, skus.length);
});

test("variant SKU folds spaces and Arabic digits and keeps a SKU that already names the size", () => {
  assert.equal(variantProductSku("HC-01", "٨ فتحات"), "HC-01-8-فتحات");
  assert.equal(variantProductSku("23505-42", "42"), "23505-42");
  assert.equal(variantProductSku(null, "42"), null);
  assert.equal(variantProductSku("  ", "42"), null);
});

test("variant SKU never exceeds the 100-character column rule", () => {
  const sku = variantProductSku("A".repeat(100), "XL");
  assert.ok(sku);
  assert.ok(sku.length <= 100);
  assert.ok(sku.endsWith("-XL"));
});

test("only the workspace SKU unique index counts as a SKU conflict", () => {
  const driverError = {
    code: "23505",
    constraint: PRODUCT_SKU_UNIQUE_CONSTRAINT,
  };
  assert.equal(isProductSkuConflict(driverError), true);
  // Drizzle wraps the driver error in `cause`.
  assert.equal(
    isProductSkuConflict(
      Object.assign(new Error("Failed query"), { cause: driverError }),
    ),
    true,
  );
  assert.equal(
    isProductSkuConflict({
      code: "23505",
      constraint: "mena_products_workspace_id_key",
    }),
    false,
  );
  assert.equal(isProductSkuConflict(new Error("boom")), false);
  assert.equal(isProductSkuConflict(null), false);
});
