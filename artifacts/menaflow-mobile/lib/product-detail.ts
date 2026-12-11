/**
 * What a product detail screen shows, decided once.
 *
 * The screen itself renders; every ordering and grouping decision lives here so
 * it can be tested in plain Node, the same reason `lib/catalog-card.ts` exists.
 *
 * The shape follows the question a merchant actually opens a product with:
 * *can this be published, and if not, why?* — so the gate and its notes come
 * before the record, and the record before its history.
 */

/**
 * A field key as the server reports it.
 *
 * Deliberately `string` and not the generated union: the labels below are a
 * lookup that already falls back to the raw key, so a field the server adds
 * later shows up by name instead of failing to compile in a screen that only
 * ever prints it.
 */
export type DetailFieldKey = string;

/**
 * The notes a detail screen adds *beside* the publish gate.
 *
 * The gate itself is not re-derived here: `productPublicationDisabledReason`
 * already answers "can this be published" from the product's status, its
 * verification and its blockers, and it is what the catalog uses to disable
 * selection. A second opinion computed here would sooner or later disagree with
 * it, and the screen would offer a publish the queue then refuses.
 *
 * What is left is what that one sentence cannot say: the omissions that are
 * *not* blocking, and who supplied the data.
 */
export type DetailNotes = {
  /** Worth filling, but publication still works. */
  advisory: string[];
  /**
   * Ready to publish, but a person should look first — e.g. a price a customer
   * supplied rather than the merchant. Advisory, never a gate.
   */
  review: string[];
};

/**
 * Advisory omissions and review flags for one product.
 *
 * `missingFieldMessages` is every empty field and `publicationBlockerMessages`
 * the subset that blocks; subtracting one from the other is what makes
 * "worth completing" mean something, instead of repeating the blockers.
 *
 * `sourceTrust` is folded in because a customer-supplied price can be published
 * and should not be: the catalog has always carried the flag, and a detail
 * screen is the last place to notice it before it goes live.
 */
export function detailNotes(product: {
  publicationBlockerMessages?: readonly string[];
  missingFieldMessages?: readonly string[];
  sourceTrust?: string | null;
}): DetailNotes {
  const blockers = product.publicationBlockerMessages ?? [];
  const advisory = (product.missingFieldMessages ?? []).filter(
    (message) => !blockers.includes(message),
  );
  const review: string[] = [];
  if (product.sourceTrust === "customer") {
    review.push(
      "السعر أو البيانات وصلت من رسالة زبون. راجعها قبل النشر لأنها ليست مصدرك.",
    );
  }
  return { advisory, review };
}

/** One row of the change log, with the field named and the values readable. */
export type ChangeRow = {
  id: string;
  field: string;
  /** The field in Arabic; falls back to the raw key rather than hiding it. */
  label: string;
  before: string;
  after: string;
  /** `before ← after`, safe to render in a right-to-left paragraph. */
  transition: string;
  /** `ai`, `customer`, `merchant`, or whatever the server recorded. */
  source: string;
  sourceLabel: string;
  actorLabel: string;
  at: string;
  /** True when the change has no readable before/after, e.g. a media list. */
  opaque: boolean;
};

const FIELD_LABELS: Readonly<Record<string, string>> = {
  name: "الاسم",
  description: "الوصف",
  price: "السعر",
  currency: "العملة",
  costPrice: "تكلفة الوحدة",
  availability: "التوفر",
  mediaUrls: "الوسائط",
  media: "الوسائط",
  sku: "رقم المنتج / SKU",
  aliases: "الأسماء البديلة",
  inventoryTracked: "تتبّع المخزون",
  stockOnHand: "المخزون",
  lowStockThreshold: "حد التنبيه",
  status: "حالة السجل",
  verifiedAt: "الاعتماد",
};

/** Stored enum values the change log used to print raw (`draft`, `in_stock`). */
const VALUE_LABELS: Readonly<Record<string, Readonly<Record<string, string>>>> =
  {
    status: { draft: "مسودة", active: "مفعّل", archived: "مؤرشف" },
    availability: {
      unknown: "غير محدد",
      in_stock: "متوفر",
      out_of_stock: "غير متوفر",
      preorder: "طلب مسبق",
    },
  };

/** Fields whose values are amounts or counts, shown grouped (`3,500`). */
const NUMERIC_FIELDS = new Set([
  "price",
  "costPrice",
  "stockOnHand",
  "lowStockThreshold",
]);

const MEDIA_FIELDS = new Set(["mediaUrls", "media"]);

function groupedNumber(value: string | number): string | null {
  const text = String(value).trim();
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed)
    ? new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(
        parsed,
      )
    : null;
}

function mediaCount(count: number): string {
  if (count <= 0) return "بلا وسائط";
  if (count === 1) return "وسيط واحد";
  if (count === 2) return "وسيطان";
  return count <= 10 ? `${count} وسائط` : `${count} وسيطًا`;
}

function itemCount(count: number): string {
  return count <= 10 ? `${count} عناصر` : `${count} عنصرًا`;
}

/**
 * "before ← after" that reads correctly in a right-to-left screen.
 *
 * The old row was plain `{before} ← {after}` text. When both values were Latin
 * (`draft`, `in_stock`) the paragraph resolved left-to-right and the arrow
 * pointed at the *old* value, so "draft → active" read as "active → draft";
 * an empty before (`""`) collapsed the left side entirely. A leading RLM fixes
 * the paragraph direction and first-strong isolates (FSI…PDI) keep each value
 * from reordering across the arrow, whatever script it is in.
 */
export function beforeAfterText(before: string, after: string): string {
  return `\u200F\u2068${before}\u2069 ← \u2068${after}\u2069`;
}

const SOURCE_LABELS: Readonly<Record<string, string>> = {
  ai: "الذكاء الاصطناعي",
  extraction: "استخراج آلي",
  customer: "رسالة زبون",
  merchant: "تعديل يدوي",
  manual: "تعديل يدوي",
  order: "تحديث من طلب",
  publication: "تحديث من النشر",
  system: "النظام",
  import: "منشور مستورد",
};

export function auditActorLabel(
  actorId: string | null | undefined,
  context: {
    currentUserId?: string | null;
    productOwnerId?: string | null;
  } = {},
): string {
  if (!actorId) return "غير معروف";
  if (actorId.startsWith("system:") || actorId === "system") return "النظام";
  if (context.currentUserId && actorId === context.currentUserId) return "أنت";
  if (context.productOwnerId && actorId === context.productOwnerId) {
    return "منشئ المنتج";
  }
  return "عضو مساحة العمل";
}

/**
 * A field's value as a merchant reads it.
 *
 * The values are JSON of unknown shape — a price is a string, media is a list.
 * Rendering `[object Object]` or `["a","b"]` puts machine syntax in front of the
 * merchant; an empty value becomes `—` so "cleared" is distinguishable from
 * "nothing happened".
 */
function readableValue(
  field: string,
  value: unknown,
): { text: string; opaque: boolean } {
  if (field === "verifiedAt") {
    return { text: value ? "معتمد" : "غير معتمد", opaque: false };
  }
  if (MEDIA_FIELDS.has(field) && Array.isArray(value)) {
    // Storage ids mean nothing to a merchant; the count is what changed.
    return { text: mediaCount(value.length), opaque: false };
  }
  if (
    value === null ||
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  ) {
    return { text: "—", opaque: false };
  }
  if (typeof value === "string") {
    const label = VALUE_LABELS[field]?.[value];
    if (label) return { text: label, opaque: false };
    if (NUMERIC_FIELDS.has(field)) {
      return { text: groupedNumber(value) ?? value, opaque: false };
    }
    return { text: value, opaque: false };
  }
  if (typeof value === "number") {
    return {
      text: NUMERIC_FIELDS.has(field)
        ? (groupedNumber(value) ?? String(value))
        : String(value),
      opaque: false,
    };
  }
  if (typeof value === "boolean") {
    return { text: value ? "مفعّل" : "متوقف", opaque: false };
  }
  if (Array.isArray(value)) {
    const strings = value.every((item) => typeof item === "string");
    if (strings && value.length <= 3) {
      return { text: value.join("، "), opaque: false };
    }
    // Anything else structured has no honest one-line rendering, so say how
    // big it is rather than print syntax.
    return { text: itemCount(value.length), opaque: true };
  }
  if (typeof value === "object") return { text: "قيمة مركّبة", opaque: true };
  return { text: String(value), opaque: true };
}

/**
 * The change log, newest first.
 *
 * The API returns records already ordered, but the screen groups by field and a
 * caller may pass a page from anywhere, so this sorts rather than trusting it.
 * Timestamps that will not parse sort last instead of throwing — a change log
 * that crashes on one bad row is worse than one row out of order.
 */
export function changeRows(
  changes: ReadonlyArray<{
    id: string;
    field: string;
    beforeValue: unknown;
    afterValue: unknown;
    sourceType?: string | null;
    actorId?: string | null;
    createdAt: string;
  }>,
  context: {
    currentUserId?: string | null;
    productOwnerId?: string | null;
  } = {},
): ChangeRow[] {
  return [...changes]
    .sort((left, right) => {
      const leftAt = Date.parse(left.createdAt) || 0;
      const rightAt = Date.parse(right.createdAt) || 0;
      return rightAt - leftAt;
    })
    .map((change) => {
      const before = readableValue(change.field, change.beforeValue);
      const after = readableValue(change.field, change.afterValue);
      const source = change.sourceType ?? "system";
      return {
        id: change.id,
        field: change.field,
        label: FIELD_LABELS[change.field] ?? change.field,
        before: before.text,
        after: after.text,
        transition: beforeAfterText(before.text, after.text),
        source,
        sourceLabel: SOURCE_LABELS[source] ?? source,
        actorLabel: auditActorLabel(change.actorId, context),
        at: change.createdAt,
        opaque: before.opaque || after.opaque,
      };
    });
}

/** A publication, labelled for the history section. */
export type PublicationRow = {
  id: string;
  channel: string;
  channelLabel: string;
  accountId: string;
  permalink: string | null;
  at: string;
  /** True when the permalink can be opened (http/https only). */
  openable: boolean;
};

const CHANNEL_LABELS: Readonly<Record<string, string>> = {
  facebook: "فيسبوك",
  instagram: "إنستغرام",
  whatsapp: "واتساب",
};

/**
 * Published history, newest first, with unusable permalinks flagged.
 *
 * `openable` exists because a permalink is whatever Meta returned: an empty
 * string, a relative path, or a `javascript:` URL. The screen makes it a real
 * link, so the scheme is checked here rather than at press time.
 */
export function publicationRows(
  history:
    | ReadonlyArray<{
        channel: string;
        accountId: string;
        permalink: string | null;
        createdAt: string;
        completedAt: string | null;
      }>
    | null
    | undefined,
): PublicationRow[] {
  return [...(history ?? [])]
    .map((publication) => {
      const at = publication.completedAt ?? publication.createdAt;
      const permalink = publication.permalink?.trim() || null;
      return {
        id: `${publication.channel}:${publication.accountId}:${at}`,
        channel: publication.channel,
        channelLabel:
          CHANNEL_LABELS[publication.channel] ?? publication.channel,
        accountId: publication.accountId,
        permalink,
        at,
        openable: Boolean(permalink && /^https?:\/\//i.test(permalink)),
      };
    })
    .sort(
      (left, right) => (Date.parse(right.at) || 0) - (Date.parse(left.at) || 0),
    );
}

/** One inventory movement, labelled. */
export type MovementRow = {
  id: string;
  label: string;
  deltaLabel: string;
  reason: string;
  at: string;
  /** `in` / `out` / `none`, so the screen only picks a colour. */
  direction: "in" | "out" | "none";
};

/** Keyed by the `InventoryMovement.type` enum in the contract. */
const MOVEMENT_LABELS: Readonly<Record<string, string>> = {
  opening_balance: "رصيد افتتاحي",
  adjustment: "تعديل يدوي",
  reservation: "حجز لطلب",
  release: "إفراج عن حجز",
  shipment: "شحن",
};

/**
 * Stock movements, newest first.
 *
 * The arithmetically honest sign is the point: `stockDelta` can be 0 while
 * `reservedDelta` is negative, and calling that "in" would tell the merchant
 * stock grew when only a reservation was released.
 */
export function movementRows(
  movements: ReadonlyArray<{
    id: string;
    type: string;
    stockDelta: number;
    reservedDelta: number;
    reason: string;
    createdAt: string;
  }>,
): MovementRow[] {
  return [...movements]
    .sort((left, right) => {
      const leftAt = Date.parse(left.createdAt) || 0;
      const rightAt = Date.parse(right.createdAt) || 0;
      return rightAt - leftAt;
    })
    .map((movement) => {
      const delta = movement.stockDelta;
      const direction = delta > 0 ? "in" : delta < 0 ? "out" : "none";
      const parts: string[] = [];
      if (delta !== 0) parts.push(`${delta > 0 ? "+" : ""}${delta} مخزون`);
      if (movement.reservedDelta !== 0) {
        parts.push(
          `${movement.reservedDelta > 0 ? "+" : ""}${movement.reservedDelta} محجوز`,
        );
      }
      return {
        id: movement.id,
        label: MOVEMENT_LABELS[movement.type] ?? movement.type,
        // A movement that changed only the reservation reads as that, not as
        // "0 مخزون".
        deltaLabel: parts.length ? parts.join(" · ") : "بلا تغيير في الرصيد",
        reason: movement.reason,
        at: movement.createdAt,
        direction,
      };
    });
}

/** The status chip of a product, in the merchant's words. */
export function productStatusLabel(status: string | null | undefined): string {
  switch (status) {
    case "active":
      return "مفعّل";
    case "archived":
      return "مؤرشف";
    case "draft":
      return "مسودة";
    default:
      return "غير محدد";
  }
}

/**
 * Whether a resolved product matches the id the route asked for.
 *
 * A detail screen seeds from the catalog cache, and a stale cache can hand back
 * a product for a different id than the URL after a workspace switch. Painting
 * it would show the wrong product under the right title, so the caller falls
 * back to the fetched one instead.
 */
export function matchesProductId(
  product: { id: string } | null | undefined,
  productId: string,
): boolean {
  return Boolean(product && product.id === productId);
}
