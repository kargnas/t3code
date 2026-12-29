import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { NativeStackView } from "@react-navigation/native-stack";
import { requireNativeView } from "expo";
import type { ComponentProps, ReactElement } from "react";
import { StyleSheet, View, type ViewProps } from "react-native";
import Animated, { useAnimatedProps } from "react-native-reanimated";

import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { botTargetAtom } from "../../state/bot";
import { KeyboardElsewhereContext } from "../keyboard/useSoftKeyboardShowing";
import { KeptScreenContext, useKeptScreen } from "../layout/useKeptScreen";
import { botSheetAway } from "../layout/workspace-presentation-context";
import { BOT_SHEET_ROUTE, botSheetParams } from "./bot-navigation";
import { botSheetRegistry } from "./botSheetUpdates";

type StackProps = ComponentProps<typeof NativeStackView>;
type Descriptor = StackProps["descriptors"][string];

export const Coverable = Animated.createAnimatedComponent(
  requireNativeView<
    ViewProps & {
      readonly shownHeight?: number;
      readonly still?: boolean;
      readonly inert?: boolean;
    }
  >("T3Coverable"),
);

export function RetainedBotSheet(props: {
  readonly opened: Descriptor | null;
  readonly describe: StackProps["describe"];
}) {
  const { opened, describe } = props;
  const open = opened !== null;
  const target = useAtomValue(botTargetAtom);
  const { screen, opening } = useKeptScreen<Descriptor["route"]>({
    opened: opened && opened.route,
    next: target && {
      key: "ClosedBotSheet",
      name: BOT_SHEET_ROUTE,
      params: botSheetParams(target),
    },
    render: (route) => (opened ?? describe(route, true)).render() as ReactElement,
  });
  const shown = useAnimatedProps(() => ({
    shownHeight: botSheetAway.value ? 0 : Number.MAX_SAFE_INTEGER,
  }));
  if (screen === null) return null;
  return (
    <RegistryContext.Provider value={botSheetRegistry}>
      <KeptScreenContext value={{ open, opening }}>
        <KeyboardElsewhereContext value={!open}>
          <NativeWorkspaceTabActivityContext value={{ active: open, isActive: () => open }}>
            <View
              // Flattened and unflattened as `pointerEvents` changes, it would attach every view inside anew.
              collapsable={false}
              pointerEvents={open ? "box-none" : "none"}
              style={StyleSheet.absoluteFill}
            >
              <Coverable animatedProps={shown} inert={!open} style={styles.fill}>
                {screen}
              </Coverable>
            </View>
          </NativeWorkspaceTabActivityContext>
        </KeyboardElsewhereContext>
      </KeptScreenContext>
    </RegistryContext.Provider>
  );
}

const styles = StyleSheet.create({
  // Only a clipping view keeps the reach of the moved sheet from its ancestors. React Native lays
  // the whole window out again whenever the reach of its first view changes.
  fill: { flex: 1, overflow: "hidden" },
});
