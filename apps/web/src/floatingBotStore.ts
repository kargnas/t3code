import { create } from "zustand";

import { isElectron } from "./env";
import {
  FLOATING_BOT_SIDEBAR_MIN_OPEN_HEIGHT,
  FLOATING_BOT_WIDE_CONTENT_WIDTH,
  floatingBotTargetContentSize,
} from "./lib/floatingBotSpring";
import { createWidthBreakpoints } from "./lib/widthBreakpoints";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { botTargetAtom } from "./state/bot";
import { readAppliedThemeCss, subscribeThemeCss } from "./themeCss";
import {
  setFocusedFloatingWindow,
  trackInputWindow,
  useThreadPopoutStore,
  watchMainWindowFocus,
  type FloatingWindow,
} from "./threadPopoutStore";
import {
  FLOATING_BOT_DEFAULT_CONTENT_SIZE,
  FLOATING_BOT_MIN_CONTENT_SIZE,
  type FloatingBotContentSize,
  type FloatingBotNativeGlassKind,
  type FloatingBotStash,
} from "@t3tools/contracts/ipc";

export interface FloatingBotSurface extends FloatingBotLayer {
  readonly dock: FloatingBotLayer;
}

export interface FloatingBotLayer extends FloatingWindow {
  readonly name: string;
  /**
   * The islands' box, below the headroom the desktop panel's window takes for a top-edge drag. A
   * window that shows only the box's bottom cuts its top off, which `--floating-bot-cut` measures.
   */
  readonly box: HTMLElement;
  /**
   * The window widths the breakpoints go by. The first leaves out what the work sidebar added, so
   * opening the sidebar changes neither the chat beside it nor the size of its controls. The second
   * is the whole window's, for the sidebar.
   */
  readonly setBreakpointWidths: (width: number, wide: number) => void;
  readonly stopMirroringStyles: () => void;
}

interface FloatingBotState {
  readonly open: boolean;
  readonly mounted: boolean;
  readonly expanded: boolean;
  /** The size the user gave the desktop panel by dragging its edges; expanding grows from it. */
  readonly size: FloatingBotContentSize;
  /** Dragged down to minimum: hides the feed and fits the window to the composer alone. */
  readonly composerOnly: boolean;
  /** Whether the right-hand work panel (agents, questions, to-dos, tokens) is open. */
  readonly workOpen: boolean;
  /** True when opening the work panel widened a narrow window so closing shrinks it back. */
  readonly workAutoWidened: boolean;
  /** True when opening the work panel heightened a compact window so closing restores height. */
  readonly workAutoHeightened: boolean;
  /**
   * The content width the window is on its way to after the work panel opened or closed, until the
   * page measures it. The panel is laid out for it at once; laid out for the old width first, the
   * whole conversation would wrap twice.
   */
  readonly resizingToWidth: number | null;
  readonly nativeGlassKind: FloatingBotNativeGlassKind;
  readonly surface: FloatingBotSurface | null;
  /** The screen edges a throw left the desktop panel against, showing as a button; null while whole. */
  readonly stash: FloatingBotStash | null;
}

const SIZE_STORAGE_KEY = "t3code:floating-bot-size:v1";
const COMPOSER_ONLY_STORAGE_KEY = "t3code:floating-bot-composer-only:v1";
const WORK_OPEN_STORAGE_KEY = "t3code:floating-bot-work-open:v1";
const GLASS_KIND_STORAGE_KEY = "t3code:floating-bot-glass-kind:v1";

function readStoredWorkOpen(): boolean {
  try {
    return window.localStorage.getItem(WORK_OPEN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeStoredWorkOpen(workOpen: boolean): void {
  try {
    if (workOpen) window.localStorage.setItem(WORK_OPEN_STORAGE_KEY, "1");
    else window.localStorage.removeItem(WORK_OPEN_STORAGE_KEY);
  } catch {}
}

function readStoredComposerOnly(): boolean {
  try {
    return window.localStorage.getItem(COMPOSER_ONLY_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeStoredComposerOnly(composerOnly: boolean): void {
  try {
    if (composerOnly) window.localStorage.setItem(COMPOSER_ONLY_STORAGE_KEY, "1");
    else window.localStorage.removeItem(COMPOSER_ONLY_STORAGE_KEY);
  } catch {}
}

/** The windows' glass at their last opening. Each app start learns its own only as they first show. */
function readStoredGlassKind(): FloatingBotNativeGlassKind {
  try {
    const saved = window.localStorage.getItem(GLASS_KIND_STORAGE_KEY);
    return saved === "liquid" || saved === "vibrancy" ? saved : "none";
  } catch {
    return "none";
  }
}

function writeStoredGlassKind(glassKind: FloatingBotNativeGlassKind): void {
  try {
    window.localStorage.setItem(GLASS_KIND_STORAGE_KEY, glassKind);
  } catch {}
}

function readStoredSize(): FloatingBotContentSize {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(SIZE_STORAGE_KEY) ?? "null");
    if (
      saved !== null &&
      typeof saved === "object" &&
      "width" in saved &&
      "height" in saved &&
      typeof saved.width === "number" &&
      typeof saved.height === "number" &&
      Number.isFinite(saved.width) &&
      Number.isFinite(saved.height)
    ) {
      return {
        width: Math.max(FLOATING_BOT_MIN_CONTENT_SIZE.width, Math.round(saved.width)),
        height: Math.max(FLOATING_BOT_MIN_CONTENT_SIZE.height, Math.round(saved.height)),
      };
    }
  } catch {}
  return FLOATING_BOT_DEFAULT_CONTENT_SIZE;
}

const initialSize = readStoredSize();
const initialComposerOnly = readStoredComposerOnly();
const initialWorkOpen = !initialComposerOnly && readStoredWorkOpen();

export const useFloatingBotStore = create<FloatingBotState>(() => ({
  open: false,
  mounted: false,
  expanded: false,
  size: initialSize,
  composerOnly: initialComposerOnly,
  workOpen: initialWorkOpen,
  workAutoWidened: initialWorkOpen && initialSize.width < FLOATING_BOT_WIDE_CONTENT_WIDTH,
  workAutoHeightened: initialWorkOpen && initialSize.height < FLOATING_BOT_SIDEBAR_MIN_OPEN_HEIGHT,
  resizingToWidth: null,
  nativeGlassKind: "none",
  surface: null,
  stash: null,
}));

let openedSurfaces = 0;
let openGeneration = 0;
let warmingPromise: Promise<FloatingBotSurface | null> | null = null;
let floatingBotHeadroom = 0;
const headroomListeners = new Set<(headroom: number) => void>();

export function getFloatingBotHeadroom(): number {
  return floatingBotHeadroom;
}

export function subscribeFloatingBotHeadroom(listener: (headroom: number) => void): () => void {
  headroomListeners.add(listener);
  return () => {
    headroomListeners.delete(listener);
  };
}

export function setFloatingBotComposerOnly(composerOnly: boolean): void {
  if (useFloatingBotStore.getState().composerOnly === composerOnly) return;
  useFloatingBotStore.setState({ composerOnly });
  writeStoredComposerOnly(composerOnly);
}

/** The floating bot window that currently owns keyboard focus. */
export function focusedFloatingBotWindow(): FloatingBotLayer | undefined {
  const surface = useFloatingBotStore.getState().surface;
  if (!surface) return undefined;
  return [surface.dock, surface].find(
    (layer) => !layer.window.closed && layer.window.document.hasFocus(),
  );
}
setFocusedFloatingWindow(focusedFloatingBotWindow);

const FLOATING_BOT_WORKING_KEY = "floating-bot";

export function workingFloatingBot(): FloatingBotSurface | undefined {
  const { open, surface } = useFloatingBotStore.getState();
  const working = useThreadPopoutStore.getState().workingKey === FLOATING_BOT_WORKING_KEY;
  return open && working ? (surface ?? undefined) : undefined;
}

window.desktopBridge?.onFloatingBotHeadroom?.((headroom) => {
  floatingBotHeadroom = headroom;
  const surface = useFloatingBotStore.getState().surface;
  for (const layer of surface ? [surface, surface.dock] : []) {
    layer.box.style.top = `${headroom}px`;
    layer.box.style.setProperty("--floating-bot-cut", `${Math.max(0, -headroom)}px`);
  }
  for (const listener of headroomListeners) listener(headroom);
});
window.desktopBridge?.onFloatingBotComposerOnly?.((composerOnly) => {
  setFloatingBotComposerOnly(composerOnly);
});

function mirrorFloatingBotStyles(
  child: Document,
): Pick<FloatingBotLayer, "setBreakpointWidths" | "stopMirroringStyles"> {
  const breakpoints = createWidthBreakpoints(child);
  const copies = new Map<Node, Node>();
  const syncHead = () => {
    const sources = document.head.querySelectorAll('style, link[rel="stylesheet"]');
    const live = new Set<Node>(sources);
    for (const [source, copy] of copies) {
      if (live.has(source)) continue;
      copy.parentNode?.removeChild(copy);
      copies.delete(source);
    }
    for (const source of sources) {
      const previous = copies.get(source);
      if (previous?.textContent === source.textContent) continue;
      const copy = child.importNode(source, true);
      if (copy.nodeName === "LINK") copy.addEventListener("load", breakpoints.refresh);
      if (previous) previous.parentNode?.replaceChild(copy, previous);
      else child.head.appendChild(copy);
      copies.set(source, copy);
    }
    breakpoints.refresh();
  };
  const syncRoot = () => {
    const source = document.documentElement;
    for (const name of child.documentElement.getAttributeNames()) {
      if (name === "data-floating-bot-window") continue;
      if (!source.hasAttribute(name)) child.documentElement.removeAttribute(name);
    }
    for (const name of source.getAttributeNames()) {
      child.documentElement.setAttribute(name, source.getAttribute(name) ?? "");
    }
    child.documentElement.setAttribute("data-floating-bot-window", "true");
    child.documentElement.classList.remove("wco");
  };
  syncHead();
  syncRoot();
  const view = child.defaultView;
  const themeCopy = view ? new view.CSSStyleSheet() : null;
  const syncThemeCss = () => themeCopy?.replaceSync(readAppliedThemeCss());
  if (themeCopy) child.adoptedStyleSheets = [themeCopy];
  syncThemeCss();
  const stopThemeCss = subscribeThemeCss(syncThemeCss);
  const headObserver = new MutationObserver(syncHead);
  headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
  const rootObserver = new MutationObserver(syncRoot);
  rootObserver.observe(document.documentElement, { attributes: true });
  return {
    setBreakpointWidths: breakpoints.setWidths,
    stopMirroringStyles: () => {
      headObserver.disconnect();
      rootObserver.disconnect();
      stopThemeCss();
    },
  };
}

function makeNodesWithMainDocument(child: Document): void {
  Object.defineProperties(child, {
    createElement: { value: document.createElement.bind(document) },
    createElementNS: { value: document.createElementNS.bind(document) },
    createTextNode: { value: document.createTextNode.bind(document) },
    createComment: { value: document.createComment.bind(document) },
    createDocumentFragment: { value: document.createDocumentFragment.bind(document) },
  });
}

function createContainer(parent: HTMLElement): HTMLElement {
  const container = document.createElement("div");
  parent.appendChild(container);
  return container;
}

function waitForStylesLoaded(child: Document): Promise<unknown> {
  const pending = [
    ...child.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  ].filter((link) => link.sheet === null);
  return Promise.all(
    pending.map(
      (link) =>
        new Promise((resolve) => {
          link.addEventListener("load", resolve, { once: true });
          link.addEventListener("error", resolve, { once: true });
        }),
    ),
  );
}

async function openFloatingBotLayer(name: string): Promise<FloatingBotLayer | null> {
  await window.desktopBridge?.allowFloatingBot?.(name);
  const child = window.open("about:blank", name, "popup");
  if (child === null) return null;

  // An empty pop-up is in quirks mode, where the `height: 100%` of a table's box takes the height of
  // a box further out. Writing removes the document's listeners, so it comes before any is added.
  child.document.write("<!doctype html>");
  child.document.close();
  makeNodesWithMainDocument(child.document);
  trackInputWindow(child);
  watchMainWindowFocus();
  child.addEventListener("focus", () =>
    useThreadPopoutStore.setState({ workingKey: FLOATING_BOT_WORKING_KEY }),
  );
  const { setBreakpointWidths, stopMirroringStyles } = mirrorFloatingBotStyles(child.document);
  const closed = new Promise<"closed">((resolve) => {
    child.addEventListener("pagehide", () => resolve("closed"), { once: true });
  });
  const ready = await Promise.race([waitForStylesLoaded(child.document), closed]);
  if (ready === "closed" || child.closed) {
    stopMirroringStyles();
    return null;
  }
  // The box contains fixed positions and clips, so dialogs, menus and tooltips stay inside it,
  // as in a window of its size.
  const box = createContainer(child.document.body);
  box.className = "fixed inset-0 overflow-hidden [contain:layout]";
  const root = createContainer(box);
  const popups = createContainer(box);
  return { name, window: child, box, root, popups, setBreakpointWidths, stopMirroringStyles };
}

function closeFloatingBotLayer(layer: FloatingBotLayer) {
  layer.stopMirroringStyles();
  if (!layer.window.closed) layer.window.close();
}

/** The size the panel opens with. */
function openingContentSize(): FloatingBotContentSize {
  const { size, expanded, workAutoWidened, workAutoHeightened } = useFloatingBotStore.getState();
  return floatingBotTargetContentSize(size, expanded, { workAutoWidened, workAutoHeightened });
}

export function ensureFloatingBotSurface(): Promise<FloatingBotSurface | null> {
  const existing = useFloatingBotStore.getState().surface;
  if (existing !== null && !existing.window.closed) {
    return Promise.resolve(existing);
  }
  if (typeof window.desktopBridge?.allowFloatingBot !== "function") {
    return Promise.resolve(null);
  }
  if (warmingPromise !== null) return warmingPromise;

  const task = (async (): Promise<FloatingBotSurface | null> => {
    openedSurfaces += 1;
    const name = `t3-floating-bot:${openedSurfaces}`;
    // Or the first opening resizes the windows, and all that was built in them is laid out again.
    await window.desktopBridge?.resizeFloatingBot?.(openingContentSize());
    const history = await openFloatingBotLayer(name);
    if (!history) return null;
    const dock = await openFloatingBotLayer(`${name}:dock`).catch((error) => {
      closeFloatingBotLayer(history);
      throw error;
    });
    if (!dock || history.window.closed) {
      closeFloatingBotLayer(history);
      if (dock) closeFloatingBotLayer(dock);
      return null;
    }
    const surface = { ...history, dock };
    const onClose = () => {
      if (useFloatingBotStore.getState().surface === surface) destroyFloatingBotSurface();
    };
    history.window.addEventListener("pagehide", onClose, { once: true });
    dock.window.addEventListener("pagehide", onClose, { once: true });
    useFloatingBotStore.setState({ surface, nativeGlassKind: readStoredGlassKind() });
    return surface;
  })();

  const warming = task.finally(() => {
    if (warmingPromise === warming) warmingPromise = null;
  });
  warmingPromise = warming;
  return warming;
}

export async function openFloatingBot(options?: { readonly expanded?: boolean }): Promise<boolean> {
  const target = appAtomRegistry.get(botTargetAtom);
  if (target === null) return false;
  const nextExpanded = options?.expanded ?? useFloatingBotStore.getState().expanded;
  const generation = ++openGeneration;

  if (isElectron && typeof window.desktopBridge?.showFloatingBot === "function") {
    const prewarmed = useFloatingBotStore.getState().surface;
    const surface =
      prewarmed !== null && !prewarmed.window.closed ? prewarmed : await ensureFloatingBotSurface();
    if (surface === null || generation !== openGeneration) return false;

    useFloatingBotStore.setState({
      open: true,
      mounted: true,
      expanded: nextExpanded,
      stash: null,
    });
    await window.desktopBridge.resizeFloatingBot?.(openingContentSize());
    if (generation !== openGeneration || !useFloatingBotStore.getState().open) return false;

    const glassKind = await window.desktopBridge.showFloatingBot();
    if (generation !== openGeneration || !useFloatingBotStore.getState().open) {
      // Close ran while showFloatingBot IPC was in flight; ensure the native panel never stays stuck open.
      void window.desktopBridge.hideFloatingBot?.();
      return false;
    }
    if (useFloatingBotStore.getState().nativeGlassKind !== glassKind) {
      useFloatingBotStore.setState({ nativeGlassKind: glassKind });
      writeStoredGlassKind(glassKind);
    }
    return true;
  }

  useFloatingBotStore.setState({
    open: true,
    mounted: true,
    expanded: nextExpanded,
    nativeGlassKind: "none",
  });
  return true;
}

export function closeFloatingBot(): void {
  openGeneration += 1;
  if (!useFloatingBotStore.getState().open) return;
  useFloatingBotStore.setState({ open: false });
}

export function markFloatingBotClosed(): void {
  if (useFloatingBotStore.getState().open) return;
  useFloatingBotStore.setState({ mounted: false, stash: null });
}

/** Shows the desktop panel as a button at the screen edges a throw left it against. */
export function stashFloatingBot(stash: FloatingBotStash): void {
  if (useFloatingBotStore.getState().open) useFloatingBotStore.setState({ stash });
}

export function unstashFloatingBot(): void {
  if (useFloatingBotStore.getState().stash !== null) useFloatingBotStore.setState({ stash: null });
}

export async function toggleFloatingBot(): Promise<boolean> {
  if (useFloatingBotStore.getState().open) {
    closeFloatingBot();
    return true;
  }
  return openFloatingBot();
}

export function setFloatingBotExpanded(expanded: boolean): void {
  const {
    expanded: prev,
    size,
    stash,
    composerOnly,
    workAutoWidened,
    workAutoHeightened,
  } = useFloatingBotStore.getState();
  // A stash button sits in the window's box at a screen edge; resizing the box would move it.
  if (stash !== null) return;
  if (composerOnly) {
    if (expanded) setFloatingBotComposerOnly(false);
    return;
  }
  useFloatingBotStore.setState({ expanded });
  if (prev !== expanded && isElectron) {
    void window.desktopBridge?.resizeFloatingBot?.(
      floatingBotTargetContentSize(size, expanded, { workAutoWidened, workAutoHeightened }),
    );
  }
}

export function setFloatingBotWorkOpen(workOpen: boolean): void {
  const state = useFloatingBotStore.getState();
  if (state.stash !== null) return;
  if (workOpen && state.composerOnly) {
    setFloatingBotComposerOnly(false);
  }
  if (state.workOpen === workOpen && (!workOpen || !state.composerOnly)) return;

  const nextAutoWidened = workOpen && state.size.width < FLOATING_BOT_WIDE_CONTENT_WIDTH;
  const nextAutoHeightened =
    workOpen && !state.expanded && state.size.height < FLOATING_BOT_SIDEBAR_MIN_OPEN_HEIGHT;

  const prevTarget = floatingBotTargetContentSize(state.size, state.expanded, {
    workAutoWidened: state.workAutoWidened,
    workAutoHeightened: state.workAutoHeightened,
  });
  const nextTarget = floatingBotTargetContentSize(state.size, state.expanded, {
    workAutoWidened: nextAutoWidened,
    workAutoHeightened: nextAutoHeightened,
  });

  const widthChanges = prevTarget.width !== nextTarget.width;
  useFloatingBotStore.setState({
    workOpen,
    workAutoWidened: nextAutoWidened,
    workAutoHeightened: nextAutoHeightened,
    ...(widthChanges ? { resizingToWidth: nextTarget.width } : {}),
  });
  writeStoredWorkOpen(workOpen);

  if (isElectron && (widthChanges || prevTarget.height !== nextTarget.height)) {
    void resizeFloatingBotTo(nextTarget);
  }
}

async function resizeFloatingBotTo(size: FloatingBotContentSize): Promise<void> {
  await window.desktopBridge?.resizeFloatingBot?.({ ...size, keepsDraggedHeight: true });
  // A small display can leave the window narrower than asked for.
  const landed = await readFloatingBotContentSize();
  if (landed !== null && useFloatingBotStore.getState().resizingToWidth === size.width) {
    useFloatingBotStore.setState({ resizingToWidth: landed.width });
  }
}

/** The page has measured the panel at `width`, or gives up waiting for the window to get there. */
export function settleFloatingBotWidth(width: number | null): void {
  const { resizingToWidth } = useFloatingBotStore.getState();
  if (resizingToWidth === null || (width !== null && width !== resizingToWidth)) return;
  useFloatingBotStore.setState({ resizingToWidth: null });
}

export function toggleFloatingBotWork(): void {
  const state = useFloatingBotStore.getState();
  setFloatingBotWorkOpen(state.composerOnly || !state.workOpen);
}

/** The desktop panel's current content size, read before an edge drag starts. */
export function readFloatingBotContentSize(): Promise<FloatingBotContentSize | null> {
  return window.desktopBridge?.getFloatingBotContentSize?.() ?? Promise.resolve(null);
}

/**
 * Adopts the size an edge drag left the desktop panel at, as the size to expand from. A press on
 * an edge that moved nothing changes neither the size nor the expanded state. Collapsing to
 * composer-only keeps the pre-collapse height so unfolding returns to it.
 */
export async function commitFloatingBotResize(
  sizeBefore: Promise<FloatingBotContentSize | null>,
): Promise<void> {
  const [before, size] = await Promise.all([sizeBefore, readFloatingBotContentSize()]);
  if (size === null) return;
  const state = useFloatingBotStore.getState();
  const widthChanged = before === null || before.width !== size.width;
  const heightChanged = !state.composerOnly && (before === null || before.height !== size.height);
  if (!widthChanged && !heightChanged) return;
  const nextSize: FloatingBotContentSize = {
    width: widthChanged ? size.width : state.size.width,
    height: heightChanged ? size.height : state.size.height,
  };
  useFloatingBotStore.setState({
    size: nextSize,
    expanded: heightChanged ? false : state.expanded,
    workAutoWidened: widthChanged ? false : state.workAutoWidened,
    workAutoHeightened: heightChanged ? false : state.workAutoHeightened,
  });
  try {
    window.localStorage.setItem(SIZE_STORAGE_KEY, JSON.stringify(nextSize));
  } catch {}
}

export function destroyFloatingBotSurface(): void {
  openGeneration += 1;
  floatingBotHeadroom = 0;
  const surface = useFloatingBotStore.getState().surface;
  useFloatingBotStore.setState({
    open: false,
    mounted: false,
    surface: null,
    nativeGlassKind: "none",
    stash: null,
  });
  if (surface !== null) {
    closeFloatingBotLayer(surface.dock);
    closeFloatingBotLayer(surface);
  }
}
