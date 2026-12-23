import { productAvailabilityLabel } from "./product-comparison.ts";

export type ShareableProduct = {
  name: string;
  sku: string | null;
  price: string | null;
  currency: string | null;
  availability: "unknown" | "in_stock" | "out_of_stock" | "preorder";
  status: "draft" | "active" | "archived";
  description: string;
  /**
   * The text a post of this product will carry, composed by the server. The
   * share action sends this exact text; it used to write its own — with its own
   * price format, its own currency table and a description cut off at 360
   * characters without saying so — so a shared card and a published post said
   * different things about the same product.
   */
  publicationText: string;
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
  deliveryFee?: string;
  collectionStatus?: string;
  collectedAmount?: string;
  total: string;
  currency: string;
  createdAt: string;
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

const COLLECTION_STATUS_LABELS: Record<string, string> = {
  not_collected: "غير محصّل",
  collected: "تم التحصيل",
  remitted: "تم التوريد",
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

/**
 * Escapes a single CSV cell per RFC-4180 and neutralizes spreadsheet formula
 * injection (cells starting with =, +, -, @, tab, or CR).
 */
export function escapeCsvCell(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return "";
  let value = String(raw).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (/^(?:[\t\n]|\s*[=+\-@])/.test(value)) {
    value = `'${value}`;
  }
  if (/[",\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** The text to share: the server's published text for the product, unchanged. */
export function formatProductShareText(product: ShareableProduct): string {
  return product.publicationText;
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
      productAvailabilityLabel(product.availability),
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
    "إجمالي المنتجات",
    "العملة",
    "التاريخ",
    "رسوم التوصيل",
    "حالة التحصيل",
    "المبلغ المحصّل",
  ];
  return `\uFEFF${[headers.map(escapeCsvCell).join(","), ...orders.map(orderCsvRow)].join("\n")}`;
}

function orderCsvRow(order: ExportableOrder) {
  return [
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
    order.deliveryFee,
    order.collectionStatus
      ? (COLLECTION_STATUS_LABELS[order.collectionStatus] ??
        order.collectionStatus)
      : "",
    order.collectedAmount,
  ]
    .map(escapeCsvCell)
    .join(",");
}

// Retain CSV lines, not every page's order items and event histories.
export async function collectOrdersCsv(
  load: (cursor?: string) => Promise<{
    orders: (ExportableOrder & { id: string })[];
    nextCursor: string | null;
  }>,
  signal: AbortSignal,
  progress: (count: number) => void,
) {
  const lines = [buildOrdersCsv([])];
  const seen = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  while (!signal.aborted) {
    const page = await load(cursor);
    if (signal.aborted) break;
    for (const order of page.orders) {
      if (seen.has(order.id)) continue;
      if (seen.size >= 5000) throw new Error("ORDER_EXPORT_LIMIT");
      seen.add(order.id);
      lines.push(orderCsvRow(order));
    }
    progress(seen.size);
    if (!page.nextCursor) return { csv: lines.join("\n"), count: seen.size };
    if (cursors.has(page.nextCursor) || !page.orders.length)
      throw new Error("ORDER_EXPORT_CURSOR");
    if (cursors.size >= 199) throw new Error("ORDER_EXPORT_LIMIT");
    cursor = page.nextCursor;
    cursors.add(cursor);
  }
  return null;
}
