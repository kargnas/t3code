import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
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
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";
import { getMessages, msg } from "gt-react";
import { useContext, useEffect } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useQuietThreadShell } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { toastManager } from "../ui/toast";
import { useBotFileRevision, useBotFolderFile } from "./BotQuestions";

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

/** Reads the bot's to-do list with optimistic deletions and review closes applied. */
export function useBotTodos(botRef: ScopedThreadRef) {
  const registry = useContext(RegistryContext);
  const botShell = useQuietThreadShell(botRef);
  const revision = useBotFileRevision(botShell);
  const todoFile = useBotFolderFile(botRef.environmentId, BOT_TODO_FILE, revision);
  const file = todoFile.data;
  const rawTodos = file === null || file.exists === false ? null : parseBotTodoTree(file.contents);
  const pendingDeletedIds = useAtomValue(botTodoPendingDeletesAtom(botRef.environmentId));
  const pendingClosedIds = useAtomValue(botTodoPendingClosesAtom(botRef.environmentId));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prunes optimistic close state once the list file confirms the item left review
  useEffect(() => {
    if (rawTodos !== null) {
      botTodoCloserFor(registry).prune(botRef.environmentId, reviewBotTodoIds(rawTodos));
    }
  }, [botRef.environmentId, rawTodos, registry]);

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

/** Closes review to-dos directly via `bot.closeTodos` without sending any chat message. */
export function useWebBotTodoClose(environmentId: EnvironmentId, rawTodos: BotTodoTree | null) {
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
    const detail = thrownErrorMessage(result.error, m);
    toastManager.add({
      type: "error",
      title,
      ...(detail === null ? {} : { description: detail }),
    });
    return false;
  };

  return {
    canClose,
    closeTodo: (todo: BotTodo) => closeIds(collectBotTodosToClose(todo)),
    /** A failure stays in `swipeCloseErrors` for the row instead of a toast. */
    closeSwipedTodo: (todo: BotTodo) =>
      botTodoCloserFor(registry).closeSwiped({
        environmentId,
        todo,
        ...(rawTodos === null ? {} : { reviewIdsInFile: reviewBotTodoIds(rawTodos) }),
      }),
    swipeCloseErrors,
    closeAllReviewTodos: (tree: BotTodoTree) => closeIds(collectReviewSectionBotTodoIds(tree)),
  };
}

/** Inserts a to-do mention into the bot thread's composer draft without sending a message. */
export function mentionWebBotTodo(botRef: ScopedThreadRef, todo: BotTodo): void {
  const store = useComposerDraftStore.getState();
  const currentPrompt = store.getComposerDraft(botRef)?.prompt ?? "";
  store.setPrompt(botRef, appendBotTodoMention(currentPrompt, todo));
}
