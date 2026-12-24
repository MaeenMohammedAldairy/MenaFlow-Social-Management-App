import React from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ArrowRight } from "lucide-react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { navigateBack } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import {
  LEGAL_DOCUMENTS,
  OPERATOR,
  legalTextsComplete,
  type LegalDocumentKey,
} from "@workspace/legal";

export function LegalDocumentScreen({
  document,
}: {
  document: LegalDocumentKey;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const content = LEGAL_DOCUMENTS[document];
  const complete = legalTextsComplete();

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: Math.max(insets.top, 16) + 12,
            paddingBottom: Math.max(insets.bottom, 24) + 16,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="العودة"
          onPress={() => {
            if (router.canGoBack()) router.back();
            else navigateBack("/");
          }}
          style={({ pressed }) => [
            styles.backButton,
            {
              backgroundColor: pressed ? colors.secondary : colors.card,
              borderColor: colors.controlBorder,
            },
          ]}
        >
          <ArrowRight size={18} color={colors.primary} />
          <Text style={[styles.backText, { color: colors.primary }]}>
            العودة
          </Text>
        </Pressable>

        <Text style={[styles.title, { color: colors.foreground }]}>
          {content.title}
        </Text>
        <Text style={[styles.updated, { color: colors.mutedForeground }]}>
          آخر تحديث: {OPERATOR.updatedOn}
        </Text>

        {/*
          Shown in every build, not just development. The point of an unfilled
          operator field is that the document is not publishable yet, and the
          person who most needs to see that is the one doing a production or
          store build — the only audience `__DEV__` excluded. The inline
          `[[…]]` markers alone are too easy to skim past.
        */}
        {!complete ? (
          <View
            accessibilityRole="alert"
            style={[
              styles.notice,
              { backgroundColor: colors.accent, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.noticeTitle, { color: colors.foreground }]}>
              مسودة — تنقصها بيانات المشغّل
            </Text>
            <Text
              style={[styles.noticeText, { color: colors.mutedForeground }]}
            >
              النص يصف ما يفعله النظام فعلاً، لكنه يبقى غير مكتمل حتى تُعبّأ بيانات
              المشغّل القانونية (الاسم والعنوان والبريد) في
              lib/legal/src/documents.ts (ثابت OPERATOR).
            </Text>
          </View>
        ) : null}

        <Text style={[styles.summary, { color: colors.foreground }]}>
          {content.summary}
        </Text>

        {content.sections.map((section) => (
          <View
            key={section.title}
            style={[
              styles.section,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
              {section.title}
            </Text>
            {section.paragraphs.map((paragraph, index) => (
              <Text
                key={index}
                style={[styles.sectionText, { color: colors.mutedForeground }]}
              >
                {paragraph}
              </Text>
            ))}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: {
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
    paddingHorizontal: 20,
    paddingTop: 24,
    paddingBottom: 36,
    gap: 14,
  },
  backButton: {
    minHeight: 44,
    minWidth: 44,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
  },
  backText: { fontSize: 14, fontWeight: "700" },
  title: {
    fontSize: 24,
    lineHeight: 34,
    fontWeight: "900",
    textAlign: "right",
  },
  notice: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 8 },
  noticeTitle: { fontSize: 16, fontWeight: "800", textAlign: "right" },
  noticeText: { fontSize: 14, lineHeight: 22, textAlign: "right" },
  section: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 8 },
  sectionTitle: { fontSize: 16, fontWeight: "800", textAlign: "right" },
  sectionText: { fontSize: 14, lineHeight: 22, textAlign: "right" },
  updated: { fontSize: 13, textAlign: "right" },
  summary: {
    fontSize: 15,
    lineHeight: 24,
    fontWeight: "700",
    textAlign: "right",
  },
});
