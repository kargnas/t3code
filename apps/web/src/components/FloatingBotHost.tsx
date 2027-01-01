import { composerShortcutEmpty } from "@t3tools/client-runtime/composer-shortcut-context";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { BotTarget } from "@t3tools/client-runtime/state/bot";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";

import { RouterContextProvider, useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { AlertCircleIcon, BotIcon, XIcon } from "lucide-react";
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  startTransition,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { botBubbleId } from "../botMessageJump";
import {
  createBotRouter,
  createBotThread,
  openBotPane,
  toggleBotPane,
  useBotPaneStore,
} from "../botPane";
import {
  composerDraftHasNonPromptContent,
  composerDraftHasUserContent,
  composerTargetKey,
  useComposerDraftStore,
} from "../composerDraftStore";
import { isElectron } from "../env";
import {
  closeFloatingBot,
  commitFloatingBotResize,
  destroyFloatingBotSurface,
  ensureFloatingBotSurface,
  focusedFloatingBotWindow,
  getFloatingBotHeadroom,
  markFloatingBotClosed,
  readFloatingBotContentSize,
  setFloatingBotComposerOnly,
  setFloatingBotExpanded,
  setFloatingBotWorkOpen,
  settleFloatingBotWidth,
  stashFloatingBot,
  subscribeFloatingBotHeadroom,
  toggleFloatingBot,
  toggleFloatingBotWork,
  unstashFloatingBot,
  useFloatingBotStore,
  type FloatingBotLayer,
  type FloatingBotSurface,
} from "../floatingBotStore";
import { SideThreadPanelContext } from "../hooks/useSideThreadTrigger";
import {
  CLOSED_PANEL_CLASS_NAME,
  useAnimationsHeldWhileClosed,
  usePrebuiltPanel,
} from "../hooks/usePrebuiltPanel";
import { useStableCallback } from "../hooks/useStableCallback";
import { resolveShortcutCommand, shortcutLabelForCommand } from "../keybindings";
import { subscribeSnapShotComposerFocus } from "../lib/desktopSnapShot";
import { isEditableFocused } from "../lib/editableFocus";
import {
  botToggleAcceleratorFromKeybindings,
  buildFloatingBotGlassFrame,
  computeFloatingBotOpenVisuals,
  computeFloatingBotStashVisuals,
  emptyFloatingBotGlassFrame,
  FLOATING_BOT_DOCK_SELECTOR,
  FLOATING_BOT_SIDEBAR_GAP,
  FLOATING_BOT_WIDE_CONTENT_WIDTH,
  floatingBotFitWaitMs,
  floatingBotPressMovesPanel,
  floatingBotTargetContentSize,
  isFloatingBotCloseShortcut,
  isFloatingBotHistoryBehind,
  isFloatingBotHistoryInactive,
  NO_FLOATING_BOT_FEED_FADE,
  nextFloatingBotFit,
  resolveFloatingBotHistoryOpacity,
  resolveFloatingBotWorkLayout,
  stepSpring,
  type FloatingBotFeedFade,
  type FloatingBotFit,
  type FloatingBotHistoryActivity,
  type FloatingBotMeasuredElement,
  type FloatingBotPressTarget,
  type SpringState,
} from "../lib/floatingBotSpring";
import { observeResize } from "../lib/observeResize";
import { isElementOfAnyWindow, OwnerWindowContext } from "../lib/ownerWindow";
import { cn } from "../lib/utils";
import { WIDE_BREAKPOINTS_ATTRIBUTE } from "../lib/widthBreakpoints";
import { startWorkspaceFocusIn } from "../lib/workspaceFocus";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { isInsideKeybindingCapture } from "../shortcuts/dispatcher";
import { botTargetAtom, floatingBotOutbox } from "../state/bot";
import type { ChatFileAttachment } from "../types";
import { useQuietThreadShell } from "../state/entities";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useThreadPopout } from "../threadPopoutStore";
import { AttachmentFilePreviewDialog } from "./chat/ComposerAttachmentStrip";
import { ExpandedImageDialog } from "./chat/ExpandedImageDialog";
import { expandedImageKey, type ExpandedImagePreview } from "./chat/ExpandedImagePreview";
import type { ComposerPromptEditorHandle } from "./ComposerPromptEditorTiptap";
import { ConfirmDialogHost } from "./ConfirmDialogHost";
import { PoppedOutThreadState } from "./ThreadPopoutHost";
import { FloatingBotComposer } from "./floatingBot/FloatingBotComposer";
import {
  FloatingBotCloseButton,
  FloatingBotDockBar,
  FloatingBotMenu,
  resolveStatusDotClass,
  type FloatingBotDockDragHandlers,
} from "./floatingBot/FloatingBotDock";
import { BotReplyNavigationContext } from "./chat/MessageReply";
import { countPreparingComposerImages } from "./chat/preparingComposerImages";
import type { QueuedRunsControlHandle } from "./chat/QueuedRunsControl";
import { shownDraftTarget } from "./chat/useQueuedRunEdit";
import { resolveThreadStatusPresentation, TopStatusIcon } from "./sidebar/SidebarThreadRow";
import { FloatingBotFeed } from "./floatingBot/FloatingBotFeed";
import { FloatingBotPendingRequests } from "./floatingBot/FloatingBotPendingRequests";
import { FloatingBotQueuedMessages } from "./floatingBot/FloatingBotQueuedMessages";
import {
  FloatingBotWorkSidebar,
  FloatingBotWorkToggleButton,
} from "./floatingBot/FloatingBotWorkSidebar";

import { useBotBubbleThemeStyle } from "./floatingBot/useBotBubbleThemeStyle";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { PortalContainerContext } from "./ui/portal-container";
import { SharedTooltipProvider, SharedTooltipTrigger } from "./ui/shared-tooltip";
import { Spinner } from "./ui/spinner";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { keybindingSearchAnchorId } from "./settings/settingsSearch";
import {
  FLOATING_BOT_CONTENT_INSETS,
  FLOATING_BOT_DEFAULT_CONTENT_SIZE,
  type FloatingBotGesture,
  type FloatingBotGlassFrame,
  type FloatingBotInteractiveRect,
  type FloatingBotResizeEdge,
  type FloatingBotStash,
} from "@t3tools/contracts/ipc";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ResponseContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

// After the bot pane, which the app builds first.
const PREBUILD_DELAY_MS = 6000;
const DRAG_THRESHOLD_PX = 3;
const DRAG_BAR_HEIGHT_PX = 28;
const COMPOSER_ONLY_GAP_PX = 6;
const UNFOLD_HEADROOM_FALLBACK_MS = 100;
const CLICK_THROUGH_APPROACH_PAD_PX = 16;
// The keys pass between the panel's two windows within about 1 ms, or one task of a busy page.
const KEYS_PASS_MS = 200;
// Longer than the window ever takes to reach the width it was asked for.
const RESIZE_SETTLE_FALLBACK_MS = 400;

const FLOATING_OPEN_POPUP_SELECTOR = [
  '[role="dialog"][aria-modal="true"]',
  "dialog[open]",
  '[data-slot="alert-dialog-popup"][data-open]',
  '[data-slot="dialog-popup"][data-open]',
  '[data-slot="menu-popup"][data-open]',
  '[data-slot="select-popup"][data-open]',
  '[data-slot="popover-popup"][data-open]',
  '[data-slot="combobox-popup"][data-open]',
  '[data-slot="autocomplete-popup"][data-open]',
  '[data-context-menu="true"]',
  // The composer's skill list: it lies above the dock, where the dock's window passes presses on.
  '[data-composer-drawer-layer="true"]',
].join(",");

const DOCK_CONTROL_SELECTOR =
  "button, a, input, textarea, label, [contenteditable='true'], [role='menuitem'], [role='button'], [role='radio']";
const PRESS_CONTROL_SELECTOR = `[data-floating-bot-resize], video, ${DOCK_CONTROL_SELECTOR}`;
const IN_PAGE_PADDING = { x: 12, y: 6 } as const;
// Keep in step with `.floating-bot-box-outline` in index.css: 20px dock corner + 6px inset = 26px.
const BOX_OUTLINE_INSET_PX = 6;
const BOX_OUTLINE_RADIUS_PX = 26;
const HISTORY_FADE_RESPONSE_SECONDS = 0.18;
const PANEL_PADDING = `${FLOATING_BOT_CONTENT_INSETS.top}px ${FLOATING_BOT_CONTENT_INSETS.right}px ${FLOATING_BOT_CONTENT_INSETS.bottom}px ${FLOATING_BOT_CONTENT_INSETS.left}px`;
// The panel lays the whole box out, but a window that shows only its bottom cuts its top off:
// what the box shows, its outline and its drag bar start that much lower.
const SHOWN_BOX_TOP = `calc(${FLOATING_BOT_CONTENT_INSETS.top}px + var(--floating-bot-cut, 0px))`;
const SHOWN_BOX_INSET = `${SHOWN_BOX_TOP} ${FLOATING_BOT_CONTENT_INSETS.right}px ${FLOATING_BOT_CONTENT_INSETS.bottom}px ${FLOATING_BOT_CONTENT_INSETS.left}px`;
// Each handle is 10px thick: 8px outside the islands' box, so it spans the outline 6px out, and
// 2px over the box's edge. On the east the feed's scrollbar lies between the box and the outline,
// so that edge has a handle from the outline out and a 2px one inside the box, which stays on
// screen when the box meets the screen's right edge.
const RESIZE_HANDLES: ReadonlyArray<{
  readonly edge: FloatingBotResizeEdge;
  readonly className: string;
}> = [
  { edge: "n", className: "inset-x-2.5 -top-2 h-2.5 cursor-ns-resize" },
  { edge: "s", className: "inset-x-2.5 -bottom-2 h-2.5 cursor-ns-resize" },
  { edge: "w", className: "inset-y-2.5 -left-2 w-2.5 cursor-ew-resize" },
  { edge: "e", className: "inset-y-2.5 -right-3.75 w-2.5 cursor-ew-resize" },
  { edge: "e", className: "inset-y-2.5 right-0 w-0.5 cursor-ew-resize" },
  { edge: "nw", className: "-top-2 -left-2 size-4.5 cursor-nwse-resize" },
  { edge: "ne", className: "-top-2 -right-2 size-4.5 cursor-nesw-resize" },
  { edge: "sw", className: "-bottom-2 -left-2 size-4.5 cursor-nesw-resize" },
  { edge: "se", className: "-right-2 -bottom-2 size-4.5 cursor-nwse-resize" },
];
const STASH_BUTTON_SIZE_PX = 40;
// Between the stash button and the screen edge the islands' box landed against.
const STASH_EDGE_GAP_PX = 6;

/** The stash button's center in the islands' box, as CSS lengths. */
function stashButtonCenter(stash: FloatingBotStash): { readonly x: string; readonly y: string } {
  const offset = `${STASH_EDGE_GAP_PX + STASH_BUTTON_SIZE_PX / 2}px`;
  return {
    x: stash.x === "left" ? offset : stash.x === "right" ? `calc(100% - ${offset})` : "50%",
    y: stash.y === "top" ? offset : stash.y === "bottom" ? `calc(100% - ${offset})` : "50%",
  };
}

function isNonEmptyEditableElement(el: Element | null): boolean {
  if (el === null) return false;
  if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
    return (el as HTMLTextAreaElement | HTMLInputElement).value.length > 0;
  }
  // The dock's editor: an empty one leaves Cmd+Arrow to the height toggle, as an empty field does.
  return el.closest("[contenteditable='true']") !== null && (el.textContent ?? "").length > 0;
}

function hasOpenPopup(doc: Document): boolean {
  return Array.from(doc.querySelectorAll(FLOATING_OPEN_POPUP_SELECTOR)).some(
    (node) => node.closest("[inert], [hidden]") === null,
  );
}

function pressTargetAt(
  target: Element,
  stack: HTMLElement | null,
  box: DOMRect | undefined,
  clientX: number,
  clientY: number,
): FloatingBotPressTarget {
  if (
    box === undefined ||
    stack?.contains(target) !== true ||
    target.closest(PRESS_CONTROL_SELECTOR) !== null ||
    clientX < box.left ||
    clientX >= box.right ||
    clientY < box.top ||
    clientY > box.bottom
  ) {
    return "other";
  }
  const island = target.closest("[data-floating-glass-rect]");
  if (island === null) return "air";
  if (
    island.matches(FLOATING_BOT_DOCK_SELECTOR) ||
    island.getAttribute("data-floating-glass-rect") === "panel"
  ) {
    return "other";
  }
  return "message";
}

function isGlassRole(value: string | null): value is FloatingBotMeasuredElement["role"] {
  return value === "bubble" || value === "pending" || value === "composer" || value === "panel";
}

function resolveGlassCornerRadius(
  node: HTMLElement | null,
  fallback: number,
  ownerWindow: Window,
): number {
  if (node === null) return fallback;
  const computed = Number.parseFloat(ownerWindow.getComputedStyle(node).borderBottomLeftRadius);
  // Cap Tailwind v4's `rounded-full` (`calc(infinity * 1px)`) under AppKit's frame limit.
  return Number.isFinite(computed) && computed > 0 ? Math.min(computed, 999) : fallback;
}

function isClientPointInsideBox(
  clientX: number,
  clientY: number,
  box: FloatingBotInteractiveRect | null,
  padding: number,
): boolean {
  return (
    box !== null &&
    box.width > 0 &&
    box.height > 0 &&
    clientX >= box.x - padding &&
    clientX <= box.x + box.width + padding &&
    clientY >= box.y - padding &&
    clientY <= box.y + box.height + padding
  );
}

export function FloatingBotHost() {
  const gt = useGT();
  const router = useRouter();
  const target = useAtomValue(botTargetAtom);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const surface = useFloatingBotStore((state) => state.surface);
  const open = useFloatingBotStore((state) => state.open);
  const mounted = useFloatingBotStore((state) => state.mounted);
  const hasTarget = target !== null;
  const shortcutAccelerator = hasTarget ? botToggleAcceleratorFromKeybindings(keybindings) : null;
  const shortcutLabel = shortcutLabelForCommand(keybindings, "bot.toggle") ?? shortcutAccelerator;
  const shortcutGenerationRef = useRef(0);
  const lastFailedShortcutRef = useRef<string | null>(null);
  const failedShortcutToastIdRef = useRef<ReturnType<typeof toastManager.add> | null>(null);

  const dismissFailedShortcutToast = useStableCallback(() => {
    if (failedShortcutToastIdRef.current !== null) {
      toastManager.close(failedShortcutToastIdRef.current);
      failedShortcutToastIdRef.current = null;
    }
  });

  const notifyShortcutUnavailable = useStableCallback((accelerator: string) => {
    if (lastFailedShortcutRef.current === accelerator) return;
    lastFailedShortcutRef.current = accelerator;
    dismissFailedShortcutToast();
    const shortcut = shortcutLabel ?? accelerator;
    const toastId = toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: gt`Bot shortcut unavailable`,
        description: gt`${{ shortcut }} is already in use by another app, so the global bot shortcut could not be registered.`,
        timeout: 12_000,
        actionProps: {
          children: gt`Change shortcut`,
          onClick: () => {
            dismissFailedShortcutToast();
            void router.navigate({
              to: "/settings/keybindings",
              hash: keybindingSearchAnchorId("bot.toggle"),
            });
          },
        },
        data: {
          onClose: () => {
            if (failedShortcutToastIdRef.current === toastId) {
              failedShortcutToastIdRef.current = null;
            }
          },
        },
      }),
    );
    failedShortcutToastIdRef.current = toastId;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers Electron global shortcut listener and cleans up pre-warmed NSPanel on unmount
  useEffect(() => {
    if (!isElectron) return;
    const stopToggle = window.desktopBridge?.onBotShortcut?.((shortcutTarget) => {
      if (shortcutTarget === "floating" || shortcutTarget === "floating-elsewhere") {
        const { open, stash } = useFloatingBotStore.getState();
        if (
          open &&
          (stash !== null ||
            shortcutTarget === "floating-elsewhere" ||
            focusedFloatingBotWindow() === undefined)
        ) {
          unstashFloatingBot();
          void window.desktopBridge?.showFloatingBot?.();
          return;
        }
        void toggleFloatingBot();
        return;
      }
      if (isInsideKeybindingCapture(document.activeElement)) return;
      toggleBotPane(router);
      // A pop-out had the focus, so the pane is in the main window behind it.
      if (!document.hasFocus()) void window.desktopBridge?.revealWindow();
    });
    return () => {
      shortcutGenerationRef.current += 1;
      lastFailedShortcutRef.current = null;
      dismissFailedShortcutToast();
      stopToggle?.();
      destroyFloatingBotSurface();
    };
  }, [dismissFailedShortcutToast, router]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pre-warms the hidden NSPanel once a bot machine is available so Alt+` opens immediately
  useEffect(() => {
    if (!isElectron || !hasTarget) return;
    void ensureFloatingBotSurface();
  }, [hasTarget]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps Electron's global bot shortcut aligned with the user's resolved bot.toggle keybinding and warns when another app owns it
  useEffect(() => {
    if (!isElectron || typeof window.desktopBridge?.setFloatingBotShortcut !== "function") return;
    const generation = ++shortcutGenerationRef.current;
    void window.desktopBridge
      .setFloatingBotShortcut(shortcutAccelerator)
      .then((registered) => {
        if (generation !== shortcutGenerationRef.current) return;
        if (shortcutAccelerator === null || registered) {
          lastFailedShortcutRef.current = null;
          dismissFailedShortcutToast();
          return;
        }
        notifyShortcutUnavailable(shortcutAccelerator);
      })
      .catch(() => undefined);
  }, [dismissFailedShortcutToast, notifyShortcutUnavailable, shortcutAccelerator]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes and hides the native panel when its last configured bot machine disconnects
  useEffect(() => {
    if (hasTarget) return;
    closeFloatingBot();
    markFloatingBotClosed();
    if (isElectron) {
      window.desktopBridge?.setFloatingBotFrame?.(
        emptyFloatingBotGlassFrame(document.documentElement.classList.contains("dark")),
      );
      window.desktopBridge?.setFloatingBotMouseMode?.("history", "capture");
      void window.desktopBridge?.hideFloatingBot?.();
    }
  }, [hasTarget]);

  if (target === null) return null;
  if (surface !== null) {
    return <FloatingBotPortalWindow surface={surface} target={target} />;
  }
  if (isElectron) return null;
  return open || mounted ? <FloatingBotInPageOverlay target={target} /> : null;
}

function FloatingBotPortalWindow({
  surface,
  target,
}: {
  readonly surface: FloatingBotSurface;
  readonly target: BotTarget;
}) {
  const router = useRouter();
  const shown = useFloatingBotStore((state) => state.open || state.mounted);
  const [floatingRouter] = useState(() => createBotRouter(router));
  // Closed, the panel stays built, so opening it only shows it.
  const [built, setBuilt] = useState(false);
  if (shown && !built) setBuilt(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer builds the panel before its first opening, once the app has started
  useEffect(() => {
    if (built) return;
    const timer = window.setTimeout(() => startTransition(() => setBuilt(true)), PREBUILD_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [built]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- enables area focus management inside the floating bot's separate document
  useEffect(() => {
    const stopHistory = startWorkspaceFocusIn(surface.window.document);
    const stopDock = startWorkspaceFocusIn(surface.dock.window.document);
    return () => {
      stopHistory();
      stopDock();
    };
  }, [surface]);

  return createPortal(
    <RouterContextProvider router={floatingRouter}>
      <OwnerWindowContext value={surface.window}>
        <PortalContainerContext value={surface.popups}>
          <SideThreadPanelContext value={false}>
            <ConfirmDialogHost />
            <SharedTooltipProvider>
              {built ? (
                <FloatingBotAirFloatShell
                  target={target}
                  dock={surface.dock}
                  ownerWindow={surface.window}
                  popupContainer={surface.popups}
                  desktopPanel
                  shown={shown}
                  onCloseSettled={(asOpened) => {
                    markFloatingBotClosed();
                    if (!asOpened) setBuilt(false);
                  }}
                />
              ) : null}
            </SharedTooltipProvider>
          </SideThreadPanelContext>
        </PortalContainerContext>
      </OwnerWindowContext>
    </RouterContextProvider>,
    surface.root,
  );
}

function FloatingBotInPageOverlay({ target }: { readonly target: BotTarget }) {
  const router = useRouter();
  const [floatingRouter] = useState(() => createBotRouter(router));
  const expanded = useFloatingBotStore((state) => state.expanded);
  const workAutoWidened = useFloatingBotStore((state) => state.workAutoWidened);
  const workAutoHeightened = useFloatingBotStore((state) => state.workAutoHeightened);
  const content = floatingBotTargetContentSize(FLOATING_BOT_DEFAULT_CONTENT_SIZE, expanded, {
    workAutoWidened,
    workAutoHeightened,
  });

  return createPortal(
    <RouterContextProvider router={floatingRouter}>
      <SideThreadPanelContext value={false}>
        <div className="pointer-events-none fixed inset-x-0 bottom-3 z-50 flex justify-center">
          <div
            className="relative"
            style={{
              width: `${content.width + IN_PAGE_PADDING.x * 2}px`,
              maxWidth: "calc(100vw - 1.5rem)",
              height: `${content.height + IN_PAGE_PADDING.y * 2}px`,
              maxHeight: "calc(100dvh - 1.5rem)",
            }}
          >
            <FloatingBotAirFloatShell
              target={target}
              ownerWindow={window}
              popupContainer={document.body}
              desktopPanel={false}
              shown
              onCloseSettled={markFloatingBotClosed}
            />
          </div>
        </div>
      </SideThreadPanelContext>
    </RouterContextProvider>,
    document.body,
  );
}

interface PanelDragSession {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  /** The press began on the stash button, so a release without a drag opens the panel. */
  readonly onStashButton: boolean;
  dragging: boolean;
}

function FloatingBotAirFloatShell({
  dock,
  target,
  ownerWindow,
  popupContainer,
  desktopPanel,
  shown,
  onCloseSettled,
}: {
  readonly target: BotTarget;
  readonly dock?: FloatingBotLayer;
  readonly ownerWindow: Window;
  readonly popupContainer: HTMLElement;
  readonly desktopPanel: boolean;
  /** Whether it is open or on its way out. A panel that is neither stays built for its next opening. */
  readonly shown: boolean;
  /** `asOpened` is false for a panel that the next opening must not show as it was left. */
  readonly onCloseSettled: (asOpened: boolean) => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const botBubbleThemeStyle = useBotBubbleThemeStyle();
  const open = useFloatingBotStore((state) => state.open);
  const expanded = useFloatingBotStore((state) => state.expanded);
  const composerOnly = useFloatingBotStore((state) => state.composerOnly);
  const workOpen = useFloatingBotStore((state) => state.workOpen);
  const workAutoWidened = useFloatingBotStore((state) => state.workAutoWidened);
  const resizingToWidth = useFloatingBotStore((state) => state.resizingToWidth);
  const userWidth = useFloatingBotStore((state) => state.size.width);
  const isComposerOnly = desktopPanel && composerOnly;
  const nativeGlassKind = useFloatingBotStore((state) => state.nativeGlassKind);
  const stash = useFloatingBotStore((state) => state.stash);
  // What the stash spring last settled on. Both the panel and the button show between.
  const [stashView, setStashView] = useState<FloatingBotStash | null>(null);
  const buttonStash = stash ?? stashView;
  // Behind its button the panel stays built, as a closed one does.
  const panelShown = shown && (stash === null || stashView === null);
  // The target itself: a ref made here would be another one in each render, for every message row.
  const threadRef: ScopedThreadRef = target;
  const threadKey = scopedThreadKey(threadRef);
  const poppedOut = useThreadPopout(threadRef) !== undefined;
  const shell = useQuietThreadShell(threadRef);
  const status = shell === null ? null : resolveThreadListStatus(shell);

  const dockWindow = dock?.window;
  const animationWindow = dockWindow ?? ownerWindow;
  const dockStackRef = useRef<HTMLDivElement>(null);
  const dockPanelRef = useRef<HTMLDivElement>(null);
  const dockSpaceRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const feedRevealRef = useRef<HTMLDivElement>(null);
  const stashButtonRef = useRef<HTMLButtonElement>(null);
  const windowFocusedRef = useRef(true);
  const focusGainedAtRef = useRef(Number.NEGATIVE_INFINITY);
  const focusLostAtRef = useRef(Number.NEGATIVE_INFINITY);
  const pressedSinceFocusRef = useRef(false);
  const pressMovesPanelAt = useStableCallback((target: Element, clientX: number, clientY: number) =>
    floatingBotPressMovesPanel(
      pressTargetAt(
        target,
        stackRef.current,
        boxRef.current?.getBoundingClientRect(),
        clientX,
        clientY,
      ),
      {
        focused: windowFocusedRef.current,
        msSinceFocus: performance.now() - focusGainedAtRef.current,
        pressedSinceFocus: pressedSinceFocusRef.current,
      },
    ),
  );
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const queueRef = useRef<QueuedRunsControlHandle>(null);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  // Whether the composer had the keys last. A press that only moves the panel does not take them.
  const composerHasKeysRef = useRef(true);
  // Focusing an element does not give its window the keys; showing the open panel does.
  const giveDockKeys = useStableCallback(() => {
    if (!dockWindow || !windowFocusedRef.current || !useFloatingBotStore.getState().open) return;
    void window.desktopBridge?.showFloatingBot?.();
  });
  const openFromStash = useStableCallback(() => {
    unstashFloatingBot();
    giveDockKeys();
  });
  const committedPreviewUrls = useRef<string[]>([]);

  const openSpringRef = useRef<SpringState>({ x: 0, v: 0, target: 0 });
  const stashSpringRef = useRef<SpringState>({ x: 0, v: 0, target: 0 });
  const unfoldSpringRef = useRef<SpringState>({
    x: isComposerOnly ? 0 : 1,
    v: 0,
    target: isComposerOnly ? 0 : 1,
  });
  const historyOpacitySpringRef = useRef<SpringState>({ x: 1, v: 0, target: 1 });
  const historyBehindRef = useRef(false);
  const pointerPressedRef = useRef(false);
  const previewOpenRef = useRef(false);
  const prevComposerOnlyRef = useRef(isComposerOnly);
  const waitingForUnfoldHeadroomRef = useRef(false);
  const unfoldWaitTimerRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const geometryRafIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number | null>(null);
  const lastGlassFrameRef = useRef<FloatingBotGlassFrame | null>(null);
  const mouseModeRef = useRef<"capture" | "margin" | null>(null);
  const setHistoryMouse = useStableCallback((mode: "capture" | "margin") => {
    if (mouseModeRef.current === mode && mode !== "margin") return;
    mouseModeRef.current = mode;
    window.desktopBridge?.setFloatingBotMouseMode?.("history", mode);
  });
  const pointerRef = useRef<{
    readonly x: number;
    readonly y: number;
    readonly buttons: number;
  } | null>(null);
  const feedFadeRef = useRef<FloatingBotFeedFade>(NO_FLOATING_BOT_FEED_FADE);
  const pointerSessionRef = useRef<PanelDragSession | null>(null);
  const gestureRef = useRef<FloatingBotGesture | null>(null);
  // Where a throw landed while a press still held the panel.
  const landedStashRef = useRef<FloatingBotStash | null>(null);
  const resizeStartSizeRef = useRef<ReturnType<typeof readFloatingBotContentSize>>(
    Promise.resolve(null),
  );
  const errorTimerRef = useRef<number | null>(null);

  const [hudError, setHudError] = useState<string | null>(null);
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);
  const [openedFile, setOpenedFile] = useState<ChatFileAttachment | null>(null);
  const [jump, setJump] = useState<{ readonly itemId: string } | null>(null);
  const [panelWidth, setPanelWidth] = useState(() => {
    const state = useFloatingBotStore.getState();
    return floatingBotTargetContentSize(state.size, state.expanded, {
      workAutoWidened: state.workAutoWidened,
      workAutoHeightened: state.workAutoHeightened,
    }).width;
  });
  const registry = useContext(RegistryContext);
  const optimisticMessages = useAtomValue(floatingBotOutbox.messagesAtom(threadKey));
  const layoutWidth = resizingToWidth ?? panelWidth;
  const autoWidenedWidth = floatingBotTargetContentSize({ width: userWidth, height: 0 }, false, {
    workAutoWidened: true,
  }).width;
  const workLayout = resolveFloatingBotWorkLayout(
    layoutWidth,
    workOpen && !isComposerOnly,
    // A dragged edge ends the width the sidebar was given, so both share the new one.
    workAutoWidened && layoutWidth === autoWidenedWidth ? userWidth : null,
  );
  const sidebarBesideChat = workLayout.sidebarVisible && workLayout.mode === "wide";
  // The width the sidebar opens with, or has while it is open.
  const openWidth =
    workLayout.sidebarVisible || layoutWidth >= FLOATING_BOT_WIDE_CONTENT_WIDTH
      ? layoutWidth
      : autoWidenedWidth;
  const chatWidth =
    sidebarBesideChat && workAutoWidened
      ? layoutWidth - workLayout.sidebarWidth - FLOATING_BOT_SIDEBAR_GAP
      : layoutWidth;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the chat's breakpoints in both native windows follow the width without the work sidebar, and the sidebar's and the open menus' the whole window
  useLayoutEffect(() => {
    const surface = useFloatingBotStore.getState().surface;
    if (!desktopPanel || surface === null) return;
    const margins = FLOATING_BOT_CONTENT_INSETS.left + FLOATING_BOT_CONTENT_INSETS.right;
    for (const layer of [surface, surface.dock]) {
      layer.setBreakpointWidths(chatWidth + margins, openWidth + margins);
      layer.popups.toggleAttribute(WIDE_BREAKPOINTS_ATTRIBUTE, sidebarBesideChat);
    }
  }, [chatWidth, openWidth, sidebarBesideChat, desktopPanel]);
  // Until the window is wide enough the sidebar lies outside it. It shows in the frame that draws the
  // wider window.
  const sidebarOutsideWindow = resizingToWidth !== null && panelWidth < resizingToWidth;
  // Closed, the sidebar already has the width it will open with.
  const sidebarWidth = workLayout.sidebarVisible
    ? workLayout.sidebarWidth
    : resolveFloatingBotWorkLayout(
        openWidth,
        true,
        openWidth === autoWidenedWidth && userWidth < openWidth ? userWidth : null,
      ).sidebarWidth;
  const { built: sidebarBuilt, contentRef: sidebarRef } = usePrebuiltPanel(
    workLayout.sidebarVisible,
  );
  const narrowWorkOverlayRef = useRef(workLayout.narrowOverlay);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps narrow-overlay state readable inside imperative rAF glass sync and Escape handler
  useLayoutEffect(() => {
    narrowWorkOverlayRef.current = workLayout.narrowOverlay;
  }, [workLayout.narrowOverlay]);

  const popupOpen = useStableCallback(
    () =>
      (popupContainer.childElementCount > 0 && hasOpenPopup(ownerWindow.document)) ||
      (dock !== undefined &&
        dock.popups.childElementCount > 0 &&
        hasOpenPopup(dock.window.document)),
  );
  const fitRef = useRef<FloatingBotFit | null>(null);
  const fitTimerRef = useRef<number | null>(null);
  // Counts the waits for the window to follow the conversation that ran out; each refits it.
  const [fitWaitsDone, setFitWaitsDone] = useState(0);
  const draftHasContent = useComposerDraftStore((store) =>
    composerDraftHasUserContent(store.getComposerDraft(threadRef)),
  );
  const active =
    status === "working" ||
    status === "preparing" ||
    optimisticMessages.length > 0 ||
    draftHasContent;
  // Previews and the work sidebar need the whole box height, and a stash button sits against its edge.
  const holdsWholeBox =
    poppedOut ||
    expandedImage !== null ||
    openedFile !== null ||
    buttonStash !== null ||
    workLayout.sidebarVisible;

  /** How much of the box, from its bottom, the window shows; null for the whole box. */
  const fitWindowHeight = useStableCallback(
    (stack: HTMLElement, composerOnlyHeight: number | null): number | null => {
      if (!useFloatingBotStore.getState().open) return fitRef.current?.height ?? null;
      // A window resize can arrive before its headroom IPC, briefly collapsing the box to 0px.
      if (boxRef.current !== null && boxRef.current.offsetHeight <= 0) {
        return fitRef.current?.height ?? null;
      }
      const holdsPopup = popupOpen();
      const resizing = gestureRef.current !== null && gestureRef.current !== "move";
      const input = isComposerOnly
        ? {
            contentHeight:
              composerOnlyHeight === null || holdsWholeBox || holdsPopup
                ? null
                : composerOnlyHeight,
            active: false,
            loadingHistory: false,
            resizing,
            immediateGrow: true,
            now: performance.now(),
          }
        : (() => {
            const content = stack.querySelector<HTMLElement>("[data-floating-bot-feed-content]");
            return {
              contentHeight:
                content === null || holdsWholeBox || holdsPopup ? null : content.offsetHeight,
              active,
              loadingHistory: content?.hasAttribute("data-loading-history") === true,
              resizing,
              now: performance.now(),
            };
          })();
      const fit = nextFloatingBotFit(fitRef.current, input);
      fitRef.current = fit;
      if (fitTimerRef.current !== null) ownerWindow.clearTimeout(fitTimerRef.current);
      const waitMs = floatingBotFitWaitMs(fit, input);
      fitTimerRef.current =
        waitMs === null
          ? null
          : ownerWindow.setTimeout(() => {
              fitTimerRef.current = null;
              setFitWaitsDone((count) => count + 1);
            }, waitMs);
      return fit.height;
    },
  );

  const clearUnfoldWait = useStableCallback(() => {
    waitingForUnfoldHeadroomRef.current = false;
    if (unfoldWaitTimerRef.current !== null) {
      ownerWindow.clearTimeout(unfoldWaitTimerRef.current);
      unfoldWaitTimerRef.current = null;
    }
  });

  const clearHudError = useStableCallback(() => {
    if (errorTimerRef.current !== null) {
      ownerWindow.clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
    setHudError(null);
  });

  const showHudError = useStableCallback((message: string) => {
    setHudError(message);
    if (errorTimerRef.current !== null) ownerWindow.clearTimeout(errorTimerRef.current);
    errorTimerRef.current = ownerWindow.setTimeout(() => {
      errorTimerRef.current = null;
      setHudError(null);
    }, 5000);
  });

  const readIsDark = () => ownerWindow.document.documentElement.classList.contains("dark");
  const readReducedMotion = () =>
    ownerWindow.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

  const isLayoutSpringActive = useStableCallback(() => {
    const openSpring = openSpringRef.current;
    const stashSpring = stashSpringRef.current;
    return (
      openSpring.x !== openSpring.target ||
      openSpring.v !== 0 ||
      stashSpring.x !== stashSpring.target ||
      stashSpring.v !== 0
    );
  });

  const readHistoryActivity = (): FloatingBotHistoryActivity => ({
    desktopPanel,
    open: useFloatingBotStore.getState().open,
    windowFocused: windowFocusedRef.current,
    pointerInside: boxRef.current?.hasAttribute("data-pointer-inside") === true,
    pointerActive:
      pointerPressedRef.current ||
      gestureRef.current !== null ||
      pointerSessionRef.current !== null ||
      (pointerRef.current !== null && pointerRef.current.buttons !== 0),
    popupOpen: previewOpenRef.current || popupOpen(),
  });

  // Returns whether the box's attribute changed.
  const markPointerInside = useStableCallback((inside: boolean) => {
    if (!inside) stackRef.current?.removeAttribute("data-press-moves");
    const boxElement = boxRef.current;
    if (boxElement === null || boxElement.hasAttribute("data-pointer-inside") === inside) {
      return false;
    }
    boxElement.toggleAttribute("data-pointer-inside", inside);
    return true;
  });

  const syncHistorySpringState = useStableCallback((): "snapped" | "animate" | "unchanged" => {
    const activity = readHistoryActivity();
    const inactive = isFloatingBotHistoryInactive(activity);
    const target = resolveFloatingBotHistoryOpacity(activity);
    if (activity.open) {
      stackRef.current?.toggleAttribute("data-history-inactive", inactive);
      historyBehindRef.current = isFloatingBotHistoryBehind(activity);
    }
    const spring = historyOpacitySpringRef.current;
    const targetChanged = spring.target !== target;
    spring.target = target;
    if (target >= 1) {
      const changed = targetChanged || spring.x !== 1 || spring.v !== 0;
      spring.x = 1;
      spring.v = 0;
      return changed ? "snapped" : "unchanged";
    }
    if (readReducedMotion()) {
      const changed = targetChanged || spring.x !== target || spring.v !== 0;
      spring.x = target;
      spring.v = 0;
      return changed ? "snapped" : "unchanged";
    }
    return spring.x !== target || spring.v !== 0 ? "animate" : "unchanged";
  });

  const syncGlassFrameNow = useStableCallback((openValue: number): boolean => {
    const stack = stackRef.current;
    if (stack === null) return false;
    const visuals = computeFloatingBotOpenVisuals(openValue, readReducedMotion());
    stack.style.transform = `translate3d(0, ${visuals.translateY.toFixed(2)}px, 0) scale(${visuals.scale.toFixed(4)})`;
    stack.style.opacity = visuals.opacity.toFixed(4);
    const stashVisuals = computeFloatingBotStashVisuals(stashSpringRef.current.x);
    const panel = panelRef.current;
    if (panel !== null) {
      const whole = stashVisuals.panelScale === 1;
      panel.style.transform = whole ? "" : `scale(${stashVisuals.panelScale.toFixed(4)})`;
      panel.style.opacity = whole ? "" : stashVisuals.panelOpacity.toFixed(4);
    }
    const dockStack = dockStackRef.current;
    if (dockStack) {
      dockStack.style.transform = stack.style.transform;
      dockStack.style.opacity = stack.style.opacity;
    }
    const dockPanel = dockPanelRef.current;
    if (panel && dockPanel) {
      dockPanel.style.transformOrigin = panel.style.transformOrigin;
      dockPanel.style.transform = panel.style.transform;
      dockPanel.style.opacity = panel.style.opacity;
    }
    const stashButton = stashButtonRef.current;
    if (stashButton !== null) {
      stashButton.style.transform = `scale(${stashVisuals.buttonScale.toFixed(4)})`;
      stashButton.style.opacity = stashVisuals.buttonOpacity.toFixed(4);
    }

    const boxElement = boxRef.current;
    // A stashed panel takes the mouse on its button alone; the rest of its window lets clicks through.
    const stashRect =
      desktopPanel &&
      visuals.opacity > 0.005 &&
      useFloatingBotStore.getState().stash !== null &&
      stashButton !== null
        ? stashButton.getBoundingClientRect()
        : null;
    // Otherwise the box, where it lies without the open spring's transform: the main process
    // compares it with the window to tell when the page drew a moved window, also while it opens.
    const shellRect =
      desktopPanel && visuals.opacity > 0.005
        ? stack.parentElement?.getBoundingClientRect()
        : undefined;
    const box =
      !desktopPanel || visuals.opacity <= 0.005
        ? null
        : stashRect !== null
          ? {
              x: stashRect.left,
              y: stashRect.top,
              width: stashRect.width,
              height: stashRect.height,
            }
          : boxElement === null || shellRect === undefined
            ? null
            : {
                x: shellRect.left + stack.offsetLeft + boxElement.offsetLeft,
                y: shellRect.top + stack.offsetTop + boxElement.offsetTop,
                width: boxElement.offsetWidth,
                height: boxElement.offsetHeight,
              };
    const pointer = pointerRef.current;
    // A scroll, a new bubble or a height toggle moves the content under a resting pointer, and
    // that sends no pointermove.
    let needsHistoryFade = false;
    if (
      desktopPanel &&
      box !== null &&
      pointer !== null &&
      pointer.buttons === 0 &&
      gestureRef.current === null &&
      pointerSessionRef.current === null
    ) {
      if (
        markPointerInside(
          isClientPointInsideBox(pointer.x, pointer.y, box, CLICK_THROUGH_APPROACH_PAD_PX),
        )
      ) {
        needsHistoryFade = syncHistorySpringState() === "animate";
      }
      // As for a pointermove, the dock comes before what lies behind it in the other window.
      const target =
        dockWindow?.document
          .elementFromPoint(pointer.x, pointer.y)
          ?.closest(FLOATING_BOT_DOCK_SELECTOR) ??
        ownerWindow.document.elementFromPoint(pointer.x, pointer.y);
      stack.toggleAttribute(
        "data-press-moves",
        target !== null && pressMovesPanelAt(target, pointer.x, pointer.y),
      );
    }

    const historyOpacity = Math.max(0, Math.min(1, historyOpacitySpringRef.current.x));
    const unfoldSpring = unfoldSpringRef.current;
    const unfoldVisuals = computeFloatingBotOpenVisuals(unfoldSpring.x, readReducedMotion());
    const feedReveal = feedRevealRef.current;
    if (feedReveal !== null) {
      const unfoldSettled = unfoldSpring.x === 1 && unfoldSpring.v === 0;
      const combinedFeedOpacity = unfoldVisuals.opacity * historyOpacity;
      feedReveal.style.transform = unfoldSettled
        ? ""
        : `translate3d(0, ${unfoldVisuals.translateY.toFixed(2)}px, 0) scale(${unfoldVisuals.scale.toFixed(4)})`;
      feedReveal.style.opacity =
        unfoldSettled && historyOpacity === 1 ? "" : combinedFeedOpacity.toFixed(4);
    }
    for (const node of stack.querySelectorAll<HTMLElement>("[data-floating-bot-history]")) {
      node.style.opacity = historyOpacity === 1 ? "" : historyOpacity.toFixed(4);
    }

    if (!desktopPanel) return false;

    if (visuals.opacity <= 0.005) {
      const prev = lastGlassFrameRef.current;
      if (
        prev === null ||
        prev.rects.length > 0 ||
        prev.feedRects.length > 0 ||
        prev.interactiveRect !== null
      ) {
        const emptyFrame = emptyFloatingBotGlassFrame(readIsDark());
        lastGlassFrameRef.current = emptyFrame;
        window.desktopBridge?.setFloatingBotFrame?.(emptyFrame);
      }
      return false;
    }

    const elements: FloatingBotMeasuredElement[] = [];
    const nodes = [...stack.querySelectorAll<HTMLElement>("[data-floating-glass-rect]")];
    const dockNode = dockPanel?.querySelector<HTMLElement>(FLOATING_BOT_DOCK_SELECTOR);
    if (dockNode && !narrowWorkOverlayRef.current) nodes.push(dockNode);
    for (const node of nodes) {
      if (node.closest("[data-floating-glass-suppressed]") !== null) continue;
      // Measuring inside a feed row that is skipped off screen would lay that row out.
      if (!node.checkVisibility({ contentVisibilityAuto: true })) continue;
      const role = node.getAttribute("data-floating-glass-rect");
      if (!isGlassRole(role)) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0.5 || rect.height <= 0.5) continue;
      const rawRadius = Number(node.getAttribute("data-floating-glass-radius") ?? "16");
      const fallbackRadius = Number.isFinite(rawRadius) ? rawRadius : 16;
      const cornerRadius = resolveGlassCornerRadius(
        node,
        fallbackRadius,
        node.ownerDocument.defaultView ?? ownerWindow,
      );
      elements.push({
        role,
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        cornerRadius,
        opacity:
          node === stashButton
            ? stashVisuals.buttonOpacity
            : role === "bubble"
              ? stashVisuals.panelOpacity * unfoldVisuals.opacity * historyOpacity
              : stashVisuals.panelOpacity,
      });
    }

    const feedBounds =
      isComposerOnly || narrowWorkOverlayRef.current
        ? undefined
        : stack.querySelector("[data-floating-bot-feed-viewport]")?.getBoundingClientRect();
    const feedClip =
      feedBounds !== undefined && feedBounds.height > 0
        ? {
            top: feedBounds.top,
            bottom: feedBounds.bottom,
            fade: feedFadeRef.current,
          }
        : null;

    const composerNode = dockNode?.matches('[data-slot="floating-bot-composer"]') ? dockNode : null;
    const errorNode = stack.querySelector<HTMLElement>('[data-slot="floating-bot-error"]');
    const composerOnlyHeight =
      composerNode === null
        ? null
        : DRAG_BAR_HEIGHT_PX +
          COMPOSER_ONLY_GAP_PX +
          composerNode.offsetHeight +
          (errorNode !== null ? errorNode.offsetHeight + COMPOSER_ONLY_GAP_PX : 0);

    const outlineNode = boxElement?.querySelector<HTMLElement>(".floating-bot-box-outline") ?? null;
    const outlineRadius = resolveGlassCornerRadius(outlineNode, BOX_OUTLINE_RADIUS_PX, ownerWindow);
    const frame = buildFloatingBotGlassFrame({
      historyBehind: stashRect === null && historyBehindRef.current,
      elements,
      feedClip,
      box,
      backdrop:
        box === null ||
        stashSpringRef.current.x > 0 ||
        boxElement?.hasAttribute("data-pointer-inside") !== true
          ? null
          : {
              x: box.x - BOX_OUTLINE_INSET_PX,
              y: box.y - BOX_OUTLINE_INSET_PX,
              width: box.width + BOX_OUTLINE_INSET_PX * 2,
              height: box.height + BOX_OUTLINE_INSET_PX * 2,
              cornerRadius: outlineRadius,
            },
      fitHeight: fitWindowHeight(stack, composerOnlyHeight),
      composerOnlyHeight,
      composerOnly: isComposerOnly,
      stash: stashRect === null ? null : useFloatingBotStore.getState().stash,
      openOpacity: visuals.opacity,
      isDark: readIsDark(),
    });
    lastGlassFrameRef.current = frame;
    window.desktopBridge?.setFloatingBotFrame?.(frame);
    return needsHistoryFade;
  });

  const clearActiveGesture = useStableCallback((): FloatingBotGesture | null => {
    const landed = landedStashRef.current;
    landedStashRef.current = null;
    if (landed !== null) stashFloatingBot(landed);
    const gesture = gestureRef.current;
    if (gesture === null) return null;
    gestureRef.current = null;
    stackRef.current?.removeAttribute("data-moving");
    window.desktopBridge?.setFloatingBotGesture?.(null);
    if (gesture !== "move") {
      void commitFloatingBotResize(resizeStartSizeRef.current);
    }
    return gesture;
  });

  /** Puts a panel out of sight back as it opens; false when only a new one would be. */
  const rewind = useStableCallback(() => {
    const lists = stackRef.current?.querySelectorAll(".floating-bot-work-scroll");
    if (workLayout.sidebarVisible) for (const list of lists ?? []) list.scrollTop = 0;
    return (
      !popupOpen() &&
      committedPreviewUrls.current.length === 0 &&
      [expandedImage, openedFile, hudError, jump, buttonStash].every((state) => state === null)
    );
  });

  const kickSpringLoop = useStableCallback(() => {
    if (rafIdRef.current !== null) return;
    if (geometryRafIdRef.current !== null) {
      animationWindow.cancelAnimationFrame(geometryRafIdRef.current);
      geometryRafIdRef.current = null;
    }
    lastFrameTimeRef.current = null;
    if (
      desktopPanel &&
      openSpringRef.current.target > 0 &&
      isLayoutSpringActive() &&
      mouseModeRef.current !== "capture"
    ) {
      setHistoryMouse("capture");
    }

    const step = (timestamp: number) => {
      const prev = lastFrameTimeRef.current;
      lastFrameTimeRef.current = timestamp;
      const dt = prev === null ? 1 / 120 : (timestamp - prev) / 1000;
      const spring = openSpringRef.current;
      const stashSpring = stashSpringRef.current;
      const unfoldSpring = unfoldSpringRef.current;
      const historySpring = historyOpacitySpringRef.current;

      let settled = false;
      if (ownerWindow.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true) {
        spring.x = spring.target;
        spring.v = 0;
        stashSpring.x = stashSpring.target;
        stashSpring.v = 0;
        if (!waitingForUnfoldHeadroomRef.current) {
          unfoldSpring.x = unfoldSpring.target;
          unfoldSpring.v = 0;
        }
        historySpring.x = historySpring.target;
        historySpring.v = 0;
        settled = true;
      } else {
        const openSettled = stepSpring(spring, dt, 1.0, 0.22);
        const stashSettled = stepSpring(stashSpring, dt, 1.0, 0.3);
        const unfoldSettled = waitingForUnfoldHeadroomRef.current
          ? true
          : stepSpring(unfoldSpring, dt, 1.0, 0.22);
        const historySettled = stepSpring(historySpring, dt, 1.0, HISTORY_FADE_RESPONSE_SECONDS);
        settled = openSettled && stashSettled && unfoldSettled && historySettled;
      }

      const needsHistoryFade = syncGlassFrameNow(spring.x);

      if (settled && !needsHistoryFade) {
        rafIdRef.current = null;
        const { open, mounted, stash } = useFloatingBotStore.getState();
        const stashed = stashSpring.target === 1;
        setStashView(stashed ? stash : null);
        if (stashed) rewind();
        if (spring.target === 0 && spring.x === 0 && !open && mounted) {
          pointerSessionRef.current = null;
          pointerPressedRef.current = false;
          clearActiveGesture();
          if (desktopPanel) {
            window.desktopBridge?.setFloatingBotMouseMode?.("history", "capture");
            mouseModeRef.current = "capture";
            void window.desktopBridge?.hideFloatingBot?.();
          }
          onCloseSettled(rewind());
        }
        return;
      }
      rafIdRef.current = animationWindow.requestAnimationFrame(step);
    };

    rafIdRef.current = animationWindow.requestAnimationFrame(step);
    // While an animation such as the working dots runs in the conversation's window, its compositor ends
    // each refresh before the step of that refresh is in, and draws only every second step. For a page
    // that has asked for a frame it waits.
    const keepFramesComing = () => {
      if (rafIdRef.current !== null) ownerWindow.requestAnimationFrame(keepFramesComing);
    };
    if (animationWindow !== ownerWindow && ownerWindow.document.getAnimations().length > 0) {
      keepFramesComing();
    }
  });

  const scheduleGeometrySync = useStableCallback(() => {
    if (!desktopPanel || openSpringRef.current.x <= 0.005) return;
    if (geometryRafIdRef.current !== null || rafIdRef.current !== null) return;
    geometryRafIdRef.current = animationWindow.requestAnimationFrame(() => {
      geometryRafIdRef.current = null;
      if (syncGlassFrameNow(openSpringRef.current.x)) kickSpringLoop();
    });
  });

  const reconcileHistoryOpacity = useStableCallback(
    (options?: { readonly syncFrame?: boolean }): boolean => {
      const wasBehind = historyBehindRef.current;
      const state = syncHistorySpringState();
      if (options?.syncFrame === false) return false;
      if (state === "snapped") {
        syncGlassFrameNow(openSpringRef.current.x);
        return true;
      }
      if (state === "animate") {
        kickSpringLoop();
      } else if (historyBehindRef.current !== wasBehind) {
        scheduleGeometrySync();
      }
      return false;
    },
  );

  const endGesture = useStableCallback(() => {
    const gesture = clearActiveGesture();
    if (gesture === null) return;
    if (gesture !== "move") scheduleGeometrySync();
    reconcileHistoryOpacity();
  });

  const setPointerInside = useStableCallback((inside: boolean) => {
    if (!markPointerInside(inside)) return;
    if (!reconcileHistoryOpacity()) scheduleGeometrySync();
  });

  const syncGeometryNow = useStableCallback(() => {
    if (!desktopPanel || openSpringRef.current.x <= 0.005) return;
    if (syncGlassFrameNow(openSpringRef.current.x)) kickSpringLoop();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies Frame 0 hidden opacity before first paint so bubbles never flash before spring-in
  useLayoutEffect(() => {
    syncGlassFrameNow(openSpringRef.current.x);
  }, [syncGlassFrameNow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps preview dialog open state synchronized with inactive history opacity checks
  useLayoutEffect(() => {
    previewOpenRef.current = expandedImage !== null || openedFile !== null;
    reconcileHistoryOpacity();
  }, [expandedImage, openedFile, reconcileHistoryOpacity]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives interruptible 120fps RK4 open/close spring and focuses the detached composer on open
  useEffect(() => {
    mouseModeRef.current = null;
    if (!open) {
      clearUnfoldWait();
      pointerSessionRef.current = null;
      pointerPressedRef.current = false;
      pointerRef.current = null;
      endGesture();
      setPointerInside(false);
      reconcileHistoryOpacity({ syncFrame: false });
      // Keys typed while the panel leaves go nowhere, as under `inert`, which would restyle all of it.
      if (dockWindow) {
        for (const view of [ownerWindow, dockWindow]) {
          const focused = view.document.activeElement;
          if (isElementOfAnyWindow(focused)) (focused as HTMLElement).blur();
        }
      }
    } else {
      // An opening panel fits its conversation at once and opens into focus before showFloatingBot resolves.
      fitRef.current = null;
      windowFocusedRef.current = true;
      composerHasKeysRef.current = true;
      reconcileHistoryOpacity({ syncFrame: false });
    }
    openSpringRef.current.target = open ? 1 : 0;
    kickSpringLoop();
    if (open) {
      const focusTimer = ownerWindow.setTimeout(() => {
        if (windowFocusedRef.current) editorRef.current?.focusAtEnd();
      }, 32);
      return () => ownerWindow.clearTimeout(focusTimer);
    }
    return undefined;
  }, [
    open,
    ownerWindow,
    dockWindow,
    clearUnfoldWait,
    kickSpringLoop,
    endGesture,
    setPointerInside,
    reconcileHistoryOpacity,
  ]);
  useAnimationsHeldWhileClosed(panelShown, panelRef);
  useAnimationsHeldWhileClosed(panelShown, dockPanelRef);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hides newly mounted feed at frame 0 when unfolding from composer-only and starts its spring once the window grows
  useLayoutEffect(() => {
    const wasComposerOnly = prevComposerOnlyRef.current;
    prevComposerOnlyRef.current = isComposerOnly;
    if (wasComposerOnly === isComposerOnly) return;
    clearUnfoldWait();
    if (isComposerOnly) {
      unfoldSpringRef.current.x = 0;
      unfoldSpringRef.current.v = 0;
      unfoldSpringRef.current.target = 0;
      fitRef.current = null;
      syncGlassFrameNow(openSpringRef.current.x);
      return;
    }
    const now = performance.now();
    // Hold the full pre-collapse box immediately when unfolding outside a drag (e.g. send or Expand).
    fitRef.current =
      gestureRef.current === null
        ? { height: null, contentHeight: null, active: true, changedAt: now, movedAt: now }
        : null;
    if (ownerWindow.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true) {
      unfoldSpringRef.current.x = 1;
      unfoldSpringRef.current.v = 0;
      unfoldSpringRef.current.target = 1;
      syncGlassFrameNow(openSpringRef.current.x);
      return;
    }
    unfoldSpringRef.current.x = 0;
    unfoldSpringRef.current.v = 0;
    unfoldSpringRef.current.target = 1;
    const waitForResize =
      desktopPanel && gestureRef.current === null && getFloatingBotHeadroom() < 0;
    waitingForUnfoldHeadroomRef.current = waitForResize;
    syncGlassFrameNow(openSpringRef.current.x);
    if (waitForResize) {
      unfoldWaitTimerRef.current = ownerWindow.setTimeout(() => {
        unfoldWaitTimerRef.current = null;
        if (!waitingForUnfoldHeadroomRef.current) return;
        waitingForUnfoldHeadroomRef.current = false;
        kickSpringLoop();
      }, UNFOLD_HEADROOM_FALLBACK_MS);
    } else {
      kickSpringLoop();
    }
  }, [
    isComposerOnly,
    desktopPanel,
    ownerWindow,
    clearUnfoldWait,
    syncGlassFrameNow,
    kickSpringLoop,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- begins the unfold spring as soon as the main process grows the window out of negative headroom
  useEffect(() => {
    if (!desktopPanel) return undefined;
    return subscribeFloatingBotHeadroom((headroom) => {
      if (waitingForUnfoldHeadroomRef.current && headroom >= 0) {
        clearUnfoldWait();
        kickSpringLoop();
      }
    });
  }, [desktopPanel, clearUnfoldWait, kickSpringLoop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the interruptible spring between the panel and its stash button, and hands the keys to the one that shows: the button or the composer
  useEffect(() => {
    stashSpringRef.current.target = stash === null ? 0 : 1;
    kickSpringLoop();
    if (stash !== null) {
      stashButtonRef.current?.focus({ focusVisible: false });
      return undefined;
    }
    const focusTimer = ownerWindow.setTimeout(() => {
      if (windowFocusedRef.current) editorRef.current?.focusAtEnd();
    }, 32);
    return () => ownerWindow.clearTimeout(focusTimer);
  }, [stash, ownerWindow, kickSpringLoop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the main process landing a thrown panel against a screen edge
  useEffect(() => {
    if (!desktopPanel) return undefined;
    return window.desktopBridge?.onFloatingBotStash?.((edges) => {
      // Under a press the panel stays whole: a drag then keeps it so, and a release shrinks it.
      if (gestureRef.current !== null || pointerSessionRef.current !== null) {
        landedStashRef.current = edges;
      } else {
        stashFloatingBot(edges);
      }
    });
  }, [desktopPanel]);

  const shellReady = shell !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the composer once a freshly bootstrapped bot thread mounts its textarea
  useEffect(() => {
    if (!open || !shellReady || !windowFocusedRef.current) return;
    editorRef.current?.focus();
  }, [open, shellReady]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets top-fade geometry state and inline HUD error when switching bot machines
  useEffect(() => {
    if (threadKey.length === 0) return;
    feedFadeRef.current = NO_FLOATING_BOT_FEED_FADE;
    clearHudError();
    scheduleGeometrySync();
  }, [threadKey, clearHudError, scheduleGeometrySync]);

  const measureDock = (column: HTMLDivElement | null) => {
    if (!column) return;
    return observeResize(column, () => {
      const space = dockSpaceRef.current;
      if (space) space.style.height = `${column.offsetHeight}px`;
      scheduleGeometrySync();
    });
  };

  const geometryTrigger = `${resizingToWidth ?? ""}:${expanded ? "1" : "0"}:${isComposerOnly ? "1" : "0"}:${workLayout.sidebarVisible ? workLayout.mode : "closed"}:${nativeGlassKind}:${active ? "1" : "0"}:${holdsWholeBox ? "1" : "0"}:${fitWaitsDone}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-measures multi-bubble glass rects when window height toggles or native glass attaches, and refits the native window when a run, a draft or a preview stops holding its height or a wait to follow the conversation ran out
  useEffect(() => {
    if (geometryTrigger.length > 0 && openSpringRef.current.x > 0) {
      scheduleGeometrySync();
    }
  }, [geometryTrigger, scheduleGeometrySync]);

  const syncWidth = useStableCallback((stack: HTMLElement) => {
    const padding = desktopPanel
      ? FLOATING_BOT_CONTENT_INSETS.left + FLOATING_BOT_CONTENT_INSETS.right
      : IN_PAGE_PADDING.x * 2;
    const next = Math.round(stack.clientWidth - padding);
    if (next <= 0) return;
    setPanelWidth((current) => (current === next ? current : next));
    settleFloatingBotWidth(desktopPanel ? next : null);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the window's content width so edge drags switch live between side-by-side and narrow overlay work panel
  useEffect(() => {
    const stack = stackRef.current;
    if (stack === null) return;
    syncWidth(stack);
    return observeResize(stack, () => syncWidth(stack));
  }, [syncWidth]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- in the page the panel has its new width at once, and on a small screen that is less than it asked for
  useLayoutEffect(() => {
    if (!desktopPanel && resizingToWidth !== null && stackRef.current) syncWidth(stackRef.current);
  }, [desktopPanel, resizingToWidth, syncWidth]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a window that never reaches the width it was asked for goes back to the width the page measures
  useEffect(() => {
    if (resizingToWidth === null) return;
    const timer = ownerWindow.setTimeout(
      () => settleFloatingBotWidth(null),
      RESIZE_SETTLE_FALLBACK_MS,
    );
    return () => ownerWindow.clearTimeout(timer);
  }, [ownerWindow, resizingToWidth]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels active rAF loops, timers, drag tracking, and hides the native panel cleanly on abrupt unmount
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        animationWindow.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (geometryRafIdRef.current !== null) {
        animationWindow.cancelAnimationFrame(geometryRafIdRef.current);
        geometryRafIdRef.current = null;
      }
      if (errorTimerRef.current !== null) {
        ownerWindow.clearTimeout(errorTimerRef.current);
        errorTimerRef.current = null;
      }
      if (fitTimerRef.current !== null) {
        ownerWindow.clearTimeout(fitTimerRef.current);
        fitTimerRef.current = null;
      }
      clearUnfoldWait();
      pointerSessionRef.current = null;
      endGesture();
      if (desktopPanel) {
        window.desktopBridge?.setFloatingBotFrame?.(
          emptyFloatingBotGlassFrame(
            ownerWindow.document.documentElement.classList.contains("dark"),
          ),
        );
        window.desktopBridge?.setFloatingBotMouseMode?.("history", "capture");
        void window.desktopBridge?.hideFloatingBot?.();
      }
    };
  }, [ownerWindow, animationWindow, desktopPanel, clearUnfoldWait, endGesture]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps native NSGlassEffectView appearance and bubble rects synced across theme changes and window resizes
  useEffect(() => {
    if (!desktopPanel) return;
    const stack = stackRef.current;
    const themeObserver = new MutationObserver(() => {
      if (openSpringRef.current.x > 0) scheduleGeometrySync();
    });
    themeObserver.observe(ownerWindow.document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme-id"],
    });
    const stopResize = stack ? observeResize(stack, scheduleGeometrySync) : null;
    // A window whose top edge moved also moves the box without resizing it, and puts a resting
    // pointer at other client coordinates than the last pointermove gave.
    const onWindowResize = () => {
      pointerRef.current = null;
      scheduleGeometrySync();
    };
    ownerWindow.addEventListener("resize", onWindowResize);
    const domObserver = stack
      ? new MutationObserver(() => {
          if (openSpringRef.current.x > 0) scheduleGeometrySync();
        })
      : null;
    if (domObserver && stack) {
      domObserver.observe(stack, { childList: true, subtree: true });
    }
    return () => {
      themeObserver.disconnect();
      domObserver?.disconnect();
      stopResize?.();
      ownerWindow.removeEventListener("resize", onWindowResize);
    };
  }, [desktopPanel, ownerWindow, scheduleGeometrySync]);

  /** The main window's keys for its queue: send the first message, edit the last. */
  const runQueueShortcut = useStableCallback((event: KeyboardEvent, target: Element | null) => {
    if (queueRef.current === null || event.isComposing || event.keyCode === 229) return false;
    const draftTarget = shownDraftTarget(threadRef);
    const draft = useComposerDraftStore.getState().getComposerDraft(draftTarget);
    const command = resolveShortcutCommand(
      event,
      appAtomRegistry.get(primaryServerKeybindingsAtom),
      {
        matchCommand: (candidate) =>
          candidate === "thread.steerQueuedMessage" || candidate === "thread.editQueuedMessage",
        context: {
          editableFocus: isEditableFocused(target),
          composerFocus:
            target?.closest(`${FLOATING_BOT_DOCK_SELECTOR} [contenteditable='true']`) != null,
          composerEmpty: composerShortcutEmpty({
            editingQueuedMessage: draftTarget !== threadRef,
            pendingQuestion: false,
            hasNonPromptContent: composerDraftHasNonPromptContent(draft),
            preparingImages: countPreparingComposerImages(composerTargetKey(draftTarget)) > 0,
            pendingDraftWork: false,
            dictating: false,
            prompt: draft?.prompt ?? "",
          }),
        },
      },
    );
    if (command === "thread.steerQueuedMessage") {
      return !popupOpen() && queueRef.current.steerNext(event.repeat);
    }
    if (command !== "thread.editQueuedMessage" || popupOpen()) return false;
    const caret = editorRef.current?.readSelectionRange();
    return caret?.start === 0 && caret.end === 0 && queueRef.current.editLatest(event.repeat);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handles bot.toggle, Cmd/Ctrl+W close, Esc, Cmd+ArrowUp height toggle, focus sync, and popup click-through
  useEffect(() => {
    if (!shown) return;
    const doc = ownerWindow.document;
    const isBotToggleEvent = (event: KeyboardEvent): boolean => {
      const isModifiedDeadKey =
        !event.isComposing &&
        event.key === "Dead" &&
        (event.altKey || event.metaKey || event.ctrlKey);
      if (event.repeat || event.isComposing || (event.keyCode === 229 && !isModifiedDeadKey)) {
        return false;
      }
      const resolved = resolveShortcutCommand(
        event,
        appAtomRegistry.get(primaryServerKeybindingsAtom),
        {
          matchCommand: (candidate) => candidate === "bot.toggle",
        },
      );
      return resolved === "bot.toggle";
    };

    const onCaptureKeyDown = (event: KeyboardEvent) => {
      if (
        desktopPanel &&
        isFloatingBotCloseShortcut(event, ownerWindow.navigator?.platform ?? navigator.platform)
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && useFloatingBotStore.getState().open) closeFloatingBot();
        return;
      }

      if (!useFloatingBotStore.getState().open) return;
      const targetEl = isElementOfAnyWindow(event.target) ? event.target : null;
      const insideStack = targetEl !== null && stackRef.current?.contains(targetEl) === true;
      if (!desktopPanel && !insideStack) return;

      if (isBotToggleEvent(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (useFloatingBotStore.getState().stash !== null) openFromStash();
        else closeFloatingBot();
        return;
      }

      if (runQueueShortcut(event, targetEl)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (
        !event.repeat &&
        !event.isComposing &&
        event.keyCode !== 229 &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        (event.key === "ArrowUp" || event.key === "ArrowDown") &&
        !isNonEmptyEditableElement(targetEl)
      ) {
        event.preventDefault();
        setFloatingBotExpanded(event.key === "ArrowUp");
      }
    };

    const onBubbleKeyDown = (event: KeyboardEvent) => {
      if (!useFloatingBotStore.getState().open) return;
      if (event.repeat || event.isComposing || event.keyCode === 229) return;
      const targetEl = isElementOfAnyWindow(event.target) ? event.target : null;
      const insideStack = targetEl !== null && stackRef.current?.contains(targetEl) === true;
      if (!desktopPanel && !insideStack) return;

      if (event.key === "Escape") {
        if (popupOpen() || event.defaultPrevented) return;
        event.preventDefault();
        if (narrowWorkOverlayRef.current) {
          setFloatingBotWorkOpen(false);
          return;
        }
        closeFloatingBot();
      }
    };

    const clearStaleGesture = () => {
      pointerSessionRef.current = null;
      pointerPressedRef.current = false;
      endGesture();
    };

    const currentInteractiveBox = (): FloatingBotInteractiveRect | null => {
      const cached = lastGlassFrameRef.current?.interactiveRect ?? null;
      if (cached !== null) return cached;
      const rect = boxRef.current?.getBoundingClientRect();
      return rect === undefined
        ? null
        : { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    };

    let pointerOnDock = false;
    let dockMouseMode: "capture" | "margin" = "margin";
    const setDockMouse = (mode: "capture" | "margin") => {
      if (!dock || dockMouseMode === mode) return;
      dockMouseMode = mode;
      window.desktopBridge?.setFloatingBotMouseMode?.("dock", mode);
    };
    const dockPopupOpen = () =>
      dock !== undefined && dock.popups.childElementCount > 0 && hasOpenPopup(dock.window.document);
    const onPointerMove = (event: PointerEvent) => {
      if (!desktopPanel || !useFloatingBotStore.getState().open) return;
      if (dockWindow) {
        const fromDock =
          event.view === dockWindow || event.target === dockWindow.document.documentElement;
        if (event.buttons === 0) {
          const wasOnDock = pointerOnDock;
          const target = dockWindow.document.elementFromPoint(event.clientX, event.clientY);
          pointerOnDock = target?.closest(FLOATING_BOT_DOCK_SELECTOR) != null || dockPopupOpen();
          // Beside the dock another app may cover a conversation left behind, which then hears
          // neither a move nor a leave.
          if (wasOnDock && !pointerOnDock && historyBehindRef.current) {
            pointerRef.current = null;
            setPointerInside(false);
          }
        }
        // Electron forwards moves across the transparent dock even over a different app.
        if (fromDock && !pointerOnDock) return;
      }
      pointerRef.current = { x: event.clientX, y: event.clientY, buttons: event.buttons };
      if (event.buttons === 0) clearStaleGesture();
      const held = gestureRef.current !== null || pointerSessionRef.current !== null;
      const inside = isClientPointInsideBox(
        event.clientX,
        event.clientY,
        currentInteractiveBox(),
        CLICK_THROUGH_APPROACH_PAD_PX,
      );
      setPointerInside(held || inside);
      reconcileHistoryOpacity();
      // Settled on hover only: a press keeps the cursor it started with until the move begins.
      if (!held && event.buttons === 0) {
        stackRef.current?.toggleAttribute(
          "data-press-moves",
          isElementOfAnyWindow(event.target) &&
            pressMovesPanelAt(event.target, event.clientX, event.clientY),
        );
      }
      if (held || event.buttons !== 0 || popupOpen() || isLayoutSpringActive()) {
        setHistoryMouse("capture");
        return;
      }
      if (lastGlassFrameRef.current === null) return;
      setHistoryMouse(inside ? "capture" : "margin");
    };

    const onWindowPointerDown = () => {
      if (!desktopPanel || !useFloatingBotStore.getState().open) return;
      pointerPressedRef.current = true;
      reconcileHistoryOpacity();
    };
    const onWindowPointerUp = (event: PointerEvent) => {
      if (!desktopPanel) return;
      if (pointerRef.current !== null) {
        pointerRef.current = { ...pointerRef.current, buttons: event.buttons };
      }
      clearStaleGesture();
      reconcileHistoryOpacity();
    };
    const onPointerLeave = (event: PointerEvent) => {
      if (event.target === dockWindow?.document.documentElement) {
        if (!pointerOnDock) return;
        if (event.buttons === 0 && !dockPopupOpen()) pointerOnDock = false;
      } else if (pointerOnDock) return;
      mouseModeRef.current = null;
      pointerRef.current = null;
      if (
        event.buttons === 0 &&
        gestureRef.current === null &&
        pointerSessionRef.current === null
      ) {
        pointerPressedRef.current = false;
      }
      setPointerInside(false);
      reconcileHistoryOpacity();
    };
    const onWindowFocus = (event: FocusEvent) => {
      if (performance.now() - focusLostAtRef.current > KEYS_PASS_MS) {
        focusGainedAtRef.current = performance.now();
        pressedSinceFocusRef.current = false;
      }
      if (event.currentTarget === dockWindow) composerHasKeysRef.current = true;
      windowFocusedRef.current = true;
      reconcileHistoryOpacity();
      if (!desktopPanel || !useFloatingBotStore.getState().open) return;
      if (dockWindow && event.currentTarget !== dockWindow) return;
      const focusedDocument = dockWindow?.document ?? doc;
      const active = focusedDocument.activeElement;
      if (
        active === null ||
        active === focusedDocument.body ||
        active === focusedDocument.documentElement
      ) {
        editorRef.current?.focus();
      }
    };
    const onWindowBlur = () => {
      focusLostAtRef.current = performance.now();
      windowFocusedRef.current = false;
      // A press on the box blurs the dock's window, so a held press outlives the blur. Its pointer
      // capture ends it.
      if (gestureRef.current === null) pointerPressedRef.current = false;
      reconcileHistoryOpacity();
    };

    const popupObserver = desktopPanel
      ? new MutationObserver(() => {
          if (!useFloatingBotStore.getState().open) return;
          const dockPopup = dockPopupOpen();
          setDockMouse(dockPopup ? "capture" : "margin");
          pointerOnDock =
            dockPopup ||
            dockWindow?.document.querySelector(`${FLOATING_BOT_DOCK_SELECTOR}:hover`) != null;
          scheduleGeometrySync();
          reconcileHistoryOpacity();
          if (popupOpen()) {
            setHistoryMouse("capture");
          }
        })
      : null;
    const options = { childList: true, subtree: true, attributes: true };
    popupObserver?.observe(popupContainer, options);
    if (dock) popupObserver?.observe(dock.popups, options);
    reconcileHistoryOpacity();
    const windows = dockWindow ? [ownerWindow, dockWindow] : [ownerWindow];
    for (const view of windows) {
      view.addEventListener("keydown", onCaptureKeyDown, true);
      view.addEventListener("keydown", onBubbleKeyDown);
      view.addEventListener("focus", onWindowFocus);
      view.addEventListener("blur", onWindowBlur);
      if (desktopPanel) {
        view.addEventListener("pointerdown", onWindowPointerDown, true);
        view.addEventListener("pointermove", onPointerMove);
        view.addEventListener("pointerup", onWindowPointerUp);
        view.addEventListener("pointercancel", onWindowPointerUp);
        view.document.documentElement.addEventListener("pointerenter", onPointerMove);
        view.document.documentElement.addEventListener("pointerleave", onPointerLeave);
      }
    }
    return () => {
      popupObserver?.disconnect();
      setDockMouse("margin");
      for (const view of windows) {
        view.removeEventListener("keydown", onCaptureKeyDown, true);
        view.removeEventListener("keydown", onBubbleKeyDown);
        view.removeEventListener("focus", onWindowFocus);
        view.removeEventListener("blur", onWindowBlur);
        if (desktopPanel) {
          view.removeEventListener("pointerdown", onWindowPointerDown, true);
          view.removeEventListener("pointermove", onPointerMove);
          view.removeEventListener("pointerup", onWindowPointerUp);
          view.removeEventListener("pointercancel", onWindowPointerUp);
          view.document.documentElement.removeEventListener("pointerenter", onPointerMove);
          view.document.documentElement.removeEventListener("pointerleave", onPointerLeave);
        }
      }
    };
  }, [
    shown,
    ownerWindow,
    dockWindow,
    dock,
    popupContainer,
    popupOpen,
    setHistoryMouse,
    desktopPanel,
    endGesture,
    openFromStash,
    isLayoutSpringActive,
    setPointerInside,
    pressMovesPanelAt,
    scheduleGeometrySync,
    reconcileHistoryOpacity,
    runQueueShortcut,
  ]);

  // A menu opened from the dock is its child in React, so its events arrive here, but it is not
  // inside the dock's element. Capturing the pointer for it would swallow the click on its item.
  const isDockSurface = (
    event: ReactPointerEvent<HTMLDivElement> | ReactMouseEvent<HTMLDivElement>,
  ) => {
    const targetEl = isElementOfAnyWindow(event.target) ? event.target : null;
    return (
      targetEl !== null &&
      event.currentTarget.contains(targetEl) &&
      targetEl.closest(DOCK_CONTROL_SELECTOR) === null
    );
  };

  // The air inside the box moves the panel like a dock's bare surface, and so does a message for
  // the press that brings the panel into focus. Controls keep their clicks, a focused panel's
  // messages their selection, and the feed its scrollbar, which lies outside the box.
  const pressMovesPanel = (event: ReactPointerEvent<HTMLDivElement>) =>
    isElementOfAnyWindow(event.target) &&
    event.currentTarget.contains(event.target) &&
    pressMovesPanelAt(event.target, event.clientX, event.clientY);

  const startPanelDrag = (event: ReactPointerEvent<HTMLDivElement>, onStashButton = false) => {
    event.preventDefault();
    if (desktopPanel && mouseModeRef.current !== "capture") {
      setHistoryMouse("capture");
    }
    pointerSessionRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      onStashButton,
      dragging: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleDockPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button === 0 && isDockSurface(event)) startPanelDrag(event);
  };

  const handleStackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // The capture stays on the stack, which outlives the button as the panel grows back.
    if (isElementOfAnyWindow(event.target) && stashButtonRef.current?.contains(event.target)) {
      if (event.button === 0) startPanelDrag(event, true);
      return;
    }
    const moves = pressMovesPanel(event);
    pressedSinceFocusRef.current = true;
    if (!moves && !event.isDefaultPrevented()) composerHasKeysRef.current = false;
    // A hand set before the focus can still show over the text this press selects.
    if (!moves) stackRef.current?.removeAttribute("data-press-moves");
    if (event.button !== 0 || !moves) return;
    startPanelDrag(event);
    // The cancelled press keeps the composer's focus, so it would also keep a bubble's selection.
    const selection = ownerWindow.getSelection();
    const focused = ownerWindow.document.activeElement;
    if (
      selection !== null &&
      !selection.isCollapsed &&
      focused?.matches("textarea, input, [contenteditable='true']") !== true
    ) {
      selection.removeAllRanges();
    }
  };

  const handlePanelDragMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = pointerSessionRef.current;
    if (session === null || session.pointerId !== event.pointerId || session.dragging) return;
    if (!desktopPanel) return;
    const distance = Math.hypot(event.clientX - session.startX, event.clientY - session.startY);
    if (distance < DRAG_THRESHOLD_PX) return;
    session.dragging = true;
    landedStashRef.current = null;
    gestureRef.current = "move";
    stackRef.current?.setAttribute("data-moving", "");
    window.desktopBridge?.setFloatingBotGesture?.("move");
    unstashFloatingBot();
  };

  const finishPanelDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = pointerSessionRef.current;
    if (session === null || session.pointerId !== event.pointerId) return;
    pointerSessionRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    endGesture();
  };

  const handleStackPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = pointerSessionRef.current;
    finishPanelDrag(event);
    if (session?.pointerId === event.pointerId && session.onStashButton && !session.dragging) {
      unstashFloatingBot();
    }
    if (session?.pointerId === event.pointerId && composerHasKeysRef.current) giveDockKeys();
  };

  const handleResizePointerDown =
    (edge: FloatingBotResizeEdge) => (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      resizeStartSizeRef.current = readFloatingBotContentSize();
      gestureRef.current = edge;
      window.desktopBridge?.setFloatingBotGesture?.(edge);
      event.currentTarget.setPointerCapture(event.pointerId);
    };

  const finishResizePointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (gestureRef.current === null || gestureRef.current === "move") return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    endGesture();
    if (composerHasKeysRef.current) giveDockKeys();
  };

  const handleDockDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!isDockSurface(event)) return;
    const state = useFloatingBotStore.getState();
    setFloatingBotExpanded(isComposerOnly || !state.expanded);
  };
  const dockDragHandlers: FloatingBotDockDragHandlers = {
    onPointerDown: handleDockPointerDown,
    onPointerMove: handlePanelDragMove,
    onPointerUp: finishPanelDrag,
    onPointerCancel: finishPanelDrag,
    onLostPointerCapture: finishPanelDrag,
    onDoubleClick: handleDockDoubleClick,
  };

  const openInMainApp = () => {
    closeFloatingBot();
    void window.desktopBridge?.revealWindow();
    openBotPane(router);
  };

  const toggleExpanded = () => {
    const state = useFloatingBotStore.getState();
    setFloatingBotExpanded(isComposerOnly || !state.expanded);
  };

  // The panel is small, so a preview fills the panel; closing it hands the keys back to the dock.
  const closePreview = useStableCallback(() => {
    setExpandedImage(null);
    setOpenedFile(null);
    giveDockKeys();
    ownerWindow.setTimeout(() => editorRef.current?.focus(), 0);
  });

  const focusComposerAtEnd = useStableCallback(() => {
    giveDockKeys();
    ownerWindow.setTimeout(() => editorRef.current?.focusAtEnd(), 0);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window listener for the desktop snapshot event that focuses the composer
  useEffect(
    () => subscribeSnapShotComposerFocus(ownerWindow, focusComposerAtEnd),
    [ownerWindow, focusComposerAtEnd],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the blob previews of the messages sent from this panel when it goes away
  useEffect(
    () => () => {
      for (const url of committedPreviewUrls.current) URL.revokeObjectURL(url);
      committedPreviewUrls.current = [];
    },
    [],
  );

  const pruneOptimisticMessages = useStableCallback((messageIds: ReadonlyArray<string>) => {
    const committed = floatingBotOutbox.acknowledge(registry, threadKey, new Set(messageIds));
    for (const message of committed) {
      for (const attachment of message.attachments) {
        if ("previewUrl" in attachment && attachment.previewUrl?.startsWith("blob:")) {
          committedPreviewUrls.current.push(attachment.previewUrl);
        }
      }
    }
  });

  const menu = (
    <FloatingBotMenu
      threadRef={threadRef}
      environmentId={target.environmentId}
      status={status}
      expanded={!isComposerOnly && expanded}
      onToggleExpanded={toggleExpanded}
      onOpenMain={openInMainApp}
    />
  );
  const workToggle = (
    <FloatingBotWorkToggleButton
      threadRef={threadRef}
      open={workLayout.sidebarVisible}
      onToggle={toggleFloatingBotWork}
    />
  );
  const closeButton = <FloatingBotCloseButton onClose={closeFloatingBot} />;
  const dockBar = (
    <FloatingBotDockBar
      draggable={desktopPanel}
      dragHandlers={dockDragHandlers}
      menu={menu}
      workToggle={workToggle}
      closeButton={closeButton}
    />
  );
  const composer = (
    <FloatingBotComposer
      key={threadKey}
      threadRef={threadRef}
      status={status}
      editorRef={editorRef}
      draggable={desktopPanel}
      dragHandlers={dockDragHandlers}
      suggestionsHidden={!open || stash !== null || workLayout.narrowOverlay}
      {...(desktopPanel
        ? { suggestionsTop: FLOATING_BOT_CONTENT_INSETS.top + DRAG_BAR_HEIGHT_PX + 6 }
        : {})}
      menu={menu}
      workToggle={workToggle}
      closeButton={closeButton}
      onExpandImage={setExpandedImage}
      onOpenFile={setOpenedFile}
      onError={showHudError}
      onGeometryChange={scheduleGeometrySync}
    />
  );
  const dockSpace = <div ref={dockSpaceRef} aria-hidden className="shrink-0" />;
  const handleJumpToMessage = useStableCallback((itemId: string) => {
    setJump({ itemId });
    if (narrowWorkOverlayRef.current) setFloatingBotWorkOpen(false);
  });
  const handleJumped = useStableCallback((drawn: boolean) => {
    setJump(null);
    if (!drawn) showHudError(gt`The original message shows only when every step is shown.`);
  });
  const handleReply = useStableCallback((reply: ResponseContextRecord) => {
    useComposerDraftStore.getState().setReplyTo(shownDraftTarget(threadRef), reply);
    focusComposerAtEnd();
  });
  const replyNavigation = {
    jump: (item: OrchestrationV2TurnItem) => {
      setFloatingBotComposerOnly(false);
      handleJumpToMessage(botBubbleId(item));
    },
    fail: showHudError,
  };
  const besideDockWidth = sidebarBesideChat ? sidebarWidth + FLOATING_BOT_SIDEBAR_GAP : 0;
  const sidebarTopOffset = desktopPanel ? DRAG_BAR_HEIGHT_PX + 6 : 0;

  const previews = (
    <>
      {expandedImage !== null ? (
        <ExpandedImageDialog
          key={expandedImageKey(expandedImage)}
          preview={expandedImage}
          onClose={closePreview}
        />
      ) : null}
      {openedFile !== null ? (
        <AttachmentFilePreviewDialog
          key={openedFile.id}
          name={openedFile.name}
          mimeType={openedFile.mimeType}
          sizeBytes={openedFile.sizeBytes}
          asset={{ environmentId: target.environmentId, attachmentId: openedFile.id }}
          onClose={closePreview}
        />
      ) : null}
    </>
  );
  const panel = (
    <div
      className={cn(
        "relative select-none",
        desktopPanel
          ? "absolute inset-0 overflow-hidden bg-transparent"
          : "pointer-events-none h-full w-full",
      )}
      style={botBubbleThemeStyle}
      inert={(!desktopPanel && !open) || undefined}
    >
      <div
        ref={stackRef}
        role="dialog"
        aria-label={gt`Floating bot`}
        data-slot="floating-bot-air-stack"
        data-floating-bot-surface=""
        data-expanded={expanded ? "true" : "false"}
        data-composer-only={isComposerOnly ? "true" : "false"}
        data-native-glass={nativeGlassKind}
        onPointerDown={handleStackPointerDown}
        onPointerMove={handlePanelDragMove}
        onPointerUp={handleStackPointerUp}
        onPointerCancel={finishPanelDrag}
        onLostPointerCapture={finishPanelDrag}
        className={cn(
          "relative isolate flex h-full w-full flex-col gap-1.5 text-foreground outline-none will-change-[transform,opacity]",
          !desktopPanel && "px-3 py-1.5",
        )}
        style={desktopPanel ? { padding: PANEL_PADDING } : undefined}
      >
        {desktopPanel ? (
          <div
            ref={boxRef}
            aria-hidden
            className="pointer-events-none absolute"
            style={{ inset: SHOWN_BOX_INSET }}
          >
            {buttonStash === null ? (
              <>
                <div className="floating-bot-box-outline" />
                {RESIZE_HANDLES.map(({ edge, className }) => (
                  <div
                    key={className}
                    data-floating-bot-resize={edge}
                    onPointerDown={handleResizePointerDown(edge)}
                    onPointerUp={finishResizePointer}
                    onPointerCancel={finishResizePointer}
                    onLostPointerCapture={finishResizePointer}
                    className={cn("pointer-events-auto absolute z-10", className)}
                  />
                ))}
              </>
            ) : null}
          </div>
        ) : null}
        {desktopPanel && buttonStash === null ? (
          // Its surface is the box's air, so the stack's press handler moves the panel from it.
          <div
            data-slot="floating-bot-drag-bar"
            className="floating-bot-glass-island floating-bot-drag-bar absolute z-5 flex items-center rounded-full px-2.5"
            style={{
              top: SHOWN_BOX_TOP,
              left: FLOATING_BOT_CONTENT_INSETS.left,
              right: FLOATING_BOT_CONTENT_INSETS.right,
              height: DRAG_BAR_HEIGHT_PX,
            }}
          >
            <FloatingBotCloseButton onClose={closeFloatingBot} tooltipSide="bottom" />
            <span
              aria-hidden
              className="absolute left-1/2 h-1 w-8 -translate-x-1/2 rounded-full bg-muted-foreground/35"
            />
          </div>
        ) : null}
        {buttonStash !== null ? (
          <div className="pointer-events-none absolute" style={{ inset: PANEL_PADDING }}>
            <FloatingBotStashButton
              stash={buttonStash}
              status={status}
              leaving={stash === null}
              buttonRef={stashButtonRef}
              onOpen={openFromStash}
            />
          </div>
        ) : null}
        <div
          ref={panelRef}
          inert={stash !== null || undefined}
          data-work-layout={workLayout.sidebarVisible ? workLayout.mode : "closed"}
          className={cn(
            "relative flex min-h-0 flex-1 flex-row",
            !panelShown && "[content-visibility:hidden]",
          )}
          style={{
            columnGap: FLOATING_BOT_SIDEBAR_GAP,
            // Laid out for the width the window is on its way to; the window clips the rest.
            ...(resizingToWidth !== null ? { width: resizingToWidth } : {}),
            ...(buttonStash !== null
              ? {
                  transformOrigin: `${stashButtonCenter(buttonStash).x} ${stashButtonCenter(buttonStash).y}`,
                }
              : {}),
          }}
        >
          <div
            data-slot="floating-bot-chat-column"
            data-floating-glass-suppressed={workLayout.narrowOverlay ? "" : undefined}
            aria-hidden={workLayout.narrowOverlay || undefined}
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col gap-1.5",
              workLayout.narrowOverlay && cn("absolute inset-0", CLOSED_PANEL_CLASS_NAME),
            )}
          >
            {poppedOut ? (
              <>
                <div
                  data-floating-bot-history=""
                  data-floating-glass-rect="bubble"
                  data-floating-glass-radius="16"
                  className="floating-bot-glass-island pointer-events-auto flex flex-1 items-center justify-center rounded-2xl p-3"
                >
                  <PoppedOutThreadState threadRef={threadRef} />
                </div>
                {dock ? dockSpace : dockBar}
              </>
            ) : shell === null ? (
              <>
                <FloatingBotBootstrapState target={target} threadRef={threadRef} open={open} />
                {dock ? dockSpace : dockBar}
              </>
            ) : (
              <FloatingBotFeed
                key={`feed:${threadKey}`}
                threadRef={threadRef}
                open={open && panelShown}
                desktopPanel={desktopPanel}
                keepPlace
                feedVisible={!isComposerOnly}
                feedRevealRef={feedRevealRef}
                optimisticMessages={optimisticMessages}
                working={status === "working" || status === "preparing"}
                onPruneOptimisticMessages={pruneOptimisticMessages}
                onExpandImage={setExpandedImage}
                onOpenFile={setOpenedFile}
                fadeRef={feedFadeRef}
                onGeometryChange={scheduleGeometrySync}
                onGeometryFrame={syncGeometryNow}
                startInset={desktopPanel ? DRAG_BAR_HEIGHT_PX : 0}
                jump={jump}
                onJumped={handleJumped}
                onReply={handleReply}
                tail={
                  <FloatingBotQueuedMessages
                    threadRef={threadRef}
                    keybindings={keybindings}
                    queueRef={queueRef}
                    onExpandImage={setExpandedImage}
                    onFocusComposer={focusComposerAtEnd}
                    onError={showHudError}
                  />
                }
                dock={
                  <>
                    {hudError !== null ? (
                      <div
                        role="alert"
                        data-slot="floating-bot-error"
                        data-floating-glass-rect="pending"
                        data-floating-glass-radius="12"
                        className="floating-bot-glass-island floating-bot-bubble-error pointer-events-auto flex shrink-0 items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-2xs"
                      >
                        <AlertCircleIcon aria-hidden className="size-3.5 shrink-0" />
                        <span className="min-w-0 flex-1 wrap-anywhere whitespace-pre-line">
                          {hudError}
                        </span>
                        <button
                          type="button"
                          aria-label={gt`Dismiss error`}
                          onClick={clearHudError}
                          className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-md opacity-75 hover:bg-foreground/10 hover:opacity-100"
                        >
                          <XIcon className="size-3" />
                        </button>
                      </div>
                    ) : null}
                    {isComposerOnly ? null : (
                      <FloatingBotPendingRequests threadRef={threadRef} onError={showHudError} />
                    )}
                    {dock ? dockSpace : composer}
                  </>
                }
              />
            )}
          </div>
          <div
            ref={sidebarRef}
            data-slot="floating-bot-work-column"
            {...{ [WIDE_BREAKPOINTS_ATTRIBUTE]: "" }}
            aria-hidden={!workLayout.sidebarVisible || undefined}
            className={cn(
              "flex min-h-0 flex-col",
              workLayout.narrowOverlay
                ? "min-w-0 flex-1"
                : sidebarBesideChat
                  ? cn("shrink-0", sidebarOutsideWindow && CLOSED_PANEL_CLASS_NAME)
                  : cn("absolute inset-y-0 left-0", CLOSED_PANEL_CLASS_NAME),
            )}
            style={{
              ...(workLayout.narrowOverlay ? {} : { width: sidebarWidth }),
              ...(sidebarTopOffset > 0 ? { paddingTop: sidebarTopOffset } : {}),
            }}
          >
            {sidebarBuilt ? (
              <FloatingBotWorkSidebar
                target={target}
                open={panelShown && workLayout.sidebarVisible}
                layoutMode={workLayout.mode}
                onCloseSidebar={() => setFloatingBotWorkOpen(false)}
                onOpenMain={openInMainApp}
                onCloseBot={closeFloatingBot}
                onJumpToMessage={handleJumpToMessage}
                onFocusComposer={focusComposerAtEnd}
                onError={showHudError}
              />
            ) : null}
          </div>
        </div>
      </div>
      {desktopPanel ? <FloatingBotClosingGuard closing={!open} /> : null}
      {dock
        ? createPortal(
            <OwnerWindowContext value={dock.window}>
              <PortalContainerContext value={dock.popups}>
                <ConfirmDialogHost />
                <SharedTooltipProvider>
                  <div
                    ref={dockStackRef}
                    data-floating-bot-surface=""
                    data-native-glass={nativeGlassKind}
                    className="pointer-events-none absolute inset-0 select-none text-foreground will-change-[transform,opacity]"
                    style={botBubbleThemeStyle}
                  >
                    <div
                      ref={dockPanelRef}
                      className={cn("absolute", !panelShown && "[content-visibility:hidden]")}
                      style={{ inset: PANEL_PADDING }}
                      inert={stash !== null || workLayout.narrowOverlay || undefined}
                    >
                      <div
                        ref={measureDock}
                        className={cn(
                          "@container/bot-chat absolute bottom-0 left-0 flex flex-col",
                          workLayout.narrowOverlay && "invisible",
                        )}
                        style={{
                          maxHeight: `calc(100% - ${DRAG_BAR_HEIGHT_PX}px)`,
                          ...(resizingToWidth !== null
                            ? { width: resizingToWidth - besideDockWidth }
                            : { right: besideDockWidth }),
                        }}
                      >
                        {poppedOut || !shellReady ? dockBar : composer}
                      </div>
                    </div>
                  </div>
                  <FloatingBotClosingGuard closing={!open} />
                  {previews}
                </SharedTooltipProvider>
              </PortalContainerContext>
            </OwnerWindowContext>,
            dock.root,
          )
        : previews}
    </div>
  );
  return <BotReplyNavigationContext value={replyNavigation}>{panel}</BotReplyNavigationContext>;
}

/** Takes the presses on a panel that is leaving. `inert` would restyle all of the panel. */
function FloatingBotClosingGuard({ closing }: { readonly closing: boolean }) {
  return <div className={cn("absolute inset-0 z-50", !closing && "pointer-events-none")} />;
}

/** A thrown panel's button at the screen edge; a click or a drag brings the whole panel back. */
function FloatingBotStashButton({
  stash,
  status,
  leaving,
  buttonRef,
  onOpen,
}: {
  readonly stash: FloatingBotStash;
  readonly status: ThreadListStatus | null;
  readonly leaving: boolean;
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const center = stashButtonCenter(stash);
  const presentation =
    status === null
      ? null
      : resolveThreadStatusPresentation(gt, { status, goal: false, woke: false, unread: false });
  const label = [gt`Open floating bot`, presentation?.label].filter(Boolean).join(", ");
  return (
    <SharedTooltipTrigger
      label={label}
      side={
        stash.x === "right"
          ? "left"
          : stash.x === "left"
            ? "right"
            : stash.y === "top"
              ? "bottom"
              : "top"
      }
      render={
        <button
          ref={buttonRef}
          type="button"
          aria-label={label}
          inert={leaving || undefined}
          data-floating-glass-rect="pending"
          data-floating-glass-radius={STASH_BUTTON_SIZE_PX / 2}
          onClick={onOpen}
          className="floating-bot-glass-island pointer-events-auto absolute flex cursor-pointer items-center justify-center rounded-full"
          style={{
            left: `calc(${center.x} - ${STASH_BUTTON_SIZE_PX / 2}px)`,
            top: `calc(${center.y} - ${STASH_BUTTON_SIZE_PX / 2}px)`,
            width: STASH_BUTTON_SIZE_PX,
            height: STASH_BUTTON_SIZE_PX,
          }}
        />
      }
    >
      <BotIcon aria-hidden className="size-4.5" />
      {presentation === null ? (
        <span
          aria-hidden
          className={cn(
            "absolute top-2 right-2 size-1.5 rounded-full",
            resolveStatusDotClass(status),
          )}
        />
      ) : (
        <TopStatusIcon
          icon={presentation.icon}
          className={cn("absolute top-1.25 right-1.25 size-2.5", presentation.className)}
        />
      )}
    </SharedTooltipTrigger>
  );
}

function FloatingBotBootstrapState({
  target,
  threadRef,
  open,
}: {
  readonly target: BotTarget;
  readonly threadRef: ScopedThreadRef;
  readonly open: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const threadKey = scopedThreadKey(threadRef);
  const failure = useBotPaneStore((state) =>
    state.creation?.threadKey === threadKey ? state.creation.failure : null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ensures the bot thread exists on its machine the first time the floating bot opens
  useEffect(() => {
    if (open) createBotThread(target);
  }, [target, open]);

  return (
    <div
      data-floating-bot-history=""
      data-floating-glass-rect="bubble"
      data-floating-glass-radius="16"
      className="floating-bot-glass-island pointer-events-auto mt-auto rounded-2xl p-3"
    >
      {failure === null ? (
        <div className="flex items-center justify-center py-4">
          <Spinner size="sm" tone="muted" />
        </div>
      ) : (
        <Empty size="compact">
          <EmptyHeader>
            <EmptyTitle>
              <T>Could not start the bot</T>
            </EmptyTitle>
            <EmptyDescription>
              {failure.kind === "no-model" ? (
                <T>This machine has no model to run it. Set up a provider in Settings.</T>
              ) : (
                (thrownErrorMessage(failure.error, messages) ?? gt`An error occurred.`)
              )}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex-row justify-center">
            <Button size="xs" onClick={() => createBotThread(target)}>
              <T>Try again</T>
            </Button>
          </EmptyContent>
        </Empty>
      )}
    </div>
  );
}
