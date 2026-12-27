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
  return { built, contentRef };
}
