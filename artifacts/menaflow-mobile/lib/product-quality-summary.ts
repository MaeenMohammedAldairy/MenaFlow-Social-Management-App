import type { ProductExtractionMetrics } from "./product-catalog-api.ts";

/**
 * Quality-board rows from the 7-day extraction metrics (strict plan
 * Phase 6). Pure so the wording/emphasis rules are testable claims: a row
 * marked attention is one the merchant or operator should look at now.
 */

export type ProductQualityRow = {
  key: string;
  label: string;
  value: string;
  attention: boolean;
};

export function productQualityRows(
  metrics: ProductExtractionMetrics,
): ProductQualityRow[] {
  const rows: ProductQualityRow[] = [];
  const linksByStatus = new Map(
    (metrics.links ?? []).map((link) => [link.status, link.total]),
  );
  const percent = Math.round((metrics.conversionRate ?? 0) * 100);
  rows.push({
    key: "conversion",
    label: "اقتراحات تحولت إلى مسودات",
    value: `${percent}٪`,
    attention: false,
  });
  // Provider isolation (strict plan Phase 6): a throttled provider cools
  // down alone while its fallback keeps answering. The board says so
  // instead of leaving the merchant to guess why answers slowed.
  const providers = metrics.providers;
  const coolingProviders = (["openai", "gemini"] as const).filter(
    (name) => providers?.[name]?.coolingDown,
  );
  if (coolingProviders.length === 2) {
    rows.push({
      key: "providersDown",
      label: "مزودا الذكاء الاصطناعي متوقفان مؤقتًا",
      value: "بانتظار عودتهما",
      attention: true,
    });
  } else if (coolingProviders.length === 1) {
    rows.push({
      key: "providerFallback",
      label:
        coolingProviders[0] === "openai"
          ? "OpenAI متوقف مؤقتًا — البديل يعمل"
          : "Gemini متوقف مؤقتًا — البديل يعمل",
      value: "تبديل تلقائي",
      attention: true,
    });
  }
  if ((metrics.pendingLinksNow ?? 0) > 0) {
    rows.push({
      key: "pendingLinks",
      label: "روابط بانتظار قرارك",
      value: String(metrics.pendingLinksNow),
      attention: true,
    });
  }
  if ((metrics.extractionFailed ?? 0) > 0) {
    rows.push({
      key: "extractionFailed",
      label: "تحليلات فاشلة (٧ أيام)",
      value: String(metrics.extractionFailed),
      attention: true,
    });
  }
  rows.push({
    key: "extractionSucceeded",
    label: "تحليلات ناجحة (٧ أيام)",
    value: String(metrics.extractionSucceeded ?? 0),
    attention: false,
  });
  const acceptedLinks = linksByStatus.get("accepted") ?? 0;
  if (acceptedLinks > 0) {
    rows.push({
      key: "linksAccepted",
      label: "روابط مقبولة (٧ أيام)",
      value: String(acceptedLinks),
      attention: false,
    });
  }
  if ((metrics.merges ?? 0) > 0) {
    rows.push({
      key: "merges",
      label: "عمليات دمج في منتجات مطابقة",
      value: String(metrics.merges),
      attention: false,
    });
  }
  if ((metrics.proposalsAccepted ?? 0) > 0) {
    rows.push({
      key: "proposalsAccepted",
      label: "تحديثات مقترحة مقبولة",
      value: String(metrics.proposalsAccepted),
      attention: false,
    });
  }
  return rows;
}
