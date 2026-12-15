import assert from "node:assert/strict";
import test from "node:test";
import { whatsappAnalysisStatus } from "./whatsapp-analysis-status.ts";

test("a visual pause is not labelled as an exhausted subscription", () => {
  assert.deepEqual(
    whatsappAnalysisStatus({
      quotaPaused: false,
      visualPaused: true,
      jobStatus: "processing",
    }),
    {
      primaryLabel: "التحليل البصري متوقف مؤقتًا",
      extractionLabel: "استخراج المنتجات جارٍ",
    },
  );
  assert.equal(
    whatsappAnalysisStatus({
      quotaPaused: false,
      visualPaused: true,
      jobStatus: "pending",
    }).extractionLabel,
    "استخراج المنتجات بانتظار المعالجة",
  );
  assert.equal(
    whatsappAnalysisStatus({ quotaPaused: true, visualPaused: false })
      .primaryLabel,
    "متوقّف للحصة",
  );
  assert.equal(
    whatsappAnalysisStatus({
      quotaPaused: false,
      visualPaused: false,
      jobStatus: "processing",
    }).primaryLabel,
    null,
  );
});
