import type { ReactNode } from "react";
import { StyleSheet } from "react-native";
import { useAnimatedProps } from "react-native-reanimated";

import { botSheetMoves } from "../layout/workspace-presentation-context";
import { Coverable } from "./RetainedBotSheet.android";

/** What the bot's sheet shows, unchanged while the sheet moves. */
export function BotSheetPicture(props: { readonly children: ReactNode }) {
  const still = useAnimatedProps(() => ({ still: botSheetMoves.value }));
  return (
    <Coverable animatedProps={still} style={styles.fill}>
      {props.children}
    </Coverable>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
