import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  BOT_TODO_FILE,
  appendBotTodoMention,
  applyPendingBotTodoCloses,
  applyPendingBotTodoDeletes,
  botTodoPendingClosesAtom,
  botTodoPendingDeletesAtom,
  botTodoSwipeCloseErrorsAtom,
  collectBotTodosToClose,
  collectReviewSectionBotTodoIds,
  countReviewBotTodos,
  createBotTodoCloser,
  parseBotTodoTree,
  reviewBotTodoIds,
  type BotTodo,
  type BotTodoTree,
} from "@t3tools/client-runtime/state/bot-work";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";
import { getMessages, msg } from "gt-react-native";
import { useContext, useEffect } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { projectEnvironment } from "../../state/projects";
import {
  getComposerDraftSnapshot,
  rememberComposerDraftSelection,
  requestComposerDraftFocus,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
import { withThreadDismissal } from "../home/thread-dismissal";
import { useBotFolderFile } from "./BotQuestions";

const closersByRegistry = new WeakMap<
  AtomRegistry.AtomRegistry,
  ReturnType<typeof createBotTodoCloser>
>();

function botTodoCloserFor(registry: AtomRegistry.AtomRegistry) {
  let closer = closersByRegistry.get(registry);
  if (closer === undefined) {
    closer = createBotTodoCloser({
      registry,
      closeTodos: (args) =>
        runAtomCommand(registry, projectEnvironment.closeBotTodos, args, {
          label: "close review bot to-dos",
          reportFailure: false,
        }),
    });
    closersByRegistry.set(registry, closer);
  }
  return closer;
}

/** Reads the bot's to-do list on mobile with optimistic deletions and review closes applied. */
export function useBotTodos(environmentId: EnvironmentId, botShell: EnvironmentThreadShell | null) {
  const registry = useContext(RegistryContext);
  const todoFile = useBotFolderFile(environmentId, botShell, BOT_TODO_FILE);
  const file = todoFile.data;
  const rawTodos = file === null || file.exists === false ? null : parseBotTodoTree(file.contents);
  const pendingDeletedIds = useAtomValue(botTodoPendingDeletesAtom(environmentId));
  const pendingClosedIds = useAtomValue(botTodoPendingClosesAtom(environmentId));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prunes optimistic close state once the list file confirms the item left review
  useEffect(() => {
    if (rawTodos !== null) {
      botTodoCloserFor(registry).prune(environmentId, reviewBotTodoIds(rawTodos));
    }
  }, [environmentId, rawTodos, registry]);

  const todos =
    rawTodos === null
      ? null
      : applyPendingBotTodoCloses(
          applyPendingBotTodoDeletes(rawTodos, pendingDeletedIds),
          pendingClosedIds,
        );

  return {
    todoFile,
    file,
    rawTodos,
    todos,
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

/** Closes review to-dos on mobile directly via `bot.closeTodos` without sending any chat message. */
export function useMobileBotTodoClose(environmentId: EnvironmentId, rawTodos: BotTodoTree | null) {
  const registry = useContext(RegistryContext);
  const canClose = useAtomValue(projectEnvironment.closeBotTodos.permissionAtom(environmentId));
  const swipeCloseErrors = useAtomValue(botTodoSwipeCloseErrorsAtom(environmentId));

  const closeIds = async (todoIds: ReadonlyArray<string>): Promise<boolean> => {
    if (todoIds.length === 0) return false;
    const result = await botTodoCloserFor(registry).close({
      environmentId,
      todoIds,
      ...(rawTodos === null ? {} : { reviewIdsInFile: reviewBotTodoIds(rawTodos) }),
    });
    if (result._tag !== "failure") return result._tag === "success";
    const m = await getMessages();
    const title =
      result.closedIds.length > 1
        ? m(msg("Could not close the to-dos."))
        : m(msg("Could not close the to-do."));
    const detail = errorDisplayMessage(result.error, m);
    Dialog.alert(title, detail ?? m(msg("Try again.")));
    return false;
  };

  return {
    canClose,
    closeTodo: (todo: BotTodo) => closeIds(collectBotTodosToClose(todo)),
    /** The row and the rows under it fly out first. A failure brings them back, with the reason. */
    closeSwipedTodo: (todo: BotTodo) =>
      withThreadDismissal(
        todoIdsIn(todo).map((id) => botTodoRowDismissalKey(environmentId, id)),
        () =>
          botTodoCloserFor(registry).closeSwiped({
            environmentId,
            todo,
            ...(rawTodos === null ? {} : { reviewIdsInFile: reviewBotTodoIds(rawTodos) }),
          }),
        (closed) => closed,
      ),
    swipeCloseErrors,
    closeAllReviewTodos: (tree: BotTodoTree) => closeIds(collectReviewSectionBotTodoIds(tree)),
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
