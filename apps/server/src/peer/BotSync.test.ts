// oxlint-disable effecttsgo/node-builtin-import -- node:sqlite and node:fs/promises are used to exercise real WAL SQLite snapshots and file permissions in isolated temp directories. node:http gives a server that a test closes and opens again at one port.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeSqlite from "node:sqlite";
import { makeProviderSession, makeRun, runEvent } from "../../testkit/PersistenceFixtures.ts";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ServerConfig from "../config.ts";
import * as BotLease from "../orchestration-v2/BotLease.ts";
import * as BotMessageReactions from "../orchestration-v2/BotMessageReactions.ts";
import { formatBotPeerRows } from "../orchestration-v2/BotPeerContext.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import {
  importedMessageEvents,
  type ImportedHistoryMessage,
} from "../orchestration-v2/importedHistory.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as Documents from "./botDocuments.ts";
import * as Failover from "./botFailover.ts";
import * as GitSync from "./botGitSync.ts";
import * as ScheduledSync from "./botScheduledSync.ts";
import * as SqliteSnapshot from "./botSqliteSnapshot.ts";
import type { Negotiate } from "./BotNegotiation.ts";
import * as BotSync from "./BotSync.ts";
import * as PeerLinks from "./PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";
import {
  BOT_SQLITE_PATH,
  BOT_SYNC_CANDIDATES_ROUTE,
  BOT_SYNC_PEER_WORK_ROUTE,
  BOT_SYNC_ROUTE,
  BOT_SYNC_STATUS_ROUTE,
  BotSyncPeerWorkResponse,
  type BotQuestionId,
  type BotSyncResult,
} from "@t3tools/contracts/botSync";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  botThreadId,
  EventId,
  type BotMessageReaction,
  type EnvironmentId,
} from "@t3tools/contracts/baseSchemas";
import { ComposerContextId, type ResponseContextRecord } from "@t3tools/contracts/composerContext";
import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  OrchestrationV2Command,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ScheduledTaskError, type ScheduledTask } from "@t3tools/contracts/scheduledTask";

const encodePolicy = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));
const decodePeerWorkResponse = Schema.decodeUnknownEffect(BotSyncPeerWorkResponse);
const a = descriptorOf("env-a", "Laptop");
const b = descriptorOf("env-b", "Desktop");

const replyRecord = (text: string, suffix = ""): ResponseContextRecord => ({
  version: 1,
  kind: "response",
  contextId: ComposerContextId.make("response_report"),
  label: "Report",
  itemId: TurnItemId.make("item:report"),
  author: "user",
  citation: {
    version: 1,
    environmentId: a.environmentId,
    threadId: botThreadId(a.environmentId),
    messageId: MessageId.make("message:report"),
    text,
    start: 0,
    end: text.length,
    prefix: "",
    suffix,
  },
});
const HIDDEN_MEMORY_FILES = [
  "memory/projects/kargnas/.session.json",
  "memory/projects/kargnas/.agents/.session.json",
  "memory/projects/kargnas/.secrets/notes.md",
  "memory/projects/.owner.json",
];
const REPLY_LINK = "[Report](t3-context://v1/response/response_report)";

const open = Effect.fn("test.openBot")(function* (
  dir: string,
  id: EnvironmentId,
  negotiate: Negotiate,
  isPrimary = true,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const root = path.join(dir, "bot");
  const stateDir = path.join(dir, "data");
  yield* fs.makeDirectory(root, { recursive: true });
  const threadId = botThreadId(id);
  const context = yield* EventSink.layer.pipe(
    Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
    Layer.provideMerge(ThreadCommandExecutor.layer),
    Layer.provideMerge(Sqlite.layerFromPath(path.join(stateDir, "statev2.sqlite"))),
    Layer.build,
  );
  const sink = Context.get(context, EventSink.EventSinkV2);
  const store = Context.get(context, ProjectionStore.ProjectionStoreV2);
  const thread = {
    ...idleThreadProjection(liveThreadShell(threadId, { activeRunId: null })).thread,
    worktreePath: root,
  };
  if ((yield* store.getThreadShell(threadId)) === null) {
    yield* sink.write({
      events: [
        {
          id: EventId.make(`create:${id}`),
          type: "thread.created",
          threadId,
          occurredAt: DateTime.makeUnsafe(0),
          payload: thread,
        },
      ],
    });
  }
  /** Writes messages as those of a run that this machine ran. */
  const writeRun = (
    run: OrchestrationV2Run,
    messages: ReadonlyArray<Omit<Parameters<typeof importedMessageEvents>[0], "threadId">>,
  ) => {
    const events = messages
      .flatMap((message) => importedMessageEvents({ ...message, threadId }))
      .map((event): OrchestrationV2DomainEvent => {
        if (event.type === "message.updated") {
          return { ...event, runId: run.id, payload: { ...event.payload, runId: run.id } };
        }
        if (event.type === "turn-item.updated") {
          return { ...event, runId: run.id, payload: { ...event.payload, runId: run.id } };
        }
        return event;
      });
    return sink.write({ events: [runEvent(`run:${run.id}`, "run.created", run), ...events] });
  };
  const say = (
    index: number,
    text: string,
    role: "user" | "assistant" = "user",
    prefix = "test",
    reply?: ResponseContextRecord,
  ) => {
    const now = DateTime.makeUnsafe(index * 1000);
    const run = makeRun(threadId, RunId.make(`local:${index}`), now, { ordinal: index + 1 });
    return writeRun(run, [
      {
        prefix,
        index,
        ...(index === 0 ? { stableKey: "copied" } : {}),
        message: {
          role,
          text,
          createdAt: DateTime.formatIso(now),
          ...(reply ? { context: { version: 1, records: [reply] } } : {}),
        },
      },
    ]);
  };
  const texts = store
    .getThreadSnapshotWindow(threadId, { rowLimit: 20, pruneOffWindowMessages: true })
    .pipe(
      Effect.map(({ projection }) => projection),
      Effect.map((p) => {
        expect(p.runs.every((run) => run.id.startsWith("local:"))).toBe(true);
        expect(p.providerSessions).toHaveLength(0);
        return p.visibleTurnItems
          .flatMap(({ item }) =>
            item.type === "user_message" || item.type === "assistant_message" ? [item.text] : [],
          )
          .sort();
      }),
    );
  const replica = yield* BotSync.makeReplica({
    id,
    dir: stateDir,
    negotiate,
    root,
    ensureThread: Effect.die("unexpected launch"),
    isPrimary,
  }).pipe(Effect.provide(context));
  return {
    context,
    thread,
    writeRun,
    say,
    texts,
    replica,
    stateDir,
    root,
    file: (name: string) => path.join(root, name),
  };
});

function makeInMemoryScheduledTasks(initial: ReadonlyArray<ScheduledTask> = []) {
  const tasks = new Map<ScheduledTaskId, ScheduledTask>(initial.map((task) => [task.id, task]));
  const service: ScheduledTaskService.ScheduledTaskService["Service"] = {
    list: () => Effect.succeed({ tasks: [...tasks.values()], timeZone: "UTC" }),
    find: (id) => Effect.succeed(tasks.get(id) ?? null),
    findSettled: (id) => Effect.succeed(tasks.get(id) ?? null),
    subscribeList: () => Effect.die("unused") as never,
    upsert: (input) =>
      Effect.sync(() => {
        const id = input.id ?? ScheduledTaskId.make("scheduled-task:new");
        const now = "2026-12-20T12:00:00.000Z";
        const schedule =
          input.schedule.type === "webhook"
            ? { type: "webhook" as const, signature: null }
            : input.schedule;
        const saved: ScheduledTask = {
          id,
          title: input.title,
          prompt: input.prompt,
          enabled: input.enabled,
          schedule,
          projectId: input.projectId,
          threadId: input.threadId ?? null,
          threadMode: input.threadMode ?? "continue",
          sendMode: input.sendMode ?? "queue",
          workspaceStrategy: input.workspaceStrategy,
          modelSelection: input.modelSelection,
          runtimeMode: input.runtimeMode,
          interactionMode: input.interactionMode,
          createdBy: input.createdBy ?? "user",
          creationSource: input.creationSource ?? "server",
          createdAt: tasks.get(id)?.createdAt ?? now,
          updatedAt: now,
          nextRunAt: input.enabled ? "2026-12-21T00:00:00.000Z" : null,
          lastRunAt: tasks.get(id)?.lastRunAt ?? null,
          lastRunStatus: tasks.get(id)?.lastRunStatus ?? "never",
          lastRunError: null,
          runCount: tasks.get(id)?.runCount ?? 0,
          ...(input.gateScript ? { gateScript: input.gateScript } : {}),
        };
        tasks.set(id, saved);
        return { task: saved };
      }),
    setEnabled: ({ id, enabled }) =>
      Effect.sync(() => {
        const existing = tasks.get(id)!;
        const next = { ...existing, enabled };
        tasks.set(id, next);
        return { task: next };
      }),
    delete: ({ id }) =>
      Effect.sync(() => {
        tasks.delete(id);
        return { id };
      }),
    deleteForThread: () => Effect.void,
    moveThreadTasks: () => Effect.void,
    runNow: () => Effect.die("unused") as never,
    rotateWebhookToken: () => Effect.die("unused") as never,
    listWebhookDeliveries: () => Effect.die("unused") as never,
    getWebhookDelivery: () => Effect.die("unused") as never,
    triggerWebhook: () => Effect.die("unused") as never,
  };
  return { tasks, layer: Layer.succeed(ScheduledTaskService.ScheduledTaskService, service) };
}

function makeScratchFoldersLayer(projectId: ProjectId, root: string) {
  return Layer.succeed(ManagedProjectFolders.ManagedProjectFolders, {
    scratchRoot: Effect.succeedSome(root),
    botFolder: Effect.succeedSome(root),
    isScratchProject: (id: ProjectId) => Effect.succeed(id === projectId),
    ensureScratchProject: Effect.succeed({ projectId, workspaceRoot: root }),
    folderForThread: () => Effect.succeed(root),
    ensureProjectFolder: () => Effect.succeed(root),
    folderExists: () => Effect.succeed(true),
  } as unknown as ManagedProjectFolders.ManagedProjectFolders["Service"]);
}

/** An HTTP server that a test unplugs, as when its machine is off, and plugs in again. */
const pluggableServer = Effect.gen(function* () {
  const server = NodeHttp.createServer();
  const context = yield* Layer.build(
    NodeHttpServer.layer(() => server, { port: 0, host: "127.0.0.1" }),
  );
  const address = server.address();
  const port = typeof address === "object" ? address?.port : undefined;
  const setPluggedIn = (pluggedIn: boolean) =>
    Effect.callback<void>((resume) => {
      const done = () => resume(Effect.void);
      if (server.listening === pluggedIn) return done();
      if (pluggedIn) return void server.listen(port, "127.0.0.1", done);
      server.close(done);
      server.closeAllConnections();
    });
  yield* Effect.addFinalizer(() => setPluggedIn(true));
  return { context, setPluggedIn };
});

/** A clock that a test moves ahead. */
const makeSkewedClock = Effect.gen(function* () {
  const real = yield* Clock.Clock;
  let offsetMs = 0;
  const nanos = (value: bigint) => value + BigInt(offsetMs) * 1_000_000n;
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => real.currentTimeMillisUnsafe() + offsetMs,
    currentTimeMillis: Effect.sync(() => real.currentTimeMillisUnsafe() + offsetMs),
    currentTimeNanosUnsafe: () => nanos(real.currentTimeNanosUnsafe()),
    currentTimeNanos: Effect.sync(() => nanos(real.currentTimeNanosUnsafe())),
    monotonicTimeNanosUnsafe: () => nanos(real.monotonicTimeNanosUnsafe()),
    monotonicTimeNanos: Effect.sync(() => nanos(real.monotonicTimeNanosUnsafe())),
    sleep: (duration) => real.sleep(duration),
  };
  return {
    clock,
    now: () => DateTime.makeUnsafe(clock.currentTimeMillisUnsafe()),
    nowIso: () => DateTime.formatIso(DateTime.makeUnsafe(clock.currentTimeMillisUnsafe())),
    advance: (ms: number) => Effect.sync(() => void (offsetMs += ms)),
  };
});

const botRoutine = (
  id: EnvironmentId,
  projectId: ProjectId,
  over: Partial<ScheduledTask> = {},
): ScheduledTask => ({
  id: ScheduledTaskId.make("scheduled-task:routine"),
  title: "Bot routine",
  prompt: "Check bot tasks",
  enabled: true,
  schedule: { type: "interval", everyMs: 300_000 },
  projectId,
  threadId: botThreadId(id),
  threadMode: "continue",
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: DEFAULT_MODEL },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-12-20T01:00:00.000Z",
  updatedAt: "2026-12-20T01:00:00.000Z",
  nextRunAt: "2026-12-21T01:00:00.000Z",
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
  ...over,
});

/**
 * Two machines with real links, databases, state files, and bot folders. Env-a leads and has a
 * routine. A turn runs until it is stopped.
 */
const openPair = Effect.fn("test.openPair")(function* (
  options: {
    readonly links?: "both" | "a-to-b" | "b-to-a";
    readonly paired?: boolean;
    readonly negotiate?: Negotiate;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const time = yield* makeSkewedClock;
  const negotiate: Negotiate =
    options.negotiate ?? (() => Effect.succeed({ accept: true, summary: "merged", question: "" }));

  const boot = Effect.fnUntraced(function* (descriptor: typeof a, isPrimary: boolean) {
    const id = descriptor.environmentId;
    const threadId = botThreadId(id);
    const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const bot = yield* open(dir, id, negotiate, isPrimary);
    const store = Context.get(bot.context, ProjectionStore.ProjectionStoreV2);
    const sink = Context.get(bot.context, EventSink.EventSinkV2);
    const linkContext = yield* Layer.build(layerLinkingEnvironment(descriptor));
    const projectId = ProjectId.make(`scratch-${id}`);

    const readRuns = Effect.map(store.getThreadRecords(threadId, ["runs"]), ({ runs }) => runs);
    const isActive = (run: { readonly status: string }) =>
      run.status === "running" || run.status === "waiting";
    let written = 0;
    const messageEvent = (
      run: OrchestrationV2Run,
      text: string,
      message: Partial<OrchestrationV2ConversationMessage> = {},
    ): OrchestrationV2DomainEvent => {
      const at = time.now();
      const messageId = message.id ?? run.userMessageId;
      return {
        id: EventId.make(`written:${messageId}`),
        type: "message.updated",
        threadId,
        runId: run.id,
        occurredAt: at,
        payload: {
          id: messageId,
          threadId,
          runId: run.id,
          nodeId: null,
          role: "user",
          text,
          attachments: [],
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: at,
          updatedAt: at,
          ...message,
        },
      };
    };
    const addRun = Effect.fnUntraced(function* (
      text: string,
      over: Parameters<typeof makeRun>[3] = {},
      message: Partial<OrchestrationV2ConversationMessage> = {},
    ) {
      const at = time.now();
      written += 1;
      const run = makeRun(threadId, RunId.make(`local:${id}:${written}`), at, {
        ordinal: 100 + written,
        userMessageId: message.id ?? MessageId.make(`message:${id}:${written}`),
        ...over,
      });
      yield* sink.write({
        events: [
          runEvent(`run:${id}:${written}`, "run.created", run),
          messageEvent(run, text, message),
        ],
      });
      return run;
    });
    /** A turn as the user sees it. Without an answer it still runs. */
    const converse = Effect.fnUntraced(function* (
      prompt: string,
      answer: string | null,
      sender?: ImportedHistoryMessage["sender"],
    ) {
      const at = time.now();
      const createdAt = DateTime.formatIso(at);
      written += 1;
      const run = makeRun(threadId, RunId.make(`local:${id}:${written}`), at, {
        ordinal: 100 + written,
        status: answer === null ? "running" : "completed",
      });
      const messages: ImportedHistoryMessage[] = [
        { role: "user", text: prompt, createdAt, ...(sender && { sender }) },
        ...(answer === null ? [] : [{ role: "assistant" as const, text: answer, createdAt }]),
      ];
      yield* bot.writeRun(
        run,
        messages.map((message, at) => ({
          prefix: "test",
          index: 1_000 * run.ordinal + at,
          message,
        })),
      );
      return run;
    });
    const endRun = (
      run: OrchestrationV2Run,
      status: "running" | "interrupted" | "cancelled" | "rolled_back",
    ) =>
      sink.write({
        events: [
          runEvent(`${status}:${run.id}`, "run.updated", {
            ...run,
            status,
            completedAt: status === "running" ? null : time.now(),
          }),
        ],
      });
    const turns = Effect.map(
      store.getThreadRecords(threadId, ["runs", "messages"]),
      ({ runs, messages }) => {
        const texts = new Map(messages.map((message) => [message.id, message.text]));
        return runs.flatMap((run) => {
          const text = texts.get(run.userMessageId);
          return text === undefined ? [] : [`${text}: ${run.status}`];
        });
      },
    );

    const session = makeProviderSession(ProviderSessionId.make(`session:${id}`), time.now());
    const sessionEvent = { threadId, occurredAt: time.now() };
    /** The provider's process, which can start a turn of its own. */
    yield* sink.write({
      events: [
        {
          ...sessionEvent,
          id: EventId.make(`attached:${session.id}`),
          type: "provider-session.attached",
          payload: session,
        },
      ],
    });
    const hasProcess = Effect.map(
      store.getThreadRecords(threadId, ["providerSessions"]),
      ({ providerSessions }) => providerSessions.length > 0,
    );

    const schedules = makeInMemoryScheduledTasks(isPrimary ? [botRoutine(id, projectId)] : []);
    /** How often the next calls fail. */
    const failing = { setEnabled: 0, upsert: 0, interrupt: 0 };
    const ranNow: string[] = [];
    const refuse = (message: string) => Effect.fail(new ScheduledTaskError({ message }));
    const layerSchedules = Layer.effect(
      ScheduledTaskService.ScheduledTaskService,
      Effect.map(ScheduledTaskService.ScheduledTaskService, (service) => ({
        ...service,
        setEnabled: (input: { readonly id: ScheduledTaskId; readonly enabled: boolean }) =>
          Effect.suspend(() => {
            if (failing.setEnabled > 0) {
              failing.setEnabled -= 1;
              return refuse("database is locked");
            }
            const task = schedules.tasks.get(input.id)!;
            const { schedule } = task;
            if (input.enabled && schedule.type === "once" && schedule.runAt <= time.nowIso()) {
              return refuse("The run time has passed.");
            }
            const next = { ...task, enabled: input.enabled, updatedAt: time.nowIso() };
            schedules.tasks.set(input.id, next);
            return Effect.succeed({ task: next });
          }),
        upsert: (input: Parameters<typeof service.upsert>[0]) =>
          Effect.suspend(() => {
            if (failing.upsert > 0) {
              failing.upsert -= 1;
              return refuse("database is locked");
            }
            return service.upsert(input);
          }),
        runNow: (input: { readonly id: ScheduledTaskId }) =>
          Effect.sync(() => {
            const task = { ...schedules.tasks.get(input.id)!, lastRunAt: time.nowIso() };
            schedules.tasks.set(input.id, task);
            ranNow.push(task.prompt);
            return { task, threadId: null };
          }),
      })),
    ).pipe(Layer.provide(schedules.layer));

    let selections = 0;
    const selectModel = (modelSelection: ModelSelection) =>
      sink.write({
        events: [
          {
            id: EventId.make(`model:${id}:${(selections += 1)}`),
            type: "thread.model-selection-updated",
            threadId,
            occurredAt: time.now(),
            payload: { ...bot.thread, modelSelection },
          },
        ],
      });
    /** The models that the machine does not have. */
    const lacks = new Set<string>();
    const sent = new Map<string, ThreadManagement.ThreadManagementSendInput>();
    const stopped: string[] = [];
    const threads = {
      sendToThread: (input: ThreadManagement.ThreadManagementSendInput) =>
        Effect.gen(function* () {
          if (sent.has(input.commandId)) return;
          sent.set(input.commandId, input);
          const status = (yield* readRuns).some(isActive) ? "queued" : "running";
          yield* addRun(input.text, { status }, { id: input.messageId });
        }),
      interruptThread: () =>
        Effect.gen(function* () {
          if (failing.interrupt > 0) {
            failing.interrupt -= 1;
            return yield* refuse("the provider does not answer");
          }
          const run = (yield* readRuns).find(isActive);
          if (run === undefined) return;
          stopped.push(run.id);
          yield* endRun(run, "interrupted");
        }),
      dispatch: (command: OrchestrationV2Command) =>
        Effect.gen(function* () {
          const runs = yield* readRuns;
          if (command.type === "queued-run.cancel") {
            const run = runs.find((candidate) => candidate.id === command.runId);
            if (run?.status === "queued") return yield* endRun(run, "cancelled");
          }
          if (command.type === "provider-session.detach" && !runs.some(isActive)) {
            const { providerSessionId } = command;
            return yield* sink.write({
              events: [
                {
                  ...sessionEvent,
                  id: EventId.make(command.commandId),
                  type: "provider-session.detached",
                  payload: { providerSessionId, detachedAt: time.now() },
                },
              ],
            });
          }
          if (command.type === "thread.model-selection.set") {
            return yield* selectModel(command.modelSelection);
          }
          return yield* Effect.die(`unexpected ${command.type}`);
        }),
    };
    const startWaitingRun = Effect.gen(function* () {
      const runs = yield* readRuns;
      const next = runs.find((run) => run.status === "queued" && run.queueHeld !== true);
      if (next === undefined || runs.some(isActive) || (yield* lease.isOver(threadId))) return;
      yield* endRun(next, "running");
    });

    const layerLease = Layer.fresh(BotLease.layer).pipe(
      Layer.provide(
        Layer.succeed(ServerConfig.ServerConfig, {
          stateDir: bot.stateDir,
        } as ServerConfig.ServerConfig["Service"]),
      ),
    );
    let lease = Context.get(yield* Layer.build(layerLease), BotLease.BotLease);
    const start = Effect.suspend(() =>
      BotSync.make({
        stateDir: bot.stateDir,
        botFolder: Effect.succeedSome(bot.root),
        negotiate,
        ensureThread: Effect.void,
        hasModel: ({ model }) => Effect.sync(() => !lacks.has(model)),
        startWaitingRun,
        autoStartMonitor: false,
      }).pipe(Effect.provideService(BotLease.BotLease, lease)),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeedContext(linkContext),
          Layer.succeedContext(bot.context),
          layerSchedules,
          makeScratchFoldersLayer(projectId, bot.root),
          Layer.succeed(
            ThreadManagement.ThreadManagementService,
            threads as unknown as ThreadManagement.ThreadManagementService["Service"],
          ),
          FetchHttpClient.layer,
        ),
      ),
      Effect.provideService(Clock.Clock, time.clock),
    );
    let service = yield* start;
    const call = <A, E>(run: (current: typeof service) => Effect.Effect<A, E>) =>
      Effect.suspend(() => run(service)).pipe(Effect.provideService(Clock.Clock, time.clock));

    /** Runs before a request of the type reaches the machine. A failure is the answer then. */
    const before: Record<string, Effect.Effect<void, BotSync.Refused>> = {};
    const server = yield* pluggableServer;
    const peer = yield* servePeer(
      descriptor,
      Layer.empty,
      BotSync.route.pipe(
        Layer.provide(
          Layer.succeed(
            BotSync.BotSync,
            BotSync.BotSync.of({
              ...service,
              accept: (caller, request) =>
                Effect.suspend(() => before[request.type] ?? Effect.void).pipe(
                  Effect.andThen(call((current) => current.accept(caller, request))),
                ),
            }),
          ),
        ),
      ),
    ).pipe(Effect.provide(server.context));

    return {
      id,
      projectId,
      bot,
      links: Context.get(linkContext, PeerLinks.PeerLinks),
      peer,
      before,
      failing,
      stopped,
      hasProcess,
      lacks,
      selectModel,
      model: Effect.map(store.getThreadShell(threadId), (shell) => shell?.modelSelection),
      converse,
      addRun,
      steer: (run: OrchestrationV2Run, text: string) =>
        sink.write({
          events: [messageEvent(run, text, { id: MessageId.make(`steer:${run.id}`) })],
        }),
      endRun,
      turns,
      sent: () => [...sent.values()],
      tasks: schedules.tasks,
      routines: () =>
        [...schedules.tasks.values()].map(
          (task) => `${task.prompt}: ${task.enabled ? "on" : "off"}`,
        ),
      ranNow,
      setPluggedIn: server.setPluggedIn,
      restart: Effect.gen(function* () {
        lease = Context.get(yield* Layer.build(layerLease), BotLease.BotLease);
        service = yield* start;
      }),
      /** Whether a run of the bot would start here now. */
      mayStart: call(() => Effect.map(lease.isOver(threadId), (isOver) => !isOver)),
      check: call((current) => current.runMonitorTick()),
      status: call((current) => current.getStatus()),
      move: (input: Parameters<typeof service.failover>[0]) =>
        call((current) => current.failover(input)),
      syncNow: call((current) => current.syncNow()),
      ignore: (questionId: BotQuestionId) =>
        call((current) => current.ignoreQuestion({ questionId })),
      closeTodo: (todoId: string) => call((current) => current.closeTodos({ todoIds: [todoId] })),
      /** The next change of the bot's lists that clients of the machine hear of. */
      listsChange: Effect.suspend(() => Stream.runHead(service.questionChanges)),
      unpair: call((current) => current.unpair()),
      pairWith: (peerEnvironmentId: EnvironmentId, preferredPrimaryId: EnvironmentId = id) =>
        call((current) => current.pair({ peerEnvironmentId, preferredPrimaryId })),
      read: (name: string) => fs.readFileString(bot.file(name)),
      write: (name: string, text: string) => fs.writeFileString(bot.file(name), text),
      remove: (name: string) => fs.remove(bot.file(name)),
    };
  });

  const hostA = yield* boot(a, true);
  const hostB = yield* boot(b, false);
  const roles = Effect.all([hostA.status, hostB.status]).pipe(
    Effect.map((statuses) => statuses.map(({ role }) => role)),
  );
  const links = options.links ?? "both";
  if (links !== "b-to-a") yield* linkTo(hostA.links, hostB.peer, "full-access");
  if (links !== "a-to-b") yield* linkTo(hostB.links, hostA.peer, "full-access");
  if (options.paired !== false) {
    if (links === "b-to-a") yield* hostB.pairWith(hostA.id, hostA.id);
    else yield* hostA.pairWith(hostB.id);
    yield* hostA.check;
    yield* hostB.check;
    expect(yield* roles).toEqual(["primary", "standby"]);
  }
  /** The checks of both machines, half a minute later, as often as asked. */
  const settle = Effect.fnUntraced(function* (rounds = 2) {
    for (let round = 0; round < rounds; round += 1) {
      yield* time.advance(30_000);
      yield* hostA.check;
      yield* hostB.check;
    }
  });
  return { a: hostA, b: hostB, roles, time, settle };
});
const layerPair = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const runHere = { action: "promote-local" } as const;
const takeOver = { action: "promote-local", force: true } as const;
const moveToBackup = { action: "handover-to-peer" } as const;

it.live(
  "joins offline bot branches, full operational files, WAL SQLite snapshots and scheduled tasks over one approved link",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dirA = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const dirB = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const prompts: string[] = [];
      let behavior: "accept" | "disagree" | "unavailable" = "accept";
      const propose: Negotiate = (prompt) =>
        Effect.gen(function* () {
          prompts.push(prompt);
          if (behavior === "unavailable") return yield* new BotSync.Refused();
          return {
            accept: behavior === "accept" && prompts.length > 2,
            summary: "A done",
            question: "",
          };
        });
      const review: Negotiate = (prompt) =>
        Effect.sync(() => {
          prompts.push(prompt);
          return { accept: false, summary: "A and B done", question: "Which color?" };
        });
      const lost = new Set([1, 2]);
      const botTaskId = ScheduledTaskId.make("scheduled-task:bot-daily");
      const otherTaskId = ScheduledTaskId.make("scheduled-task:project-only");
      const scratchA = ProjectId.make("scratch-a");
      const scratchB = ProjectId.make("scratch-b");
      const schedulesA = makeInMemoryScheduledTasks([
        {
          id: botTaskId,
          title: "Daily tidy",
          prompt: "Tidy bot memory",
          enabled: true,
          schedule: { type: "fixed_time", timeOfDay: "09:00" },
          projectId: scratchA,
          threadId: botThreadId(a.environmentId),
          threadMode: "continue",
          sendMode: "queue",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: DEFAULT_MODEL },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "user",
          creationSource: "web",
          createdAt: "2026-12-20T01:00:00.000Z",
          updatedAt: "2026-12-20T01:00:00.000Z",
          nextRunAt: "2026-12-21T09:00:00.000Z",
          lastRunAt: null,
          lastRunStatus: "never",
          lastRunError: null,
          runCount: 0,
        },
        {
          id: otherTaskId,
          title: "Non-bot task",
          prompt: "Keep local",
          enabled: true,
          schedule: { type: "interval", everyMs: 600_000 },
          projectId: ProjectId.make("proj-other"),
          threadId: null,
          threadMode: "new_thread",
          sendMode: "queue",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: DEFAULT_MODEL },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "user",
          creationSource: "web",
          createdAt: "2026-12-20T01:00:00.000Z",
          updatedAt: "2026-12-20T01:00:00.000Z",
          nextRunAt: "2026-12-21T09:00:00.000Z",
          lastRunAt: null,
          lastRunStatus: "never",
          lastRunError: null,
          runCount: 0,
        },
      ]);
      const schedulesB = makeInMemoryScheduledTasks();

      const round = (restart: boolean) =>
        Effect.scoped(
          Effect.gen(function* () {
            const left = yield* open(dirA, a.environmentId, propose, true);
            const right = yield* open(dirB, b.environmentId, review, false);
            const folder = right.file("");
            const peer = yield* servePeer(
              b,
              Layer.empty,
              BotSync.route.pipe(
                Layer.provide(
                  Layer.effect(
                    BotSync.BotSync,
                    BotSync.make({
                      stateDir: path.join(dirB, "data"),
                      botFolder: Effect.succeedSome(folder),
                      negotiate: review,
                      ensureThread: Effect.void,
                      autoStartMonitor: false,
                    }).pipe(
                      Effect.map((service) =>
                        BotSync.BotSync.of({
                          ...service,
                          accept: (caller, request) =>
                            service.accept(caller, request).pipe(
                              Effect.filterOrFail(
                                () => request.type !== "review" || !lost.delete(request.round),
                                () => new BotSync.Refused(),
                              ),
                            ),
                        }),
                      ),
                    ),
                  ).pipe(
                    Layer.provide(
                      Layer.mergeAll(
                        schedulesB.layer,
                        makeScratchFoldersLayer(scratchB, right.root),
                        layerLinkingEnvironment(b),
                        FetchHttpClient.layer,
                        Layer.succeedContext(right.context),
                      ),
                    ),
                  ),
                ),
              ),
            );
            const links = yield* PeerLinks.PeerLinks;
            yield* linkTo(links, peer, "full-access");
            const sync = left.replica.sync(b.environmentId).pipe(
              Effect.flatMap((left) => left ?? Effect.void),
              Effect.provide(
                Layer.mergeAll(
                  FetchHttpClient.layer,
                  schedulesA.layer,
                  makeScratchFoldersLayer(scratchA, left.root),
                ),
              ),
            );
            expect(yield* Effect.flip(sync)).toBeDefined();
            const sessionId = (yield* peer.linkedSessions)[0]!.sessionId;
            const policyFile = path.join(dirB, "data", "bot-sync.jsonc");
            const approve = (sessionId: string) =>
              fs.writeFileString(
                policyFile,
                encodePolicy({
                  folder,
                  inbound: [{ environmentId: a.environmentId, sessionId }],
                  outbound: [],
                }),
              );
            yield* approve("wrong-session");
            expect(yield* Effect.flip(sync)).toBeInstanceOf(BotSync.Refused);
            yield* approve(sessionId);

            if (!restart) {
              yield* left.say(0, "common");
              yield* right.say(0, "common");
              yield* right.say(1, "before pairing");
              for (const name of ["note.md", "delete.txt", "keep.txt", "draft.txt"]) {
                yield* fs.writeFileString(left.file(name), "base");
              }
              yield* fs.makeDirectory(left.file(".claude"), { recursive: true });
              yield* fs.makeDirectory(left.file("prompts"), { recursive: true });
              yield* fs.makeDirectory(left.file("scripts"), { recursive: true });
              yield* fs.makeDirectory(left.file("workspace/tracking"), { recursive: true });
              yield* fs.makeDirectory(left.file("workspace/backup"), { recursive: true });
              for (const repository of [".agents", ".secrets"]) {
                yield* fs.makeDirectory(left.file(`memory/projects/kargnas/${repository}`), {
                  recursive: true,
                });
              }

              // Operational bot files that MUST sync
              yield* fs.writeFileString(left.file("AGENTS.md"), "# Bot rules");
              yield* fs.writeFileString(
                left.file("TODO.json"),
                JSON.stringify([{ id: "t1", status: "open" }]),
              );
              yield* fs.writeFileString(
                left.file("QUESTIONS.json"),
                JSON.stringify({ version: 1, questions: [] }),
              );
              yield* fs.writeFileString(left.file("prompts/work.yml"), "mode: autonomous\n");
              yield* fs.writeFileString(
                left.file("memory/projects/kargnas/.agents/MEMORY.md"),
                "- [Skills](skills.md)\n",
              );
              yield* fs.writeFileString(
                left.file(".claude/hooks.mjs"),
                "export const check = ({ token }) => ({ token: Boolean(token) });\n",
              );
              yield* fs.writeFileString(left.file(".claude/settings.json"), '{"hooks":{}}\n');
              const watchScript =
                "#!/usr/bin/env node\n" +
                "const header = (peer) => `Bearer ${readToken(peer)}`;\n" +
                "const auth = (token) => `Bearer ${token}`;\n";
              yield* fs.writeFileString(left.file("scripts/watch.mjs"), watchScript);
              yield* Effect.promise(() => NodeFSP.chmod(left.file("scripts/watch.mjs"), 0o755));

              // Machine-local / secret files that MUST NOT sync
              yield* fs.writeFileString(left.file(".env"), "SECRET_VAL=private");
              yield* fs.writeFileString(left.file(".claude/settings.local.json"), '{"local":true}');
              yield* fs.writeFileString(
                left.file("workspace/tracking/.watch-session.json"),
                '{"sid":"1"}',
              );
              yield* fs.writeFileString(left.file("workspace/backup/old.json"), "skip");
              for (const name of HIDDEN_MEMORY_FILES) {
                yield* fs.writeFileString(left.file(name), "{}");
              }
              yield* fs.writeFileString(left.file("key.txt"), "api_key=private");
              yield* fs.writeFileString(
                left.file("scripts/leaked.mjs"),
                "const key = 'sk-1234567890abcdef';\n",
              );
              yield* fs.symlink(dirB, left.file("outside"));

              // Live WAL-mode SQLite database with active uncheckpointed writes
              const leftDb = new NodeSqlite.DatabaseSync(left.file(BOT_SQLITE_PATH));
              leftDb.exec(
                "PRAGMA journal_mode=WAL; CREATE TABLE todos(id TEXT PRIMARY KEY, text TEXT); INSERT INTO todos VALUES ('t1', 'failover ready');",
              );
              try {
                yield* sync;
              } finally {
                leftDb.close();
              }

              expect(yield* right.texts).toEqual(["before pairing", "common"]);
              expect(yield* left.texts).toEqual(yield* right.texts);
              expect(prompts).toHaveLength(0);
              expect(yield* fs.readFileString(right.file("note.md"))).toBe("base");
              expect(yield* fs.readFileString(right.file("AGENTS.md"))).toBe("# Bot rules");
              expect(yield* fs.readFileString(right.file("TODO.json"))).toContain('"t1"');
              expect(yield* fs.readFileString(right.file("QUESTIONS.json"))).toContain(
                '"version":1',
              );
              expect(yield* fs.readFileString(right.file("prompts/work.yml"))).toBe(
                "mode: autonomous\n",
              );
              expect(
                yield* fs.readFileString(right.file("memory/projects/kargnas/.agents/MEMORY.md")),
              ).toBe("- [Skills](skills.md)\n");
              expect(yield* fs.readFileString(right.file(".claude/hooks.mjs"))).toContain(
                "Boolean(token)",
              );
              expect(yield* fs.readFileString(right.file(".claude/settings.json"))).toBe(
                '{"hooks":{}}\n',
              );
              expect(yield* fs.readFileString(right.file("scripts/watch.mjs"))).toBe(watchScript);
              const watchMode = (yield* Effect.promise(() =>
                NodeFSP.stat(right.file("scripts/watch.mjs")),
              )).mode;
              expect(Boolean(watchMode & 0o100)).toBe(true);

              // Verify SQLite snapshot transferred cleanly via online backup (and no WAL sidecar copy)
              expect(yield* fs.exists(right.file("workspace/bot.sqlite-wal"))).toBe(false);
              const rightDb = new NodeSqlite.DatabaseSync(right.file(BOT_SQLITE_PATH), {
                readOnly: true,
              });
              try {
                expect(rightDb.prepare("PRAGMA integrity_check").all()).toEqual([
                  { integrity_check: "ok" },
                ]);
                expect(rightDb.prepare("SELECT id, text FROM todos").all()).toEqual([
                  { id: "t1", text: "failover ready" },
                ]);
              } finally {
                rightDb.close();
              }
              for (const side of [left, right]) {
                expect(
                  (yield* fs.readDirectory(side.stateDir)).filter((name) =>
                    name.startsWith(".bot-sqlite-"),
                  ),
                ).toEqual([]);
              }

              // Verify scheduled task mirrored to B as DISABLED (standby), and non-bot task excluded
              const mirroredTask = schedulesB.tasks.get(botTaskId);
              expect(mirroredTask?.title).toBe("Daily tidy");
              expect(mirroredTask?.threadId).toBe(botThreadId(b.environmentId));
              expect(mirroredTask?.enabled).toBe(false);
              expect(schedulesB.tasks.has(otherTaskId)).toBe(false);

              for (const name of [
                ".env",
                ".claude/settings.local.json",
                "workspace/tracking/.watch-session.json",
                "workspace/backup/old.json",
                ...HIDDEN_MEMORY_FILES,
                "key.txt",
                "scripts/leaked.mjs",
                "outside",
              ]) {
                expect(yield* fs.exists(right.file(name))).toBe(false);
              }

              // Diverge offline and test backup on SQLite update + AI negotiation
              yield* fs.writeFileString(left.file("draft.txt"), "api_key=hidden");
              yield* fs.remove(policyFile);
              yield* left.say(2, "offline A");
              yield* right.say(3, "offline B", "assistant");
              yield* right.say(
                4,
                "private progress",
                "assistant",
                "native-item:message%3Athinking%3A1",
              );
              yield* fs.writeFileString(left.file("note.md"), "left");
              yield* fs.writeFileString(right.file("note.md"), "right");
              yield* fs.remove(left.file("delete.txt"));
              yield* fs.remove(right.file("keep.txt"));
              yield* fs.writeFileString(left.file("keep.txt"), "edited");
              yield* fs.writeFileString(right.file("from-b.txt"), "new");
              const rightWriteDb = new NodeSqlite.DatabaseSync(right.file(BOT_SQLITE_PATH));
              try {
                rightWriteDb.exec("INSERT INTO todos VALUES ('t2', 'from standby');");
              } finally {
                rightWriteDb.close();
              }

              expect(yield* Effect.flip(sync)).toBeInstanceOf(BotSync.Refused);
              expect(yield* left.texts).not.toContain("offline B");
              yield* approve(sessionId);
              expect(yield* Effect.flip(sync)).toBeInstanceOf(BotSync.Refused);
              expect(prompts).toHaveLength(2);
              return;
            }

            expect(yield* Effect.flip(sync)).toBeInstanceOf(BotSync.Refused);
            expect(prompts).toHaveLength(3);
            yield* sync;
            expect(yield* fs.readFileString(right.file("draft.txt"))).toBe("base");
            yield* sync;
            expect(prompts).toHaveLength(3);
            expect(prompts[0]).toContain("offline A");
            expect(prompts[0]).toContain("offline B");
            expect(prompts[1]).toContain("A done");
            expect(prompts[2]).toContain("Which color?");

            // Verify right's SQLite row synced back to left and left's old SQLite was backed up
            const leftAfterDb = new NodeSqlite.DatabaseSync(left.file(BOT_SQLITE_PATH), {
              readOnly: true,
            });
            try {
              expect(leftAfterDb.prepare("SELECT id FROM todos ORDER BY id").all()).toEqual([
                { id: "t1" },
                { id: "t2" },
              ]);
            } finally {
              leftAfterDb.close();
            }
            const backups = yield* fs.readDirectory(path.join(left.stateDir, "bot-backups"));
            expect(backups.some((name) => name.endsWith(".sqlite"))).toBe(true);

            for (const side of [left, right]) {
              expect(yield* side.texts).toEqual([
                "Bot handoff: A and B done\nNeeds your decision: Which color?",
                "before pairing",
                "common",
                "offline A",
                "offline B",
                ...(side === right ? ["private progress"] : []),
              ]);
              expect(yield* fs.exists(side.file("delete.txt"))).toBe(false);
              expect(yield* fs.readFileString(side.file("keep.txt"))).toBe("edited");
              expect(yield* fs.readFileString(side.file("from-b.txt"))).toBe("new");
              const notes = (yield* fs.readDirectory(side.file(""))).filter((name) =>
                name.startsWith("note"),
              );
              expect(
                (yield* Effect.forEach(notes, (name) => fs.readFileString(side.file(name)))).sort(),
              ).toEqual(["left", "right"]);
            }
            behavior = "disagree";
            yield* left.say(5, "New choice A");
            yield* right.say(5, "New choice B");
            yield* sync;
            yield* sync;
            expect(prompts).toHaveLength(9);
            for (const side of [left, right]) {
              expect(
                (yield* side.texts).filter((text) => text.includes("could not be reconciled")),
              ).toHaveLength(1);
            }
            behavior = "unavailable";
            yield* left.say(6, "A again");
            yield* right.say(6, "B again");
            yield* sync;
            yield* sync;
            expect(prompts).toHaveLength(10);
            for (const side of [left, right]) {
              expect(
                (yield* side.texts).filter((text) => text.includes("could not be reconciled")),
              ).toHaveLength(2);
            }
          }).pipe(
            Effect.provide(
              Layer.merge(layerLinkingEnvironment(a), Layer.fresh(NodeHttpServer.layerTest)),
            ),
          ),
        );
      yield* round(false);
      yield* round(true);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live(
  "rejects links, traversal, local secret files, raw WAL copies and stale changes on receipt",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const root = path.join(dir, "bot");
      yield* fs.makeDirectory(root);
      yield* fs.symlink(dir, path.join(root, "link"));
      yield* fs.writeFileString(path.join(root, "edited.md"), "changed");

      for (const change of [
        { path: "../escape.txt", expected: null, text: "received" },
        { path: "link/escape.txt", expected: null, text: "received" },
        { path: ".env", expected: null, text: "SECRET=1" },
        { path: ".claude/settings.local.json", expected: null, text: "{}" },
        ...HIDDEN_MEMORY_FILES.map((path) => ({ path, expected: null, text: "{}" })),
        { path: "workspace/bot.sqlite-wal", expected: null, text: "raw" },
        { path: "workspace/tracking/.watch-session.json", expected: null, text: "{}" },
        { path: "note.md", expected: null, text: "hello", executable: true },
        { path: "scripts/bad.mjs", expected: null, text: "const k = 'sk-abcdefghijkl1234';" },
        ...[
          "'Bearer fake-value'",
          "'Bearer ${token}fake-value'",
          "`Bearer ${token}fake-value`",
          "`Bearer ${readToken('fake-value')}`",
          "`Bearer ${token}`; const fallback = 'Bearer fake-value'",
          "`Bearer ${token}`; const key = 'sk-" + "fake".repeat(4) + "'",
        ].map((header) => ({
          path: "scripts/auth.mjs",
          expected: null,
          text: `const auth = ${header};`,
        })),
        { path: "edited.md", expected: null, text: "received" },
      ]) {
        const result = yield* Effect.result(
          Effect.tryPromise({
            try: () => Documents.apply(root, dir, [change]),
            catch: (cause) => new BotSync.Refused({ cause }),
          }),
        );
        expect(result._tag).toBe("Failure");
      }

      // Tampered SQLite snapshot fails integrity/hash verification
      const badSnap = yield* Effect.result(
        Effect.tryPromise({
          try: () =>
            SqliteSnapshot.restoreSqliteSnapshot(root, dir, {
              path: BOT_SQLITE_PATH,
              hash: Documents.digest("corrupt"),
              byteLength: 7,
              gzipBase64: Buffer.from("not-gzip").toString("base64"),
            }),
          catch: (cause) => new BotSync.Refused({ cause }),
        }),
      );
      expect(badSnap._tag).toBe("Failure");

      expect(yield* fs.exists(path.join(dir, "escape.txt"))).toBe(false);
      expect(yield* fs.readFileString(path.join(root, "edited.md"))).toBe("changed");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("removes old bot SQLite temp files and keeps one that is in use", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped();
    const inUse = ".bot-sqlite-recv-in-use.sqlite";
    const db = new NodeSqlite.DatabaseSync(path.join(dir, inUse));
    try {
      db.exec(
        "PRAGMA journal_mode=WAL; CREATE TABLE todos(id TEXT); INSERT INTO todos VALUES ('t1');",
      );
      const now = (yield* Effect.promise(() => NodeFSP.stat(path.join(dir, inUse)))).mtimeMs;
      const old = now / 1000 - 2 * 60 * 60;
      const unrelated = ["state.sqlite-shm", "bot-sync.jsonc"];
      for (const name of [
        ".bot-sqlite-snap-old.sqlite",
        ".bot-sqlite-snap-old.sqlite-shm",
        ".bot-sqlite-recv-old.sqlite-wal",
        ...unrelated,
      ]) {
        yield* fs.writeFileString(path.join(dir, name), "");
        yield* Effect.promise(() => NodeFSP.utimes(path.join(dir, name), old, old));
      }

      yield* Effect.promise(() => SqliteSnapshot.removeStaleTempFiles(dir, now));

      expect((yield* fs.readDirectory(dir)).sort()).toEqual(
        [inUse, `${inUse}-shm`, `${inUse}-wal`, ...unrelated].sort(),
      );
      expect(db.prepare("SELECT id FROM todos").all()).toEqual([{ id: "t1" }]);
    } finally {
      db.close();
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

const DAY_MS = 24 * 60 * 60 * 1000;
const backupUuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

it("expires bot backups after seven days and keeps the newest backup of each file", () => {
  const now = 100 * DAY_MS;
  const database = Documents.digest(BOT_SQLITE_PATH);
  const note = Documents.digest("note.md");
  const expired = [
    { name: `${database}-${backupUuid(1)}.sqlite`, madeAt: now - 8 * DAY_MS },
    { name: `diverged-${database}-${backupUuid(2)}.sqlite`, madeAt: now - 7 * DAY_MS - 1 },
    { name: `${note}-${backupUuid(3)}.bak`, madeAt: now - 30 * DAY_MS },
  ];
  const kept = [
    { name: `${database}-${backupUuid(4)}.sqlite`, madeAt: now - 7 * DAY_MS },
    { name: `${database}-${backupUuid(5)}.sqlite`, madeAt: now - DAY_MS },
    // Older than seven days, but the newest backup of its file.
    { name: `${note}-${backupUuid(6)}.bak`, madeAt: now - 20 * DAY_MS },
    { name: `${Documents.digest("old.md")}-${backupUuid(7)}.bak`, madeAt: now - 90 * DAY_MS },
    // Not backups, however old.
    { name: "notes.txt", madeAt: 0 },
    { name: `${database}-${backupUuid(8)}.sqlite-journal`, madeAt: 0 },
    { name: `${database}-${backupUuid(9)}.sqlite.tmp`, madeAt: 0 },
    { name: `manual-${database}-${backupUuid(10)}.sqlite`, madeAt: 0 },
  ];
  expect(Documents.expiredBackups([...kept, ...expired], now).sort()).toEqual(
    expired.map((backup) => backup.name).sort(),
  );
});

it.live("prunes expired bot backups in the state folder and leaves its other files", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const temp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const root = path.join(temp, "bot");
    const peer = path.join(temp, "peer");
    const dir = path.join(temp, "data");
    const backups = path.join(dir, "bot-backups");
    for (const folder of [root, peer]) {
      yield* fs.makeDirectory(path.join(folder, "workspace"), { recursive: true });
    }
    const addRow = (folder: string, id: string) => {
      const db = new NodeSqlite.DatabaseSync(path.join(folder, BOT_SQLITE_PATH));
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS todos(id TEXT); INSERT INTO todos VALUES ('${id}');`);
      } finally {
        db.close();
      }
    };

    // Two backups of the database and two of one document, made the way a sync makes them.
    addRow(root, "a");
    addRow(peer, "b");
    for (const id of ["c", "d"]) {
      const snapshot = yield* Effect.promise(() => SqliteSnapshot.snapshotSqlite(peer, dir));
      yield* Effect.promise(() => SqliteSnapshot.restoreSqliteSnapshot(root, dir, snapshot!));
      addRow(peer, id);
    }
    yield* fs.writeFileString(path.join(root, "note.md"), "one");
    // A document last edited long ago: its backup is new all the same.
    yield* Effect.promise(() => NodeFSP.utimes(path.join(root, "note.md"), 0, 0));
    for (const [from, to] of [
      ["one", "two"],
      ["two", "three"],
    ] as const) {
      yield* Effect.promise(() =>
        Documents.apply(root, dir, [
          { path: "note.md", expected: Documents.digest(from), text: to },
        ]),
      );
    }
    const others = [
      "notes.txt",
      `${Documents.digest(BOT_SQLITE_PATH)}-${backupUuid(1)}.sqlite-journal`,
    ];
    for (const name of others) yield* fs.writeFileString(path.join(backups, name), "");
    const named = (extension: string) =>
      fs
        .readDirectory(backups)
        .pipe(Effect.map((names) => names.filter((name) => name.endsWith(extension))));
    const lastMade = (yield* Effect.promise(() => NodeFSP.stat(path.join(backups, others[1]!))))
      .ctimeMs;

    yield* Effect.promise(() => Documents.pruneBackups(dir, lastMade + 6 * DAY_MS));
    expect(yield* named(".sqlite")).toHaveLength(2);
    expect(yield* named(".bak")).toHaveLength(2);

    yield* Effect.promise(() => Documents.pruneBackups(dir, lastMade + 8 * DAY_MS));
    expect(yield* named(".sqlite")).toHaveLength(1);
    expect(yield* named(".bak")).toHaveLength(1);
    for (const name of others) expect(yield* fs.exists(path.join(backups, name))).toBe(true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "pushes committed bot repo changes periodically without force-pushing diverged remotes",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const runner = yield* ProcessRunner.ProcessRunner;
      const temp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const bare = path.join(temp, "remote.git");
      const repo = path.join(temp, "bot");
      const other = path.join(temp, "other");

      const git = (cwd: string, args: ReadonlyArray<string>) =>
        runner
          .run({ command: "git", args, cwd, timeout: "10 seconds" })
          .pipe(Effect.tap((r) => Effect.sync(() => expect(r.code).toBe(0))));

      yield* fs.makeDirectory(bare);
      yield* git(bare, ["init", "--bare", "-b", "main"]);
      yield* git(temp, ["clone", bare, repo]);
      yield* git(repo, ["config", "user.name", "Bot Test"]);
      yield* git(repo, ["config", "user.email", "bot@example.test"]);
      yield* fs.writeFileString(path.join(repo, "README.md"), "v1\n");
      yield* git(repo, ["add", "README.md"]);
      yield* git(repo, ["commit", "-m", "initial"]);
      yield* git(repo, ["push", "-u", "origin", "main"]);

      expect((yield* GitSync.pushBotRepoIfAhead(repo)).status).toBe("up-to-date");

      yield* fs.writeFileString(path.join(repo, "README.md"), "v2\n");
      yield* git(repo, ["add", "README.md"]);
      yield* git(repo, ["commit", "-m", "second"]);
      const pushed = yield* GitSync.pushBotRepoIfAhead(repo);
      expect(pushed.status).toBe("pushed");
      expect(pushed.aheadCount).toBe(1);
      expect((yield* GitSync.pushBotRepoIfAhead(repo)).status).toBe("up-to-date");

      // Diverge the remote and confirm auto-push refuses safely rather than force-pushing
      yield* git(temp, ["clone", bare, other]);
      yield* git(other, ["config", "user.name", "Other"]);
      yield* git(other, ["config", "user.email", "other@example.test"]);
      yield* fs.writeFileString(path.join(other, "README.md"), "remote-change\n");
      yield* git(other, ["add", "README.md"]);
      yield* git(other, ["commit", "-m", "remote"]);
      yield* git(other, ["push"]);

      yield* fs.writeFileString(path.join(repo, "README.md"), "local-change\n");
      yield* git(repo, ["add", "README.md"]);
      yield* git(repo, ["commit", "-m", "local"]);
      const diverged = yield* GitSync.pushBotRepoIfAhead(repo);
      expect(diverged.status).toBe("error");
      expect(diverged.error).toContain("non-fast-forward");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer)),
        ),
      ),
    ),
);

it.live("captures queued non-held bot runs and omits sensitive prompts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const bot = yield* open(dir, a.environmentId, () => Effect.die("unused"));
    const sink = Context.get(bot.context, EventSink.EventSinkV2);
    const threadId = botThreadId(a.environmentId);
    const now = DateTime.makeUnsafe(10_000);
    const queuedRun = makeRun(threadId, RunId.make("run-q1"), now, {
      ordinal: 1,
      status: "queued",
      userMessageId: MessageId.make("msg-q1"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "model-at-queue-time",
      },
    });
    const secretRun = makeRun(threadId, RunId.make("run-q2"), now, {
      ordinal: 2,
      status: "queued",
      userMessageId: MessageId.make("msg-q2"),
    });
    yield* sink.write({
      events: [
        runEvent("ev-r1", "run.created", queuedRun),
        {
          id: EventId.make("ev-m1"),
          type: "message.updated",
          threadId,
          runId: queuedRun.id,
          occurredAt: now,
          payload: {
            id: MessageId.make("msg-q1"),
            threadId,
            runId: queuedRun.id,
            nodeId: null,
            role: "user",
            text: "Continue deployment checklist",
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "web",
            followsThreadSelection: true,
            createdAt: now,
            updatedAt: now,
          },
        },
        runEvent("ev-r2", "run.created", secretRun),
        {
          id: EventId.make("ev-m2"),
          type: "message.updated",
          threadId,
          runId: secretRun.id,
          occurredAt: now,
          payload: {
            id: MessageId.make("msg-q2"),
            threadId,
            runId: secretRun.id,
            nodeId: null,
            role: "user",
            text: "Use api_key=supersecret123",
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "web",
            createdAt: now,
            updatedAt: now,
          },
        },
      ],
    });
    const pendingRuns = yield* ScheduledSync.readBotPendingRuns(a.environmentId).pipe(
      Effect.provide(bot.context),
    );
    expect(pendingRuns).toHaveLength(1);
    expect(pendingRuns[0]!.text).toBe("Continue deployment checklist");
    const shell = yield* Context.get(bot.context, ProjectionStore.ProjectionStoreV2).getThreadShell(
      threadId,
    );
    expect(pendingRuns[0]!.modelSelection).toEqual(shell!.modelSelection);
    expect(Option.isSome(Option.some(pendingRuns[0]!.key))).toBe(true);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live("carries reactions on synced messages to the other device, removals included", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const left = yield* open(
      yield* fs.realPath(yield* fs.makeTempDirectoryScoped()),
      a.environmentId,
      () => Effect.die("unused"),
    );
    const right = yield* open(
      yield* fs.realPath(yield* fs.makeTempDirectoryScoped()),
      b.environmentId,
      () => Effect.die("unused"),
      false,
    );
    yield* left.say(1, "Deploy it");
    yield* left.say(2, "Deployed.", "assistant");
    const compare = (to: typeof left, from: typeof left, reactions?: BotSyncResult["reactions"]) =>
      to.replica.receive({
        type: "compare",
        from: from === left ? a.environmentId : b.environmentId,
        to: to === left ? a.environmentId : b.environmentId,
        known: [],
        files: [],
        ...(reactions === undefined ? {} : { reactions }),
      });
    yield* right.replica.append(a.environmentId, (yield* compare(left, right)).messages);

    const react = Effect.fn("test.react")(function* (
      device: typeof left,
      text: string,
      reaction: Omit<BotMessageReaction, "at">,
    ) {
      const store = Context.get(device.context, ProjectionStore.ProjectionStoreV2);
      const threadId = botThreadId(device === left ? a.environmentId : b.environmentId);
      const { turnItems } = yield* store.getThreadRecords(threadId, ["turnItems"]);
      const item = turnItems.find((entry) => "text" in entry && entry.text === text)!;
      yield* BotMessageReactions.mergeIntoMessages(
        {
          store,
          sink: Context.get(device.context, EventSink.EventSinkV2),
          commands: Context.get(device.context, ThreadCommandExecutor.ThreadCommandExecutor),
        },
        {
          threadId,
          strict: true,
          entries: [
            {
              itemId: item.id,
              reactions: [{ ...reaction, at: DateTime.formatIso(yield* DateTime.now) }],
            },
          ],
        },
      );
    });
    const shown = (device: typeof left) =>
      Context.get(device.context, ProjectionStore.ProjectionStoreV2)
        .getThreadRecords(botThreadId(device === left ? a.environmentId : b.environmentId), [
          "turnItems",
        ])
        .pipe(
          Effect.map(({ turnItems }) =>
            turnItems.flatMap((item) =>
              (item.reactions ?? []).flatMap(({ emoji, by, removed }) =>
                removed === true ? [] : [`${"text" in item ? item.text : ""}: ${by} ${emoji}`],
              ),
            ),
          ),
        );

    yield* react(left, "Deploy it", { emoji: "👌", by: "bot" });
    yield* react(left, "Deployed.", { emoji: "👍", by: "user" });
    yield* compare(right, left, (yield* compare(left, right)).reactions);
    expect(yield* shown(right)).toEqual(["Deploy it: bot 👌", "Deployed.: user 👍"]);

    // The user takes the reaction off on the other device; the removal travels back.
    yield* react(right, "Deployed.", { emoji: "👍", by: "user", removed: true });
    yield* compare(left, right, (yield* compare(right, left)).reactions);
    expect(yield* shown(left)).toEqual(["Deploy it: bot 👌"]);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it("follows the newer claim, then the preferred machine, until both hold the same files", () => {
  const primary = Failover.initialHaState({
    localId: a.environmentId,
    peerId: b.environmentId,
    preferredPrimaryId: a.environmentId,
    nowIso: "2026-12-20T00:00:00.000Z",
  });
  const claim = (
    epoch: number,
    { environmentId: primaryEnvironmentId }: typeof a,
    diverged: boolean,
  ) => ({
    epoch,
    primaryEnvironmentId,
    diverged,
  });
  const hear = (state: Failover.BotHaState, heard: ReturnType<typeof claim>) =>
    Failover.afterHearing(state, a.environmentId, heard);

  const lost = hear(primary, claim(2, b, false));
  expect(lost).toMatchObject({ role: "standby", epoch: 2, diverged: true });
  expect(hear(lost, claim(2, b, true)).diverged).toBe(true);
  expect(hear(lost, claim(2, b, false)).diverged).toBe(false);
  expect(hear(lost, claim(1, a, false))).toBe(lost);
  expect(hear(primary, claim(1, b, false))).toBe(primary);
  expect(hear({ ...lost, preferredPrimaryId: a.environmentId }, claim(2, a, false))).toMatchObject({
    role: "primary",
    diverged: false,
  });
});

it.live.each(["both", "b-to-a"] as const)(
  "run bot here takes along what the old main machine wrote since the last sync, links %s",
  (links) =>
    Effect.gen(function* () {
      const { a: old, b: next, roles, settle } = yield* openPair({ links });
      const fs = yield* FileSystem.FileSystem;
      yield* old.write("TODO.json", "synced");
      yield* old.write("run.sh", "#!/bin/sh");
      const removed = ScheduledTaskId.make("scheduled-task:removed");
      old.tasks.set(removed, botRoutine(old.id, old.projectId, { id: removed }));
      yield* settle(1);
      expect(next.tasks.has(removed)).toBe(true);
      yield* old.write("TODO.json", "newest");
      yield* fs.chmod(old.bot.file("run.sh"), 0o755);
      old.tasks.delete(removed);
      for (const task of old.tasks.values()) old.tasks.set(task.id, { ...task, prompt: "newest" });
      yield* next.move(runHere);
      yield* settle();
      expect(yield* roles).toEqual(["standby", "primary"]);
      expect((yield* fs.stat(next.bot.file("run.sh"))).mode & 0o100).toBe(0o100);
      expect([yield* old.read("TODO.json"), yield* next.read("TODO.json")]).toEqual([
        "newest",
        "newest",
      ]);
      expect([old.routines(), next.routines()]).toEqual([["newest: off"], ["newest: on"]]);
    }).pipe(Effect.provide(layerPair)),
);

it.live(
  "the bot that takes over holds all that was said, and each message once after the return",
  () =>
    Effect.gen(function* () {
      const { a: old, b: next, time, settle } = yield* openPair();
      yield* old.converse("Ship RED", "RED shipped");
      yield* old.converse("Count GREEN", "Three GREEN", {
        createdBy: "agent",
        creationSource: "mcp",
      });
      const scheduledTaskId = ScheduledTaskId.make("scheduled-task:routine");
      yield* old.converse("Check WHITE", "WHITE is fine", {
        createdBy: "user",
        creationSource: "server",
        scheduledTaskId,
      });
      const synced = [
        "Check WHITE",
        "Count GREEN",
        "RED shipped",
        "Ship RED",
        "Three GREEN",
        "WHITE is fine",
      ];
      yield* settle(1);
      expect(yield* next.bot.texts).toEqual(synced);
      const { turnItems } = yield* Context.get(
        next.bot.context,
        ProjectionStore.ProjectionStoreV2,
      ).getThreadRecords(botThreadId(next.id), ["turnItems"], { turnItemTypes: ["user_message"] });
      expect(
        turnItems.flatMap((item) =>
          item.type === "user_message" ? [[item.text, item.createdBy, item.scheduledTaskId]] : [],
        ),
      ).toEqual([
        ["Ship RED", "user", undefined],
        ["Count GREEN", "agent", undefined],
        ["Check WHITE", "user", scheduledTaskId],
      ]);

      // The machine dies in the middle of a turn, after a heartbeat and before the next sync.
      yield* old.converse("Ship BLACK", null);
      yield* time.advance(15_000);
      yield* old.check;
      yield* Effect.forEach([old, next], (host) => host.setPluggedIn(false));
      expect(yield* next.bot.texts).toEqual(synced);
      yield* next.move(takeOver);
      const all = [...synced, "Ship BLACK"].sort();
      expect(yield* next.bot.texts).toEqual(all);
      yield* Effect.forEach([old, next], (host) => host.setPluggedIn(true));
      yield* settle(3);
      expect([yield* old.bot.texts, yield* next.bot.texts]).toEqual([all, all]);

      // An older build would store the words of a routine or an agent as the user's.
      const forOlderPeer = yield* next.bot.replica.receive({
        type: "compare",
        from: old.id,
        to: next.id,
        known: [],
        files: [],
      });
      expect(forOlderPeer.messages.map(({ text }) => text)).toEqual([
        "Ship RED",
        "RED shipped",
        "Ship BLACK",
      ]);
    }).pipe(Effect.provide(layerPair)),
);

it.live.each(["both", "b-to-a"] as const)(
  "a message that was taken back stays away and splits no conversation, links %s",
  (links) =>
    Effect.gen(function* () {
      let splits = 0;
      const {
        a: main,
        b: backup,
        settle,
      } = yield* openPair({
        links,
        negotiate: () =>
          Effect.sync(() => {
            splits += 1;
            return { accept: true, summary: "merged", question: "" };
          }),
      });
      const taken = yield* main.converse("Ship RED", "RED shipped");
      yield* settle(1);
      expect(yield* backup.bot.texts).toEqual(["RED shipped", "Ship RED"]);
      yield* main.endRun(taken, "rolled_back");
      yield* main.converse("Ship BLUE", "BLUE shipped");
      yield* settle(2);
      const all = ["BLUE shipped", "RED shipped", "Ship BLUE", "Ship RED"];
      expect(yield* backup.bot.texts).toEqual(all);
      yield* backup.move(runHere);
      yield* backup.converse("Ship BLACK", "BLACK shipped");
      yield* settle(2);
      expect(yield* backup.bot.texts).toEqual(["BLACK shipped", ...all, "Ship BLACK"].sort());
      const { turnItems } = yield* Context.get(
        main.bot.context,
        ProjectionStore.ProjectionStoreV2,
      ).getThreadRecords(botThreadId(main.id), ["turnItems"], { turnItemRunIds: [null] });
      expect(turnItems.map((item) => ("text" in item ? item.text : item.type))).toEqual([
        "Ship BLACK",
        "BLACK shipped",
      ]);
      expect(splits).toBe(0);
    }).pipe(Effect.provide(layerPair)),
);

it.live("the bot keeps its model when it moves, or the machine tells that it lacks the model", () =>
  Effect.gen(function* () {
    const { a: main, b: backup, settle } = yield* openPair();
    const wanted = { instanceId: ProviderInstanceId.make("codex"), model: "large" };
    const used = yield* backup.model;
    yield* main.selectModel(wanted);
    yield* settle(1);
    expect(yield* backup.model).toEqual(used);

    backup.lacks.add(wanted.model);
    yield* main.move(moveToBackup);
    expect(yield* backup.model).toEqual(used);
    expect((yield* backup.status).modelSubstitution).toEqual({ wanted, used });
    yield* settle(1);
    yield* backup.move(moveToBackup);
    expect(yield* main.model).toEqual(wanted);

    backup.lacks.clear();
    yield* main.move(moveToBackup);
    expect(yield* backup.model).toEqual(wanted);
    expect((yield* backup.status).modelSubstitution).toBeUndefined();
  }).pipe(Effect.provide(layerPair)),
);

it.live.each(["both", "a-to-b", "b-to-a"] as const)(
  "a forced takeover merges what both machines changed once the old one is back, links %s",
  (links) =>
    Effect.gen(function* () {
      const { a: old, b: next, roles, time, settle } = yield* openPair({ links });
      const fs = yield* FileSystem.FileSystem;
      const files = ["both.json", "both.md", "old.json", "new.json", "run.sh"];
      yield* Effect.forEach(files, (name) => old.write(name, "before"));
      yield* settle(1);
      yield* Effect.forEach([old, next], (host) => host.setPluggedIn(false));
      yield* next.move(takeOver);
      yield* fs.chmod(next.bot.file("run.sh"), 0o755);
      yield* Effect.forEach(["both.json", "both.md", "old.json"], (name) => old.write(name, "old"));
      yield* Effect.forEach(["both.json", "both.md", "new.json"], (name) =>
        next.write(name, "new"),
      );
      yield* settle(1);
      yield* Effect.forEach([old, next], (host) => host.setPluggedIn(true));
      // The machine that leads now must not push before the other one has merged.
      yield* time.advance(30_000);
      yield* next.check;
      yield* settle();

      expect(yield* roles).toEqual(["standby", "primary"]);
      const copy = `both.md.conflict-${Documents.digest("old")}.txt`;
      for (const host of [old, next]) {
        expect(yield* Effect.forEach([...files, copy], host.read)).toEqual([
          "new",
          "new",
          "old",
          "new",
          "before",
          "old",
        ]);
        expect((yield* fs.stat(host.bot.file("run.sh"))).mode & 0o100).toBe(0o100);
        expect((yield* host.status).diverged).toBe(false);
      }
    }).pipe(Effect.provide(layerPair)),
);

it.live.each(["main", "backup"] as const)(
  "two bots that are paired for the first time keep the files of both, paired from the %s",
  (from) =>
    Effect.gen(function* () {
      const { a: main, b: backup, roles, settle } = yield* openPair({ paired: false });
      yield* main.write("main.json", "main");
      yield* backup.write("backup.json", "backup");
      // One answer holds two of these at most.
      const large = ["large-1.md", "large-2.md", "large-3.md"];
      const text = "text ".repeat(380_000);
      yield* Effect.forEach(large, (name) => backup.write(name, text));
      yield* Effect.forEach([main, backup], (host) => host.write("both.json", host.id));
      if (from === "main") yield* main.pairWith(backup.id);
      else yield* backup.pairWith(main.id, main.id);
      expect(yield* roles).toEqual(["primary", "standby"]);
      yield* settle();
      for (const host of [main, backup]) {
        expect(yield* Effect.forEach(["main.json", "backup.json", "both.json"], host.read)).toEqual(
          ["main", "backup", main.id],
        );
        const received = yield* Effect.forEach(large, (name) => Effect.option(host.read(name)));
        expect(received.map(Option.isSome)).toEqual([true, true, true]);
      }
    }).pipe(Effect.provide(layerPair)),
);

it.live("the bot can be called back while the machines still settle what they did apart", () =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<void>();
    const answered = yield* Deferred.make<void>();
    const {
      a: old,
      b: next,
      roles,
      settle,
    } = yield* openPair({
      negotiate: () =>
        Deferred.succeed(asked, undefined).pipe(
          Effect.andThen(Deferred.await(answered)),
          Effect.as({ accept: true, summary: "merged", question: "" }),
        ),
    });
    yield* Effect.forEach([old, next], (host) => host.setPluggedIn(false));
    yield* next.move(takeOver);
    yield* old.bot.say(1, "old branch");
    yield* next.bot.say(2, "new branch");
    yield* Effect.forEach([old, next], (host) => host.setPluggedIn(true));
    yield* next.check;
    const merging = yield* Effect.forkChild(old.check);
    yield* Deferred.await(asked);
    yield* next.write("TODO.json", "newest");
    yield* old.move(runHere);
    expect(yield* roles).toEqual(["primary", "standby"]);
    expect(yield* old.mayStart).toBe(true);
    expect(yield* old.read("TODO.json")).toBe("newest");
    yield* Deferred.succeed(answered, undefined);
    yield* Fiber.join(merging);
    yield* settle();
    for (const host of [old, next]) expect(yield* host.bot.texts).toContain("Bot handoff: merged");
  }).pipe(Effect.provide(layerPair)),
);

it.live("what a turn writes after it was told to stop reaches the new main machine", () =>
  Effect.gen(function* () {
    const { a: old, b: next, settle } = yield* openPair();
    yield* old.write("TODO.json", "before");
    yield* settle(1);
    yield* old.addRun("Long work", { status: "running" });
    old.failing.interrupt = Infinity;
    yield* next.move(runHere);
    yield* old.write("TODO.json", "last words");
    old.failing.interrupt = 0;
    yield* next.check;
    yield* settle();
    expect([yield* old.read("TODO.json"), yield* next.read("TODO.json")]).toEqual([
      "last words",
      "last words",
    ]);
  }).pipe(Effect.provide(layerPair)),
);

it.live.each([
  "sync now on the new main machine",
  "the bot is given back",
  "the bot is called back",
  "the bot is called back, and the last sync fails",
])("no change is lost when a person acts before the machines have merged: %s", (action) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { a: old, b: next, settle } = yield* openPair();
    const files = ["old.json", "new.json", "gone.json"];
    yield* Effect.forEach(["same.json", ...files], (name) => old.write(name, "first"));
    yield* settle(1);
    // Older builds kept no record of the common files on the machine that only receives.
    for (const name of yield* fs.readDirectory(next.bot.stateDir)) {
      if (name.startsWith("bot-base-")) yield* fs.remove(`${next.bot.stateDir}/${name}`);
    }
    yield* settle(1);
    yield* Effect.forEach(files, (name) => old.write(name, "second"));
    yield* settle(1);
    yield* Effect.forEach([old, next], (host) => host.setPluggedIn(false));
    yield* next.move(takeOver);
    yield* old.write("same.json", "changed on the old one");
    yield* old.write("old.json", "changed on the old one");
    yield* old.write("added.json", "added on the old one");
    yield* next.write("new.json", "changed on the new one");
    yield* next.remove("gone.json");
    yield* Effect.forEach([old, next], (host) => host.setPluggedIn(true));
    yield* next.check;
    expect((yield* old.status).role).toBe("standby");

    if (action.startsWith("sync")) yield* next.syncNow;
    else if (action.endsWith("given back")) yield* next.move(moveToBackup);
    else {
      if (action.endsWith("fails")) {
        old.before.compare = Effect.fail(new BotSync.Refused({ status: 500 }));
      }
      yield* old.move(runHere);
      delete old.before.compare;
    }
    yield* settle(3);
    for (const host of [old, next]) {
      expect(
        yield* Effect.forEach(["same.json", "old.json", "added.json", "new.json"], host.read),
      ).toEqual([
        "changed on the old one",
        "changed on the old one",
        "added on the old one",
        "changed on the new one",
      ]);
      expect((yield* Effect.result(host.read("gone.json")))._tag).toBe("Failure");
      expect((yield* host.status).diverged).toBe(false);
    }
  }).pipe(Effect.provide(layerPair)),
);

it.live("a move whose last sync fails loses no message, no file and no routine", () =>
  Effect.gen(function* () {
    const { a: old, b: next, roles, settle } = yield* openPair();
    yield* old.write("TODO.json", "synced");
    yield* settle(1);
    yield* old.write("TODO.json", "newest");
    const added = ScheduledTaskId.make("scheduled-task:added");
    old.tasks.set(added, botRoutine(old.id, old.projectId, { id: added }));
    const broken = Effect.fail(new BotSync.Refused({ status: 500 }));
    old.before.compare = broken;
    next.before.compare = broken;
    yield* old.converse("Ship RED", "RED shipped");
    yield* next.move(runHere);
    expect(yield* next.bot.texts).toEqual(["RED shipped", "Ship RED"]);
    delete old.before.compare;
    delete next.before.compare;
    yield* settle(3);

    expect(yield* roles).toEqual(["standby", "primary"]);
    for (const host of [old, next]) {
      expect(yield* host.read("TODO.json")).toBe("newest");
      expect(host.tasks.has(added)).toBe(true);
    }
  }).pipe(Effect.provide(layerPair)),
);

it.live("a move ends with one main machine though its client left", () =>
  Effect.gen(function* () {
    const { a: old, b: next, roles } = yield* openPair();
    const syncing = yield* Deferred.make<void>();
    const left = yield* Deferred.make<void>();
    next.before.compare = Effect.andThen(
      Deferred.succeed(syncing, undefined),
      Deferred.await(left),
    );
    const client = yield* Effect.forkChild(old.move(moveToBackup));
    yield* Deferred.await(syncing);
    yield* Fiber.interrupt(client);
    yield* Deferred.succeed(left, undefined);
    // Waits for the first move, and then has nothing to move.
    yield* Effect.flip(old.move(moveToBackup));
    expect(yield* roles).toEqual(["standby", "primary"]);
  }).pipe(Effect.provide(layerPair)),
);

it.live("only the machine that leads starts runs of the bot, also while the bot moves", () =>
  Effect.gen(function* () {
    const { a: old, b: next, roles } = yield* openPair();
    expect([yield* old.mayStart, yield* next.mayStart]).toEqual([true, false]);
    const turn = yield* old.addRun("Long work", { status: "running" });
    let duringSync: ReadonlyArray<boolean> = [];
    next.before.compare = Effect.all([old.mayStart, next.mayStart]).pipe(
      Effect.map((may) => void (duringSync = may)),
    );
    yield* next.move(runHere);
    expect(old.stopped).toEqual([turn.id]);
    expect(duringSync).toEqual([false, false]);
    expect(yield* roles).toEqual(["standby", "primary"]);
    expect([yield* old.mayStart, yield* next.mayStart]).toEqual([false, true]);

    // A policy that cannot be read may still name a pair. One that makes no sense names none.
    const fs = yield* FileSystem.FileSystem;
    const policy = `${old.bot.stateDir}/bot-sync.jsonc`;
    yield* fs.remove(policy);
    yield* fs.makeDirectory(policy);
    yield* old.restart;
    yield* old.check;
    expect(yield* old.mayStart).toBe(false);
    yield* fs.remove(policy, { recursive: true });
    yield* fs.writeFileString(policy, "{ outbound: [");
    yield* old.check;
    expect((yield* old.status).enabled).toBe(false);
    expect(yield* old.mayStart).toBe(true);
  }).pipe(Effect.provide(layerPair)),
);

it.live("a machine that is paired as the backup stops its turn and ends the bot's process", () =>
  Effect.gen(function* () {
    const { a: primary, b: backup, roles } = yield* openPair({ paired: false });
    const turn = yield* backup.addRun("Long work", { status: "running" });
    yield* primary.pairWith(backup.id);
    expect(yield* roles).toEqual(["primary", "standby"]);
    expect(backup.stopped).toEqual([turn.id]);
    yield* backup.check;
    yield* backup.check;
    expect([yield* primary.hasProcess, yield* backup.hasProcess]).toEqual([true, false]);
  }).pipe(Effect.provide(layerPair)),
);

it.live("a main machine that starts or wakes up asks who leads before it runs the bot", () =>
  Effect.gen(function* () {
    const { a: primary, b: backup, roles, time } = yield* openPair();
    yield* primary.restart;
    expect(yield* primary.mayStart).toBe(false);
    yield* primary.check;
    expect(yield* primary.mayStart).toBe(true);

    // Nobody answers: after a minute it goes on with what it knows.
    yield* backup.setPluggedIn(false);
    yield* time.advance(600_000);
    expect(yield* primary.mayStart).toBe(false);
    yield* primary.check;
    yield* time.advance(30_000);
    yield* primary.check;
    expect(yield* primary.mayStart).toBe(false);
    yield* time.advance(30_000);
    yield* primary.check;
    expect(yield* primary.mayStart).toBe(true);

    // The backup took over while the main machine was off.
    yield* primary.setPluggedIn(false);
    yield* backup.move(takeOver);
    yield* backup.setPluggedIn(true);
    yield* primary.restart;
    yield* primary.check;
    expect(yield* primary.mayStart).toBe(false);
    expect(yield* roles).toEqual(["standby", "primary"]);
  }).pipe(Effect.provide(layerPair)),
);

it.live("a waiting message runs once, however often the bot moves", () =>
  Effect.gen(function* () {
    const { a: first, b: second, settle } = yield* openPair();
    // The same words sent before are no sign that the waiting message ran.
    yield* first.bot.say(1, "two");
    yield* first.addRun("busy", { status: "running" });
    yield* Effect.forEach(["one", "two", "three"], (text) =>
      first.addRun(text, { status: "queued" }),
    );
    yield* second.move(runHere);
    yield* first.move(runHere);
    yield* second.move(runHere);
    yield* settle(1);

    expect(yield* first.turns).toEqual([
      "busy: interrupted",
      "one: cancelled",
      "two: cancelled",
      "three: cancelled",
      "two: interrupted",
      "three: cancelled",
    ]);
    expect(yield* second.turns).toEqual([
      "one: interrupted",
      "two: cancelled",
      "three: cancelled",
      "three: running",
    ]);
  }).pipe(Effect.provide(layerPair)),
);

it.live("a move to the backup takes along what waits by then, not what waited before", () =>
  Effect.gen(function* () {
    const { a: main, b: backup } = yield* openPair();
    const busy = yield* main.addRun("busy", { status: "running" });
    const removed = yield* main.addRun("removed", { status: "queued" });
    yield* main.check;
    expect((yield* Effect.flip(main.move(moveToBackup))).cause).toMatch(/^the bot is working/);
    yield* main.endRun(busy, "interrupted");
    yield* main.endRun(removed, "cancelled");
    yield* main.addRun("waiting", { status: "queued" });
    yield* main.move(moveToBackup);
    expect(yield* backup.turns).toEqual(["waiting: running"]);
    expect(yield* main.turns).toEqual([
      "busy: interrupted",
      "removed: cancelled",
      "waiting: cancelled",
    ]);
  }).pipe(Effect.provide(layerPair)),
);

it.live.each(["both", "a-to-b", "b-to-a"] as const)(
  "a message sent to the backup runs on the main machine, links %s",
  (links) =>
    Effect.gen(function* () {
      const { a: main, b: backup, settle } = yield* openPair({ links });
      yield* backup.addRun(
        "Water the plants",
        { status: "queued", freshContext: true },
        { followsThreadSelection: true },
      );
      yield* backup.addRun(
        "Read this",
        { status: "queued" },
        {
          attachments: [
            { type: "file", id: "note", name: "note.txt", mimeType: "text/plain", sizeBytes: 4 },
          ],
        },
      );
      yield* backup.addRun("Go on", {
        status: "queued",
        restartContinuationOfRunId: RunId.make("local:cut"),
      });
      yield* backup.addRun("", {
        status: "queued",
        manualContinuationOfRunId: RunId.make("local:cut"),
      });
      yield* backup.addRun(
        "Background task completed.",
        { status: "queued" },
        {
          createdBy: "agent",
          creationSource: "provider",
          notification: {
            source: { kind: "background_task" },
            outcome: "completed",
            summary: "Build finished",
          },
        },
      );
      yield* settle();

      expect(yield* main.turns).toEqual(["Water the plants: running"]);
      expect(main.sent()[0]).not.toHaveProperty("modelSelection");
      expect(main.sent()[0]).toMatchObject({ freshContext: true });
      expect(yield* backup.turns).toEqual([
        "Water the plants: cancelled",
        "Read this: queued",
        "Go on: cancelled",
        ": cancelled",
        "Background task completed.: cancelled",
      ]);
    }).pipe(Effect.provide(layerPair)),
);

it.live("routines survive a takeover and the way back", () =>
  Effect.gen(function* () {
    const { a: old, b: next, time, settle } = yield* openPair();
    const fs = yield* FileSystem.FileSystem;
    const routine = (name: string, over: Partial<ScheduledTask> = {}) => {
      const task = botRoutine(old.id, old.projectId, {
        id: ScheduledTaskId.make(`scheduled-task:${name}`),
        prompt: name,
        ...over,
      });
      old.tasks.set(task.id, task);
      return task;
    };
    /** Older builds listed what is on for the bot, and the main machine only when it synced. */
    const writeOldLedger = Effect.fnUntraced(function* (host: typeof old) {
      const file = `${host.bot.stateDir}/bot-schedules-ledger.json`;
      const ledger = decodeJson(yield* fs.readFileString(file)) as Record<string, object>;
      for (const { id, prompt, updatedAt } of host.tasks.values()) {
        const desiredEnabled = host === old || prompt !== "paused";
        ledger[id] = { desiredEnabled, updatedAt, deletedAt: null };
      }
      yield* fs.writeFileString(file, encodePolicy(ledger));
    });
    const at = (seconds: number) => DateTime.formatIso(DateTime.add(time.now(), { seconds }));
    old.tasks.clear();
    const edited = routine("edited");
    const secret = routine("secret");
    routine("once", { schedule: { type: "once", runAt: at(140) } });
    // The scheduler leaves a one-time routine on after its run.
    routine("done", {
      schedule: { type: "once", runAt: at(-20) },
      lastRunAt: at(-19),
    });
    routine("paused", { enabled: false });
    yield* settle(1);
    expect(next.routines()).toEqual([
      "edited: off",
      "secret: off",
      "once: off",
      "done: off",
      "paused: off",
    ]);
    yield* next.move(runHere);
    yield* old.move(runHere);
    expect(old.routines()).toEqual([
      "edited: on",
      "secret: on",
      "once: on",
      "done: off",
      "paused: off",
    ]);
    expect([...old.ranNow, ...next.ranNow]).toEqual([]);

    // The backup does not get what changes now: it cannot save one, and the other looks like a secret.
    routine("added");
    old.tasks.set(secret.id, { ...secret, prompt: "Read the token: field" });
    next.failing.upsert = 1;
    yield* writeOldLedger(old);
    yield* time.advance(120_000);
    yield* old.check;
    expect(old.routines()).toContain("paused: off");
    yield* old.setPluggedIn(false);
    yield* writeOldLedger(next);
    next.failing.setEnabled = 1;
    yield* next.move(takeOver);
    yield* next.check;
    expect(next.routines()).toEqual([
      "edited: on",
      "secret: on",
      "once: off",
      "done: off",
      "paused: off",
    ]);
    expect(next.ranNow).toEqual(["once"]);

    next.tasks.set(edited.id, { ...next.tasks.get(edited.id)!, prompt: "changed", enabled: false });
    yield* old.setPluggedIn(true);
    yield* settle();
    expect(next.routines()).toEqual([
      "changed: off",
      "secret: on",
      "once: off",
      "done: off",
      "paused: off",
      "added: on",
    ]);
    expect(old.routines()).toEqual([
      "changed: off",
      "Read the token: field: off",
      "once: off",
      "done: off",
      "paused: off",
      "added: off",
    ]);

    yield* old.move(runHere);
    yield* settle();
    expect(old.routines()).toEqual([
      "changed: off",
      "Read the token: field: on",
      "once: off",
      "done: off",
      "paused: off",
      "added: on",
    ]);
    expect(next.routines().filter((routine) => routine.endsWith(": on"))).toEqual([]);
    expect(old.ranNow).toEqual([]);
  }).pipe(Effect.provide(layerPair)),
);

it.live("a pair that one machine ends is over on both, and one of them keeps the routines on", () =>
  Effect.gen(function* () {
    const { a: main, b: backup, time, settle } = yield* openPair();
    const paired = Effect.all([main.status, backup.status]).pipe(
      Effect.map((statuses) => statuses.map(({ enabled }) => enabled)),
    );
    const routines = () => [...main.routines(), ...backup.routines()];
    const runOnMain = ["Check bot tasks: on", "Check bot tasks: off"];

    yield* backup.unpair;
    expect(yield* paired).toEqual([false, false]);
    expect(routines()).toEqual(runOnMain);
    expect(yield* backup.mayStart).toBe(true);

    // The backup is off when the main machine ends the pair, and hears of it from the answers.
    yield* main.pairWith(backup.id);
    yield* backup.setPluggedIn(false);
    yield* main.unpair;
    yield* backup.setPluggedIn(true);
    yield* settle(1);
    expect(yield* paired).toEqual([false, true]);
    yield* settle(1);
    expect(yield* paired).toEqual([false, false]);
    expect(routines()).toEqual(runOnMain);

    // The same, but the backup ends the pair before it has heard anything.
    yield* main.pairWith(backup.id);
    yield* backup.setPluggedIn(false);
    yield* main.unpair;
    yield* time.advance(61_000);
    yield* backup.unpair;
    expect(routines()).toEqual(runOnMain);

    // The main machine is gone.
    yield* backup.setPluggedIn(true);
    yield* main.pairWith(backup.id);
    yield* main.setPluggedIn(false);
    yield* time.advance(61_000);
    yield* backup.unpair;
    expect(routines()).toEqual(["Check bot tasks: on", "Check bot tasks: on"]);
    yield* main.setPluggedIn(true);
    yield* settle();
    expect(yield* paired).toEqual([false, false]);
  }).pipe(Effect.provide(layerPair)),
);

it.live("a backup without a link to the main machine can end the pair too", () =>
  Effect.gen(function* () {
    const { a: main, b: backup, settle } = yield* openPair({ links: "a-to-b" });
    yield* backup.unpair;
    expect(backup.routines()).toEqual(["Check bot tasks: off"]);
    yield* settle();
    expect((yield* main.status).enabled).toBe(false);
    expect(main.routines()).toEqual(["Check bot tasks: on"]);
  }).pipe(Effect.provide(layerPair)),
);

type StoreHost = { readonly bot: { readonly file: (name: string) => string } };
const listedQuestion = (id: BotQuestionId, over: Record<string, unknown> = {}) => ({
  id,
  text: `Question ${id}`,
  options: ["Yes", "No"],
  recommended: "Yes",
  reason: null,
  status: "pending",
  answer: null,
  askedAt: "2026-12-20T01:00:00.000Z",
  resolvedAt: null,
  closeReason: null,
  ...over,
});
const IGNORED = { stored: "cancelled: 무시함", listed: "cancelled: 무시함" };
const PENDING = { stored: "pending", listed: "pending" };

/** The bot's store with three open questions, and the list that clients read. */
const askQuestions = Effect.fn("test.askQuestions")(function* ({ bot }: StoreHost) {
  yield* Effect.promise(async () => {
    await NodeFSP.mkdir(bot.file("workspace"), { recursive: true });
    const db = new NodeSqlite.DatabaseSync(bot.file(BOT_SQLITE_PATH));
    db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE questions (
        id INTEGER PRIMARY KEY, todo_id TEXT, text TEXT NOT NULL, options TEXT NOT NULL,
        recommended TEXT, reason TEXT, asked_at TEXT NOT NULL, answer TEXT, answered_at TEXT,
        cancelled_at TEXT, close_reason TEXT
      ) STRICT;`);
    const ask = db.prepare(
      "INSERT INTO questions (id, text, options, recommended, asked_at) VALUES (?, ?, ?, ?, ?)",
    );
    const questions = [1, 2, 3].map((id) => listedQuestion(id));
    for (const { id, text, options, recommended, askedAt } of questions) {
      ask.run(id, text, JSON.stringify(options), recommended, askedAt);
    }
    db.close();
    await NodeFSP.writeFile(bot.file("QUESTIONS.json"), JSON.stringify({ version: 1, questions }));
  });
});

const changeStore = ({ bot }: StoreHost, sql: string) =>
  Effect.sync(() => {
    const db = new NodeSqlite.DatabaseSync(bot.file(BOT_SQLITE_PATH));
    db.exec(sql);
    db.close();
  });

const storedQuestion = ({ bot }: StoreHost, id: number) =>
  Effect.sync(() => {
    const db = new NodeSqlite.DatabaseSync(bot.file(BOT_SQLITE_PATH), { readOnly: true });
    const row = db.prepare("SELECT * FROM questions WHERE id = ?").get(id)!;
    db.close();
    if (row.cancelled_at !== null) return `cancelled: ${row.close_reason}`;
    return row.answer === null ? "pending" : `answered: ${row.answer}`;
  });

const questionOn = Effect.fn("test.questionOn")(function* (host: StoreHost, id: number) {
  const list = decodeJson(
    yield* Effect.promise(() => NodeFSP.readFile(host.bot.file("QUESTIONS.json"), "utf8")),
  ) as { readonly questions: ReadonlyArray<ReturnType<typeof listedQuestion>> };
  const { status, answer, closeReason } = list.questions.find((item) => item.id === id)!;
  return {
    stored: yield* storedQuestion(host, id),
    listed: status === "pending" ? status : `${status}: ${closeReason ?? answer}`,
  };
});

/** The bot's store with a to-do and one under it in review, and the list that clients read. */
const keepTodos = Effect.fn("test.keepTodos")(function* ({ bot }: StoreHost) {
  yield* Effect.promise(async () => {
    await NodeFSP.mkdir(bot.file("workspace"), { recursive: true });
    const db = new NodeSqlite.DatabaseSync(bot.file(BOT_SQLITE_PATH));
    db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE todos (
        id TEXT PRIMARY KEY, parent_id TEXT, text TEXT NOT NULL, status TEXT NOT NULL,
        due_at TEXT, status_at TEXT, closed_at TEXT
      ) STRICT;
      INSERT INTO todos (id, parent_id, text, status) VALUES
        ('trip', NULL, 'Plan the trip', 'review'), ('hotel', 'trip', 'Book a hotel', 'review');`);
    db.close();
    const listed = [
      { id: "trip", parentId: null, text: "Plan the trip", status: "review", dueAt: null },
      { id: "hotel", parentId: "trip", text: "Book a hotel", status: "review", dueAt: null },
    ];
    await NodeFSP.writeFile(bot.file("TODO.json"), JSON.stringify(listed));
  });
});

const todosOn = Effect.fn("test.todosOn")(function* ({ bot }: StoreHost) {
  type Todos = ReadonlyArray<{ readonly id: string; readonly status: string }>;
  const listed = decodeJson(
    yield* Effect.promise(() => NodeFSP.readFile(bot.file("TODO.json"), "utf8")),
  ) as Todos;
  const db = new NodeSqlite.DatabaseSync(bot.file(BOT_SQLITE_PATH), { readOnly: true });
  const stored = db.prepare("SELECT id, status FROM todos").all() as unknown as Todos;
  db.close();
  const show = (todos: Todos) => todos.map(({ id, status }) => `${id}: ${status}`);
  return { stored: show(stored), listed: show(listed) };
});
const inBoth = (...todos: ReadonlyArray<string>) => ({ stored: todos, listed: todos });
const IN_REVIEW = inBoth("trip: review", "hotel: review");
const CLOSED = inBoth("trip: done", "hotel: done");

it.live.each([
  { on: "main", links: "both" },
  { on: "backup", links: "both" },
  { on: "backup", links: "b-to-a" },
] as const)(
  "a question ignored on the $on machine closes where the bot runs, with no message, links $links",
  ({ on, links }) =>
    Effect.gen(function* () {
      const { a: main, b: backup, settle } = yield* openPair({ links });
      yield* askQuestions(main);
      yield* settle(1);
      yield* main.addRun("Long work", { status: "running" });
      const synced = yield* Deferred.make<void>();
      main.before.compare = Deferred.await(synced);
      backup.before.compare = Deferred.await(synced);
      const [mainChange, backupChange] = yield* Effect.forEach([main, backup], (host) =>
        Effect.forkChild(host.listsChange, { startImmediately: true }),
      );
      const host = on === "main" ? main : backup;

      yield* host.ignore(1);
      expect(yield* questionOn(main, 1)).toEqual(IGNORED);
      expect(yield* questionOn(main, 2)).toEqual(PENDING);
      expect(Option.isSome(yield* Fiber.join(mainChange!))).toBe(true);
      // The sync that brings it over hangs, and the next question does not wait for it.
      yield* host.ignore(3);
      expect(yield* questionOn(main, 3)).toEqual(IGNORED);
      expect(yield* questionOn(backup, 1)).toEqual(PENDING);

      yield* Deferred.succeed(synced, undefined);
      expect(Option.isSome(yield* Fiber.join(backupChange!))).toBe(true);
      yield* (links === "both" ? main : backup).syncNow;
      for (const id of [1, 3]) expect(yield* questionOn(backup, id)).toEqual(IGNORED);
      expect(yield* questionOn(backup, 2)).toEqual(PENDING);
      expect((yield* Effect.flip(host.ignore("1"))).reason).toBe("already_closed");
      expect(yield* main.turns).toEqual(["Long work: running"]);
      expect(yield* backup.turns).toEqual([]);
    }).pipe(Effect.provide(layerPair)),
);

it.live("a question that was answered or closed first keeps its result", () =>
  Effect.gen(function* () {
    const { a: main } = yield* openPair();
    yield* askQuestions(main);
    // The list of the clients still shows both.
    yield* changeStore(
      main,
      `UPDATE questions SET answer = 'Yes', answered_at = '${DateTime.formatIso(yield* DateTime.now)}' WHERE id = 1;
       UPDATE questions SET close_reason = 'Not needed', cancelled_at = '${DateTime.formatIso(yield* DateTime.now)}' WHERE id = 2;`,
    );
    const change = yield* Effect.forkChild(main.listsChange, { startImmediately: true });
    for (const id of [1, 2]) {
      expect((yield* Effect.flip(main.ignore(id))).reason).toBe("already_closed");
    }
    expect(Option.isSome(yield* Fiber.join(change))).toBe(true);
    expect(yield* questionOn(main, 1)).toEqual({
      stored: "answered: Yes",
      listed: "answered: Yes",
    });
    expect(yield* questionOn(main, 2)).toEqual({
      stored: "cancelled: Not needed",
      listed: "cancelled: Not needed",
    });
  }).pipe(Effect.provide(layerPair)),
);

it.live.each(["in the queue", "in the running turn", "on the backup"] as const)(
  "an answer that waits %s wins over ignoring its question",
  (where) =>
    Effect.gen(function* () {
      const { a: main, b: backup } = yield* openPair();
      yield* askQuestions(main);
      const answer = '[t3-answers v1]\n- Question 1 → Yes\n{"answers":[{"id":1,"answer":"Yes"}]}';
      const turn = yield* main.addRun("Long work", { status: "running" });
      if (where === "in the running turn") yield* main.steer(turn, answer);
      else {
        yield* (where === "in the queue" ? main : backup).addRun(answer, { status: "queued" });
      }
      for (const host of where === "on the backup" ? [backup, main] : [main]) {
        expect((yield* Effect.flip(host.ignore(1))).reason).toBe("already_closed");
      }
      expect(yield* questionOn(main, 1)).toEqual(PENDING);
      yield* main.ignore("2");
      expect(yield* questionOn(main, 2)).toEqual(IGNORED);
    }).pipe(Effect.provide(layerPair)),
);

it.live("a question stays open when the change does not reach the store of the bot", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { a: main, b: backup, settle } = yield* openPair();
    yield* askQuestions(main);
    yield* settle(1);

    yield* main.setPluggedIn(false);
    expect((yield* Effect.flip(backup.ignore(1))).reason).toBe("running_machine_unreachable");
    yield* main.setPluggedIn(true);
    for (const host of [main, backup]) expect(yield* questionOn(host, 1)).toEqual(PENDING);

    yield* main.remove("QUESTIONS.json");
    yield* fs.makeDirectory(main.bot.file("QUESTIONS.json"));
    expect((yield* Effect.flip(backup.ignore(1))).reason).toBe("write_failed");
    expect(yield* storedQuestion(main, 1)).toBe("pending");
  }).pipe(Effect.provide(layerPair)),
);

it.live("a machine that starts asks who runs the bot before it closes a question", () =>
  Effect.gen(function* () {
    const { a: main, b: backup, roles, time, settle } = yield* openPair();
    yield* askQuestions(main);
    yield* settle(1);

    // The backup took over while the main machine was off.
    yield* main.setPluggedIn(false);
    yield* backup.move(takeOver);
    yield* main.setPluggedIn(true);
    yield* main.restart;
    yield* main.ignore(1);
    expect(yield* roles).toEqual(["standby", "primary"]);
    expect(yield* questionOn(backup, 1)).toEqual(IGNORED);
    yield* settle();

    // Nobody answers: after a minute it goes on with what it knows.
    yield* main.setPluggedIn(false);
    yield* backup.restart;
    expect((yield* Effect.flip(backup.ignore(2))).reason).toBe("running_machine_unknown");
    expect(yield* questionOn(backup, 2)).toEqual(PENDING);
    yield* time.advance(60_000);
    yield* backup.ignore(2);
    expect(yield* questionOn(backup, 2)).toEqual(IGNORED);
  }).pipe(Effect.provide(layerPair)),
);

it.live("what is closed while the bot moves closes on the machine that then runs it", () =>
  Effect.gen(function* () {
    const { a: old, b: next, roles, settle } = yield* openPair();
    yield* askQuestions(old);
    yield* keepTodos(old);
    yield* settle(1);
    const lastSync = yield* Deferred.make<void>();
    const goOn = yield* Deferred.make<void>();
    next.before.compare = Effect.andThen(
      Deferred.succeed(lastSync, undefined),
      Deferred.await(goOn),
    );
    const move = yield* Effect.forkChild(next.move(runHere));
    yield* Deferred.await(lastSync);
    const asked = yield* Deferred.make<void>();
    next.before.heartbeat = Effect.asVoid(Deferred.succeed(asked, undefined));
    const closing = yield* Effect.forEach(
      [
        next.ignore(1),
        old.ignore(2),
        Effect.asVoid(next.closeTodo("hotel")),
        Effect.asVoid(old.closeTodo("trip")),
      ],
      (close) => Effect.forkChild(close, { startImmediately: true }),
    );
    yield* Deferred.await(asked);
    yield* Deferred.succeed(goOn, undefined);
    yield* Fiber.join(move);
    yield* Effect.forEach(closing, Fiber.join);
    expect(yield* roles).toEqual(["standby", "primary"]);
    yield* settle(1);
    for (const host of [old, next]) {
      expect(yield* questionOn(host, 1)).toEqual(IGNORED);
      expect(yield* questionOn(host, 2)).toEqual(IGNORED);
      expect(yield* todosOn(host)).toEqual(CLOSED);
    }

    // The machine that was asked gives the bot away before it gets to the question.
    next.before["ignore-question"] = next.move(moveToBackup).pipe(Effect.asVoid);
    expect((yield* Effect.flip(old.ignore(3))).reason).toBe("running_machine_unreachable");
    expect(yield* questionOn(old, 3)).toEqual(PENDING);
  }).pipe(Effect.provide(layerPair)),
);

it.live.each([
  { on: "main", links: "both" },
  { on: "backup", links: "both" },
  { on: "backup", links: "b-to-a" },
] as const)(
  "a to-do closed on the $on machine stays closed on both, with no message, links $links",
  ({ on, links }) =>
    Effect.gen(function* () {
      const { a: main, b: backup, settle } = yield* openPair({ links });
      yield* keepTodos(main);
      yield* settle(1);
      const backupChange = yield* Effect.forkChild(backup.listsChange, {
        startImmediately: true,
      });
      const { closedIds } = yield* (on === "main" ? main : backup).closeTodo("trip");
      expect(closedIds).toEqual(["trip", "hotel"]);
      expect(yield* todosOn(main)).toEqual(CLOSED);
      yield* settle(1);
      for (const host of [main, backup]) {
        expect(yield* todosOn(host)).toEqual(CLOSED);
        expect(yield* host.turns).toEqual([]);
      }
      expect(Option.isSome(yield* Fiber.join(backupChange))).toBe(true);
    }).pipe(Effect.provide(layerPair)),
);

it.live("a to-do stays open when its close does not reach the store of the bot", () =>
  Effect.gen(function* () {
    const { a: main, b: backup, roles, time, settle } = yield* openPair();
    const reasonOf = (host: typeof main) =>
      Effect.map(Effect.flip(host.closeTodo("trip")), ({ reason }) => reason);
    yield* keepTodos(main);
    yield* settle(1);

    yield* main.setPluggedIn(false);
    expect(yield* reasonOf(backup)).toBe("running_machine_unreachable");
    yield* main.setPluggedIn(true);
    yield* changeStore(main, "ALTER TABLE todos RENAME TO tasks;");
    expect(yield* reasonOf(backup)).toBe("todo_store_invalid");
    yield* changeStore(main, "ALTER TABLE tasks RENAME TO todos;");

    // Nobody tells a machine that starts who runs the bot. After a minute it goes on as before.
    yield* backup.setPluggedIn(false);
    yield* main.restart;
    expect(yield* reasonOf(main)).toBe("running_machine_unknown");
    for (const host of [main, backup]) expect(yield* todosOn(host)).toEqual(IN_REVIEW);
    yield* time.advance(60_000);
    yield* main.closeTodo("hotel");
    expect(yield* todosOn(main)).toEqual(inBoth("trip: review", "hotel: done"));

    // One that took the bot over meanwhile does.
    yield* backup.move(takeOver);
    yield* backup.setPluggedIn(true);
    yield* main.restart;
    yield* main.closeTodo("trip");
    expect(yield* roles).toEqual(["standby", "primary"]);
    expect((yield* todosOn(backup)).stored).toContain("trip: done");
  }).pipe(Effect.provide(layerPair)),
);

it.live("a bot that keeps its questions in JSON only has them ignored there", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { a: host } = yield* openPair({ paired: false });
    const reasonOf = (id: BotQuestionId) =>
      Effect.map(Effect.flip(host.ignore(id)), ({ reason }) => reason);
    expect(yield* reasonOf(1)).toBe("already_closed");

    const answered = listedQuestion("answered", { status: "answered", answer: "Yes" });
    const open = listedQuestion("open", { messageToolUseId: "tool-1" });
    yield* host.write(
      "QUESTIONS.json",
      JSON.stringify({ version: 1, note: "kept", questions: [answered, open] }),
    );
    yield* host.ignore("open");
    expect(yield* reasonOf("answered")).toBe("already_closed");
    expect(decodeJson(yield* host.read("QUESTIONS.json"))).toEqual({
      version: 1,
      note: "kept",
      questions: [
        answered,
        {
          ...open,
          status: "cancelled",
          resolvedAt: expect.any(String),
          closeReason: "무시함",
        },
      ],
    });

    yield* host.write("QUESTIONS.json", JSON.stringify({ version: 2, questions: [open] }));
    expect(yield* reasonOf("open")).toBe("question_list_unreadable");
    yield* fs.remove(host.bot.root, { recursive: true });
    expect(yield* reasonOf("open")).toBe("bot_folder_unavailable");
  }).pipe(Effect.provide(layerPair)),
);

it.live("a machine that was asked to pair, but not in the end, turns its routines on again", () =>
  Effect.gen(function* () {
    const { a: main, b: asked, settle } = yield* openPair({ paired: false });
    const fs = yield* FileSystem.FileSystem;
    const routine = botRoutine(asked.id, asked.projectId, { prompt: "own" });
    asked.tasks.set(routine.id, routine);
    asked.before.compare = Effect.fail(new BotSync.Refused({ status: 500 }));
    yield* main.pairWith(asked.id);
    expect(asked.routines()).toEqual(["own: off"]);
    // As if the answer had come too late.
    yield* fs.remove(`${main.bot.stateDir}/bot-sync.jsonc`);
    yield* settle();
    expect((yield* asked.status).enabled).toBe(false);
    expect(asked.routines()).toEqual(["own: on"]);
  }).pipe(Effect.provide(layerPair)),
);

it.live(
  "pairs bidirectionally, moves only by hand while the primary is out, steps the old primary down on return, and hands back cleanly",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dirA = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const dirB = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const scratchA = ProjectId.make("scratch-ha-a");
      const scratchB = ProjectId.make("scratch-ha-b");
      const botTaskId = ScheduledTaskId.make("scheduled-task:ha-routine");

      const schedulesA = makeInMemoryScheduledTasks([
        {
          id: botTaskId,
          title: "Bot heartbeat check",
          prompt: "Check bot tasks",
          enabled: true,
          schedule: { type: "interval", everyMs: 300_000 },
          projectId: scratchA,
          threadId: botThreadId(a.environmentId),
          threadMode: "continue",
          sendMode: "queue",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: DEFAULT_MODEL },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "user",
          creationSource: "web",
          createdAt: "2026-12-20T01:00:00.000Z",
          updatedAt: "2026-12-20T01:00:00.000Z",
          nextRunAt: "2026-12-21T01:00:00.000Z",
          lastRunAt: null,
          lastRunStatus: "never",
          lastRunError: null,
          runCount: 0,
        },
      ]);
      const schedulesB = makeInMemoryScheduledTasks();
      const dispatchedOnB: Array<
        Pick<ThreadManagement.ThreadManagementSendInput, "commandId" | "text" | "context">
      > = [];
      const mockThreadsB = Layer.succeed(ThreadManagement.ThreadManagementService, {
        sendToThread: (input: ThreadManagement.ThreadManagementSendInput) =>
          Effect.sync(() => {
            dispatchedOnB.push(input);
            return { runId: RunId.make("dispatched-1"), delivery: "queued" as const };
          }),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]);

      const noopNegotiate: Negotiate = () =>
        Effect.succeed({ accept: true, summary: "merged", question: "" });

      const hostA = yield* open(dirA, a.environmentId, noopNegotiate, true);
      const hostB = yield* open(dirB, b.environmentId, noopNegotiate, false);

      // Simulate A going down by toggling reachability on A's peer route.
      let hostADown = false;

      const linksLayerA = layerLinkingEnvironment(a);
      const linksLayerB = layerLinkingEnvironment(b);
      const linksCtxA = yield* Layer.build(linksLayerA);
      const linksCtxB = yield* Layer.build(linksLayerB);
      const linksA = Context.get(linksCtxA, PeerLinks.PeerLinks);
      const linksB = Context.get(linksCtxB, PeerLinks.PeerLinks);

      let serviceA = yield* BotSync.make({
        stateDir: hostA.stateDir,
        botFolder: Effect.succeedSome(hostA.root),
        negotiate: noopNegotiate,
        ensureThread: Effect.void,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxA),
            Layer.succeedContext(hostA.context),
            schedulesA.layer,
            makeScratchFoldersLayer(scratchA, hostA.root),
            FetchHttpClient.layer,
          ),
        ),
      );

      const realClock = yield* Clock.Clock;
      let clockOffsetBMs = 0;
      const offsetClockB: Clock.Clock = {
        currentTimeMillisUnsafe: () => realClock.currentTimeMillisUnsafe() + clockOffsetBMs,
        currentTimeMillis: Effect.sync(() => realClock.currentTimeMillisUnsafe() + clockOffsetBMs),
        currentTimeNanosUnsafe: () =>
          realClock.currentTimeNanosUnsafe() + BigInt(clockOffsetBMs) * 1_000_000n,
        currentTimeNanos: Effect.sync(
          () => realClock.currentTimeNanosUnsafe() + BigInt(clockOffsetBMs) * 1_000_000n,
        ),
        monotonicTimeNanosUnsafe: () =>
          realClock.monotonicTimeNanosUnsafe() + BigInt(clockOffsetBMs) * 1_000_000n,
        monotonicTimeNanos: Effect.sync(
          () => realClock.monotonicTimeNanosUnsafe() + BigInt(clockOffsetBMs) * 1_000_000n,
        ),
        sleep: (duration) => realClock.sleep(duration),
      };

      const serviceB = yield* BotSync.make({
        stateDir: hostB.stateDir,
        botFolder: Effect.succeedSome(hostB.root),
        negotiate: noopNegotiate,
        ensureThread: Effect.void,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxB),
            Layer.succeedContext(hostB.context),
            schedulesB.layer,
            makeScratchFoldersLayer(scratchB, hostB.root),
            mockThreadsB,
            FetchHttpClient.layer,
          ),
        ),
        Effect.provideService(Clock.Clock, offsetClockB),
      );

      const dynamicBotSyncA = Layer.succeed(
        BotSync.BotSync,
        BotSync.BotSync.of({
          accept: (caller, request) =>
            hostADown
              ? Effect.fail(new BotSync.Refused({ cause: 503 }))
              : serviceA.accept(caller, request),
          getStatus: () => serviceA.getStatus(),
          getPeerWork: () => serviceA.getPeerWork(),
          listCandidates: () => serviceA.listCandidates(),
          pair: (input) => serviceA.pair(input),
          unpair: () => serviceA.unpair(),
          failover: (input) => serviceA.failover(input),
          syncNow: () => serviceA.syncNow(),
          ignoreQuestion: (input) => serviceA.ignoreQuestion(input),
          closeTodos: (input) => serviceA.closeTodos(input),
          questionChanges: serviceA.questionChanges,
          runMonitorTick: () => serviceA.runMonitorTick(),
        }),
      );

      const serverCtxA = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const peerA = yield* servePeer(
        a,
        Layer.empty,
        BotSync.route.pipe(Layer.provide(dynamicBotSyncA)),
      ).pipe(Effect.provide(serverCtxA));

      const serverCtxB = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const peerB = yield* servePeer(
        b,
        Layer.empty,
        BotSync.route.pipe(Layer.provide(Layer.succeed(BotSync.BotSync, serviceB))),
      ).pipe(Effect.provide(serverCtxB));

      // Link both machines mutually with full-access.
      yield* linkTo(linksA, peerB, "full-access");
      yield* linkTo(linksB, peerA, "full-access");

      // Verify client HTTP control routes enforce auth and report eligible pairing candidates.
      const httpClient = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
      const unauthRes = yield* HttpClient.withScope(httpClient).execute(
        HttpClientRequest.get(`${peerA.url}${BOT_SYNC_STATUS_ROUTE}`),
      );
      expect(unauthRes.status).toBe(401);
      const clientSessionA = yield* peerA.auth.issueSession();
      const candRes = yield* HttpClient.withScope(httpClient).execute(
        HttpClientRequest.get(`${peerA.url}${BOT_SYNC_CANDIDATES_ROUTE}`).pipe(
          HttpClientRequest.setHeaders({ authorization: `Bearer ${clientSessionA.token}` }),
        ),
      );
      expect(candRes.status).toBe(200);
      const candJson = (yield* candRes.json) as {
        candidates: Array<{ environmentId: string; eligible: boolean }>;
      };
      expect(candJson.candidates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ environmentId: b.environmentId, eligible: true }),
        ]),
      );

      // Seed A with WAL SQLite, task file, message, and an unstarted queued run.
      yield* hostA.say(0, "primary work before outage");
      yield* hostA.say(
        2,
        `${REPLY_LINK} send it`,
        "user",
        "test",
        replyRecord("Draft the quarterly report"),
      );
      yield* hostA.say(
        3,
        `${REPLY_LINK} rotate it`,
        "user",
        "test",
        replyRecord("Here it is", " token=abc"),
      );
      yield* hostA.say(
        4,
        `${REPLY_LINK.replace("Report", "Token: 1,200 used")} go on`,
        "user",
        "test",
        replyRecord("Token: 1,200 used"),
      );
      yield* fs.makeDirectory(hostA.file("scripts"));
      yield* fs.writeFileString(
        hostA.file("scripts/auth.mjs"),
        "const auth = 'Bearer fake-fixture-value';",
      );
      yield* fs.writeFileString(hostB.file("binary.txt"), "a\0b");
      yield* fs.writeFileString(
        hostA.file("TODO.json"),
        JSON.stringify([{ id: "todo-1", status: "open" }]),
      );
      yield* fs.makeDirectory(hostA.file("workspace"), { recursive: true });
      const dbA = new NodeSqlite.DatabaseSync(hostA.file(BOT_SQLITE_PATH));
      dbA.exec(
        "PRAGMA journal_mode=WAL; CREATE TABLE todos(id TEXT PRIMARY KEY, text TEXT); INSERT INTO todos VALUES ('todo-1', 'from primary');",
      );
      dbA.close();

      const sinkA = Context.get(hostA.context, EventSink.EventSinkV2);
      const qTime = DateTime.makeUnsafe(5_000);
      const qRun = makeRun(botThreadId(a.environmentId), RunId.make("local:pending-1"), qTime, {
        ordinal: 2,
        status: "queued",
        userMessageId: MessageId.make("msg-pending-1"),
      });
      yield* sinkA.write({
        events: [
          runEvent("ev-pq1", "run.created", qRun),
          {
            id: EventId.make("ev-pm1"),
            type: "message.updated",
            threadId: botThreadId(a.environmentId),
            runId: qRun.id,
            occurredAt: qTime,
            payload: {
              id: MessageId.make("msg-pending-1"),
              threadId: botThreadId(a.environmentId),
              runId: qRun.id,
              nodeId: null,
              role: "user",
              text: `${REPLY_LINK} Finish queued report after failover`,
              context: { version: 1, records: [replyRecord("Draft the quarterly report")] },
              attachments: [],
              streaming: false,
              createdBy: "user",
              creationSource: "web",
              createdAt: qTime,
              updatedAt: qTime,
            },
          },
        ],
      });

      // 1. One-click pairing from A sets up both hosts without manual JSONC.
      const statusA1 = yield* serviceA.pair({
        peerEnvironmentId: b.environmentId,
        preferredPrimaryId: a.environmentId,
      });
      expect(statusA1.enabled).toBe(true);
      expect(statusA1.role).toBe("primary");
      expect(statusA1.epoch).toBe(1);
      expect(statusA1.primaryEnvironmentId).toBe(a.environmentId);

      // Run one heartbeat/sync cycle on both sides so B mirrors the queued run and primes its clock.
      yield* serviceA.runMonitorTick();
      yield* serviceB.runMonitorTick().pipe(Effect.provideService(Clock.Clock, offsetClockB));
      const statusB1 = yield* serviceB.getStatus();
      expect(statusB1.enabled).toBe(true);
      expect(statusB1.role).toBe("standby");
      expect(statusB1.epoch).toBe(1);
      expect(statusB1.pendingRunCount).toBe(1);
      expect(statusB1.skippedFiles).toEqual([{ path: "binary.txt", reason: "invalid-text" }]);
      expect(yield* fs.exists(hostB.file("scripts/auth.mjs"))).toBe(false);
      expect(schedulesA.tasks.get(botTaskId)?.enabled).toBe(true);
      expect(schedulesB.tasks.get(botTaskId)?.enabled).toBe(false);

      // Verify authenticated status endpoint reflects paired primary state.
      const statusHttpRes = yield* HttpClient.withScope(httpClient).execute(
        HttpClientRequest.get(`${peerA.url}${BOT_SYNC_STATUS_ROUTE}`).pipe(
          HttpClientRequest.setHeaders({ authorization: `Bearer ${clientSessionA.token}` }),
        ),
      );
      expect(statusHttpRes.status).toBe(200);
      const statusHttpJson = (yield* statusHttpRes.json) as {
        enabled: boolean;
        role: string;
        epoch: number;
      };
      expect(statusHttpJson).toMatchObject({ enabled: true, role: "primary", epoch: 1 });
      expect(statusHttpJson).toHaveProperty("skippedFiles", [
        { path: "scripts/auth.mjs", reason: "secret" },
      ]);
      expect(JSON.stringify(statusHttpJson)).not.toContain("fake-fixture-value");
      yield* fs.writeFileString(
        hostA.file("scripts/auth.mjs"),
        "const auth = `Bearer ${peer.token}`;",
      );
      expect((yield* serviceA.syncNow()).skippedFiles).toBeUndefined();
      expect(yield* fs.exists(hostB.file("scripts/auth.mjs"))).toBe(true);

      // 2. Primary A dies. However long it stays away, B runs the bot only once the user says so.
      hostADown = true;
      for (const name of ["bot-sync.jsonc", "bot-ha-state.json"]) {
        const file = path.join(hostB.stateDir, name);
        const { takenRuns: _, ...saved } = decodeJson(yield* fs.readFileString(file)) as Record<
          string,
          unknown
        >;
        yield* fs.writeFileString(file, encodePolicy({ ...saved, fromAnotherBuild: 1 }));
      }
      for (let checks = 0; checks < 6; checks += 1) {
        clockOffsetBMs += 10 * 60_000;
        yield* serviceB.runMonitorTick().pipe(Effect.provideService(Clock.Clock, offsetClockB));
      }
      expect(
        yield* serviceB.getStatus().pipe(Effect.provideService(Clock.Clock, offsetClockB)),
      ).toMatchObject({
        role: "standby",
        epoch: 1,
        primaryEnvironmentId: a.environmentId,
        peerConnection: "unreachable",
      });
      expect(schedulesB.tasks.get(botTaskId)?.enabled).toBe(false);
      expect(dispatchedOnB).toHaveLength(0);

      // Non-forced manual promotion refuses while peer is unreachable (forces explicit confirm).
      expect(yield* Effect.flip(serviceB.failover({ action: "promote-local" }))).toBeInstanceOf(
        BotSync.Refused,
      );
      const statusB2 = yield* serviceB.failover({ action: "promote-local", force: true });
      expect(statusB2.role).toBe("primary");
      expect(statusB2.epoch).toBe(2);
      expect(statusB2.primaryEnvironmentId).toBe(b.environmentId);
      // Standby's scheduled task is now enabled and the mirrored queued run was dispatched once!
      expect(schedulesB.tasks.get(botTaskId)?.enabled).toBe(true);
      expect(dispatchedOnB).toHaveLength(1);
      expect(dispatchedOnB[0]).toMatchObject({
        text: `${REPLY_LINK} Finish queued report after failover`,
        context: { records: [replyRecord("Draft the quarterly report")] },
      });
      // A synced reply keeps its quote. One that holds a secret goes, and the message stays.
      const { turnItems: itemsOnB } = yield* Context.get(
        hostB.context,
        ProjectionStore.ProjectionStoreV2,
      ).getThreadRecords(botThreadId(b.environmentId), ["turnItems"], {
        turnItemTypes: ["user_message"],
      });
      expect(
        itemsOnB.flatMap((item) =>
          item.type === "user_message" && /(?:send it|rotate it|go on)$/.test(item.text)
            ? [[item.text, item.context?.records]]
            : [],
        ),
      ).toEqual([
        [`${REPLY_LINK} send it`, [replyRecord("Draft the quarterly report")]],
        ["rotate it", undefined],
        ["go on", undefined],
      ]);
      expect(
        formatBotPeerRows(
          botThreadId(b.environmentId),
          itemsOnB.filter((item) => item.type === "user_message"),
        ),
      ).toContain("[Reply to the user's own message response_report: t3_thread_read({");

      // Both B (new primary) and isolated A write to WAL SQLite while partitioned (split-brain divergence).
      yield* hostB.say(1, "standby took over work");
      const dbB = new NodeSqlite.DatabaseSync(hostB.file(BOT_SQLITE_PATH));
      dbB.exec("INSERT INTO todos VALUES ('todo-2', 'added on failover primary');");
      dbB.close();

      const dbADiverged = new NodeSqlite.DatabaseSync(hostA.file(BOT_SQLITE_PATH));
      dbADiverged.exec("INSERT INTO todos VALUES ('todo-stale', 'offline write on old primary');");
      dbADiverged.close();

      // 3. Old primary A reboots from its stale epoch=1 primary state with scheduled task STILL enabled!
      hostADown = false;
      expect(schedulesA.tasks.get(botTaskId)?.enabled).toBe(true);
      serviceA = yield* BotSync.make({
        stateDir: hostA.stateDir,
        botFolder: Effect.succeedSome(hostA.root),
        negotiate: noopNegotiate,
        ensureThread: Effect.void,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxA),
            Layer.succeedContext(hostA.context),
            schedulesA.layer,
            makeScratchFoldersLayer(scratchA, hostA.root),
            FetchHttpClient.layer,
          ),
        ),
      );

      // The first check of the returning A hears B at epoch 2, so A yields.
      yield* serviceA.runMonitorTick();
      const statusA2 = yield* serviceA.getStatus();
      expect(statusA2.role).toBe("standby");
      expect(statusA2.epoch).toBe(2);
      expect(statusA2.primaryEnvironmentId).toBe(b.environmentId);
      // Split-brain prevented: A's scheduled task was paused automatically!
      expect(schedulesA.tasks.get(botTaskId)?.enabled).toBe(false);
      expect(schedulesB.tasks.get(botTaskId)?.enabled).toBe(true);

      // Sync from B (primary, epoch 2) reconciles B's winner SQLite into A and backs up A's diverged DB!
      yield* serviceB.syncNow();
      expect(yield* hostA.texts).toContain("standby took over work");
      const dbAAfter = new NodeSqlite.DatabaseSync(hostA.file(BOT_SQLITE_PATH), { readOnly: true });
      try {
        expect(dbAAfter.prepare("SELECT id FROM todos ORDER BY id").all()).toEqual([
          { id: "todo-1" },
          { id: "todo-2" },
        ]);
      } finally {
        dbAAfter.close();
      }
      const backupsA = yield* fs.readDirectory(path.join(hostA.stateDir, "bot-backups"));
      expect(
        backupsA.some((name) => name.startsWith("diverged-") && name.endsWith(".sqlite")),
      ).toBe(true);

      // 4. B gives the bot back to A (epoch 3, zero schedule overlap).
      const statusB3 = yield* serviceB.failover({ action: "handover-to-peer" });
      expect(statusB3.role).toBe("standby");
      expect(statusB3.epoch).toBe(3);
      expect(statusB3.primaryEnvironmentId).toBe(a.environmentId);
      expect(schedulesB.tasks.get(botTaskId)?.enabled).toBe(false);

      const statusA3 = yield* serviceA.getStatus();
      expect(statusA3.role).toBe("primary");
      expect(statusA3.epoch).toBe(3);
      expect(statusA3.primaryEnvironmentId).toBe(a.environmentId);
      expect(schedulesA.tasks.get(botTaskId)?.enabled).toBe(true);

      // Idempotency: queued run was never dispatched a second time.
      expect(dispatchedOnB).toHaveLength(1);

      // 5. Unpair removes policies on both hosts without touching bot data.
      const unpairedA = yield* serviceA.unpair();
      expect(unpairedA.enabled).toBe(false);
      const unpairedB = yield* serviceB.getStatus();
      expect(unpairedB.enabled).toBe(false);
      expect(yield* fs.exists(hostA.file(BOT_SQLITE_PATH))).toBe(true);
      expect(yield* fs.exists(hostB.file(BOT_SQLITE_PATH))).toBe(true);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live(
  "keeps legacy outbound-to-inbound policies without preferredPrimary in safe sync-only mode without inverting leadership or pausing schedules",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dirA = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const dirB = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const scratchA = ProjectId.make("scratch-legacy-a");
      const scratchB = ProjectId.make("scratch-legacy-b");
      const botTaskId = ScheduledTaskId.make("scheduled-task:legacy-primary");
      const noopNegotiate: Negotiate = () =>
        Effect.succeed({ accept: true, summary: "merged", question: "" });

      // A is the real active host (inbound only in legacy policy); B initiates outbound sync.
      const schedulesA = makeInMemoryScheduledTasks([
        {
          id: botTaskId,
          title: "Primary live schedule",
          prompt: "Run routine",
          enabled: true,
          schedule: { type: "interval", everyMs: 300_000 },
          projectId: scratchA,
          threadId: botThreadId(a.environmentId),
          threadMode: "continue",
          sendMode: "queue",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: DEFAULT_MODEL },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "user",
          creationSource: "web",
          createdAt: "2026-12-20T01:00:00.000Z",
          updatedAt: "2026-12-20T01:00:00.000Z",
          nextRunAt: "2026-12-21T01:00:00.000Z",
          lastRunAt: null,
          lastRunStatus: "never",
          lastRunError: null,
          runCount: 0,
        },
      ]);
      const schedulesB = makeInMemoryScheduledTasks();
      const hostA = yield* open(dirA, a.environmentId, noopNegotiate, true);
      const hostB = yield* open(dirB, b.environmentId, noopNegotiate, false);
      const linksCtxA = yield* Layer.build(layerLinkingEnvironment(a));
      const linksCtxB = yield* Layer.build(layerLinkingEnvironment(b));
      const linksB = Context.get(linksCtxB, PeerLinks.PeerLinks);

      const serviceA = yield* BotSync.make({
        stateDir: hostA.stateDir,
        botFolder: Effect.succeedSome(hostA.root),
        negotiate: noopNegotiate,
        ensureThread: Effect.void,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxA),
            Layer.succeedContext(hostA.context),
            schedulesA.layer,
            makeScratchFoldersLayer(scratchA, hostA.root),
            FetchHttpClient.layer,
          ),
        ),
      );
      const serviceB = yield* BotSync.make({
        stateDir: hostB.stateDir,
        botFolder: Effect.succeedSome(hostB.root),
        negotiate: noopNegotiate,
        ensureThread: Effect.void,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxB),
            Layer.succeedContext(hostB.context),
            schedulesB.layer,
            makeScratchFoldersLayer(scratchB, hostB.root),
            FetchHttpClient.layer,
          ),
        ),
      );

      const serverCtxA = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const peerA = yield* servePeer(
        a,
        Layer.empty,
        BotSync.route.pipe(Layer.provide(Layer.succeed(BotSync.BotSync, serviceA))),
      ).pipe(Effect.provide(serverCtxA));
      yield* linkTo(linksB, peerA, "full-access");
      const sessionOnA = (yield* peerA.linkedSessions)[0]!.sessionId;

      // Write legacy policies WITHOUT preferredPrimary: B outbound -> A inbound.
      yield* fs.writeFileString(
        path.join(hostB.stateDir, "bot-sync.jsonc"),
        encodePolicy({ folder: hostB.root, outbound: [a.environmentId], inbound: [] }),
      );
      yield* fs.writeFileString(
        path.join(hostA.stateDir, "bot-sync.jsonc"),
        encodePolicy({
          folder: hostA.root,
          outbound: [],
          inbound: [{ environmentId: b.environmentId, sessionId: sessionOnA }],
        }),
      );

      // Seed A with live SQLite data and B with an older local SQLite copy.
      yield* fs.makeDirectory(hostA.file("workspace"), { recursive: true });
      yield* fs.makeDirectory(hostB.file("workspace"), { recursive: true });
      const dbA = new NodeSqlite.DatabaseSync(hostA.file(BOT_SQLITE_PATH));
      dbA.exec(
        "PRAGMA journal_mode=WAL; CREATE TABLE todos(id TEXT PRIMARY KEY, text TEXT); INSERT INTO todos VALUES ('live-a', 'keep me');",
      );
      dbA.close();
      const dbB = new NodeSqlite.DatabaseSync(hostB.file(BOT_SQLITE_PATH));
      dbB.exec(
        "PRAGMA journal_mode=WAL; CREATE TABLE todos(id TEXT PRIMARY KEY, text TEXT); INSERT INTO todos VALUES ('stale-b', 'old copy');",
      );
      dbB.close();

      yield* serviceA.runMonitorTick();
      yield* serviceB.runMonitorTick();

      const statusA = yield* serviceA.getStatus();
      const statusB = yield* serviceB.getStatus();
      expect(statusA.enabled).toBe(true);
      expect(statusA.role).toBeNull();
      expect(statusB.enabled).toBe(true);
      expect(statusB.role).toBeNull();

      // A's live schedule stays enabled; B mirrors it paused so it never double-fires.
      expect(schedulesA.tasks.get(botTaskId)?.enabled).toBe(true);
      expect(schedulesB.tasks.get(botTaskId)?.enabled).toBe(false);

      // A's live SQLite was NOT overwritten by B's stale copy; B pulled A's snapshot cleanly.
      const dbAAfter = new NodeSqlite.DatabaseSync(hostA.file(BOT_SQLITE_PATH), { readOnly: true });
      const dbBAfter = new NodeSqlite.DatabaseSync(hostB.file(BOT_SQLITE_PATH), { readOnly: true });
      try {
        expect(dbAAfter.prepare("SELECT id FROM todos").all()).toEqual([{ id: "live-a" }]);
        expect(dbBAfter.prepare("SELECT id FROM todos").all()).toEqual([{ id: "live-a" }]);
      } finally {
        dbAAfter.close();
        dbBAfter.close();
      }
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live(
  "syncs lightweight coding and finished-turn token metadata bidirectionally, skips unchanged hashes, scrubs sensitive titles, and cleans up on unpair",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dirA = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const dirB = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const scratchA = ProjectId.make("scratch-work-a");
      const scratchB = ProjectId.make("scratch-work-b");
      const noopNegotiate: Negotiate = () =>
        Effect.succeed({ accept: true, summary: "merged", question: "" });

      const hostA = yield* open(dirA, a.environmentId, noopNegotiate, true);
      const hostB = yield* open(dirB, b.environmentId, noopNegotiate, false);
      const sqlA = Context.get(hostA.context, SqlClient.SqlClient);
      const sqlB = Context.get(hostB.context, SqlClient.SqlClient);
      const sinkA = Context.get(hostA.context, EventSink.EventSinkV2);
      const sinkB = Context.get(hostB.context, EventSink.EventSinkV2);

      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const finishedHourIso = DateTime.formatIso(DateTime.subtract(now, { hours: 1 }));

      // Give bot A a thread group, a launched thread, a sensitive-titled launched thread,
      // a delegated child thread, one finished turn, and one still-running turn.
      const botAThreadId = botThreadId(a.environmentId);
      const launchedAThreadId = ThreadId.make("thread:launched-a");
      const secretAThreadId = ThreadId.make("thread:secret-a");
      const childAThreadId = ThreadId.make("thread:child-a");
      yield* sqlA`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.group', json(${encodePolicy({ id: "group-a", name: "Bot A" })}))
        WHERE thread_id = ${botAThreadId}`;

      const launchedShell = {
        ...idleThreadProjection(liveThreadShell(launchedAThreadId, { activeRunId: null })).thread,
        title: "Implement peer work sync",
        createdBy: "agent" as const,
        creationSource: "mcp" as const,
        group: { id: "group-a", name: "Bot A" },
        updatedAt: now,
      };
      const secretShell = {
        ...idleThreadProjection(liveThreadShell(secretAThreadId, { activeRunId: null })).thread,
        title: "Rotate key sk-ant-api03-supersecretvalue1234567890",
        createdBy: "agent" as const,
        creationSource: "mcp" as const,
        group: { id: "group-a", name: "Bot A" },
        updatedAt: now,
      };
      const childShell = {
        ...idleThreadProjection(liveThreadShell(childAThreadId, { activeRunId: null })).thread,
        title: "Write metadata tests",
        updatedAt: now,
      };
      yield* sinkA.write({
        events: [
          {
            id: EventId.make("evt:launched-a"),
            type: "thread.created",
            threadId: launchedAThreadId,
            occurredAt: now,
            payload: launchedShell,
          },
          {
            id: EventId.make("evt:secret-a"),
            type: "thread.created",
            threadId: secretAThreadId,
            occurredAt: now,
            payload: secretShell,
          },
          {
            id: EventId.make("evt:child-a"),
            type: "thread.created",
            threadId: childAThreadId,
            occurredAt: now,
            payload: childShell,
          },
        ],
      });
      yield* sqlA`INSERT INTO orchestration_v2_projection_subagents ${sqlA.insert({
        subagent_id: "sub-a-1",
        thread_id: botAThreadId,
        run_id: null,
        parent_node_id: `node:${botAThreadId}`,
        provider: "claudeAgent",
        provider_thread_id: null,
        child_thread_id: childAThreadId,
        origin: "app_owned",
        status: "completed",
        started_at: finishedHourIso,
        completed_at: finishedHourIso,
        updated_at: finishedHourIso,
        payload_json: encodePolicy({ title: "Write metadata tests", model: "claude-opus-4-6" }),
      })}`;
      yield* sqlA`INSERT INTO orchestration_v2_projection_provider_turns ${sqlA.insert({
        provider_turn_id: "turn-a-finished",
        thread_id: childAThreadId,
        provider_thread_id: "provider-a-1",
        node_id: `node:${childAThreadId}`,
        run_attempt_id: null,
        ordinal: 1,
        status: "completed",
        started_at: finishedHourIso,
        completed_at: finishedHourIso,
        payload_json: encodePolicy({
          model: "claude-opus-4-6",
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 1200,
            cachedInputTokens: 400,
            cacheCreationTokens: 100,
            outputTokens: 300,
            reasoningTokens: 50,
          },
        }),
      })}`;
      yield* sqlA`INSERT INTO orchestration_v2_projection_provider_turns ${sqlA.insert({
        provider_turn_id: "turn-a-running",
        thread_id: botAThreadId,
        provider_thread_id: "provider-a-2",
        node_id: `node:${botAThreadId}`,
        run_attempt_id: null,
        ordinal: 2,
        status: "running",
        started_at: nowIso,
        completed_at: null,
        payload_json: encodePolicy({
          model: "claude-opus-4-6",
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 99999,
            outputTokens: 99999,
          },
        }),
      })}`;

      // Give bot B one launched thread and one finished main turn.
      const botBThreadId = botThreadId(b.environmentId);
      const launchedBThreadId = ThreadId.make("thread:launched-b");
      yield* sqlB`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.group', json(${encodePolicy({ id: "group-b", name: "Bot B" })}))
        WHERE thread_id = ${botBThreadId}`;
      yield* sinkB.write({
        events: [
          {
            id: EventId.make("evt:launched-b"),
            type: "thread.created",
            threadId: launchedBThreadId,
            occurredAt: now,
            payload: {
              ...idleThreadProjection(liveThreadShell(launchedBThreadId, { activeRunId: null }))
                .thread,
              title: "Standby coding session",
              createdBy: "agent" as const,
              creationSource: "mcp" as const,
              group: { id: "group-b", name: "Bot B" },
              updatedAt: now,
            },
          },
        ],
      });
      yield* sqlB`INSERT INTO orchestration_v2_projection_provider_turns ${sqlB.insert({
        provider_turn_id: "turn-b-finished",
        thread_id: botBThreadId,
        provider_thread_id: "provider-b-1",
        node_id: `node:${botBThreadId}`,
        run_attempt_id: null,
        ordinal: 1,
        status: "completed",
        started_at: finishedHourIso,
        completed_at: finishedHourIso,
        payload_json: encodePolicy({
          model: "gpt-5.4",
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 500,
            outputTokens: 120,
          },
        }),
      })}`;

      const linksCtxA = yield* Layer.build(layerLinkingEnvironment(a));
      const linksCtxB = yield* Layer.build(layerLinkingEnvironment(b));
      const linksB = Context.get(linksCtxB, PeerLinks.PeerLinks);
      const schedulesA = makeInMemoryScheduledTasks();
      const schedulesB = makeInMemoryScheduledTasks();

      const serviceA = yield* BotSync.make({
        stateDir: hostA.stateDir,
        botFolder: Effect.succeedSome(hostA.root),
        negotiate: noopNegotiate,
        ensureThread: Effect.void,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxA),
            Layer.succeedContext(hostA.context),
            schedulesA.layer,
            makeScratchFoldersLayer(scratchA, hostA.root),
            FetchHttpClient.layer,
          ),
        ),
      );
      const serviceB = yield* BotSync.make({
        stateDir: hostB.stateDir,
        botFolder: Effect.succeedSome(hostB.root),
        negotiate: noopNegotiate,
        ensureThread: Effect.void,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxB),
            Layer.succeedContext(hostB.context),
            schedulesB.layer,
            makeScratchFoldersLayer(scratchB, hostB.root),
            FetchHttpClient.layer,
          ),
        ),
      );

      const serverCtxA = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const peerA = yield* servePeer(
        a,
        Layer.empty,
        BotSync.route.pipe(Layer.provide(Layer.succeed(BotSync.BotSync, serviceA))),
      ).pipe(Effect.provide(serverCtxA));
      yield* linkTo(linksB, peerA, "full-access");
      const sessionOnA = (yield* peerA.linkedSessions)[0]!.sessionId;

      yield* fs.writeFileString(
        path.join(hostB.stateDir, "bot-sync.jsonc"),
        encodePolicy({
          folder: hostB.root,
          outbound: [a.environmentId],
          inbound: [],
          preferredPrimary: a.environmentId,
        }),
      );
      yield* fs.writeFileString(
        path.join(hostA.stateDir, "bot-sync.jsonc"),
        encodePolicy({
          folder: hostA.root,
          outbound: [],
          inbound: [{ environmentId: b.environmentId, sessionId: sessionOnA }],
          preferredPrimary: a.environmentId,
        }),
      );

      yield* serviceB.syncNow();

      const workOnB = yield* serviceB.getPeerWork();
      expect(workOnB.snapshots).toHaveLength(1);
      const snapshotOfA = workOnB.snapshots[0]!;
      expect(snapshotOfA.sourceEnvironmentId).toBe(a.environmentId);
      expect(snapshotOfA.sourceMachineLabel).toBe("Laptop");
      expect(snapshotOfA.agents.map((agent) => agent.title).sort()).toEqual([
        "Implement peer work sync",
        "Thread",
        "Write metadata tests",
      ]);
      // Running turn (99999 tokens) is excluded; finished child turn is included.
      expect(snapshotOfA.tokenBuckets).toHaveLength(1);
      expect(snapshotOfA.tokenBuckets[0]?.itemKey).toBe(`delegation:${childAThreadId}`);
      expect(snapshotOfA.tokenBuckets[0]?.totals.uncachedInputTokens).toBe(700);
      expect(snapshotOfA.tokenBuckets[0]?.totals.outputTokens).toBe(300);

      // Bidirectional: A also received B's snapshot on the same sync pass.
      const workOnA = yield* serviceA.getPeerWork();
      expect(workOnA.snapshots).toHaveLength(1);
      expect(workOnA.snapshots[0]?.sourceEnvironmentId).toBe(b.environmentId);
      expect(workOnA.snapshots[0]?.sourceMachineLabel).toBe("Desktop");
      expect(workOnA.snapshots[0]?.agents.map((agent) => agent.title)).toEqual([
        "Standby coding session",
      ]);
      expect(workOnA.snapshots[0]?.tokenBuckets[0]?.totals.uncachedInputTokens).toBe(500);

      // Serialized snapshot stays compact (well under 512 KB cap).
      const serializedBytes = Buffer.byteLength(JSON.stringify(snapshotOfA));
      expect(serializedBytes).toBeGreaterThan(200);
      expect(serializedBytes).toBeLessThan(16 * 1024);

      // HTTP endpoint requires auth and exposes the stored snapshots cleanly.
      const httpClient = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
      const unauthRes = yield* HttpClient.withScope(httpClient).execute(
        HttpClientRequest.get(`${peerA.url}${BOT_SYNC_PEER_WORK_ROUTE}`),
      );
      expect(unauthRes.status).toBe(401);
      const clientSessionA = yield* peerA.auth.issueSession();
      const httpResponse = yield* HttpClient.withScope(httpClient).execute(
        HttpClientRequest.get(`${peerA.url}${BOT_SYNC_PEER_WORK_ROUTE}`).pipe(
          HttpClientRequest.setHeaders({ authorization: `Bearer ${clientSessionA.token}` }),
        ),
      );
      expect(httpResponse.status).toBe(200);
      const decodedHttp = yield* decodePeerWorkResponse(yield* httpResponse.json);
      expect(decodedHttp.snapshots).toHaveLength(1);
      expect(decodedHttp.snapshots[0]?.sourceEnvironmentId).toBe(b.environmentId);

      // Unchanged sync keeps the exact same contentHash and skips resending `workSnapshot`.
      const hashBefore = snapshotOfA.contentHash;
      const capturedBefore = snapshotOfA.capturedAt;
      yield* serviceB.syncNow();
      const workOnBAfter = yield* serviceB.getPeerWork();
      expect(workOnBAfter.snapshots[0]?.contentHash).toBe(hashBefore);
      expect(workOnBAfter.snapshots[0]?.capturedAt).toBe(capturedBefore);

      // Unpairing clears cached peer snapshots on the local host.
      yield* serviceB.unpair();
      expect((yield* serviceB.getPeerWork()).snapshots).toEqual([]);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live(
  "listCandidates filters out peers without the sync status endpoint and orders the already-syncing peer first",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dirA = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const dirB = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const scratchA = ProjectId.make("scratch-cand-a");
      const scratchB = ProjectId.make("scratch-cand-b");
      const noopNegotiate: Negotiate = () =>
        Effect.succeed({ accept: true, summary: "merged", question: "" });

      const hostA = yield* open(dirA, a.environmentId, noopNegotiate, true);
      const hostB = yield* open(dirB, b.environmentId, noopNegotiate, false);
      const legacyDescriptor = descriptorOf("env-legacy", "AAA-Legacy");
      const linksCtxA = yield* Layer.build(layerLinkingEnvironment(a));
      const linksCtxB = yield* Layer.build(layerLinkingEnvironment(b));
      const linksA = Context.get(linksCtxA, PeerLinks.PeerLinks);

      const serviceA = yield* BotSync.make({
        stateDir: hostA.stateDir,
        botFolder: Effect.succeedSome(hostA.root),
        negotiate: noopNegotiate,
        ensureThread: Effect.void,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxA),
            Layer.succeedContext(hostA.context),
            makeInMemoryScheduledTasks().layer,
            makeScratchFoldersLayer(scratchA, hostA.root),
            FetchHttpClient.layer,
          ),
        ),
      );

      const serviceB = yield* BotSync.make({
        stateDir: hostB.stateDir,
        botFolder: Effect.succeedSome(hostB.root),
        negotiate: noopNegotiate,
        ensureThread: Effect.void,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxB),
            Layer.succeedContext(hostB.context),
            makeInMemoryScheduledTasks().layer,
            makeScratchFoldersLayer(scratchB, hostB.root),
            FetchHttpClient.layer,
          ),
        ),
      );

      // Legacy peer serves only core descriptor/auth routes, not BotSync routes.
      const serverCtxLegacy = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const peerLegacy = yield* servePeer(legacyDescriptor, Layer.empty, Layer.empty).pipe(
        Effect.provide(serverCtxLegacy),
      );

      const serverCtxB = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const peerB = yield* servePeer(
        b,
        Layer.empty,
        BotSync.route.pipe(Layer.provide(Layer.succeed(BotSync.BotSync, serviceB))),
      ).pipe(Effect.provide(serverCtxB));

      const peerCDescriptor = descriptorOf("env-c", "AAA-Fresh-Eligible");
      const dirC = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const hostC = yield* open(dirC, peerCDescriptor.environmentId, noopNegotiate, false);
      const linksCtxC = yield* Layer.build(layerLinkingEnvironment(peerCDescriptor));
      const serviceC = yield* BotSync.make({
        stateDir: hostC.stateDir,
        botFolder: Effect.succeedSome(hostC.root),
        negotiate: noopNegotiate,
        ensureThread: Effect.void,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxC),
            Layer.succeedContext(hostC.context),
            makeInMemoryScheduledTasks().layer,
            makeScratchFoldersLayer(ProjectId.make("scratch-cand-c"), hostC.root),
            FetchHttpClient.layer,
          ),
        ),
      );
      const serverCtxC = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const peerC = yield* servePeer(
        peerCDescriptor,
        Layer.empty,
        BotSync.route.pipe(Layer.provide(Layer.succeed(BotSync.BotSync, serviceC))),
      ).pipe(Effect.provide(serverCtxC));

      yield* linkTo(linksA, peerLegacy, "full-access");
      yield* linkTo(linksA, peerC, "full-access");
      yield* linkTo(linksA, peerB, "full-access");

      // Legacy file sync policy already points at peerB (alphabetically after AAA-Fresh-Eligible).
      yield* fs.writeFileString(
        path.join(hostA.stateDir, "bot-sync.jsonc"),
        encodePolicy({
          folder: hostA.root,
          outbound: [],
          inbound: [{ environmentId: b.environmentId, sessionId: "existing-session" }],
        }),
      );

      const { candidates } = yield* serviceA.listCandidates();
      expect(candidates.map((candidate) => candidate.environmentId)).toEqual([
        b.environmentId,
        peerCDescriptor.environmentId,
        legacyDescriptor.environmentId,
      ]);
      expect(candidates[0]?.eligible).toBe(true);
      expect(candidates[1]?.eligible).toBe(true);
      expect(candidates[2]?.eligible).toBe(false);
      expect(candidates[2]?.ineligibleReason).toBe(
        "Peer needs a newer T3 Code version for bot sync",
      );
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live(
  "skips bot thread creation when a non-deleted bot thread already exists across both push and reverse scheduled task sync",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dirA = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const dirB = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const scratchA = ProjectId.make("scratch-precreated-a");
      const scratchB = ProjectId.make("scratch-precreated-b");
      const noopNegotiate: Negotiate = () =>
        Effect.succeed({ accept: true, summary: "merged", question: "" });

      const hostA = yield* open(dirA, a.environmentId, noopNegotiate, true);
      const hostB = yield* open(dirB, b.environmentId, noopNegotiate, false);
      const storeA = Context.get(hostA.context, ProjectionStore.ProjectionStoreV2);
      const storeB = Context.get(hostB.context, ProjectionStore.ProjectionStoreV2);

      // Simulate pre-existing rejection receipts from an earlier bot-sync:create:<id> attempt
      // against bot threads created by a normal thread.create command.
      const makeStrictThreadsLayer = (
        envId: EnvironmentId,
        store: ProjectionStore.ProjectionStoreV2["Service"],
      ) => {
        const dispatches: Array<string> = [];
        const rejectedCommandId = CommandId.make(`bot-sync:create:${envId}`);
        const layer = Layer.succeed(ThreadManagement.ThreadManagementService, {
          dispatch: (command: {
            readonly type: string;
            readonly commandId: CommandId;
            readonly threadId?: ThreadId;
          }) =>
            Effect.gen(function* () {
              dispatches.push(`${command.type}:${command.commandId}`);
              if (command.commandId === rejectedCommandId) {
                return yield* new Orchestrator.OrchestratorCommandPreviouslyRejectedError({
                  commandId: command.commandId,
                  commandType: command.type,
                  detail: `Thread ${botThreadId(envId)} already exists. Use a new thread id.`,
                });
              }
              if (command.type === "thread.create" && command.threadId) {
                if ((yield* store.getThreadShell(command.threadId)) !== null) {
                  return yield* new Orchestrator.OrchestratorThreadAlreadyExistsError({
                    commandId: command.commandId,
                    threadId: command.threadId,
                  });
                }
              }
              return { sequence: 1 };
            }),
        } as unknown as ThreadManagement.ThreadManagementService["Service"]);
        return { dispatches, layer };
      };

      const threadsA = makeStrictThreadsLayer(a.environmentId, storeA);
      const threadsB = makeStrictThreadsLayer(b.environmentId, storeB);
      const taskPushId = ScheduledTaskId.make("scheduled-task:from-a-push");
      const taskPullId = ScheduledTaskId.make("scheduled-task:from-a-pull");
      const taskReverseId = ScheduledTaskId.make("scheduled-task:from-b-reverse");

      const makeBotTask = (
        id: ScheduledTaskId,
        envId: EnvironmentId,
        projectId: ProjectId,
        title: string,
      ): ScheduledTask => ({
        id,
        title,
        prompt: `Run ${title}`,
        enabled: true,
        schedule: { type: "interval", everyMs: 300_000 },
        projectId,
        threadId: botThreadId(envId),
        threadMode: "continue",
        sendMode: "queue",
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: DEFAULT_MODEL },
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "user",
        creationSource: "web",
        createdAt: "2026-12-20T01:00:00.000Z",
        updatedAt: "2026-12-20T01:00:00.000Z",
        nextRunAt: "2026-12-21T01:00:00.000Z",
        lastRunAt: null,
        lastRunStatus: "never",
        lastRunError: null,
        runCount: 0,
      });

      const schedulesA = makeInMemoryScheduledTasks([
        makeBotTask(taskPushId, a.environmentId, scratchA, "Primary routine"),
      ]);
      const schedulesB = makeInMemoryScheduledTasks();
      const linksCtxA = yield* Layer.build(layerLinkingEnvironment(a));
      const linksCtxB = yield* Layer.build(layerLinkingEnvironment(b));
      const linksA = Context.get(linksCtxA, PeerLinks.PeerLinks);
      const linksB = Context.get(linksCtxB, PeerLinks.PeerLinks);

      // Omit ensureThread so both peers execute the production ensureBotThread path.
      const serviceA = yield* BotSync.make({
        stateDir: hostA.stateDir,
        botFolder: Effect.succeedSome(hostA.root),
        negotiate: noopNegotiate,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxA),
            Layer.succeedContext(hostA.context),
            schedulesA.layer,
            makeScratchFoldersLayer(scratchA, hostA.root),
            threadsA.layer,
            FetchHttpClient.layer,
          ),
        ),
      );

      const serviceB = yield* BotSync.make({
        stateDir: hostB.stateDir,
        botFolder: Effect.succeedSome(hostB.root),
        negotiate: noopNegotiate,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxB),
            Layer.succeedContext(hostB.context),
            schedulesB.layer,
            makeScratchFoldersLayer(scratchB, hostB.root),
            threadsB.layer,
            FetchHttpClient.layer,
          ),
        ),
      );

      const serverCtxA = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const peerA = yield* servePeer(
        a,
        Layer.empty,
        BotSync.route.pipe(Layer.provide(Layer.succeed(BotSync.BotSync, serviceA))),
      ).pipe(Effect.provide(serverCtxA));

      const serverCtxB = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const peerB = yield* servePeer(
        b,
        Layer.empty,
        BotSync.route.pipe(Layer.provide(Layer.succeed(BotSync.BotSync, serviceB))),
      ).pipe(Effect.provide(serverCtxB));

      yield* linkTo(linksA, peerB, "full-access");
      yield* linkTo(linksB, peerA, "full-access");

      // Direction 1 (push apply A -> B): A pairs and pushes taskPushId to pre-created bot on B.
      const pairedA = yield* serviceA.pair({
        peerEnvironmentId: b.environmentId,
        preferredPrimaryId: a.environmentId,
      });
      expect(pairedA.lastSyncError).toBeNull();
      expect(pairedA.lastSyncAt).not.toBeNull();
      expect(schedulesB.tasks.get(taskPushId)?.title).toBe("Primary routine");
      expect(schedulesB.tasks.get(taskPushId)?.enabled).toBe(false);
      expect(threadsB.dispatches).toEqual([]);

      // Direction 2 (standby pull B <- A): B pulls taskPullId locally via applyBotScheduledTasks.
      schedulesA.tasks.set(
        taskPullId,
        makeBotTask(taskPullId, a.environmentId, scratchA, "Pulled routine"),
      );
      const pulledB = yield* serviceB.syncNow();
      expect(pulledB.lastSyncError).toBeNull();
      expect(schedulesB.tasks.get(taskPullId)?.title).toBe("Pulled routine");
      expect(schedulesB.tasks.get(taskPullId)?.enabled).toBe(false);
      expect(threadsB.dispatches).toEqual([]);

      // Direction 3 (reverse push apply B -> A after handover): B pushes taskReverseId to pre-created bot on A.
      yield* serviceA.failover({ action: "handover-to-peer" });
      schedulesB.tasks.set(
        taskReverseId,
        makeBotTask(taskReverseId, b.environmentId, scratchB, "Reverse routine"),
      );
      const reverseB = yield* serviceB.syncNow();
      expect(reverseB.lastSyncError).toBeNull();
      expect(schedulesA.tasks.get(taskReverseId)?.title).toBe("Reverse routine");
      expect(schedulesA.tasks.get(taskReverseId)?.enabled).toBe(false);
      expect(threadsA.dispatches).toEqual([]);
      expect(threadsB.dispatches).toEqual([]);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live(
  "peer bot-sync route returns 401/403 only for auth failures and 500 with a reason for internal errors",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dirA = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const dirB = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const scratchA = ProjectId.make("scratch-status-a");
      const scratchB = ProjectId.make("scratch-status-b");
      const noopNegotiate: Negotiate = () =>
        Effect.succeed({ accept: true, summary: "merged", question: "" });

      const hostA = yield* open(dirA, a.environmentId, noopNegotiate, true);
      const hostB = yield* open(dirB, b.environmentId, noopNegotiate, false);
      const taskId = ScheduledTaskId.make("scheduled-task:internal-error-check");
      const schedulesA = makeInMemoryScheduledTasks([
        {
          id: taskId,
          title: "Trigger ensureThread",
          prompt: "Run routine",
          enabled: true,
          schedule: { type: "interval", everyMs: 300_000 },
          projectId: scratchA,
          threadId: botThreadId(a.environmentId),
          threadMode: "continue",
          sendMode: "queue",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: DEFAULT_MODEL },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "user",
          creationSource: "web",
          createdAt: "2026-12-20T01:00:00.000Z",
          updatedAt: "2026-12-20T01:00:00.000Z",
          nextRunAt: "2026-12-21T01:00:00.000Z",
          lastRunAt: null,
          lastRunStatus: "never",
          lastRunError: null,
          runCount: 0,
        },
      ]);
      const schedulesB = makeInMemoryScheduledTasks();
      const linksCtxA = yield* Layer.build(layerLinkingEnvironment(a));
      const linksCtxB = yield* Layer.build(layerLinkingEnvironment(b));
      const linksA = Context.get(linksCtxA, PeerLinks.PeerLinks);

      const serviceA = yield* BotSync.make({
        stateDir: hostA.stateDir,
        botFolder: Effect.succeedSome(hostA.root),
        negotiate: noopNegotiate,
        ensureThread: Effect.void,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxA),
            Layer.succeedContext(hostA.context),
            schedulesA.layer,
            makeScratchFoldersLayer(scratchA, hostA.root),
            FetchHttpClient.layer,
          ),
        ),
      );

      // Force an internal failure inside ensureThread to verify the route reports 500 + reason, not 403.
      const failingEnsureThread = Effect.fail(
        new BotSync.Refused({
          cause: new Orchestrator.OrchestratorCommandPreviouslyRejectedError({
            commandId: CommandId.make(`bot-sync:create:${b.environmentId}`),
            commandType: "thread.create",
            detail: "Thread already exists",
          }),
        }),
      );
      const serviceB = yield* BotSync.make({
        stateDir: hostB.stateDir,
        botFolder: Effect.succeedSome(hostB.root),
        negotiate: noopNegotiate,
        ensureThread: failingEnsureThread,
        autoStartMonitor: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeedContext(linksCtxB),
            Layer.succeedContext(hostB.context),
            schedulesB.layer,
            makeScratchFoldersLayer(scratchB, hostB.root),
            FetchHttpClient.layer,
          ),
        ),
      );

      const serverCtxB = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
      const peerB = yield* servePeer(
        b,
        Layer.empty,
        BotSync.route.pipe(Layer.provide(Layer.succeed(BotSync.BotSync, serviceB))),
      ).pipe(Effect.provide(serverCtxB));

      yield* linkTo(linksA, peerB, "full-access");
      const resolvedB = yield* linksA.resolve(b.environmentId);
      const sessionOnB = (yield* peerB.linkedSessions)[0]!.sessionId;
      const httpClient = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));

      const applyPayload = JSON.stringify({
        type: "apply",
        from: a.environmentId,
        to: b.environmentId,
        folderId: hostB.replica.folderId,
        messages: [],
        changes: [],
        scheduledTasks: [
          {
            id: taskId,
            title: "Trigger ensureThread",
            prompt: "Run routine",
            desiredEnabled: true,
            schedule: { type: "interval", everyMs: 300_000 },
            threadMode: "continue",
            sendMode: "queue",
            workspaceStrategy: { type: "root" },
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: DEFAULT_MODEL },
            runtimeMode: "full-access",
            interactionMode: "default",
            createdBy: "user",
            creationSource: "web",
            updatedAt: "2026-12-20T01:00:00.000Z",
            lastRunAt: null,
            nextRunAt: "2026-12-21T01:00:00.000Z",
            runCount: 0,
            deletedAt: null,
          },
        ],
      });

      // Missing bearer token -> 401
      const noAuthRes = yield* HttpClient.withScope(httpClient).execute(
        HttpClientRequest.post(`${peerB.url}${BOT_SYNC_ROUTE}`).pipe(
          HttpClientRequest.bodyText(applyPayload, "application/json"),
        ),
      );
      expect(noAuthRes.status).toBe(401);
      expect(yield* noAuthRes.json).toEqual({ error: "unauthorized" });

      // Browser Origin header -> 403
      const originRes = yield* HttpClient.withScope(httpClient).execute(
        HttpClientRequest.post(`${peerB.url}${BOT_SYNC_ROUTE}`).pipe(
          HttpClientRequest.setHeaders({
            authorization: `Bearer ${resolvedB.token}`,
            origin: "https://evil.example",
          }),
          HttpClientRequest.bodyText(applyPayload, "application/json"),
        ),
      );
      expect(originRes.status).toBe(403);
      expect(yield* originRes.json).toEqual({ error: "origin not allowed" });

      // Authenticated peer link not approved in bot-sync.jsonc -> 403
      const sendApply = HttpClient.withScope(httpClient).execute(
        HttpClientRequest.post(`${peerB.url}${BOT_SYNC_ROUTE}`).pipe(
          HttpClientRequest.setHeaders({ authorization: `Bearer ${resolvedB.token}` }),
          HttpClientRequest.bodyText(applyPayload, "application/json"),
        ),
      );
      const approve = (sessionId: string) =>
        fs.writeFileString(
          path.join(hostB.stateDir, "bot-sync.jsonc"),
          encodePolicy({
            folder: hostB.root,
            outbound: [],
            inbound: [{ environmentId: a.environmentId, sessionId }],
            preferredPrimary: a.environmentId,
          }),
        );
      const unpairedRes = yield* sendApply;
      expect(unpairedRes.status).toBe(403);
      expect(yield* unpairedRes.json).toEqual({ error: "not paired" });
      yield* approve("another-session");
      const unapprovedRes = yield* sendApply;
      expect(unapprovedRes.status).toBe(403);
      expect(yield* unapprovedRes.json).toEqual({ error: "peer session not approved" });

      // Approve the peer link on both sides; internal apply error must return 500 + reason, not 403.
      yield* approve(sessionOnB);
      yield* fs.writeFileString(
        path.join(hostA.stateDir, "bot-sync.jsonc"),
        encodePolicy({
          folder: hostA.root,
          outbound: [b.environmentId],
          inbound: [],
          preferredPrimary: a.environmentId,
        }),
      );

      const internalErrRes = yield* sendApply;
      expect(internalErrRes.status).toBe(500);
      expect(yield* internalErrRes.json).toEqual({
        error: "OrchestratorCommandPreviouslyRejectedError",
      });

      // Sender surfaces HTTP 500 + reason in lastSyncError rather than a misleading HTTP 403.
      const statusAfterSync = yield* serviceA.syncNow();
      expect(statusAfterSync.lastSyncError).toBe(
        "HTTP 500: OrchestratorCommandPreviouslyRejectedError",
      );
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
