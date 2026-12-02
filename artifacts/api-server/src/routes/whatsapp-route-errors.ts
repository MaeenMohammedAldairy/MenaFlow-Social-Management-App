import type { Response } from "express";
import { EvolutionApiError } from "../lib/whatsapp-evolution";
import { logger } from "../lib/logger.ts";

export function evolutionErrorResponse(
  res: Response,
  error: unknown,
  operation: string,
): void {
  if (error instanceof EvolutionApiError) {
    if (error.statusCode >= 500) {
      logger.error(`${operation}: ${error.message}`);
    }
    const message =
      error.message === "WHATSAPP_CONNECTED_DURING_CODE_REFRESH"
        ? "تم تأكيد اتصال واتساب أثناء طلب رمز جديد. حدّث حالة الاتصال قبل إعادة المحاولة."
        : error.statusCode === 503
          ? "خدمة ربط واتساب غير متاحة حاليًا. تواصل مع الدعم الفني أو حاول لاحقًا."
          : error.statusCode === 404
            ? "لم تعد جلسة واتساب نشطة. ابدأ الربط من جديد."
            : error.statusCode === 409
              ? "حساب واتساب غير متصل حاليًا. أعد ربطه ثم حاول مجددًا."
              : error.statusCode === 422
                ? "تعذّر إصدار رمز الربط النصي. تحقق من رقم الهاتف وحالة اتصال واتساب ثم حاول مجددًا."
                : error.statusCode === 504
                  ? "استغرق تحميل بيانات واتساب وقتًا أطول من المتوقع. أعد المحاولة بعد قليل."
                  : "تعذّر التواصل مع خدمة واتساب حاليًا. أعد المحاولة بعد قليل.";
    res.status(error.statusCode).json({ error: message });
    return;
  }
  logger.error({ error }, operation);
  res.status(500).json({ error: "تعذر إكمال ربط واتساب." });
}
