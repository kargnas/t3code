import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  type BotMessageReaction,
  type ContextMenuItem,
  type EnvironmentId,
  isBotThreadId,
  type ScopedThreadRef,
  type TurnItemId,
} from "@t3tools/contracts";
import {
  hasBotMessageReaction,
  MORE_REACTION_EMOJI,
  QUICK_REACTION_EMOJI,
  shownBotMessageReactions,
} from "@t3tools/shared/botMessageReactions";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { SmilePlusIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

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

const CHIP_CLASS_NAME =
  "inline-flex h-6 min-w-8 items-center justify-center rounded-full border border-current/35 bg-current/8 px-1.5 text-sm leading-none";

/**
 * The emoji under a message. Each says who put it there in its tooltip and its name, and the
 * user's own comes off with a press where `onReact` is given.
 */
export function MessageReactionChips({
  reactions,
  onReact,
  className,
}: {
  readonly reactions: Reactions;
  readonly onReact: ((emoji: string, removed: boolean) => void) | null;
  readonly className?: string;
}) {
  const gt = useGT();
  const shown = shownBotMessageReactions(reactions);
  if (shown.length === 0) return null;
  return (
    <span
      data-slot="message-reactions"
      data-thread-find-ignore
      className={cn("flex flex-wrap gap-1", className)}
    >
      {shown.map((reaction) => {
        const { emoji } = reaction;
        const key = `${reaction.by}:${emoji}`;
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
                    CHIP_CLASS_NAME,
                    "cursor-pointer hover:bg-current/16 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current",
                  )}
                />
              }
              label={label}
            >
              <span aria-hidden>{emoji}</span>
            </SharedTooltipTrigger>
          );
        }
        const label =
          reaction.by === "user"
            ? gt`You reacted with ${{ emoji }}`
            : gt`The bot reacted with ${{ emoji }}`;
        return (
          <SharedTooltipTrigger
            key={key}
            render={<span role="img" aria-label={label} className={CHIP_CLASS_NAME} />}
            label={label}
          >
            <span aria-hidden>{emoji}</span>
          </SharedTooltipTrigger>
        );
      })}
    </span>
  );
}
