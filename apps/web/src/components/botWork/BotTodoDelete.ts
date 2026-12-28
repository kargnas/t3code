import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  botTodoOpenDescendantCount,
  canDeleteBotTodo,
  collectBotTodosToDelete,
  createBotTodoDeleteBatcher,
  openBotTodoIds,
  type BotTodo,
  type BotTodoTree,
} from "@t3tools/client-runtime/state/bot-work";
import { runAtomCommand, settlePromise } from "@t3tools/client-runtime/state/runtime";

import { getMessages, msg, part, plural } from "gt-react";

import { newMessageId } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShell } from "../../state/entities";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { toastManager } from "../ui/toast";
import type { BotTodoMessageLinks } from "./BotTodoMessage";
import type { ContextMenuItem, ContextMenuSource } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

const webBotTodoDeleteBatcher = createBotTodoDeleteBatcher({
  registry: appAtomRegistry,
  readShell: readThreadShell,
  readQueuedRuns: (ref) =>
    appAtomRegistry.get(environmentThreadDetails.queueWorkflowAtom(ref))?.queuedRuns ?? [],
  startTurn: (args) =>
    runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, args, {
      label: "notify deleted bot to-dos",
      reportFailure: false,
    }),
  editQueuedRun: (args) =>
    runAtomCommand(appAtomRegistry, threadEnvironment.editQueuedRun, args, {
      label: "update queued deleted bot to-dos",
      reportFailure: false,
    }),
  newMessageId,
});

let pageHideBound = false;
function ensurePageHideFlush() {
  if (pageHideBound || typeof window === "undefined") return;
  pageHideBound = true;
  window.addEventListener("pagehide", () => {
    void webBotTodoDeleteBatcher.flushNow();
  });
}

type BotTodoContextMenuAction = "mention" | "show-message" | "close" | "delete";

/** Shows the context menu for a bot to-do: its message, mention and close (review items), delete (unclosed items). */
export async function openBotTodoContextMenu(input: {
  readonly botRef: ScopedThreadRef;
  readonly todo: BotTodo;
  readonly rawTodos: BotTodoTree | null;
  readonly canDelete: boolean;
  readonly canMention?: boolean;
  readonly onMention?: ((todo: BotTodo) => void) | undefined;
  readonly messageLinks: BotTodoMessageLinks | null;
  readonly canClose: boolean;
  /** How many to-dos `onClose` closes. */
  readonly closeCount?: number;
  readonly onClose?: ((todo: BotTodo) => void) | undefined;
  readonly position: { readonly x: number; readonly y: number };
  readonly source: ContextMenuSource;
}): Promise<void> {
  const api = readLocalApi();
  if (!api) return;
  const m = await getMessages();
  const menuItems: ContextMenuItem<BotTodoContextMenuAction>[] = [];
  if (input.onMention !== undefined) {
    menuItems.push({
      id: "mention",
      label: m(msg({ context: "verb, mention a review to-do in the bot composer" })`Mention this`),
      icon: "message-square",
      disabled: input.canMention !== true,
    });
  }
  if (input.messageLinks !== null) {
    const messageMissing = input.messageLinks.missed(input.todo);
    menuItems.push({
      id: "show-message",
      label: messageMissing
        ? m(
            msg({
              context: "disabled menu item, the to-do has no message to go to",
            })`No related message`,
          )
        : m(
            msg({
              context: "verb, scroll the bot's conversation to the message about a to-do",
            })`Go to related message`,
          ),
      icon: "message-square-text",
      disabled: messageMissing,
    });
  }
  if (input.onClose !== undefined) {
    const count = input.closeCount ?? 1;
    menuItems.push({
      id: "close",
      label:
        count > 1
          ? m(
              msg({
                context: "button, close every to-do of a group or section",
              })`Close all ${{ count }}`,
            )
          : m(msg({ context: "verb, close a reviewed to-do as done" })`Close`),
      icon: "check",
      disabled: !input.canClose,
    });
  }
  if (canDeleteBotTodo(input.todo)) {
    menuItems.push({
      id: "delete",
      label: m(msg({ context: "verb, delete the to-do" })`Delete`),
      icon: "trash",
      destructive: true,
      separatorBefore: true,
      disabled: !input.canDelete,
    });
  }

  const clicked = await settlePromise(() =>
    api.contextMenu.show(menuItems, input.position, input.source),
  );
  if (clicked._tag === "Failure" || clicked.value === null) return;
  if (clicked.value === "mention") {
    if (input.canMention === true) input.onMention?.(input.todo);
    return;
  }
  if (clicked.value === "show-message") {
    input.messageLinks?.show(input.todo, { position: input.position, source: input.source });
    return;
  }
  if (clicked.value === "close") {
    if (input.canClose) input.onClose?.(input.todo);
    return;
  }
  if (clicked.value !== "delete" || !input.canDelete) return;

  const items = collectBotTodosToDelete(input.todo);
  if (items.length === 0) return;
  const childCount = botTodoOpenDescendantCount(input.todo);
  if (childCount > 0) {
    const confirmed = await settlePromise(() =>
      api.dialogs.confirm(
        [
          m(msg`Delete “${{ title: input.todo.title }}” and its sub-to-dos?`),
          m(
            msg`${plural(
              { count: childCount },
              {
                one: part`${{ count: childCount }} sub-to-do under it will also be deleted.`,
                other: part`${{ count: childCount }} sub-to-dos under it will also be deleted.`,
              },
            )}`,
          ),
        ].join("\n"),
        { variant: "destructive" },
      ),
    );
    if (confirmed._tag === "Failure" || !confirmed.value) return;
  }
  ensurePageHideFlush();
  webBotTodoDeleteBatcher.enqueue({
    botRef: input.botRef,
    items,
    ...(input.rawTodos === null ? {} : { openIdsInFile: openBotTodoIds(input.rawTodos) }),
    onFailure: (error) => {
      void getMessages().then((resolve) => {
        toastManager.add({
          type: "error",
          title: resolve(msg("Could not delete to-do")),
          description: thrownErrorMessage(error, resolve) ?? resolve(msg("An error occurred.")),
        });
      });
    },
  });
}
