import type { LegendListRef } from "@legendapp/list/react";

import { useEffect, useState, type RefObject } from "react";

import { finishBotMessageJump, flashBotMessage, type BotMessageJump } from "../../botMessageJump";
import type { TimelineEntry } from "../../session-logic";
import { TIMELINE_MINIMAP_TARGET_OFFSET, type MessagesTimelineRow } from "./MessagesTimeline.logic";
import type { RunId } from "@t3tools/contracts/baseSchemas";

const entryShows = (sourceId: string) => (entry: TimelineEntry) =>
  (entry.kind === "message" && entry.message.id === sourceId) ||
  ((entry.kind === "sent-message" || entry.kind === "proposed-plan") && entry.id === sourceId);

const rowShows = (sourceId: string) => (row: MessagesTimelineRow) =>
  (row.kind === "message" && row.message.id === sourceId) ||
  ((row.kind === "sent-message" || row.kind === "proposed-plan") && row.id === sourceId);

/**
 * Scrolls the timeline to the message a question or a reply asked for and rings it, opening the
 * turn fold that hides it first, as a citation does.
 */
export function useBotMessageJump(input: {
  readonly jump: BotMessageJump | null;
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly foldRunIdOf: (entryId: string) => RunId | undefined;
  readonly openFold: (runId: RunId) => void;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly viewport: HTMLElement | null;
  readonly releaseFollow: () => void;
}) {
  const { jump, listRef, viewport, releaseFollow } = input;
  const [openedFor, setOpenedFor] = useState<BotMessageJump | null>(null);
  if (jump !== null && openedFor !== jump) {
    const entry = input.entries.find(entryShows(jump.sourceId));
    if (entry !== undefined) {
      setOpenedFor(jump);
      const runId = input.foldRunIdOf(entry.id);
      if (runId !== undefined) input.openFold(runId);
    }
  }
  const index = jump === null ? -1 : input.rows.findIndex(rowShows(jump.sourceId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the virtualized list to the asked-for message after the commit that drew its row
  useEffect(() => {
    const list = listRef.current;
    if (jump === null || index < 0 || list === null) return;
    finishBotMessageJump(jump);
    releaseFollow();
    void list
      .scrollToIndex({
        index,
        animated: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        viewOffset: TIMELINE_MINIMAP_TARGET_OFFSET,
      })
      .then(() => {
        const id = CSS.escape(jump.sourceId);
        const node = viewport?.querySelector(
          `[data-assistant-citation-source="${id}"], [data-message-id="${id}"] [data-user-message-bubble]`,
        );
        if (node) flashBotMessage(node);
      });
  }, [jump, index, listRef, viewport, releaseFollow]);
}
