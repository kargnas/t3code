import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ThreadSummary, type ThreadSummaryState } from "@t3tools/contracts/threadSummary";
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
     * since its last summary and the subscriber stays past `SETTLE_DELAY`; each state of a thread
     * gets one call, also when that call fails or several clients ask.
     */
    readonly subscribe: (input: {
      readonly threadId: ThreadId;
      /** False for a client that may only read; it gets a summary someone else already caused. */
      readonly mayGenerate: boolean;
    }) => Stream.Stream<ThreadSummaryState>;
    readonly forget: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/ThreadSummaryService") {}

/** Passing through a thread, or a turn that starts right after another, costs no call. */
const SETTLE_DELAY = "2 seconds";
const RESPONSE_TIMEOUT = "60 seconds";
const GENERATION_CONCURRENCY = 2;

const StoredThreadSummary = Schema.fromJsonString(
  Schema.Struct({ revision: Schema.String, summary: ThreadSummary }),
);
const decodeStored = Schema.decodeUnknownEffect(StoredThreadSummary);
const encodeStored = Schema.encodeEffect(StoredThreadSummary);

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
  // The latest call of each thread, kept after it ends: null is a failure, which the same content
  // must not repeat.
  const attempts = new Map<
    ThreadId,
    { readonly revision: string; readonly summary: Deferred.Deferred<ThreadSummary | null> }
  >();

  const filePath = (threadId: ThreadId) =>
    path.join(stateDir, "thread-summaries", `${encodeURIComponent(threadId)}.json`);

  const readStored = (threadId: ThreadId) =>
    fileSystem.readFileString(filePath(threadId)).pipe(
      Effect.flatMap(decodeStored),
      Effect.orElseSucceed(() => null),
    );

  const currentRevision = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(
      Effect.map((shell) => (shell === null ? null : threadSummaryRevision(shell))),
      Effect.orElseSucceed(() => null),
    );

  const generate = Effect.fn("ThreadSummaryService.generate")(function* (
    threadId: ThreadId,
    revision: string,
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
      linkedPullRequests: linkedPullRequestsForClassification(shell),
      modelSelection: settings.textGenerationModelSelection,
      projectId: shell.projectId,
      responseTimeout: RESPONSE_TIMEOUT,
    });
    // The thread was deleted meanwhile, or a call for its newer content writes the file.
    if (attempts.get(threadId)?.revision !== revision) return summary;
    yield* writeFileStringAtomically({
      filePath: filePath(threadId),
      contents: yield* encodeStored({ revision, summary }),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.ignore({ log: true }),
    );
    return summary;
  });

  /** Outlives the subscriber: once the call is paid for, the next visit gets its answer. */
  const startGeneration = (threadId: ThreadId, revision: string) =>
    Effect.suspend(() => {
      const attempt = attempts.get(threadId);
      if (attempt?.revision === revision) return Effect.succeed(attempt.summary);
      const summary = Deferred.makeUnsafe<ThreadSummary | null>();
      attempts.set(threadId, { revision, summary });
      return slots
        .withPermits(1)(generate(threadId, revision))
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

  const subscribe: ThreadSummaryService["Service"]["subscribe"] = ({ threadId, mayGenerate }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const revision = yield* currentRevision(threadId);
        if (revision === null) return Stream.succeed(NONE);
        const stored = yield* readStored(threadId);
        if (stored?.revision === revision) return Stream.succeed(stateOf(stored.summary));
        if (!mayGenerate) return Stream.succeed(NONE);
        const settled =
          attempts.get(threadId)?.revision === revision ? Effect.void : Effect.sleep(SETTLE_DELAY);
        return Stream.fromEffect(
          settled.pipe(Effect.andThen(startGeneration(threadId, revision))),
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
      return fileSystem.remove(filePath(threadId), { force: true });
    }).pipe(Effect.ignore({ log: true }));

  return ThreadSummaryService.of({ subscribe, forget });
});

export const layer = Layer.effect(ThreadSummaryService, make);
