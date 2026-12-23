import { callMeteredAiProvider } from "./metered-ai-provider.ts";
import {
  verifyAutoReplyFacts,
  type AutoReplyFactCheckInput,
} from "./auto-reply-verification.ts";

/**
 * auto-reply-correction.ts
 *
 * The model's reply failed the deterministic fact check. Instead of dropping
 * the answer we tell the model exactly what it got wrong — the same class of
 * feedback a merchant would give — and ask it for one more, corrected draft.
 *
 * One attempt, bounded on purpose:
 *   - the correction runs only at all when verification failed, which is
 *     rare on grounded conversations;
 *   - it re-grounds on the SAME grounded payload (catalog, verified product,
 *     instructions) so the model cannot "correct" itself into a new invention;
 *   - the corrected draft must pass the same deterministic check again;
 *     otherwise the reply is withheld for the merchant to review, never sent;
 *   - every corrected fact still originates from the attached catalog or the
 *     merchant's own instructions. The model only rephrases.
 */

/**
 * Ops kill switch for the self-correction pass: set
 * `MENA_AUTO_REPLY_SELF_CORRECTION=false` (or `0`) to disable it without a
 * deploy. With the pass disabled, a failed fact check goes straight to
 * "withheld" (the merchant sees the suggestion and gets a push), which is the
 * behavior before the correction pass existed.
 */
export function autoReplySelfCorrectionEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = (env.MENA_AUTO_REPLY_SELF_CORRECTION ?? "").trim().toLowerCase();
  return raw !== "false" && raw !== "0" && raw !== "off";
}

export type AutoReplyCorrectionInput = {
  /** The grounded, redacted prompt the first draft saw. */
  groundedPrompt: string;
  /** The rejected draft as it came out of the model. */
  rejectedReply: string;
  /** Arabic, model-ready descriptions of what failed. */
  violations: ReadonlyArray<string>;
};

export type AutoReplyCorrectionCaller = (
  options: import("./ai-provider.ts").AiProviderOptions,
) => Promise<import("./ai-provider.ts").AiProviderResult>;

export function buildAutoReplyCorrectionPrompt(
  input: AutoReplyCorrectionInput,
): string {
  const problems = input.violations
    .map((violation, index) => `${index + 1}. ${violation}`)
    .join("\n");
  return [
    input.groundedPrompt,
    "",
    "---",
    "المسوّدة السابقة تحتوي حقائق غير مطابقة للبيانات المعتمدة:",
    "",
    `«${input.rejectedReply}»`,
    "",
    "الحقائق التي يجب إصلاحها:",
    problems,
    "",
    "أعد كتابة رد نهائي للعميل مع إصلاح هذه النقاط فقط، معتمدًا على نفس البيانات المعتمدة في المحادثة أعلاه.",
    "لا تضف أي رقم أو سعر أو كمية أو موعد غير موجود في البيانات المعتمدة.",
    "لا تعتذر عن الأخطاء السابقة ولا تذكر أنه كانت هناك مسودة.",
    "إن تعذر التصحيح، اكتب فقط أنك غير متأكد من هذه المعلومة وأنك ستتأكد من صاحب المتجر.",
  ].join("\n");
}

// Keep a refused draft for correction/review, but reject it inside the meter
// so the correction can use even the last remaining subscription unit.
export async function checkedAutoReply(
  workspaceId: string,
  options: Parameters<AutoReplyCorrectionCaller>[0],
  provider: AutoReplyCorrectionCaller | undefined,
  facts: Omit<AutoReplyFactCheckInput, "reply">,
  finalize: (content: string) => string,
) {
  const check = (content: string) => {
    const text = finalize(content);
    return {
      text,
      verification: verifyAutoReplyFacts({ reply: text, ...facts }),
    };
  };
  if (provider) return check((await provider(options)).content);
  let draft: ReturnType<typeof check> | undefined;
  const refused = new Error("AUTO_REPLY_DRAFT_REFUSED");
  try {
    const result = await callMeteredAiProvider(
      workspaceId,
      options,
      ({ content }) => {
        draft = check(content);
        if (!draft.text || !draft.verification.ok) throw refused;
      },
      { purpose: "auto_reply" },
    );
    return draft ?? check(result.content);
  } catch (error) {
    if (error === refused && draft) return draft;
    throw error;
  }
}
