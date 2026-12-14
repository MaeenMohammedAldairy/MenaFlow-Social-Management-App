/** Distinguish a recorded visual pause from the extraction job's own status. */
export function whatsappAnalysisStatus(input: {
  quotaPaused: boolean;
  visualPaused: boolean;
  jobStatus?: string;
}) {
  const visualLabel = input.visualPaused ? "التحليل البصري متوقف مؤقتًا" : null;
  const extractionLabel = input.visualPaused && input.jobStatus === "processing"
    ? "استخراج المنتجات جارٍ"
    : input.visualPaused && input.jobStatus === "pending"
      ? "استخراج المنتجات بانتظار المعالجة"
      : null;
  return {
    primaryLabel: input.quotaPaused ? "متوقّف للحصة" : visualLabel,
    extractionLabel,
  };
}
