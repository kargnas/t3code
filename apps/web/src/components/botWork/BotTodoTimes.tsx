import {
  addedAgo,
  formatRelativeTimeSentence,
  workedAgo,
  type RelativeTimeSentence,
} from "@t3tools/client-runtime/relative-time";
import { botTodoShowsTimes, type BotTodo } from "@t3tools/client-runtime/state/bot-work";
import { useGT, useMessages } from "gt-react";
import { CalendarPlusIcon, HammerIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/**
 * When an unclosed to-do was added and when it was last worked on. A time the bot folder has
 * not recorded leaves its place empty.
 */
export function BotTodoTimes({
  todo,
  className,
}: {
  readonly todo: Pick<BotTodo, "status" | "createdAt" | "workedAt">;
  readonly className?: string;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  if (!botTodoShowsTimes(todo)) return null;
  return (
    <span
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground tabular-nums",
        className,
      )}
    >
      {todo.createdAt === null ? null : (
        <TodoTime
          at={todo.createdAt}
          sentence={addedAgo}
          label={gt({
            context: "tooltip, the date and time a to-do was added",
          })`Added ${{ time: formatDateTimeTimestamp(todo.createdAt, timestampFormat) }}`}
        >
          <CalendarPlusIcon aria-hidden className="size-3 shrink-0" />
        </TodoTime>
      )}
      {todo.workedAt === null ? null : (
        <TodoTime
          at={todo.workedAt}
          sentence={workedAgo}
          label={gt({
            context: "tooltip, the date and time a to-do was last worked on",
          })`Last worked on ${{ time: formatDateTimeTimestamp(todo.workedAt, timestampFormat) }}`}
        >
          <HammerIcon aria-hidden className="size-3 shrink-0" />
        </TodoTime>
      )}
    </span>
  );
}

function TodoTime(props: {
  readonly at: string;
  readonly sentence: RelativeTimeSentence;
  readonly label: string;
  readonly children: ReactNode;
}) {
  const m = useMessages();
  const nowMinute = useNowMinute();
  return (
    <SharedTooltipTrigger
      label={props.label}
      render={
        <time dateTime={props.at} className="inline-flex items-center gap-1 whitespace-nowrap" />
      }
    >
      {props.children}
      {formatRelativeTimeSentence(props.at, props.sentence, m, Date.parse(`${nowMinute}:00.000Z`))}
    </SharedTooltipTrigger>
  );
}
