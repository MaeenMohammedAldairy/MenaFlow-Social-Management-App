export type ShareableProduct = {
  name: string;
  sku: string | null;
  price: string | null;
  currency: string | null;
  availability: "unknown" | "in_stock" | "out_of_stock" | "preorder";
  status: "draft" | "active" | "archived";
  description: string;
  inventoryTracked?: boolean;
  stockOnHand?: number;
  stockReserved?: number;
};

export type ExportableOrder = {
  orderNumber: string;
  customerName: string;
  customerPhone: string | null;
  status: string;
  deliveryStatus?: string;
  total: string;
  currency: string;
  createdAt: string;
};

const AVAILABILITY_LABELS: Record<ShareableProduct["availability"], string> = {
  in_stock: "متوفر",
  out_of_stock: "غير متوفر",
  preorder: "طلب مسبق",
  unknown: "غير محدد",
};

const PRODUCT_STATUS_LABELS: Record<ShareableProduct["status"], string> = {
  active: "مفعّل",
  draft: "مسودة",
  archived: "مؤرشف",
};

const ORDER_STATUS_LABELS: Record<string, string> = {
  draft: "مسودة",
  confirmed: "مؤكد",
  preparing: "قيد التجهيز",
  shipped: "تم الشحن",
  completed: "مكتمل",
  cancelled: "ملغى",
};

const DELIVERY_STATUS_LABELS: Record<string, string> = {
  pending: "قيد الانتظار",
  ready: "جاهز للشحن",
  picked_up: "تم الاستلام",
  in_transit: "في الطريق",
  delivered: "تم التسليم",
  failed: "تعذر التسليم",
  returned: "مرتجع",
};

const CURRENCY_LABELS: Record<string, string> = {
  YER: "ريال يمني",
  SAR: "ريال سعودي",
  AED: "درهم إماراتي",
  USD: "دولار أمريكي",
  EUR: "يورو",
  EGP: "جنيه مصري",
  KWD: "دينار كويتي",
  QAR: "ريال قطري",
  BHD: "دينار بحريني",
  OMR: "ريال عماني",
  JOD: "دينار أردني",
  IQD: "دينار عراقي",
  MAD: "درهم مغربي",
  TND: "دينار تونسي",
  DZD: "دينار جزائري",
  LYD: "دينار ليبي",
  LBP: "ليرة لبنانية",
  SYP: "ليرة سورية",
  SDG: "جنيه سوداني",
  MRU: "أوقية موريتانية",
  GBP: "جنيه إسترليني",
};

/**
 * Escapes a single CSV cell per RFC-4180 and neutralizes spreadsheet formula
 * injection (cells starting with =, +, -, @, tab, or CR).
 */
export function escapeCsvCell(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return "";
  let value = String(raw).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (/^[=+\-@\t]/.test(value)) {
    value = `'${value}`;
  }
  if (/[",\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function formatProductShareText(product: ShareableProduct): string {
  const lines: string[] = [];
  const name = product.name.trim() || "منتج";
  lines.push(name);

  if (product.price && product.price.trim()) {
    const code = product.currency?.trim().toUpperCase() ?? "";
    const currencyLabel = code ? (CURRENCY_LABELS[code] ?? code) : "";
    lines.push(
      currencyLabel
        ? `السعر: ${product.price.trim()} ${currencyLabel}`
        : `السعر: ${product.price.trim()}`,
    );
  }

  if (product.availability !== "unknown") {
    lines.push(`التوفر: ${AVAILABILITY_LABELS[product.availability]}`);
  }

  if (product.sku?.trim()) {
    lines.push(`الرمز: ${product.sku.trim()}`);
  }

  const description = product.description.trim();
  if (description) {
    lines.push(
      description.length > 360 ? `${description.slice(0, 357)}…` : description,
    );
  }

  return lines.join("\n");
}

export function buildProductsCsv(products: ShareableProduct[]): string {
  const headers = [
    "الاسم",
    "رمز المنتج",
    "السعر",
    "العملة",
    "الحالة",
    "التوفر",
    "المخزون المتاح",
    "الوصف",
  ];
  const rows = products.map((product) => {
    const availableStock = product.inventoryTracked
      ? Math.max(0, (product.stockOnHand ?? 0) - (product.stockReserved ?? 0))
      : "";
    return [
      product.name,
      product.sku ?? "",
      product.price ?? "",
      product.currency ?? "",
      PRODUCT_STATUS_LABELS[product.status] ?? product.status,
      AVAILABILITY_LABELS[product.availability] ?? product.availability,
      availableStock,
      product.description,
    ]
      .map(escapeCsvCell)
      .join(",");
  });
  return `\uFEFF${[headers.map(escapeCsvCell).join(","), ...rows].join("\n")}`;
}

export function buildOrdersCsv(orders: ExportableOrder[]): string {
  const headers = [
    "رقم الطلب",
    "العميل",
    "الهاتف",
    "الحالة",
    "حالة التوصيل",
    "الإجمالي",
    "العملة",
    "التاريخ",
  ];
  const rows = orders.map((order) =>
    [
      order.orderNumber,
      order.customerName,
      order.customerPhone ?? "",
      ORDER_STATUS_LABELS[order.status] ?? order.status,
      order.deliveryStatus
        ? (DELIVERY_STATUS_LABELS[order.deliveryStatus] ?? order.deliveryStatus)
        : "",
      order.total,
      order.currency,
      order.createdAt,
    ]
      .map(escapeCsvCell)
      .join(","),
  );
  return `\uFEFF${[headers.map(escapeCsvCell).join(","), ...rows].join("\n")}`;
}
