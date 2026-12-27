import { minuteTick } from "@t3tools/client-runtime/clock";
import { useSyncExternalStore } from "react";

export function useNowMinute(): string {
  return useSyncExternalStore(minuteTick.subscribe, minuteTick.getSnapshot, minuteTick.getSnapshot);
}

/** A text about the current minute. Renders again only in a minute that changes the text. */
export function useMinuteText(textAt: (nowMs: number) => string): string {
  const getSnapshot = () => textAt(Date.parse(`${minuteTick.getSnapshot()}:00.000Z`));
  return useSyncExternalStore(minuteTick.subscribe, getSnapshot, getSnapshot);
}
