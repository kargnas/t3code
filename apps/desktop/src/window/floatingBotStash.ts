import type { FloatingBotStash } from "@t3tools/contracts/ipc";

export function isFloatingBotStash(value: unknown): value is FloatingBotStash {
  if (typeof value !== "object" || value === null) return false;
  const { x, y } = value as { x?: unknown; y?: unknown };
  return (
    (x === "left" || x === "right" || x === null) && (y === "top" || y === "bottom" || y === null)
  );
}
