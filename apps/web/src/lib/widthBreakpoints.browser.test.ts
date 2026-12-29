import { expect, it } from "vite-plus/test";

import {
  createWidthBreakpoints,
  mediaTextAtWidth,
  WIDE_BREAKPOINTS_ATTRIBUTE,
} from "./widthBreakpoints";

const HOLDS = "(min-width: 0px)";
const FAILS = "(max-width: 0px)";

it.each([
  ["(width >= 40rem)", 639, FAILS],
  ["(width >= 40rem)", 640, HOLDS],
  ["(width < 40rem)", 640, FAILS],
  ["(min-width: 640px)", 640, HOLDS],
  ["(max-width: 640px)", 641, FAILS],
  ["(hover: hover) and (width >= 48rem)", 800, `(hover: hover) and ${HOLDS}`],
  ["(prefers-reduced-motion: reduce)", 10, "(prefers-reduced-motion: reduce)"],
])("reads %s in a window of %ipx as %s", (mediaText, width, expected) => {
  expect(mediaTextAtWidth(mediaText, width)).toBe(expected);
});

it("gives the wide parts and the rest of a document each their own width, and no part a height", () => {
  using stack = new DisposableStack();
  const frame = document.createElement("iframe");
  document.body.append(frame);
  stack.defer(() => frame.remove());
  const target = frame.contentDocument!;
  const style = target.createElement("style");
  // Flat, as a build writes them, and nested, as the dev server does.
  style.textContent = `
    @media (width < 40rem) { .flat { margin-left: 1px } }
    @media (width >= 40rem) { .flat { margin-left: 2px } @media (width < 48rem) { .flat { margin-top: 3px } } }
    .nested { @media (width < 40rem) { margin-left: 1px } @media (width >= 40rem) { margin-left: 2px } }
    @media (height <= 100rem) { .flat { margin-left: 4px !important } }
    .nested { @media (max-height: 100rem) { margin-left: 4px !important } }
  `;
  target.head.append(style);
  target.body.innerHTML = `<p class="flat"></p><p class="nested"></p><div ${WIDE_BREAKPOINTS_ATTRIBUTE}><p class="flat"></p><p class="nested"></p></div>`;
  const breakpoints = createWidthBreakpoints(target);
  breakpoints.refresh();
  const margins = () =>
    Array.from(target.querySelectorAll("p"), (element) => {
      const { marginLeft, marginTop } = frame.contentWindow!.getComputedStyle(element);
      return element.className === "flat" ? [marginLeft, marginTop] : [marginLeft];
    });

  breakpoints.setWidths(444, 785);
  expect(margins()).toEqual([
    ["1px", expect.anything()],
    ["1px"],
    ["2px", expect.anything()],
    ["2px"],
  ]);
  breakpoints.setWidths(785, 700);
  expect(margins()).toEqual([
    ["2px", expect.not.stringMatching(/^3px$/)],
    ["2px"],
    ["2px", "3px"],
    ["2px"],
  ]);
});
