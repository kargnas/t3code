import {
  botTodoLacksMessage,
  findBotTodoMessage,
  type BotTodo,
} from "@t3tools/client-runtime/state/bot-work";

import { useGT } from "gt-react";
import { MessageSquareTextIcon } from "lucide-react";
import { useRef, useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  useQuietThreadShell,
  useThreadHistory,
  useTimelineVisibleTurnItems,
} from "../../state/entities";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { useBotFileRevision } from "./BotQuestions";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

export interface BotTodoMessageLinks {
  /** The to-do whose message is being looked for, or null. */
  readonly locatingId: string | null;
  /** Whether a search already found no message about the to-do. */
  readonly missed: (todo: BotTodo) => boolean;
  readonly show: (todo: BotTodo) => void;
}

/** Links each to-do to the message it is about, loading the bot's history on the way. */
export function useBotTodoMessageLinks({
  botRef,
  onFound,
  onFailed,
}: {
  readonly botRef: ScopedThreadRef;
  readonly onFound: (item: OrchestrationV2TurnItem) => void;
  readonly onFailed: (message: string) => void;
}): BotTodoMessageLinks {
  const gt = useGT();
  const revision = useBotFileRevision(useQuietThreadShell(botRef));
  const [locatingId, setLocatingId] = useState<string | null>(null);
  const [misses, setMisses] = useState<ReadonlySet<string>>(() => new Set());
  const lastPress = useRef(0);
  // The turn that just ended may have sent the message, so a miss holds only until the next end.
  const missKey = (todo: BotTodo) => JSON.stringify([todo.id, todo.reviewedAt, revision]);
  const show = async (todo: BotTodo) => {
    const press = (lastPress.current += 1);
    setLocatingId(todo.id);
    const search = await findBotTodoMessage({
      registry: appAtomRegistry,
      details: environmentThreadDetails,
      loadEarlier: threadEnvironment.loadEarlierHistory,
      thread: botRef,
      todo,
    });
    if (press !== lastPress.current) return;
    setLocatingId(null);
    if (search._tag === "found") {
      onFound(search.item);
    } else if (search.reason === "missing") {
      setMisses((current) => new Set(current).add(missKey(todo)));
      onFailed(gt`No message about this to-do was found`);
    } else {
      onFailed(gt`Could not load earlier turns. Try again.`);
    }
  };
  return {
    locatingId,
    missed: (todo) => misses.has(missKey(todo)),
    show: (todo) => void show(todo),
  };
}

/** Whether it is known now that there is no message to go to, for a menu that opens. */
export const isBotTodoMessageMissing = (
  botRef: ScopedThreadRef,
  todo: BotTodo,
  links: BotTodoMessageLinks,
): boolean =>
  links.missed(todo) ||
  botTodoLacksMessage({
    todo,
    rows: appAtomRegistry.get(environmentThreadDetails.timelineVisibleTurnItemsAtom(botRef)),
    history: appAtomRegistry.get(environmentThreadDetails.historyAtom(botRef)),
  });

export function ShowBotTodoMessageButton({
  botRef,
  todo,
  links,
  size,
}: {
  readonly botRef: ScopedThreadRef;
  readonly todo: BotTodo;
  readonly links: BotTodoMessageLinks;
  readonly size: "xs" | "micro";
}) {
  const gt = useGT();
  const history = useThreadHistory(botRef);
  // Until the whole conversation is loaded its rows prove nothing, and they change with each answer.
  const rows = useTimelineVisibleTurnItems(history.hasMoreHistory ? null : botRef);
  const missing = links.missed(todo) || botTodoLacksMessage({ todo, rows, history });
  const locating = links.locatingId === todo.id;
  return (
    <SharedTooltipTrigger
      label={
        missing
          ? gt`No message about this to-do was found`
          : gt`Goes to the message that told you the result, or else to the one this to-do came from`
      }
      render={
        <Button
          size={size}
          variant="ghost"
          aria-disabled={missing || undefined}
          aria-busy={locating || undefined}
          onClick={() => {
            if (!missing && !locating) links.show(todo);
          }}
        />
      }
    >
      {locating ? <Spinner /> : <MessageSquareTextIcon aria-hidden />}
      {gt({
        context: "verb, scroll the bot's conversation to the message about a to-do",
      })`Go to related message`}
    </SharedTooltipTrigger>
  );
}
