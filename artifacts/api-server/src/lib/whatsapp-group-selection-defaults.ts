/**
 * whatsapp-group-selection-defaults.ts
 *
 * What a group is opted into when saved without an explicit answer.
 *
 * The policy is **manual first**: selecting a group for product work does not
 * by itself spend AI credit on every message it carries. That is what
 * `docs/HOW_IT_WORKS.md` states («الافتراضي **يدوي** منذ الترحيل
 * `20261128010000`», «يدوي أولاً»), what the API description promises («omit to
 * retain existing settings»), what the app shows (every selected group reads
 * «يدوي — تختار الرسائل التي تريد تحليلها»), and what the live data actually
 * contains: 0 of 31 selected groups across four workspaces have auto-extraction
 * on, while 1,399 extraction jobs were completed by hand.
 *
 * The save path was the one place that disagreed. When a client omitted
 * `productAutoExtractGroupJids` — an older build, a script, any caller that does
 * not know about the option — the code fell back to `true`, so *every* newly
 * selected group silently started scheduling automatic extraction. A merchant
 * who ticked a group to read its messages would find AI credit spent instead.
 *
 * So the default lives here, named and tested once, and both the fallback for a
 * new group and the preserved value of an existing one read from it. Turning
 * automation on stays a deliberate per-group act, which is the only version of
 * this that cannot spend money nobody asked for.
 *
 * Pure: no imports, no database.
 */

/**
 * Manual first. Changing this spends money on every message of every group a
 * merchant selects, so it is set only against the product decision recorded in
 * `docs/HOW_IT_WORKS.md` and migration `20261128010000`.
 */
export const PRODUCT_AUTO_EXTRACT_DEFAULT = false;

/**
 * The automatic-extraction flag to store for one group.
 *
 * - An explicit list is a complete statement of intent: it is what the app just
 *   showed the merchant, so a JID outside it is off even when it was on before.
 * - Without a list the stored value is kept, which is what «omit to retain
 *   existing settings» means.
 * - A group with no stored value at all is new, and a new group gets the
 *   documented default — not an inference from the fact that it was selected.
 */
export function resolveProductAutoExtractForSelection(input: {
  groupJid: string;
  /** The value already stored for this group, when it has one. */
  savedValue?: boolean | null;
  /** The client's explicit list, or `null` when it omitted the field. */
  explicitJids: ReadonlySet<string> | null;
}): boolean {
  if (input.explicitJids) return input.explicitJids.has(input.groupJid);
  return input.savedValue ?? PRODUCT_AUTO_EXTRACT_DEFAULT;
}
