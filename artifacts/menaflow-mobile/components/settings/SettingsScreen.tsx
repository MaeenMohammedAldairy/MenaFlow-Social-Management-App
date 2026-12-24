import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { AppAlert as Alert, showAppNotice } from "@/components/AppFeedback";
import { CairoText as Text } from "@/components/CairoTypography";
import {
  LucideIcon as Icon,
  type LucideIconName,
} from "@/components/LucideIcon";
import { AppSwitch, BrandHeader, Page, Panel } from "@/components/Ui";
import { useStudio } from "@/context/StudioContext";
import { useWorkspace } from "@/context/WorkspaceContext";
import { useColors } from "@/hooks/useColors";
import { router } from "expo-router";
import { useClerk, useUser } from "@clerk/expo";
import { useQueryClient } from "@tanstack/react-query";
import { isLocalAuthDisabled } from "@/constants/auth";
import { signOutAndClearQueryCache } from "@/lib/sign-out";
import { unregisterDeviceForPush } from "@/lib/push-notifications";
import { downloadWorkspaceExport } from "@/lib/download-workspace-export";
import {
  createWorkspaceDeletionRequest,
  getGetSubscriptionQueryKey,
  getWorkspaceDeletionRequest,
  updateWorkspaceCurrent,
  useChangeSubscriptionPlan,
  useGetSubscription,
} from "@workspace/api-client-react";
import { CountryPickerModal } from "@/components/sources/CountryPickerModal";
import type { CountryCode } from "libphonenumber-js";
import {
  readAppearanceMode,
  saveAppearanceMode,
  type AppearanceMode,
} from "@/lib/appearance";
import { formatArabicNumber } from "@/lib/formatting";
import { subscriptionStatusLabel } from "@/lib/subscription-display";
import { isUnlimitedPlanLimit } from "@/constants/pricing";

/**
 * Whether a deletion-request response describes a live request.
 *
 * `request: null` is "none recorded". A recorded request whose status is not
 * `pending` is reported as an invalid response rather than as "none": the
 * settings row then says the check failed and keeps the button, instead of
 * presenting a workspace as free of any deletion while a request is still on
 * record. The generated client types the payload but does not validate it, so
 * the shape is still checked at runtime.
 */
function hasWorkspaceDeletionRequest(payload: unknown): boolean {
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("request" in payload)
  ) {
    throw new Error("INVALID_WORKSPACE_DELETION_REQUEST_RESPONSE");
  }
  const request = payload.request;
  if (request === null) return false;
  if (
    typeof request !== "object" ||
    request === null ||
    !("status" in request) ||
    request.status !== "pending"
  ) {
    throw new Error("INVALID_WORKSPACE_DELETION_REQUEST_RESPONSE");
  }
  return true;
}

function SettingRow({
  icon,
  title,
  subtitle,
  value,
  onValueChange,
  danger = false,
  busy = false,
  showChevron = false,
  last = false,
}: {
  icon: LucideIconName;
  title: string;
  subtitle?: string;
  value?: boolean;
  onValueChange?: (next: boolean) => void;
  danger?: boolean;
  busy?: boolean;
  showChevron?: boolean;
  last?: boolean;
}) {
  const colors = useColors();
  const settingIcon = (
    <View
      style={[
        styles.settingIcon,
        { backgroundColor: danger ? colors.secondary : colors.accent },
      ]}
    >
      <Icon
        name={icon}
        size={16}
        color={danger ? colors.destructive : colors.primary}
      />
    </View>
  );
  return (
    <View
      style={[
        styles.settingRow,
        { borderBottomColor: colors.border },
        last && styles.settingRowLast,
      ]}
    >
      {settingIcon}
      <View style={styles.settingCopy}>
        <Text
          style={[
            styles.settingTitle,
            { color: danger ? colors.destructive : colors.foreground },
          ]}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text
            style={[styles.settingSubtitle, { color: colors.mutedForeground }]}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
      {onValueChange ? (
        <AppSwitch
          accessibilityLabel={title}
          accessibilityHint={subtitle}
          value={Boolean(value)}
          onValueChange={onValueChange}
        />
      ) : busy ? (
        <ActivityIndicator size="small" color={colors.destructive} />
      ) : showChevron ? (
        <Icon name="chevron-left" size={18} color={colors.mutedForeground} />
      ) : null}
    </View>
  );
}

function SettingsSectionTitle({
  icon,
  title,
}: {
  icon: LucideIconName;
  title: string;
}) {
  const colors = useColors();
  return (
    <View style={styles.sectionHeading}>
      <View style={[styles.sectionIcon, { backgroundColor: colors.accent }]}>
        <Icon name={icon} size={16} color={colors.primary} />
      </View>
      <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
        {title}
      </Text>
    </View>
  );
}

export function SettingsScreen() {
  if (isLocalAuthDisabled) {
    return (
      <SettingsContent
        userName="وضع التطوير المحلي"
        userEmail="المصادقة معطّلة على هذا الجهاز"
      />
    );
  }

  return <AuthenticatedSettingsScreen />;
}

function AuthenticatedSettingsScreen() {
  const { user } = useUser();
  const { signOut } = useClerk();
  const queryClient = useQueryClient();
  const profileDisplayName =
    typeof user?.unsafeMetadata.displayName === "string"
      ? user.unsafeMetadata.displayName
      : "";
  return (
    <SettingsContent
      userId={user?.id}
      userName={user?.fullName || profileDisplayName || "الملف الشخصي"}
      userEmail={user?.primaryEmailAddress?.emailAddress || "حساب مالك النشاط"}
      onSignOut={async () => {
        await signOutAndClearQueryCache(
          queryClient,
          signOut,
          unregisterDeviceForPush,
        );
        // Let the authenticated Stack.Protected guard route to sign-in once
        // Clerk's isSignedIn state has settled. Navigating manually here can
        // race that state update: the signed-out auth guard still sees the old
        // signed-in value, redirects to `/`, and the root route then renders the
        // landing page as soon as Clerk reports signed out.
      }}
    />
  );
}

function SettingsContent({
  userId,
  userName,
  userEmail,
  onSignOut,
}: {
  userId?: string | null;
  userName: string;
  userEmail: string;
  onSignOut?: () => Promise<void>;
}) {
  const colors = useColors();
  const { preferences, updatePreference } = useStudio();
  const {
    workspaces,
    activeWorkspaceId,
    scopeReady,
    isLoading,
    isError,
    selectWorkspace,
  } = useWorkspace();
  const activeWorkspace = workspaces.find(
    (workspace) => workspace.id === activeWorkspaceId,
  );
  const canRequestWorkspaceDeletion =
    Boolean(onSignOut) && activeWorkspace?.role === "owner";
  const queryClient = useQueryClient();
  const [signingOut, setSigningOut] = useState(false);
  const [deletionRequestStatus, setDeletionRequestStatus] = useState<
    "loading" | "none" | "pending" | "error"
  >("loading");
  const [submittingDeletionRequest, setSubmittingDeletionRequest] =
    useState(false);
  const [appearanceMode, setAppearanceMode] =
    useState<AppearanceMode>("system");
  const [appearancePickerVisible, setAppearancePickerVisible] = useState(false);
  const [countryPickerOpen, setCountryPickerOpen] = useState(false);
  const [savingCountry, setSavingCountry] = useState(false);
  const [workspaceDataControlsOpen, setWorkspaceDataControlsOpen] =
    useState(false);
  const activeCountryName = React.useMemo(() => {
    const code = activeWorkspace?.country?.trim().toUpperCase();
    if (!code) return null;
    try {
      if (typeof Intl.DisplayNames === "function") {
        return (
          new Intl.DisplayNames(["ar"], { type: "region" }).of(code) ?? code
        );
      }
    } catch {
      // Fallback to ISO code
    }
    return code;
  }, [activeWorkspace?.country]);
  const saveWorkspaceCountry = async (country: CountryCode) => {
    if (savingCountry) return;
    setSavingCountry(true);
    try {
      await updateWorkspaceCurrent({ country }, { timeoutMs: 15000 });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["workspace-list"] }),
        queryClient.invalidateQueries({
          queryKey: ["whatsapp-product-extractions"],
        }),
      ]);
      showAppNotice({
        title: "تم حفظ دولة المتجر",
        message:
          "ستُستخدم العملة الافتراضية لهذه الدولة عند استخراج الأسعار تلقائيًا.",
        tone: "success",
      });
    } catch {
      showAppNotice({
        title: "تعذر حفظ دولة المتجر",
        message: "تحقق من اتصالك ثم حاول مرة أخرى.",
        tone: "error",
      });
    } finally {
      setSavingCountry(false);
    }
  };
  const subscriptionQuery = useGetSubscription({
    query: {
      queryKey: [
        ...getGetSubscriptionQueryKey(),
        userId ?? "local",
        activeWorkspaceId,
      ],
      enabled: Boolean(onSignOut) && scopeReady,
      retry: false,
    },
    request: activeWorkspaceId
      ? { headers: { "x-workspace-id": activeWorkspaceId } }
      : undefined,
  });
  const subscription = subscriptionQuery.data;
  const ai = subscription?.usage.aiBreakdown;
  const currentPlan = subscription?.plans.find(
    (plan) => plan.id === subscription.planId,
  );
  const [usageDetailsOpen, setUsageDetailsOpen] = useState(false);
  const changePlanMutation = useChangeSubscriptionPlan({
    mutation: {
      onSuccess: (result) => {
        void queryClient.invalidateQueries({
          queryKey: [
            ...getGetSubscriptionQueryKey(),
            userId ?? "local",
            activeWorkspaceId,
          ],
        });
        showAppNotice({
          title: "تم تغيير الخطة",
          message: result.usageExceedsNewLimit
            ? "استخدامك الحالي يتجاوز حد الخطة الجديدة؛ لن تُحتسب عمليات إضافية حتى تجديد الفترة."
            : "تم تطبيق الخطة الجديدة فوراً.",
          tone: result.usageExceedsNewLimit ? "info" : "success",
        });
      },
      onError: () => {
        showAppNotice({
          title: "تعذر تغيير الخطة",
          message: "تحقق من اتصالك ثم حاول مرة أخرى.",
          tone: "error",
        });
      },
    },
    request: activeWorkspaceId
      ? { headers: { "x-workspace-id": activeWorkspaceId } }
      : undefined,
  });
  /** Confirm, warn on downgrade, then hand the switch to the mutation. */
  const confirmPlanChange = (plan: {
    id: "free" | "starter" | "growth";
    name: string;
    monthlyPriceUsd: number;
    limits: { postsCreated: number; aiGenerations: number; channels: number };
  }) => {
    if (!subscription || plan.id === subscription.planId) return;
    if (changePlanMutation.isPending) return;
    const overLimit =
      (!isUnlimitedPlanLimit(plan.limits.postsCreated) &&
        subscription.usage.postsCreated >= plan.limits.postsCreated) ||
      (!isUnlimitedPlanLimit(plan.limits.aiGenerations) &&
        subscription.usage.aiGenerations >= plan.limits.aiGenerations);
    const priceLine =
      plan.monthlyPriceUsd === 0 ? "مجانًا" : `$${plan.monthlyPriceUsd} شهريًا`;
    const limitsLine = [
      isUnlimitedPlanLimit(plan.limits.postsCreated)
        ? "منشورات غير محدودة"
        : `${plan.limits.postsCreated} منشور`,
      isUnlimitedPlanLimit(plan.limits.aiGenerations)
        ? "توليدات AI غير محدودة"
        : `${plan.limits.aiGenerations} توليد AI`,
      isUnlimitedPlanLimit(plan.limits.channels)
        ? "قنوات غير محدودة"
        : `${plan.limits.channels} قنوات`,
    ].join(" · ");
    const lines = [
      `${priceLine} · ${limitsLine}`,
      overLimit
        ? "تحذير: استخدامك الحالي يتجاوز حدود هذه الخطة؛ لن تُحتسب عمليات إضافية حتى تجديد الفترة."
        : null,
      plan.id === "free"
        ? "التبديل إلى المجانية فوري، وينهي الفترة التجريبية أو المدفوعة الحالية."
        : null,
    ].filter(Boolean);
    Alert.alert(`تغيير الخطة إلى ${plan.name}`, lines.join("\n\n"), [
      { text: "إلغاء", style: "cancel" },
      {
        text: "تأكيد",
        onPress: () => changePlanMutation.mutate({ data: { planId: plan.id } }),
      },
    ]);
  };
  const signOutInFlightRef = useRef(false);
  useEffect(() => {
    let active = true;
    readAppearanceMode()
      .then((mode) => {
        if (active) setAppearanceMode(mode);
      })
      .catch((error) => {
        console.error("Unable to load appearance preference:", error);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!canRequestWorkspaceDeletion || !activeWorkspaceId) {
      setDeletionRequestStatus("none");
      return;
    }

    let active = true;
    setDeletionRequestStatus("loading");
    void getWorkspaceDeletionRequest()
      .then(hasWorkspaceDeletionRequest)
      .then((exists) => {
        if (active) setDeletionRequestStatus(exists ? "pending" : "none");
      })
      .catch((error: unknown) => {
        console.error("Unable to load workspace deletion request:", error);
        if (active) setDeletionRequestStatus("error");
      });
    return () => {
      active = false;
    };
  }, [activeWorkspaceId, canRequestWorkspaceDeletion]);
  const selectAppearanceMode = async (mode: AppearanceMode) => {
    try {
      await saveAppearanceMode(mode);
      setAppearanceMode(mode);
      setAppearancePickerVisible(false);
    } catch (error) {
      console.error("Unable to save appearance preference:", error);
      showAppNotice({
        title: "تعذر تغيير المظهر",
        message:
          "لم نتمكن من حفظ إعداد المظهر. تحقق من مساحة التخزين وحاول مرة أخرى.",
        tone: "error",
      });
    }
  };
  const confirmSignOut = () => {
    if (!onSignOut || signOutInFlightRef.current || signingOut) return;
    const performSignOut = async () => {
      if (signOutInFlightRef.current || signingOut) return;
      signOutInFlightRef.current = true;
      setSigningOut(true);
      try {
        await onSignOut();
      } catch {
        const message =
          "لم يكتمل إنهاء الجلسة. تحقق من الاتصال وحاول مرة أخرى.";
        showAppNotice({ title: "تعذر تسجيل الخروج", message, tone: "error" });
      } finally {
        signOutInFlightRef.current = false;
        setSigningOut(false);
      }
    };

    Alert.alert("تسجيل الخروج", "هل تريد إنهاء جلستك على هذا الجهاز؟", [
      { text: "البقاء في الحساب", style: "cancel" },
      {
        text: "تسجيل الخروج",
        style: "destructive",
        onPress: () => void performSignOut(),
      },
    ]);
  };
  const submitWorkspaceDeletionRequest = async () => {
    if (!canRequestWorkspaceDeletion || submittingDeletionRequest) return;
    setSubmittingDeletionRequest(true);
    try {
      const exists = await hasWorkspaceDeletionRequest(
        await createWorkspaceDeletionRequest(),
      );
      if (!exists) throw new Error("WORKSPACE_DELETION_REQUEST_NOT_RECORDED");
      setDeletionRequestStatus("pending");
      showAppNotice({
        title: "تم تسجيل الطلب",
        message: `سُجل طلب حذف مساحة العمل. سيُنفَّذ الحذف النهائي للبيانات والوسائط بعد ${formatArabicNumber(30)} يومًا.`,
        tone: "success",
      });
    } catch (error) {
      console.error("Unable to submit workspace deletion request:", error);
      showAppNotice({
        title: "تعذر تسجيل الطلب",
        message: "تحقق من اتصالك ثم حاول مرة أخرى.",
        tone: "error",
      });
    } finally {
      setSubmittingDeletionRequest(false);
    }
  };
  const confirmWorkspaceDeletionRequest = () => {
    if (!canRequestWorkspaceDeletion || submittingDeletionRequest) return;
    const message = `بعد ${formatArabicNumber(30)} يومًا من تسجيل الطلب ستُحذف مساحة العمل نهائيًا: المنشورات والمنتجات والطلبات والمحادثات والوسائط وربط واتساب وفيسبوك. صدّر نسخة من بياناتك قبل الحذف.`;
    Alert.alert("طلب حذف مساحة العمل", message, [
      { text: "إلغاء", style: "cancel" },
      {
        text: "تسجيل الطلب",
        style: "destructive",
        onPress: () => void submitWorkspaceDeletionRequest(),
      },
    ]);
  };
  const [exportingWorkspaceData, setExportingWorkspaceData] = useState(false);
  const exportWorkspaceDataNow = async () => {
    if (!activeWorkspace || exportingWorkspaceData) return;
    setExportingWorkspaceData(true);
    try {
      const message = await downloadWorkspaceExport(activeWorkspace.id);
      showAppNotice({ title: "تصدير البيانات", message, tone: "success" });
    } catch (error) {
      console.error("Unable to export workspace data:", error);
      showAppNotice({
        title: "تعذر تصدير البيانات",
        message: "تحقق من اتصالك ثم حاول مرة أخرى.",
        tone: "error",
      });
    } finally {
      setExportingWorkspaceData(false);
    }
  };
  return (
    <Page>
      <BrandHeader
        title="الإعدادات"
        subtitle="تحكم في تفضيلات مساحة عملك."
        back={{ href: "/(tabs)/more", label: "العودة إلى الطلبات" }}
      />
      {onSignOut ? (
        <Panel style={styles.settingsPanel}>
          <SettingsSectionTitle icon="user" title="مساحات العمل" />
          {isLoading ? (
            <ActivityIndicator
              accessibilityLabel="جارٍ تحميل مساحات العمل"
              color={colors.primary}
              style={styles.workspaceLoading}
            />
          ) : isError ? (
            <View style={styles.workspaceMessage}>
              <Text
                accessibilityRole="alert"
                style={[styles.settingSubtitle, { color: colors.destructive }]}
              >
                تعذر تحميل مساحات العمل.
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() =>
                  void queryClient.invalidateQueries({
                    queryKey: ["workspace-list", userId ?? null],
                  })
                }
              >
                <Text
                  style={[styles.subscriptionLink, { color: colors.primary }]}
                >
                  إعادة المحاولة
                </Text>
              </Pressable>
            </View>
          ) : workspaces.length === 0 ? (
            <Text
              style={[
                styles.settingSubtitle,
                { color: colors.mutedForeground },
              ]}
            >
              لا توجد مساحات مرتبطة بهذا الحساب.
            </Text>
          ) : (
            <View style={styles.workspaceOptions}>
              {workspaces.map((workspace, index) => {
                const selected = workspace.id === activeWorkspaceId;
                const roleLabel =
                  workspace.role === "owner"
                    ? "مالك"
                    : workspace.role === "admin"
                      ? "مسؤول"
                      : "عضو";
                return (
                  <Pressable
                    key={workspace.id}
                    accessibilityRole="radio"
                    accessibilityLabel={`التبديل إلى ${workspace.name}، ${roleLabel}`}
                    accessibilityState={{ checked: selected }}
                    onPress={() => {
                      void selectWorkspace(workspace.id).catch(() => {
                        showAppNotice({
                          title: "تعذر تبديل مساحة العمل",
                          message: "تحقق من اتصالك ثم حاول مرة أخرى.",
                          tone: "error",
                        });
                      });
                    }}
                    style={({ pressed }) => [
                      styles.workspaceOption,
                      {
                        borderBottomColor: colors.border,
                        backgroundColor: selected
                          ? colors.accent
                          : "transparent",
                        opacity: pressed ? 0.72 : 1,
                      },
                      index === workspaces.length - 1 &&
                        styles.workspaceOptionLast,
                    ]}
                  >
                    <View style={styles.workspaceCopy}>
                      <Text
                        style={[
                          styles.settingTitle,
                          { color: colors.foreground },
                        ]}
                      >
                        {workspace.name}
                      </Text>
                      <Text
                        style={[
                          styles.settingSubtitle,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        {roleLabel}
                      </Text>
                    </View>
                    {selected ? (
                      <Icon name="check" size={18} color={colors.primary} />
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          )}
          {activeWorkspace ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="تحديد دولة المتجر"
              disabled={savingCountry}
              onPress={() => setCountryPickerOpen(true)}
              style={({ pressed }) => ({
                opacity: savingCountry ? 0.6 : pressed ? 0.72 : 1,
              })}
            >
              <SettingRow
                icon="globe"
                title="دولة المتجر"
                subtitle={
                  savingCountry
                    ? "جارٍ حفظ الدولة…"
                    : activeCountryName
                      ? `${activeCountryName} · لتحديد عملة الأسعار تلقائيًا`
                      : "غير محددة · اختر دولة لتحديد العملة تلقائيًا"
                }
                busy={savingCountry}
                showChevron
                last={!canRequestWorkspaceDeletion}
              />
            </Pressable>
          ) : null}
          {canRequestWorkspaceDeletion ? (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{
                  expanded:
                    workspaceDataControlsOpen ||
                    deletionRequestStatus === "pending" ||
                    deletionRequestStatus === "error",
                }}
                accessibilityLabel="إدارة بيانات مساحة العمل والحذف"
                onPress={() => setWorkspaceDataControlsOpen((open) => !open)}
                style={({ pressed }) => ({
                  opacity: pressed ? 0.72 : 1,
                })}
              >
                <SettingRow
                  icon="shield"
                  title="بيانات مساحة العمل والحذف"
                  subtitle={
                    deletionRequestStatus === "pending"
                      ? "طلب الحذف مسجّل وقيد الانتظار"
                      : "تصدير نسخة JSON أو إدارة حذف المساحة"
                  }
                  showChevron
                  last={
                    !(
                      workspaceDataControlsOpen ||
                      deletionRequestStatus === "pending" ||
                      deletionRequestStatus === "error"
                    )
                  }
                />
              </Pressable>
              {workspaceDataControlsOpen ||
              deletionRequestStatus === "pending" ||
              deletionRequestStatus === "error" ? (
                <View style={styles.deletionRequest}>
                  <Text
                    accessibilityRole={
                      deletionRequestStatus === "error" ? "alert" : undefined
                    }
                    style={[
                      styles.settingSubtitle,
                      {
                        color:
                          deletionRequestStatus === "error"
                            ? colors.destructive
                            : colors.mutedForeground,
                      },
                    ]}
                  >
                    {deletionRequestStatus === "pending"
                      ? `طلب الحذف مسجّل. بعد ${formatArabicNumber(30)} يومًا ستُحذف مساحة العمل وبياناتها ووسائطها نهائيًا.`
                      : deletionRequestStatus === "loading"
                        ? "جارٍ التحقق من طلب الحذف السابق..."
                        : deletionRequestStatus === "error"
                          ? "تعذر التحقق من طلب سابق؛ يمكنك إعادة تسجيل الطلب بأمان."
                          : `بعد ${formatArabicNumber(30)} يومًا من تسجيل الطلب تُحذف البيانات والوسائط وربط القنوات نهائيًا.`}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="تصدير نسخة JSON من بيانات مساحة العمل"
                    accessibilityState={{
                      disabled: exportingWorkspaceData,
                      busy: exportingWorkspaceData,
                    }}
                    hitSlop={8}
                    disabled={exportingWorkspaceData}
                    onPress={() => void exportWorkspaceDataNow()}
                    style={({ pressed }) => ({
                      minHeight: 44,
                      justifyContent: "center",
                      opacity: exportingWorkspaceData
                        ? 0.55
                        : pressed
                          ? 0.72
                          : 1,
                    })}
                  >
                    <Text
                      style={[
                        styles.deletionRequestAction,
                        { color: colors.primary },
                      ]}
                    >
                      {exportingWorkspaceData
                        ? "جارٍ تجهيز التصدير..."
                        : "تصدير نسخة من بياناتي (JSON)"}
                    </Text>
                  </Pressable>
                  {deletionRequestStatus !== "pending" ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{
                        disabled:
                          submittingDeletionRequest ||
                          deletionRequestStatus === "loading",
                        busy: submittingDeletionRequest,
                      }}
                      hitSlop={8}
                      disabled={
                        submittingDeletionRequest ||
                        deletionRequestStatus === "loading"
                      }
                      onPress={confirmWorkspaceDeletionRequest}
                      testID="settings-delete-workspace"
                      style={({ pressed }) => ({
                        minHeight: 44,
                        justifyContent: "center",
                        opacity:
                          submittingDeletionRequest ||
                          deletionRequestStatus === "loading"
                            ? 0.55
                            : pressed
                              ? 0.72
                              : 1,
                      })}
                    >
                      <Text
                        style={[
                          styles.deletionRequestAction,
                          { color: colors.destructive },
                        ]}
                      >
                        {submittingDeletionRequest
                          ? "جارٍ تسجيل الطلب..."
                          : "تسجيل طلب حذف مساحة العمل"}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </>
          ) : null}
        </Panel>
      ) : null}
      <Panel style={styles.settingsPanel}>
        <SettingsSectionTitle icon="user" title="الحساب" />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="تعديل الملف الشخصي وإكمال الإعداد"
          onPress={() => router.push("/account/profile")}
        >
          <SettingRow
            icon="user"
            title={userName}
            subtitle={`${userEmail} · تعديل الملف الشخصي`}
            showChevron
          />
        </Pressable>
        {/*
          The setup screen tells the merchant "يمكنك تعديل هذه المعلومات
          لاحقًا من الإعدادات", and the dashboard checklist repeats it for
          «أكمل بيانات النشاط». Until this row existed, neither was true: the
          only way back to the business name, country and type was to finish
          onboarding first, and then there was no entry at all. `/setup` in edit
          mode is the same form, so this is a door onto an existing screen, not
          a new one.
        */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="تعديل بيانات النشاط"
          accessibilityHint={
            activeWorkspace?.role === "owner"
              ? "الاسم والبلد ونوع النشاط."
              : "يعدّل بيانات النشاط مالك المساحة فقط؛ ستفتح الشاشة للعرض."
          }
          onPress={() => router.push("/setup?edit=1")}
        >
          <SettingRow
            icon="settings"
            title="بيانات النشاط"
            subtitle={
              activeWorkspace
                ? `${activeWorkspace.name}${activeWorkspace.country ? ` · ${activeWorkspace.country}` : ""}`
                : "الاسم والبلد ونوع النشاط"
            }
            showChevron
          />
        </Pressable>
      </Panel>
      {onSignOut ? (
        <Panel style={styles.settingsPanel}>
          <SettingsSectionTitle icon="shopping-bag" title="الخطة والاشتراك" />
          {!scopeReady || subscriptionQuery.isLoading ? (
            <ActivityIndicator
              accessibilityLabel="جارٍ تحميل الخطة والاستخدام"
              color={colors.primary}
              style={styles.subscriptionLoading}
            />
          ) : subscriptionQuery.isError ? (
            <View style={styles.subscriptionMessage}>
              <Text
                accessibilityRole="alert"
                style={[styles.settingSubtitle, { color: colors.destructive }]}
              >
                تعذر تحميل بيانات الاشتراك. تحقق من اتصالك ثم أعد المحاولة.
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => void subscriptionQuery.refetch()}
                hitSlop={10}
                style={styles.subscriptionRetryButton}
              >
                <Text
                  style={[styles.subscriptionLink, { color: colors.primary }]}
                >
                  إعادة المحاولة
                </Text>
              </Pressable>
            </View>
          ) : subscription ? (
            <>
              <View
                style={[
                  styles.subscriptionSummary,
                  {
                    borderColor: colors.border,
                    backgroundColor: colors.accent,
                  },
                ]}
              >
                <View style={styles.subscriptionCopy}>
                  <Text
                    style={[
                      styles.subscriptionPlan,
                      { color: colors.foreground },
                    ]}
                  >
                    {subscription.planName}
                  </Text>
                  <Text
                    style={[
                      styles.settingSubtitle,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    {subscriptionStatusLabel(
                      subscription.status,
                      subscription.planId,
                      subscription.trialEndsAt,
                    )}
                  </Text>
                </View>
                {currentPlan ? (
                  <Text
                    style={[
                      styles.subscriptionPrice,
                      { color: colors.accentForeground },
                    ]}
                  >
                    {currentPlan.monthlyPriceUsd === 0
                      ? "مجانًا"
                      : `$${currentPlan.monthlyPriceUsd} / شهر`}
                  </Text>
                ) : null}
              </View>
              {subscription.status === "trialing" &&
              subscription.trialEndsAt ? (
                <Text
                  style={[
                    styles.settingSubtitle,
                    { color: colors.mutedForeground, paddingTop: 8 },
                  ]}
                >
                  {
                    "بعد انتهاء الفترة التجريبية تتحول مساحتك تلقائياً إلى الخطة المجانية غير المحدودة."
                  }
                </Text>
              ) : null}
              {currentPlan ? (
                <View style={styles.subscriptionUsage}>
                  {[
                    {
                      label: "المنشورات خلال الفترة الحالية",
                      used: subscription.usage.postsCreated,
                      limit: currentPlan.limits.postsCreated,
                    },
                    {
                      label: "توليدات الذكاء الاصطناعي",
                      used: subscription.usage.aiGenerations,
                      limit: currentPlan.limits.aiGenerations,
                    },
                    {
                      label: "القنوات المرتبطة",
                      used: subscription.usage.channels,
                      limit: currentPlan.limits.channels,
                    },
                  ].map((item) => {
                    const unlimited = isUnlimitedPlanLimit(item.limit);
                    const ratio =
                      unlimited || item.limit <= 0 ? 0 : item.used / item.limit;
                    const atLimit = !unlimited && item.used >= item.limit;
                    const nearLimit = !unlimited && !atLimit && ratio >= 0.8;
                    const valueColor = atLimit
                      ? colors.destructive
                      : nearLimit
                        ? colors.warning
                        : colors.foreground;
                    return (
                      <View
                        key={item.label}
                        style={[
                          styles.subscriptionUsageItem,
                          { borderBottomColor: colors.border },
                        ]}
                      >
                        <View style={styles.subscriptionUsageRowTop}>
                          <Text
                            style={[
                              styles.settingSubtitle,
                              { color: colors.mutedForeground },
                            ]}
                          >
                            {item.label}
                          </Text>
                          <Text
                            style={[
                              styles.settingSubtitle,
                              { color: valueColor },
                            ]}
                          >
                            {unlimited
                              ? `${item.used} · غير محدود`
                              : `${item.used} / ${item.limit}${
                                  atLimit
                                    ? " · بلغ الحد"
                                    : nearLimit
                                      ? " · اقترب من الحد"
                                      : ""
                                }`}
                          </Text>
                        </View>
                        {unlimited ? null : (
                          <View
                            style={[
                              styles.subscriptionProgressTrack,
                              { backgroundColor: colors.secondary },
                            ]}
                          >
                            <View
                              style={[
                                styles.subscriptionProgressFill,
                                {
                                  backgroundColor: valueColor,
                                  width: `${
                                    ratio <= 0
                                      ? 0
                                      : Math.max(
                                          4,
                                          Math.min(
                                            100,
                                            Math.round(ratio * 100),
                                          ),
                                        )
                                  }%`,
                                },
                              ]}
                            />
                          </View>
                        )}
                      </View>
                    );
                  })}
                  {ai ? (
                    <View style={{ gap: 6 }}>
                      <Pressable
                        onPress={() => setUsageDetailsOpen((open) => !open)}
                        style={styles.usageDetailsToggle}
                        accessibilityRole="button"
                      >
                        <Text
                          style={[
                            styles.settingSubtitle,
                            { color: colors.primary },
                          ]}
                        >
                          {usageDetailsOpen
                            ? "إخفاء تفاصيل الحصة المشتركة"
                            : "تفاصيل الحصة المشتركة"}
                        </Text>
                        <Icon
                          name={
                            usageDetailsOpen ? "chevron-up" : "chevron-down"
                          }
                          size={16}
                          color={colors.primary}
                        />
                      </Pressable>
                      {usageDetailsOpen ? (
                        <View style={{ gap: 6 }}>
                          <Text
                            style={[
                              styles.settingSubtitle,
                              { color: colors.foreground },
                            ]}
                          >
                            {isUnlimitedPlanLimit(
                              currentPlan.limits.aiGenerations,
                            )
                              ? "المتبقي من الحصة المشتركة: غير محدود"
                              : `المتبقي من الحصة المشتركة: ${ai.remaining} عملية`}
                          </Text>
                          <Text
                            style={[
                              styles.settingSubtitle,
                              { color: colors.mutedForeground },
                            ]}
                          >
                            {isUnlimitedPlanLimit(ai.visionLimit)
                              ? `ربط الصور: ${ai.visionGrouping} · بلا حد ضمن الحصة المشتركة`
                              : `ربط الصور: ${ai.visionGrouping} من ${ai.visionLimit} ضمن الحصة المشتركة`}
                          </Text>
                          {ai.remaining > 0 &&
                          ai.visionGrouping >= ai.visionLimit ? (
                            <Text
                              style={[
                                styles.settingSubtitle,
                                { color: colors.foreground },
                              ]}
                            >
                              توقف ربط الصور بالذكاء الاصطناعي فقط. يمكنك
                              استخدام الرصيد المتبقي للميزات الأخرى.
                            </Text>
                          ) : null}
                          <Text
                            style={[
                              styles.settingSubtitle,
                              { color: colors.mutedForeground },
                            ]}
                          >
                            استخراج المنتجات: {ai.productExtraction} · الردود
                            التلقائية: {ai.autoReply} · إنشاء المحتوى:{" "}
                            {ai.content}
                          </Text>
                          {ai.unclassified > 0 ? (
                            <Text
                              style={[
                                styles.settingSubtitle,
                                { color: colors.mutedForeground },
                              ]}
                            >
                              استخدام سابق غير مصنّف: {ai.unclassified} (محسوب
                              ضمن الإجمالي)
                            </Text>
                          ) : null}
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              ) : null}
              <Text
                style={[
                  styles.settingSubtitle,
                  { color: colors.mutedForeground },
                ]}
              >
                تُحتسب المنشورات عند إنشائها، بما في ذلك المسودات؛ لا يُخصم منها
                مجددًا عند نشرها.
              </Text>
              {subscription.periodEnd &&
              !(
                currentPlan &&
                isUnlimitedPlanLimit(currentPlan.limits.aiGenerations)
              ) ? (
                <Text
                  style={[
                    styles.settingSubtitle,
                    { color: colors.mutedForeground },
                  ]}
                >
                  تتجدد حصة المنشورات والذكاء الاصطناعي في{" "}
                  {new Date(subscription.periodEnd).toLocaleDateString("ar", {
                    timeZone: "UTC",
                  })}{" "}
                  (UTC). القنوات تُحسب حسب الارتباط الحالي.
                </Text>
              ) : null}
              <Text
                style={[styles.plansHeading, { color: colors.mutedForeground }]}
              >
                الخطط المتاحة
              </Text>
              {subscription.plans.map((plan) => {
                const isCurrent = plan.id === subscription.planId;
                // A paid plan cannot be activated without a payment, and this
                // deployment has no provider; the server refuses with 402, so
                // hide the affordance instead of handing the owner that error.
                // The same rule the server applies: an open paid period is a
                // tier change, not a new activation, so it stays available.
                const hasOpenPaidPeriod =
                  subscription.status === "active" &&
                  subscription.source === "plan" &&
                  Boolean(subscription.periodEnd);
                const actionable =
                  Boolean(subscription.canManagePlan) &&
                  !isCurrent &&
                  !changePlanMutation.isPending &&
                  (plan.id === "free" ||
                    subscription.paymentAvailable ||
                    hasOpenPaidPeriod);
                const card = (
                  <>
                    <Text
                      style={[
                        styles.settingTitle,
                        { color: colors.foreground },
                      ]}
                    >
                      {plan.name}
                      {isCurrent ? " · الخطة الحالية" : ""}
                    </Text>
                    <Text
                      style={[
                        styles.settingSubtitle,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      {plan.monthlyPriceUsd === 0
                        ? "مجانًا"
                        : `$${plan.monthlyPriceUsd} شهريًا`}
                      {" · "}
                      {isUnlimitedPlanLimit(plan.limits.postsCreated)
                        ? "منشورات غير محدودة"
                        : `${plan.limits.postsCreated} منشور`}
                      {" · "}
                      {isUnlimitedPlanLimit(plan.limits.aiGenerations)
                        ? "توليدات AI غير محدودة"
                        : `${plan.limits.aiGenerations} توليد AI`}
                      {" · "}
                      {isUnlimitedPlanLimit(plan.limits.channels)
                        ? "قنوات غير محدودة"
                        : `${plan.limits.channels} قنوات`}
                    </Text>
                  </>
                );
                const cardStyle = [
                  styles.planOption,
                  {
                    borderColor: isCurrent ? colors.primary : colors.border,
                    backgroundColor: colors.background,
                  },
                ];
                return actionable ? (
                  <Pressable
                    key={plan.id}
                    onPress={() => confirmPlanChange(plan)}
                    style={({ pressed }) => [
                      cardStyle,
                      pressed ? { opacity: 0.7 } : null,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={`تغيير الخطة إلى ${plan.name}`}
                  >
                    {card}
                  </Pressable>
                ) : (
                  <View key={plan.id} style={cardStyle}>
                    {card}
                  </View>
                );
              })}
              <Text
                style={[
                  styles.subscriptionNotice,
                  { color: colors.mutedForeground },
                ]}
              >
                {subscription.paymentAvailable
                  ? "يمكنك التبديل بين الخطط الآن فوراً؛ الفوترة والتحصيل يبدأان بعد ربط بوابة الدفع."
                  : "التبديل بين الخطط متاح للمالك فقط، والدفع غير مفعّل في هذه النسخة."}
              </Text>
            </>
          ) : null}
        </Panel>
      ) : null}
      <Panel style={styles.settingsPanel}>
        <SettingsSectionTitle icon="bell" title="التنبيهات وسير العمل" />
        <SettingRow
          icon="bell"
          title="تنبيهات داخل التطبيق"
          subtitle="تفضيل محلي على هذا الجهاز"
          value={preferences.inAppAlerts}
          onValueChange={(value) => updatePreference("inAppAlerts", value)}
        />
        <SettingRow
          icon="check-circle"
          title="مراجعة قبل النشر"
          subtitle="احتفظ بالمحتوى للموافقة قبل النشر"
          value={preferences.reviewBeforePublishing}
          onValueChange={(value) =>
            updatePreference("reviewBeforePublishing", value)
          }
          last
        />
      </Panel>
      <Panel style={styles.settingsPanel}>
        <SettingsSectionTitle icon="sun" title="المظهر واللغة" />
        <SettingRow icon="globe" title="لغة التطبيق" subtitle="العربية" />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="تغيير مظهر التطبيق"
          accessibilityState={{ expanded: appearancePickerVisible }}
          onPress={() => setAppearancePickerVisible((visible) => !visible)}
        >
          <SettingRow
            icon={appearanceMode === "dark" ? "moon" : "sun"}
            title="المظهر"
            subtitle={
              appearanceMode === "system"
                ? "يتبع إعداد الجهاز"
                : appearanceMode === "dark"
                  ? "داكن"
                  : "فاتح"
            }
            showChevron
            last
          />
        </Pressable>
        {appearancePickerVisible ? (
          <View
            style={[styles.appearanceOptions, { borderColor: colors.border }]}
          >
            {(
              [
                ["system", "يتبع إعداد الجهاز"],
                ["light", "فاتح"],
                ["dark", "داكن"],
              ] as const
            ).map(([mode, label]) => (
              <Pressable
                key={mode}
                accessibilityRole="radio"
                accessibilityState={{ checked: appearanceMode === mode }}
                onPress={() => void selectAppearanceMode(mode)}
                style={[
                  styles.appearanceOption,
                  { borderColor: colors.controlBorder },
                ]}
              >
                <Text style={{ color: colors.foreground }}>{label}</Text>
                {appearanceMode === mode ? (
                  <Icon name="check" size={18} color={colors.primary} />
                ) : null}
              </Pressable>
            ))}
          </View>
        ) : null}
      </Panel>
      <Panel style={styles.settingsPanel}>
        <SettingsSectionTitle icon="shield" title="الدعم والأمان" />
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            Alert.alert(
              "مركز المساعدة",
              "تواصل مع فريق MenaFlow عبر البريد المخصص للدعم في إعدادات حسابك.",
            )
          }
        >
          <SettingRow icon="help-circle" title="مركز المساعدة" showChevron />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/legal/privacy")}
        >
          <SettingRow icon="shield" title="سياسة الخصوصية" showChevron />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/legal/terms")}
        >
          <SettingRow icon="file-text" title="الشروط والأحكام" showChevron />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/legal/data-deletion")}
        >
          <SettingRow
            icon="trash-2"
            title="حذف بياناتي"
            subtitle="كيف نطلب حذف الحساب وما يُحذف"
            showChevron
          />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            Alert.alert(
              "حول التطبيق",
              "MenaFlow — مساحة عربية لإدارة المحتوى والحسابات الاجتماعية.",
            )
          }
        >
          <SettingRow icon="info" title="حول MenaFlow" showChevron last />
        </Pressable>
      </Panel>
      {onSignOut ? (
        <Panel style={styles.settingsPanel}>
          <SettingsSectionTitle icon="user" title="الجلسة" />
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: signingOut, busy: signingOut }}
            disabled={signingOut}
            onPress={confirmSignOut}
            testID="settings-sign-out"
            style={{ opacity: signingOut ? 0.6 : 1 }}
          >
            <SettingRow
              icon="log-out"
              title={signingOut ? "جارٍ تسجيل الخروج…" : "تسجيل الخروج"}
              subtitle="إنهاء الجلسة على هذا الجهاز"
              danger
              busy={signingOut}
              last
            />
          </Pressable>
        </Panel>
      ) : null}
      <Text style={[styles.version, { color: colors.mutedForeground }]}>
        MenaFlow · الإصدار 1.0
      </Text>
      <CountryPickerModal
        visible={countryPickerOpen}
        selectedCountry={
          (activeWorkspace?.country?.trim().toUpperCase() ||
            "YE") as CountryCode
        }
        businessCountry
        onSelectCountry={(country) => void saveWorkspaceCountry(country)}
        onClose={() => setCountryPickerOpen(false)}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  settingsPanel: { gap: 8 },
  workspaceLoading: { paddingVertical: 16 },
  workspaceMessage: { gap: 10, paddingVertical: 8 },
  workspaceOptions: { gap: 2, borderTopWidth: StyleSheet.hairlineWidth },
  workspaceOption: {
    minHeight: 52,
    flexDirection: "row-reverse",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  workspaceOptionLast: { borderBottomWidth: 0 },
  workspaceCopy: { flex: 1, minWidth: 0, gap: 3 },
  deletionRequest: { gap: 10, paddingTop: 16 },
  deletionRequestAction: { fontSize: 14, fontWeight: "700" },
  sectionHeading: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 2,
  },
  sectionIcon: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  sectionTitle: { fontSize: 15, fontWeight: "800", textAlign: "right" },
  settingRow: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 10,
  },
  settingRowLast: { borderBottomWidth: 0 },
  settingCopy: { flex: 1, minWidth: 0, alignItems: "flex-start", gap: 4 },
  settingTitle: { fontSize: 15, fontWeight: "700", textAlign: "right" },
  settingSubtitle: { fontSize: 14, lineHeight: 20, textAlign: "right" },
  settingIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  version: { textAlign: "center", fontSize: 12 },
  appearanceOptions: {
    gap: 2,
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 4,
    paddingTop: 4,
  },
  appearanceOption: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 6,
  },
  subscriptionLoading: { paddingVertical: 18 },
  subscriptionMessage: { gap: 10, paddingVertical: 8 },
  subscriptionSummary: {
    minHeight: 72,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  subscriptionCopy: { flex: 1, gap: 4 },
  subscriptionPlan: { fontSize: 16, fontWeight: "800", textAlign: "right" },
  subscriptionPrice: { fontSize: 14, fontWeight: "700" },
  subscriptionUsage: { gap: 0, paddingVertical: 8 },
  subscriptionUsageItem: {
    minHeight: 40,
    justifyContent: "center",
    gap: 6,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  subscriptionUsageRowTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  subscriptionProgressTrack: {
    height: 6,
    borderRadius: 3,
    overflow: "hidden",
  },
  subscriptionProgressFill: {
    height: 6,
    borderRadius: 3,
  },
  usageDetailsToggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 2,
  },
  plansHeading: {
    fontSize: 14,
    fontWeight: "700",
    textAlign: "right",
    paddingTop: 4,
  },
  planOption: {
    minHeight: 60,
    gap: 5,
    borderWidth: 1,
    borderRadius: 13,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 7,
  },
  subscriptionNotice: { fontSize: 14, lineHeight: 20, paddingTop: 8 },
  subscriptionRetryButton: {
    minHeight: 44,
    justifyContent: "center",
    alignSelf: "flex-start",
  },
  subscriptionLink: { fontSize: 14, fontWeight: "700" },
});
