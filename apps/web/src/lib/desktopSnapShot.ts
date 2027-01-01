import type { DesktopBridge } from "@t3tools/contracts/ipc";

const SNAP_SHOT_FOCUS_EVENT = "t3code:focus-composer";

export function dispatchSnapShotComposerFocus(view: Window): void {
  view.dispatchEvent(new Event(SNAP_SHOT_FOCUS_EVENT));
}

export function subscribeSnapShotComposerFocus(view: Window, listener: () => void): () => void {
  view.addEventListener(SNAP_SHOT_FOCUS_EVENT, listener);
  return () => view.removeEventListener(SNAP_SHOT_FOCUS_EVENT, listener);
}

export function getDesktopSnapShotBridge(): DesktopBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge;
}
