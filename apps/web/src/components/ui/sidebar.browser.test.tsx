import { cdp, page, userEvent } from "vite-plus/test/browser";
import type { ReactNode } from "react";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { Sidebar, SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from "./sidebar";

it("restores collapsed and expanded desktop state after remounting", async () => {
  await page.viewport(1280, 800);
  const storageKey = "sidebar_persistence_test";
  localStorage.removeItem(storageKey);
  const layout = () => (
    <SidebarProvider storageKey={storageKey}>
      <SidebarTrigger />
    </SidebarProvider>
  );
  {
    await using screen = await render(layout(), { router: false /* no routes involved */ });
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(trigger);
    await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  }
  {
    await using screen = await render(layout(), { router: false /* no routes involved */ });
    const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
    await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(trigger);
  }
  await using screen = await render(layout(), { router: false /* no routes involved */ });
  await expect
    .element(screen.getByRole("button", { name: "Toggle Sidebar" }))
    .toHaveAttribute("aria-pressed", "true");
  localStorage.removeItem(storageKey);
});

interface TraceEvent {
  readonly name?: unknown;
  readonly args?: {
    readonly elementCount?: number;
    readonly beginData?: { readonly frame?: string };
    readonly data?: { readonly frame?: string; readonly message?: string };
  };
}

/** How many elements Chromium restyles in this page while `act` runs. */
async function countRestyledElements(act: () => Promise<void>): Promise<number> {
  const session = cdp();
  const events: TraceEvent[] = [];
  const complete = new Promise<void>((resolve) => {
    session.on("Tracing.tracingComplete", () => resolve());
  });
  session.on("Tracing.dataCollected", ({ value }) => {
    // The protocol's types call every trace event field a string.
    events.push(...(value as ReadonlyArray<TraceEvent>));
  });
  await session.send("Tracing.start", {
    transferMode: "ReportEvents",
    traceConfig: { includedCategories: ["devtools.timeline"] },
  });
  // The trace also covers the pages of the tests that run beside this one.
  const marker = "sidebar restyles";
  console.timeStamp(marker);
  await act();
  await session.send("Tracing.end");
  await complete;
  const frame = events.find((event) => event.args?.data?.message === marker)?.args?.data?.frame;
  expect(frame).toBeDefined();
  return events
    .filter((event) => event.name === "UpdateLayoutTree" && event.args?.beginData?.frame === frame)
    .reduce((sum, event) => sum + (event.args?.elementCount ?? 0), 0);
}

/** The bot pane beside the sidebar: its bridge comes and goes with the sidebar. */
function BesideSidebar({ children }: { children: ReactNode }) {
  const { state } = useSidebar();
  return <div data-bot-pane-bridge={state === "expanded" || undefined}>{children}</div>;
}

// regression: one `peer-data-*` rule, one inherited custom property or one `inert` here restyled every
// message of the open conversation, which froze the window for a quarter of a second per press.
it("opens and closes without restyling the page or the thread list", async () => {
  await page.viewport(1280, 800);
  const rows = Array.from({ length: 400 }, (_, index) => <span key={index}>{index}</span>);
  await using screen = await render(
    <SidebarProvider>
      <Sidebar aria-label="Threads" resizable={{ collapseOnResize: true }}>
        {rows}
      </Sidebar>
      <SidebarInset>
        <SidebarTrigger />
        <BesideSidebar>{rows}</BesideSidebar>
      </SidebarInset>
    </SidebarProvider>,
    { router: false /* no routes involved */ },
  );
  const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
  const restyled = await countRestyledElements(async () => {
    for (const pressed of ["false", "true"]) {
      await userEvent.click(trigger);
      await expect.element(trigger).toHaveAttribute("aria-pressed", pressed);
    }
  });
  expect(restyled).toBeGreaterThan(0);
  expect(restyled).toBeLessThan(rows.length / 2);
});
