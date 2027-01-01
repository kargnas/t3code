import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it, vi } from "@effect/vitest";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { TextGenerationError } from "@t3tools/contracts/git";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ThreadSummaryState } from "@t3tools/contracts/threadSummary";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ThreadSummaryService from "./ThreadSummaryService.ts";

const projectId = ProjectId.make("project:summary");
const threadId = ThreadId.make("thread:summary");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-test",
} as const;

const adapter = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in summary tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const createdAt = "2026-06-20T00:00:00.000Z";
const layerRuntime = Layer.mergeAll(
  ProviderReplayHarness.layerWithRegistry(
    { name: "thread-summary" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
  ProjectStore.layer.pipe(
    Layer.tap((context) =>
      Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
        projects.apply({
          sequence: 0,
          eventId: EventId.make(`created:${projectId}`),
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: createdAt,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.created",
          payload: {
            projectId,
            title: "Project",
            workspaceRoot: "/repo",
            defaultModelSelection: modelSelection,
            scripts: [],
            createdAt,
            updatedAt: createdAt,
          },
        }),
      ).pipe(Effect.provideContext(context)),
    ),
    Layer.provide(layerDatabase),
  ),
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-thread-summary-" }),
  ServerSettings.layerTest(),
).pipe(Layer.provideMerge(NodeServices.layer));

interface Visit {
  readonly mayGenerate?: boolean;
  readonly language?: string;
}

type Reply = (prompt: string) => Effect.Effect<string, TextGenerationError>;

/** A server process: a second one shares the first one's files but none of its memory. */
const startServer = Effect.fn(function* (reply: Reply) {
  const looked = yield* Queue.unbounded<void>();
  const context = yield* Layer.build(
    Layer.fresh(ThreadSummaryService.layer).pipe(
      Layer.provide(
        Layer.effect(
          FileSystem.FileSystem,
          Effect.map(FileSystem.FileSystem, (fileSystem) =>
            FileSystem.FileSystem.of({
              ...fileSystem,
              readFileString: (path, encoding) =>
                fileSystem
                  .readFileString(path, encoding)
                  .pipe(Effect.ensuring(Queue.offer(looked, undefined))),
            }),
          ),
        ),
      ),
      Layer.provide(
        Layer.succeed(
          TextGeneration.TextGeneration,
          TextGenerationOperations.fromRunner("ThreadSummaryTest", (request) =>
            Effect.flatMap(reply(request.prompt), (text) =>
              TextGenerationOperations.decodeJsonReply(
                request,
                "ThreadSummaryTest",
                JSON.stringify({ text, userAction: "" }),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  const open = (visit: Visit = {}) =>
    ThreadSummaryService.ThreadSummaryService.pipe(
      Effect.flatMap((summaries) =>
        Stream.runCollect(
          summaries.subscribe({ threadId, mayGenerate: true, language: null, ...visit }),
        ),
      ),
      Effect.map((states): ReadonlyArray<ThreadSummaryState> => Array.from(states)),
      Effect.provideContext(context),
      Effect.forkScoped,
    );
  return {
    forget: ThreadSummaryService.ThreadSummaryService.pipe(
      Effect.flatMap((summaries) => summaries.forget(threadId)),
      Effect.provideContext(context),
    ),
    /** A visit too short to wait for anything the server does not have yet. */
    glance: Effect.gen(function* () {
      const client = yield* open();
      yield* Queue.take(looked);
      yield* TestClock.adjust("1 second");
      yield* Fiber.interrupt(client);
    }),
    /** What each of the clients sees when they open the thread together and stay. */
    stay: Effect.fn(function* (...visits: ReadonlyArray<Visit>) {
      yield* Queue.clear(looked);
      const fibers = yield* Effect.forEach(visits, open);
      yield* Queue.takeN(looked, visits.length);
      yield* TestClock.adjust("2 seconds");
      return yield* Effect.forEach(fibers, (fiber) => Fiber.join(fiber));
    }),
    /** For a thread whose answer needs no wait. */
    read: (visit?: Visit) => Effect.flatMap(open(visit), (fiber) => Fiber.join(fiber)),
  };
});

const createThread = Effect.flatMap(ThreadManagement.ThreadManagementService, (threads) =>
  threads.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create:summary"),
    threadId,
    projectId,
    title: "Summary thread",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  }),
);

const recordTurn = Effect.fn(function* (
  ordinal: number,
  turn: {
    readonly user: string;
    readonly replies: ReadonlyArray<string>;
    readonly status?: "running";
  },
) {
  const now = yield* DateTime.now;
  const runId = RunId.make(`run:${ordinal}`);
  const providerThreadId = ProviderThreadId.make("provider-thread:summary");
  const base = { threadId, runId, nodeId: null, createdAt: now, updatedAt: now };
  const messages = [
    { role: "user" as const, text: turn.user },
    ...turn.replies.map((text) => ({ role: "assistant" as const, text })),
  ].map((message, index) => ({ ...message, id: MessageId.make(`${runId}:message:${index}`) }));
  const event = `${runId}:${turn.status ?? "completed"}`;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* eventSink.writeWithEffects({
    events: [
      {
        id: EventId.make(`${event}:run`),
        type: "run.created",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId,
          ordinal,
          providerInstanceId: modelSelection.instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: messages[0]!.id,
          status: turn.status ?? "completed",
          activeAttemptId: null,
          rootNodeId: null,
          checkpointId: null,
          contextHandoffId: null,
          requestedAt: now,
          startedAt: now,
          completedAt: turn.status === "running" ? null : now,
        },
      },
      ...messages.flatMap((message, index) => [
        {
          id: EventId.make(`${event}:message:${index}`),
          type: "message.updated" as const,
          threadId,
          runId,
          occurredAt: now,
          payload: {
            ...base,
            id: message.id,
            role: message.role,
            text: message.text,
            attachments: [],
            streaming: false,
            createdBy: "user" as const,
            creationSource: "web" as const,
          },
        },
        {
          id: EventId.make(`${event}:item:${index}`),
          type: "turn-item.updated" as const,
          threadId,
          runId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`${message.id}:item`),
            threadId,
            runId,
            nodeId: null,
            providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: ordinal * 100 + index,
            status: "completed" as const,
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            messageId: message.id,
            text: message.text,
            ...(message.role === "user"
              ? {
                  type: "user_message" as const,
                  createdBy: "user" as const,
                  creationSource: "web" as const,
                  inputIntent: "turn_start" as const,
                  attachments: [],
                }
              : { type: "assistant_message" as const, streaming: false }),
          },
        },
      ]),
    ],
    effects: [],
  });
});

/** The rows that say which files the turn changed; they can land seconds after its last message. */
const recordCheckpoint = Effect.fn(function* (ordinal: number) {
  const now = yield* DateTime.now;
  const runId = RunId.make(`run:${ordinal}`);
  const eventSink = yield* EventSink.EventSinkV2;
  yield* eventSink.writeWithEffects({
    events: [
      {
        id: EventId.make(`${runId}:checkpoint`),
        type: "turn-item.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make(`${runId}:checkpoint`),
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: ordinal * 100 + 99,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "checkpoint",
          checkpointId: CheckpointId.make(`${runId}:checkpoint`),
          scopeId: CheckpointScopeId.make("checkpoint-scope:summary"),
          files: [],
        },
      },
    ],
    effects: [],
  });
});

const ready = (text: string): ThreadSummaryState => ({
  type: "ready",
  summary: { text, userAction: null },
});

describe("ThreadSummaryService", () => {
  it.effect("calls the model once for each state of an open thread", () =>
    Effect.gen(function* () {
      let calls = 0;
      const generate = vi.fn<Reply>(() => Effect.sync(() => `Summary ${(calls += 1)}`));
      const server = yield* startServer(generate);
      yield* createThread;
      assert.deepStrictEqual(yield* server.read(), [{ type: "none" }]);

      yield* recordTurn(1, { user: "Fix the login", replies: ["Looking.", "Fixed it."] });
      assert.deepStrictEqual(yield* server.read({ mayGenerate: false }), [{ type: "none" }]);
      yield* server.glance;
      assert.strictEqual(calls, 0);

      const written: ReadonlyArray<ThreadSummaryState> = [{ type: "writing" }, ready("Summary 1")];
      assert.deepStrictEqual(yield* server.stay({}, {}), [written, written]);
      assert.strictEqual(calls, 1);
      assert.include(generate.mock.calls[0]?.[0], "User: Fix the login\n\nAgent: Fixed it.");

      yield* recordCheckpoint(1);
      const restarted = yield* startServer(generate);
      assert.deepStrictEqual(yield* server.read(), [ready("Summary 1")]);
      assert.deepStrictEqual(yield* restarted.read(), [ready("Summary 1")]);

      yield* recordTurn(2, { user: "Now the logout", replies: ["On it."], status: "running" });
      assert.deepStrictEqual(yield* server.read(), [{ type: "none" }]);
      assert.strictEqual(calls, 1);

      yield* recordTurn(2, { user: "Now the logout", replies: ["On it.", "Done."] });
      assert.deepStrictEqual((yield* server.stay({}))[0]?.at(-1), ready("Summary 2"));
      assert.strictEqual(calls, 2);
    }).pipe(Effect.provide(layerRuntime)),
  );

  it.effect("writes each language a thread is opened in once", () =>
    Effect.gen(function* () {
      const generate = vi.fn<Reply>((prompt) =>
        Effect.succeed(prompt.includes("Korean") ? "로그인을 고쳤습니다." : "Login fixed."),
      );
      const korean = ready("로그인을 고쳤습니다.");
      const english = ready("Login fixed.");
      const server = yield* startServer(generate);
      yield* createThread;
      yield* recordTurn(1, { user: "Fix the login", replies: ["Fixed it."] });

      assert.deepStrictEqual(yield* server.stay({ language: "ko" }, { language: "en" }), [
        [{ type: "writing" }, korean],
        [{ type: "writing" }, english],
      ]);
      const restarted = yield* startServer(generate);
      assert.deepStrictEqual(yield* restarted.read({ language: "ko" }), [korean]);
      assert.deepStrictEqual(yield* restarted.read({ language: "en" }), [english]);
      const readOnly = yield* restarted.read({ language: "fr", mayGenerate: false });
      assert.strictEqual(readOnly[0]?.type, "ready");
      assert.strictEqual(generate.mock.calls.length, 2);

      yield* recordTurn(2, { user: "And now?", replies: ["Works."] });
      assert.deepStrictEqual(yield* server.read({ language: "en", mayGenerate: false }), [
        { type: "none" },
      ]);
    }).pipe(Effect.provide(layerRuntime)),
  );

  it.effect("keeps no file of a thread that is deleted while its summary is written", () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const answer = yield* Deferred.make<string>();
      const server = yield* startServer(() =>
        Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(answer))),
      );
      yield* createThread;
      yield* recordTurn(1, { user: "Fix the login", replies: ["Fixed it."] });
      const client = yield* Effect.forkScoped(server.stay({}));
      yield* Deferred.await(asked);
      yield* server.forget;
      yield* Deferred.succeed(answer, "Too late");
      yield* Fiber.join(client);
      assert.deepStrictEqual(yield* server.read({ mayGenerate: false }), [{ type: "none" }]);
    }).pipe(Effect.provide(layerRuntime)),
  );

  it.effect("does not repeat a failed call until the thread changes", () =>
    Effect.gen(function* () {
      const generate = vi.fn<Reply>(() =>
        Effect.fail(new TextGenerationError({ operation: "test", detail: "Usage limit reached." })),
      );
      const server = yield* startServer(generate);
      yield* createThread;
      yield* recordTurn(1, { user: "Fix the login", replies: ["Fixed it."] });
      const failed: ReadonlyArray<ThreadSummaryState> = [{ type: "writing" }, { type: "none" }];
      assert.deepStrictEqual(yield* server.stay({}), [failed]);
      assert.deepStrictEqual(yield* server.stay({}), [failed]);
      assert.strictEqual(generate.mock.calls.length, 1);

      yield* recordTurn(2, { user: "And now?", replies: ["Works."] });
      yield* server.stay({});
      assert.strictEqual(generate.mock.calls.length, 2);
    }).pipe(Effect.provide(layerRuntime)),
  );
});
