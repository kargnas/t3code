import { page, userEvent } from "vite-plus/test/browser";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { tracePage } from "../../../test/tracePage";
import { Sidebar, SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from "./sidebar";

function SidebarLayoutProbe() {
  return <p>{useSidebar().isMobile ? "Narrow layout" : "Wide layout"}</p>;
}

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
        {rows}
      </SidebarInset>
    </SidebarProvider>,
    { router: false /* no routes involved */ },
  );
  const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");
  const { restyles } = await tracePage(async () => {
    for (const pressed of ["false", "true"]) {
      await userEvent.click(trigger);
      await expect.element(trigger).toHaveAttribute("aria-pressed", pressed);
    }
  });
  const restyled = restyles.reduce((sum, elements) => sum + elements, 0);
  expect(restyled).toBeGreaterThan(0);
  expect(restyled).toBeLessThan(rows.length / 2);
});

it("does not reopen the narrow sidebar after the window was widened", async () => {
  await page.viewport(504, 892);
  await using screen = await render(
    <SidebarProvider>
      <SidebarTrigger />
      <SidebarLayoutProbe />
    </SidebarProvider>,
    { router: false /* no routes involved */ },
  );
  const trigger = screen.getByRole("button", { name: "Toggle Sidebar" });
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
  await userEvent.click(trigger);
  await expect.element(trigger).toHaveAttribute("aria-pressed", "true");

  await page.viewport(1440, 900);
  await expect.element(screen.getByText("Wide layout")).toBeVisible();
  await page.viewport(504, 892);
  await expect.element(screen.getByText("Narrow layout")).toBeVisible();
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
});
