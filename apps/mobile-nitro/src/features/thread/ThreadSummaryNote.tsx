import { useAtomValue } from "@effect/atom-react";
import { createThreadSummaryAtoms } from "@t3tools/client-runtime/state/thread-summary";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useLocale, useMessages } from "../../i18n/messages.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { colorWithAlpha, useTheme } from "../../ui/theme.ts";

const threadSummaryAtom = createThreadSummaryAtoms({
  summaryAtom: orchestrationEnvironment.v2.threadSummary,
  serverConfigAtom: serverEnvironment.configValueAtom,
  threadShellAtom: environmentThreadShells.threadShellAtom,
});

const ROW_LAYOUT = { paddingLeft: 16, paddingRight: 16, paddingTop: 4, paddingBottom: 12 } as const;
const FRAME_LAYOUT = {
  gap: 8,
  paddingLeft: 12,
  paddingRight: 12,
  paddingTop: 10,
  paddingBottom: 10,
  borderWidth: 1,
} as const;
const LINE_LAYOUT = { flexDirection: "row", alignItems: "center", gap: 6 } as const;
const ACTION_LINE_LAYOUT = { flexDirection: "row", gap: 6 } as const;
const ACTION_TEXT_LAYOUT = { flex: 1 } as const;
const ACTION_ICON_LAYOUT = { paddingTop: 2 } as const;
const SHRINK = { flexShrink: 1 } as const;
const INDICATOR_LAYOUT = { width: 16, height: 16 } as const;

function useThreadSummaryInSight(threadRef: ScopedThreadRef) {
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const language = useLocale();
  const inSight = focused && foreground;
  const answer = useAtomValue(threadSummaryAtom(inSight ? threadRef : null, language));
  const [state, setState] = useState(answer);
  if (answer !== null && state !== answer) setState(answer);
  return state;
}

export function ThreadSummaryNote(props: { readonly threadRef: ScopedThreadRef }) {
  const theme = useTheme();
  const m = useMessages();
  const state = useThreadSummaryInSight(props.threadRef);
  if (state === null || state.type === "none") return null;
  const quietText = colorWithAlpha(theme.foreground, 0.75);
  return (
    <View layout={ROW_LAYOUT}>
      <View
        layout={FRAME_LAYOUT}
        style={{
          background: colorWithAlpha(theme.foreground, 0.08),
          borderColor: colorWithAlpha(theme.muted, 0.5),
          cornerRadius: 12,
        }}
      >
        <View layout={LINE_LAYOUT}>
          <Icon name="text.alignleft" size={12} color={theme.muted} />
          <Text
            fontSize={12}
            fontWeight="medium"
            color={quietText}
            iosRenderer="label"
            layout={SHRINK}
          >
            {m(msg({ context: "thread summary label, heading" })`Summary`)}
          </Text>
        </View>
        {state.type === "writing" ? (
          <View layout={LINE_LAYOUT}>
            <ActivityIndicator layout={INDICATOR_LAYOUT} />
            <Text fontSize={14} color={quietText} iosRenderer="label" layout={SHRINK}>
              {m(
                msg({
                  context: "thread summary label, while it is being written",
                })`Writing summary…`,
              )}
            </Text>
          </View>
        ) : (
          <>
            <Text fontSize={14} color={theme.foreground}>
              {state.summary.text}
            </Text>
            {state.summary.userAction === null ? (
              <View layout={LINE_LAYOUT}>
                <Icon name="checkmark.circle" size={14} color={theme.muted} />
                <Text fontSize={14} color={quietText} iosRenderer="label" layout={SHRINK}>
                  {m(
                    msg({
                      context: "thread summary label, no step waits on the user",
                    })`Nothing left for you`,
                  )}
                </Text>
              </View>
            ) : (
              <View layout={ACTION_LINE_LAYOUT}>
                <View layout={ACTION_ICON_LAYOUT}>
                  <Icon name="person.crop.circle" size={14} color={theme.foreground} />
                </View>
                <Text fontSize={14} fontWeight="bold" color={theme.foreground} iosRenderer="label">
                  {m(
                    msg({
                      context: "thread summary label, before what the user has to do next",
                    })`Your turn`,
                  )}
                </Text>
                <Text fontSize={14} color={theme.foreground} layout={ACTION_TEXT_LAYOUT}>
                  {state.summary.userAction}
                </Text>
              </View>
            )}
          </>
        )}
      </View>
    </View>
  );
}
