import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { userMessageReplyText } from "@t3tools/client-runtime/message-reply";
import { botSendFailureAtom } from "@t3tools/client-runtime/state/bot";
import type { ProviderMentionSkill } from "@t3tools/client-runtime/providerSkills";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

import type { TimestampFormat } from "@t3tools/contracts/settings";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import { useGT, useMessages } from "gt-react";
import {
  AlertCircleIcon,
  ArrowDownIcon,
  CheckIcon,
  CopyIcon,
  ReplyIcon,
  RotateCwIcon,
  SmilePlusIcon,
} from "lucide-react";
import {
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
  type Ref,
  type RefObject,
  type WheelEvent as ReactWheelEvent,
  memo,
  startTransition,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import { botBubbleId, flashBotMessage } from "../../botMessageJump";
import { useAttachmentUploadProgress } from "../../hooks/useAttachmentUploadProgress";
import { useAttachmentUploadStore } from "../../lib/attachmentUploadQueue";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  computeFloatingBotFeedFade,
  FLOATING_BOT_FEED_FADE,
  floatingBotFeedMaskProperties,
  NO_FLOATING_BOT_FEED_FADE,
  stepSpring,
  type FloatingBotFeedFade,
  type SpringState,
} from "../../lib/floatingBotSpring";
import { attachmentContextRecord } from "../../lib/composerContextRecords";
import { observeResize } from "../../lib/observeResize";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import { selectMessageImageResources } from "../../session-logic";
import { botWorkspaceRootAtom } from "../../state/bot";
import {
  useQuietThreadProjection,
  useQuietThreadShellSelector,
  useThreadHistory,
  useTimelineVisibleTurnItems,
  useTimelineVisibleTurnItemsValue,
} from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { type ChatFileAttachment, isImageAttachment } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { BotQuestionCard, useBotQuestionsByMessage } from "../botWork/BotQuestions";
import { BotQuestionPlaceContext } from "../botWork/BotQuestionsUnderRow";
import { BotEmotionDotButton, BotEmotionInspector } from "../chat/BotEmotionDot";
import {
  hasMessageReactionStickers,
  MessageReactionStickers,
  type ReactToBotMessage,
  useReactionMenu,
  useReactToBotMessage,
} from "../chat/MessageReactions";
import {
  type MessageReactionControl,
  messageReplyRecord,
  REPLY_SOURCE_ATTRIBUTE,
  useMessageMenu,
} from "../chat/MessageReply";
import { MessageDeliveryStatusLabels } from "../chat/ThreadDeliveryStatusRefresh";
import { hasThreadDeliveryStatus } from "../ThreadDeliveryStatusBadge";
import {
  buildAttachmentVideoPreview,
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "../chat/ExpandedImagePreview";
import {
  partitionUserMessageFiles,
  resolveUserMessageAttachments,
} from "../chat/TimelineUserMessageRow.logic";
import {
  UserMessageBody,
  UserMessageContextReference,
  UserMessageMediaGrid,
} from "../chat/TimelineUserMessageRow";
import { UserMessageContextReferenceChip } from "../chat/UserMessageContextChips";
import { InlineAudioPreview } from "../files/InlineAudioPreview";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { formatBotMessageTimestamp, is24HourFromTimestampFormat } from "./botMessageTimestamp";
import { FloatingBotAutomationRow } from "./FloatingBotAutomationRow";
import {
  computePreservedUpwardScrollTop,
  deriveFloatingBotBubbles,
  FLOATING_BOT_INFINITE_SCROLL_THRESHOLD_PX,
  floatingBotGroupStage,
  groupFloatingBotBubbles,
  heldLocalImagePreviews,
  resolveFloatingBotDeliveryStatusBubbleId,
  selectFloatingBotRows,
  shouldAutoLoadEarlierFloatingBotHistory,
  takeFloatingBotGroupTurn,
  type FloatingBotBubble,
  type FloatingBotBubbleGroup,
  type FloatingBotGroupTurns,
  type FloatingBotOptimisticMessage,
} from "./floatingBotTimeline";
import { useBotBubbleThemeStyle } from "./useBotBubbleThemeStyle";
import type { ResponseContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ChatMarkdownContextReference } from "../ChatMarkdown";

const NO_SKILLS: ReadonlyArray<ProviderMentionSkill> = [];
const selectDeliveryStatus = (shell: EnvironmentThreadShell | null) =>
  shell?.deliveryStatus ?? null;

// Longer than a question takes to open or fold.
const QUESTION_MOTION_MS = 300;
// Below this the jump pill would stick out above the part of the feed the dock leaves.
const JUMP_LATEST_MIN_FEED_HEIGHT_PX = 48;
// A run's steps are hidden, so the newest history can hold nothing to show. A feed its messages
// do not fill keeps loading older turns, one turn a load, up to this many loads per opening.
const MAX_FILL_LOADS = 8;
// An arrival glides in on the spring the window opens with, critically damped.
const GLIDE_RESPONSE_SECONDS = 0.22;
const GLIDE_RATE = (2 * Math.PI) / GLIDE_RESPONSE_SECONDS;
const BAND_BLUR_STD_DEVIATION = 8;

interface ScrollAnchorSnapshot {
  readonly bubbleId: string;
  readonly offsetTop: number;
  readonly scrollHeight: number;
  readonly scrollTop: number;
}

// Where the reader left each bot conversation when its feed closed above the newest message. A
// closed panel unmounts its feed, so the place outlives it here, for as long as the page lives.
const readingPlaces = new Map<string, ScrollAnchorSnapshot>();

const childElements = (parent: Element | null | undefined): ReadonlyArray<HTMLElement> =>
  Array.from(parent?.children ?? []).filter((child) => child instanceof HTMLElement);

// The groups are the content box's own children, and the rows theirs. Searching the scroller for
// them would visit every element of the conversation, in each frame of a resize.
function feedGroups(scroller: HTMLDivElement): ReadonlyArray<HTMLElement> {
  return childElements(scroller.querySelector("[data-floating-bot-feed-content]")).filter((child) =>
    child.hasAttribute("data-floating-bot-feed-group"),
  );
}

// The messages that wait below the bubbles do not count: they would keep a closed feed from loading
// the bubbles above them, and the first opening would draw all of those while it moves.
const bubblesFillView = (scroller: HTMLDivElement, waiting: HTMLElement | null) =>
  scroller.scrollHeight - (waiting?.offsetHeight ?? 0) > scroller.clientHeight;

const feedRows = (scroller: HTMLDivElement) => feedGroups(scroller).flatMap(childElements);

// A row's top in the content box, in layout pixels. Its rect is scaled while the open spring runs
// and moved while an arrival glides in. Reads stay on the row, because one inside a skipped box
// would lay that box out.
function rowTop(row: HTMLElement): number {
  return row.offsetTop + (row.parentElement?.offsetTop ?? 0);
}

function rowOffsetInView(scroller: HTMLDivElement, row: HTMLElement): number {
  return rowTop(row) - scroller.scrollTop;
}

function captureTopVisibleBubbleAnchor(scroller: HTMLDivElement): ScrollAnchorSnapshot | null {
  const { scrollTop } = scroller;
  const inView = (element: HTMLElement, top: number) => top + element.offsetHeight - scrollTop > 1;
  for (const group of feedGroups(scroller)) {
    if (!inView(group, group.offsetTop)) continue;
    for (const row of childElements(group)) {
      const bubbleId = row.getAttribute("data-floating-bot-feed-row");
      if (bubbleId && row.offsetHeight > 0 && inView(row, rowTop(row))) {
        return {
          bubbleId,
          offsetTop: rowOffsetInView(scroller, row),
          scrollHeight: scroller.scrollHeight,
          scrollTop,
        };
      }
    }
  }
  return null;
}

/** The index of the lowest group that reaches into the view. */
function lowestGroupInView(scroller: HTMLDivElement): number {
  const viewEnd = scroller.scrollTop + scroller.clientHeight;
  return feedGroups(scroller).findLastIndex((group) => group.offsetTop < viewEnd);
}

function findRowElement(scroller: HTMLDivElement, bubbleId: string): HTMLElement | null {
  return (
    feedRows(scroller).find(
      (node) => node.getAttribute("data-floating-bot-feed-row") === bubbleId,
    ) ?? null
  );
}

/** False when the anchor's bubble is no longer loaded. */
function scrollToAnchor(scroller: HTMLDivElement, anchor: ScrollAnchorSnapshot): boolean {
  const node = findRowElement(scroller, anchor.bubbleId);
  if (node === null) return false;
  const delta = rowOffsetInView(scroller, node) - anchor.offsetTop;
  if (Math.abs(delta) > 0.5) scroller.scrollTop += delta;
  return true;
}

/** The last bubble, and how far the feed reaches below its top. An arrival makes that longer. */
interface FeedTail {
  readonly bubbleId: string;
  readonly reach: number;
}

function captureFeedTail(
  scroller: HTMLDivElement,
  content: HTMLDivElement,
  dockInset: number,
): FeedTail | null {
  const last = childElements(feedGroups(scroller).at(-1)).at(-1);
  const bubbleId = last?.getAttribute("data-floating-bot-feed-row");
  if (last === undefined || !bubbleId) return null;
  return { bubbleId, reach: content.offsetHeight - dockInset - rowTop(last) };
}

/**
 * The feed's bubbles, derived in a hook of their own. Derived inside the feed they would be used on
 * both sides of its other hooks, where React Compiler caches nothing, and each scroll flag would
 * derive and render the whole conversation again.
 */
function useFloatingBotBubbles({
  threadRef,
  optimisticMessages,
  pane,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly optimisticMessages: ReadonlyArray<FloatingBotOptimisticMessage>;
  readonly pane: boolean;
}): ReadonlyArray<FloatingBotBubble> {
  const m = useMessages();
  const visibleTurnItems = useTimelineVisibleTurnItemsValue(threadRef, selectFloatingBotRows);
  const bubbles = deriveFloatingBotBubbles({ visibleTurnItems, optimisticMessages, resolve: m });
  return pane ? bubbles.filter((bubble) => bubble.kind !== "automation") : bubbles;
}

export function FloatingBotFeed({
  threadRef,
  open,
  desktopPanel,
  pane = false,
  keepPlace = false,
  optimisticMessages,
  working,
  onPruneOptimisticMessages,
  onExpandImage,
  onOpenFile,
  fadeRef,
  onGeometryChange,
  onGeometryFrame,
  tail,
  footer,
  dock,
  feedVisible = true,
  feedRevealRef,
  scrollToEndRef,
  startInset = 0,
  endInset = 0,
  jump = null,
  onJumped,
  onReply,
}: {
  /** A message to scroll to and ring once its bubble is drawn, then `onJumped`. */
  readonly jump?: { readonly itemId: string } | null;
  /** `drawn` is false when the message is loaded but this feed hides it, as the bot's other text. */
  readonly onJumped?: (drawn: boolean) => void;
  /** Must be stable: the feed's rows are memoized. */
  readonly onReply?: ((reply: ResponseContextRecord) => void) | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly open: boolean;
  readonly desktopPanel: boolean;
  /** The feed fills a pane of the main window: the chat's type size, on the pane's surface. */
  readonly pane?: boolean;
  /** Scrolls with the bubbles, after the newest one: the messages that wait their turn. */
  readonly tail?: ReactNode;
  /**
   * Pane only. Pinned at the bottom with the jump pill above it, while the bubbles scroll behind
   * it, so the feed and its scrollbar still span the whole pane.
   */
  readonly footer?: ReactNode;
  /**
   * The floating panel's dock. It floats over the feed's bottom edge, outside the scroller and its
   * fade: the bubbles scroll behind it, and the newest one stops above it.
   */
  readonly dock?: ReactNode;
  /** False in composer-only state: hides the scrollable feed while keeping the dock mounted. */
  readonly feedVisible?: boolean;
  /** Applied to the feed scroller so the host can spring-unfold it out of the composer. */
  readonly feedRevealRef?: RefObject<HTMLDivElement | null>;
  /** Pane only. Exposes the feed's jump-to-latest callback for the bottom status bar. */
  readonly scrollToEndRef?: Ref<() => void>;
  /**
   * The height the host draws over the feed's top edge. The oldest message starts below it, the dock
   * never grows into it, and the top fade begins once messages scroll under it.
   */
  readonly startInset?: number;
  /** The height the host draws over the feed's bottom edge, kept below the footer. */
  readonly endInset?: number;
  /**
   * The feed reopens on the place the reader left above the newest message. For a panel that
   * unmounts its feed when it closes.
   */
  readonly keepPlace?: boolean;
  readonly optimisticMessages: ReadonlyArray<FloatingBotOptimisticMessage>;
  /** The bot is on a run. The feed shows that as an animation, never as the run's steps. */
  readonly working: boolean;
  readonly onPruneOptimisticMessages: (messageIds: ReadonlyArray<string>) => void;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
  readonly onOpenFile: (file: ChatFileAttachment) => void;
  /** The fade the feed currently shows, for the host to mirror onto the native glass. */
  readonly fadeRef: RefObject<FloatingBotFeedFade>;
  readonly onGeometryChange: () => void;
  /** The feed moved its bubbles in a frame it drives itself; the host mirrors them in that frame. */
  readonly onGeometryFrame: () => void;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const botBubbleThemeStyle = useBotBubbleThemeStyle();
  const visibleTurnItems = useTimelineVisibleTurnItems(threadRef);
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const threadHistory = useThreadHistory(threadRef);
  const workspaceRoot = useAtomValue(botWorkspaceRootAtom(threadRef.environmentId));
  const loadEarlierHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier floating bot history",
    reportFailure: false,
  });

  const threadKey = scopedThreadKey(threadRef);
  const sendFailure = useAtomValue(botSendFailureAtom(threadKey));
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const topSentinelRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const questionMotionRef = useRef<number | null>(null);
  const pendingPlaceRef = useRef<ScrollAnchorSnapshot | null>(null);
  const lastReadingPlaceRef = useRef<ScrollAnchorSnapshot | null>(null);
  const jumpingToLatestRef = useRef(false);
  const prependActiveRef = useRef(false);
  const prependAnchorRef = useRef<ScrollAnchorSnapshot | null>(null);
  const loadingInFlightRef = useRef(false);
  const previousLoadingRef = useRef(false);
  const lastLoadItemCountRef = useRef(0);
  const lastLoadFirstItemIdRef = useRef<string | null>(null);
  const fillLoadsRef = useRef(0);
  const waitingRef = useRef<HTMLDivElement>(null);
  const appliedFadeKeyRef = useRef("");
  const appliedScrollbarWidthRef = useRef(0);
  const tailRef = useRef<FeedTail | null>(null);
  // How far below their place the bubbles are drawn while an arrival glides in.
  const glideRef = useRef<SpringState>({ x: 0, v: 0, target: 0 });
  const glideRafIdRef = useRef<number | null>(null);

  const [scrolledFromTop, setScrolledFromTop] = useState(false);
  const [showJumpLatest, setShowJumpLatest] = useState(false);
  const hasDock = dock !== undefined;
  const [measuredDockInset, setMeasuredDockInset] = useState<number | null>(null);
  const dockInset = hasDock ? (measuredDockInset ?? 0) : 0;
  const dockReady = !hasDock || measuredDockInset !== null;
  const [dockCovering, setDockCovering] = useState(false);
  const [dockBandTop, setDockBandTop] = useState(0);
  const [startCovering, setStartCovering] = useState(false);
  const [startBandBottom, setStartBandBottom] = useState(0);
  const blurId = useId();
  const dockBlurId = `${blurId}-dock-blur`;
  const startBlurId = `${blurId}-start-blur`;

  // A sent message has a bubble of its own until the server's copy is in the timeline or in the
  // queue below the bubbles, or its run ended without either.
  const settledOptimisticKey =
    optimisticMessages.length === 0
      ? ""
      : optimisticMessages
          .filter(
            (opt) =>
              visibleTurnItems.some(
                ({ item }) => item.type === "user_message" && item.messageId === opt.id,
              ) ||
              projection?.runs.some(
                (run) =>
                  run.userMessageId === opt.id &&
                  (run.status === "queued" ||
                    run.status === "cancelled" ||
                    run.status === "failed" ||
                    run.status === "interrupted" ||
                    run.status === "completed"),
              ),
          )
          .map((opt) => opt.id)
          .join("\u0000");
  const settledOptimisticIds = new Set(settledOptimisticKey.split("\u0000"));
  const unsettledMessages =
    settledOptimisticKey.length === 0
      ? optimisticMessages
      : optimisticMessages.filter((message) => !settledOptimisticIds.has(message.id));
  const bubbles = useFloatingBotBubbles({
    threadRef,
    optimisticMessages: unsettledMessages,
    pane,
  });
  const rawDeliveryStatus = useQuietThreadShellSelector(
    pane ? threadRef : null,
    selectDeliveryStatus,
  );
  const deliveryStatus = hasThreadDeliveryStatus(rawDeliveryStatus) ? rawDeliveryStatus : null;
  const deliveryStatusBubbleId =
    pane && deliveryStatus !== null
      ? resolveFloatingBotDeliveryStatusBubbleId({ bubbles, visibleTurnItems, deliveryStatus })
      : null;
  const firstBubbleId = bubbles[0]?.id ?? null;
  const firstItemId = visibleTurnItems[0]?.item.id ?? null;
  const lastBubble = bubbles.at(-1);
  const lastBubbleId = lastBubble?.id ?? null;
  // After its final reply the bot only repeats that text to end the run.
  const showWorking =
    lastBubble?.kind === "user"
      ? working || (lastBubble.pending && sendFailure === null)
      : working && !(lastBubble?.kind === "assistant" && lastBubble.botMessage?.final === true);
  // A merged error or automation run changes no id and no length, yet its row can grow.
  const mergedCount = bubbles.reduce(
    (sum, bubble) =>
      sum +
      (bubble.kind === "error"
        ? bubble.count
        : bubble.kind === "automation"
          ? bubble.runs.length
          : 0),
    0,
  );
  const feedLayoutKey = `${firstBubbleId ?? ""}|${lastBubbleId ?? ""}|${bubbles.length}|${mergedCount}|${threadHistory.loading ? "1" : "0"}|${showWorking ? "1" : "0"}`;
  const hasMoreHistory = threadHistory.hasMoreHistory;
  const historyGaps = threadHistory.gaps ?? [];
  const hasAnyEarlier = hasMoreHistory || historyGaps.length > 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears committed or terminated optimistic user messages from host state
  useEffect(() => {
    if (settledOptimisticKey.length === 0) return;
    onPruneOptimisticMessages(settledOptimisticKey.split("\u0000"));
  }, [settledOptimisticKey, onPruneOptimisticMessages]);

  const updateScrollFlags = useStableCallback((scroller: HTMLDivElement) => {
    const distanceFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    // Growing content and a shrinking viewport also move the end away, and the scroll event of
    // the last stick can arrive before the resize that sticks again. Only scrolling up leaves it.
    const scrolledUp = scroller.scrollTop < lastScrollTopRef.current;
    lastScrollTopRef.current = scroller.scrollTop;
    if (distanceFromBottom <= 28 && questionMotionRef.current === null) {
      jumpingToLatestRef.current = false;
      stickToBottomRef.current = true;
    } else if (scrolledUp && !jumpingToLatestRef.current) {
      stickToBottomRef.current = false;
    }

    const viewportHeight = scroller.parentElement?.clientHeight ?? scroller.clientHeight;
    const nextJump =
      !jumpingToLatestRef.current &&
      distanceFromBottom > 72 &&
      scroller.scrollHeight - scroller.clientHeight > 60 &&
      viewportHeight - dockInset >= JUMP_LATEST_MIN_FEED_HEIGHT_PX;
    setShowJumpLatest((current) => (current === nextJump ? current : nextJump));

    // Gliding bubbles are drawn that far from their place, so covering and edge fades follow them.
    const glide = glideRef.current.x;
    const nextCovering = hasDock && distanceFromBottom + glide > 1;
    setDockCovering((current) => (current === nextCovering ? current : nextCovering));
    const nextStartCovering = hasDock && startInset > 0 && scroller.scrollTop - glide > 0;
    setStartCovering((current) => (current === nextStartCovering ? current : nextStartCovering));
    const dock = dockRef.current;
    if (dock !== null) {
      const nextBandTop = dock.offsetTop - scroller.offsetTop;
      setDockBandTop((current) => (current === nextBandTop ? current : nextBandTop));
    }
    const nextStartBandBottom = startInset - scroller.offsetTop;
    setStartBandBottom((current) =>
      current === nextStartBandBottom ? current : nextStartBandBottom,
    );

    const scrollbarWidth = scroller.offsetWidth - scroller.clientWidth;
    if (scrollbarWidth !== appliedScrollbarWidthRef.current) {
      appliedScrollbarWidthRef.current = scrollbarWidth;
      scroller.style.setProperty("--floating-bot-feed-scrollbar", `${scrollbarWidth}px`);
    }

    const nextScrolled = scroller.scrollTop > 4;
    setScrolledFromTop((current) => (current === nextScrolled ? current : nextScrolled));
    if (keepPlace && pendingPlaceRef.current === null) {
      lastReadingPlaceRef.current = stickToBottomRef.current
        ? null
        : captureTopVisibleBubbleAnchor(scroller);
    }

    const fade = computeFloatingBotFeedFade({
      scrollTop: scroller.scrollTop - glide - startInset,
      distanceFromBottom: distanceFromBottom + glide,
    });
    const fadeKey = `${fade.top}:${fade.bottom}:${viewportHeight}`;
    if (appliedFadeKeyRef.current !== fadeKey) {
      appliedFadeKeyRef.current = fadeKey;
      fadeRef.current = fade;
      for (const [name, value] of floatingBotFeedMaskProperties(fade, viewportHeight)) {
        scroller.style.setProperty(name, value);
      }
    }
  });

  // Following the end would push the first line of a question that opens out of view, and catching
  // up with an end that comes near while one folds would move it back and forth.
  const holdQuestionPlace = useStableCallback((opens: boolean) => {
    if (questionMotionRef.current !== null) ownerWindow.clearTimeout(questionMotionRef.current);
    questionMotionRef.current = null;
    if (opens) stickToBottomRef.current = false;
    if (!stickToBottomRef.current) {
      questionMotionRef.current = ownerWindow.setTimeout(() => {
        questionMotionRef.current = null;
        if (scrollRef.current !== null) updateScrollFlags(scrollRef.current);
      }, QUESTION_MOTION_MS);
    }
    return startInset + FLOATING_BOT_FEED_FADE.top;
  });

  const drawGlide = useStableCallback(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (scroller === null || content === null) return;
    const offset = glideRef.current.x;
    content.style.translate = offset === 0 ? "" : `0 ${offset.toFixed(2)}px`;
    updateScrollFlags(scroller);
    onGeometryFrame();
  });

  const endGlide = useStableCallback(() => {
    if (glideRafIdRef.current !== null) {
      ownerWindow.cancelAnimationFrame(glideRafIdRef.current);
      glideRafIdRef.current = null;
    }
    if (glideRef.current.x === 0) return;
    glideRef.current.x = 0;
    glideRef.current.v = 0;
    drawGlide();
  });

  /**
   * Records the feed's tail. On an arrival, the bubbles first stay where they were and then glide
   * up to their new place on the spring the window opens with, so a second arrival joins the first.
   */
  const followTail = useStableCallback((arrival: boolean) => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (scroller === null || content === null) return;
    const previous = tailRef.current;
    tailRef.current = captureFeedTail(scroller, content, dockInset);
    if (!arrival || previous === null) return;
    const anchor = findRowElement(scroller, previous.bubbleId);
    if (anchor === null) return;
    const rise = content.offsetHeight - dockInset - rowTop(anchor) - previous.reach;
    // Offsets are whole pixels of a layout that is not, so one pixel is rounding.
    if (Math.abs(rise) < 2) return;
    if (ownerWindow.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true) return;

    const glide = glideRef.current;
    // Farther than the feed is tall, the bubbles would only cross it faster.
    const limit = scroller.clientHeight;
    glide.x = Math.max(-limit, Math.min(limit, glide.x + rise));
    // Carried over faster than this, the bubbles would pass their place and come back.
    const speed = GLIDE_RATE * Math.abs(glide.x);
    glide.v = Math.max(-speed, Math.min(speed, glide.v));
    content.style.translate = `0 ${glide.x.toFixed(2)}px`;
    if (glideRafIdRef.current !== null) return;

    let previousTime: number | null = null;
    const step = (timestamp: number) => {
      const dt = previousTime === null ? 1 / 120 : (timestamp - previousTime) / 1000;
      previousTime = timestamp;
      // The spring settles to a thousandth of its unit, which here is a pixel nobody sees.
      if (
        stepSpring(glide, dt, 1.0, GLIDE_RESPONSE_SECONDS) ||
        (Math.abs(glide.x) < 0.25 && Math.abs(glide.v) < 10)
      ) {
        glide.x = 0;
        glide.v = 0;
        glideRafIdRef.current = null;
      } else {
        glideRafIdRef.current = ownerWindow.requestAnimationFrame(step);
      }
      drawGlide();
    };
    glideRafIdRef.current = ownerWindow.requestAnimationFrame(step);
  });

  const triggerLoadEarlier = useStableCallback(
    (options?: { readonly ignoreError?: boolean; readonly allowAtBottom?: boolean }) => {
      const ignoreError = options?.ignoreError === true;
      const allowAtBottom = options?.allowAtBottom === true;
      const scroller = scrollRef.current;
      if (scroller === null || loadingInFlightRef.current || threadHistory.loading) return;
      if (!ignoreError && threadHistory.error !== null) return;
      const fill =
        !bubblesFillView(scroller, waitingRef.current) && fillLoadsRef.current < MAX_FILL_LOADS;
      // Closed, the feed loads only what fills its view, so that it opens full.
      if (!fill && (!open || (!allowAtBottom && stickToBottomRef.current))) return;

      const shouldLoadHistory = ignoreError
        ? hasMoreHistory
        : shouldAutoLoadEarlierFloatingBotHistory({
            scrollTop: scroller.scrollTop,
            hasMoreHistory,
            loading: threadHistory.loading,
            hasError: threadHistory.error !== null,
          });

      const firstGap = historyGaps[0];
      const shouldLoadGap =
        !shouldLoadHistory &&
        firstGap !== undefined &&
        (ignoreError || scroller.scrollTop <= FLOATING_BOT_INFINITE_SCROLL_THRESHOLD_PX);

      if (!shouldLoadHistory && !shouldLoadGap) return;

      if (fill) fillLoadsRef.current += 1;
      // A feed that is filled while at its end stays there while older bubbles arrive.
      if (!fill || !stickToBottomRef.current) {
        if (allowAtBottom) {
          stickToBottomRef.current = false;
          jumpingToLatestRef.current = false;
        }
        prependActiveRef.current = true;
        prependAnchorRef.current = captureTopVisibleBubbleAnchor(scroller);
      }
      lastLoadItemCountRef.current = visibleTurnItems.length;
      lastLoadFirstItemIdRef.current = firstItemId;
      loadingInFlightRef.current = true;

      const input = shouldLoadGap
        ? { threadId: threadRef.threadId, gapSeamItemId: firstGap.seamItemId }
        : { threadId: threadRef.threadId };

      void loadEarlierHistory({
        environmentId: threadRef.environmentId,
        input,
      }).finally(() => {
        loadingInFlightRef.current = false;
        // Release the prepend lock if the fetch produced a noop, error, or only hidden items.
        ownerWindow.requestAnimationFrame(() => {
          if (!loadingInFlightRef.current && prependActiveRef.current) {
            prependActiveRef.current = false;
            prependAnchorRef.current = null;
          }
        });
      });
    },
  );

  // A place waits for the conversation to load: the feed can mount before its bubbles arrive.
  const restorePendingPlace = useStableCallback((scroller: HTMLDivElement) => {
    const place = pendingPlaceRef.current;
    if (place === null || feedRows(scroller).length === 0) return;
    pendingPlaceRef.current = null;
    stickToBottomRef.current = !scrollToAnchor(scroller, place);
  });

  const reconcileFeedScroll = useStableCallback((isLoadingHistory: boolean) => {
    const scroller = scrollRef.current;
    if (scroller === null) return;
    restorePendingPlace(scroller);
    followTail(open && stickToBottomRef.current && !prependActiveRef.current);

    if (prependActiveRef.current) {
      const anchor = prependAnchorRef.current;
      if (anchor !== null && !scrollToAnchor(scroller, anchor)) {
        scroller.scrollTop = computePreservedUpwardScrollTop(
          anchor.scrollHeight,
          anchor.scrollTop,
          scroller.scrollHeight,
        );
      }
      if (isLoadingHistory || loadingInFlightRef.current) {
        prependAnchorRef.current = captureTopVisibleBubbleAnchor(scroller);
      } else {
        prependActiveRef.current = false;
        prependAnchorRef.current = null;
      }
      updateScrollFlags(scroller);
      onGeometryChange();
      return;
    }

    if (stickToBottomRef.current) {
      scroller.scrollTop = scroller.scrollHeight;
    }
    updateScrollFlags(scroller);
    onGeometryChange();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the dock's height in the frame it changes, so the newest bubble always stops above the dock
  useLayoutEffect(() => {
    const element = hasDock ? dockRef.current : null;
    if (element === null) return;
    setMeasuredDockInset(element.offsetHeight);
    return observeResize(element, () => setMeasuredDockInset(element.offsetHeight));
  }, [hasDock]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens on the place the reader left above the newest message, or on the newest message, and records that place when the feed closes or collapses
  useLayoutEffect(() => {
    if (!feedVisible) {
      fadeRef.current = NO_FLOATING_BOT_FEED_FADE;
      appliedFadeKeyRef.current = "";
      tailRef.current = null;
      endGlide();
      onGeometryChange();
      return;
    }
    const scroller = scrollRef.current;
    if (!open || !dockReady || scroller === null) return;
    pendingPlaceRef.current = (keepPlace ? readingPlaces.get(threadKey) : undefined) ?? null;
    stickToBottomRef.current = true;
    jumpingToLatestRef.current = false;
    prependActiveRef.current = false;
    prependAnchorRef.current = null;
    fillLoadsRef.current = 0;
    restorePendingPlace(scroller);
    if (stickToBottomRef.current) scroller.scrollTop = scroller.scrollHeight;
    updateScrollFlags(scroller);
    onGeometryChange();
    return () => {
      // A place still pending means the conversation never loaded, so that place stands.
      if (!keepPlace || pendingPlaceRef.current !== null) return;
      const place = stickToBottomRef.current
        ? null
        : scroller.isConnected
          ? captureTopVisibleBubbleAnchor(scroller)
          : lastReadingPlaceRef.current;
      if (place === null) readingPlaces.delete(threadKey);
      else readingPlaces.set(threadKey, place);
    };
  }, [
    open,
    feedVisible,
    dockReady,
    keepPlace,
    threadKey,
    scrollRef,
    fadeRef,
    endGlide,
    restorePendingPlace,
    updateScrollFlags,
    onGeometryChange,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls to the message a question asked for once its bubble is drawn, and leaves the end so the feed stays there
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (jump === null || scroller === null) return;
    const row = findRowElement(scroller, jump.itemId);
    if (row === null) {
      if (visibleTurnItems.some(({ item }) => botBubbleId(item) === jump.itemId)) onJumped?.(false);
      return;
    }
    stickToBottomRef.current = false;
    jumpingToLatestRef.current = false;
    pendingPlaceRef.current = null;
    prependActiveRef.current = false;
    prependAnchorRef.current = null;
    // While the bubbles glide, the browser does not hold the view's place when groups above it take
    // their real height.
    endGlide();
    // Instant: a smooth scroll still sits at the end when the scroll flags run, which stick the
    // feed to its end again and cancel the scroll.
    const offset = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTop += offset - scroller.clientHeight / 4;
    flashBotMessage(row.querySelector<HTMLElement>("[data-floating-bubble-id]") ?? row);
    onJumped?.(true);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a jump that arrives before its bubble is drawn lands when the bubbles change
  }, [jump, feedLayoutKey, visibleTurnItems, onJumped, endGlide]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- preserves reader anchor across head prepends, gap loads, and loading-pill layout shifts
  useLayoutEffect(() => {
    if (!feedVisible || !dockReady || feedLayoutKey.length === 0) return;
    reconcileFeedScroll(threadHistory.loading);
  }, [feedVisible, dockReady, feedLayoutKey, threadHistory.loading, reconcileFeedScroll]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- nothing observed reports from a closed feed, whose contents the browser skips, so what fills its view is asked for here
  useEffect(() => {
    if (!open && feedVisible && feedLayoutKey.length > 0) triggerLoadEarlier();
  }, [open, feedVisible, feedLayoutKey, triggerLoadEarlier]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- chains the next earlier history page when a completed load still leaves the reader inside the top threshold
  useEffect(() => {
    const wasLoading = previousLoadingRef.current;
    previousLoadingRef.current = threadHistory.loading;
    if (!wasLoading || threadHistory.loading || !feedVisible || !hasAnyEarlier) return;
    // The store has already transitioned loading -> false, so clear loadingInFlightRef ahead of .finally().
    loadingInFlightRef.current = false;
    const scroller = scrollRef.current;
    if (threadHistory.error !== null || scroller === null) return;
    const filled = bubblesFillView(scroller, waitingRef.current);
    if (
      filled &&
      (stickToBottomRef.current || scroller.scrollTop > FLOATING_BOT_INFINITE_SCROLL_THRESHOLD_PX)
    ) {
      return;
    }
    const madeProgress =
      visibleTurnItems.length !== lastLoadItemCountRef.current ||
      firstItemId !== lastLoadFirstItemIdRef.current;
    if (madeProgress) {
      triggerLoadEarlier({ ignoreError: false, allowAtBottom: false });
    }
  }, [
    threadHistory.loading,
    threadHistory.error,
    feedVisible,
    hasAnyEarlier,
    visibleTurnItems.length,
    firstItemId,
    scrollRef,
    triggerLoadEarlier,
  ]);

  const hasFooter = footer !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-syncs scroll pinning and native glass bubble rects when streaming bubbles, the footer or panel height resize
  useEffect(() => {
    if (!feedVisible) return;
    const content = contentRef.current;
    const scroller = scrollRef.current;
    if (content === null || scroller === null) return;
    const footerElement = hasFooter ? footerRef.current : null;
    const stopContent = observeResize(footerElement ? [content, footerElement] : content, () => {
      // A bubble that grows, as streamed text does, is followed at once: a glide would keep its
      // newest line under the fold.
      followTail(false);
      if (stickToBottomRef.current && !prependActiveRef.current) {
        scroller.scrollTop = scroller.scrollHeight;
      }
      updateScrollFlags(scroller);
      // Groups that take their real height can leave the view unfilled without moving the sentinel.
      if (!bubblesFillView(scroller, waitingRef.current)) triggerLoadEarlier();
      // Measured in this frame, after the scroll above: a row that unfolds resizes in every frame,
      // and a frame later the glass would sit one step off its row.
      onGeometryFrame();
    });
    const stopScroller = observeResize(scroller, () => {
      if (stickToBottomRef.current && !prependActiveRef.current) {
        scroller.scrollTop = scroller.scrollHeight;
      }
      updateScrollFlags(scroller);
      onGeometryChange();
    });
    // A row far from the view is drawn only after the scroll that reached it was measured.
    content.addEventListener("contentvisibilityautostatechange", onGeometryChange);
    return () => {
      content.removeEventListener("contentvisibilityautostatechange", onGeometryChange);
      stopContent();
      stopScroller();
      endGlide();
    };
  }, [
    feedVisible,
    hasFooter,
    scrollRef,
    updateScrollFlags,
    triggerLoadEarlier,
    onGeometryChange,
    onGeometryFrame,
    followTail,
    endGlide,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers upward infinite scroll automatically whenever the top sentinel enters the pre-fetch band
  useEffect(() => {
    const scroller = scrollRef.current;
    const sentinel = topSentinelRef.current;
    if (!open || !feedVisible || scroller === null || sentinel === null || !hasAnyEarlier) {
      return;
    }
    if (typeof IntersectionObserver !== "function") return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          triggerLoadEarlier({ ignoreError: false, allowAtBottom: false });
        }
      },
      {
        root: scroller,
        rootMargin: `${FLOATING_BOT_INFINITE_SCROLL_THRESHOLD_PX}px 0px 0px 0px`,
        threshold: 0,
      },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [open, feedVisible, hasAnyEarlier, scrollRef, triggerLoadEarlier]);

  const handleScroll = () => {
    const scroller = scrollRef.current;
    if (scroller === null) return;
    updateScrollFlags(scroller);
    if (prependActiveRef.current || threadHistory.loading || loadingInFlightRef.current) {
      prependAnchorRef.current = captureTopVisibleBubbleAnchor(scroller);
    }
    onGeometryChange();
    if (hasAnyEarlier) {
      triggerLoadEarlier({ ignoreError: false, allowAtBottom: false });
    }
  };

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (event.deltaY < 0) {
      jumpingToLatestRef.current = false;
      const scroller = scrollRef.current;
      if (scroller !== null && scroller.scrollTop <= 4 && hasAnyEarlier) {
        triggerLoadEarlier({ ignoreError: false, allowAtBottom: true });
      }
    }
  };

  const handlePointerDown = () => {
    jumpingToLatestRef.current = false;
  };

  const jumpToLatest = useStableCallback(() => {
    const scroller = scrollRef.current;
    if (scroller === null) return;
    const reducedMotion =
      ownerWindow.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    stickToBottomRef.current = true;
    jumpingToLatestRef.current = !reducedMotion;
    setShowJumpLatest(false);
    scroller.scrollTo({
      top: scroller.scrollHeight,
      behavior: reducedMotion ? "auto" : "smooth",
    });
    onGeometryChange();
  });

  useImperativeHandle(scrollToEndRef, () => jumpToLatest, [jumpToLatest]);

  const jumpLatest = showJumpLatest ? (
    <div
      data-slot="floating-bot-jump-latest"
      data-floating-bot-history={pane ? undefined : ""}
      className={cn(
        "pointer-events-none absolute inset-x-0 z-20 mb-1.5 flex justify-center",
        hasFooter && "bottom-full",
      )}
      style={hasFooter ? undefined : { bottom: dockInset }}
    >
      <button
        type="button"
        onClick={jumpToLatest}
        className="pointer-events-auto inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/80 bg-popover/92 px-2.5 py-1 text-3xs font-medium text-popover-foreground shadow-md backdrop-blur-md transition-opacity hover:opacity-95"
      >
        <ArrowDownIcon aria-hidden className="size-3" />
        {gt`Latest`}
      </button>
    </div>
  ) : null;

  const assignScrollRef = (node: HTMLDivElement | null) => {
    scrollRef.current = node;
    if (feedRevealRef !== undefined) feedRevealRef.current = node;
  };

  return (
    <div
      data-floating-bot-feed-viewport=""
      className="@container/bot-chat pointer-events-none relative flex min-h-0 flex-1 flex-col"
      style={botBubbleThemeStyle}
    >
      {feedVisible ? (
        <div
          ref={assignScrollRef}
          data-slot="floating-bot-feed"
          data-pane={pane ? "" : undefined}
          onScroll={handleScroll}
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          className={cn(
            "floating-bot-feed flex min-h-0 flex-1 origin-bottom flex-col overflow-x-hidden overflow-y-auto overscroll-contain select-text will-change-[transform,opacity]",
            pane && "virtualized-scroll-fade",
            desktopPanel || pane || scrolledFromTop || showJumpLatest
              ? "pointer-events-auto"
              : "pointer-events-none",
          )}
          style={
            {
              "--floating-bot-feed-dock-inset": `${dockInset}px`,
              "--floating-bot-feed-dock-filter": dockCovering ? `url(#${dockBlurId})` : undefined,
              "--floating-bot-feed-start-filter": startCovering
                ? `url(#${startBlurId})`
                : undefined,
            } as CSSProperties
          }
        >
          <div
            className={cn(
              "floating-bot-feed-glide-clip flex shrink-0 grow flex-col",
              pane && "chat-composer-lane",
            )}
          >
            <div
              ref={contentRef}
              data-floating-bot-feed-content=""
              data-loading-history={threadHistory.loading ? "" : undefined}
              className={cn(
                "pointer-events-auto relative mt-auto flex shrink-0 flex-col pt-2",
                pane ? "chat-content-lane gap-3" : "gap-1.5",
              )}
              style={startInset > 0 ? { paddingTop: `calc(0.5rem + ${startInset}px)` } : undefined}
            >
              <div ref={topSentinelRef} className="h-px w-full shrink-0" aria-hidden />

              {threadHistory.loading ? (
                <div className="flex justify-center py-1">
                  <span
                    data-floating-glass-rect="bubble"
                    data-floating-glass-radius="999"
                    className="floating-bot-glass-island inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-3xs text-muted-foreground"
                  >
                    <Spinner size="xs" tone="muted" />
                    {gt`Loading earlier…`}
                  </span>
                </div>
              ) : threadHistory.error !== null && hasAnyEarlier ? (
                <div className="flex justify-center py-1">
                  <button
                    type="button"
                    data-floating-glass-rect="bubble"
                    data-floating-glass-radius="999"
                    onClick={() => triggerLoadEarlier({ ignoreError: true, allowAtBottom: true })}
                    className="floating-bot-glass-island inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-3xs text-error-foreground transition-opacity hover:opacity-90"
                  >
                    <RotateCwIcon aria-hidden className="size-3" />
                    {gt`Retry loading earlier`}
                  </button>
                </div>
              ) : null}

              {bubbles.length === 0 && !showWorking && !hasAnyEarlier && !threadHistory.loading ? (
                <div className="flex justify-center py-3">
                  <div
                    data-floating-glass-rect="bubble"
                    data-floating-glass-radius="16"
                    className="floating-bot-glass-island rounded-2xl px-3 py-2 text-xs text-muted-foreground"
                  >
                    {gt`Ask Bot anything…`}
                  </div>
                </div>
              ) : (
                <BotQuestionPlaceContext value={holdQuestionPlace}>
                  <FloatingBotFeedRows
                    open={open}
                    bubbles={bubbles}
                    placeKey={keepPlace ? threadKey : null}
                    jumpBubbleId={jump?.itemId ?? null}
                    scrollRef={scrollRef}
                    deliveryStatus={deliveryStatus}
                    deliveryStatusBubbleId={deliveryStatusBubbleId}
                    threadRef={threadRef}
                    workspaceRoot={workspaceRoot}
                    pane={pane}
                    timestampFormat={timestampFormat}
                    onExpandImage={onExpandImage}
                    onOpenFile={onOpenFile}
                    onReply={onReply}
                    working={working}
                  />
                </BotQuestionPlaceContext>
              )}
              {showWorking ? <FloatingBotWorkingBubble /> : null}
              <div
                ref={waitingRef}
                className={cn("flex shrink-0 flex-col empty:hidden", pane ? "gap-3" : "gap-1.5")}
              >
                {tail}
              </div>
              {hasDock ? (
                <div aria-hidden className="shrink-0" style={{ height: dockInset }} />
              ) : null}
            </div>
          </div>
          {hasFooter ? (
            <div
              ref={footerRef}
              className="sticky bottom-0 z-10 flex shrink-0 flex-col bg-background"
              // The footer takes at most 3/5 of what the inset leaves of the feed.
              style={{ maxHeight: `calc((100% - ${endInset}px) * 0.6 + ${endInset}px)` }}
            >
              {jumpLatest}
              {footer}
              <div aria-hidden className="shrink-0" style={{ height: endInset }} />
            </div>
          ) : null}
        </div>
      ) : null}

      {hasFooter || !feedVisible ? null : jumpLatest}
      {hasDock ? (
        <>
          {feedVisible ? (
            /* The panel's window is transparent, so a backdrop-filter on the dock or the drag bar
               only draws a blurred copy over the sharp bubbles. The feed blurs what it draws under
               them. */
            <svg aria-hidden className="absolute size-0">
              <FeedBandBlurFilter id={dockBlurId} top={dockBandTop} />
              {startInset > 0 ? (
                <FeedBandBlurFilter id={startBlurId} top={0} bottom={startBandBottom} />
              ) : null}
            </svg>
          ) : null}
          <div
            ref={dockRef}
            data-floating-bot-feed-dock=""
            className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-1.5"
            style={{ maxHeight: `calc(100% - ${startInset}px)` }}
          >
            {dock}
          </div>
        </>
      ) : null}
    </div>
  );
}

// A closed feed leaves the rest for its next opening: another view may have loaded all of the history.
const MAX_GROUPS_BUILT_WHILE_CLOSED = 12;

/** Apart from the feed, whose scroll flags and dock change while the rows stay as they are. */
const FloatingBotFeedRows = memo(function FloatingBotFeedRows({
  open,
  bubbles,
  placeKey,
  jumpBubbleId,
  scrollRef,
  threadRef,
  working,
  ...rowProps
}: Omit<
  ComponentProps<typeof FloatingBotFeedGroup>,
  "bubbles" | "stage" | "laidOut" | "questionsByMessage" | "pendingQuestions" | "reactToMessage"
> & {
  readonly open: boolean;
  readonly bubbles: ReadonlyArray<FloatingBotBubble>;
  /** Whose reading place the feed opens on; null opens it on the newest message. */
  readonly placeKey: string | null;
  /** A bubble the feed scrolls to as soon as it is in the page. */
  readonly jumpBubbleId: string | null;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const { byMessage: questionsByMessage, pending: pendingQuestions } =
    useBotQuestionsByMessage(threadRef);
  const reactToMessage = useReactToBotMessage(threadRef);
  const [placeBubbleId, setPlaceBubbleId] = useState(() =>
    placeKey === null ? undefined : readingPlaces.get(placeKey)?.bubbleId,
  );
  if (jumpBubbleId !== null && jumpBubbleId !== placeBubbleId) setPlaceBubbleId(jumpBubbleId);
  const [knownGroups, setGroups] = useState<ReadonlyArray<FloatingBotBubbleGroup>>([]);
  const groups = groupFloatingBotBubbles(knownGroups, bubbles, placeBubbleId);
  if (groups !== knownGroups) setGroups(groups);
  // Not kept with the groups: React forgets what a render stores in a state that has a transition
  // pending, and would take the rows a jump has just landed on out of the page again.
  const [turns, setTurns] = useState<FloatingBotGroupTurns>(() => new Map());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the other rows in the page between frames, once the ones the reader sees are drawn
  useEffect(() => {
    const scroller = scrollRef.current;
    const built = groups.filter((group) => floatingBotGroupStage(group, turns) === "built").length;
    const enough = open ? groups.length : Math.min(groups.length, MAX_GROUPS_BUILT_WHILE_CLOSED);
    if (scroller === null || built >= enough) return;
    const viewIndex = lowestGroupInView(scroller);
    startTransition(() => setTurns((taken) => takeFloatingBotGroupTurn(taken, groups, viewIndex)));
  }, [open, groups, turns, scrollRef]);
  return groups.map((group) => (
    <FloatingBotFeedGroup
      key={group.key}
      {...rowProps}
      bubbles={group.bubbles}
      stage={floatingBotGroupStage(group, turns)}
      laidOut={group.laidOut}
      threadRef={threadRef}
      working={working}
      questionsByMessage={questionsByMessage}
      pendingQuestions={pendingQuestions}
      reactToMessage={reactToMessage}
    />
  ));
});

const FloatingBotFeedGroup = memo(function FloatingBotFeedGroup({
  bubbles,
  stage,
  laidOut,
  questionsByMessage,
  pendingQuestions,
  reactToMessage,
  deliveryStatus,
  deliveryStatusBubbleId,
  threadRef,
  workspaceRoot,
  pane,
  timestampFormat,
  onExpandImage,
  onOpenFile,
  onReply,
  working,
}: {
  readonly bubbles: ReadonlyArray<FloatingBotBubble>;
  readonly stage: ReturnType<typeof floatingBotGroupStage>;
  readonly laidOut: boolean;
  readonly questionsByMessage: ReturnType<typeof useBotQuestionsByMessage>["byMessage"];
  readonly pendingQuestions: ReturnType<typeof useBotQuestionsByMessage>["pending"];
  readonly reactToMessage: ReturnType<typeof useReactToBotMessage>;
  readonly working: boolean;
  readonly deliveryStatus: ComponentProps<typeof MessageDeliveryStatusLabels>["status"] | null;
  readonly deliveryStatusBubbleId: string | null;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly pane: boolean;
  readonly timestampFormat: TimestampFormat;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
  readonly onOpenFile: (file: ChatFileAttachment) => void;
  readonly onReply: ((reply: ResponseContextRecord) => void) | undefined;
}) {
  const renderRow = (bubble: FloatingBotBubble) => {
    // The settled text takes a final message's place when its turn ends, so that takes the reaction.
    const settles =
      working &&
      bubble.kind === "assistant" &&
      bubble.messageId === undefined &&
      bubble.botMessage?.final === true;
    const questions = bubble.kind === "assistant" ? questionsByMessage[bubble.id] : undefined;
    const bubbleDeliveryStatus = bubble.id === deliveryStatusBubbleId ? deliveryStatus : null;
    const row = (
      <FloatingBotBubbleRow
        bubble={bubble}
        threadRef={threadRef}
        workspaceRoot={workspaceRoot}
        pane={pane}
        timestampFormat={timestampFormat}
        onExpandImage={onExpandImage}
        onOpenFile={onOpenFile}
        onReply={onReply}
        onReact={settles ? null : reactToMessage}
      />
    );
    return (
      <div
        key={bubble.id}
        data-floating-bot-feed-row={bubble.id}
        className={cn(
          "flex shrink-0 flex-col empty:hidden",
          pane ? "gap-3" : "gap-1.5",
          stage === "hidden" && "hidden",
        )}
      >
        {bubbleDeliveryStatus === null ? (
          row
        ) : (
          <div className="flex w-full max-w-full flex-col items-start gap-1.5">
            {row}
            <div className="px-1">
              <MessageDeliveryStatusLabels threadRef={threadRef} status={bubbleDeliveryStatus} />
            </div>
          </div>
        )}
        {questions === undefined ? null : (
          <BotQuestionCard
            botRef={threadRef}
            questions={questions}
            pending={pendingQuestions}
            surface={pane ? "pane" : "floating"}
          />
        )}
      </div>
    );
  };
  // 5rem for each row, and the gaps between them.
  const standInHeight = `${bubbles.length * 5 + (bubbles.length - 1) * (pane ? 0.75 : 0.375)}rem`;
  return (
    <div
      data-floating-bot-feed-group=""
      className={cn(
        "relative flex shrink-0 flex-col",
        pane ? "gap-3" : "gap-1.5",
        // Off screen a group is skipped, so its rows do not wrap again when the feed's width changes.
        // Not each row by itself: Chromium asks every box that can be skipped, in each frame of a
        // scroll, whether it is near the view. The clip margin keeps the shadow and the dot that
        // reach past a row.
        !laidOut && "[content-visibility:auto] [overflow-clip-margin:2rem]",
      )}
      style={{
        containIntrinsicBlockSize: `auto ${standInHeight}`,
        height: stage === "built" ? undefined : standInHeight,
      }}
    >
      {stage === "empty" ? null : bubbles.map(renderRow)}
    </div>
  );
});

/** Blurs what the feed draws from `top` to `bottom` of its box, or to its end. */
function FeedBandBlurFilter({
  id,
  top,
  bottom,
}: {
  readonly id: string;
  readonly top: number;
  readonly bottom?: number;
}) {
  const height = bottom === undefined ? undefined : bottom - top;
  return (
    <filter id={id} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
      <feFlood y={top} height={height} result="band" />
      <feComposite in="SourceGraphic" in2="band" operator="in" result="behind" />
      <feGaussianBlur
        in="behind"
        stdDeviation={BAND_BLUR_STD_DEVIATION}
        y={top}
        height={height}
        result="blurred"
      />
      <feComposite in="SourceGraphic" in2="band" operator="out" result="clear" />
      <feMerge>
        <feMergeNode in="clear" />
        <feMergeNode in="blurred" />
      </feMerge>
    </filter>
  );
}

// The stickers reach above the bubble they are on; this keeps them clear of the bubble before it.
const STICKER_ROOM_CLASS_NAME = { pane: "mt-2", panel: "mt-3" } as const;
const BUBBLE_ACTIONS_CLASS_NAME =
  "absolute flex items-center gap-0.5 opacity-0 transition-opacity duration-150 motion-reduce:transition-none group-hover:opacity-100 focus-within:opacity-100";
const BUBBLE_ACTION_CLASS_NAME =
  "inline-flex size-5 cursor-pointer items-center justify-center rounded-md border border-border/80 bg-popover/92 text-muted-foreground shadow-sm backdrop-blur-md hover:text-foreground";

function BubbleReplyButton({ onReply }: { readonly onReply: (pressed: HTMLElement) => void }) {
  const gt = useGT();
  const label = gt`Reply to this message`;
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          onClick={(event) => {
            onReply(event.currentTarget);
            // The focus goes on in the dock's own window, and the buttons would stay in view here.
            event.currentTarget.blur();
          }}
          aria-label={label}
          className={BUBBLE_ACTION_CLASS_NAME}
        />
      }
      label={label}
    >
      <ReplyIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

function BubbleReactButton({ react }: { readonly react: MessageReactionControl }) {
  const gt = useGT();
  const label = gt`Add a reaction`;
  const openMenu = useReactionMenu(react.current, react.onReact);
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-haspopup="menu"
          aria-label={label}
          onClick={openMenu}
          className={BUBBLE_ACTION_CLASS_NAME}
        />
      }
      label={label}
    >
      <SmilePlusIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

// The time clears the bubble's buttons, and stacks over them where the room beside them is short.
const TIMESTAMP_PLACES = {
  left: [
    { pane: "mr-2", floating: "mr-1.5", stacked: "" },
    {
      pane: "mr-7.5",
      floating: "mr-7",
      stacked: "@max-[3.25rem]/bot-time:-right-6 @max-[3.25rem]/bot-time:max-w-[calc(100%+1.5rem)]",
    },
    { pane: "", floating: "", stacked: "" },
    { pane: "", floating: "", stacked: "" },
  ],
  right: [
    { pane: "ml-2", floating: "ml-1.5", stacked: "" },
    {
      pane: "ml-7.5",
      floating: "ml-7",
      stacked: "@max-[3.25rem]/bot-time:-left-6 @max-[3.25rem]/bot-time:max-w-[calc(100%+1.5rem)]",
    },
    {
      pane: "ml-13",
      floating: "ml-12.5",
      stacked:
        "@max-[3.25rem]/bot-time:-left-11.5 @max-[3.25rem]/bot-time:max-w-[calc(100%+2.875rem)]",
    },
    {
      pane: "ml-18.5",
      floating: "ml-18",
      stacked:
        "@max-[3.25rem]/bot-time:-left-17 @max-[3.25rem]/bot-time:max-w-[calc(100%+4.25rem)]",
    },
  ],
} as const;

function BotBubbleTimestamp({
  createdAt,
  timestampFormat,
  pane,
  side,
  actions = 0,
}: {
  readonly createdAt: string;
  readonly timestampFormat: TimestampFormat;
  readonly pane: boolean;
  readonly side: "left" | "right";
  /** How many buttons show between the bubble and the time. */
  readonly actions?: 0 | 1 | 2 | 3;
}) {
  const parts = formatBotMessageTimestamp(createdAt, {
    is24Hour: is24HourFromTimestampFormat(timestampFormat),
  });
  if (parts === null) return null;
  const place = TIMESTAMP_PLACES[side][actions];
  return (
    <div
      className={cn(
        "pointer-events-none relative min-w-0 flex-1 self-end opacity-0 transition-opacity duration-150 motion-reduce:transition-none peer-hover:opacity-100 peer-focus-within:opacity-100",
        pane ? place.pane : place.floating,
        actions > 0 && "@container/bot-time",
      )}
    >
      <time
        dateTime={createdAt}
        data-slot="floating-bot-bubble-timestamp"
        className={cn(
          "absolute max-w-full leading-tight text-muted-foreground tabular-nums select-none",
          pane
            ? "bottom-2 text-2xs"
            : "bottom-1 rounded-md border border-border/60 bg-popover/88 px-1 py-0.5 text-3xs shadow-xs backdrop-blur-md",
          side === "left" ? "right-0 text-right" : "left-0 text-left",
          actions > 0 && [
            place.stacked,
            "@max-[3.25rem]/bot-time:bottom-7 @max-[3.25rem]/bot-time:wrap-anywhere @max-[3.25rem]/bot-time:[&_span]:whitespace-normal",
          ],
        )}
      >
        {parts.date !== null ? (
          <>
            <span className="whitespace-nowrap">{parts.date}</span>{" "}
            <span className="whitespace-nowrap">{parts.time}</span>
          </>
        ) : (
          <span className="whitespace-nowrap">{parts.time}</span>
        )}
      </time>
    </div>
  );
}

const FloatingBotBubbleRow = memo(function FloatingBotBubbleRow({
  bubble,
  threadRef,
  workspaceRoot,
  pane,
  timestampFormat,
  onExpandImage,
  onOpenFile,
  onReply,
  onReact,
}: {
  readonly bubble: FloatingBotBubble;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly pane: boolean;
  readonly timestampFormat: TimestampFormat;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
  readonly onOpenFile: (file: ChatFileAttachment) => void;
  readonly onReply: ((reply: ResponseContextRecord) => void) | undefined;
  readonly onReact: ReactToBotMessage | null;
}) {
  switch (bubble.kind) {
    case "user":
      return (
        <FloatingBotUserBubble
          bubble={bubble}
          threadRef={threadRef}
          workspaceRoot={workspaceRoot}
          pane={pane}
          timestampFormat={timestampFormat}
          onExpandImage={onExpandImage}
          onOpenFile={onOpenFile}
          onReply={onReply}
        />
      );
    case "assistant":
      return (
        <FloatingBotAssistantBubble
          bubble={bubble}
          threadRef={threadRef}
          workspaceRoot={workspaceRoot}
          pane={pane}
          timestampFormat={timestampFormat}
          onReply={onReply}
          onReact={onReact}
        />
      );
    case "error":
      return (
        <div className="flex w-full items-end justify-start">
          <div
            data-floating-bubble-id={bubble.id}
            data-floating-glass-rect="bubble"
            data-floating-glass-radius="12"
            className={cn(
              "floating-bot-glass-island peer min-w-0 rounded-xl",
              bubble.tone === "limit" ? "floating-bot-bubble-limit" : "floating-bot-bubble-error",
              pane
                ? "max-w-[min(86%,calc(100%-4rem))] px-3.5 py-2 text-sm"
                : "max-w-[min(82%,calc(100%-4rem))] px-2.5 py-1.5 text-2xs",
            )}
          >
            <span className="inline-flex items-start gap-1.5">
              <AlertCircleIcon
                aria-hidden
                className={cn("mt-0.5 shrink-0", pane ? "size-4" : "size-3")}
              />
              <span className="wrap-anywhere">{bubble.message}</span>
              {bubble.count > 1 ? (
                <span className="shrink-0 font-medium tabular-nums opacity-70">
                  ×{bubble.count}
                </span>
              ) : null}
            </span>
          </div>
          <BotBubbleTimestamp
            createdAt={bubble.createdAt}
            timestampFormat={timestampFormat}
            pane={pane}
            side="right"
          />
        </div>
      );
    case "automation":
      return (
        <FloatingBotAutomationRow
          bubble={bubble}
          environmentId={threadRef.environmentId}
          pane={pane}
        />
      );
  }
});

function BotAttachmentProgress({ id }: { readonly id: string }) {
  const upload = useAttachmentUploadStore((state) => state.uploadsByImageId[id]);
  const progress = useAttachmentUploadProgress(id, upload);
  return progress === null ? null : (
    <span role="status" className="mt-1 flex items-center justify-end gap-1 text-xs tabular-nums">
      <Spinner size="xs" />
      {progress}
    </span>
  );
}

function BotPendingDelivery({
  bubble,
  threadRef,
}: {
  readonly bubble: Extract<FloatingBotBubble, { readonly kind: "user" }>;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const failure = useAtomValue(botSendFailureAtom(scopedThreadKey(threadRef)));
  if (failure?.messageId !== bubble.id) {
    return bubble.attachments.map((attachment) => (
      <BotAttachmentProgress key={attachment.id} id={attachment.id} />
    ));
  }
  return (
    <button
      type="button"
      aria-description={failure.detail}
      onClick={failure.retry}
      className="mt-1 flex cursor-pointer items-center gap-1 text-xs font-medium"
    >
      <AlertCircleIcon aria-hidden className="size-3.5" />
      {gt`Failed`} · <span className="underline">{gt`Retry`}</span>
    </button>
  );
}

/**
 * The main timeline's user message, arranged inside one glass bubble: the same image tiles,
 * reference chips and Markdown body. Media stays inside the bubble, because the panel takes
 * clicks only on its glass islands.
 */
function FloatingBotUserBubble({
  bubble,
  threadRef,
  workspaceRoot,
  pane,
  timestampFormat,
  onExpandImage,
  onOpenFile,
  onReply,
}: {
  readonly bubble: Extract<FloatingBotBubble, { readonly kind: "user" }>;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly pane: boolean;
  readonly timestampFormat: TimestampFormat;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
  readonly onOpenFile: (file: ChatFileAttachment) => void;
  readonly onReply: ((reply: ResponseContextRecord) => void) | undefined;
}) {
  const environmentId = threadRef.environmentId;
  const { itemId } = bubble;
  const quotedText = userMessageReplyText(bubble);
  const reply =
    onReply === undefined || itemId === undefined || quotedText.trim() === ""
      ? null
      : (pressed: HTMLElement) => {
          const record = messageReplyRecord(
            threadRef,
            { author: "user", itemId, messageId: bubble.messageId, text: quotedText },
            pressed,
          );
          if (record) onReply(record);
        };
  const menu = useMessageMenu({ onReply: reply, copyText: quotedText });

  const resources = selectMessageImageResources(bubble.attachments);
  const previewUrls = useAssetUrls(environmentId, resources);
  const images = bubble.attachments.filter(isImageAttachment);
  const serverPreviews = images.map((image) => {
    const index = resources.findIndex((resource) => resource.attachmentId === image.id);
    return index < 0 ? null : (previewUrls[index] ?? null);
  });
  // The bubble stays the same one once its message is sent, so the local previews it showed
  // while pending bridge the moment before the server's copies have their addresses.
  const [heldPreviews, setHeldPreviews] = useState<ReadonlyArray<string | null> | null>(null);
  const localPreviews = heldLocalImagePreviews({
    held: heldPreviews,
    pending: bubble.pending ? images.map((image) => image.previewUrl ?? null) : null,
    server: serverPreviews,
  });
  if (localPreviews !== heldPreviews) setHeldPreviews(localPreviews);
  const userImages = images.map((image, index) => {
    const previewUrl = serverPreviews[index] ?? localPreviews?.[index];
    return previewUrl ? { ...image, previewUrl } : image;
  });
  const { userVideos, userAudio, otherUserFiles, unknownAttachments } = partitionUserMessageFiles(
    bubble.attachments,
  );
  const { resolvedContext, annotationImages, regularImages, unchippedFiles } =
    resolveUserMessageAttachments({
      text: bubble.text,
      context: bubble.context,
      userImages,
      otherUserFiles,
    });
  const expandVideo = (file: ChatFileAttachment) => {
    const preview = buildAttachmentVideoPreview(environmentId, file);
    if (preview) onExpandImage(preview);
  };
  const renderContextReference = (reference: ChatMarkdownContextReference) => (
    <UserMessageContextReference
      reference={reference}
      recordsById={resolvedContext.recordsById}
      attachments={bubble.attachments}
      userImages={userImages}
      audioFiles={userAudio}
      annotationImages={annotationImages}
      environmentId={environmentId}
      threadId={threadRef.threadId}
      onImageExpand={onExpandImage}
      onFileOpen={onOpenFile}
    />
  );

  return (
    <div className="flex w-full flex-row-reverse items-end justify-start">
      <div
        data-slot="floating-bot-user-bubble"
        data-floating-bubble-id={bubble.id}
        data-floating-glass-rect="bubble"
        data-floating-glass-radius="16"
        className={cn(
          "floating-bot-glass-island floating-bot-bubble-user peer group relative min-w-0 rounded-2xl *:last:mb-0",
          pane
            ? "max-w-[84%] px-3.5 py-2 text-sm leading-relaxed"
            : "max-w-[min(82%,calc(100%-4rem))] px-2.5 py-1.5 text-xs leading-snug",
          bubble.pending && "opacity-75",
          hasMessageReactionStickers(bubble.reactions) &&
            STICKER_ROOM_CLASS_NAME[pane ? "pane" : "panel"],
        )}
        {...menu}
      >
        <MessageReactionStickers
          reactions={bubble.reactions}
          onReact={null}
          placement="corner"
          end
          compact={!pane}
        />
        {reply === null ? null : (
          <span
            className={cn(
              BUBBLE_ACTIONS_CLASS_NAME,
              "right-full pr-1",
              pane ? "bottom-1.5" : "bottom-1",
            )}
          >
            <BubbleReplyButton onReply={reply} />
          </span>
        )}
        <UserMessageMediaGrid
          images={regularImages}
          videos={userVideos}
          standalone={false}
          environmentId={environmentId}
          onImageExpand={onExpandImage}
        />
        {userAudio.length > 0 ? (
          <div className="mb-2 flex max-w-full flex-col gap-1">
            {userAudio.map((file) => (
              <InlineAudioPreview
                key={file.id}
                name={file.name}
                voiceDuration={voiceMessageDuration(file)}
                variant="chip"
                environmentId={environmentId}
                resource={
                  file.downloadable === false
                    ? undefined
                    : {
                        _tag: "attachment",
                        attachmentId: file.id,
                        fileName: file.name,
                        mimeType: file.mimeType,
                        disposition: "inline",
                      }
                }
                onOpen={file.downloadable === false ? undefined : () => onOpenFile(file)}
              />
            ))}
          </div>
        ) : null}
        {unchippedFiles.length > 0 || unknownAttachments.length > 0 ? (
          // A file the text does not name shows as the chip its reference would have drawn.
          <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-1">
            {unchippedFiles.map((file) => {
              const record = attachmentContextRecord({ attachment: file, attachmentId: file.id });
              return (
                <UserMessageContextReferenceChip
                  key={file.id}
                  reference={record}
                  record={record}
                  annotationImage={null}
                  attachment={file}
                  onExpandImage={(image) => {
                    const preview = buildExpandedImagePreview(userImages, image.id);
                    if (preview) onExpandImage(preview);
                  }}
                  onExpandVideo={expandVideo}
                  onOpenFile={onOpenFile}
                />
              );
            })}
            {unknownAttachments.map((attachment) => (
              <span key={attachment.id} className="min-w-0 truncate opacity-80">
                {attachment.name}
              </span>
            ))}
          </div>
        ) : null}
        <UserMessageBody
          text={resolvedContext.text}
          renderContextReference={renderContextReference}
          skills={NO_SKILLS}
          markdownCwd={workspaceRoot ?? undefined}
          threadRef={threadRef}
          className={cn("text-inherit", !pane && "floating-bot-md text-xs! leading-snug!")}
        />
        {bubble.pending ? <BotPendingDelivery bubble={bubble} threadRef={threadRef} /> : null}
      </div>
      <BotBubbleTimestamp
        createdAt={bubble.createdAt}
        timestampFormat={timestampFormat}
        pane={pane}
        side="left"
        actions={reply === null ? 0 : 1}
      />
    </div>
  );
}

function FloatingBotAssistantBubble({
  bubble,
  threadRef,
  workspaceRoot,
  pane,
  timestampFormat,
  onReply,
  onReact,
}: {
  readonly bubble: Extract<FloatingBotBubble, { readonly kind: "assistant" }>;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly pane: boolean;
  readonly timestampFormat: TimestampFormat;
  readonly onReply: ((reply: ResponseContextRecord) => void) | undefined;
  readonly onReact: ReactToBotMessage | null;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const text = bubble.text;
  const showCopy = !bubble.streaming && text.length > 0;
  const reply =
    onReply === undefined || !showCopy
      ? null
      : (pressed: HTMLElement) => {
          const record = messageReplyRecord(
            threadRef,
            {
              author: "assistant",
              itemId: TurnItemId.make(bubble.id),
              messageId: bubble.messageId ?? bubble.id,
              text,
            },
            pressed,
          );
          if (record) onReply(record);
        };
  const { reactionItemId } = bubble;
  const react: MessageReactionControl | null =
    onReact === null || !showCopy || reactionItemId === undefined
      ? null
      : {
          current: bubble.reactions,
          onReact: (emoji, removed) => onReact(reactionItemId, emoji, removed),
        };
  const menu = useMessageMenu({ onReply: reply, copyText: text, react });
  const [copied, setCopied] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending copy confirmation timer if the bubble unmounts
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) ownerWindow.clearTimeout(copyTimerRef.current);
    };
  }, [ownerWindow]);

  const handleCopy = () => {
    void writeTextToClipboard(text)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current !== null) ownerWindow.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = ownerWindow.setTimeout(() => {
          copyTimerRef.current = null;
          setCopied(false);
        }, 1400);
      })
      .catch(() => {});
  };

  if (text.trim().length === 0 && !bubble.streaming) return null;

  return (
    <div className="flex w-full flex-col items-start">
      <div className="flex w-full items-end justify-start">
        <div
          data-slot="floating-bot-assistant-bubble"
          data-floating-bubble-id={bubble.id}
          data-floating-glass-rect="bubble"
          data-floating-glass-radius="16"
          className={cn(
            "floating-bot-glass-island floating-bot-bubble-assistant peer group relative min-w-0 rounded-2xl text-foreground @max-[40rem]/bot-chat:max-w-[86%]",
            pane
              ? "max-w-[clamp(84%,calc(100%-5.5rem),86%)] px-3.5 py-2 text-sm leading-relaxed"
              : "max-w-[78%] px-2.5 py-1.5 text-xs leading-snug",
            hasMessageReactionStickers(bubble.reactions) &&
              STICKER_ROOM_CLASS_NAME[pane ? "pane" : "panel"],
          )}
          {...menu}
        >
          <MessageReactionStickers
            reactions={bubble.reactions}
            onReact={react?.onReact ?? null}
            placement="corner"
            compact={!pane}
          />
          <div
            {...{ [REPLY_SOURCE_ATTRIBUTE]: "" }}
            className={cn("min-w-0", bubble.botMessage?.final === false && "opacity-80")}
          >
            {text.length > 0 ? (
              <ChatMarkdown
                text={text}
                cwd={workspaceRoot ?? undefined}
                environmentId={threadRef.environmentId}
                threadRef={threadRef}
                isStreaming={bubble.streaming}
                mediaSizes={bubble.mediaSizes}
                {...(pane ? {} : { className: "floating-bot-md text-xs! leading-snug!" })}
              />
            ) : (
              <span className="inline-flex items-center gap-1.5 text-2xs text-muted-foreground">
                <Spinner size="xs" tone="muted" />
                {gt`Thinking…`}
              </span>
            )}
          </div>
          {bubble.botMessage !== undefined ? (
            <BotEmotionDotButton
              meta={bubble.botMessage}
              expanded={inspectorOpen}
              onToggle={() => setInspectorOpen((open) => !open)}
              className={cn("absolute", pane ? "-top-1 -right-1" : "-top-0.5 -right-0.5 size-3")}
            />
          ) : null}
          {showCopy ? (
            <span
              className={cn(
                BUBBLE_ACTIONS_CLASS_NAME,
                "left-full pl-1",
                pane ? "bottom-1.5" : "bottom-1",
              )}
            >
              <button
                type="button"
                onClick={handleCopy}
                aria-label={copied ? gt`Copied` : gt`Copy message`}
                className={BUBBLE_ACTION_CLASS_NAME}
              >
                {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
              </button>
              {reply === null ? null : <BubbleReplyButton onReply={reply} />}
              {react === null ? null : <BubbleReactButton react={react} />}
            </span>
          ) : null}
        </div>
        <BotBubbleTimestamp
          createdAt={bubble.createdAt}
          timestampFormat={timestampFormat}
          pane={pane}
          side="right"
          actions={
            showCopy ? ((1 + (reply === null ? 0 : 1) + (react === null ? 0 : 1)) as 1 | 2 | 3) : 0
          }
        />
      </div>
      {bubble.botMessage !== undefined && inspectorOpen ? (
        <div
          data-floating-glass-rect={pane ? undefined : "bubble"}
          data-floating-glass-radius={pane ? undefined : "6"}
          className={cn("inline-flex max-w-full", pane ? "mt-1.5" : "mt-1")}
        >
          <BotEmotionInspector meta={bubble.botMessage} className="mt-0" />
        </div>
      ) : null}
    </div>
  );
}

function FloatingBotWorkingBubble() {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={gt`Working`}
      data-slot="floating-bot-working"
      data-floating-glass-rect="bubble"
      data-floating-glass-radius="999"
      className="floating-bot-glass-island floating-bot-bubble-assistant self-start rounded-full px-3 py-2 text-muted-foreground"
    >
      <span className="relative flex gap-1">
        <span className="size-1.5 rounded-full bg-current opacity-50" />
        <span className="size-1.5 rounded-full bg-current opacity-50" />
        <span className="size-1.5 rounded-full bg-current opacity-50" />
        <span className="absolute top-0 left-0 size-1.5 rounded-full bg-foreground motion-safe:animate-floating-bot-working" />
      </span>
    </div>
  );
}
