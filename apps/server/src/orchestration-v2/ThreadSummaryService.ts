import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ThreadSummary,
  type ThreadSummaryLanguage,
  type ThreadSummaryState,
} from "@t3tools/contracts/threadSummary";
import { historicalMessage } from "@t3tools/provider-core/server/handoffBudget";
import type { ThreadSummaryMessage } from "@t3tools/provider-core/server/textGeneration";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { threadSummaryRevision } from "@t3tools/shared/threadSummary";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { linkedPullRequestsForClassification } from "./threadDeliveryStatusPullRequests.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

export class ThreadSummaryService extends Context.Service<
  ThreadSummaryService,
  {
    /**
     * The summary of the thread as it stands now. Calls the model only when the thread changed
     * since its last summary in this language and the subscriber stays past `SETTLE_DELAY`; each
     * state of a thread gets one call per language, also when that call fails or several clients ask.
     */
    readonly subscribe: (input: {
      readonly threadId: ThreadId;
      readonly language: ThreadSummaryLanguage | null;
      /** False for a client that may only read; it gets what others caused, in any language. */
      readonly mayGenerate: boolean;
    }) => Stream.Stream<ThreadSummaryState>;
    readonly forget: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/ThreadSummaryService") {}

/** Passing through a thread, or a turn that starts right after another, costs no call. */
const SETTLE_DELAY = "2 seconds";
const RESPONSE_TIMEOUT = "60 seconds";
const GENERATION_CONCURRENCY = 2;

const StoredThreadSummaries = Schema.fromJsonString(
  Schema.Struct({
    revision: Schema.String,
    summaries: Schema.Record(Schema.String, ThreadSummary),
  }),
);
const decodeStored = Schema.decodeUnknownEffect(StoredThreadSummaries);
const encodeStored = Schema.encodeEffect(StoredThreadSummaries);
const storedAs = (language: ThreadSummaryLanguage | null) => language ?? "thread";

const NONE: ThreadSummaryState = { type: "none" };
const WRITING: ThreadSummaryState = { type: "writing" };
const stateOf = (summary: ThreadSummary | null): ThreadSummaryState =>
  summary === null ? NONE : { type: "ready", summary };

/** What was asked and what each turn ended with; the steps in between do not change the outcome. */
function summaryMessages(
  history: Effect.Success<
    ReturnType<ProjectionStore.ProjectionStoreV2Shape["getPullRequestThreadContext"]>
  >["history"],
): ReadonlyArray<ThreadSummaryMessage> {
  const lastReplyByRun = new Map(
    history.flatMap((item) =>
      item.type === "assistant_message" && item.text.trim() !== "" ? [[item.runId, item.id]] : [],
    ),
  );
  return history.flatMap((item): ReadonlyArray<ThreadSummaryMessage> => {
    switch (item.type) {
      case "assistant_message":
        if (item.runId !== null && lastReplyByRun.get(item.runId) !== item.id) return [];
        break;
      case "user_message":
      case "proposed_plan":
      case "error":
      case "run_interrupt_result":
        break;
      default:
        return [];
    }
    const message = historicalMessage(item);
    const text = message?.text.trim();
    if (!message || !text || message.compactionCommand !== undefined) return [];
    return [
      {
        speaker:
          message.role === "assistant" ? "agent" : message.automatedPrompt ? "automation" : "user",
        text,
      },
    ];
  });
}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const scope = yield* Scope.Scope;
  const slots = yield* Semaphore.make(GENERATION_CONCURRENCY);
  // The languages of a thread share its file, and two of them can be written at the same time.
  const files = yield* Semaphore.make(1);
  // The calls for the latest content of each thread, kept after they end: null is a failure, which
  // the same content must not repeat.
  const attempts = new Map<
    ThreadId,
    {
      readonly revision: string;
      readonly summaries: Map<
        ThreadSummaryLanguage | null,
        Deferred.Deferred<ThreadSummary | null>
      >;
    }
  >();

  const filePath = (threadId: ThreadId) =>
    path.join(stateDir, "thread-summaries", `${encodeURIComponent(threadId)}.json`);

  const readStored = (threadId: ThreadId, revision: string) =>
    fileSystem.readFileString(filePath(threadId)).pipe(
      Effect.flatMap(decodeStored),
      Effect.map((stored) => (stored.revision === revision ? stored.summaries : {})),
      Effect.orElseSucceed((): Readonly<Record<string, ThreadSummary>> => ({})),
    );

  const store = Effect.fn("ThreadSummaryService.store")(function* (
    threadId: ThreadId,
    revision: string,
    language: ThreadSummaryLanguage | null,
    summary: ThreadSummary,
  ) {
    // The thread was deleted meanwhile, or a call for its newer content writes the file.
    if (attempts.get(threadId)?.revision !== revision) return;
    const summaries = yield* readStored(threadId, revision);
    yield* writeFileStringAtomically({
      filePath: filePath(threadId),
      contents: yield* encodeStored({
        revision,
        summaries: { ...summaries, [storedAs(language)]: summary },
      }),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
  }, files.withPermits(1));

  const currentRevision = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(
      Effect.map((shell) => (shell === null ? null : threadSummaryRevision(shell))),
      Effect.orElseSucceed(() => null),
    );

  const generate = Effect.fn("ThreadSummaryService.generate")(function* (
    threadId: ThreadId,
    revision: string,
    language: ThreadSummaryLanguage | null,
  ) {
    const shell = yield* threads.getThreadShell(threadId);
    // The thread moved on while this call waited for its turn.
    if (shell === null || threadSummaryRevision(shell) !== revision) return null;
    const project = yield* projects.get(shell.projectId);
    if (Option.isNone(project)) return null;
    const { settings } = resolveProjectSettings(yield* serverSettings.getSettings, shell.projectId);
    const { history } = yield* projectionStore.getPullRequestThreadContext(threadId);
    const messages = summaryMessages(history);
    if (!messages.some((message) => message.speaker === "agent")) return null;
    const summary = yield* textGeneration.generateThreadSummary({
      cwd: project.value.workspaceRoot,
      title: shell.title,
      latestTurn: shell.status,
      messages,
      language,
      linkedPullRequests: linkedPullRequestsForClassification(shell),
      modelSelection: settings.textGenerationModelSelection,
      projectId: shell.projectId,
      responseTimeout: RESPONSE_TIMEOUT,
    });
    yield* store(threadId, revision, language, summary).pipe(Effect.ignore({ log: true }));
    return summary;
  });

  const startedCall = (
    threadId: ThreadId,
    revision: string,
    language: ThreadSummaryLanguage | null,
  ) => {
    const latest = attempts.get(threadId);
    return latest?.revision === revision ? latest.summaries.get(language) : undefined;
  };

  /** Outlives the subscriber: once the call is paid for, the next visit gets its answer. */
  const startGeneration = (
    threadId: ThreadId,
    revision: string,
    language: ThreadSummaryLanguage | null,
  ) =>
    Effect.suspend(() => {
      const started = startedCall(threadId, revision, language);
      if (started) return Effect.succeed(started);
      const summary = Deferred.makeUnsafe<ThreadSummary | null>();
      const latest = attempts.get(threadId);
      if (latest?.revision === revision) latest.summaries.set(language, summary);
      else attempts.set(threadId, { revision, summaries: new Map([[language, summary]]) });
      return slots
        .withPermits(1)(generate(threadId, revision, language))
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Thread summary generation failed", { threadId, cause }).pipe(
              Effect.as(null),
            ),
          ),
          Effect.flatMap((result) => Deferred.succeed(summary, result)),
          Effect.forkIn(scope),
          Effect.as(summary),
        );
    });

  const subscribe: ThreadSummaryService["Service"]["subscribe"] = ({
    threadId,
    language,
    mayGenerate,
  }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const revision = yield* currentRevision(threadId);
        if (revision === null) return Stream.succeed(NONE);
        const stored = yield* readStored(threadId, revision);
        const summary = stored[storedAs(language)];
        if (summary) return Stream.succeed(stateOf(summary));
        if (!mayGenerate) return Stream.succeed(stateOf(Object.values(stored)[0] ?? null));
        const settled = startedCall(threadId, revision, language)
          ? Effect.void
          : Effect.sleep(SETTLE_DELAY);
        return Stream.fromEffect(
          settled.pipe(Effect.andThen(startGeneration(threadId, revision, language))),
        ).pipe(
          Stream.flatMap((summary) =>
            Stream.concat(
              Stream.succeed(WRITING),
              Stream.fromEffect(Deferred.await(summary).pipe(Effect.map(stateOf))),
            ),
          ),
        );
      }).pipe(Effect.withSpan("ThreadSummaryService.subscribe")),
    );

  const forget: ThreadSummaryService["Service"]["forget"] = (threadId) =>
    Effect.suspend(() => {
      attempts.delete(threadId);
      return files.withPermits(1)(fileSystem.remove(filePath(threadId), { force: true }));
    }).pipe(Effect.ignore({ log: true }));

  return ThreadSummaryService.of({ subscribe, forget });
});

export const layer = Layer.effect(ThreadSummaryService, make);
