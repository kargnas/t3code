import { isBotThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";

import { backgroundWorkHoldsCompletion } from "./orchestrationV2PendingBackgroundWork.ts";
import { visibleThreadPullRequests } from "./threadPullRequests.ts";

const isAtWork = (thread: OrchestrationV2ThreadShell) => {
  switch (thread.status) {
    case "queued":
    case "preparing":
    case "starting":
    case "running":
    case "waiting":
      return true;
    case "idle":
    case "completed":
    case "failed":
    case "cancelled":
    case "interrupted":
    case "rolled_back":
      return (
        thread.activeRunId !== null ||
        backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? [])
      );
  }
};

/**
 * Names the content a thread's summary describes: the same value means the same summary still
 * holds. Null when the thread gets no summary: it is at work or empty, it is the bot's endless
 * conversation, or it lives inside another thread's view, as subagents and side chats do.
 */
export function threadSummaryRevision(thread: OrchestrationV2ThreadShell): string | null {
  if (
    thread.deletedAt !== null ||
    thread.visibleItemCount === 0 ||
    isBotThreadId(thread.id) ||
    !isListedThreadLineage(thread.lineage) ||
    isAtWork(thread)
  ) {
    return null;
  }
  return JSON.stringify([
    thread.latestRunId,
    thread.status,
    // Tells one rewind from the next: each leaves the same latest run, rolled back. Elsewhere the
    // count also changes without new content, as when a turn's checkpoint is saved late.
    thread.status === "rolled_back" ? thread.visibleItemCount : null,
    // A pull request merged elsewhere changes what is left to do without a new message. One that
    // was not read yet is almost always the one this turn opened.
    ...visibleThreadPullRequests(thread.pullRequests ?? []).map(
      (link) => `${link.repository}#${link.number}=${link.snapshot?.state ?? "open"}`,
    ),
  ]);
}
