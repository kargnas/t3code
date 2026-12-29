const QUICK_MS = 500;
const SAME_SPOT_PX = 16;

/**
 * For a press that moves the layout: the quick presses that follow at the same spot, as in a double
 * click, would hit what slid under the pointer.
 */
export function ignoreStrayPresses(press: MouseEvent) {
  const run = new AbortController();
  let last = press;
  let stray = false;
  const onPress = (event: MouseEvent) => {
    if (event.type === "pointerdown") {
      stray =
        event.timeStamp - last.timeStamp <= QUICK_MS &&
        Math.hypot(event.clientX - last.clientX, event.clientY - last.clientY) <= SAME_SPOT_PX;
      if (!stray) run.abort();
    }
    const fromKeyboard = event.type === "click" && event.detail === 0;
    if (!stray || fromKeyboard) return;
    event.preventDefault();
    event.stopPropagation();
    last = event;
  };
  for (const type of ["pointerdown", "mousedown", "click", "dblclick"] as const) {
    (press.view ?? window).addEventListener(type, onPress, { capture: true, signal: run.signal });
  }
}
