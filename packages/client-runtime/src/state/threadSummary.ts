import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ExecutionEnvironmentCapabilities,
  ScopedThreadRef,
} from "@t3tools/contracts/environment";
import type {
  SubscribeThreadSummaryInput,
  ThreadSummaryLanguage,
  ThreadSummaryState,
} from "@t3tools/contracts/threadSummary";
import { threadSummaryRevision } from "@t3tools/shared/threadSummary";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { parseThreadKey, threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";

const NO_SUMMARY: ThreadSummaryState = { type: "none" };
const NOT_ASKED: Atom.Atom<ThreadSummaryState | null> = Atom.make(null).pipe(
  Atom.withLabel("thread-summary:not-asked"),
);

/**
 * The summary of the thread as it stands now, in the app's language. Reading the atom is what asks
 * the server for it, and the answer can cost a model call, so pass null while the thread is out of
 * sight. The value is null only then: keep drawing the last one, as the thread can still show for a
 * moment.
 */
export function createThreadSummaryAtoms(options: {
  readonly summaryAtom: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: SubscribeThreadSummaryInput;
  }) => Atom.Atom<AsyncResult.AsyncResult<ThreadSummaryState, unknown>>;
  readonly serverConfigAtom: (environmentId: EnvironmentId) => Atom.Atom<{
    readonly environment: {
      readonly capabilities: Pick<ExecutionEnvironmentCapabilities, "threadSummary">;
    };
  } | null>;
  readonly threadShellAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<Pick<EnvironmentThreadShell, "source"> | null>;
}) {
  // Its own atom, so the shell updates that leave the revision as it is stop here.
  const revisionFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const capabilities = get(options.serverConfigAtom(ref.environmentId))?.environment
        .capabilities;
      const shell = get(options.threadShellAtom(ref));
      return capabilities?.threadSummary === true && shell !== null
        ? threadSummaryRevision(shell.source)
        : null;
    }).pipe(Atom.withLabel(`thread-summary:revision:${key}`));
  });
  const family = Atom.family((languageAndThread: string) => {
    const [language, key]: [ThreadSummaryLanguage, string] = JSON.parse(languageAndThread);
    const { environmentId, threadId } = parseThreadKey(key);
    return Atom.make((get): ThreadSummaryState => {
      const revision = get(revisionFamily(key));
      if (revision === null) return NO_SUMMARY;
      const input = { threadId, revision, language };
      const result = get(options.summaryAtom({ environmentId, input }));
      // Not the last answer: the thread may have moved on while it was out of sight.
      return AsyncResult.getOrElse(result, () => NO_SUMMARY);
    }).pipe(Atom.withLabel(`thread-summary:${language}:${key}`));
  });
  return (ref: ScopedThreadRef | null, language: ThreadSummaryLanguage) =>
    ref === null ? NOT_ASKED : family(JSON.stringify([language, threadKey(ref)]));
}
