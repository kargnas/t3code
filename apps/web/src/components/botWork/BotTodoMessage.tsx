import { useAtomValue } from "@effect/atom-react";
import {
  botTodoMessageLabel,
  findBotTodoMessage,
  type BotTodo,
} from "@t3tools/client-runtime/state/bot-work";

import { type M, msg, useGT, useMessages } from "gt-react";
import { MessageSquareTextIcon } from "lucide-react";
import { useRef, useState } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { getClientSettings } from "../../hooks/useSettings";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useQuietThreadShell } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import {
  formatBotMessageTimestamp,
  is24HourFromTimestampFormat,
} from "../floatingBot/botMessageTimestamp";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { useBotFileRevision } from "./BotQuestions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotTodoMessageKind, BotTodoMessages } from "@t3tools/contracts/botTodoMessages";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuItem, ContextMenuSource } from "@t3tools/contracts/ipc";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";

export interface BotTodoMessageOpener {
  readonly position: { readonly x: number; readonly y: number };
  readonly source: ContextMenuSource;
}

export interface BotTodoMessageLinks {
  /** The to-do whose message is being looked for, or null. */
  readonly locatingId: string | null;
  /** Whether a search already found no message about the to-do. */
  readonly missed: (todo: BotTodo) => boolean;
  readonly show: (todo: BotTodo, opener: BotTodoMessageOpener) => void;
}

const MESSAGE_ICONS: Readonly<Record<BotTodoMessageKind, string>> = {
  added: "message-square-plus",
  assigned: "user-plus",
  continued: "refresh-cw",
  result: "message-square-text",
  closed: "circle-check",
};

const messageMenuItems = (messages: BotTodoMessages, m: M): ReadonlyArray<ContextMenuItem> => {
  const is24Hour = is24HourFromTimestampFormat(getClientSettings().timestampFormat);
  return [
    {
      id: "heading",
      label: m(msg({ context: "heading of a list to pick one from" })`Related messages`),
      header: true,
    },
    ...messages.map((message) => {
      const time = formatBotMessageTimestamp(message.at, { is24Hour })?.label;
      return {
        id: message.sourceId,
        label: botTodoMessageLabel(message.kinds, m),
        icon: MESSAGE_ICONS[message.kinds[0]],
        ...(time === undefined ? {} : { detail: time }),
        ...(message.excerpt === "" ? {} : { description: message.excerpt }),
      };
    }),
  ];
};

const messagesServedAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
        .botTodoMessages === true,
  ).pipe(Atom.withLabel(`web-bot-todo-messages:${environmentId}`)),
);

export function useBotTodoMessageLinks({
  botRef,
  onFound,
  onFailed,
}: {
  readonly botRef: ScopedThreadRef;
  readonly onFound: (item: OrchestrationV2TurnItem) => void;
  readonly onFailed: (message: string) => void;
}): BotTodoMessageLinks | null {
  const gt = useGT();
  const m = useMessages();
  const served = useAtomValue(messagesServedAtom(botRef.environmentId));
  const revision = useBotFileRevision(useQuietThreadShell(botRef));
  const [locatingId, setLocatingId] = useState<string | null>(null);
  const [misses, setMisses] = useState<ReadonlySet<string>>(() => new Set());
  const lastPress = useRef(0);
  // The turn that just ended may have sent the message, so a miss holds only until the next end.
  const missKey = (todo: BotTodo) =>
    JSON.stringify([todo.id, todo.reviewedAt, todo.closedAt, revision]);

  const show = async (todo: BotTodo, opener: BotTodoMessageOpener) => {
    const press = (lastPress.current += 1);
    setLocatingId(todo.id);
    const pick = async (messages: BotTodoMessages) => {
      if (press !== lastPress.current) return null;
      setLocatingId(null);
      const picked = await readLocalApi()?.contextMenu.show(
        messageMenuItems(messages, m),
        opener.position,
        opener.source,
      );
      const message = messages.find(({ sourceId }) => sourceId === picked);
      if (message === undefined || press !== lastPress.current) return null;
      setLocatingId(todo.id);
      return message;
    };
    const search = await findBotTodoMessage({
      registry: appAtomRegistry,
      details: environmentThreadDetails,
      loadEarlier: threadEnvironment.loadEarlierHistory,
      findMessages: orchestrationEnvironment.findBotTodoMessages,
      thread: botRef,
      todoId: todo.id,
      pick,
    });
    if (press !== lastPress.current) return;
    setLocatingId(null);
    if (search === null) return;
    if (search._tag === "found") {
      onFound(search.item);
    } else if (search.reason === "missing") {
      setMisses((current) => new Set(current).add(missKey(todo)));
      onFailed(gt`No message about this to-do was found`);
    } else {
      onFailed(gt`Could not open the related message. Try again.`);
    }
  };

  if (!served) return null;
  return {
    locatingId,
    missed: (todo) => misses.has(missKey(todo)),
    show: (todo, opener) => void show(todo, opener),
  };
}

export function ShowBotTodoMessageButton({
  todo,
  links,
  size,
}: {
  readonly todo: BotTodo;
  readonly links: BotTodoMessageLinks;
  readonly size: "xs" | "micro";
}) {
  const gt = useGT();
  const missing = links.missed(todo);
  const locating = links.locatingId === todo.id;
  return (
    <SharedTooltipTrigger
      label={
        missing
          ? gt`No message about this to-do was found`
          : gt`Goes to a message about this to-do. When there are several, you pick one.`
      }
      render={
        <Button
          size={size}
          variant="ghost"
          aria-disabled={missing || undefined}
          aria-busy={locating || undefined}
          onClick={(event) => {
            if (missing || locating) return;
            const { left, bottom } = event.currentTarget.getBoundingClientRect();
            links.show(todo, {
              position: { x: left, y: bottom + 4 },
              source: contextMenuSourceOf(event),
            });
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
