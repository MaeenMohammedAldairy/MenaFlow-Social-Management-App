/**
 * Which price labels earn an «اعرض «شمال» أولًا» link, and how the choice is
 * remembered.
 *
 * The heuristic used to live inline in the card as a bare regex — unreadable,
 * untested, and narrow enough to hide legitimate labels («كرتونة»، «نصف كيلو»)
 * while keeping the ones the first market happened to use. Naming the list
 * here makes it reviewable, and the link only reorders options on screen, so
 * being generous costs nothing but a longer box.
 *
 * The storage half is pure too: `normalize`/`serialize` are the only place that
 * touches the JSON, so a corrupted key can never crash a card.
 */
export const PRICE_LABEL_MAX_LENGTH = 40;
const MAX_PREFERENCES = 50;
const MAX_SCOPE_LENGTH = 100;

/** Named groups, so a new market is one line instead of one more `|`. */
export const PRICE_LABEL_PREFERENCE_HINTS: ReadonlyArray<RegExp> = [
  /* Directional splits of the same product in the same shop. */
  /شمال|جنوب|شرق|غرب/,
  /* Batches and vintages. */
  /قديم|جديد/,
  /* Origin, which changes the price far more than the label suggests. */
  /سعودي|مصري|إماراتي|كويتي|قطري|بحريني|عماني|يمني|سوداني|أردني|عراقي|مستورد|محلي/,
  /* Trade level: wholesale vs retail. */
  /جمل[ةه]|قطاعي|تجزئ[ةه]/,
  /* Packaging and portion, the everyday way a merchant writes two prices. */
  /علبة|كرتون|كرتونة|دستة|درزن|نصف|ربع|كيلو|كبير|صغير|وسط/,
];

export function isPreferenceWorthyPriceLabel(
  label: string | null | undefined,
): boolean {
  const trimmed = (label ?? "").trim();
  if (!trimmed || trimmed.length > PRICE_LABEL_MAX_LENGTH) return false;
  return PRICE_LABEL_PREFERENCE_HINTS.some((pattern) => pattern.test(trimmed));
}

export type PriceLabelPreferences = Record<string, string>;

/** Reads whatever is on disk without trusting it. */
export function normalizePriceLabelPreferences(
  raw: string | null | undefined,
): PriceLabelPreferences {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: PriceLabelPreferences = {};
  let kept = 0;
  for (const [scope, value] of Object.entries(
    parsed as Record<string, unknown>,
  )) {
    if (kept >= MAX_PREFERENCES) break;
    if (!scope.trim() || scope.length > MAX_SCOPE_LENGTH) continue;
    if (typeof value !== "string") continue;
    const label = value.trim();
    if (!label || label.length > PRICE_LABEL_MAX_LENGTH) continue;
    out[scope] = label;
    kept += 1;
  }
  return out;
}

export function serializePriceLabelPreferences(
  preferences: PriceLabelPreferences,
): string {
  const entries = Object.entries(preferences)
    .map(([scope, label]) => [scope.trim(), label.trim()] as const)
    .filter(
      ([scope, label]) =>
        scope && label && label.length <= PRICE_LABEL_MAX_LENGTH,
    )
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, MAX_PREFERENCES);
  return JSON.stringify(Object.fromEntries(entries));
}

/** The map after «اعرض هذا أولًا» / «إلغاء» for one scope. */
export function setPriceLabelPreference(
  preferences: PriceLabelPreferences,
  scope: string,
  label: string,
): PriceLabelPreferences {
  const next = { ...preferences };
  const trimmedScope = scope.trim();
  const trimmedLabel = label.trim();
  if (
    !trimmedScope ||
    !trimmedLabel ||
    trimmedLabel.length > PRICE_LABEL_MAX_LENGTH
  ) {
    delete next[trimmedScope];
    return next;
  }
  next[trimmedScope] = trimmedLabel;
  return next;
}
