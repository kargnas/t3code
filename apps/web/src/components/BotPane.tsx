import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { BotTarget } from "@t3tools/client-runtime/state/bot";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { RouterContextProvider, useNavigate, useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  FolderCogIcon,
  MessagesSquareIcon,
  PictureInPicture2Icon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import {
  startTransition,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { flushSync } from "react-dom";

import {
  closeBotPane,
  createBotRouter,
  createBotThread,
  type BotThreadCreationFailure,
  isBotPaneOpen,
  setChatInFront,
  setPageUnderBotPane,
  useBotPaneStore,
} from "../botPane";
import { ComposerHandleContext } from "../composerHandleContext";
import { isElectron } from "../env";
import { openFloatingBot } from "../floatingBotStore";
import { CLOSED_PANEL_CLASS_NAME, useAnimationsHeldWhileClosed } from "../hooks/usePrebuiltPanel";
import { updateClientSettings, useClientSettings } from "../hooks/useSettings";
import { SideThreadPanelContext } from "../hooks/useSideThreadTrigger";
import { useStableCallback } from "../hooks/useStableCallback";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { shortcutLabelForCommand } from "../keybindings";
import { afterPaint } from "../lib/afterPaint";
import type { SideChatParentPanel } from "../lib/sideChatPane";
import { cn } from "../lib/utils";
import { requestWorkspaceFocus } from "../lib/workspaceFocus";
import { useRemoteOpenState } from "../remoteOpen";
import { botTargetAtom, botWorkspaceRootAtom } from "../state/bot";
import { useQuietThreadShell, useQuietThreadShellSelector } from "../state/entities";
import {
  useEnvironmentIdentities,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { hostEnvironmentIdAtom } from "../state/primaryEnvironment";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../state/server";
import { useThreadPopout } from "../threadPopoutStore";
import { buildThreadRouteParams } from "../threadRoutes";
import { BotPaneReveal } from "./BotPaneReveal";
import { BotWorkSidebar, BotWorkSidebarRail } from "./BotWorkSidebar";
import { BotMachineMenuItems } from "./botWork/BotMachineMenuItems";
import { BotSyncControl } from "./botWork/BotSyncControl";
import { BotTokenStrip } from "./botWork/BotTokenStrip";
import ChatView from "./ChatView";
import { CompletionMuteIndicator } from "./CompletionMuteIndicator";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { PoppedOutThreadState } from "./ThreadPopoutHost";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import { OpenInPicker } from "./chat/OpenInPicker";
import { shouldShowOpenInPicker } from "./chat/OpenInPicker.logic";
import { BackgroundThreadContext, HiddenThreadContext } from "./chat/backgroundThread";
import { ESCAPE_LAYER_SELECTOR } from "./chat/composerFocusRedirect";
import { ComposerFooterActionsContext } from "./chat/composerFooterActions";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu";
import { PortalContainerContext } from "./ui/portal-container";
import { SharedTooltipTrigger, useReleaseSharedTooltipWithin } from "./ui/shared-tooltip";
import { useSidebar } from "./ui/sidebar";
import { Spinner } from "./ui/spinner";
import { Toggle } from "./ui/toggle";
import type { EditorId } from "@t3tools/contracts/editor";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

// Open layers that take Escape before the bot pane, even when focus is outside them
// (for instance a popover with `initialFocus={false}` opened after the pane).
// Each Esc searches the whole page with it, so `[data-open]`, which few elements have, comes first.
const OPEN_ESCAPE_LAYER_SELECTOR = [
  '[role="dialog"][aria-modal="true"]',
  "dialog[open]",
  `[data-open]:is(${[
    '[data-slot="alert-dialog-popup"]',
    '[data-slot="command-dialog-popup"]',
    '[data-slot="dialog-popup"]',
    '[data-slot="sheet-popup"]',
    '[data-slot="sidebar"][data-mobile="true"]',
    '[data-slot="menu-popup"]',
    '[data-slot="select-popup"]',
    '[data-slot="popover-popup"]',
    '[data-slot="combobox-popup"]',
    '[data-slot="autocomplete-popup"]',
  ].join(",")})`,
  '[data-context-menu="true"]',
  '[data-composer-stash-drawer="true"]',
  "[data-mcp-app-fullscreen]",
].join(",");

function shouldCancelBotPaneEscape(event: KeyboardEvent, popup: HTMLDivElement | null): boolean {
  if (event.repeat || event.isComposing || event.keyCode === 229) return true;
  if (popup !== null && popup.closest("[inert]") !== null) return true;
  const { target } = event;
  const targetElement = target instanceof Element ? target : null;
  const inEditor =
    targetElement !== null &&
    Boolean(popup?.contains(targetElement)) &&
    targetElement.closest(".ProseMirror") !== null;
  if (event.defaultPrevented && !inEditor) return true;
  if (targetElement !== null) {
    if (targetElement.closest("[data-keybinding-capture]") !== null) return true;
    const dialog = targetElement.closest('[role="dialog"], [role="alertdialog"], dialog[open]');
    if (dialog !== null && dialog !== popup) return true;
  }
  const doc = popup?.ownerDocument ?? document;
  return Array.from(doc.querySelectorAll(OPEN_ESCAPE_LAYER_SELECTOR)).some(
    (layer) => layer !== popup && layer.closest("[inert], [hidden]") === null,
  );
}

/**
 * Whether a pane that has just folded away is kept for the next open. Not with a popup open in it:
 * kept, it would stay open out of sight and hold the keys of the page behind.
 */
function keepsPane(container: HTMLElement, popup: HTMLElement | null): boolean {
  const layers = container.querySelectorAll(ESCAPE_LAYER_SELECTOR);
  return !Array.from(layers).some((layer) => layer !== popup);
}

/**
 * Drops a caret or selection left in the kept chat. With one inside hidden content, Chromium walks
 * all of it for a visible position each time the page paints, for as long as the pane is closed.
 */
function clearSelectionWithin(container: HTMLElement) {
  const selection = container.ownerDocument.getSelection();
  if (selection !== null && container.contains(selection.anchorNode)) selection.removeAllRanges();
}

/** What each opening shows at its last message or at its top. The view of every step keeps its place. */
function rewindPane(container: HTMLElement) {
  for (const feed of container.querySelectorAll(".floating-bot-feed[data-pane]")) {
    feed.scrollTop = feed.scrollHeight;
  }
  for (const list of container.querySelectorAll('aside [data-slot="scroll-area-viewport"]')) {
    list.scrollTop = 0;
  }
}

/**
 * The bot's conversation as a sheet over the main pane, below the title bar. The page waits
 * behind it as it was, its top showing above the sheet. The sidebar stays live beside it: its bot
 * button closes the pane, and choosing a thread or a page there leaves it. Mounted in the main
 * column.
 */
export function BotPane() {
  const target = useAtomValue(botTargetAtom);
  const router = useRouter();
  const [paneRouter] = useState(() => createBotRouter(router));
  return target === null ? null : (
    <RouterContextProvider router={paneRouter}>
      <SideThreadPanelContext value={false}>
        <BotPaneView target={target} />
      </SideThreadPanelContext>
    </RouterContextProvider>
  );
}

// Past the work the app does as it starts.
const PREBUILD_DELAY_MS = 3000;

export function BotPaneView({ target }: { readonly target: BotTarget }) {
  const open = useBotPaneStore((state) => state.open);
  const pageIsFree = useBotPaneStore((state) => state.page === "free");
  const { isMobile, state: sidebarState } = useSidebar();
  // Not tied to `open`, so a closing pane keeps its place beside the sidebar while it folds away.
  const besideSidebar = !isMobile && sidebarState === "expanded";
  const titleId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [popups, setPopups] = useState<HTMLDivElement | null>(null);
  // Closed, the pane stays built, so opening it only shows it, and its chat is a hidden thread.
  const [presence, setPresence] = useState<"never" | "hidden" | "coming" | "shown">("never");
  const shown = presence === "coming" || presence === "shown";
  // Its chat's shortcuts and menus, and the polls beside it.
  const [inUse, setInUse] = useState(false);
  useAnimationsHeldWhileClosed(shown, popupRef);
  const releaseTooltipWithin = useReleaseSharedTooltipWithin();

  const pressedAtRef = useRef(0);
  const openerRef = useRef<Element | null>(null);
  const followPress = useStableCallback((opening: boolean) => {
    if (opening) {
      pressedAtRef.current = performance.now();
      const focused = document.activeElement;
      if (!containerRef.current?.contains(focused)) openerRef.current = focused;
    } else if (container !== null) {
      releaseTooltipWithin?.(container);
    }
    // The compositor waits for a frame of the page, and the motion misses one that takes long. So each
    // step has a frame of its own, and what is laid out in the step leaves that frame the painting.
    const laidOut = (step: () => void) =>
      besideSidebar
        ? () => {
            flushSync(step);
            document.body.getBoundingClientRect();
          }
        : step;
    const steps = opening
      ? [
          laidOut(() => {
            if (useBotPaneStore.getState().page === "free") setPageUnderBotPane("behind");
          }),
          laidOut(() => setPresence((now) => (now === "shown" ? now : "coming"))),
          () => setInUse(true),
          laidOut(() => {
            setPresence("shown");
            setChatInFront("pane");
          }),
        ]
      : [
          laidOut(() => setChatInFront("page")),
          laidOut(() => {
            if (useBotPaneStore.getState().page === "covered") setPageUnderBotPane("behind");
          }),
          laidOut(() => setPageUnderBotPane("free")),
          () => setInUse(false),
        ];
    // Not in the frame after the press, which can be drawn late in its refresh.
    if (besideSidebar) return afterPaint(() => undefined, ...steps);
    for (const step of steps) step();
    return undefined;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows the pane and frees the page only once the browser has drawn the first frame of the motion
  useLayoutEffect(() => followPress(open), [open, followPress]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a machine that goes away takes its open pane along, which must not leave the page inert
  useLayoutEffect(
    () => () => {
      setPageUnderBotPane("free");
      setChatInFront("page");
    },
    [],
  );
  const inPlace = open && inUse;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives the pane the keyboard focus when no composer in it takes it
  useEffect(() => {
    if (!inPlace) return;
    const frame = requestAnimationFrame(() => {
      const popup = popupRef.current;
      if (popup !== null && !popup.contains(document.activeElement)) {
        popup.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [inPlace]);
  const pageIsBack = !open && pageIsFree;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- returns the keyboard focus to where it was before the pane opened, unless it has moved on
  useLayoutEffect(() => {
    const opener = openerRef.current;
    if (!pageIsBack || !(opener instanceof HTMLElement)) return;
    openerRef.current = null;
    const focused = document.activeElement;
    const lost = focused === document.body || containerRef.current?.contains(focused);
    if (lost && opener.isConnected) opener.focus({ preventScroll: true });
  }, [pageIsBack]);

  // Held Esc repeats, bare IME keyCode 229, already-handled Esc and one meant for a popup opened
  // after the pane do not close it. ProseMirror cancels every Esc, so in the pane's editor the
  // composer stops propagation when it uses Esc and a cancelled one is still ours.
  const foldOnEscape = useStableCallback((event: KeyboardEvent) => {
    if (event.key !== "Escape" || !isBotPaneOpen()) return;
    if (shouldCancelBotPaneEscape(event, popupRef.current)) return;
    event.preventDefault();
    event.stopPropagation();
    closeBotPane();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Esc closes the pane from wherever the focus is
  useEffect(() => {
    if (!open) return;
    document.addEventListener("keydown", foldOnEscape);
    return () => document.removeEventListener("keydown", foldOnEscape);
  }, [open, foldOnEscape]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer builds the pane before its first opening, once the app has started; only the desktop app loads the bot's conversation unasked
  useEffect(() => {
    if (presence !== "never" || !isElectron) return;
    const timer = window.setTimeout(
      () => startTransition(() => setPresence((now) => (now === "never" ? "hidden" : now))),
      PREBUILD_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [presence]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the search visits the whole chat, so it waits until the frame that closed the pane is drawn
  useEffect(() => {
    if (presence !== "hidden" || container === null) return;
    const timer = window.setTimeout(() => {
      if (!keepsPane(container, popupRef.current)) setPresence("never");
    });
    return () => window.clearTimeout(timer);
  }, [presence, container]);

  return (
    <>
      <div
        data-bot-pane-scrim={besideSidebar || undefined}
        className={cn(
          "absolute inset-0 z-(--z-sheet) bg-black/5 dark:bg-black/40",
          !open && "pointer-events-none opacity-0",
        )}
        onClick={closeBotPane}
      />
      {/* Clicks on the pane's margins go through to the scrim. */}
      <div
        ref={(node) => {
          containerRef.current = node;
          setContainer(node);
        }}
        className={cn(
          "pointer-events-none absolute inset-0 z-(--z-sheet) overflow-clip",
          // Above the window: Chromium takes window drag areas from hidden boxes too, and over the page
          // the pane's header would swallow presses meant for it.
          !shown && `${CLOSED_PANEL_CLASS_NAME} top-auto bottom-full h-full`,
        )}
      >
        {container === null || presence === "never" ? null : (
          <BotPaneReveal
            container={container}
            open={open}
            shown={shown}
            spreads={besideSidebar}
            pressedAtRef={pressedAtRef}
            onEarlyPress={closeBotPane}
            onSpread={() => setPageUnderBotPane("covered")}
            onFolded={() => {
              clearSelectionWithin(container);
              releaseTooltipWithin?.(container);
              rewindPane(container);
              setPresence("hidden");
            }}
          >
            <div
              ref={popupRef}
              role="dialog"
              aria-labelledby={titleId}
              tabIndex={-1}
              // Composer shortcuts and type-to-focus treat a sheet as a layer the chat may live in.
              data-slot="sheet-popup"
              data-open={open || undefined}
              data-closed={open ? undefined : ""}
              className={cn(
                "pointer-events-auto absolute inset-0 flex min-h-0 min-w-0 overflow-clip bg-background surface-grain text-foreground outline-none md:inset-x-4 md:top-(--bot-tab-top) md:bottom-4 md:rounded-xl md:shadow-bot-pane md:ring-1 md:ring-border",
                besideSidebar && "md:left-0 md:ring-(--bot-bridge-line)",
              )}
              onKeyDown={(event: ReactKeyboardEvent) => foldOnEscape(event.nativeEvent)}
            >
              <PortalContainerContext value={popups ?? undefined}>
                {/* Chromium restyles every message when an element around them stops being the last
                    child, so all that comes and goes beside the chat does so in a wrapper that
                    stays. */}
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <BackgroundThreadContext value={!inUse}>
                    <BotPaneHeader target={target} titleId={titleId} />
                  </BackgroundThreadContext>
                  <div className="relative flex min-h-0 flex-1">
                    {/* Not in an Activity: hidden, TipTap destroys the composer's editor, and the
                      composer's effects read the destroyed editor when it shows again. */}
                    <HiddenThreadContext value={!inUse}>
                      <BotPaneBody target={target} inUse={inUse} />
                    </HiddenThreadContext>
                    <div className="contents">
                      <BotWorkSidebarRail target={target} />
                    </div>
                  </div>
                  <div className="contents">
                    <BotTokenStrip target={target} open={inUse} />
                  </div>
                </div>
                <div className="contents">
                  <BotWorkSidebar target={target} undrawn={presence !== "shown"} />
                </div>
              </PortalContainerContext>
            </div>
          </BotPaneReveal>
        )}
        <div ref={setPopups} className="pointer-events-auto contents" />
      </div>
    </>
  );
}

function BotPaneBody({ target, inUse }: { readonly target: BotTarget; readonly inUse: boolean }) {
  const routeTarget = useThreadRouteTarget();
  const threadRef = scopeThreadRef(target.environmentId, target.threadId);
  // The page now shows the bot itself; the pane is closing and must not be a second chat.
  const routeShowsBot =
    routeTarget?.kind === "server" &&
    routeTarget.threadRef.environmentId === target.environmentId &&
    routeTarget.threadRef.threadId === target.threadId;
  if (routeShowsBot) return null;
  return (
    <div className="isolate flex min-h-0 min-w-0 flex-1 flex-col">
      <BotPaneThread
        key={scopedThreadKey(threadRef)}
        target={target}
        threadRef={threadRef}
        inUse={inUse}
      />
    </div>
  );
}

const EMPTY_EDITORS: ReadonlyArray<EditorId> = [];

function BotPaneHeader({
  target,
  titleId,
}: {
  readonly target: BotTarget;
  readonly titleId: string;
}) {
  const { environmentId } = target;
  const threadRef = scopeThreadRef(environmentId, target.threadId);
  const completionsMuted = useQuietThreadShellSelector(
    threadRef,
    (shell) => shell?.completionNotifications?.muted === true,
  );
  const gt = useGT();
  const navigate = useNavigate();
  const identities = useEnvironmentIdentities();
  const machines = useEnvironmentMachines();
  const workspaceRoot = useAtomValue(botWorkspaceRootAtom(environmentId));
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const availableEditors =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.availableEditors ??
    EMPTY_EDITORS;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const remoteOpenState = useRemoteOpenState(environmentId);
  // A machine no editor can reach keeps the plain button, which always opens the settings.
  const showOpenInPicker =
    remoteOpenState.mode !== "remote-unavailable" &&
    shouldShowOpenInPicker({
      activeProjectName: workspaceRoot ?? undefined,
      activeThreadEnvironmentId: environmentId,
      primaryEnvironmentId,
      hostEnvironmentId,
      remoteOpenMode: remoteOpenState.mode,
    });
  const machine =
    identities.find((identity) => identity.environmentId === environmentId)?.label ?? environmentId;
  const title = gt`Bot · ${{ machine }}`;
  const openBotFolderSettings = () =>
    void navigate({
      to: "/settings/worktrees",
      search: { machine: environmentId },
      hash: "storage-bot-location",
    });
  return (
    <WorkspacePageHeader
      electron={isElectron}
      // Wider than a phone the sheet starts below the title bar and its window buttons, and its
      // header has the height of the sidebar's bot tab.
      className="@container gap-1 sm:gap-2 md:pl-(--workspace-gutter-start)! md:pr-(--workspace-gutter-end)! md:[--workspace-topbar-height:var(--bot-tab-height)]"
    >
      <h2 id={titleId} className="sr-only">
        {title}
      </h2>
      <Menu>
        <MenuTrigger render={<Button size="sm" variant="outline" className="min-w-0 shrink" />}>
          <EnvironmentMachineIcon
            aria-hidden
            kind={machines.get(environmentId) ?? "server"}
            className="@max-xs:hidden"
          />
          <span className="text-sm text-muted-foreground @max-md:sr-only">{gt`Choose a machine`}</span>
          <span className="truncate text-sm">{machine}</span>
          <ChevronDownIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="start">
          <BotMachineMenuItems shownEnvironmentId={environmentId} />
          <MenuSeparator />
          <MenuItem
            onClick={() =>
              void navigate({ to: "/settings/connections", hash: "remote-environments" })
            }
          >
            <SettingsIcon aria-hidden />
            {gt`Manage environments`}
          </MenuItem>
        </MenuPopup>
      </Menu>
      <BotSyncControl environmentId={environmentId} />
      {showOpenInPicker ? (
        <OpenInPicker
          environmentId={environmentId}
          openFavoriteEditorShortcutLabel={shortcutLabelForCommand(
            keybindings,
            "editor.openFavorite",
          )}
          availableEditors={availableEditors}
          openInCwd={workspaceRoot}
          displayMode="header"
          primaryText={gt`Bot folder`}
          menuFooter={
            <>
              <MenuSeparator />
              <MenuItem onClick={openBotFolderSettings}>
                <FolderCogIcon aria-hidden />
                {gt`Bot folder settings…`}
              </MenuItem>
            </>
          }
        />
      ) : (
        <SharedTooltipTrigger
          label={workspaceRoot}
          disabled={workspaceRoot === null}
          side="bottom"
          variant="path"
          render={<Button size="sm" variant="ghost" onClick={openBotFolderSettings} />}
        >
          <FolderCogIcon aria-hidden className="@max-xs:hidden" />
          <span className="text-sm">{gt`Bot folder`}</span>
        </SharedTooltipTrigger>
      )}
      {completionsMuted ? <CompletionMuteIndicator threadRef={threadRef} inHeader /> : null}
      <Button
        size="icon-sm"
        variant="ghost"
        className="ml-auto md:hidden"
        aria-label={gt`Close bot`}
        onClick={closeBotPane}
      >
        <XIcon />
      </Button>
    </WorkspacePageHeader>
  );
}

/** The pane's view controls, in its composer's footer before the microphone. */
function BotPaneComposerActions() {
  const gt = useGT();
  const cleanView = useClientSettings((settings) => settings.botCleanView);
  return (
    <>
      <SharedTooltipTrigger
        label={cleanView ? gt`Show every step` : gt`Show messages only`}
        render={
          <Toggle
            size="sm"
            variant="ghost"
            aria-label={gt`Messages only`}
            pressed={cleanView}
            onPressedChange={(pressed) => void updateClientSettings({ botCleanView: pressed })}
          />
        }
      >
        <MessagesSquareIcon className="text-(--contrast-muted-foreground) opacity-100" />
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        label={gt`Open floating bot`}
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Open floating bot`}
            onClick={() => void openFloatingBot({ expanded: true })}
          />
        }
      >
        <PictureInPicture2Icon />
      </SharedTooltipTrigger>
    </>
  );
}

const BOT_PANE_COMPOSER_ACTIONS = <BotPaneComposerActions />;

// The page behind is marked unavailable while the pane is open, so the only composer to focus is
// the pane's.
const focusComposer = (node: HTMLDivElement | null) => {
  if (node !== null) requestWorkspaceFocus({ area: "composer" });
};

function BotPaneThread({
  target,
  threadRef,
  inUse,
}: {
  readonly target: BotTarget;
  readonly threadRef: ScopedThreadRef;
  /** The chat takes the focus once it is. */
  readonly inUse: boolean;
}) {
  const navigate = useNavigate();
  const open = useBotPaneStore((state) => state.open);
  const shell = useQuietThreadShell(threadRef);
  const cleanView = useClientSettings((settings) => settings.botCleanView);
  const poppedOut = useThreadPopout(threadRef) !== undefined;
  const threadKey = scopedThreadKey(threadRef);
  const failure = useBotPaneStore((state) =>
    state.creation?.threadKey === threadKey ? state.creation.failure : null,
  );
  const missing = shell === null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- creates the bot thread on its machine when the pane shows a bot that has none yet
  useEffect(() => {
    if (missing && open) createBotThread(target);
  }, [missing, open, target]);
  // The diff panel and the terminal drawer belong to the full thread view, so both lead there.
  const openFull = () =>
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
  const panel: SideChatParentPanel = {
    hostRef: threadRef,
    openToolDiff: openFull,
    runShellCommand: openFull,
  };
  if (poppedOut) return <PoppedOutThreadState threadRef={threadRef} />;
  if (shell === null) {
    return failure === null ? (
      <Empty className="flex-1">
        <Spinner size="md" tone="muted" />
      </Empty>
    ) : (
      <BotThreadCreationFailed failure={failure} onRetry={() => createBotThread(target)} />
    );
  }
  return (
    // The attribute is how the embedded chat knows the keyboard is meant for it.
    <div
      data-side-chat-pane={threadRef.threadId}
      className={cn("flex min-h-0 flex-1 flex-col", cleanView && "@container/bot-chat")}
      // The kept chat does not mount again, so the ref attaches each time the pane opens.
      ref={open && inUse ? focusComposer : undefined}
    >
      <BackgroundThreadContext value>
        <ComposerHandleContext value={null}>
          <ComposerFooterActionsContext value={BOT_PANE_COMPOSER_ACTIONS}>
            <ChatView
              environmentId={threadRef.environmentId}
              threadId={threadRef.threadId}
              routeKind="server"
              embedded={panel}
              botCleanView={cleanView}
            />
          </ComposerFooterActionsContext>
        </ComposerHandleContext>
      </BackgroundThreadContext>
    </div>
  );
}

function BotThreadCreationFailed({
  failure,
  onRetry,
}: {
  readonly failure: BotThreadCreationFailure;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <Empty className="flex-1">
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
        <Button size="sm" onClick={onRetry}>
          <T>Try again</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
