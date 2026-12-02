import { Platform, Share } from "react-native";

export type ShareDeliveryResult = "shared" | "copied" | "downloaded" | "cancelled";

export async function shareTextContent(
  text: string,
  title?: string,
): Promise<ShareDeliveryResult> {
  if (Platform.OS === "web") {
    const nav = typeof navigator !== "undefined" ? navigator : undefined;
    if (nav && typeof nav.share === "function") {
      try {
        await nav.share({ title, text });
        return "shared";
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          return "cancelled";
        }
      }
    }
    if (nav?.clipboard && typeof nav.clipboard.writeText === "function") {
      await nav.clipboard.writeText(text);
      return "copied";
    }
  }
  const result = await Share.share({
    message: text,
    ...(title ? { title } : {}),
  });
  return result.action === Share.dismissedAction ? "cancelled" : "shared";
}

export async function deliverCsvExport(
  filename: string,
  csvContent: string,
  shareTitle: string,
): Promise<ShareDeliveryResult> {
  if (
    Platform.OS === "web" &&
    typeof document !== "undefined" &&
    typeof Blob !== "undefined" &&
    typeof URL !== "undefined"
  ) {
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return "downloaded";
  }
  const result = await Share.share({
    title: shareTitle,
    message: csvContent,
  });
  return result.action === Share.dismissedAction ? "cancelled" : "shared";
}
