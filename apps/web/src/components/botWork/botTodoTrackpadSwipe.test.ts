import { describe, expect, it } from "vite-plus/test";

import {
  NEW_TRACKPAD_SWIPE,
  stepTrackpadSwipe,
  todoSwipeCloseDistance,
} from "./botTodoTrackpadSwipe";

const LIFT = [0, 0] as const;

/** The distance the swipe was let go at, or null while it never became a left swipe. */
function releasedAt(events: ReadonlyArray<readonly [number, number]>, shiftKey = false) {
  let swipe = NEW_TRACKPAD_SWIPE;
  let released: number | null = null;
  for (const [deltaX, deltaY] of events) {
    const step = stepTrackpadSwipe(swipe, {
      deltaX,
      deltaY,
      deltaMode: 0,
      shiftKey,
      ctrlKey: false,
    });
    swipe = step.swipe;
    if (step.releasedAt !== undefined) {
      expect(released).toBeNull();
      released = step.releasedAt;
    }
  }
  return released;
}

describe("to-do trackpad swipe", () => {
  it.each([
    ["counts the fingers' travel, not the momentum after them", [[90, 2], [60, 1], LIFT, [80, 0], [70, 0]], 150], // prettier-ignore
    ["follows the fingers back", [[90, 0], [60, 0], [-120, 0], LIFT], 30], // prettier-ignore
    ["ends at the momentum when no empty event marks the lift", [[100, 0], [40, 0], [37, 0], [34, 0], [31.3, 0], [28.8, 0], [26, 0]], 242.3], // prettier-ignore
    ["leaves a right swipe alone", [[-90, 0], [-60, 0], LIFT], null],
    ["leaves a vertical scroll alone", [[5, 30], [40, 60], LIFT], null],
    ["gives up a swipe that turns into a scroll", [[20, 2], [2, 80], LIFT], 0],
  ] as const)("%s", (_name, events, expected) => {
    expect(releasedAt(events)).toBe(expected);
  });

  it("leaves a sideways Shift scroll alone", () => {
    expect(releasedAt([[200, 0], LIFT], true)).toBeNull();
  });

  it("asks for more travel on a wider row, and never for a flick", () => {
    expect(todoSwipeCloseDistance(200)).toBe(120);
    expect(todoSwipeCloseDistance(400)).toBe(160);
  });
});
