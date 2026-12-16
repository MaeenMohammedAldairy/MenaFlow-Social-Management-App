import React from "react";
import { Linking, Pressable, View } from "react-native";
import { router } from "expo-router";
import type { SocialAccountPost } from "@workspace/api-client-react";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { ActionButton, Panel } from "@/components/Ui";
import { ProductMediaThumbnail } from "@/components/products/ProductCatalogTabs";
import { styles } from "@/components/products/product-catalog-styles";
import { useColors } from "@/hooks/useColors";
import { formatArabicDateTime, formatArabicNumber } from "@/lib/formatting";

export type ScanPlatform = "whatsapp" | "facebook" | "instagram";
export type ScanOperation = "messages" | "posts";

export interface ScanAccountOption {
  platform: ScanPlatform;
  accountName: string | null | undefined;
  ready: boolean;
}

export interface ConnectedAccountsScanPanelProps {
  open: boolean;
  onToggleOpen: () => void;
  connectionsPending: boolean;
  connectionsError: boolean;
  scanAccounts: ScanAccountOption[];
  activeScanPlatform: ScanPlatform | null | undefined;
  activeScanAccount: ScanAccountOption | null | undefined;
  activeScanOperation: ScanOperation | null;
  scanPending: boolean;
  analysisSummary: string;
  scannedPosts: SocialAccountPost[];
  extractPending: boolean;
  extractingPostId?: string | null;
  onSelectPlatform: (platform: ScanPlatform) => void;
  onSelectOperation: (operation: ScanOperation) => void;
  onStartScanPosts: (platform: "facebook" | "instagram") => void;
  onExtractPost: (
    platform: "facebook" | "instagram",
    post: SocialAccountPost,
  ) => void;
  onClearScanFeedback: () => void;
  onError: (message: string) => void;
}

export function ConnectedAccountsScanPanel({
  open,
  onToggleOpen,
  connectionsPending,
  connectionsError,
  scanAccounts,
  activeScanPlatform,
  activeScanAccount,
  activeScanOperation,
  scanPending,
  analysisSummary,
  scannedPosts,
  extractPending,
  extractingPostId,
  onSelectPlatform,
  onSelectOperation,
  onStartScanPosts,
  onExtractPost,
  onClearScanFeedback,
  onError,
}: ConnectedAccountsScanPanelProps) {
  const colors = useColors();

  return (
    <>
      <Panel style={styles.scanPanel}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          style={styles.disclosureAction}
          onPress={onToggleOpen}
        >
          <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
            فحص محتوى الحسابات المتصلة
          </Text>
          <Icon
            name={open ? "minus" : "plus"}
            size={16}
            color={colors.primary}
          />
        </Pressable>
        {open ? (
          <>
            <Text style={[styles.helper, { color: colors.mutedForeground }]}>
              اختر الحساب ثم نوع المحتوى الذي تريد مراجعته.
            </Text>
            {connectionsPending ? (
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                جارٍ تحميل الحسابات المتصلة...
              </Text>
            ) : scanAccounts.length ? (
              <View style={styles.scanOptions}>
                {scanAccounts.map((account) => {
                  const selected = activeScanPlatform === account.platform;
                  const platformName =
                    account.platform === "whatsapp"
                      ? "واتساب"
                      : account.platform === "facebook"
                        ? "فيسبوك"
                        : "إنستغرام";
                  return (
                    <Pressable
                      key={account.platform}
                      accessibilityRole="radio"
                      accessibilityState={{
                        checked: selected,
                        disabled: !account.ready,
                      }}
                      disabled={!account.ready || scanPending}
                      onPress={() => onSelectPlatform(account.platform)}
                      style={[
                        styles.scanAccountOption,
                        {
                          borderColor: selected
                            ? colors.primary
                            : colors.border,
                          backgroundColor: selected
                            ? colors.accent
                            : colors.card,
                          opacity: account.ready ? 1 : 0.55,
                        },
                      ]}
                    >
                      <View style={styles.scanAccountCopy}>
                        <Text
                          style={[
                            styles.accountName,
                            { color: colors.foreground },
                          ]}
                        >
                          {platformName}
                        </Text>
                        <Text
                          style={[
                            styles.helper,
                            { color: colors.mutedForeground },
                          ]}
                        >
                          {account.accountName}
                        </Text>
                        {!account.ready ? (
                          <Text
                            style={[styles.helper, { color: colors.warning }]}
                          >
                            تحقق من اتصال الحساب وصلاحياته
                          </Text>
                        ) : null}
                      </View>
                      <View
                        style={[
                          styles.scanRadio,
                          {
                            borderColor: selected
                              ? colors.primary
                              : colors.border,
                            backgroundColor: selected
                              ? colors.primary
                              : "transparent",
                          },
                        ]}
                      >
                        {selected ? (
                          <Icon
                            name="check"
                            size={12}
                            color={colors.primaryForeground}
                          />
                        ) : null}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            ) : connectionsError ? (
              <Text
                accessibilityRole="alert"
                style={[styles.helper, { color: colors.destructive }]}
              >
                تعذر تحميل الحسابات المتصلة. أعد المحاولة أو تحقق من صفحة
                المصادر.
              </Text>
            ) : (
              <View style={styles.scanEmpty}>
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  اربط حساب واتساب أو فيسبوك أو إنستغرام لبدء الفحص.
                </Text>
                <ActionButton
                  label="إدارة الحسابات المتصلة"
                  icon="link"
                  secondary
                  onPress={() => router.push("/(tabs)/more/accounts")}
                />
              </View>
            )}
            {activeScanAccount ? (
              <>
                <Text style={[styles.scanLabel, { color: colors.foreground }]}>
                  نوع الفحص
                </Text>
                <View style={styles.scanOperations}>
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityState={{
                      checked: activeScanOperation === "messages",
                      disabled:
                        activeScanPlatform !== "whatsapp" ||
                        !activeScanAccount.ready,
                    }}
                    disabled={
                      activeScanPlatform !== "whatsapp" ||
                      !activeScanAccount.ready
                    }
                    onPress={() => onSelectOperation("messages")}
                    style={[
                      styles.scanOperation,
                      {
                        borderColor:
                          activeScanOperation === "messages"
                            ? colors.primary
                            : colors.border,
                        backgroundColor:
                          activeScanOperation === "messages"
                            ? colors.accent
                            : colors.card,
                        opacity: activeScanPlatform === "whatsapp" ? 1 : 0.55,
                      },
                    ]}
                  >
                    <Icon
                      name="message-circle"
                      size={18}
                      color={colors.primary}
                    />
                    <View style={styles.scanAccountCopy}>
                      <Text
                        style={[
                          styles.accountName,
                          { color: colors.foreground },
                        ]}
                      >
                        فحص رسائل واتساب
                      </Text>
                      <Text
                        style={[
                          styles.helper,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        اختر مجموعة الرسائل من المصادر وأضفها إلى مراجعة
                        المنتجات.
                      </Text>
                    </View>
                  </Pressable>
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityState={{
                      checked: activeScanOperation === "posts",
                      disabled:
                        activeScanPlatform === "whatsapp" ||
                        !activeScanAccount.ready,
                    }}
                    disabled={
                      activeScanPlatform === "whatsapp" ||
                      !activeScanAccount.ready
                    }
                    onPress={() => onSelectOperation("posts")}
                    style={[
                      styles.scanOperation,
                      {
                        borderColor:
                          activeScanOperation === "posts"
                            ? colors.primary
                            : colors.border,
                        backgroundColor:
                          activeScanOperation === "posts"
                            ? colors.accent
                            : colors.card,
                        opacity: activeScanPlatform === "whatsapp" ? 0.55 : 1,
                      },
                    ]}
                  >
                    <Icon name="file-text" size={18} color={colors.primary} />
                    <View style={styles.scanAccountCopy}>
                      <Text
                        style={[
                          styles.accountName,
                          { color: colors.foreground },
                        ]}
                      >
                        فحص المنشورات
                      </Text>
                      <Text
                        style={[
                          styles.helper,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        جلب أحدث 25 منشورًا من حساب Meta للمراجعة.
                      </Text>
                    </View>
                  </Pressable>
                </View>
                <ActionButton
                  label={
                    activeScanOperation === "messages"
                      ? "اختيار رسائل واتساب من مصادر البيانات"
                      : scanPending
                        ? "جارٍ جلب المنشورات..."
                        : "بدء فحص المنشورات"
                  }
                  icon="refresh-cw"
                  disabled={!activeScanAccount.ready || scanPending}
                  onPress={() => {
                    onClearScanFeedback();
                    if (activeScanOperation === "messages") {
                      router.push("/(tabs)/more/sources");
                    } else if (
                      activeScanPlatform === "facebook" ||
                      activeScanPlatform === "instagram"
                    ) {
                      onStartScanPosts(activeScanPlatform);
                    }
                  }}
                />
              </>
            ) : null}
          </>
        ) : null}
      </Panel>
      {open && analysisSummary ? (
        <Text style={[styles.helper, { color: colors.primary }]}>
          {analysisSummary}
        </Text>
      ) : null}
      {open
        ? scannedPosts.map((post) => (
            <Panel key={post.id} style={styles.scannedPost}>
              <View style={styles.scannedPostHeader}>
                <Text
                  style={[styles.accountName, { color: colors.foreground }]}
                >
                  {post.publishedAt
                    ? (formatArabicDateTime(post.publishedAt) ?? "منشور حديث")
                    : "منشور حديث"}
                </Text>
                {post.url ? (
                  <Pressable
                    accessibilityRole="link"
                    accessibilityLabel="فتح المنشور على المنصة"
                    onPress={() => {
                      void Linking.openURL(post.url!).catch(() =>
                        onError("تعذر فتح رابط المنشور."),
                      );
                    }}
                    style={styles.scanPostLink}
                  >
                    <Icon
                      name="external-link"
                      size={16}
                      color={colors.primary}
                    />
                  </Pressable>
                ) : null}
              </View>
              {post.text ? (
                <Text
                  numberOfLines={5}
                  style={[styles.description, { color: colors.foreground }]}
                >
                  {post.text}
                </Text>
              ) : (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  لا يحتوي المنشور على نص.
                </Text>
              )}
              {post.imageUrl ? (
                <ProductMediaThumbnail
                  uri={post.imageUrl}
                  label="وسائط المنشور"
                />
              ) : null}
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                الإعجابات: {formatArabicNumber(post.likes ?? 0)} · التعليقات:{" "}
                {formatArabicNumber(post.comments ?? 0)}
              </Text>
              <ActionButton
                label={
                  extractPending && extractingPostId === post.id
                    ? "جارٍ استخراج البيانات..."
                    : "استخراج كمسودة"
                }
                icon="file-plus"
                disabled={!post.text.trim() || extractPending}
                onPress={() => {
                  onError("");
                  if (
                    activeScanPlatform === "facebook" ||
                    activeScanPlatform === "instagram"
                  ) {
                    onExtractPost(activeScanPlatform, post);
                  }
                }}
              />
              {post.text.trim() ? (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  يعتمد الاستخراج على نص المنشور فقط؛ راجع الصورة يدويًا.
                </Text>
              ) : (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  لا يمكن استخراج بيانات المنتج تلقائيًا من منشور بلا نص.
                </Text>
              )}
            </Panel>
          ))
        : null}
    </>
  );
}
