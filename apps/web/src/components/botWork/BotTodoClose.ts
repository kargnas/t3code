import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  BOT_TODO_FILE,
  appendBotTodoMention,
  applyPendingBotTodoChanges,
  botListRevision,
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
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { useContext, useEffect } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { botQuestionIgnore } from "../../state/bot";
import { useQuietThreadShell, useThreadItemCount } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { shownDraftTarget } from "../chat/useQueuedRunEdit";
import { useBotFileRevision, useBotFolderFile } from "./BotQuestions";
import { useBotTodoRegrouping } from "./BotTodoRegroup";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

const closersByRegistry = new WeakMap<
  AtomRegistry.AtomRegistry,
  ReturnType<typeof createBotTodoCloser>
>();

function botTodoCloserFor(registry: AtomRegistry.AtomRegistry) {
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
  window.addEventListener("pagehide", closer.flush);
  // Quitting the desktop app destroys its windows without a pagehide.
  window.desktopBridge?.onQuitShortcut(closer.flush);
  return closer;
}

/** The bot's to-do list, with this device's changes that its file does not have yet. */
export function useBotTodos(botRef: ScopedThreadRef) {
  const registry = useContext(RegistryContext);
  const botShell = useQuietThreadShell(botRef);
  const runEndedAt = useBotFileRevision(botShell);
  const regrouping = useBotTodoRegrouping(botRef);
  const steps = useThreadItemCount(regrouping ? botRef : null);
  const changed = useAtomValue(botQuestionIgnore.changedAtom(botRef.environmentId));
  const todoFile = useBotFolderFile(
    botRef.environmentId,
    BOT_TODO_FILE,
    botListRevision(runEndedAt, steps, changed),
  );
  const file = todoFile.data;
  const rawTodos = file === null || file.exists === false ? null : botTodoTreeOf(file.contents);
  const deletedIds = useAtomValue(botTodoPendingDeletesAtom(botRef.environmentId));
  const closedIds = useAtomValue(botTodoPendingClosesAtom(botRef.environmentId));
  const held = useAtomValue(botTodoHeldClosesAtom(botRef.environmentId));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the closer, which outlives this view, what the list file has now
  useEffect(() => {
    if (rawTodos !== null) botTodoCloserFor(registry).read(botRef.environmentId, rawTodos);
  }, [botRef.environmentId, rawTodos, registry]);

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

/** Closes review to-dos via `bot.closeTodos` without sending any chat message. */
export function useWebBotTodoClose(environmentId: EnvironmentId) {
  const registry = useContext(RegistryContext);
  const canClose = useAtomValue(projectEnvironment.closeBotTodos.permissionAtom(environmentId));
  const closeErrors = useAtomValue(botTodoCloseErrorsAtom(environmentId));
  return {
    canClose,
    /** Why the last close of a row failed, by the row. */
    closeErrors,
    /** Closes at once, with no way back. */
    closeNow: (todo: BotTodo) =>
      botTodoCloserFor(registry).close({
        environmentId,
        rowKey: botTodoRowKey(todo),
        todoIds: collectBotTodosToClose(todo),
      }),
    /** Closes after a time in which `undoClose` takes it back. */
    holdClose: (
      close: Omit<BotTodoRowClose, "environmentId"> & { readonly title: string | null },
    ) => botTodoCloserFor(registry).hold({ environmentId, ...close }),
    undoClose: (heldId: string) => botTodoCloserFor(registry).undo(environmentId, heldId),
  };
}

/** Inserts a to-do mention into the draft the bot's composer shows, without sending a message. */
export function mentionWebBotTodo(botRef: ScopedThreadRef, todo: BotTodo): void {
  const store = useComposerDraftStore.getState();
  const target = shownDraftTarget(botRef);
  const currentPrompt = store.getComposerDraft(target)?.prompt ?? "";
  store.setPrompt(target, appendBotTodoMention(currentPrompt, todo));
}
