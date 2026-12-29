import { expect, vi } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";

interface TracedLayer {
  readonly tilings?: ReadonlyArray<{ readonly content_scale?: number | string }>;
}

interface TraceEvent {
  readonly name?: string;
  readonly pid?: number;
  readonly args?: {
    readonly elementCount?: number;
    readonly beginData?: { readonly frame?: string };
    readonly data?: { readonly frame?: string; readonly message?: string };
    readonly snapshot?: { readonly active_tree?: { readonly layers?: ReadonlyArray<TracedLayer> } };
  };
}

const PAGE_MARK = "traced page";

/** What Chromium does while `act` runs: how many elements of this page each of its style passes takes. */
export async function tracePage(act: () => Promise<void>): Promise<{
  readonly restyles: ReadonlyArray<number>;
  /** Of all layers. More than the screen's own scale costs time and memory. */
  readonly largestRasterScale: number;
}> {
  const session = cdp();
  const events: TraceEvent[] = [];
  const complete = new Promise<void>((resolve) => {
    session.on("Tracing.tracingComplete", () => resolve());
  });
  session.on("Tracing.dataCollected", ({ value }) => {
    // The protocol's types call every trace event field a string.
    events.push(...(value as ReadonlyArray<TraceEvent>));
  });
  // The browser takes one trace at a time, and another test may be tracing.
  await vi.waitFor(
    () =>
      session.send("Tracing.start", {
        transferMode: "ReportEvents",
        traceConfig: {
          includedCategories: ["devtools.timeline", "cc", "disabled-by-default-cc.debug"],
        },
      }),
    { timeout: 10_000, interval: 100 },
  );
  // The trace also covers the pages of the tests that run beside this one.
  console.timeStamp(PAGE_MARK);
  await act();
  await session.send("Tracing.end");
  await complete;
  const mark = events.find((event) => event.args?.data?.message === PAGE_MARK);
  const frame = mark?.args?.data?.frame;
  expect(frame).toBeDefined();
  const scales = events
    .filter((event) => event.pid === mark?.pid)
    .flatMap((event) => event.args?.snapshot?.active_tree?.layers ?? [])
    .flatMap((layer) => layer.tilings ?? [])
    .map((tiling) => Number(tiling.content_scale));
  expect(scales.length).toBeGreaterThan(0);
  return {
    restyles: events
      .filter(
        (event) => event.name === "UpdateLayoutTree" && event.args?.beginData?.frame === frame,
      )
      .map((event) => event.args?.elementCount ?? 0),
    largestRasterScale: Math.max(...scales),
  };
}
