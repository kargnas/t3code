import { expect, it, vi } from "vite-plus/test";
import type { NavigationContainerRef } from "@react-navigation/native";

vi.mock("@react-navigation/native", () => ({
  createNavigationContainerRef: () => ({
    current: null as { isReady(): boolean } | null,
    isReady() {
      return this.current?.isReady() ?? false;
    },
    dispatched: [] as Array<unknown>,
    dispatch(action: unknown) {
      this.dispatched.push(action);
    },
    getRootState: () => ({ key: "root" }),
  }),
}));

const {
  attachRootNavigation,
  flushRootNavigationQueue,
  lastNavigationState,
  whenRootNavigationReady,
} = await import("./rootNavigation");

function fakeContainer(state?: object) {
  return {
    isReady: () => true,
    getRootState: () => state,
  } as NavigationContainerRef<ReactNavigation.RootParamList>;
}

it("holds navigation until the container is ready, then runs it once", () => {
  const navigate = vi.fn();
  const failing = vi.fn(() => {
    throw new Error("unknown route");
  });
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  whenRootNavigationReady(failing);
  whenRootNavigationReady(navigate);
  expect(navigate).not.toHaveBeenCalled();

  const detach = attachRootNavigation(fakeContainer());
  flushRootNavigationQueue();
  flushRootNavigationQueue();
  expect(failing).toHaveBeenCalledOnce();
  expect(navigate).toHaveBeenCalledOnce();
  expect(logged).toHaveBeenCalledOnce();

  whenRootNavigationReady(navigate);
  expect(navigate).toHaveBeenCalledTimes(2);
  detach();
  logged.mockRestore();
});

it("remembers the pages of the last container, also past one replaced before it was ready", () => {
  const openPages = { key: "root", index: 1, routes: [{ name: "Home" }, { name: "Thread" }] };
  attachRootNavigation(fakeContainer(openPages))();
  attachRootNavigation(null)();
  attachRootNavigation(fakeContainer())();
  expect(lastNavigationState()).toEqual(openPages);
});
