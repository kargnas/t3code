import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";

import {
  hasBotMessageReaction,
  MORE_REACTION_EMOJI,
  QUICK_REACTION_EMOJI,
  shownBotMessageReactions,
} from "@t3tools/shared/botMessageReactions";

import { useGT } from "gt-react";
import { BotIcon, SmilePlusIcon, XIcon } from "lucide-react";
import { Fragment, type MouseEvent as ReactMouseEvent, useState } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import {
  type BotMessageReaction,
  type EnvironmentId,
  isBotThreadId,
  type TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

type Reactions = ReadonlyArray<BotMessageReaction> | undefined;

/** Puts the user's reaction on a message of the bot, or takes it off when `removed`. */
export type ReactToBotMessage = (itemId: TurnItemId, emoji: string, removed: boolean) => void;

const reactionsServedAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make(
    (get) =>
      environmentId !== null &&
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
        .botMessageReactions === true,
  ).pipe(Atom.withLabel(`web-bot-message-reactions:${environmentId}`)),
);

/** Null outside the bot's conversation, on a server from before reactions, and without the grant. */
export function useReactToBotMessage(threadRef: ScopedThreadRef | null): ReactToBotMessage | null {
  const gt = useGT();
  const botRef = threadRef !== null && isBotThreadId(threadRef.threadId) ? threadRef : null;
  const environmentId = botRef?.environmentId ?? null;
  const served = useAtomValue(reactionsServedAtom(environmentId));
  const permitted = useAtomValue(
    projectEnvironment.setBotMessageReaction.permissionAtom(environmentId),
  );
  const setReaction = useAtomCommand(projectEnvironment.setBotMessageReaction, {
    reportFailure: false,
  });
  if (botRef === null || !served || !permitted) return null;
  return (itemId, emoji, removed) => {
    void setReaction({
      environmentId: botRef.environmentId,
      input: { threadId: botRef.threadId, itemId, emoji, ...(removed ? { removed: true } : {}) },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastManager.add({ type: "error", title: gt`Could not save the reaction` });
      }
    });
  };
}

const REACTION_MENU_ID_PREFIX = "react:";

/** The emoji to pick from: the common ones, then the rest under More. */
export function reactionMenuItems(reactions: Reactions, moreLabel: string): ContextMenuItem[] {
  const item = (emoji: string): ContextMenuItem => ({
    id: `${REACTION_MENU_ID_PREFIX}${emoji}`,
    label: emoji,
    ...(hasBotMessageReaction(reactions, { emoji, by: "user" }) ? { checked: true } : {}),
  });
  return [
    ...QUICK_REACTION_EMOJI.map(item),
    {
      id: `${REACTION_MENU_ID_PREFIX}more`,
      label: moreLabel,
      separatorBefore: true,
      children: MORE_REACTION_EMOJI.map(item),
    },
  ];
}

/** Acts on a pick from `reactionMenuItems`: the emoji goes on, or comes off when it was on. */
export function applyReactionMenuAction(
  action: string | null,
  reactions: Reactions,
  onReact: (emoji: string, removed: boolean) => void,
): boolean {
  if (action === null || !action.startsWith(REACTION_MENU_ID_PREFIX)) return false;
  const emoji = action.slice(REACTION_MENU_ID_PREFIX.length);
  onReact(emoji, hasBotMessageReaction(reactions, { emoji, by: "user" }));
  return true;
}

/** Opens the emoji menu under the pressed button. */
export function useReactionMenu(
  reactions: Reactions,
  onReact: (emoji: string, removed: boolean) => void,
) {
  const gt = useGT();
  const moreLabel = gt({ context: "more emoji to react with" })`More`;
  return (event: ReactMouseEvent<HTMLElement>) => {
    const api = readLocalApi();
    if (!api) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    void api.contextMenu
      .show(
        reactionMenuItems(reactions, moreLabel),
        { x: bounds.left, y: bounds.bottom + 4 },
        contextMenuSourceOf(event),
      )
      .then((action) => applyReactionMenuAction(action, reactions, onReact));
  };
}

export function MessageReactButton({
  reactions,
  onReact,
}: {
  readonly reactions: Reactions;
  readonly onReact: (emoji: string, removed: boolean) => void;
}) {
  const gt = useGT();
  const label = gt`Add a reaction`;
  const openMenu = useReactionMenu(reactions, onReact);
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          aria-haspopup="menu"
          aria-label={label}
          onClick={openMenu}
        />
      }
      label={label}
    >
      <SmilePlusIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

const STICKER_TILT_CLASS_NAMES = ["-rotate-9", "rotate-7", "-rotate-4"] as const;
const STICKER_CLASS_NAME =
  "relative inline-flex shrink-0 items-center justify-center leading-none drop-shadow-reaction-sticker transition-[rotate,scale] duration-150 motion-reduce:transition-none";

// Taking a reaction off and putting it back makes a new record, which lands again.
const arrivalKey = (reaction: BotMessageReaction) =>
  `${reaction.by}:${reaction.emoji}:${reaction.at}`;

/** Whether a message shows a sticker, for the room a bubble leaves above its corner. */
export const hasMessageReactionStickers = (reactions: Reactions) =>
  shownBotMessageReactions(reactions).length > 0;

/**
 * The emoji on a message, as stickers. Each says who put it there in its tooltip and its name, the
 * bot's end with a bot mark, and the user's own comes off with a press where `onReact` is given.
 * `corner` lays them across the top-left corner of the nearest positioned ancestor, which leaves
 * room above itself; `row` is a line of its own, for text that has no bubble.
 */
export function MessageReactionStickers({
  reactions,
  onReact,
  placement,
  end = false,
  compact = false,
}: {
  readonly reactions: Reactions;
  readonly onReact: ((emoji: string, removed: boolean) => void) | null;
  readonly placement: "corner" | "row";
  /**
   * For a shape at the end of its row: stickers that do not fit across it run on past its start,
   * where the row has room, and not past its end.
   */
  readonly end?: boolean;
  /** The floating panel's smaller type. */
  readonly compact?: boolean;
}) {
  const gt = useGT();
  // A sticker the message was drawn with stays still; one put on afterwards lands.
  const [drawnWith] = useState(() => new Set(shownBotMessageReactions(reactions).map(arrivalKey)));
  const shown = shownBotMessageReactions(reactions);
  if (shown.length === 0) return null;
  const lastByBot = shown.findLastIndex((reaction) => reaction.by === "bot");
  return (
    <span
      data-slot="message-reactions"
      data-thread-find-ignore
      className={cn(
        "flex items-end select-none",
        placement === "row"
          ? "mb-1 flex-wrap"
          : compact
            ? "absolute -left-2 bottom-[calc(100%-0.3125rem)]"
            : "absolute -left-2.5 bottom-[calc(100%-0.5rem)]",
        end && "max-w-full justify-end",
      )}
    >
      {shown.map((reaction, index) => {
        const { emoji } = reaction;
        const key = `${reaction.by}:${emoji}`;
        const className = cn(
          STICKER_CLASS_NAME,
          compact ? "size-5.5 text-lg" : "size-6.5 text-xl",
          STICKER_TILT_CLASS_NAMES[index % STICKER_TILT_CLASS_NAMES.length],
          index > 0 && "-ms-1",
          !drawnWith.has(arrivalKey(reaction)) && "motion-safe:animate-reaction-stamp",
        );
        if (reaction.by === "user" && onReact !== null) {
          const label = gt`You reacted with ${{ emoji }}. Press to remove it.`;
          return (
            <SharedTooltipTrigger
              key={key}
              render={
                <button
                  type="button"
                  aria-label={label}
                  aria-pressed
                  onClick={() => onReact(emoji, true)}
                  className={cn(
                    className,
                    "group/sticker cursor-pointer rounded-full hover:z-10 hover:scale-110 hover:rotate-0 focus-visible:z-10 focus-visible:scale-110 focus-visible:rotate-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                  )}
                />
              }
              label={label}
            >
              <span
                aria-hidden
                className="transition-opacity duration-150 group-hover/sticker:opacity-30 group-focus-visible/sticker:opacity-30 motion-reduce:transition-none"
              >
                {emoji}
              </span>
              <span
                aria-hidden
                className="absolute inset-0 m-auto flex size-4 items-center justify-center rounded-full bg-foreground text-background opacity-0 transition-opacity duration-150 group-hover/sticker:opacity-100 group-focus-visible/sticker:opacity-100 motion-reduce:transition-none"
              >
                <XIcon className="size-3" />
              </span>
            </SharedTooltipTrigger>
          );
        }
        const label =
          reaction.by === "user"
            ? gt`You reacted with ${{ emoji }}`
            : gt`The bot reacted with ${{ emoji }}`;
        return (
          <Fragment key={key}>
            <SharedTooltipTrigger
              render={<span role="img" aria-label={label} className={className} />}
              label={label}
            >
              <span aria-hidden>{emoji}</span>
            </SharedTooltipTrigger>
            {index === lastByBot ? (
              <span
                aria-hidden
                className={cn(
                  "z-10 -ms-1.5 -mb-0.5 inline-flex shrink-0 items-center justify-center rounded-full border border-foreground/50 bg-popover text-foreground",
                  compact ? "size-3.5" : "size-4",
                )}
              >
                <BotIcon className={compact ? "size-2.5" : "size-3"} />
              </span>
            ) : null}
          </Fragment>
        );
      })}
    </span>
  );
}
