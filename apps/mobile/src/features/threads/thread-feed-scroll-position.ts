import type { LegendListRef } from "@legendapp/list/react-native";

export interface ThreadWorkGroupScrollPosition {
  readonly rowId: string;
  readonly offsetWithinRow: number;
  readonly scrollOffset: number;
}

export function resolveThreadWorkGroupInitialScroll(
  rows: ReadonlyArray<{ readonly id: string }>,
  position: ThreadWorkGroupScrollPosition | undefined,
) {
  const index = position ? rows.findIndex((row) => row.id === position.rowId) : -1;
  return index >= 0 && position ? { index, viewOffset: -position.offsetWithinRow } : undefined;
}

export function resolveThreadFeedSubmissionAnchor<AnchorId>(input: {
  readonly currentAnchorMessageId: AnchorId | null;
  readonly submittedMessageId: AnchorId;
  readonly hasStartedTurn: boolean;
  readonly hasUserMessage: boolean;
  readonly queuedMessageCount: number;
  readonly deliveryDeferred: boolean;
}): AnchorId | null {
  // Keeping the first message's anchor holds a short thread in place; a follow-up never anchors.
  if (input.currentAnchorMessageId !== null) {
    return input.currentAnchorMessageId;
  }

  if (input.deliveryDeferred || input.hasStartedTurn || input.hasUserMessage) {
    return null;
  }

  return input.queuedMessageCount > 0 ? null : input.submittedMessageId;
}

export interface ThreadFeedReflowAnchor {
  readonly key: string;
  /** How far into the row the reading line falls, as a fraction of its height. */
  readonly ratio: number;
  readonly size: number;
}

/** The visible row under the reading line (in item positions) and the line's place in it. */
export function resolveThreadFeedReflowAnchor(
  rows: ReadonlyArray<{ readonly id: string }>,
  state: Pick<
    ReturnType<LegendListRef["getState"]>,
    "start" | "end" | "positionAtIndex" | "sizeAtIndex"
  >,
  readingLine: number,
): ThreadFeedReflowAnchor | undefined {
  for (let index = state.start; index <= state.end; index++) {
    const row = rows[index];
    const position = state.positionAtIndex(index);
    const size = state.sizeAtIndex(index);
    if (!row || position === undefined || !size) continue;
    if (readingLine >= position && readingLine < position + size) {
      return { key: row.id, ratio: (readingLine - position) / size, size };
    }
  }
  return undefined;
}

const ROW_SHOWN_MAX_CHECKS = 120;

/**
 * Resolves once the native list shows a row that `scrollToIndex` went to. The list also calls a
 * scroll done on a late event from the end it left, and takes the feed back there as soon as it may
 * follow the end again.
 */
export async function threadFeedShowsRow(
  list: Pick<LegendListRef, "getState">,
  index: number,
): Promise<void> {
  // Counts checks, not time: a busy UI thread holds back the scroll and these timers alike.
  for (let check = 0; check < ROW_SHOWN_MAX_CHECKS; check++) {
    const state = list.getState();
    const nativeScroll = state.contentLength - state.scrollLength - state.distanceFromEnd;
    const rowTop = state.positionAtIndex(index) - nativeScroll;
    if (rowTop < state.scrollLength && rowTop + state.sizeAtIndex(index) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
}

/** Where a reader left a feed: its first visible row, and how far the viewport's top is into it. */
export interface ThreadFeedPosition {
  readonly rowId: string;
  readonly offsetWithinRow: number;
}

export function isThreadFeedPosition(value: unknown): value is ThreadFeedPosition {
  return (
    typeof value === "object" &&
    value !== null &&
    "rowId" in value &&
    typeof value.rowId === "string" &&
    value.rowId.length > 0 &&
    "offsetWithinRow" in value &&
    typeof value.offsetWithinRow === "number" &&
    Number.isFinite(value.offsetWithinRow)
  );
}

/**
 * The position to remember for a feed: null at the end, where it reopens following new messages,
 * and undefined while the list has no row to name, which keeps what was remembered.
 */
export function resolveThreadFeedPosition(
  state: Pick<ReturnType<LegendListRef["getState"]>, "isAtEnd" | "isFollowingEnd">,
  anchor: ReturnType<LegendListRef["anchorVisibleContent"]>,
): ThreadFeedPosition | null | undefined {
  if (state.isAtEnd || state.isFollowingEnd) return null;
  return anchor && { rowId: anchor.key, offsetWithinRow: Math.round(anchor.offset) };
}
