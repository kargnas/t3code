import {
  addedAgo,
  formatRelativeTimeSentence,
  workedAgo,
} from "@t3tools/client-runtime/relative-time";
import { botTodoShowsTimes, type BotTodo } from "@t3tools/client-runtime/state/bot-work";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";

export interface BotTodoTimeLabels {
  readonly added: string | null;
  readonly worked: string | null;
}

/**
 * When an unclosed to-do was added and when it was last worked on, in words. Null when the bot
 * folder has recorded neither, and a null time leaves its place empty.
 */
export function useBotTodoTimeLabels(
  todo: Pick<BotTodo, "status" | "createdAt" | "workedAt">,
): BotTodoTimeLabels | null {
  const m = useMessages();
  const shown = botTodoShowsTimes(todo);
  const nowMs = useNowMinuteMs(shown);
  if (!shown) return null;
  return {
    added:
      todo.createdAt === null
        ? null
        : formatRelativeTimeSentence(todo.createdAt, addedAgo, m, nowMs),
    worked:
      todo.workedAt === null
        ? null
        : formatRelativeTimeSentence(todo.workedAt, workedAgo, m, nowMs),
  };
}

export function BotTodoTimeLabelsRow({ labels }: { readonly labels: BotTodoTimeLabels | null }) {
  if (labels === null) return null;
  return (
    <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
      {labels.added === null ? null : (
        <TimeLabel symbol="calendar.badge.plus" label={labels.added} />
      )}
      {labels.worked === null ? null : <TimeLabel symbol="hammer" label={labels.worked} />}
    </View>
  );
}

export function BotTodoTimes({
  todo,
}: {
  readonly todo: Pick<BotTodo, "status" | "createdAt" | "workedAt">;
}) {
  return <BotTodoTimeLabelsRow labels={useBotTodoTimeLabels(todo)} />;
}

function TimeLabel(props: { readonly symbol: AppSymbolName; readonly label: string }) {
  return (
    <View className="flex-row items-center gap-1">
      <SymbolView name={props.symbol} size={12} tintColorClassName="accent-icon-subtle" />
      <Text textRole="label" className="tabular-nums text-foreground-muted">
        {props.label}
      </Text>
    </View>
  );
}
