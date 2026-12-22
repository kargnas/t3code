import {
  isMomentumTail,
  isVerticalScroll,
  MOMENTUM_SAMPLE_SIZE,
  SWIPE_AXIS_LOCK_DISTANCE,
} from "../HistorySwipeNavigation";

const CLOSE_FRACTION = 0.4;
const CLOSE_MIN_DISTANCE = 120;

/** How far left a row has to be let go to close; short of that it returns. */
export const todoSwipeCloseDistance = (rowWidth: number) =>
  Math.max(CLOSE_MIN_DISTANCE, rowWidth * CLOSE_FRACTION);

export type TrackpadSwipe =
  | { readonly kind: "pending"; readonly x: number; readonly y: number }
  | {
      readonly kind: "tracking";
      /** Pixels to the left, never negative. */
      readonly distance: number;
      readonly travelX: number;
      readonly travelY: number;
      readonly deltas: readonly number[];
    }
  /** Not a left swipe, or one that ended: the rest of its events, momentum included, do nothing. */
  | { readonly kind: "ignored" };

export const NEW_TRACKPAD_SWIPE: TrackpadSwipe = { kind: "pending", x: 0, y: 0 };

type SwipeWheelEvent = Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "shiftKey" | "ctrlKey">;

/**
 * A left swipe after one more wheel event. `releasedAt` is set once, when the swipe ends: the
 * distance it was let go at, or 0 when it turned into something else.
 */
export function stepTrackpadSwipe(
  swipe: TrackpadSwipe,
  event: SwipeWheelEvent,
): { readonly swipe: TrackpadSwipe; readonly releasedAt?: number } {
  const ignored = { kind: "ignored" } as const;
  if (swipe.kind === "ignored") return { swipe };
  if (event.shiftKey || event.ctrlKey || event.deltaMode !== 0) {
    return swipe.kind === "tracking" ? { swipe: ignored, releasedAt: 0 } : { swipe: ignored };
  }
  if (swipe.kind === "pending") {
    const x = swipe.x + event.deltaX;
    const y = swipe.y + event.deltaY;
    const [travelX, travelY] = [Math.abs(x), Math.abs(y)];
    if (travelX + travelY < SWIPE_AXIS_LOCK_DISTANCE) return { swipe: { kind: "pending", x, y } };
    return x <= travelY || isVerticalScroll(travelX, travelY)
      ? { swipe: ignored }
      : { swipe: { kind: "tracking", distance: x, travelX, travelY, deltas: [] } };
  }
  // macOS ends the finger phase with an empty event, before any momentum.
  if (event.deltaX === 0 && event.deltaY === 0) {
    return { swipe: ignored, releasedAt: swipe.distance };
  }
  const travelX = swipe.travelX + Math.abs(event.deltaX);
  const travelY = swipe.travelY + Math.abs(event.deltaY);
  if (isVerticalScroll(travelX, travelY)) return { swipe: ignored, releasedAt: 0 };
  const deltas = [...swipe.deltas.slice(1 - MOMENTUM_SAMPLE_SIZE), event.deltaX];
  if (isMomentumTail(deltas)) return { swipe: ignored, releasedAt: swipe.distance };
  const distance = Math.max(0, swipe.distance + event.deltaX);
  return { swipe: { kind: "tracking", distance, travelX, travelY, deltas } };
}
