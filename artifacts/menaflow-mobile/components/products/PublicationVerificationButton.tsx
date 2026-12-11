import React, { useState } from "react";
import { Pressable, StyleSheet } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import {
  verifyFacebookPost,
  type ProductPublicationJob,
} from "@workspace/api-client-react";
import { AppAlert } from "@/components/AppFeedback";
import { CairoText as Text } from "@/components/CairoTypography";
import { useColors } from "@/hooks/useColors";
import { canVerifyProductFacebookPublication } from "@/lib/catalog-card";
import { requestPostsSync } from "@/lib/posts-sync-signal";
import { formatUserErrorMessage } from "@/lib/user-error-message";

/** Verification never sends a post; it only reads Facebook and reconciles history. */
export function PublicationVerificationButton({
  job,
}: {
  job: ProductPublicationJob;
}) {
  const [pending, setPending] = useState(false);
  const queryClient = useQueryClient();
  const colors = useColors();
  if (!canVerifyProductFacebookPublication(job) || !job.postId) return null;
  const verify = async () => {
    if (pending || !job.postId) return;
    setPending(true);
    try {
      const result = await verifyFacebookPost(job.postId);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["product-publication-jobs"],
        }),
        queryClient.invalidateQueries({ queryKey: ["product-catalog"] }),
        queryClient.invalidateQueries({ queryKey: ["catalog-product"] }),
      ]);
      requestPostsSync();
      const message =
        result.status === "found"
          ? "تأكدنا من وجود المنشور وحدّثنا حالته دون إعادة إرساله."
          : result.status === "not-found"
            ? "لم يُعثر على المنشور بعد فحص الصفحة. راجع الصفحة قبل إعادة المحاولة يدويًا."
            : "تعذّر التحقق من النتيجة. راجع اتصال Meta وصلاحيات الصفحة وحاول مجددًا؛ لم يُعَد إرسال المنشور.";
      AppAlert.alert("التحقق من فيسبوك", message);
    } catch (error) {
      AppAlert.alert(
        "تعذّر التحقق من فيسبوك",
        formatUserErrorMessage(
          error,
          "تعذّر التحقق الآن. لم يُعَد إرسال المنشور.",
        ),
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint="يتحقق من النتيجة دون إعادة نشر المحتوى"
      accessibilityState={{ disabled: pending, busy: pending }}
      disabled={pending}
      onPress={() => void verify()}
      style={styles.button}
    >
      <Text
        style={[
          styles.text,
          { color: colors.primary, opacity: pending ? 0.6 : 1 },
        ]}
      >
        {pending ? "جارٍ التحقق…" : "التحقق من نتيجة فيسبوك"}
      </Text>
    </Pressable>
  );
}
const styles = StyleSheet.create({
  button: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center", paddingHorizontal: 8, paddingVertical: 8 },
  text: { fontSize: 13, fontWeight: "700" },
});
