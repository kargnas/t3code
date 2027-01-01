import { useAtomValue } from "@effect/atom-react";
import { createThreadSummaryAtoms } from "@t3tools/client-runtime/state/thread-summary";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useIsFocused } from "@react-navigation/native";
import { useGT, useLocale } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAppActive } from "../../lib/appState";
import { orchestrationEnvironment } from "../../state/orchestration";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";

const threadSummaryAtom = createThreadSummaryAtoms({
  summaryAtom: orchestrationEnvironment.v2.threadSummary,
  serverConfigAtom: serverEnvironment.configValueAtom,
  threadShellAtom: environmentThreadShells.threadShellAtom,
});

function useThreadSummaryInSight(threadRef: ScopedThreadRef) {
  const screenIsFocused = useIsFocused();
  const appIsActive = useAppActive();
  const language = useLocale();
  const inSight = screenIsFocused && appIsActive;
  const answer = useAtomValue(threadSummaryAtom(inSight ? threadRef : null, language));
  const [state, setState] = useState(answer);
  if (answer !== null && state !== answer) setState(answer);
  return state;
}

export function ThreadSummaryNote(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const state = useThreadSummaryInSight(props.threadRef);
  if (state === null || state.type === "none") return null;
  return (
    <View className="mb-3 gap-2 rounded-xl border border-foreground-muted/50 bg-foreground/8 px-3 py-2.5">
      <View className="flex-row items-center gap-1.5">
        <SymbolView
          name="text.alignleft"
          size={12}
          tintColorClassName="accent-foreground-muted"
          type="monochrome"
        />
        <Text
          accessibilityRole="header"
          className="shrink font-t3-medium text-xs text-foreground/75"
        >
          {gt({ context: "thread summary label, heading" })`Summary`}
        </Text>
      </View>
      {state.type === "writing" ? (
        <View className="flex-row items-center gap-2">
          <AppActivityIndicator size="small" accessible={false} />
          <Text className="shrink text-sm text-foreground/75">
            {gt({ context: "thread summary label, while it is being written" })`Writing summary…`}
          </Text>
        </View>
      ) : (
        <>
          <Text selectable className="text-sm text-foreground">
            {state.summary.text}
          </Text>
          {state.summary.userAction === null ? (
            <View className="flex-row items-center gap-1.5">
              <SymbolView
                name="checkmark.circle"
                size={14}
                tintColorClassName="accent-foreground-muted"
                type="monochrome"
              />
              <Text className="shrink text-sm text-foreground/75">
                {gt({
                  context: "thread summary label, no step waits on the user",
                })`Nothing left for you`}
              </Text>
            </View>
          ) : (
            <View className="flex-row gap-1.5">
              <View className="pt-0.5">
                <SymbolView
                  name="person.crop.circle"
                  size={14}
                  tintColorClassName="accent-foreground"
                  type="monochrome"
                />
              </View>
              <Text selectable className="min-w-0 flex-1 text-sm text-foreground">
                <Text className="font-t3-bold">
                  {gt({
                    context: "thread summary label, before what the user has to do next",
                  })`Your turn`}
                </Text>
                {"  "}
                {state.summary.userAction}
              </Text>
            </View>
          )}
        </>
      )}
    </View>
  );
}
