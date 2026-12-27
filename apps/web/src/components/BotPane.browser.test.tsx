import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../test/render";
import { useBotPaneStore } from "../botPane";
import { BotPaneView } from "./BotPane";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import { BotBand } from "./sidebar/SidebarBotBand";
import { CommandDialog } from "./ui/command";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { SidebarProvider } from "./ui/sidebar";
import { botThreadId, EnvironmentId } from "@t3tools/contracts/baseSchemas";

const environmentId = EnvironmentId.make("environment-laptop");
const target = { environmentId, threadId: botThreadId(environmentId) };

/**
 * What the desktop window does with a press at a point. Chromium joins the app-region boxes of the
 * whole page in document order, whatever covers or clips them. Content it skips keeps the region it
 * was last drawn with, so such a box counts whatever its styles say now.
 */
function windowRegionAt({ x, y }: { readonly x: number; readonly y: number }) {
  let region = "none";
  for (const element of document.querySelectorAll("*")) {
    const box = element.getBoundingClientRect();
    if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) continue;
    const own = element.checkVisibility()
      ? getComputedStyle(element).getPropertyValue("-webkit-app-region")
      : "skipped content";
    if (own !== "none") region = own;
  }
  return region;
}

function giveHeadersTheDesktopClass(container: HTMLElement) {
  for (const header of container.querySelectorAll("header")) header.classList.add("drag-region");
}

function centerOf(element: Element) {
  const box = element.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

function SidebarEscapeFixture({ onSidebarPress }: { readonly onSidebarPress: () => void }) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  return (
    <div className="w-64">
      <BotBand target={target} />
      <button type="button" onClick={onSidebarPress}>
        Sidebar control
      </button>
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverTrigger render={<button type="button" />}>Sidebar popover</PopoverTrigger>
        <PopoverPopup initialFocus={false}>Popover content</PopoverPopup>
      </Popover>
      <button type="button" onClick={() => setPopoverOpen(true)}>
        Open detached popover
      </button>
      {renaming ? (
        <input
          aria-label="Sidebar rename"
          autoFocus
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setRenaming(false);
          }}
        />
      ) : (
        <button type="button" onClick={() => setRenaming(true)}>
          Start rename
        </button>
      )}
    </div>
  );
}

describe("BotPaneView", () => {
  it("closes on Esc from any focus, the bot button or the backdrop, leaving open layers and the page behind intact", async () => {
    await page.viewport(1280, 800);
    useBotPaneStore.setState({ open: false, creation: null });
    const sidebarPress = vi.fn();
    const pagePress = vi.fn();
    await using screen = await render(
      <SidebarProvider>
        <SidebarEscapeFixture onSidebarPress={sidebarPress} />
        <main className="relative flex-1">
          <button type="button" className="mt-40" onClick={pagePress}>
            Page behind
          </button>
          <CommandDialog>
            <BotPaneView target={target} />
          </CommandDialog>
        </main>
      </SidebarProvider>,
      { router: "/pull-requests?state=open" },
    );
    const pane = page.getByRole("dialog", { name: "Bot · environment-laptop" });
    const botButton = page.getByRole("button", { name: /^Close bot/ });

    useBotPaneStore.setState({ open: true });
    await expect.element(pane).toBeVisible();
    await expect.element(botButton).toHaveAttribute("aria-expanded", "true");
    // No machine is connected, so creating the missing bot thread fails visibly.
    await expect.element(page.getByText("Could not start the bot")).toBeVisible();

    // Clicking the sidebar keeps the pane open, and pressing Esc from that sidebar focus closes it.
    await page.getByRole("button", { name: "Sidebar control" }).click();
    expect(sidebarPress).toHaveBeenCalledOnce();
    await expect.element(pane).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(pane).not.toBeInTheDocument();

    // A sidebar popover opened after the pane (even with focus outside the popover and its trigger)
    // takes Esc first; the next Esc closes the pane.
    useBotPaneStore.setState({ open: true });
    await expect.element(pane).toBeVisible();
    await page.getByRole("button", { name: "Open detached popover" }).click();
    await expect.element(page.getByText("Popover content")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Popover content")).not.toBeInTheDocument();
    await expect.element(pane).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(pane).not.toBeInTheDocument();

    // A sidebar control that claims Esc (such as an inline rename field) keeps the pane open.
    useBotPaneStore.setState({ open: true });
    await expect.element(pane).toBeVisible();
    await page.getByRole("button", { name: "Start rename" }).click();
    await expect.element(page.getByRole("textbox", { name: "Sidebar rename" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(page.getByRole("textbox", { name: "Sidebar rename" }))
      .not.toBeInTheDocument();
    await expect.element(pane).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(pane).not.toBeInTheDocument();

    // Esc from inside the pane closes it too.
    useBotPaneStore.setState({ open: true });
    await expect.element(pane).toBeVisible();
    await page.getByText("Could not start the bot").click();
    await userEvent.keyboard("{Escape}");
    await expect.element(pane).not.toBeInTheDocument();

    useBotPaneStore.setState({ open: true });
    await expect.element(pane).toBeVisible();
    await userEvent.click(screen.getByRole("main"), { position: { x: 100, y: 20 } });
    await expect.element(pane).not.toBeInTheDocument();

    useBotPaneStore.setState({ open: true });
    await expect.element(pane).toBeVisible();
    await botButton.click();
    await expect.element(pane).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: /^Open bot/ }))
      .toHaveAttribute("aria-expanded", "false");

    expect(useBotPaneStore.getState().open).toBe(false);
    expect(screen.router!.state.location.href).toBe("/pull-requests?state=open");
    // The closed pane stays mounted for its next open, and nothing of it covers the page.
    await page.getByRole("button", { name: "Page behind" }).click();
    expect(pagePress).toHaveBeenCalledOnce();

    // An animation that ran on in the closed pane would make the page draw every frame.
    useBotPaneStore.setState({ open: true });
    await expect.element(pane).toBeVisible();
    const spinner = document.createElement("i");
    spinner.className = "visible-animate-spin";
    const inView = (state: "running" | "paused") =>
      spinner.style.setProperty("--visible-animation-state", state);
    inView("running");
    pane.element().append(spinner);
    const spin = () => spinner.getAnimations()[0]?.playState;
    await expect.poll(spin).toBe("running");
    useBotPaneStore.setState({ open: false });
    await expect.poll(spin).toBe("paused");
    useBotPaneStore.setState({ open: true });
    await expect.poll(spin).toBe("running");
    inView("paused");
    await expect.poll(spin).toBe("paused");
  });

  it("lets the desktop window be dragged by the empty parts of the title bar and of its own header", async () => {
    await page.viewport(1280, 800);
    useBotPaneStore.setState({ open: true, creation: null });
    await using screen = await render(
      <SidebarProvider>
        <main className="relative flex-1">
          <WorkspacePageHeader electron />
          <BotPaneView target={target} />
        </main>
      </SidebarProvider>,
      { router: "/" },
    );
    const codingTab = page.getByRole("button", { name: "Coding" });
    const panelToggle = page.getByRole("button", { name: "Toggle agents, questions, and to-dos" });
    const panelRail = page.getByRole("button", { name: "Agents, questions, and to-dos" });
    await expect.element(codingTab).toBeVisible();
    giveHeadersTheDesktopClass(screen.container);
    const tabPlace = centerOf(codingTab.element());
    const titleBarPlace = { x: tabPlace.x, y: 20 };

    expect(windowRegionAt(titleBarPlace)).toBe("drag");
    expect(windowRegionAt(tabPlace)).toBe("no-drag");

    await panelToggle.click();
    await expect.element(panelRail).toBeVisible();
    expect(windowRegionAt(tabPlace)).toBe("drag");

    await panelRail.click();
    await expect.element(codingTab).toBeVisible();
    expect(windowRegionAt(tabPlace)).toBe("no-drag");
  });

  it("leaves an Esc the composer used to the composer, and closes on any other Esc there", async () => {
    useBotPaneStore.setState({ open: true, creation: null });
    await using _screen = await render(
      <SidebarProvider>
        <div className="relative h-96 flex-1">
          <BotPaneView target={target} />
        </div>
      </SidebarProvider>,
      { router: "/" },
    );
    const pane = page.getByRole("dialog", { name: "Bot · environment-laptop" });
    await expect.element(pane).toBeVisible();
    const schema = new Schema({ nodes: { doc: { content: "text*" }, text: {} } });
    // ProseMirror cancels every Esc; the composer also stops the propagation of one it used.
    const focusEditor = (composerUsesEscape: boolean) => {
      const view = new EditorView(pane.element(), {
        state: EditorState.create({ schema }),
        handleKeyDown: (_view, event) => {
          if (!composerUsesEscape || event.key !== "Escape") return false;
          event.stopPropagation();
          return true;
        },
      });
      view.focus();
      return view;
    };

    const usedEscape = focusEditor(true);
    await userEvent.keyboard("{Escape}");
    expect(useBotPaneStore.getState().open).toBe(true);
    usedEscape.destroy();

    focusEditor(false);
    await userEvent.keyboard("{Escape}");
    await expect.element(pane).not.toBeInTheDocument();
    // A caret left in the kept, hidden chat makes every later paint walk all of that chat.
    expect(document.getSelection()?.rangeCount).toBe(0);
  });
});
