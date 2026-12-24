/**
 * The device's copy of «اعرض السعر الفلاني أولًا».
 *
 * The store-level preference was state in the screen: it vanished on reload,
 * which is why the card had to say «مؤقتًا». The supplier-level preference is
 * already persisted on the server with the supplier; this file covers the
 * store, and stays local on purpose — it is a reading order, not a fact about
 * the product.
 *
 * Mirrors `remembered-email.ts`: every failure is swallowed, because losing a
 * convenience must never break a card.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  normalizePriceLabelPreferences,
  serializePriceLabelPreferences,
  type PriceLabelPreferences,
} from "./product-review-price-labels.ts";

const STORAGE_KEY = "menaflow:product-review:price-labels:v1";

export async function readPriceLabelPreferences(): Promise<PriceLabelPreferences> {
  try {
    return normalizePriceLabelPreferences(
      await AsyncStorage.getItem(STORAGE_KEY),
    );
  } catch {
    return {};
  }
}

export async function writePriceLabelPreferences(
  preferences: PriceLabelPreferences,
): Promise<void> {
  try {
    await AsyncStorage.setItem(
      STORAGE_KEY,
      serializePriceLabelPreferences(preferences),
    );
  } catch {
    // A preference that cannot be saved is still honoured this session.
  }
}
