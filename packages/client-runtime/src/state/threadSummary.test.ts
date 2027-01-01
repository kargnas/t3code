import { botThreadId, EnvironmentId, RunId } from "@t3tools/contracts/baseSchemas";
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
  expect(registry.get(summaryAtom(ref, "en"))).toEqual(summary);
  expect(registry.get(summaryAtom(null, "en"))).toBeNull();

  registry.set(shellAtom, afterRun("run:2"));
  expect(registry.get(summaryAtom(ref, "en"))).toEqual({ type: "none" });
});

it("shows a thread's summary in the language of the app", () => {
  const ref = { environmentId: EnvironmentId.make("env-summary"), threadId: v2ThreadId };
  const shellAtom = Atom.make({
    source: { ...v2ThreadShell, latestRunId: RunId.make("run:1"), visibleItemCount: 2 },
  });
  const configAtom = Atom.make({ environment: { capabilities: { threadSummary: true } } });
  const written = (text: string): ThreadSummaryState => ({
    type: "ready",
    summary: { text, userAction: null },
  });
  const summaryAtom = createThreadSummaryAtoms({
    summaryAtom: Atom.family(({ input }) =>
      Atom.make<AsyncResult.AsyncResult<ThreadSummaryState>>(
        AsyncResult.success(written(`in ${input.language}`)),
      ),
    ),
    serverConfigAtom: () => configAtom,
    threadShellAtom: () => shellAtom,
  });
  const registry = AtomRegistry.make();
  expect(registry.get(summaryAtom(ref, "ko"))).toEqual(written("in ko"));
  expect(registry.get(summaryAtom(ref, "pt-BR"))).toEqual(written("in pt-BR"));
});

it("asks again only for what changes a thread's summary, and never for threads without one", () => {
  const thread = {
    ...v2ThreadShell,
    latestRunId: RunId.make("run:1"),
    status: "completed" as const,
    visibleItemCount: 2,
  };
  const link = (state: "open" | "merged" | null) => ({
    provider: "github" as const,
    host: "github.com",
    repository: "trail/atlas",
    number: 12,
    url: "https://github.com/trail/atlas/pull/12",
    source: "agent" as const,
    linkedAt: "2026-01-01T00:00:00.000Z",
    stack: null,
    snapshot:
      state === null
        ? null
        : {
            state,
            title: "Offline maps",
            headBranch: "offline-maps",
            baseBranch: "main",
            isDraft: false,
            updatedAt: null,
            syncedAt: "2026-01-01T00:00:00.000Z",
          },
  });
  const revision = threadSummaryRevision(thread);
  expect(threadSummaryRevision({ ...thread, title: "Renamed", visibleItemCount: 3 })).toBe(
    revision,
  );
  expect(threadSummaryRevision({ ...thread, latestRunId: RunId.make("run:2") })).not.toBe(revision);

  const opened = threadSummaryRevision({ ...thread, pullRequests: [link(null)] });
  expect(threadSummaryRevision({ ...thread, pullRequests: [link("open")] })).toBe(opened);
  expect(threadSummaryRevision({ ...thread, pullRequests: [link("merged")] })).not.toBe(opened);

  const child = { ...thread.lineage, parentThreadId: v2ThreadId };
  for (const without of [
    { ...thread, status: "running" as const },
    { ...thread, visibleItemCount: 0 },
    { ...thread, id: botThreadId(EnvironmentId.make("env-summary")) },
    { ...thread, lineage: { ...child, relationshipToParent: "subagent" as const } },
    { ...thread, lineage: { ...child, relationshipToParent: "fork" as const, sideChat: true } },
  ]) {
    expect(threadSummaryRevision(without)).toBeNull();
  }
});
