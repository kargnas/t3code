import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  botMessageSourceId,
  botTodoMessageLabel,
  findBotTodoMessage,
  type BotTodo,
} from "@t3tools/client-runtime/state/bot-work";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";

import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { useNowMinuteMs } from "../../lib/clock";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useBotDeviceTimestampPartsFormatter } from "../threads/BotFeedBubbles";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type {
  BotTodoMessage,
  BotTodoMessageKind,
  BotTodoMessages,
} from "@t3tools/contracts/botTodoMessages";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

const KIND_ICON: Readonly<Record<BotTodoMessageKind, AppSymbolName>> = {
  added: "plus.bubble",
  assigned: "person.badge.plus",
  continued: "arrow.clockwise",
  result: "text.bubble",
  closed: "checkmark.circle",
};

export interface BotTodoMessageLinks {
  readonly label: string;
  readonly locatingId: string | null;
  readonly noticeOf: (todo: BotTodo) => string | null;
  readonly show: (todo: BotTodo) => void;
}

export function useBotTodoMessageLinks(botRef: ScopedThreadRef, onJump: (() => void) | undefined) {
  const gt = useGT();
  const supported =
    useEnvironmentServerConfig(botRef.environmentId)?.environment.capabilities.botTodoMessages ===
    true;
  const [locatingId, setLocatingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ readonly todoId: string; readonly text: string } | null>(
    null,
  );
  const [choice, setChoice] = useState<{
    readonly press: number;
    readonly messages: BotTodoMessages;
    readonly choose: (message: BotTodoMessage | null) => void;
  } | null>(null);
  const lastPress = useRef(0);

  const show = async (todo: BotTodo) => {
    const press = (lastPress.current += 1);
    setLocatingId(todo.id);
    setNotice(null);
    const search = await findBotTodoMessage({
      registry: appAtomRegistry,
      details: environmentThreadDetails,
      loadEarlier: threadEnvironment.loadEarlierHistory,
      findMessages: orchestrationEnvironment.findBotTodoMessages,
      thread: botRef,
      todoId: todo.id,
      pick: async (messages) => {
        if (press !== lastPress.current) return null;
        setLocatingId(null);
        const message = await new Promise<BotTodoMessage | null>((choose) =>
          setChoice({ press, messages, choose }),
        );
        if (message !== null) setLocatingId(todo.id);
        return message;
      },
    });
    if (press !== lastPress.current) return;
    setLocatingId(null);
    if (search === null) return;
    if (search._tag === "found") {
      requestThreadMessageJump(
        scopedThreadKey(botRef),
        MessageId.make(botMessageSourceId(search.item)),
      );
      onJump?.();
      return;
    }
    const text =
      search.reason === "missing"
        ? gt`No message about this to-do was found`
        : gt`Could not open the related message. Try again.`;
    setNotice({ todoId: todo.id, text });
    // The notice is a live region, which reaches TalkBack and not VoiceOver.
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(text);
  };

  const links: BotTodoMessageLinks | null = supported
    ? {
        label: gt({
          context: "verb, scroll the bot's conversation to the message about a to-do",
        })`Go to related message`,
        locatingId,
        noticeOf: (todo) => (notice?.todoId === todo.id ? notice.text : null),
        show: (todo) => void show(todo),
      }
    : null;
  const sheet =
    choice === null ? null : (
      <RelatedMessagesSheet
        key={choice.press}
        messages={choice.messages}
        onChoose={choice.choose}
        onClose={() => {
          choice.choose(null);
          setChoice(null);
        }}
      />
    );
  return { links, sheet };
}

function RelatedMessagesSheet(props: {
  readonly messages: BotTodoMessages;
  readonly onChoose: (message: BotTodoMessage) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formatTimestamp = useBotDeviceTimestampPartsFormatter();
  const nowMs = useNowMinuteMs();
  const [open, setOpen] = useState(true);
  return (
    <Sheet
      title={gt({ context: "heading of a list to pick one from" })`Related messages`}
      open={open}
      onClose={props.onClose}
    >
      <SheetScrollView className="flex-1" contentContainerClassName="px-4 pt-3">
        <ListSection>
          {props.messages.map((message) => {
            const kinds = botTodoMessageLabel(message.kinds, m);
            const time = formatTimestamp(message.at, nowMs)?.label ?? "";
            return (
              <ListRow
                key={message.sourceId}
                icon={KIND_ICON[message.kinds[0]]}
                label={`${kinds}, ${time}`}
                labelContent={
                  <>
                    {kinds}
                    <AppText
                      textRole="footnote"
                      className="text-foreground-muted"
                    >{`  ${time}`}</AppText>
                  </>
                }
                description={message.excerpt}
                oneLine
                onPress={() => {
                  setOpen(false);
                  props.onChoose(message);
                }}
              />
            );
          })}
        </ListSection>
      </SheetScrollView>
    </Sheet>
  );
}
