import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type BotReplySource,
  findBotReplySource,
  messageReplyOpening,
  responseContextRecord,
} from "@t3tools/client-runtime/message-reply";
import { botMessageSourceId } from "@t3tools/client-runtime/state/bot-work";
import {
  type BotMessageReaction,
  botThreadId,
  type EnvironmentId,
  isBotThreadId,
  MessageId,
  type OrchestrationV2TurnItem,
  type ResponseContextRecord,
  type ScopedThreadRef,
  type TurnItemId,
} from "@t3tools/contracts";
import { assistantCitationLabel } from "@t3tools/shared/assistantCitations";
import { T, useGT } from "gt-react";
import { ReplyIcon, XIcon } from "lucide-react";
import { createContext, type MouseEvent as ReactMouseEvent, use, useRef, useState } from "react";

import { botBubbleId, jumpToBotMessage } from "../../botMessageJump";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { captureAssistantMessageOpening } from "../../lib/assistantTextSelection";
import { isElementOfAnyWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { revealThreadPopout } from "../../threadPopoutStore";
import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  applyReactionMenuAction,
  reactionMenuItems,
  useReactToBotMessage,
} from "./MessageReactions";
import { TimelineRowCtx } from "./timelineRowContext";

/** A message of the bot's conversation that a reply can be about. */
export interface ReplyableMessage {
  readonly author: "assistant" | "user";
  readonly itemId: TurnItemId;
  /** The bot's `send_message` has no message id, so its turn item names it here too. */
  readonly messageId: string;
  /** What a reply quotes: a user's message as `userMessageReplyText` reads it. */
  readonly text: string;
}

/** The user's reactions on a bot message, and the way to change them. */
export interface MessageReactionControl {
  readonly current: ReadonlyArray<BotMessageReaction> | undefined;
  readonly onReact: (emoji: string, removed: boolean) => void;
}

/** Marks a bot message's text for `messageReplyRecord`. */
export const REPLY_SOURCE_ATTRIBUTE = "data-reply-source";

/**
 * The reply to a message, asked for from `pressed`, an element of its row. A bot message is quoted
 * as it is drawn there, so the quote has its words and not its Markdown.
 */
export function messageReplyRecord(
  threadRef: ScopedThreadRef,
  message: ReplyableMessage,
  pressed: HTMLElement,
): ResponseContextRecord | null {
  const source = pressed
    .closest("[data-timeline-row-id], [data-floating-bubble-id]")
    ?.querySelector<HTMLElement>(`[data-assistant-citation-source], [${REPLY_SOURCE_ATTRIBUTE}]`);
  const opening =
    message.author === "user"
      ? messageReplyOpening(message.text)
      : captureAssistantMessageOpening(source ?? null, message.text);
  return opening === null
    ? null
    : responseContextRecord({
        citation: {
          version: 1,
          ...threadRef,
          messageId: MessageId.make(message.messageId),
          ...opening,
        },
        itemId: message.itemId,
        author: message.author,
      });
}

function selectionIsIn(element: HTMLElement): boolean {
  const selection = element.ownerDocument.getSelection();
  return (
    selection !== null && !selection.isCollapsed && selection.containsNode(element, true) === true
  );
}

/**
 * The right-click menu of a message. Text the user selected keeps the system's menu with its Copy,
 * and so does a link without a menu of its own.
 * macOS selects the word under a right-click before the menu event, so the press is what tells.
 */
export function useMessageMenu(input: {
  readonly onReply: ((pressed: HTMLElement) => void) | null;
  readonly copyText: string;
  readonly react?: MessageReactionControl | null;
}) {
  const gt = useGT();
  const pressedSelectionRef = useRef(false);
  const { onReply, copyText } = input;
  const react = input.react ?? null;
  if (onReply === null && react === null) return {};
  return {
    onMouseDown: (event: ReactMouseEvent<HTMLElement>) => {
      pressedSelectionRef.current = selectionIsIn(event.currentTarget);
    },
    onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
      const api = readLocalApi();
      const onLink = isElementOfAnyWindow(event.target) && event.target.closest("a[href]");
      if (event.defaultPrevented || pressedSelectionRef.current || onLink || !api) return;
      event.preventDefault();
      const pressed = event.currentTarget;
      pressed.ownerDocument.getSelection()?.removeAllRanges();
      void api.contextMenu
        .show(
          [
            ...(onReply === null
              ? []
              : [{ id: "reply", label: gt`Reply to this message`, icon: "reply" }]),
            ...(react === null
              ? []
              : [
                  {
                    id: "react",
                    label: gt`Add a reaction`,
                    icon: "smile-plus",
                    children: reactionMenuItems(
                      react.current,
                      gt({ context: "more emoji to react with" })`More`,
                    ),
                  },
                ]),
            ...(copyText ? [{ id: "copy", label: gt`Copy message`, icon: "copy" }] : []),
          ],
          { x: event.clientX, y: event.clientY },
          contextMenuSourceOf(event),
        )
        .then((action) => {
          if (action === "reply") onReply?.(pressed);
          else if (action === "copy") return writeTextToClipboard(copyText);
          else if (react !== null) applyReactionMenuAction(action, react.current, react.onReact);
        })
        .catch(() => toastManager.add({ type: "error", title: gt`Could not copy` }));
    },
  };
}

/**
 * The reply button, right-click menu and reactions of a row in the bot's own timeline; empty in
 * other threads. `reactions` are the message's own, on a message of the bot the user may react to.
 */
export function useTimelineMessageReply(
  message: ReplyableMessage | null,
  copyText: string,
  reactions?: { readonly current: MessageReactionControl["current"] } | null,
) {
  const { threadRef, onReplyToResponse } = use(TimelineRowCtx);
  const reactToMessage = useReactToBotMessage(threadRef);
  const react: MessageReactionControl | null =
    message !== null && reactions != null && reactToMessage !== null
      ? {
          current: reactions.current,
          onReact: (emoji, removed) => reactToMessage(message.itemId, emoji, removed),
        }
      : null;
  const reply =
    message !== null &&
    message.text.trim() !== "" &&
    threadRef !== null &&
    isBotThreadId(threadRef.threadId) &&
    onReplyToResponse !== undefined
      ? (pressed: HTMLElement) => {
          const record = messageReplyRecord(threadRef, message, pressed);
          if (record) onReplyToResponse(record);
        }
      : null;
  const menu = useMessageMenu({ onReply: reply, copyText, react });
  return { reply, menu, react };
}

export function MessageReplyButton({
  onReply,
}: {
  readonly onReply: (pressed: HTMLElement) => void;
}) {
  const gt = useGT();
  const label = gt`Reply to this message`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={(event) => onReply(event.currentTarget)}
          aria-label={label}
        />
      }
      label={label}
    >
      <ReplyIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

/** Where the floating bot goes to a message and says it cannot; the main window has its own ways. */
export const BotReplyNavigationContext = createContext<{
  readonly jump: (item: OrchestrationV2TurnItem) => void;
  readonly fail: (message: string) => void;
} | null>(null);

function useReplyFailureText() {
  const gt = useGT();
  return (reason: Extract<BotReplySource, { _tag: "failed" }>["reason"]) => {
    switch (reason) {
      case "missing":
        return gt`The original message is no longer available.`;
      case "load-failed":
        return gt`Could not load the original message`;
      case "other-device":
        return gt`The original message is in the bot conversation on another device.`;
    }
  };
}

/** Goes to the message a reply is about, loading the history on the way, or says why it cannot. */
function useShowReplySource(environmentId: EnvironmentId) {
  const navigation = use(BotReplyNavigationContext);
  const failureText = useReplyFailureText();
  const [locating, setLocating] = useState(false);
  const show = async (reply: ResponseContextRecord) => {
    if (locating) return;
    const thread = { environmentId, threadId: botThreadId(environmentId) };
    setLocating(true);
    const source = await findBotReplySource({
      registry: appAtomRegistry,
      details: environmentThreadDetails,
      loadEarlier: threadEnvironment.loadEarlierHistory,
      thread,
      reply,
    });
    setLocating(false);
    if (source._tag === "failed") {
      const message = failureText(source.reason);
      if (navigation) navigation.fail(message);
      else toastManager.add({ type: "warning", title: message });
      return;
    }
    if (navigation) {
      navigation.jump(source.item);
      return;
    }
    revealThreadPopout(thread);
    jumpToBotMessage({
      threadKey: scopedThreadKey(thread),
      itemId: botBubbleId(source.item),
      sourceId: botMessageSourceId(source.item),
    });
  };
  return { locating, show };
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** What a message of the bot's conversation replies to, above its own words. */
export function BotReplyQuote({
  reply,
  environmentId,
  copyMarkdown,
  leading,
  trailing,
}: {
  readonly reply: ResponseContextRecord;
  readonly environmentId: EnvironmentId;
  readonly copyMarkdown: string;
  readonly leading: boolean;
  readonly trailing: boolean;
}) {
  const gt = useGT();
  const { locating, show } = useShowReplySource(environmentId);
  const text = oneLine(reply.citation.text);
  return (
    <span
      data-markdown-copy={copyMarkdown}
      data-thread-find-ignore
      className={cn("block", !leading && "mt-[0.65em]", !trailing && "mb-[0.5em]")}
    >
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            data-slot="bot-reply-quote"
            aria-busy={locating || undefined}
            onClick={() => void show(reply)}
            className="flex w-full min-w-0 cursor-pointer items-start gap-1.5 rounded-lg border border-current/30 bg-current/8 px-2 py-1 text-start text-inherit hover:bg-current/14 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current"
          />
        }
        label={gt`Go to the original message`}
      >
        <span className="flex h-[1lh] shrink-0 items-center">
          {locating ? (
            <Spinner size="xs" />
          ) : (
            <ReplyIcon aria-hidden className="size-[1.1em] opacity-80" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">
            {reply.author === "user"
              ? gt({ context: "author of the user's own message" })`You`
              : gt`Bot`}
          </span>
          <span
            className="line-clamp-2 wrap-anywhere whitespace-normal opacity-80"
            dir={textDirection(text)}
          >
            {text}
            {reply.citation.suffix ? "…" : null}
          </span>
        </span>
      </SharedTooltipTrigger>
    </span>
  );
}

export function BotReplyTitle({ reply }: { readonly reply: ResponseContextRecord }) {
  return reply.author === "user" ? <T>Replying to yourself</T> : <T>Replying to the bot</T>;
}

/** The quoted words over a composer; a press goes to the message. */
export function BotReplyDraftLink({
  reply,
  environmentId,
  className,
}: {
  readonly reply: ResponseContextRecord;
  readonly environmentId: EnvironmentId;
  readonly className?: string;
}) {
  const gt = useGT();
  const { locating, show } = useShowReplySource(environmentId);
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-busy={locating || undefined}
          className={cn("cursor-pointer hover:text-foreground", className)}
          onClick={() => void show(reply)}
        />
      }
      label={gt`Go to the original message`}
    >
      {assistantCitationLabel(reply.citation)}
    </SharedTooltipTrigger>
  );
}

/** The floating composer's reply, over its text field. */
export function BotReplyDraft({
  reply,
  environmentId,
  onCancel,
}: {
  readonly reply: ResponseContextRecord;
  readonly environmentId: EnvironmentId;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  return (
    <div
      data-slot="floating-bot-reply-draft"
      className="flex shrink-0 items-center gap-1.5 rounded-xl border border-border bg-background/60 py-1 ps-2 pe-1 text-2xs"
    >
      <ReplyIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col items-start leading-tight">
        <span className="font-medium">
          <BotReplyTitle reply={reply} />
        </span>
        <BotReplyDraftLink
          reply={reply}
          environmentId={environmentId}
          className="max-w-full truncate text-start text-muted-foreground"
        />
      </div>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={gt({ context: "reply to a message of the bot's conversation" })`Cancel reply`}
        onClick={onCancel}
      >
        <XIcon />
      </Button>
    </div>
  );
}
