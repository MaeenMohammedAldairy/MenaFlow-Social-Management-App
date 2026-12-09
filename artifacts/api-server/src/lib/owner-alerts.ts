/**
 * The owner console's red-banner rules, as a pure function.
 *
 * Kept separate from the route for the same reason the route is separate from
 * the console: this is the part that decides *what a broken deployment looks
 * like*, and it is worth testing without a database, a worker process, or HTTP.
 * The route (`routes/owner.ts` → `/owner/alerts`) only gathers the three facts
 * this needs and hands them over.
 */

export type WorkerHealth = {
  name: string;
  stale: boolean;
  consecutiveErrors: number;
  lastRunStartedAt: string | null;
  lastError: string | null;
};

export type OwnerAlert = {
  code: string;
  severity: "critical" | "warning";
  message: string;
  hint: string;
};

export type OwnerAlertInput = {
  /** True when `SELECT 1` against the application database succeeded. */
  databaseOk: boolean;
  /** True when the core tables exist. Not evaluated when the database is down. */
  schemaPresent: boolean;
  /** Worker snapshots from this process; empty means they never started. */
  workers: WorkerHealth[];
  /**
   * Settled push alerts in the last 24 hours that reached no registered device.
   *
   * `recipient_count = 0` is a legitimate outcome for a single alert, so it is
   * not an error on its own — but a deployment where every alert reaches nobody
   * is delivering nothing while every other signal reads healthy. The count is
   * what turns that silence into a banner.
   */
  pushAlertsWithoutRecipients: number;
  /**
   * Crash occurrences reported by the mobile error boundary in the last 24h
   * (deduplicated per crash signature per day, summed over the window).
   *
   * A crash is never silent in the log — the app always writes one — but
   * production has no log access from the console, and an unauthenticated
   * intake only helps if somebody reads the rows. A burst in one day on this
   * small a deployment always means a real regression in a shipped build.
   */
  clientCrashOccurrences24h: number;
  env: Record<string, string | undefined>;
};

/**
 * Crash occurrences per 24h that earn a banner warning. Five is deliberately
 * low: this app has a small merchant base, and a signature hit five times in
 * a day is a regression, not noise.
 */
export const CLIENT_CRASH_ALERT_THRESHOLD = 5;

const REMOVED_FLAGS = [
  // The automatic WhatsApp message-to-post pipeline was deleted on 2026-11-30.
  // A deployment that still sets the flag believes the feature can be turned
  // on; it cannot, and the flag no longer has any reader.
  "WHATSAPP_MARKETING_WORKER_ENABLED",
] as const;

export function computeOwnerAlerts(input: OwnerAlertInput): OwnerAlert[] {
  const alerts: OwnerAlert[] = [];
  const push = (
    code: string,
    severity: OwnerAlert["severity"],
    message: string,
    hint: string,
  ) => alerts.push({ code, severity, message, hint });

  if (!input.databaseOk) {
    push(
      "database-unreachable",
      "critical",
      "قاعدة البيانات لا تستجيب.",
      "تحقّق من DATABASE_URL وحالة مشروع Supabase قبل أي شيء آخر.",
    );
  } else if (!input.schemaPresent) {
    push(
      "schema-not-migrated",
      "critical",
      "الجداول الأساسية غير موجودة في هذه القاعدة.",
      "طبّق ترحيلات supabase/migrations بالترتيب قبل تشغيل الخدمة.",
    );
  }

  if (
    input.workers.length === 0 &&
    input.env.MENA_API_WORKERS_ENABLED !== "false"
  ) {
    push(
      "workers-not-running",
      "critical",
      "لا يوجد أي عامل مسجّل في هذه العملية.",
      "قد تكون هذه نسخة احتياطية لا تملك قفل الطوابير؛ تحقّق من نسخة العامل وسجلات القفل، أو من حالة المجدول إذا كنت تستخدم worker-tick.",
    );
  }

  for (const worker of input.workers) {
    if (worker.stale) {
      push(
        `worker-stale:${worker.name}`,
        "critical",
        `العامل ${worker.name} متوقف عن الدوران.`,
        `آخر تشغيل: ${worker.lastRunStartedAt ?? "غير معروف"}. راجع سجلات الخادم؛ إن تكرر توقفه فالعامل يحتاج إعادة تشغيل أو إصلاح خطأه.`,
      );
    } else if (worker.consecutiveErrors >= 3) {
      push(
        `worker-failing:${worker.name}`,
        "warning",
        `العامل ${worker.name} فشل ${worker.consecutiveErrors} مرات متتالية.`,
        worker.lastError?.slice(0, 300) ?? "افتح تبويب العمال لرؤية آخر خطأ.",
      );
    }
  }

  if (
    input.env.NODE_ENV === "production" &&
    !input.env.MENA_PUBLIC_MEDIA_BASE_URL?.trim()
  ) {
    push(
      "public-media-base-url-missing",
      "warning",
      "الرابط العام للوسائط غير مضبوط: لا يوجد MENA_PUBLIC_MEDIA_BASE_URL.",
      "بدون هذا العنوان قد تتعذر معاينة الصور الموقّعة أو نشرها إلى Meta في بيئة الإنتاج. عيّن أصل HTTPS العام للخدمة.",
    );
  }

  if (!input.env.EXPO_PUSH_ACCESS_TOKEN?.trim()) {
    push(
      "push-token-missing",
      "warning",
      "إشعارات الدفع معطّلة: لا يوجد EXPO_PUSH_ACCESS_TOKEN.",
      "بدون هذا المفتاح لا يُرسل أي إشعار ولا تُصفّ التنبيهات، فلا يعرف التاجر أن منشوراً فشل أو طلباً وصل. أنشئ المفتاح بنطاق «Send push notifications» فقط.",
    );
  }

  if (input.pushAlertsWithoutRecipients > 0) {
    push(
      "push-no-recipients",
      "warning",
      `تنبيهات وصلت إلى صفر جهاز (${input.pushAlertsWithoutRecipients} في آخر 24 ساعة).`,
      "أُرسلت هذه التنبيهات إلى تجار لا يملكون جهازاً مسجّلاً. تحقّق من أن التطبيق يطلب إذن الإشعارات ويسجّل رمز الجهاز عند تسجيل الدخول، ومن أن الأجهزة لم تُعطَّل بعد DeviceNotRegistered.",
    );
  }

  if (input.clientCrashOccurrences24h >= CLIENT_CRASH_ALERT_THRESHOLD) {
    push(
      "client-crash-reports",
      "warning",
      `التطبيق تعطّل ${input.clientCrashOccurrences24h} مرة لدى التجار في آخر 24 ساعة.`,
      "افتح جدول mena_client_error_reports لرؤية الأكواد MF-… المتكررة والعدد والأصدار الأكثر تضررًا؛ أصلح السبب ثم ادفع تحديثًا للتطبيق.",
    );
  }

  for (const flag of REMOVED_FLAGS) {
    if (input.env[flag] !== undefined) {
      push(
        `removed-config:${flag}`,
        "warning",
        `المتغيّر ${flag} لم يعد له أثر.`,
        "أُزيل مسار التحويل التلقائي لواتساب؛ احذف المتغيّر من بيئة النشر حتى لا يوحي بأن الميزة قابلة للتشغيل.",
      );
    }
  }

  return alerts;
}
