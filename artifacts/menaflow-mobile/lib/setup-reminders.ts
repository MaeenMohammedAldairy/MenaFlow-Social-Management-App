import AsyncStorage from "@react-native-async-storage/async-storage";
import { setupChecklistDismissedKey } from "./setup-flow.ts";

/**
 * Small device-local reminders that connect the end of onboarding with the
 * first dashboard visit. They are deliberately not part of the server
 * onboarding status: they describe "what the user has already been told on
 * this device", not whether setup is complete.
 *
 * The checklist dismissal is keyed per workspace, like the studio cache
 * (`lib/studio-storage-key.ts`). It used to be one global key, so hiding the
 * card on one workspace hid the onboarding guidance on *every* workspace this
 * device signed into — including a different merchant's, since a shared device
 * keeps AsyncStorage across sign-outs. Nothing ever cleared it either: the
 * card is the only way the dashboard tells a merchant what is still owed, so
 * losing it was permanent.
 */
const COMPLETED_KEY = "menaflow:setup-completed";

async function readFlag(key: string): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(key)) === "1";
  } catch {
    return false;
  }
}

async function writeFlag(key: string, value: boolean): Promise<void> {
  try {
    if (value) await AsyncStorage.setItem(key, "1");
    else await AsyncStorage.removeItem(key);
  } catch {
    // Storage is best effort; nothing here blocks the user.
  }
}

export async function markSetupCompleted(): Promise<void> {
  await writeFlag(COMPLETED_KEY, true);
}

/** Returns true only once, so the confirmation banner is not repeated. */
export async function consumeSetupCompleted(): Promise<boolean> {
  const completed = await readFlag(COMPLETED_KEY);
  if (completed) await writeFlag(COMPLETED_KEY, false);
  return completed;
}

export async function isSetupChecklistDismissed(
  workspaceId: string | null | undefined,
): Promise<boolean> {
  return readFlag(setupChecklistDismissedKey(workspaceId));
}

export async function dismissSetupChecklist(
  workspaceId: string | null | undefined,
): Promise<void> {
  await writeFlag(setupChecklistDismissedKey(workspaceId), true);
}
