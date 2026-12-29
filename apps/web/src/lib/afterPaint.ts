// A window that is out of sight draws no frame to wait for.
const NO_FRAME_MS = 100;

/** Runs each step once the browser has drawn another frame, so that together they hold up none. */
export function afterPaint(...steps: Array<() => void>): () => void {
  let frame = 0;
  let timer = 0;
  const run = () => {
    cancelAnimationFrame(frame);
    steps.shift()?.();
    if (steps.length > 0) wait();
  };
  const wait = () => {
    timer = window.setTimeout(run, NO_FRAME_MS);
    frame = requestAnimationFrame(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(run);
    });
  };
  wait();
  return () => {
    steps.length = 0;
    cancelAnimationFrame(frame);
    window.clearTimeout(timer);
  };
}
