import React from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { ArrowLeft } from "lucide-react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { styles } from "./sources-screen-styles";

export interface SourcesSetupFooterProps {
  setupStatusCopy: {
    tone: "ready" | "error" | "attention" | "loading" | "info" | string;
    text: string;
  };
  inOnboarding: boolean;
  showContinueAction: boolean;
  hasConnectedSocialAccount: boolean;
  connectionsPending: boolean;
  connectionsError: boolean;
  onboardingPending: boolean;
  onboardingFailed: boolean;
  completeSetupPending: boolean;
  completeSetupError: boolean;
  progressPending: boolean;
  progressError: boolean;
  progressAction?: "advance" | "skip" | string;
  connectionMutating: boolean;
  onContinue: () => void;
  onSkip: () => void;
  onReturnToDashboard: () => void;
}

export function SourcesSetupFooter({
  setupStatusCopy,
  inOnboarding,
  showContinueAction,
  hasConnectedSocialAccount,
  connectionsPending,
  connectionsError,
  onboardingPending,
  onboardingFailed,
  completeSetupPending,
  completeSetupError,
  progressPending,
  progressError,
  progressAction,
  connectionMutating,
  onContinue,
  onSkip,
  onReturnToDashboard,
}: SourcesSetupFooterProps) {
  const colors = useColors();
  const advancePending =
    completeSetupPending || (progressPending && progressAction === "advance");
  const skipPending = progressPending && progressAction === "skip";
  const anyProgressPending = completeSetupPending || progressPending;
  const continueDisabled =
    !hasConnectedSocialAccount ||
    connectionsError ||
    connectionsPending ||
    onboardingPending ||
    onboardingFailed ||
    anyProgressPending ||
    connectionMutating;
  const skipDisabled =
    anyProgressPending ||
    onboardingPending ||
    onboardingFailed ||
    connectionMutating;
  const hintPalette =
    setupStatusCopy.tone === "ready"
      ? {
          backgroundColor: colors.accent,
          foregroundColor: colors.accentForeground,
          icon: "check-circle" as const,
        }
      : setupStatusCopy.tone === "error"
        ? {
            backgroundColor: colors.destructiveSoft,
            foregroundColor: colors.destructive,
            icon: "alert-circle" as const,
          }
        : setupStatusCopy.tone === "attention"
          ? {
              backgroundColor: colors.warningSoft,
              foregroundColor: colors.warning,
              icon: "alert-circle" as const,
            }
          : {
              backgroundColor: colors.secondary,
              foregroundColor: colors.secondaryForeground,
              icon: "info" as const,
            };
  const primaryForeground = continueDisabled
    ? colors.disabledForeground
    : colors.primaryForeground;
  const secondaryForeground = skipDisabled
    ? colors.disabledForeground
    : colors.foreground;

  return (
    <View style={styles.setupFooter}>
      <View
        accessibilityLiveRegion="polite"
        style={[
          styles.setupHint,
          { backgroundColor: hintPalette.backgroundColor },
        ]}
      >
        {setupStatusCopy.tone === "loading" ? (
          <ActivityIndicator size="small" color={hintPalette.foregroundColor} />
        ) : (
          <Icon
            name={hintPalette.icon}
            size={18}
            color={hintPalette.foregroundColor}
          />
        )}
        <Text
          style={[styles.setupHintText, { color: hintPalette.foregroundColor }]}
        >
          {setupStatusCopy.text}
        </Text>
      </View>
      {(completeSetupError || progressError) && (
        <Text
          accessibilityRole="alert"
          style={[
            styles.error,
            { color: colors.destructive, textAlign: "center" },
          ]}
        >
          تعذر حفظ حالة الإعداد. تحقق من اتصال الإنترنت ثم أعد المحاولة.
        </Text>
      )}
      {showContinueAction ? (
        <View style={styles.setupActionsRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              inOnboarding
                ? "متابعة إلى الأتمتة والردود"
                : "المتابعة إلى لوحة التحكم"
            }
            accessibilityState={{
              disabled: continueDisabled,
              busy: advancePending,
            }}
            disabled={continueDisabled}
            onPress={onContinue}
            style={({ pressed }) => [
              styles.setupPrimary,
              styles.setupActionButton,
              {
                backgroundColor: continueDisabled
                  ? colors.disabled
                  : colors.primary,
                opacity: !continueDisabled && pressed ? 0.9 : 1,
              },
            ]}
          >
            {advancePending ? (
              <ActivityIndicator color={primaryForeground} />
            ) : (
              <>
                <Text
                  style={[
                    styles.setupPrimaryText,
                    { color: primaryForeground },
                  ]}
                >
                  متابعة
                </Text>
                <ArrowLeft size={19} color={primaryForeground} />
              </>
            )}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              inOnboarding
                ? "إكمال الإعداد لاحقًا والانتقال إلى لوحة التحكم"
                : "العودة إلى لوحة التحكم"
            }
            accessibilityState={{
              disabled: skipDisabled,
              busy: skipPending,
            }}
            disabled={skipDisabled}
            onPress={onSkip}
            style={({ pressed }) => [
              styles.setupSecondary,
              styles.setupActionButton,
              {
                borderColor: colors.border,
                backgroundColor: skipDisabled ? colors.disabled : colors.card,
                opacity: !skipDisabled && pressed ? 0.85 : 1,
              },
            ]}
          >
            {skipPending ? (
              <ActivityIndicator color={secondaryForeground} />
            ) : (
              <>
                <Text
                  style={[
                    styles.setupSecondaryText,
                    { color: secondaryForeground },
                  ]}
                >
                  {inOnboarding ? "إكمال لاحقًا" : "لوحة التحكم"}
                </Text>
                <ArrowLeft size={17} color={secondaryForeground} />
              </>
            )}
          </Pressable>
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="العودة إلى لوحة التحكم"
          accessibilityState={{
            disabled: anyProgressPending || connectionMutating,
          }}
          disabled={anyProgressPending || connectionMutating}
          onPress={onReturnToDashboard}
          style={({ pressed }) => [
            styles.setupPrimary,
            {
              backgroundColor:
                anyProgressPending || connectionMutating
                  ? colors.disabled
                  : colors.primary,
              opacity: pressed ? 0.9 : 1,
            },
          ]}
        >
          <Text
            style={[
              styles.setupPrimaryText,
              {
                color:
                  anyProgressPending || connectionMutating
                    ? colors.disabledForeground
                    : colors.primaryForeground,
              },
            ]}
          >
            العودة إلى لوحة التحكم
          </Text>
          <ArrowLeft
            size={18}
            color={
              anyProgressPending || connectionMutating
                ? colors.disabledForeground
                : colors.primaryForeground
            }
          />
        </Pressable>
      )}
    </View>
  );
}
