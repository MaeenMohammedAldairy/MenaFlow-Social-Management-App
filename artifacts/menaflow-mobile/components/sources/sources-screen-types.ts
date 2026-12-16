import { Platform } from "react-native";
import type { SourceKey, WhatsAppSyncSettingKey } from "@/components/sources";

// OAuth return URL — web uses current origin, mobile uses custom scheme.
export const metaReturnUrl =
  Platform.OS === "web" && typeof window !== "undefined"
    ? `${window.location.origin}/oauth/meta`
    : "menaflow-mobile://oauth/meta";

export function isSourceKey(value: string): value is SourceKey {
  return value === "facebook" || value === "instagram" || value === "whatsapp";
}

export type WhatsAppSyncSettings = Record<WhatsAppSyncSettingKey, boolean>;

export type LocalWhatsAppSyncState = {
  autoSyncEnabled: boolean;
  syncMessagesEnabled: boolean;
  syncImagesEnabled: boolean;
  syncVideosEnabled: boolean;
  groups: Array<{
    groupJid: string;
    groupName: string;
    status: string;
    savedMessageCount: number;
    importedCount: number;
    skippedCount: number;
    failedCount: number;
    lastSyncedAt?: string | null;
    lastError?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
  }>;
};

export type DisconnectDialogState = {
  platform: "facebook" | "instagram" | "whatsapp";
  accountName: string;
  status: "confirm" | "pending" | "success" | "error";
  message?: string;
};
