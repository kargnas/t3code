import {
  startTransition,
  useDeferredValue,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

// Past the motion that opens the surface around the panel.
const PREBUILD_DELAY_MS = 1000;

/**
 * For an element that is closed but keeps its place and size: nothing in it draws, takes focus or
 * reaches a screen reader, and the clip lets clicks through its own box. The browser keeps the
 * contents' styles and layout, so showing it again is cheap. `inert`, `invisible` and
 * `pointer-events-none` are inherited, so each of them would restyle everything inside.
 */
export const CLOSED_PANEL_CLASS_NAME = "[clip-path:inset(50%)] [content-visibility:hidden]";

/**
 * Holds the animations in a panel while it is closed. None starts in contents the browser skips,
 * but Chromium draws a frame in every refresh for one that was running before.
 */
export function useAnimationsHeldWhileClosed(
  open: boolean,
  contentRef: RefObject<HTMLElement | null>,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the browser runs the animations, so it has to be told to hold them
  useEffect(() => {
    if (open) return;
    const held = new Set<HTMLElement>();
    for (const animation of contentRef.current?.getAnimations({ subtree: true }) ?? []) {
      // Not the transitions: one of them can be what hides the panel.
      if (!("animationName" in animation) || animation.playState !== "running") continue;
      const target = (animation.effect as KeyframeEffect | null)?.target as HTMLElement | null;
      if (target?.style !== undefined) held.add(target);
    }
    // Not Animation.pause(): after it the browser ignores the animation's own play state for good.
    for (const element of held) element.style.animationPlayState = "paused";
    // Skipped contents take a new style only when asked for it.
    for (const element of held) void getComputedStyle(element).animationPlayState;
    return () => {
      for (const element of held) element.style.animationPlayState = "";
    };
  }, [open, contentRef]);
}

/**
 * Builds a panel ahead of its first opening and keeps it, so opening one only shows it. The caller
 * renders the contents once `built`, inside the element that takes `contentRef` and that has
 * `CLOSED_PANEL_CLASS_NAME` while closed.
 */
export function usePrebuiltPanel(open: boolean): {
  readonly built: boolean;
  readonly contentRef: RefObject<HTMLDivElement | null>;
} {
  const contentRef = useRef<HTMLDivElement>(null);
  const [built, setBuilt] = useState(false);
  // Deferred, so a surface that opens with its panel open is drawn before the panel is built.
  const opened = useDeferredValue(open, false);
  if (opened && !built) setBuilt(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer builds the closed panel once the surface around it has settled
  useEffect(() => {
    if (built) return;
    const timer = window.setTimeout(() => startTransition(() => setBuilt(true)), PREBUILD_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [built]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lays the hidden contents out once, which the browser otherwise puts off until they first show
  useEffect(() => {
    if (!built) return;
    const timer = window.setTimeout(() => {
      contentRef.current?.firstElementChild?.getBoundingClientRect();
    });
    return () => window.clearTimeout(timer);
  }, [built]);
  useAnimationsHeldWhileClosed(open, contentRef);
  return { built, contentRef };
}
