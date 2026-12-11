import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useAuth } from "@clerk/expo";
import { useQuery } from "@tanstack/react-query";
import { getWhatsAppAutoReplySettings } from "@workspace/api-client-react";
import { BrandHeader, Page, Panel, StatusPill } from "@/components/Ui";
import { CairoText as Text } from "@/components/CairoTypography";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { useWorkspace } from "@/context/WorkspaceContext";
import { isLocalAuthDisabled } from "@/constants/auth";
import {
  getMetaAutoReplySettings,
  type MetaInboxPlatform,
} from "@/lib/meta-inbox-api";
import { MetaAutoReplySettingsPanel } from "@/components/inbox/MetaAutoReplySettingsPanel";
import { platformLabel } from "@/lib/content-utils";
import {
  WHATSAPP_WORKING_MESSAGE,
  whatsAppFunctionalStatus,
} from "@/lib/whatsapp-functional-status";
import { WhatsAppReplyPanel } from "../whatsapp-setup";

type ReplyChannel = MetaInboxPlatform | "whatsapp";
type ChannelStatus = { label: string; tone: "green" | "amber" | "muted" };
type ChannelCardState = { status: ChannelStatus; hint: string };

const channelOrder: ReplyChannel[] = ["facebook", "instagram", "whatsapp"];

export default function ReplySettingsScreen() {
  if (isLocalAuthDisabled) {
    return <ReplySettingsContent userId={null} />;
  }
  return <AuthenticatedReplySettings />;
}

function AuthenticatedReplySettings() {
  const { userId } = useAuth();
  return <ReplySettingsContent userId={userId ?? null} />;
}

function ReplySettingsContent({ userId }: { userId: string | null }) {
  const colors = useColors();
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const params = useLocalSearchParams<{
    channel?: string;
    tab?: string;
    returnTo?: string;
  }>();
  // Older links use ?tab=whatsapp | ?tab=meta; both open a channel card.
  const requested = params.channel ?? params.tab;
  const [openChannel, setOpenChannel] = useState<ReplyChannel | null>(
    requested === "whatsapp"
      ? "whatsapp"
      : requested === "facebook" || requested === "instagram"
        ? requested
        : requested === "meta"
          ? "facebook"
          : null,
  );

  useEffect(() => {
    if (
      requested === "whatsapp" ||
      requested === "facebook" ||
      requested === "instagram"
    ) {
      setOpenChannel(requested);
    } else if (requested === "meta") {
      setOpenChannel("facebook");
    }
  }, [requested]);

  const metaSettings = useQuery({
    queryKey: ["meta-auto-reply-settings", userId ?? "local", activeWorkspaceId],
    queryFn: getMetaAutoReplySettings,
    enabled: scopeReady && (isLocalAuthDisabled || Boolean(userId)),
    retry: false,
    meta: { suppressGlobalServerError: true },
  });
  const whatsAppSettings = useQuery({
    queryKey: ["whatsappAutoReplySettings", userId ?? "local", activeWorkspaceId],
    queryFn: getWhatsAppAutoReplySettings,
    enabled: scopeReady && (isLocalAuthDisabled || Boolean(userId)),
    retry: false,
    meta: { suppressGlobalServerError: true },
  });

  const metaCardState = (platform: MetaInboxPlatform): ChannelCardState => {
    const data = metaSettings.data;
    const enabled =
      platform === "facebook"
        ? Boolean(
            data?.settings?.facebookMessagesEnabled ||
            data?.settings?.facebookCommentsEnabled,
          )
        : Boolean(
            data?.settings?.instagramMessagesEnabled ||
            data?.settings?.instagramCommentsEnabled,
          );
    const connected = data?.readiness?.[platform]?.connected === true;
    const label = platformLabel(platform);
    if (metaSettings.isPending) {
      return {
        status: { label: "جارٍ التحقق", tone: "muted" },
        hint: `جارٍ التحقق من حالة ${label}.`,
      };
    }
    if (metaSettings.isError) {
      return {
        status: { label: "تعذر التحقق", tone: "amber" },
        hint: `تعذر التحقق من حالة ${label}.`,
      };
    }
    if (!connected) {
      return {
        status: { label: "غير متصل", tone: "amber" },
        hint: `اربط حساب ${label} من شاشة القنوات قبل إعداد الردود.`,
      };
    }
    if (!enabled) {
      return {
        status: { label: "متوقف", tone: "muted" },
        hint: "الرد الآلي متوقف.",
      };
    }
    // Enabled is only half the story: if nothing has ever arrived from this
    // platform the replies cannot happen, and the card has to say so.
    const inbound = data?.inbound;
    if (inbound && !inbound.deliveryConfirmed) {
      return {
        status: { label: "مفعّل بلا استقبال", tone: "amber" },
        hint: `الردود مفعّلة لكن لم يصل أي تفاعل إلى الخادم بعد. افتح بطاقة ${label} لمعرفة السبب وإصلاحه.`,
      };
    }
    if (inbound && (inbound.inboxCountByPlatform[platform] ?? 0) === 0) {
      return {
        status: { label: "مفعّل", tone: "green" },
        hint: `الرد على ${label} مفعّل، ولم تصل تفاعلات لهذه المنصة تحديدًا بعد.`,
      };
    }
    return {
      status: { label: "مفعّل", tone: "green" },
      hint: `الرد على رسائل وتعليقات ${label} مفعّل.`,
    };
  };

  const whatsAppConnected = whatsAppSettings.data?.connected === true;
  const whatsAppFunctional = whatsAppFunctionalStatus({
    connected: whatsAppConnected,
    inbound: whatsAppSettings.data?.inbound,
  });
  const whatsAppCardState: ChannelCardState = whatsAppSettings.isPending
    ? {
        status: { label: "جارٍ التحقق", tone: "muted" },
        hint: "جارٍ التحقق من حالة واتساب.",
      }
    : whatsAppSettings.isError
      ? {
          status: { label: "تعذر التحقق", tone: "amber" },
          hint: "تعذر التحقق من حالة واتساب.",
        }
      : !whatsAppConnected
        ? {
            status: { label: "غير متصل", tone: "amber" },
            hint: "اربط حساب واتساب من شاشة القنوات قبل إعداد الردود.",
          }
        : whatsAppSettings.data?.settings?.enabled
          ? whatsAppFunctional.tone === "amber"
            ? {
                status: { label: whatsAppFunctional.label, tone: "amber" },
                hint: whatsAppFunctional.message,
              }
            : {
                status: { label: "مفعّل", tone: "green" },
                hint: `${WHATSAPP_WORKING_MESSAGE}.`,
              }
          : {
              status: { label: "متوقف", tone: "muted" },
              hint: "الرد الآلي متوقف.",
            };

  const toggleChannel = (channel: ReplyChannel) =>
    setOpenChannel((current) => (current === channel ? null : channel));
  const inSetupFlow =
    params.returnTo === "setup" || params.returnTo === "connect-accounts";

  return (
    <Page>
      <BrandHeader
        title="الرد الآلي"
        subtitle="أدِر الردود الذكية التلقائية على فيسبوك وإنستغرام وواتساب من مكان واحد."
        back={
          // Arriving from the setup funnel must not drop the user in the inbox
          // when there is no navigation stack entry to pop (e.g. web reload).
          params.returnTo === "setup"
            ? { href: "/setup", label: "العودة إلى خطوة الأتمتة" }
            : params.returnTo === "connect-accounts"
              ? { href: "/connect-accounts", label: "العودة إلى ربط الحسابات" }
              : { href: "/(tabs)/inbox", label: "العودة إلى المحادثات" }
        }
      />

      {channelOrder.map((channel) => {
        const card =
          channel === "whatsapp"
            ? {
                title: "واتساب",
                platforms: ["whatsapp"] as const,
                state: whatsAppCardState,
                note: whatsAppSettings.data?.phoneNumber ?? null,
                connectHref:
                  !whatsAppSettings.isPending &&
                  !whatsAppSettings.isError &&
                  !whatsAppConnected
                    ? inSetupFlow
                      ? ("/connect-accounts" as const)
                      : ("/(tabs)/more/sources" as const)
                    : null,
              }
            : {
                title: platformLabel(channel),
                platforms: [channel] as const,
                state: metaCardState(channel),
                note: null,
                connectHref:
                  !metaSettings.isPending &&
                  !metaSettings.isError &&
                  metaSettings.data?.readiness?.[channel]?.connected !== true
                    ? inSetupFlow
                      ? ("/connect-accounts" as const)
                      : ("/(tabs)/more/accounts" as const)
                    : null,
              };
        return (
          <View key={channel} style={styles.channel}>
            <ChannelCard
              title={card.title}
              platforms={[...card.platforms]}
              status={card.state.status}
              note={card.note}
              expanded={openChannel === channel}
              onToggle={() => toggleChannel(channel)}
              hint={card.state.hint}
              connectHref={card.connectHref}
            >
              {channel === "whatsapp" ? (
                <WhatsAppReplyPanel returnTo={params.returnTo} embedded />
              ) : (
                <MetaAutoReplySettingsPanel
                  userId={userId}
                  platform={channel}
                />
              )}
            </ChannelCard>
          </View>
        );
      })}
    </Page>
  );
}

function ChannelCard({
  title,
  platforms,
  status,
  note,
  expanded,
  onToggle,
  hint,
  connectHref,
  children,
}: {
  title: string;
  platforms: Array<"facebook" | "instagram" | "whatsapp">;
  status: ChannelStatus;
  note?: string | null;
  expanded: boolean;
  onToggle: () => void;
  hint: string;
  connectHref:
    | "/connect-accounts"
    | "/(tabs)/more/accounts"
    | "/(tabs)/more/sources"
    | null;
  children: React.ReactNode;
}) {
  const colors = useColors();
  return (
    <>
      <Panel style={styles.card}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${expanded ? "طي" : "إظهار"} إعدادات ${title}`}
          accessibilityState={{ expanded }}
          onPress={onToggle}
          style={({ pressed }) => [
            styles.cardHeader,
            { opacity: pressed ? 0.78 : 1 },
          ]}
        >
          <View style={styles.cardHeading}>
            <View style={styles.cardIcons}>
              {platforms.map((platform) => (
                <SocialPlatformIcon
                  key={platform}
                  platform={platform}
                  size={22}
                />
              ))}
            </View>
            <View style={styles.cardCopy}>
              <Text style={[styles.cardTitle, { color: colors.foreground }]}>
                {title}
              </Text>
              {note ? (
                <Text
                  numberOfLines={1}
                  style={[
                    styles.cardNote,
                    {
                      color: colors.mutedForeground,
                      writingDirection: /^[+\d]/.test(note.trim())
                        ? "ltr"
                        : "rtl",
                    },
                  ]}
                >
                  {note}
                </Text>
              ) : null}
            </View>
          </View>
          {/* StatusPill aligns itself to the start of its parent; inside this
              centred header row that pins it to the top of the card. */}
          <StatusPill
            label={status.label}
            tone={status.tone}
            style={styles.cardStatus}
          />
          <Icon
            name={expanded ? "chevron-up" : "chevron-down"}
            size={18}
            color={colors.mutedForeground}
          />
        </Pressable>
      </Panel>
      <View style={styles.statusRow}>
        <Text style={[styles.statusLine, { color: colors.mutedForeground }]}>
          {hint}
        </Text>
        {connectHref ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`ربط ${title} الآن`}
            hitSlop={10}
            onPress={() => router.push(connectHref)}
            style={({ pressed }) => [
              styles.connectInlineButton,
              {
                borderColor: colors.primary,
                backgroundColor: colors.accent,
                opacity: pressed ? 0.76 : 1,
              },
            ]}
          >
            <Icon name="link-2" size={14} color={colors.accentForeground} />
            <Text
              style={[
                styles.connectInlineLabel,
                { color: colors.accentForeground },
              ]}
            >
              ربط الآن
            </Text>
          </Pressable>
        ) : null}
      </View>
      {/* One editor at a time: each Meta editor drafts the whole shared object. */}
      {expanded ? <View style={styles.cardBody}>{children}</View> : null}
    </>
  );
}

const styles = StyleSheet.create({
  channel: { gap: 10 },
  card: { paddingVertical: 4 },
  cardHeader: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  cardHeading: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10 },
  cardStatus: { alignSelf: "center" },
  cardIcons: { flexDirection: "row", alignItems: "center", gap: 4 },
  cardCopy: { flexShrink: 1, gap: 2 },
  cardTitle: { fontSize: 15, fontWeight: "800", textAlign: "right" },
  cardNote: { fontSize: 14, textAlign: "right" },
  cardBody: { gap: 10 },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 4,
  },
  statusLine: {
    flex: 1,
    fontSize: 13,
    lineHeight: 20,
    textAlign: "right",
  },
  connectInlineButton: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
  },
  connectInlineLabel: {
    fontSize: 12,
    fontWeight: "800",
  },
});
