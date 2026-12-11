/** Display the effective plan and the subscription's real status separately. */
export function subscriptionStatusLabel(status: string, planId: string, trialEndsAt: string | null, now = Date.now()): string {
  if (status === "trialing") {
    const end = trialEndsAt ? Date.parse(trialEndsAt) : NaN;
    if (!Number.isFinite(end)) return "فترة تجريبية · موعد الانتهاء غير متاح";
    const days = Math.max(0, Math.ceil((end - now) / 86_400_000));
    return `فترة تجريبية · ${days} يوم متبقٍ`;
  }
  if (status === "canceled") return "الاشتراك ملغى · تُطبق حدود الخطة المعروضة";
  if (status === "past_due") return "الاشتراك متأخر السداد · تُطبق حدود الخطة المعروضة";
  if (planId === "free" || status === "free") return "الخطة المجانية";
  if (status === "active") return "الخطة نشطة";
  return "حالة الاشتراك غير معروفة";
}
