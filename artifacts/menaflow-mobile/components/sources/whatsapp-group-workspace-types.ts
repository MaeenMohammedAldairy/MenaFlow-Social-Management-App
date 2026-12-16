import { Platform } from "react-native";
import * as Haptics from "expo-haptics";
import type { WhatsAppMessage } from "@workspace/api-client-react";
import { formatArabicNumber } from "@/lib/formatting";
import type { LinkAutomationMode } from "@/lib/whatsapp-link-review-copy";

export type GroupMessagesFilter =
  | "all"
  | "actionable"
  | "media"
  | "image"
  | "video"
  | "album"
  | "text"
  | "processing"
  | "processed"
  | "issues"
  | "offers"
  | "unlinked"
  | "text_only"
  | "extracted"
  | "unanalyzed"
  | "failed"
  | "paused"
  | "waiting";

export type MessageRange = {
  from?: string;
  until?: string;
  senderId?: string;
  additionalFilters?: string;
};

export type HistoryImport = {
  days: 1 | 3 | 7 | 30;
  limit: number;
  media: boolean;
  automation: boolean;
};

export type WorkspaceViewMode =
  GroupMessagesFilter | "links_pending" | "links_accepted" | "links_dismissed";

export type GroupMessagesSenderFilter = "all" | "merchant" | "customer";

export type GroupMessagesInlineNotice = {
  id?: number;
  tone: "info" | "success" | "warning" | "error";
  message: string;
  actionLabel?: string;
  onAction?: () => void;
};

export type SwitchableWhatsAppGroup = {
  groupId?: string;
  groupJid: string;
  groupName: string;
  savedMessageCount: number;
  actionableMessageCount: number;
  status: string;
  linkAutomation?: LinkAutomationMode;
  productAutoExtract?: boolean;
  importedCount?: number;
  startedAt?: string | null;
};

export type LinkReviewTabStatus = "pending" | "accepted" | "dismissed";

export type UndoState =
  | {
      kind: "link";
      message: string;
      pairs: Array<{ firstMessageId: string; secondMessageId: string }>;
      acceptedAtMs: number;
    }
  | {
      kind: "member";
      destination?: string;
      bundleId: string;
      messageIds: string[];
      acceptedAtMs: number;
    };

export function isLinkReviewView(
  mode: WorkspaceViewMode,
): mode is `links_${LinkReviewTabStatus}` {
  return (
    mode === "links_pending" ||
    mode === "links_accepted" ||
    mode === "links_dismissed"
  );
}

export function linkStatusForView(
  mode: WorkspaceViewMode,
): LinkReviewTabStatus {
  if (mode === "links_accepted") return "accepted";
  if (mode === "links_dismissed") return "dismissed";
  return "pending";
}

export function newMessagesLabel(count: number): string {
  if (count === 1) return "عرض رسالة جديدة";
  if (count === 2) return "عرض رسالتين جديدتين";
  return `عرض ${formatArabicNumber(count)} ${count % 100 >= 3 && count % 100 <= 10 ? "رسائل جديدة" : "رسالة جديدة"}`;
}

export function haptic(kind: "light" | "success" | "warning" = "light"): void {
  if (Platform.OS === "web") return;
  if (kind === "success") {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  } else if (kind === "warning") {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  } else {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }
}

export interface WhatsAppGroupWorkspaceModalProps {
  syncPolicy?: {
    syncMessagesEnabled?: boolean;
    syncImagesEnabled?: boolean;
    syncVideosEnabled?: boolean;
  };
  visible: boolean;
  instanceName?: string | null;
  groupJid: string | null;
  groupName: string;
  availableGroups?: SwitchableWhatsAppGroup[];
  onSelectGroup?: (group: SwitchableWhatsAppGroup) => void;
  onSelectAllGroups?: () => void;
  viewMode: WorkspaceViewMode;
  messageMode?: GroupMessagesFilter;
  onViewModeChange: (mode: WorkspaceViewMode) => void;
  messages: WhatsAppMessage[];
  hitCount: number;
  newCount: number;
  restoreOffset: number;
  onOffset: (offset: number) => void;
  onLatest: () => void;
  range: MessageRange;
  onRangeChange: (range: MessageRange) => void;
  onImport?: (archive: HistoryImport) => void;
  onCancelSync: () => void;
  loading: boolean;
  loadingMore?: boolean;
  refreshing?: boolean;
  syncRunning?: boolean;
  error?: string | null;
  total: number;
  allTotal?: number;
  actionableTotal?: number;
  issuesTotal?: number;
  pendingLinkReviewCount?: number;
  page: number;
  hasMore: boolean;
  search: string;
  onSearchChange: (value: string) => void;
  senderFilter: GroupMessagesSenderFilter;
  onSenderFilterChange: (value: GroupMessagesSenderFilter) => void;
  notice?: GroupMessagesInlineNotice | null;
  onDismissNotice?: () => void;
  onClose: () => void;
  onRefresh: () => void;
  onShowQuota?: () => Promise<void>;
  onResync?: () => void;
  onLoadMore: () => void;
  convertingMessageIds: Record<string, boolean>;
  batchConverting?: boolean;
  associationDecisionPending: string | null;
  onAddToProductReview: (messageId: string) => void;
  onBatchAddToProductReview?: (messageIds: string[]) => Promise<void> | void;
  onOpenLinkedProducts?: (messageId: string) => void;
  onUndoAssociation: (
    firstMessageId: string,
    secondMessageId: string,
  ) => Promise<void> | void;
  onUndoAssociationPairs?: (
    pairs: ReadonlyArray<{ firstMessageId: string; secondMessageId: string }>,
    actionKey: string,
  ) => Promise<void> | void;
  onWorkflowMutated: (options?: {
    reloadMessages?: boolean;
    changedIds?: string[];
    includeSenders?: boolean;
    includeSyncStatus?: boolean;
    includeProducts?: boolean;
    notice?: GroupMessagesInlineNotice;
  }) => Promise<void> | void;
}
