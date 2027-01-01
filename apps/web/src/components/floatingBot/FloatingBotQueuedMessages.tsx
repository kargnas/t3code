import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { queuedRunEditBlockedReason } from "@t3tools/client-runtime/queued-run-edit";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { getUserQueuedThreadRuns } from "@t3tools/client-runtime/state/thread-workflows";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { useRouter } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { type Ref, useRef } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { effectiveShortcutsForCommand, shortcutLabelForCommand } from "../../keybindings";
import { useQuietThreadProjection, useThreadStructureValue } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { QueuedRunsControl, type QueuedRunsControlHandle } from "../chat/QueuedRunsControl";
import { selectPendingRequests } from "../chat/threadSelections";
import { useQueuedRunEdit } from "../chat/useQueuedRunEdit";

const selectHasQueue = (structure: ThreadStructure | null) =>
  structure !== null && getUserQueuedThreadRuns(structure).length > 0;

/**
 * The queued message open for editing, which the floating bot shares with the main window. The
 * panel puts the caret in its composer by itself, because only that gives the dock's window the keys.
 */
export function useFloatingBotQueuedEdit(
  threadRef: ScopedThreadRef,
  onError: (message: string) => void,
) {
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const openQuestionCount =
    useThreadStructureValue(threadRef, selectPendingRequests)?.userInputs.length ?? 0;
  const threadKeyRef = useRef(scopedThreadKey(threadRef));
  const promptRef = useRef("");
  const composerRef = useRef(null);
  const edit = useQueuedRunEdit({
    environmentId: threadRef.environmentId,
    routeThreadRef: threadRef,
    currentRouteThreadKeyRef: threadKeyRef,
    threadDraftTarget: threadRef,
    activeThreadId: projection === null ? null : threadRef.threadId,
    serverProjection: projection,
    openQuestionCount,
    promptRef,
    composerRef,
    onLeftQueue: onError,
    onSendError: onError,
  });
  return { ...edit, openQuestionCount };
}

interface FloatingBotQueuedMessagesProps {
  readonly threadRef: ScopedThreadRef;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly queueRef: Ref<QueuedRunsControlHandle>;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
  readonly onFocusComposer: () => void;
  readonly onError: (message: string) => void;
}

/** The messages that wait their turn, as the main window's chat lists them. */
export function FloatingBotQueuedMessages(props: FloatingBotQueuedMessagesProps) {
  return useThreadStructureValue(props.threadRef, selectHasQueue) ? (
    <QueuedMessages {...props} />
  ) : null;
}

function QueuedMessages({
  threadRef,
  keybindings,
  queueRef,
  onExpandImage,
  onFocusComposer,
  onError,
}: FloatingBotQueuedMessagesProps) {
  const m = useMessages();
  const router = useRouter();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const edit = useFloatingBotQueuedEdit(threadRef, onError);
  const steerShortcuts = effectiveShortcutsForCommand(keybindings, "thread.steerQueuedMessage", {
    context: { terminalFocus: false },
  });
  return (
    <QueuedRunsControl
      ref={queueRef}
      floating
      canOperateThread={canOperate}
      steerShortcut={
        steerShortcuts.find(({ ctrlKey, shiftKey }) => ctrlKey && !shiftKey) ??
        steerShortcuts[0] ??
        null
      }
      editShortcutLabel={shortcutLabelForCommand(keybindings, "thread.editQueuedMessage", {
        context: { composerFocus: true },
      })}
      environmentId={threadRef.environmentId}
      threadId={threadRef.threadId}
      optimisticMessages={[]}
      editingRunId={edit.editingRunId}
      isSavingEdit={edit.isSaving}
      editBlockedReason={queuedRunEditBlockedReason(
        { openQuestionCount: edit.openQuestionCount, otherEditOpen: edit.isEditing },
        m,
      )}
      onEditQueuedRun={(request) => {
        edit.beginEdit(request);
        onFocusComposer();
      }}
      onCancelEdit={() => {
        edit.cancelEdit();
        onFocusComposer();
      }}
      timestampFormat={timestampFormat}
      onOpenThread={(threadId, environmentId) =>
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(
            scopeThreadRef(environmentId ?? threadRef.environmentId, threadId),
          ),
        })
      }
      onImageExpand={onExpandImage}
      onError={onError}
    />
  );
}
