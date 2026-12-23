import type { WhatsAppPipelineSummary } from "@workspace/api-client-react";

/**
 * Stage model for the WhatsApp pipeline funnel strip (strict plan Phase 4).
 *
 * Pure on purpose (the sources-status.ts pattern): the strip's wording and
 * emphasis rules are merchant-facing claims — "روابط معلّقة: ٩" means nine
 * things wait for him — so they are asserted directly in tests instead of
 * being re-derived by reading the component.
 */

export type PipelineFunnelStage = {
  key:
    | "messagesReceived"
    | "mediaStored"
    | "pendingLinks"
    | "suggestionsAwaitingReview"
    | "draftsCreated";
  label: string;
  count: number;
  /** Stage needs the merchant (pending review work) — render emphasized. */
  attention: boolean;
  /** Small print under the count, e.g. failed downloads. */
  detail: string | null;
};

export function pipelineFunnelStages(
  summary: WhatsAppPipelineSummary,
): PipelineFunnelStage[] {
  return [
    {
      key: "messagesReceived",
      label: "رسائل المجموعات المختارة",
      count: summary.messagesReceived,
      attention: false,
      detail: null,
    },
    {
      key: "mediaStored",
      label: "وسائط محفوظة",
      count: summary.mediaStored,
      attention: false,
      detail:
        summary.mediaFailed > 0 ? `فشل تنزيل ${summary.mediaFailed}` : null,
    },
    {
      key: "pendingLinks",
      label: "روابط معلّقة",
      count: summary.pendingLinks,
      attention: summary.pendingLinks > 0,
      detail: null,
    },
    {
      key: "suggestionsAwaitingReview",
      label: "اقتراحات منتجات",
      count: summary.suggestionsAwaitingReview,
      attention: summary.suggestionsAwaitingReview > 0,
      detail: null,
    },
    {
      key: "draftsCreated",
      label: "مسودات منشأة",
      count: summary.draftsCreated,
      attention: false,
      detail: null,
    },
  ];
}
