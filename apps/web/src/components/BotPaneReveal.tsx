import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

import { useStableCallback } from "../hooks/useStableCallback";
import { observeResize } from "../lib/observeResize";

type Curve = readonly [x1: number, y1: number, x2: number, y2: number];

// The bridge's neck, whose times are in index.css, takes this long to reach the pane.
const SPREAD_DELAY_MS = 170;
const SPREAD = { duration: 300, curve: [0.32, 0.72, 0, 1] as Curve };
const FOLD = { duration: 160, curve: [0.42, 0, 1, 1] as Curve };
const REDUCED_MOTION_MS = 120;
// In diagonals of the pane. The circle's centre is on the pane's side, so it holds all of the pane, and
// the motion ends, a little before its full size.
const FULL_RADIUS = 1.5 / Math.SQRT2;
const WHOLE_SHARE = 1 / FULL_RADIUS;
const LEAST_SHOWN_SHARE = 0.05;
// Between two steps the two scales miss each other's inverse, which moves the pane's text. In a large
// window that is a thirtieth of a pixel, and half a pixel, which blurs it, with a fourth of the steps.
const STEPS = 256;
// Chromium draws a layer at the largest scale its animation gives it, 40 times too large for the
// pane, unless a layer around it has a scale animation whose largest scale is not 1. The depth, which
// a plain `scale()` leaves at 1, counts, and so does the step at the element's plain size that the
// browser adds when the last keyframe's offset is not exactly 1.
const FULL_SCALE = 0.5;
// Too faint to see. At 0 Chromium draws nothing ahead, and the pane would come in with parts missing.
const UNSEEN = 0.001;

const bezier = (s: number, first: number, second: number) =>
  3 * (1 - s) ** 2 * s * first + 3 * (1 - s) * s ** 2 * second + s ** 3;

function timeShareAt([x1, y1, x2, y2]: Curve, progress: number): number {
  let low = 0;
  let high = 1;
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2;
    if (bezier(middle, y1, y2) < progress) low = middle;
    else high = middle;
  }
  return bezier(low, x1, x2);
}

interface Step {
  readonly ms: number;
  /** Of the circle's full size. */
  readonly share: number;
  /** Whether the pane can be seen. While it waits it lies there whole, for the browser to draw it. */
  readonly shows: boolean;
}

function botPaneMotion(from: number, opening: boolean): ReadonlyArray<Step> {
  const { duration, curve } = opening ? SPREAD : FOLD;
  const to = opening ? 1 : 0;
  const start = Math.sqrt(Math.max(from, LEAST_SHOWN_SHARE));
  const end = Math.sqrt(opening ? WHOLE_SHARE : LEAST_SHOWN_SHARE);
  const wait = from === 0 ? SPREAD_DELAY_MS : 0;
  const travel = duration * Math.abs(to - from);
  const steps = Array.from({ length: STEPS + 1 }, (_, index): Step => {
    const share = (start + ((end - start) * index) / STEPS) ** 2;
    return {
      ms: wait + timeShareAt(curve, (share - from) / (to - from)) * travel,
      share,
      shows: true,
    };
  });
  const first = steps[0]!;
  if (wait > 0) {
    steps.unshift({ ms: 0, share: 1, shows: false }, { ...first, share: 1, shows: false });
  }
  if (!opening) steps.push({ ...steps[STEPS]!, shows: false });
  return steps;
}

function shareAt(steps: ReadonlyArray<Step>, ms: number): number {
  const next = steps.find((step) => step.ms >= ms) ?? steps.at(-1)!;
  return next.shows ? next.share : 0;
}

interface Run {
  readonly share: () => number;
  readonly stop: () => void;
}

function playCircle(
  {
    circle,
    pane,
    guard,
    container,
  }: Readonly<Record<"circle" | "pane" | "guard" | "container", HTMLElement>>,
  { from, opening, startedAt }: { from: number; opening: boolean; startedAt: number | null },
  settled: () => void,
): Run {
  // Not the rounded client size: the chat would wrap anew at each end of the motion in a zoomed window.
  const { width, height } = container.getBoundingClientRect();
  const sheet = pane.firstElementChild!;
  const diagonal = Math.hypot(sheet.clientWidth, sheet.clientHeight);
  const radius = Math.ceil((FULL_RADIUS * diagonal) / FULL_SCALE);
  const joint = "calc(var(--bot-tab-top) + var(--bot-tab-height) / 2)";
  const steps = botPaneMotion(from, opening);
  const duration = steps.at(-1)!.ms;
  circle.style.cssText = `inset:auto;left:${-radius}px;top:calc(${joint} - ${radius}px);width:${2 * radius}px;height:${2 * radius}px;border-radius:50%;overflow:clip`;
  pane.style.cssText = `inset:auto;left:${radius}px;top:calc(${radius}px - ${joint});width:${width}px;height:${height}px;transform-origin:0 ${joint}`;
  const offset = steps.map((step) => step.ms / duration);
  const scales = steps.map((step) => step.share * FULL_SCALE);
  const timing = { duration, fill: "both" } as const;
  const animations = [
    circle.animate(
      {
        offset,
        transform: scales.map((scale) => `scale3d(${scale}, ${scale}, ${FULL_SCALE})`),
        opacity: steps.map(({ shows }) => (shows ? 1 : UNSEEN)),
      },
      timing,
    ),
    pane.animate({ offset, transform: scales.map((scale) => `scale(${1 / scale})`) }, timing),
  ];
  if (from === 0) {
    const waiting = { duration: SPREAD_DELAY_MS };
    animations.push(guard.animate({ pointerEvents: ["auto", "auto"] }, waiting));
  }
  if (startedAt !== null) for (const animation of animations) animation.startTime = startedAt;
  const [grow] = animations;
  const stop = () => {
    stopWatching();
    grow!.onfinish = null;
    for (const animation of animations) animation.cancel();
    circle.style.cssText = "";
    pane.style.cssText = "";
  };
  const stopWatching = observeResize(container, () => {
    const box = container.getBoundingClientRect();
    if (box.width !== width || box.height !== height) settled();
  });
  grow!.onfinish = settled;
  return { share: () => shareAt(steps, Number(grow!.currentTime ?? 0)), stop };
}

/**
 * Spreads the bot pane from the bridge's joint and folds it back. The circle is a round box that
 * scales with the pane in it scaling the other way, because the compositor draws both by itself: a
 * `clip-path` stands still whenever the page's thread is busy.
 */
export function BotPaneReveal({
  container,
  open,
  shown,
  spreads,
  pressedAtRef,
  onEarlyPress,
  onSpread,
  onFolded,
  children,
}: {
  readonly container: HTMLElement;
  readonly open: boolean;
  /** Whether the container shows its contents, from a moment after the press until they are gone. */
  readonly shown: boolean;
  readonly spreads: boolean;
  /** When the press came that opens the pane, on the page's clock. */
  readonly pressedAtRef: RefObject<number>;
  /** A press where the pane already lies while it cannot be seen yet. */
  readonly onEarlyPress: () => void;
  readonly onSpread: () => void;
  readonly onFolded: () => void;
  readonly children: ReactNode;
}) {
  const circleRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const guardRef = useRef<HTMLDivElement>(null);
  const outRef = useRef(false);
  const runRef = useRef<Run | null>(null);

  const stop = useStableCallback(() => {
    runRef.current?.stop();
    runRef.current = null;
  });
  const move = useStableCallback((opening: boolean) => {
    const circle = circleRef.current;
    const pane = paneRef.current;
    const guard = guardRef.current;
    const view = container.ownerDocument.defaultView;
    if (circle === null || pane === null || guard === null || view === null) return;
    const from = runRef.current?.share() ?? (opening ? 0 : 1);
    const settled = () => {
      if (!opening) {
        onFolded();
        return;
      }
      onSpread();
      stop();
    };
    stop();
    if (!spreads || (opening ? from >= WHOLE_SHARE : from === 0)) {
      settled();
      return;
    }
    // Timed from the press, so that a pane that takes long to show is not late as well.
    const startedAt =
      opening && from === 0
        ? Math.max(pressedAtRef.current, performance.now() - SPREAD_DELAY_MS)
        : null;
    if (view.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const fade = circle.animate(
        { opacity: opening ? [0, 1] : [1, 0] },
        { duration: REDUCED_MOTION_MS, fill: "both" },
      );
      if (startedAt !== null) fade.startTime = startedAt;
      fade.onfinish = settled;
      const stopFade = () => {
        fade.onfinish = null;
        fade.cancel();
      };
      runRef.current = { share: () => (opening ? 1 : 0), stop: stopFade };
      return;
    }
    runRef.current = playCircle(
      { circle, pane, guard, container },
      { from, opening, startedAt },
      settled,
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the browser's own animation in the frame that shows or folds the pane
  useLayoutEffect(() => {
    const out = open && shown;
    if (outRef.current === out) return;
    outRef.current = out;
    if (shown) move(out);
  }, [open, shown, move]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a finished fold keeps the pane out of sight until the container hides it; ended sooner, the whole pane would show for a frame
  useLayoutEffect(() => (shown ? stop : undefined), [shown, stop]);

  return (
    <>
      <div ref={circleRef} className="absolute inset-0">
        <div ref={paneRef} className="absolute inset-0">
          {children}
        </div>
      </div>
      <div ref={guardRef} className="absolute inset-0" onClick={onEarlyPress} />
    </>
  );
}
