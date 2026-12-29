import { act, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { useKeptScreen } from "./useKeptScreen";

type Route = { readonly key: string; readonly params: { readonly machine: string } };

function setup(machine: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let made = 0;
  let shown: { screen: number; machine: string } | undefined;
  function Screen({ route }: { readonly route: Route }) {
    const [screen] = useState(() => ++made);
    useLayoutEffect(() => {
      shown = { screen, machine: route.params.machine };
      return () => {
        shown = undefined;
      };
    });
    return null;
  }
  function Host(props: { readonly opened: Route | null; readonly machine: string }) {
    return useKeptScreen({
      opened: props.opened,
      next: { key: "closed", params: { machine: props.machine } },
      render: (route: Route) => <Screen key={route.key} route={route} />,
    }).screen;
  }
  const root = createRoot(document.createElement("div"));
  const render = (opened: Route | null, next = machine) =>
    act(() => root.render(<Host opened={opened} machine={next} />));
  render(null);
  return {
    get shown() {
      return shown;
    },
    open: (key: string) => render({ key, params: { machine } }),
    close: (next?: string) => render(null, next),
    [Symbol.dispose]() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

// Mounting the bot's conversation takes many frames, so a slide that starts with it stutters.
it("opens and closes on one screen, made before the first opening", () => {
  using bot = setup("mac");
  expect(bot.shown).toEqual({ screen: 1, machine: "mac" });
  for (const key of ["first opening", "second opening"]) {
    bot.open(key);
    expect(bot.shown).toEqual({ screen: 1, machine: "mac" });
    bot.close();
    expect(bot.shown).toEqual({ screen: 1, machine: "mac" });
  }
  bot.close("other mac");
  expect(bot.shown).toEqual({ screen: 1, machine: "other mac" });
});
