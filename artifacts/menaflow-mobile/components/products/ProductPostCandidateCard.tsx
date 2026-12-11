import { View } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { ActionButton } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { ProductMediaThumbnail } from "@/components/products/ProductCatalogTabs";
import { styles } from "@/components/products/product-catalog-styles";
import type { ProductCandidate } from "@/lib/product-catalog-api";

export function ProductPostCandidateCard({
  post,
  importing,
  pendingPostId,
  onImport,
}: {
  post: ProductCandidate;
  importing: boolean;
  pendingPostId: string | null;
  onImport: (postId: string) => void;
}) {
  const colors = useColors();

  return (
    <View
      style={[
        styles.candidate,
        {
          backgroundColor: colors.background,
          borderColor: colors.border,
        },
      ]}
    >
      <Text style={[styles.productName, { color: colors.foreground }]}>
        {post.title || "منشور بدون عنوان"}
      </Text>
      {post.body ? (
        <Text
          numberOfLines={3}
          style={[styles.description, { color: colors.mutedForeground }]}
        >
          {post.body}
        </Text>
      ) : null}
      {post.mediaPreviews.length ? (
        <View
          accessibilityLabel={`وسائط المنشور، ${post.mediaPreviews.length} عنصر`}
          style={styles.productMediaList}
        >
          {post.mediaPreviews.slice(0, 4).map((media) =>
            media.mediaType === "image" ? (
              <ProductMediaThumbnail
                key={media.id}
                uri={media.url}
                label="معاينة وسيط المنشور"
              />
            ) : (
              <View
                key={media.id}
                style={[
                  styles.productMediaThumbnail,
                  styles.productVideoPlaceholder,
                  { backgroundColor: colors.accent },
                ]}
              >
                <Icon name="play" size={22} color={colors.primary} />
              </View>
            ),
          )}
        </View>
      ) : null}
      <ActionButton
        label={
          importing && pendingPostId === post.id
            ? "جارٍ إنشاء المسودة..."
            : "استخراج بيانات المنتج واستيراده"
        }
        icon="file-plus"
        disabled={importing}
        onPress={() => onImport(post.id)}
      />
    </View>
  );
}
