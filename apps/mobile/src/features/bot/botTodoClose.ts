import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  BOT_TODO_FILE,
  appendBotTodoMention,
  applyPendingBotTodoChanges,
  botTodoCloseErrorsAtom,
  botTodoHeldClosesAtom,
  botTodoPendingClosesAtom,
  botTodoPendingDeletesAtom,
  botTodoRowKey,
  botTodoTreeOf,
  collectBotTodosToClose,
  countReviewBotTodos,
  createBotTodoCloser,
  type BotTodo,
  type BotTodoRowClose,
} from "@t3tools/client-runtime/state/bot-work";
import { sourceRegistry } from "@t3tools/client-runtime/state/delayed-atom-updates";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { useContext, useEffect } from "react";
import { AppState } from "react-native";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { botQuestionIgnore } from "../../state/bot";
import { projectEnvironment } from "../../state/projects";
import {
  getComposerDraftSnapshot,
  rememberComposerDraftSelection,
  requestComposerDraftFocus,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
import { withThreadDismissal } from "../home/thread-dismissal";
import { useBotFolderFile } from "./BotQuestions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

const closersByRegistry = new WeakMap<
  AtomRegistry.AtomRegistry,
  ReturnType<typeof createBotTodoCloser>
>();

function botTodoCloserFor(view: AtomRegistry.AtomRegistry) {
  const registry = sourceRegistry(view);
  const known = closersByRegistry.get(registry);
  if (known !== undefined) return known;
  const closer = createBotTodoCloser({
    registry,
    closeTodos: (args) =>
      runAtomCommand(registry, projectEnvironment.closeBotTodos, args, {
        label: "close review bot to-dos",
        reportFailure: false,
      }),
  });
  closersByRegistry.set(registry, closer);
  AppState.addEventListener("change", (state) => {
    if (state === "background") closer.flush();
  });
  return closer;
}

/** The bot's to-do list, with this device's changes that its file does not have yet. */
export function useBotTodos(environmentId: EnvironmentId, botShell: EnvironmentThreadShell | null) {
  const registry = useContext(RegistryContext);
  const changed = useAtomValue(botQuestionIgnore.changedAtom(environmentId));
  const todoFile = useBotFolderFile(environmentId, botShell, BOT_TODO_FILE, null, changed);
  const file = todoFile.data;
  const rawTodos = file === null || file.exists === false ? null : botTodoTreeOf(file.contents);
  const deletedIds = useAtomValue(botTodoPendingDeletesAtom(environmentId));
  const closedIds = useAtomValue(botTodoPendingClosesAtom(environmentId));
  const held = useAtomValue(botTodoHeldClosesAtom(environmentId));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the closer, which outlives this view, what the list file has now
  useEffect(() => {
    if (rawTodos !== null) botTodoCloserFor(registry).read(environmentId, rawTodos);
  }, [environmentId, rawTodos, registry]);

  const { todos, todosWithHeld } = applyPendingBotTodoChanges(rawTodos, {
    deletedIds,
    closedIds,
    held,
  });
  return {
    todoFile,
    file,
    rawTodos,
    todos,
    /** `todos` before the closes that can still be taken back. */
    todosWithHeld,
    held,
    reviewCount: countReviewBotTodos(todos),
  };
}

const todoIdsIn = (todo: BotTodo): ReadonlyArray<string> => [
  todo.id,
  ...todo.children.flatMap(todoIdsIn),
];

/** The key a to-do's row registers its swipe dismissal under. */
export const botTodoRowDismissalKey = (environmentId: EnvironmentId, todoId: string) =>
  `bot-todo:${environmentId}:${todoId}`;

/** Closes review to-dos on mobile via `bot.closeTodos` without sending any chat message. */
export function useMobileBotTodoClose(environmentId: EnvironmentId) {
  const registry = useContext(RegistryContext);
  const canClose = useAtomValue(projectEnvironment.closeBotTodos.permissionAtom(environmentId));
  const closeErrors = useAtomValue(botTodoCloseErrorsAtom(environmentId));
  /** Closes at once, with no way back. */
  const closeNow = (todo: BotTodo) =>
    botTodoCloserFor(registry).close({
      environmentId,
      rowKey: botTodoRowKey(todo),
      todoIds: collectBotTodosToClose(todo),
    });
  return {
    canClose,
    /** Why the last close of a row failed, by the row. */
    closeErrors,
    closeNow,
    /** The row and the rows under it fly out first. A failure brings them back, with the reason. */
    closeSwipedTodo: (todo: BotTodo) =>
      withThreadDismissal(
        todoIdsIn(todo).map((id) => botTodoRowDismissalKey(environmentId, id)),
        () => closeNow(todo),
        (closed) => closed,
      ),
    /** Closes after a time in which `undoClose` takes it back. */
    holdClose: (
      close: Omit<BotTodoRowClose, "environmentId"> & { readonly title: string | null },
    ) => botTodoCloserFor(registry).hold({ environmentId, ...close }),
    undoClose: (heldId: string) => botTodoCloserFor(registry).undo(environmentId, heldId),
  };
}

/** Inserts a to-do mention into the bot thread's mobile composer draft and focuses it without sending. */
export function mentionMobileBotTodo(botRef: ScopedThreadRef, todo: BotTodo): void {
  const draftKey = scopedThreadKey(botRef.environmentId, botRef.threadId);
  const currentText = getComposerDraftSnapshot(draftKey).text;
  const nextText = appendBotTodoMention(currentText, todo);
  setComposerDraftText(draftKey, nextText);
  rememberComposerDraftSelection(draftKey, nextText, {
    start: nextText.length,
    end: nextText.length,
  });
  requestComposerDraftFocus(draftKey);
}
