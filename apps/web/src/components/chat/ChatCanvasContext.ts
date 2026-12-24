import { createContext, useContext, useSyncExternalStore } from "react";
import type { resolveChatCanvasLayout } from "./chatCanvasLayout";
import type { resolveThreadDetailsCardLayout } from "./threadDetailsCardLayout";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

/** The inline details card's measured full-density height at a card width. */
export interface DetailsCardMeasurement {
  readonly threadRef: ScopedThreadRef;
  readonly width: number;
  readonly fullContentHeight: number;
}

export interface ChatCanvasModel {
  container: { width: number; height: number };
  lane: { padding: number; minChatWidth: number };
  layout: ReturnType<typeof resolveChatCanvasLayout>;
  previewKey: string | null;
  measureDetailsCard: (measurement: DetailsCardMeasurement) => void;
  detailsCardTopInset: number;
  /** Where an inline card sits when nothing overlaps it; null when the canvas is too narrow. */
  preferredDetailsCard: ReturnType<typeof resolveThreadDetailsCardLayout>;
  /** Where the inline card sits now; null when it shows as a popover. */
  detailsCardPlacement: ReturnType<typeof resolveThreadDetailsCardLayout>;
}

/**
 * Where the canvas model is read, not the model itself. The model changes in every frame a panel
 * moves the canvas, and React looks for the readers of a changed context value in the whole
 * conversation below it.
 */
export interface ChatCanvasSource {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => ChatCanvasModel;
}

export const ChatCanvasContext = createContext<ChatCanvasSource | null>(null);

const subscribeToNothing = () => () => {};
const noCanvas = () => null;

export function useChatCanvas(): ChatCanvasModel | null {
  const source = useContext(ChatCanvasContext);
  return useSyncExternalStore(
    source?.subscribe ?? subscribeToNothing,
    source?.getSnapshot ?? noCanvas,
  );
}

export const ChatCanvasTimelineContext = createContext<{
  previewEndInset: number | null;
  registerTimeline: (element: HTMLElement | null) => void;
} | null>(null);
