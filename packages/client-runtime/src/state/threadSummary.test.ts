import { EnvironmentId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ThreadSummaryState } from "@t3tools/contracts/threadSummary";
import { threadSummaryRevision } from "@t3tools/shared/threadSummary";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { v2ThreadId, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { createThreadSummaryAtoms } from "./threadSummary.ts";

it("drops the summary of a thread that moved on while it was out of sight", () => {
  const ref = { environmentId: EnvironmentId.make("env-summary"), threadId: v2ThreadId };
  const afterRun = (run: string) => ({
    source: { ...v2ThreadShell, latestRunId: RunId.make(run), visibleItemCount: 2 },
  });
  const summary: ThreadSummaryState = {
    type: "ready",
    summary: { text: "Fixes the login.", userAction: null },
  };
  const answered = threadSummaryRevision(afterRun("run:1").source);
  const shellAtom = Atom.make(afterRun("run:1"));
  const configAtom = Atom.make({ environment: { capabilities: { threadSummary: true } } });
  const summaryAtom = createThreadSummaryAtoms({
    summaryAtom: Atom.family(({ input }) =>
      Atom.make<AsyncResult.AsyncResult<ThreadSummaryState>>(
        input.revision === answered ? AsyncResult.success(summary) : AsyncResult.initial(true),
      ),
    ),
    serverConfigAtom: () => configAtom,
    threadShellAtom: () => shellAtom,
  });
  const registry = AtomRegistry.make();
  expect(registry.get(summaryAtom(ref))).toEqual(summary);
  expect(registry.get(summaryAtom(null))).toBeNull();

  registry.set(shellAtom, afterRun("run:2"));
  expect(registry.get(summaryAtom(ref))).toEqual({ type: "none" });
});
