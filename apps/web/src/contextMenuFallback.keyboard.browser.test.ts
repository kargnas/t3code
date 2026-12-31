import { expect, it } from "vite-plus/test";

import { confirmDialogsFor, requestConfirmDialog } from "./confirmDialog";
import {
  dismissContextMenu,
  isContextMenuOpen,
  showContextMenuFallback,
} from "./contextMenuFallback";
import { useFloatingBotStore, type FloatingBotLayer } from "./floatingBotStore";
import { trackInputWindow } from "./threadPopoutStore";

const items = [
  { id: "heading", label: "Thread actions", header: true },
  { id: "disabled", label: "Unavailable", disabled: true },
  { id: "rename", label: "Rename" },
  { id: "pin", label: "Pinned", checked: true, separatorBefore: true },
  {
    id: "copy",
    label: "Copy",
    children: [
      { id: "copy-unavailable", label: "Unavailable copy", disabled: true },
      { id: "path", label: "Path" },
      { id: "branch", label: "Branch" },
    ],
  },
];

function setup() {
  const origin = document.createElement("button");
  origin.textContent = "Selected thread";
  document.body.append(origin);
  origin.focus();
  return {
    origin,
    [Symbol.dispose]() {
      dismissContextMenu();
      origin.remove();
    },
  };
}

function press(key: string, shiftKey = false) {
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  document.activeElement!.dispatchEvent(event);
  return event;
}

const label = () => document.activeElement?.textContent;

it("opens and cancels one submenu level at a time, then returns to the thread", async () => {
  using fixture = setup();
  const result = showContextMenuFallback(items);
  press("End");
  const parent = document.activeElement;
  press("ArrowRight");
  expect(label()).toBe("Path");
  press("ArrowLeft");
  expect(document.activeElement).toBe(parent);
  press("Enter");
  expect(label()).toBe("Path");
  press("Escape");
  expect(document.activeElement).toBe(parent);
  expect(isContextMenuOpen()).toBe(true);
  press("Escape");
  expect(document.activeElement).toBe(fixture.origin);
  await expect(result).resolves.toBeNull();
});

it("activates the focused action with Space or Enter", async () => {
  using _fixture = setup();
  const first = showContextMenuFallback(items);
  press(" ");
  await expect(first).resolves.toBe("rename");
  const second = showContextMenuFallback(items);
  press("Enter");
  await expect(second).resolves.toBe("rename");
  // Chromium sends mouseenter without a mousemove when a menu opens under a still pointer.
  const third = showContextMenuFallback([...items, { id: "delete", label: "Delete" }]);
  press("Home");
  [...document.querySelectorAll("button")]
    .find((button) => button.textContent === "Delete")!
    .dispatchEvent(new MouseEvent("mouseenter"));
  press("Enter");
  await expect(third).resolves.toBe("rename");
});

function floatingLayer(stack: DisposableStack, name: string): FloatingBotLayer {
  const iframe = document.createElement("iframe");
  iframe.style.cssText = "position:fixed;inset:0;width:444px;height:400px;border:0;";
  document.body.append(iframe);
  stack.defer(() => iframe.remove());
  const view = iframe.contentWindow!;
  trackInputWindow(view);
  const baseStyle = document.createElement("style");
  baseStyle.textContent = "*{box-sizing:border-box}";
  view.document.head.append(baseStyle);
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;inset:0;overflow:hidden;contain:layout;";
  const root = document.createElement("div");
  const popups = document.createElement("div");
  box.append(root, popups);
  view.document.body.append(box);
  return {
    name,
    window: view,
    box,
    root,
    popups,
    setBreakpointWidths: () => {},
    stopMirroringStyles: () => {},
  };
}

it("opens in the floating bot window that has the keys, with every action in sight above the composer", async () => {
  using stack = new DisposableStack();
  const dock = floatingLayer(stack, "dock");
  const history = floatingLayer(stack, "history");
  // The window shows only the bottom of the box until a popup opens in it.
  for (const layer of [history, dock]) layer.box.style.top = "-60px";
  const composer = document.createElement("div");
  composer.setAttribute("data-floating-glass-rect", "composer");
  composer.style.cssText = "position:absolute;left:32px;right:32px;bottom:40px;height:80px;";
  dock.root.append(composer);
  useFloatingBotStore.setState({ surface: { ...history, dock } });
  stack.defer(() => {
    dismissContextMenu();
    useFloatingBotStore.setState({ surface: null });
  });
  history.window.focus();
  history.window.dispatchEvent(new MouseEvent("contextmenu"));

  const actions = Array.from({ length: 4 }, (_, index) => ({
    id: `a${index}`,
    label: `A${index}`,
  }));
  const result = showContextMenuFallback(actions, { x: 430, y: 300 });
  expect(document.querySelector("[data-context-menu]")).toBeNull();
  const menu = history.popups.querySelector<HTMLElement>("[data-context-menu]")!;
  const composerTop = composer.getBoundingClientRect().top;
  expect(menu.getBoundingClientRect().right).toBeLessThanOrEqual(444 - 32);
  expect(menu.getBoundingClientRect().bottom).toBeLessThanOrEqual(composerTop);
  for (const key of ["End", "Enter"]) {
    history.window.document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  }
  await expect(result).resolves.toBe("a3");

  // A list longer than the room above the composer scrolls there.
  void showContextMenuFallback(
    Array.from({ length: 30 }, (_, index) => ({ id: `b${index}`, label: `B${index}` })),
    { x: 100, y: 200 },
  );
  const long = history.popups.querySelector("[data-context-menu]")!.getBoundingClientRect();
  expect(long.top).toBeGreaterThanOrEqual(history.box.getBoundingClientRect().top + 24);
  expect(long.bottom).toBeLessThanOrEqual(composerTop);
  dismissContextMenu();

  // The composer's window would cover a question asked in the conversation's.
  const dialogs = confirmDialogsFor(dock.window);
  stack.defer(dialogs.subscribe(() => {}));
  void requestConfirmDialog("Delete the to-do?");
  expect(dialogs.read().status).toBe("confirming");

  window.dispatchEvent(new MouseEvent("contextmenu"));
  void showContextMenuFallback(actions, { x: 100, y: 200 });
  expect(document.querySelector("[data-context-menu]")).not.toBeNull();
});
