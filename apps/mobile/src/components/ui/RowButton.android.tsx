import { Pressable, Text } from "react-native";

import { useScaledTextRole } from "../../features/settings/appearance/useScaledTextRole";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import type { RowButtonProps } from "./RowButton";
import { useControlTheme } from "./useControlTheme";

/**
 * Looks like `Button`, whose every Compose button is a host of its own that also reports its size
 * back after it is laid out. Three of them took a list row most of its time to appear.
 */
export function RowButton(props: RowButtonProps) {
  const { colors } = useControlTheme();
  const typography = useScaledTextRole("footnote");
  const filled = props.tone === "primary";
  const contentColor = colors[filled ? "--color-primary-foreground" : "--color-primary-text"];
  const containerColor = filled ? colors["--color-primary"] : "transparent";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityHint={props.accessibilityHint}
      disabled={props.disabled}
      onPress={props.onPress}
      android_ripple={{ color: themeColorWithAlpha(contentColor, 0.1) }}
      style={{
        minHeight: 48,
        minWidth: 58,
        paddingHorizontal: filled ? 24 : 12,
        paddingVertical: 8,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 999,
        overflow: "hidden",
        backgroundColor: props.disabled ? colors["--color-subtle-strong"] : containerColor,
        opacity: props.disabled ? 0.5 : 1,
        ...(props.fullWidth ? { width: "100%" } : { alignSelf: "flex-start" }),
      }}
    >
      <Text
        style={{
          ...typography,
          color: props.disabled ? colors["--color-foreground-muted"] : contentColor,
          fontWeight: "500",
          includeFontPadding: false,
        }}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
