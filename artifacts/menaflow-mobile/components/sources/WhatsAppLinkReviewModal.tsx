import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  decideWhatsAppContentAssociation,
  decideWhatsAppContentAssociationsBatch,
  getListWhatsAppLinkReviewsQueryKey,
  getGetWhatsAppSyncStatusQueryKey,
  listWhatsAppGroupSenders,
  listWhatsAppLinkReviews,
  undoWhatsAppContentAssociation,
  updateWhatsAppBundleMembers,
  updateWhatsAppGroupLinkAutomation,
  updateWhatsAppSenderPolicy,
  type WhatsAppContentAssociationInput,
  type WhatsAppGroupSender,
  type WhatsAppLinkReviewItem,
  type WhatsAppSyncStatusEntry,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { EmptyState, StatusPill } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { mediaUrlForApp } from "@/lib/content-utils.ts";
import { formatArabicNumber, formatArabicRelativeTime } from "@/lib/formatting.ts";
import { formatUserErrorMessage } from "@/lib/user-error-message.ts";
import {
  absoluteLinkReviewMediaUrl,
  buildCheckedPhotoDecisions,
  formatSenderIdentity,
  isUndoWindowOpen,
  linkAutomationDescriptionAr,
  linkAutomationLabelAr,
  linkEvidenceChips,
  senderRoleLabelAr,
  senderTrustLabelAr,
  undoSecondsRemaining,
  LINK_REVIEW_BATCH_LIMIT,
  LINK_REVIEW_UNDO_WINDOW_MS,
  type LinkAutomationMode,
  type SenderRole,
  type SenderTrust,
} from "@/lib/whatsapp-link-review-copy.ts";

type ReviewStatus = "pending" | "accepted" | "dismissed";

type UndoState = {
  pairs: Array<{ firstMessageId: string; secondMessageId: string }>;
  acceptedAtMs: number;
};

type Props = {
  visible: boolean;
  onClose: () => void;
  groups: readonly WhatsAppSyncStatusEntry[];
  /** Deep link from a `waiting_association` extraction job. */
  initialGroupId?: string | null;
  onOpenGroupMessages?: (groupJid: string, groupName: string) => void;
  onChanged?: () => void;
};

function haptic() {
  if (Platform.OS !== "web") void Haptics.selectionAsync().catch(() => {});
}

export function WhatsAppLinkReviewModal({
  visible,
  onClose,
  groups,
  initialGroupId = null,
  onOpenGroupMessages,
  onChanged,
}: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();

  const [view, setView] = useState<"reviews" | "senders">("reviews");
  const [status, setStatus] = useState<ReviewStatus>("pending");
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const [items, setItems] = useState<WhatsAppLinkReviewItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [summary, setSummary] = useState({ pendingCount: 0, autoLinksUndoneWithin24h: 0 });
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [uncheckedPhotos, setUncheckedPhotos] = useState<Record<string, Set<string>>>({});
  const [busy, setBusy] = useState(false);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [undoState, setUndoState] = useState<UndoState | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [senders, setSenders] = useState<WhatsAppGroupSender[]>([]);
  const [sendersLoading, setSendersLoading] = useState(false);
  const [senderBusyKey, setSenderBusyKey] = useState<string | null>(null);
  const [automationBusy, setAutomationBusy] = useState(false);

  const requestIdRef = useRef(0);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const selectedGroup = useMemo(
    () => groups.find((group) => group.groupId === groupFilter) ?? null,
    [groups, groupFilter],
  );
  const selectedInstanceName = useMemo(
    () =>
      groupFilter
        ? items.find((item) => item.groupId === groupFilter)?.instanceName ?? undefined
        : undefined,
    [items, groupFilter],
  );

  useEffect(() => {
    if (!visible) return;
    setView("reviews");
    setStatus("pending");
    setGroupFilter(initialGroupId);
    setSelectedIds(new Set());
    setUncheckedPhotos({});
  }, [visible, initialGroupId]);

  const load = useCallback(
    async (options: { cursor?: string; append?: boolean; silent?: boolean } = {}) => {
      const requestId = ++requestIdRef.current;
      if (options.append) setLoadingMore(true);
      else if (!options.silent) setLoading(true);
      setError("");
      try {
        const page = await listWhatsAppLinkReviews({
          status,
          limit: 25,
          ...(groupFilter ? { groupId: groupFilter } : {}),
          ...(options.cursor ? { cursor: options.cursor } : {}),
        });
        if (requestId !== requestIdRef.current) return;
        setItems((current) => (options.append ? [...current, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
        setSummary(page.summary);
      } catch (err) {
        if (requestId !== requestIdRef.current) return;
        setError(formatUserErrorMessage(err, "تعذّر تحميل قائمة مراجعة الربط."));
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [status, groupFilter],
  );

  useEffect(() => {
    if (!visible) return;
    setSelectedIds(new Set());
    void load();
  }, [visible, load]);

  const notifyChanged = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: getListWhatsAppLinkReviewsQueryKey() });
    void queryClient.invalidateQueries({ queryKey: getGetWhatsAppSyncStatusQueryKey() });
    onChanged?.();
  }, [queryClient, onChanged]);

  // 5-second undo countdown (Finding 14). Expiry clears only the banner; the
  // accepted decision stays saved and can still be undone from the accepted tab.
  useEffect(() => {
    if (!undoState) return;
    setNowMs(Date.now());
    const interval = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (!isUndoWindowOpen(undoState.acceptedAtMs, now)) {
        clearInterval(interval);
        setUndoState(null);
      }
    }, 250);
    return () => clearInterval(interval);
  }, [undoState]);

  useEffect(
    () => () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    },
    [],
  );

  const toggleExcludedPhoto = (itemId: string, messageId: string) => {
    haptic();
    setUncheckedPhotos((current) => {
      const nextSet = new Set(current[itemId] ?? []);
      if (nextSet.has(messageId)) nextSet.delete(messageId);
      else nextSet.add(messageId);
      return { ...current, [itemId]: nextSet };
    });
  };

  const toggleSelected = (itemId: string) => {
    haptic();
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const armUndo = (pairs: UndoState["pairs"]) => {
    if (pairs.length === 0) return;
    setUndoState({ pairs, acceptedAtMs: Date.now() });
  };

  const applyDecisions = async (
    targetItems: WhatsAppLinkReviewItem[],
    decision: "accepted" | "dismissed" | "rejected",
    singleItemId?: string,
  ) => {
    if (busy) return;
    setBusy(true);
    if (singleItemId) setBusyItemId(singleItemId);
    setNotice("");
    setError("");
    try {
      const acceptedPairs: UndoState["pairs"] = [];
      const excludedByItemId = new Map<string, Set<string>>();
      const excludedByBundleId = new Map<string, Set<string>>();

      if (decision === "accepted" && targetItems.length === 1) {
        const item = targetItems[0]!;
        const excluded = uncheckedPhotos[item.id] ?? new Set<string>();
        const decisions = buildCheckedPhotoDecisions({
          sourceMessageId: item.sourceMessage.id,
          candidateMessageIds: item.candidateMessageIds,
          excludedMessageIds: excluded,
          decision: "accepted",
        });
        if (decisions.length === 0) {
          setNotice("أزلت جميع الصور من التحديد — أبقِ صورة واحدة على الأقل للربط أو اختر إخفاء.");
          return;
        }
        const first = decisions[0]!;
        const result = await decideWhatsAppContentAssociation(first);
        acceptedPairs.push(first);
        if (result.contentBundleId && excluded.size > 0) {
          excludedByBundleId.set(result.contentBundleId, new Set(excluded));
        }
        if (decisions.length > 1) {
          const rest = await decideWhatsAppContentAssociationsBatch({ decisions: decisions.slice(1) });
          decisions.slice(1).forEach((pair, idx) => {
            if (rest.results[idx]?.ok) acceptedPairs.push(pair);
          });
        }
      } else {
        const allDecisions: WhatsAppContentAssociationInput[] = [];
        for (const item of targetItems) {
          const excluded = decision === "accepted" ? (uncheckedPhotos[item.id] ?? new Set<string>()) : new Set<string>();
          if (decision === "accepted" && excluded.size > 0) {
            excludedByItemId.set(item.id, new Set(excluded));
          }
          const itemDecisions =
            decision === "accepted"
              ? buildCheckedPhotoDecisions({
                  sourceMessageId: item.sourceMessage.id,
                  candidateMessageIds: item.candidateMessageIds,
                  excludedMessageIds: excluded,
                  decision,
                })
              : [
                  {
                    firstMessageId: item.sourceMessage.id,
                    secondMessageId: item.candidateMessageIds[0] ?? item.candidateMessage?.id ?? "",
                    decision,
                  },
                ].filter((pair) => Boolean(pair.secondMessageId));
          allDecisions.push(...itemDecisions);
        }
        if (allDecisions.length === 0) {
          setNotice("لا توجد صور محددة للربط في العناصر المختارة.");
          return;
        }
        for (let offset = 0; offset < allDecisions.length; offset += LINK_REVIEW_BATCH_LIMIT) {
          const chunk = allDecisions.slice(offset, offset + LINK_REVIEW_BATCH_LIMIT);
          const result = await decideWhatsAppContentAssociationsBatch({ decisions: chunk });
          const failedCount = result.results.filter((entry) => !entry.ok).length;
          chunk.forEach((pair, idx) => {
            const entry = result.results[idx];
            if (entry?.ok && decision === "accepted") {
              acceptedPairs.push(pair);
              if (entry.contentBundleId) {
                // Remember bundle for any unchecked sibling photos.
                for (const item of targetItems) {
                  if (item.sourceMessage.id !== pair.firstMessageId) continue;
                  const excluded = excludedByItemId.get(item.id);
                  if (!excluded) continue;
                  excludedByBundleId.set(
                    entry.contentBundleId,
                    new Set([...(excludedByBundleId.get(entry.contentBundleId) ?? []), ...excluded]),
                  );
                }
              }
            }
          });
          if (failedCount > 0) {
            setNotice(`طُبّق ${formatArabicNumber(result.applied)} قرارًا، وتعذّر ${formatArabicNumber(failedCount)} بسبب تعارض محفوظ مسبقًا.`);
          }
        }
      }

      // Detach photos the merchant unchecked before accepting (A7 overrides).
      // Accepting one album photo expands to confirmed siblings on the server,
      // so unchecked siblings need an explicit exclusion override.
      let detachFailed = false;
      for (const [bundleId, messageIds] of excludedByBundleId) {
        if (messageIds.size === 0) continue;
        try {
          await updateWhatsAppBundleMembers(bundleId, {
            updates: [...messageIds].map((messageId) => ({ messageId, included: false })),
          });
        } catch (err) {
          // A photo that never joined the component needs no override; any other
          // failure must be visible rather than silently leaving it attached.
          const code =
            err && typeof err === "object" && "code" in err
              ? String((err as { code?: unknown }).code ?? "")
              : "";
          if (code !== "MESSAGE_NOT_IN_BUNDLE") detachFailed = true;
        }
      }

      if (decision === "accepted") armUndo(acceptedPairs);
      setSelectedIds(new Set());
      if (detachFailed) {
        setNotice("تم الربط، لكن تعذّر استبعاد بعض الصور غير المحددة — يمكنك فصل الربط من تبويب «مقبولة».");
      } else if (!notice && decision !== "accepted") {
        setNotice(decision === "dismissed" ? "تم إخفاء الاقتراح ولن يُقترح تلقائيًا مجددًا." : "تم تسجيل الاستبعاد النهائي.");
      }
      notifyChanged();
      await load({ silent: true });
    } catch (err) {
      setError(formatUserErrorMessage(err, "تعذّر حفظ قرار الربط."));
    } finally {
      setBusy(false);
      setBusyItemId(null);
    }
  };

  const handleUndo = async (pairs: UndoState["pairs"], clearBanner: boolean) => {
    if (busy || pairs.length === 0) return;
    setBusy(true);
    setError("");
    try {
      for (const pair of pairs.slice(0, LINK_REVIEW_BATCH_LIMIT)) {
        await undoWhatsAppContentAssociation({
          firstMessageId: pair.firstMessageId,
          secondMessageId: pair.secondMessageId,
        });
      }
      if (clearBanner) setUndoState(null);
      setNotice("تم التراجع عن الربط.");
      notifyChanged();
      await load({ silent: true });
    } catch (err) {
      setError(formatUserErrorMessage(err, "تعذّر التراجع عن الربط."));
    } finally {
      setBusy(false);
    }
  };

  const changeLinkAutomation = async (mode: LinkAutomationMode) => {
    if (!selectedGroup || automationBusy) return;
    setAutomationBusy(true);
    setError("");
    try {
      await updateWhatsAppGroupLinkAutomation(selectedGroup.groupId, {
        linkAutomation: mode,
        ...(selectedInstanceName ? { instanceName: selectedInstanceName } : {}),
      });
      notifyChanged();
      setNotice(`تم ضبط المجموعة على: ${linkAutomationLabelAr(mode)}.`);
    } catch (err) {
      setError(formatUserErrorMessage(err, "تعذّر تحديث وضع الربط للمجموعة."));
    } finally {
      setAutomationBusy(false);
    }
  };

  const openSenders = async () => {
    if (!selectedGroup) {
      setNotice("اختر مجموعة أولاً لإدارة صلاحيات المُرسلين فيها.");
      return;
    }
    setView("senders");
    setSendersLoading(true);
    setError("");
    try {
      const result = await listWhatsAppGroupSenders({
        groupId: selectedGroup.groupId,
        ...(selectedInstanceName ? { instanceName: selectedInstanceName } : {}),
      });
      setSenders(result.senders);
    } catch (err) {
      setError(formatUserErrorMessage(err, "تعذّر تحميل مُرسلي المجموعة."));
    } finally {
      setSendersLoading(false);
    }
  };

  const changeSenderPolicy = async (
    sender: WhatsAppGroupSender,
    patch: { role?: SenderRole; trust?: SenderTrust },
  ) => {
    if (!selectedGroup || senderBusyKey) return;
    setSenderBusyKey(sender.senderKey);
    setError("");
    try {
      const result = await updateWhatsAppSenderPolicy({
        groupId: selectedGroup.groupId,
        senderId: sender.senderKey,
        ...(selectedInstanceName ? { instanceName: selectedInstanceName } : {}),
        ...patch,
      });
      setSenders((current) =>
        current.map((entry) => (entry.senderKey === sender.senderKey ? result.sender : entry)),
      );
      notifyChanged();
    } catch (err) {
      setError(formatUserErrorMessage(err, "تعذّر تحديث صلاحية المُرسل."));
    } finally {
      setSenderBusyKey(null);
    }
  };

  const selectedItems = useMemo(
    () => items.filter((item) => selectedIds.has(item.id)),
    [items, selectedIds],
  );
  const undoOpen = undoState ? isUndoWindowOpen(undoState.acceptedAtMs, nowMs) : false;
  const undoSeconds = undoState ? undoSecondsRemaining(undoState.acceptedAtMs, nowMs) : 0;

  const renderMediaStrip = (item: WhatsAppLinkReviewItem) => {
    const media = item.candidateMessage?.media ?? [];
    const excluded = uncheckedPhotos[item.id] ?? new Set<string>();
    if (media.length === 0 && !item.candidateMessage?.text) {
      return (
        <Text style={[styles.mutedText, { color: colors.mutedForeground }]}>
          معاينة الرسالة المرشحة غير متاحة (قد تكون خارج نطاق الاحتفاظ).
        </Text>
      );
    }
    return (
      <View style={styles.candidateBlock}>
        {item.candidateMessage?.text ? (
          <Text numberOfLines={2} style={[styles.quoteText, { color: colors.foreground, backgroundColor: colors.background }]}>
            «{item.candidateMessage.text}»
          </Text>
        ) : null}
        {media.length > 0 ? (
          <View style={styles.photoStrip}>
            {media.map((photo) => {
              const ownerMessageId = photo.messageId;
              const isUnchecked = excluded.has(ownerMessageId);
              const uri = mediaUrlForApp(absoluteLinkReviewMediaUrl(photo.url));
              return (
                <Pressable
                  key={photo.id}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: !isUnchecked }}
                  accessibilityLabel={isUnchecked ? "صورة مستبعدة من الربط، اضغط لتضمينها" : "صورة مضمنة في الربط، اضغط لاستبعادها"}
                  disabled={status !== "pending"}
                  onPress={() => toggleExcludedPhoto(item.id, ownerMessageId)}
                  style={[
                    styles.photoTile,
                    { borderColor: isUnchecked ? colors.destructive : colors.primary },
                  ]}
                >
                  <Image
                    source={{ uri }}
                    style={[styles.photoImage, isUnchecked ? { opacity: 0.3 } : null]}
                    contentFit="cover"
                    cachePolicy="memory-disk"
                    transition={120}
                  />
                  <View
                    style={[
                      styles.photoCheck,
                      {
                        backgroundColor: isUnchecked ? colors.card : colors.primary,
                        borderColor: isUnchecked ? colors.destructive : colors.primary,
                      },
                    ]}
                  >
                    <Icon
                      name={isUnchecked ? "x" : "check"}
                      size={12}
                      color={isUnchecked ? colors.destructive : colors.primaryForeground}
                    />
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {status === "pending" && media.length > 0 ? (
          <Text style={[styles.hintText, { color: colors.mutedForeground }]}>
            اضغط على أي صورة لاستبعادها من الربط قبل التأكيد.
          </Text>
        ) : null}
      </View>
    );
  };

  const renderItem = ({ item }: { item: WhatsAppLinkReviewItem }) => {
    const chips = linkEvidenceChips(item);
    const isSelected = selectedIds.has(item.id);
    const itemBusy = busyItemId === item.id;
    const time = formatArabicRelativeTime(item.sourceMessage.timestamp);
    return (
      <View
        style={[
          styles.reviewCard,
          {
            backgroundColor: colors.card,
            borderColor: isSelected ? colors.primary : colors.border,
            borderWidth: isSelected ? 1.5 : 1,
          },
        ]}
      >
        <View style={styles.cardTopRow}>
          {status === "pending" ? (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: isSelected }}
              accessibilityLabel="تحديد للمراجعة الجماعية"
              onPress={() => toggleSelected(item.id)}
              hitSlop={8}
              style={[
                styles.checkbox,
                {
                  borderColor: isSelected ? colors.primary : colors.controlBorder,
                  backgroundColor: isSelected ? colors.primary : colors.background,
                },
              ]}
            >
              {isSelected ? <Icon name="check" size={13} color={colors.primaryForeground} /> : null}
            </Pressable>
          ) : null}
          <View style={styles.cardTitleWrap}>
            <Text numberOfLines={1} style={[styles.groupName, { color: colors.mutedForeground }]}>
              {item.groupSubject || "مجموعة واتساب"}
              {time ? ` · ${time}` : ""}
            </Text>
            <Text numberOfLines={3} style={[styles.sourceText, { color: colors.foreground }]}>
              {item.sourceMessage.text || "رسالة بدون نص"}
            </Text>
          </View>
        </View>

        <View style={styles.chipRow}>
          {chips.map((chip) => (
            <View key={chip} style={[styles.chip, { backgroundColor: colors.accent }]}>
              <Text style={[styles.chipText, { color: colors.accentForeground }]}>{chip}</Text>
            </View>
          ))}
        </View>

        {renderMediaStrip(item)}

        {status === "pending" ? (
          <View style={styles.actionsRow}>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => void applyDecisions([item], "accepted", item.id)}
              style={({ pressed }) => [
                styles.primaryAction,
                { backgroundColor: colors.primary, opacity: busy ? 0.55 : pressed ? 0.85 : 1 },
              ]}
            >
              {itemBusy ? (
                <ActivityIndicator size="small" color={colors.primaryForeground} />
              ) : (
                <Text style={[styles.primaryActionText, { color: colors.primaryForeground }]}>ربط</Text>
              )}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => void applyDecisions([item], "dismissed", item.id)}
              style={({ pressed }) => [
                styles.secondaryAction,
                { borderColor: colors.controlBorder, opacity: busy ? 0.55 : pressed ? 0.85 : 1 },
              ]}
            >
              <Text style={[styles.secondaryActionText, { color: colors.foreground }]}>إخفاء</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="استبعاد نهائي بين الرسالتين"
              disabled={busy}
              onPress={() => void applyDecisions([item], "rejected", item.id)}
              style={[styles.iconAction, { borderColor: colors.destructive }]}
            >
              <Icon name="x-circle" size={17} color={colors.destructive} />
            </Pressable>
          </View>
        ) : status === "accepted" ? (
          <View style={styles.actionsRow}>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() =>
                void handleUndo(
                  item.candidateMessageIds.map((id) => ({
                    firstMessageId: item.sourceMessage.id,
                    secondMessageId: id,
                  })),
                  false,
                )
              }
              style={[styles.secondaryAction, { borderColor: colors.warning }]}
            >
              <Text style={[styles.secondaryActionText, { color: colors.warning }]}>فصل الربط</Text>
            </Pressable>
          </View>
        ) : (
          <StatusPill label="مُخفي من الاقتراحات" tone="muted" />
        )}
      </View>
    );
  };

  const renderSendersView = () => (
    <ScrollView contentContainerStyle={styles.sendersContent}>
      <Text style={[styles.sectionHeading, { color: colors.foreground }]}>
        المُرسلون في {selectedGroup?.groupName || "المجموعة"}
      </Text>
      <Text style={[styles.hintText, { color: colors.mutedForeground }]}>
        تحديد «مشتري» أو «مكتوم» يمنع ربط صوره (مثل إشعارات الدفع) بعروض المورّدين تلقائيًا.
      </Text>
      {sendersLoading ? (
        <ActivityIndicator size="large" color={colors.primary} style={{ marginTop: 24 }} />
      ) : senders.length === 0 ? (
        <EmptyState
          icon="users"
          title="لا يوجد مُرسلون مسجلون بعد"
          body="تُسجّل هوية المُرسلين تلقائيًا عند وصول رسائل جديدة أو مزامنة المجموعة."
        />
      ) : (
        senders.map((sender) => (
          <View key={sender.senderKey} style={[styles.senderCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.senderHeader}>
              <Text style={[styles.senderName, { color: colors.foreground }]}>
                {formatSenderIdentity(sender)}
              </Text>
              {senderBusyKey === sender.senderKey ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : null}
            </View>
            <Text style={[styles.hintText, { color: colors.mutedForeground }]}>الدور</Text>
            <View style={styles.segmentRow}>
              {(["supplier", "buyer", "unknown"] as const).map((role) => {
                const active = sender.role === role;
                return (
                  <Pressable
                    key={role}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    disabled={Boolean(senderBusyKey)}
                    onPress={() => void changeSenderPolicy(sender, { role })}
                    style={[
                      styles.segment,
                      {
                        backgroundColor: active ? colors.primary : colors.background,
                        borderColor: active ? colors.primary : colors.controlBorder,
                      },
                    ]}
                  >
                    <Text style={[styles.segmentText, { color: active ? colors.primaryForeground : colors.foreground }]}>
                      {senderRoleLabelAr(role)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={[styles.hintText, { color: colors.mutedForeground }]}>الثقة</Text>
            <View style={styles.segmentRow}>
              {(["trusted", "normal", "muted"] as const).map((trust) => {
                const active = sender.trust === trust;
                return (
                  <Pressable
                    key={trust}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    disabled={Boolean(senderBusyKey)}
                    onPress={() => void changeSenderPolicy(sender, { trust })}
                    style={[
                      styles.segment,
                      {
                        backgroundColor: active ? (trust === "muted" ? colors.destructive : colors.primary) : colors.background,
                        borderColor: active ? (trust === "muted" ? colors.destructive : colors.primary) : colors.controlBorder,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.segmentText,
                        { color: active ? (trust === "muted" ? colors.destructiveForeground : colors.primaryForeground) : colors.foreground },
                      ]}
                    >
                      {senderTrustLabelAr(trust)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ))
      )}
    </ScrollView>
  );

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={view === "senders" ? () => setView("reviews") : onClose}
    >
      <View style={[styles.page, { backgroundColor: colors.background, paddingTop: insets.top }]}>
        <View style={[styles.header, { backgroundColor: colors.card, borderBottomColor: colors.border }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={view === "senders" ? "العودة إلى مراجعة الربط" : "إغلاق مراجعة الربط"}
            onPress={view === "senders" ? () => setView("reviews") : onClose}
            style={[styles.headerIconBtn, { borderColor: colors.controlBorder, backgroundColor: colors.background }]}
          >
            <Icon name="arrow-right" size={18} color={colors.foreground} />
          </Pressable>
          <View style={styles.headerTitleWrap}>
            <Text style={[styles.headerTitle, { color: colors.foreground }]}>
              {view === "senders" ? "صلاحيات المُرسلين" : "مراجعة الربط"}
            </Text>
            {view === "reviews" ? (
              <Text style={[styles.headerSubtitle, { color: colors.mutedForeground }]}>
                {formatArabicNumber(summary.pendingCount)} بانتظار المراجعة · أُلغي تلقائيًا خلال ٢٤س: {formatArabicNumber(summary.autoLinksUndoneWithin24h)}
              </Text>
            ) : null}
          </View>
          {view === "reviews" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إدارة صلاحيات المُرسلين"
              onPress={() => void openSenders()}
              style={[styles.headerIconBtn, { borderColor: colors.controlBorder, backgroundColor: colors.background }]}
            >
              <Icon name="users" size={17} color={colors.primary} />
            </Pressable>
          ) : (
            <View style={styles.headerIconBtn} />
          )}
        </View>

        {view === "senders" ? (
          renderSendersView()
        ) : (
          <>
            {/* Group filter chips */}
            <View style={[styles.filterBar, { borderBottomColor: colors.border, backgroundColor: colors.card }]}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterScroll}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: groupFilter === null }}
                  onPress={() => setGroupFilter(null)}
                  style={[
                    styles.filterChip,
                    {
                      backgroundColor: groupFilter === null ? colors.primary : colors.background,
                      borderColor: groupFilter === null ? colors.primary : colors.controlBorder,
                    },
                  ]}
                >
                  <Text style={[styles.filterChipText, { color: groupFilter === null ? colors.primaryForeground : colors.foreground }]}>
                    كل المجموعات
                  </Text>
                </Pressable>
                {groups.map((group) => {
                  const active = groupFilter === group.groupId;
                  return (
                    <Pressable
                      key={group.groupId}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => setGroupFilter(group.groupId)}
                      style={[
                        styles.filterChip,
                        {
                          backgroundColor: active ? colors.primary : colors.background,
                          borderColor: active ? colors.primary : colors.controlBorder,
                        },
                      ]}
                    >
                      <Text
                        numberOfLines={1}
                        style={[styles.filterChipText, { color: active ? colors.primaryForeground : colors.foreground }]}
                      >
                        {group.groupName || group.groupJid}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>

            {/* Per-group link automation mode */}
            {selectedGroup ? (
              <View style={[styles.automationPanel, { backgroundColor: colors.blueSoft, borderColor: colors.border }]}>
                <View style={styles.automationHeader}>
                  <Text style={[styles.automationTitle, { color: colors.foreground }]}>وضع الربط لهذه المجموعة</Text>
                  {selectedGroup.groupJid && onOpenGroupMessages ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        onOpenGroupMessages(selectedGroup.groupJid, selectedGroup.groupName);
                        onClose();
                      }}
                    >
                      <Text style={[styles.linkText, { color: colors.primary }]}>عرض الرسائل ←</Text>
                    </Pressable>
                  ) : null}
                </View>
                <View style={styles.segmentRow}>
                  {(["auto", "suggest", "manual"] as const).map((mode) => {
                    const active = (selectedGroup.linkAutomation ?? "auto") === mode;
                    return (
                      <Pressable
                        key={mode}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        disabled={automationBusy}
                        onPress={() => void changeLinkAutomation(mode)}
                        style={[
                          styles.segment,
                          {
                            backgroundColor: active ? colors.primary : colors.card,
                            borderColor: active ? colors.primary : colors.controlBorder,
                            opacity: automationBusy ? 0.6 : 1,
                          },
                        ]}
                      >
                        <Text style={[styles.segmentText, { color: active ? colors.primaryForeground : colors.foreground }]}>
                          {linkAutomationLabelAr(mode)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Text style={[styles.hintText, { color: colors.mutedForeground }]}>
                  {linkAutomationDescriptionAr((selectedGroup.linkAutomation ?? "auto") as LinkAutomationMode)}
                </Text>
              </View>
            ) : null}

            {/* Status tabs */}
            <View style={[styles.tabsRow, { backgroundColor: colors.card }]}>
              {(
                [
                  ["pending", "بانتظار المراجعة"],
                  ["accepted", "مقبولة"],
                  ["dismissed", "مُخفاة"],
                ] as const
              ).map(([key, label]) => {
                const active = status === key;
                return (
                  <Pressable
                    key={key}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                    onPress={() => setStatus(key)}
                    style={[
                      styles.tab,
                      { borderBottomColor: active ? colors.primary : "transparent" },
                    ]}
                  >
                    <Text style={[styles.tabText, { color: active ? colors.primary : colors.mutedForeground }]}>
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {error ? (
              <View style={[styles.banner, { backgroundColor: colors.destructiveSoft }]}>
                <Text style={[styles.bannerText, { color: colors.destructive }]}>{error}</Text>
                <Pressable accessibilityRole="button" onPress={() => void load()}>
                  <Text style={[styles.linkText, { color: colors.destructive }]}>إعادة المحاولة</Text>
                </Pressable>
              </View>
            ) : null}
            {notice ? (
              <Pressable accessibilityRole="button" onPress={() => setNotice("")} style={[styles.banner, { backgroundColor: colors.warningSoft }]}>
                <Text style={[styles.bannerText, { color: colors.warning }]}>{notice}</Text>
              </Pressable>
            ) : null}

            {undoOpen && undoState ? (
              <View style={[styles.undoBar, { backgroundColor: colors.foreground }]}>
                <Text style={[styles.undoText, { color: colors.background }]}>
                  تم ربط {formatArabicNumber(undoState.pairs.length)} عنصر · تراجع خلال {formatArabicNumber(undoSeconds)}ث
                </Text>
                <Pressable
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => void handleUndo(undoState.pairs, true)}
                  style={[styles.undoButton, { backgroundColor: colors.accent }]}
                >
                  <Text style={[styles.undoButtonText, { color: colors.accentForeground }]}>تراجع</Text>
                </Pressable>
              </View>
            ) : null}

            {loading && items.length === 0 ? (
              <View style={styles.centerState}>
                <ActivityIndicator size="large" color={colors.primary} />
                <Text style={[styles.mutedText, { color: colors.mutedForeground }]}>جارٍ تحميل اقتراحات الربط…</Text>
              </View>
            ) : items.length === 0 ? (
              <View style={styles.centerState}>
                <EmptyState
                  icon="link-2"
                  title={status === "pending" ? "لا توجد اقتراحات بانتظار المراجعة" : "لا توجد عناصر هنا"}
                  body={
                    status === "pending"
                      ? "الردود الواضحة والألبومات الوحيدة تُربط تلقائيًا في وضع «ربط تلقائي»، وأي حالة ملتبسة تظهر هنا."
                      : "غيّر التبويب أو المجموعة لعرض قرارات أخرى."
                  }
                />
              </View>
            ) : (
              <FlatList
                data={items}
                keyExtractor={(item) => item.id}
                renderItem={renderItem}
                contentContainerStyle={[
                  styles.listContent,
                  { paddingBottom: (selectedItems.length > 0 ? 96 : 24) + insets.bottom },
                ]}
                onEndReachedThreshold={0.4}
                onEndReached={() => {
                  if (nextCursor && !loadingMore && !loading) void load({ cursor: nextCursor, append: true });
                }}
                ListFooterComponent={
                  loadingMore
                    ? () => <ActivityIndicator color={colors.primary} style={{ marginVertical: 12 }} />
                    : undefined
                }
              />
            )}

            {selectedItems.length > 0 && status === "pending" ? (
              <View
                style={[
                  styles.batchBar,
                  { backgroundColor: colors.card, borderTopColor: colors.border, paddingBottom: Math.max(insets.bottom, 12) },
                ]}
              >
                <View style={styles.batchInfo}>
                  <Text style={[styles.batchCount, { color: colors.foreground }]}>
                    {formatArabicNumber(selectedItems.length)} محدد
                  </Text>
                  <Pressable accessibilityRole="button" onPress={() => setSelectedIds(new Set())}>
                    <Text style={[styles.linkText, { color: colors.mutedForeground }]}>إلغاء التحديد</Text>
                  </Pressable>
                </View>
                <View style={styles.actionsRow}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => void applyDecisions(selectedItems, "accepted")}
                    style={[styles.primaryAction, { backgroundColor: colors.primary, opacity: busy ? 0.55 : 1 }]}
                  >
                    {busy ? (
                      <ActivityIndicator size="small" color={colors.primaryForeground} />
                    ) : (
                      <Text style={[styles.primaryActionText, { color: colors.primaryForeground }]}>ربط المحدد</Text>
                    )}
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => void applyDecisions(selectedItems, "dismissed")}
                    style={[styles.secondaryAction, { borderColor: colors.controlBorder, opacity: busy ? 0.55 : 1 }]}
                  >
                    <Text style={[styles.secondaryActionText, { color: colors.foreground }]}>إخفاء المحدد</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
          </>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitleWrap: { flex: 1, minWidth: 0 },
  headerTitle: { fontSize: 17, fontWeight: "800", textAlign: "right" },
  headerSubtitle: { fontSize: 11.5, textAlign: "right", marginTop: 1 },
  filterBar: { borderBottomWidth: StyleSheet.hairlineWidth },
  filterScroll: { paddingHorizontal: 12, paddingVertical: 8, gap: 8, flexDirection: "row" },
  filterChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    maxWidth: 200,
  },
  filterChipText: { fontSize: 12.5, fontWeight: "700" },
  automationPanel: { margin: 12, marginBottom: 4, borderRadius: 12, borderWidth: 1, padding: 10, gap: 8 },
  automationHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  automationTitle: { fontSize: 13, fontWeight: "800", textAlign: "right" },
  tabsRow: { flexDirection: "row", paddingHorizontal: 12, gap: 6 },
  tab: { flex: 1, paddingVertical: 10, borderBottomWidth: 2, alignItems: "center" },
  tabText: { fontSize: 13, fontWeight: "800" },
  banner: {
    marginHorizontal: 12,
    marginTop: 8,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  bannerText: { flex: 1, fontSize: 12.5, lineHeight: 18, fontWeight: "700", textAlign: "right" },
  linkText: { fontSize: 12.5, fontWeight: "800" },
  undoBar: {
    marginHorizontal: 12,
    marginTop: 8,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  undoText: { flex: 1, fontSize: 12.5, fontWeight: "700", textAlign: "right" },
  undoButton: { borderRadius: 8, paddingHorizontal: 14, paddingVertical: 7 },
  undoButtonText: { fontSize: 13, fontWeight: "800" },
  centerState: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20, gap: 12 },
  mutedText: { fontSize: 12.5, lineHeight: 18, textAlign: "right" },
  listContent: { padding: 12, gap: 10 },
  reviewCard: { borderRadius: 14, padding: 12, gap: 10 },
  cardTopRow: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  cardTitleWrap: { flex: 1, minWidth: 0, gap: 3 },
  groupName: { fontSize: 12, textAlign: "right" },
  sourceText: { fontSize: 13.5, lineHeight: 20, fontWeight: "700", textAlign: "right" },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3 },
  chipText: { fontSize: 11.5, fontWeight: "700" },
  candidateBlock: { gap: 8 },
  quoteText: { fontSize: 12.5, lineHeight: 18, borderRadius: 9, padding: 8, textAlign: "right" },
  photoStrip: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  photoTile: { width: 72, height: 72, borderRadius: 10, borderWidth: 1.5, overflow: "hidden" },
  photoImage: { width: "100%", height: "100%" },
  photoCheck: {
    position: "absolute",
    top: 4,
    left: 4,
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  hintText: { fontSize: 12, lineHeight: 18, textAlign: "right" },
  actionsRow: { flexDirection: "row", gap: 8 },
  primaryAction: { flex: 1, minHeight: 40, borderRadius: 10, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 },
  primaryActionText: { fontSize: 13, fontWeight: "800" },
  secondaryAction: { flex: 1, minHeight: 40, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 },
  secondaryActionText: { fontSize: 13, fontWeight: "700" },
  iconAction: { width: 42, minHeight: 40, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  batchBar: { borderTopWidth: 1, paddingHorizontal: 14, paddingTop: 10, gap: 8 },
  batchInfo: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  batchCount: { fontSize: 13, fontWeight: "800" },
  sendersContent: { padding: 14, gap: 10, paddingBottom: 32 },
  sectionHeading: { fontSize: 15, fontWeight: "800", textAlign: "right" },
  senderCard: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 8 },
  senderHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  senderName: { fontSize: 14, fontWeight: "800", textAlign: "right", flex: 1 },
  segmentRow: { flexDirection: "row", gap: 6 },
  segment: { flex: 1, minHeight: 36, borderRadius: 9, borderWidth: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
  segmentText: { fontSize: 12, fontWeight: "800" },
});
