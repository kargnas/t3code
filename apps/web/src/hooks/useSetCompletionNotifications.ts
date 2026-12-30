import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, useMessages } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";

export function useSetCompletionNotifications() {
  const m = useMessages();
  const setCompletionNotifications = useOrchestrationCommand(
    threadEnvironment.setCompletionNotifications,
    { reportFailure: false },
  );
  return async (threadRef: ScopedThreadRef, muted: boolean) => {
    const result = await setCompletionNotifications({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, muted },
    });
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Failed to update notifications")),
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
      }),
    );
  };
}
