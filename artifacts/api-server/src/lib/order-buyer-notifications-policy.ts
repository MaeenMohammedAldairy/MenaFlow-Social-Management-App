/**
 * Buyer-facing shipping/delivery update copy and terminal-skip rules.
 * Pure and dependency-free so Arabic copy and skip decisions stay unit-tested.
 */

export type BuyerProgressKind = "shipped" | "delivered" | "returned";

export const BUYER_NOTIFY_MAX_ATTEMPTS = 3;

export function shouldNotifyBuyerForOrderEvent(toStatus: string): boolean {
  return toStatus === "shipped";
}

export function shouldNotifyBuyerForDeliveryEvent(
  toStatus: string,
): toStatus is "delivered" | "returned" {
  return toStatus === "delivered" || toStatus === "returned";
}

export function formatBuyerOrderProgressMessage(input: {
  kind: BuyerProgressKind;
  orderNumber: string;
  trackingNumber?: string | null;
  deliveryProvider?: string | null;
}): string {
  const { kind, orderNumber, trackingNumber, deliveryProvider } = input;
  if (kind === "shipped") {
    const lines = [
      `🚚 تم شحن طلبك رقم ${orderNumber} وهو في الطريق إليك.`,
      deliveryProvider ? `شركة التوصيل: ${deliveryProvider}` : null,
      trackingNumber ? `رقم التتبع: ${trackingNumber}` : null,
      "سنتواصل معك عند التسليم. شكراً لثقتك بنا!",
    ];
    return lines.filter((line): line is string => Boolean(line)).join("\n");
  }
  if (kind === "delivered") {
    return `✅ تم تسليم طلبك رقم ${orderNumber} بنجاح. نسعد بخدمتك دائماً! إذا واجهتك أي ملاحظة على المنتج راسلنا هنا.`;
  }
  return `📦 تم تسجيل استلام مرتجع الطلب رقم ${orderNumber}. سيتواصل معك فريقنا لإتمام الإجراءات اللازمة.`;
}
