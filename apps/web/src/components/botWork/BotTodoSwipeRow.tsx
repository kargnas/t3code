import { botTodoSwipeCloseErrorText } from "@t3tools/client-runtime/state/bot-work";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, CircleAlertIcon } from "lucide-react";
import { useRef, type ReactNode, type WheelEvent as ReactWheelEvent } from "react";

import { isMacPlatform } from "../../lib/utils";
import {
  NEW_TRACKPAD_SWIPE,
  stepTrackpadSwipe,
  todoSwipeCloseDistance,
  type TrackpadSwipe,
} from "./botTodoTrackpadSwipe";

const SLIDE_MS = 200;
/** A pause this long between wheel events separates two swipes; momentum events come closer. */
const NEW_SWIPE_GAP_MS = 150;
/** Returns a row whose browser never reported that the fingers lifted. */
const ABANDONED_SWIPE_MS = 1_000;

const contentOf = (row: HTMLElement) => row.firstElementChild as HTMLElement;

function showSwipe(row: HTMLElement, distance: number) {
  contentOf(row).style.translate = `${-Math.min(distance, row.clientWidth)}px 0`;
  row.toggleAttribute("data-swiping", true);
  row.toggleAttribute("data-swipe-armed", distance >= todoSwipeCloseDistance(row.clientWidth));
}

function clearSwipe(row: HTMLElement) {
  contentOf(row).style.translate = "";
  row.removeAttribute("data-swiping");
  row.removeAttribute("data-swipe-armed");
}

/** Waits on a timer, not on the animation: Chromium pauses the animations of a covered window. */
async function slide(row: HTMLElement, to: string) {
  const content = contentOf(row);
  const reducedMotion = row.ownerDocument.defaultView?.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  if (!reducedMotion) {
    content.animate([{ translate: content.style.translate }, { translate: to }], {
      duration: SLIDE_MS,
      easing: "ease-out",
    });
  }
  content.style.translate = to;
  await new Promise((resolve) => setTimeout(resolve, reducedMotion ? 0 : SLIDE_MS));
}

/**
 * The wheel handler of a list of `BotTodoSwipeRow`s: a two-finger left swipe on a row slides it out
 * and calls `onClose` with its to-do. One handler takes the whole list, because the momentum of a
 * swipe goes on to the row that moves up under the pointer. macOS only, as `HistorySwipeNavigation`.
 */
export function useBotTodoTrackpadSwipe(onClose: (todoId: string) => Promise<void>) {
  const active = useRef<{ row: HTMLElement | null; swipe: TrackpadSwipe; at: number } | null>(null);
  const abandoned = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const release = async (row: HTMLElement, distance: number) => {
    if (distance >= todoSwipeCloseDistance(row.clientWidth)) {
      await slide(row, "-100% 0");
      await onClose(row.dataset.todoSwipe ?? "");
    } else {
      await slide(row, "0px 0");
    }
    clearSwipe(row);
  };

  return (event: ReactWheelEvent<HTMLElement>) => {
    if (!isMacPlatform(navigator.platform)) return;
    const { nativeEvent } = event;
    const last = active.current;
    const isNew =
      last === null ||
      (last.swipe.kind !== "tracking" && nativeEvent.timeStamp - last.at > NEW_SWIPE_GAP_MS);
    const row = isNew
      ? (event.target as Element).closest<HTMLElement>("[data-todo-swipe]")
      : last.row;
    const step = stepTrackpadSwipe(isNew ? NEW_TRACKPAD_SWIPE : last.swipe, nativeEvent);
    active.current = { row, swipe: step.swipe, at: nativeEvent.timeStamp };
    clearTimeout(abandoned.current);
    if (row === null) return;
    if (step.swipe.kind === "tracking") {
      showSwipe(row, step.swipe.distance);
      abandoned.current = setTimeout(() => {
        active.current = null;
        void release(row, 0);
      }, ABANDONED_SWIPE_MS);
    } else if (step.releasedAt !== undefined) {
      void release(row, step.releasedAt);
    }
  };
}

/** A to-do and what is under it, which a left swipe slides out to show what letting go does. */
export function BotTodoSwipeRow({
  todoId,
  children,
}: {
  readonly todoId: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <div data-todo-swipe={todoId} className="group/swipe overflow-x-clip">
      <div className="relative">
        {children}
        <div
          aria-hidden
          className="invisible absolute inset-y-0 left-full w-full rounded-md bg-muted text-foreground group-data-swiping/swipe:visible group-data-swipe-armed/swipe:bg-primary group-data-swipe-armed/swipe:text-primary-foreground"
        >
          <span className="flex h-full max-h-12 items-center gap-1.5 px-3 text-xs font-medium whitespace-nowrap">
            <CheckIcon className="size-3.5" />
            {gt({ context: "verb, close a reviewed to-do as done" })`Close`}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Why the last swipe on a to-do did not close it, under its row. */
export function BotTodoSwipeError({ error }: { readonly error: unknown }) {
  const m = useMessages();
  return (
    <p
      role="alert"
      className="flex items-start gap-1.5 px-2 pb-1.5 text-xs text-destructive-foreground"
    >
      <CircleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 wrap-anywhere">{botTodoSwipeCloseErrorText(error, m)}</span>
    </p>
  );
}
