import type { Response } from "express";
import { EvolutionApiError } from "../lib/whatsapp-evolution";
import { logger } from "../lib/logger.ts";

export function evolutionErrorResponse(
  res: Response,
  error: unknown,
  operation: string,
): void {
  if (error instanceof EvolutionApiError) {
    // Evolution rejecting our API key is a server configuration fault. Passed
    // through as 401/403 the app would tell the merchant to sign in again.
    const providerRefusedServer =
      error.statusCode === 401 || error.statusCode === 403;
    const statusCode = providerRefusedServer ? 503 : error.statusCode;
    if (statusCode >= 500) {
      logger.error(
        `${operation}: ${error.message}${providerRefusedServer ? ` (Evolution answered ${error.statusCode}; check WHATSAPP_EVOLUTION_API_KEY)` : ""}`,
      );
    }
    const message =
      statusCode === 503
          ? "خدمة ربط واتساب غير متاحة حاليًا. تواصل مع الدعم الفني أو حاول لاحقًا."
          : statusCode === 404
            ? "لم تعد جلسة واتساب نشطة. ابدأ الربط من جديد."
            : statusCode === 409
              ? "حساب واتساب غير متصل حاليًا. أعد ربطه ثم حاول مجددًا."
              : statusCode === 422
                ? "تعذّر إصدار رمز الربط النصي. تحقق من رقم الهاتف وحالة اتصال واتساب ثم حاول مجددًا."
                : statusCode === 504
                  ? "استغرق تحميل بيانات واتساب وقتًا أطول من المتوقع. أعد المحاولة بعد قليل."
                  : "تعذّر التواصل مع خدمة واتساب حاليًا. أعد المحاولة بعد قليل.";
    res.status(statusCode).json({ error: message });
    return;
  }
  logger.error({ error }, operation);
  res.status(500).json({ error: "تعذر إكمال ربط واتساب." });
}
