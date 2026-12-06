import React from "react";
import { Pressable } from "react-native";
import { Eye, EyeOff } from "lucide-react-native";
import { useAuthTheme } from "@/hooks/useAuthTheme";

/**
 * The eye button that sits inside a password field.
 *
 * The same ten lines were pasted six times — sign-in, four fields on sign-up,
 * and the reset form — and they had already drifted: two of the six announced
 * only "إظهار" (no accessible name while the password was visible), which is
 * exactly the state a screen-reader user is in after pressing it, and one used
 * a different icon size. The label is derived from `visible` here so the two
 * can never disagree again.
 *
 * `hitSlop` is 12: the icon is 18px and the field is the smallest touch target
 * on the screen.
 */
export function PasswordVisibilityToggle({
  visible,
  onToggle,
  size = 18,
}: {
  visible: boolean;
  onToggle: () => void;
  /** Icon size, for the one form that uses a smaller field. */
  size?: number;
}) {
  const theme = useAuthTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={visible ? "إخفاء كلمة المرور" : "إظهار كلمة المرور"}
      accessibilityState={{ selected: visible }}
      onPress={onToggle}
      hitSlop={12}
    >
      {visible ? (
        <EyeOff size={size} color={theme.mutedForeground} />
      ) : (
        <Eye size={size} color={theme.mutedForeground} />
      )}
    </Pressable>
  );
}
