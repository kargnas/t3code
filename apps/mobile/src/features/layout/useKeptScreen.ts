import {
  cloneElement,
  createContext,
  use,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useState,
  type ReactElement,
} from "react";

/** For a screen that can stay mounted while it is closed, as the bot's does on Android. */
export const KeptScreenContext = createContext<{
  readonly open: boolean;
  /** Differs from one opening to the next, for what a new screen would read again. */
  readonly opening?: string | undefined;
}>({ open: true });

/** Runs `onClose` as the screen closes, whether or not that unmounts it. */
export function useScreenClose(onClose: () => void) {
  const { open } = use(KeptScreenContext);
  const close = useEffectEvent(onClose);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a closed screen can stay mounted, so what closing ends cannot wait for the unmount
  useEffect(() => {
    if (open) return () => close();
  }, [open]);
}

interface ScreenRoute {
  readonly key: string;
  readonly params?: object | undefined;
}

const showSame = (a: ScreenRoute, b: ScreenRoute) =>
  JSON.stringify(a.params) === JSON.stringify(b.params);

/**
 * One screen for a route that opens and closes again and again. It is made before the first
 * opening and kept from one to the next, because mounting it takes far longer than its slide.
 */
export function useKeptScreen<Route extends ScreenRoute>(input: {
  readonly opened: Route | null;
  /** What the next opening is expected to show. Null keeps no closed screen. */
  readonly next: Route | null;
  readonly render: (route: Route) => ReactElement;
}) {
  const { opened, next, render } = input;
  const deferredNext = useDeferredValue(opened === null ? next : null, null);
  const [kept, setKept] = useState<{
    readonly route: Route;
    readonly element: ReactElement;
  } | null>(null);
  const show = (route: Route) => setKept({ route, element: render(route) });

  if (opened !== null) {
    if (kept?.route.key !== opened.key || !showSame(kept.route, opened)) show(opened);
  } else if (next === null) {
    if (kept !== null) setKept(null);
  } else if (deferredNext !== null && (kept === null || !showSame(kept.route, deferredNext))) {
    show(deferredNext);
  }

  return {
    // With the key of its route, each opening would mount a new screen.
    screen: kept && cloneElement(kept.element, { key: "kept" }),
    opening: kept?.route.key,
  };
}
