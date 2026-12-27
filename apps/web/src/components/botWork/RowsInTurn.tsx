import { startTransition, useEffect, useState, type CSSProperties, type ReactNode } from "react";

const ROWS_PER_TURN = 12;

/** For a long list's row: off screen it is skipped, at a height of `rem` until it was drawn once. */
export const skippedRowStyle = (rem: number): CSSProperties => ({
  contentVisibility: "auto",
  containIntrinsicBlockSize: `auto ${rem}rem`,
});

/**
 * A long list's rows, put in the page a few at a time between frames. Put in at once, they would
 * hold up the surface that shows them until the last one is built.
 */
export function RowsInTurn({ children }: { readonly children: ReadonlyArray<ReactNode> }) {
  const [count, setCount] = useState(ROWS_PER_TURN);
  const waiting = count < children.length;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the rows so far are drawn before the next ones are built
  useEffect(() => {
    if (waiting) startTransition(() => setCount(count + ROWS_PER_TURN));
  }, [count, waiting]);
  return children.slice(0, count);
}
