import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
} from "react";
import { useStore } from "zustand";
import { HiddenThreadContext } from "./backgroundThread";
import { ChatCanvasContext, ChatCanvasTimelineContext } from "./ChatCanvasContext";
import type { ChatCanvasPreview } from "./chatCanvasLayout";
import {
  createChatCanvasSource,
  resolveCardLaneAnchor,
  resolveChatCanvasModel,
  selectCanvasMeasurements,
  type ChatCanvasMeasurements,
  type ChatCanvasStore,
} from "./canvasStore";
import { selectThreadPanelOpen, useRightPanelStore } from "../../rightPanelStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { observeResize } from "../../lib/observeResize";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

// Runs on every resize, so it asks for the running animations and never searches the page's elements.
function panelWidthTransitions(element: HTMLElement) {
  const animations =
    element.closest("[data-panel-animations]")?.getAnimations({ subtree: true }) ?? [];
  return animations.filter(
    (animation): animation is CSSTransition =>
      animation instanceof CSSTransition &&
      animation.transitionProperty === "width" &&
      animation.playState === "running" &&
      animation.effect instanceof KeyframeEffect &&
      animation.effect.pseudoElement === null &&
      animation.effect.target?.matches(
        '[data-slot="sidebar-gap"], [data-preview-panel-mode="inline"]',
      ) === true,
  );
}

// Sample only the layout panels; seeking unrelated transitions can change their lifecycle. Every
// width read after a seek lays the page out again, so a lone transition takes just its two ends.
function measureTransitionWidths(element: HTMLElement, transitions: CSSTransition[]) {
  if (transitions.length === 0) return null;
  const times = transitions.map((animation) => animation.currentTime);
  const seekToStart = (animation: CSSTransition) => {
    animation.currentTime = 0;
  };
  const seekToEnd = (animation: CSSTransition) => {
    animation.currentTime = Number(animation.effect?.getComputedTiming().endTime ?? 0);
  };
  let narrowestWidth: number;
  if (transitions.length === 1) {
    transitions.forEach(seekToStart);
    narrowestWidth = element.clientWidth;
  } else {
    // Opposite panel transitions can reach their narrowest points at different times.
    for (const animation of transitions) {
      seekToStart(animation);
      const startWidth = element.clientWidth;
      seekToEnd(animation);
      if (startWidth < element.clientWidth) seekToStart(animation);
    }
    narrowestWidth = element.clientWidth;
  }
  transitions.forEach(seekToEnd);
  const endWidth = element.clientWidth;
  transitions.forEach((animation, index) => {
    animation.currentTime = times[index] ?? null;
  });
  return { transitions, narrowestWidth: Math.min(narrowestWidth, endWidth), endWidth };
}

export function ChatCanvas({
  store,
  threadRef,
  preview,
  composerOverlayElement,
  detailsCardTopInset = 0,
  rightPanelOpen,
  children,
  ...props
}: Omit<ComponentProps<"div">, "className" | "style" | "ref"> & {
  store: ChatCanvasStore;
  /** Beside the canvas, so it decides which remembered width the first layout uses. */
  rightPanelOpen: boolean;
  /** The thread whose details card sits on the canvas; other threads' measurements are stale. */
  threadRef: ScopedThreadRef | null;
  /** The thread's mini player while it renders on this canvas. */
  preview: ChatCanvasPreview | null;
  composerOverlayElement: HTMLElement | null;
  detailsCardTopInset?: number;
}) {
  const elementRef = useRef<HTMLDivElement | null>(null);
  const widthProbeRef = useRef<HTMLDivElement | null>(null);
  const htmlPreviewWidthProbeRef = useRef<HTMLDivElement | null>(null);
  const detailsCardWidthProbeRef = useRef<HTMLDivElement | null>(null);
  const [timelineElement, registerTimeline] = useState<HTMLElement | null>(null);
  const measurements = useStore(store, (state) => selectCanvasMeasurements(state, rightPanelOpen));
  const detailsCardMeasurement = useStore(store, (state) => state.detailsCardMeasurement);
  // The bot pane covers the page behind it, whose own card nobody sees move.
  const hidden = useContext(HiddenThreadContext);
  // Asked at each measurement: measuring again as the chat hides or shows would lay it all out then.
  const showsDetailsCard = useStableCallback(() => threadRef !== null && !hidden);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes canvas, find bar and timeline resizes and writes the measurements to the canvas store
  useLayoutEffect(() => {
    const element = elementRef.current;
    const probe = widthProbeRef.current;
    const htmlPreviewProbe = htmlPreviewWidthProbeRef.current;
    const detailsCardProbe = detailsCardWidthProbeRef.current;
    if (!element || !probe || !htmlPreviewProbe || !detailsCardProbe) return;
    const findBar =
      detailsCardTopInset > 0 ? element.querySelector<HTMLElement>("[data-thread-find-bar]") : null;
    let disposed = false;
    // Seeking forces layout, so it runs once when a transition starts, not every frame.
    let transitionWidths:
      | (NonNullable<ReturnType<typeof measureTransitionWidths>> &
          NonNullable<ChatCanvasMeasurements["transition"]>)
      | null = null;
    const measure = () => {
      const width = element.clientWidth;
      // Where a transition ends matters to the details card alone.
      const transitions = showsDetailsCard() ? panelWidthTransitions(element) : [];
      if (
        transitions.length !== (transitionWidths?.transitions.length ?? 0) ||
        transitions.some((animation, index) => animation !== transitionWidths?.transitions[index])
      ) {
        const sampled = measureTransitionWidths(element, transitions);
        // Toggling the right panel restarts this effect, so what a replaced transition was doing
        // comes from the store. The new one starts from the frame it interrupted.
        const previous = store.getState().measurements;
        const settling = sampled && {
          ...sampled,
          narrowestWidth: previous.transition
            ? Math.min(sampled.narrowestWidth, previous.narrowestWidth ?? previous.width)
            : sampled.narrowestWidth,
          // A canvas that mounts mid-transition has no earlier frame; it starts where it will end.
          from: resolveCardLaneAnchor(
            previous.width > 0 ? previous : { ...previous, width: sampled.endWidth },
          ),
        };
        transitionWidths = settling;
        // The last resize can arrive while the transitions still count as running.
        if (settling) {
          void Promise.allSettled(settling.transitions.map((animation) => animation.finished)).then(
            () => {
              if (disposed || transitionWidths !== settling) return;
              measure();
            },
          );
        }
      }
      const canvasBounds = element.getBoundingClientRect();
      const findBarBounds = findBar?.getBoundingClientRect();
      const styles = getComputedStyle(probe);
      store.getState().setMeasurements(
        {
          findBar:
            detailsCardTopInset > 0
              ? {
                  left: findBarBounds ? findBarBounds.left - canvasBounds.left : 0,
                  right: findBarBounds ? findBarBounds.right - canvasBounds.left : 0,
                  bottom: findBarBounds ? findBarBounds.bottom - canvasBounds.top : 0,
                }
              : null,
          width,
          narrowestWidth: transitionWidths?.narrowestWidth ?? width,
          ...(transitionWidths && {
            transition: { from: transitionWidths.from, endWidth: transitionWidths.endWidth },
          }),
          height: element.clientHeight,
          padding: Number.parseFloat(styles.paddingLeft),
          maxChatWidth: Number.parseFloat(styles.width),
          maxHtmlPreviewWidth: Number.parseFloat(getComputedStyle(htmlPreviewProbe).width),
          minChatWidth: Number.parseFloat(styles.minWidth),
          detailsCardWidth: Number.parseFloat(getComputedStyle(detailsCardProbe).width),
          composerHeight: composerOverlayElement?.getBoundingClientRect().height ?? 0,
          timelineGutter: timelineElement
            ? (timelineElement.offsetWidth - timelineElement.clientWidth) / 2
            : 0,
        },
        rightPanelOpen,
      );
    };
    measure();
    const observed: Element[] = [element, probe, htmlPreviewProbe, detailsCardProbe];
    if (findBar) observed.push(findBar);
    if (timelineElement) observed.push(timelineElement);
    const stopObserving = observeResize(observed, measure);
    const stopObservingComposer = composerOverlayElement
      ? observeResize([composerOverlayElement], () => {
          store
            .getState()
            .setComposerHeight(
              composerOverlayElement.getBoundingClientRect().height,
              rightPanelOpen,
            );
        })
      : null;
    return () => {
      disposed = true;
      stopObserving();
      stopObservingComposer?.();
    };
  }, [
    store,
    composerOverlayElement,
    timelineElement,
    detailsCardTopInset,
    rightPanelOpen,
    showsDetailsCard,
  ]);
  const detailsCardInlineOpen = useRightPanelStore((state) =>
    threadRef === null
      ? false
      : selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, threadRef, "inline"),
  );
  const model = resolveChatCanvasModel({
    measurements,
    detailsCardMeasurement,
    threadRef,
    preview,
    detailsCardInlineOpen,
  });
  const source = createChatCanvasSource(store, {
    threadRef,
    preview,
    detailsCardInlineOpen,
    rightPanelOpen,
  });
  const { layout } = model;
  const frame = layout.overlapsChat ? layout.frame : null;
  const height = model.container.height;
  // A floating preview over the lower half of the chat covers the timeline's last rows.
  const previewEndInset =
    !frame || frame.y + frame.height / 2 < height / 2 ? null : Math.ceil(height - frame.y);
  const timelineContext = { previewEndInset, registerTimeline };
  const htmlPreviewLane =
    layout.htmlPreview.width > layout.chat.width
      ? {
          "--html-preview-lane-offset": `${layout.htmlPreview.left - layout.chat.left}px`,
          "--html-preview-lane-width": `${layout.htmlPreview.width}px`,
        }
      : null;
  return (
    <ChatCanvasContext value={source}>
      <div
        {...props}
        ref={elementRef}
        data-chat-canvas
        data-preview-overlaps-chat={layout.overlapsChat || undefined}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
        style={
          {
            "--chat-timeline-gutter": `${measurements.timelineGutter}px`,
            "--chat-lane-inset-start": `${layout.chat.insetStart}px`,
            "--chat-lane-inset-end": model.chatLaneInsetEnd,
            ...htmlPreviewLane,
          } as CSSProperties
        }
      >
        <div
          ref={widthProbeRef}
          aria-hidden
          className="pointer-events-none invisible absolute h-0 w-(--chat-content-max-width) min-w-[40rem] box-content ps-3 sm:ps-12"
        />
        <div
          ref={htmlPreviewWidthProbeRef}
          aria-hidden
          className="pointer-events-none invisible absolute h-0 w-(--html-preview-max-width)"
        />
        <div
          ref={detailsCardWidthProbeRef}
          aria-hidden
          className="pointer-events-none invisible absolute h-0 w-(--thread-details-panel-width)"
        />
        <ChatCanvasTimelineContext value={timelineContext}>{children}</ChatCanvasTimelineContext>
      </div>
    </ChatCanvasContext>
  );
}
