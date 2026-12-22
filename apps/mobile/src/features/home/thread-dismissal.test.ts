import { describe, expect, it, vi } from "vite-plus/test";

import { registerThreadDismissal, withThreadDismissal } from "./thread-dismissal";

describe("thread dismissal", () => {
  it.each([false, "throw"])(
    "restores every dismissed row when the command returns %s",
    async (outcome) => {
      const restore = vi.fn();
      const unregister = ["env:thread", "env:child"].map((key) =>
        registerThreadDismissal(key, () => ({ finished: Promise.resolve(), restore })),
      );
      try {
        const result = withThreadDismissal(
          ["env:thread", "env:child"],
          async () => {
            if (outcome === "throw") throw new Error("Disconnected");
            return outcome;
          },
          Boolean,
        );
        if (outcome === "throw") await expect(result).rejects.toThrow("Disconnected");
        else expect(await result).toBe(false);
        expect(restore).toHaveBeenCalledTimes(2);
      } finally {
        unregister.forEach((stop) => stop());
      }
    },
  );
});
