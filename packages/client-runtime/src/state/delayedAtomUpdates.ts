import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

const sources = new WeakMap<AtomRegistry.AtomRegistry, AtomRegistry.AtomRegistry>();

/** The registry behind a view of it, for state that exists once per registry. */
export const sourceRegistry = (registry: AtomRegistry.AtomRegistry): AtomRegistry.AtomRegistry =>
  sources.get(registry) ?? registry;

export interface DelayedAtomUpdates {
  /** Reads and writes the source registry. Only when its subscribers hear of a change differs. */
  readonly registry: AtomRegistry.AtomRegistry;
  /**
   * How long changes gather before subscribers hear of them, all at once. While more keep coming,
   * each wait is twice the one before, up to eight times this delay. 0 passes each change on. What
   * already waits starts its wait over.
   */
  readonly setDelay: (milliseconds: number) => void;
}

/**
 * A view of a registry for a screen that stays mounted out of sight: it keeps up with what changes
 * without rendering every step of a streamed reply.
 */
export function delayAtomUpdates(source: AtomRegistry.AtomRegistry): DelayedAtomUpdates {
  const waiting = new Set<() => void>();
  let delay = 0;
  let wait = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const tellWaiting = () => {
    // Iterating the live set skips a subscriber that an earlier one removed.
    for (const tell of waiting) {
      waiting.delete(tell);
      tell();
    }
  };
  const endWait = () => {
    timer = undefined;
    if (waiting.size === 0) {
      wait = delay;
      return;
    }
    tellWaiting();
    wait = Math.min(wait * 2, delay * 8);
    startWait();
  };
  const startWait = () => {
    // oxlint-disable-next-line effecttsgo/global-timers -- React subscribes outside an Effect runtime.
    timer = setTimeout(endWait, wait);
  };

  const subscribe: AtomRegistry.AtomRegistry["subscribe"] = (atom, listener, options) => {
    const tell = () => listener(source.get(atom));
    let subscribed = false;
    const unsubscribe = source.subscribe(
      atom,
      (value) => {
        // An `immediate` subscriber hears the current value during the call.
        if (delay === 0 || !subscribed) {
          listener(value);
          return;
        }
        waiting.add(tell);
        if (timer === undefined) startWait();
      },
      options,
    );
    subscribed = true;
    return () => {
      waiting.delete(tell);
      unsubscribe();
    };
  };

  const registry = new Proxy(source, {
    get: (target, key) => {
      if (key === "subscribe") return subscribe;
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  sources.set(registry, source);

  return {
    registry,
    setDelay: (milliseconds) => {
      delay = milliseconds;
      wait = milliseconds;
      clearTimeout(timer);
      timer = undefined;
      if (delay === 0) tellWaiting();
      else if (waiting.size > 0) startWait();
    },
  };
}
