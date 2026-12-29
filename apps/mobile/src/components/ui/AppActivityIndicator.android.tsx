import { NativeThemeHost } from "./NativeThemeHost.android";
import { LoadingIndicator } from "@expo/ui/jetpack-compose";
import { size as composeSize } from "@expo/ui/jetpack-compose/modifiers";
import { use } from "react";
import { StyleSheet, View, type ActivityIndicatorProps } from "react-native";
import { useResolveClassNames, withUniwind } from "uniwind";

import { KeptScreenContext } from "../../features/layout/useKeptScreen";

function AndroidActivityIndicator({
  animating = true,
  color,
  colorClassName: _colorClassName,
  className: _className,
  hidesWhenStopped: _hidesWhenStopped,
  size = "small",
  style,
  ...viewProps
}: ActivityIndicatorProps) {
  const { color: primaryColor } = useResolveClassNames("text-primary");
  const diameter = typeof size === "number" ? size : size === "large" ? 48 : 20;
  const { open } = use(KeptScreenContext);

  return (
    <View
      accessible={animating}
      accessibilityRole="progressbar"
      accessibilityState={{ busy: animating }}
      {...viewProps}
      style={[styles.container, style]}
    >
      <View
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        style={{ width: diameter, height: diameter }}
      >
        {animating && open ? (
          <NativeThemeHost ignoreSafeAreaKeyboardInsets style={{ flex: 1 }}>
            <LoadingIndicator
              color={color ?? primaryColor}
              modifiers={[composeSize(diameter, diameter)]}
            />
          </NativeThemeHost>
        ) : null}
      </View>
    </View>
  );
}

export const AppActivityIndicator = withUniwind(AndroidActivityIndicator);

const styles = StyleSheet.create({
  container: { alignItems: "center", justifyContent: "center" },
});
