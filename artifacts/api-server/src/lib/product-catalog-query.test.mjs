import assert from "node:assert/strict";
import test from "node:test";
import {
  encodeProductCatalogCursor,
  parseProductCatalogCursor,
  parseProductCatalogQuery,
} from "./product-catalog-query.ts";

test("encodes and parses keyset cursors for product catalog pagination", () => {
  const date = new Date("2026-12-01T10:30:00.000Z");
  const token = encodeProductCatalogCursor({ updatedAt: date, id: "prod-123" });
  const parsed = parseProductCatalogCursor(token);
  assert.ok(parsed);
  assert.equal(parsed.id, "prod-123");
  assert.equal(parsed.updatedAt.toISOString(), date.toISOString());
  assert.equal(parseProductCatalogCursor("not-valid-base64-json"), null);
});

test("validates status, limit bounds, cursor, and Arabic-Indic search normalization", () => {
  const ok = parseProductCatalogQuery({
    status: "active",
    search: "موديل ٢٠٢٦",
    limit: "50",
  });
  assert.ok(ok);
  assert.equal(ok.status, "active");
  assert.equal(ok.search, "موديل ٢٠٢٦");
  assert.equal(ok.asciiSearch, "موديل 2026");
  assert.equal(ok.limit, 50);

  assert.equal(parseProductCatalogQuery({ status: "bogus" }), null);
  assert.equal(parseProductCatalogQuery({ limit: "0" }), null);
  assert.equal(parseProductCatalogQuery({ limit: "201" }), null);
  assert.equal(parseProductCatalogQuery({ cursor: "bad" }), null);
  assert.equal(parseProductCatalogQuery({ search: "x".repeat(101) }), null);
});
