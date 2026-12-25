import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { isBufferedProviderNotification } from "../orchestration-v2/NotificationMailbox.ts";
import { queuedRunModelSelection } from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { digest, sendableMessage, sensitive } from "./botDocuments.ts";
import {
  botThreadId,
  CommandId,
  IsoDateTime,
  MessageId,
  ScheduledTaskId,
  type EnvironmentId,
} from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  scheduledTaskEffectiveSendMode,
  scheduledTaskThreadMode,
  type ScheduledTask,
  type ScheduledTaskUpsertSchedule,
} from "@t3tools/contracts/scheduledTask";
import type {
  BotPendingRun,
  BotScheduledTaskSyncEntry,
  BotTakenRun,
} from "@t3tools/contracts/botSync";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";

const LedgerEntry = Schema.Struct({
  /** The routine is on for the bot, but off here until this machine leads. */
  keptOff: Schema.optionalKey(Schema.Boolean),
  /** Older builds wrote this instead, on the machine that leads for each routine that is on. */
  desiredEnabled: Schema.optionalKey(Schema.Boolean),
  updatedAt: IsoDateTime,
  deletedAt: Schema.NullOr(IsoDateTime),
});

const LedgerFile = Schema.Record(ScheduledTaskId, LedgerEntry);
export type BotScheduleLedger = Record<string, typeof LedgerEntry.Type>;

const decodeLedger = Schema.decodeUnknownEffect(Schema.fromJsonString(LedgerFile));
const encodeLedger = Schema.encodeEffect(Schema.fromJsonString(LedgerFile));

const loadScheduleLedger = Effect.fn("BotScheduledSync.loadLedger")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, "bot-schedules-ledger.json");
  if (!(yield* fs.exists(filePath))) return {} as BotScheduleLedger;
  const raw = yield* fs.readFileString(filePath);
  return (yield* decodeLedger(raw).pipe(Effect.orElseSucceed(() => ({})))) as BotScheduleLedger;
});

const saveScheduleLedger = Effect.fn("BotScheduledSync.saveLedger")(function* (
  stateDir: string,
  ledger: BotScheduleLedger,
) {
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, "bot-schedules-ledger.json");
  const contents = yield* encodeLedger(ledger as typeof LedgerFile.Type);
  yield* writeFileStringAtomically({ filePath, contents });
});

/** A one-time routine stays as it is after its run, so only the time of that run tells. */
const hasRunOnce = ({ schedule, lastRunAt }: Pick<ScheduledTask, "schedule" | "lastRunAt">) =>
  schedule.type === "once" &&
  lastRunAt !== null &&
  Date.parse(lastRunAt) >= Date.parse(schedule.runAt);

function toUpsertSchedule(schedule: ScheduledTask["schedule"]): ScheduledTaskUpsertSchedule | null {
  switch (schedule.type) {
    case "interval":
      return { type: "interval", everyMs: Math.max(schedule.everyMs, 60_000) };
    case "fixed_time":
      return schedule;
    case "once":
      return schedule;
    case "webhook":
      // Webhook URLs and tokens are bound to each host's tunnel endpoint.
      return null;
  }
}

export const exportBotScheduledTasks = Effect.fn("BotScheduledSync.export")(function* (input: {
  readonly id: EnvironmentId;
  readonly stateDir: string;
  readonly isPrimary: boolean;
}) {
  const scheduled = yield* Effect.serviceOption(ScheduledTaskService.ScheduledTaskService);
  if (scheduled._tag === "None") return [] as BotScheduledTaskSyncEntry[];
  const threadId = botThreadId(input.id);
  const { tasks } = yield* scheduled.value.list();
  const botTasks = tasks.filter(
    (task) => task.threadId === threadId && task.schedule.type !== "webhook",
  );
  const ledger = { ...(yield* loadScheduleLedger(input.stateDir)) };
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  const entries: BotScheduledTaskSyncEntry[] = [];
  const seenIds = new Set<string>();
  let ledgerChanged = false;

  for (const task of botTasks) {
    seenIds.add(task.id);
    if (sensitive(task.prompt)) continue;
    const existing = ledger[task.id];
    const keptOff = !task.enabled && existing?.keptOff === true;
    if (
      !existing ||
      existing.keptOff !== keptOff ||
      existing.deletedAt !== null ||
      existing.updatedAt !== task.updatedAt
    ) {
      ledger[task.id] = { keptOff, updatedAt: task.updatedAt, deletedAt: null };
      ledgerChanged = true;
    }
    entries.push({
      id: task.id,
      title: task.title,
      prompt: task.prompt,
      desiredEnabled: (task.enabled || keptOff) && !hasRunOnce(task),
      schedule: task.schedule,
      threadMode: scheduledTaskThreadMode(task),
      sendMode: scheduledTaskEffectiveSendMode(task),
      workspaceStrategy: task.workspaceStrategy,
      modelSelection: task.modelSelection,
      runtimeMode: task.runtimeMode,
      interactionMode: task.interactionMode,
      createdBy: task.createdBy,
      creationSource: task.creationSource,
      ...(task.gateScript === undefined ? {} : { gateScript: task.gateScript }),
      updatedAt: task.updatedAt,
      lastRunAt: task.lastRunAt,
      nextRunAt: task.nextRunAt,
      runCount: task.runCount,
      deletedAt: null,
    });
  }

  for (const [taskId, meta] of Object.entries(ledger)) {
    if (seenIds.has(taskId)) continue;
    const deletedAt = meta.deletedAt ?? (input.isPrimary ? nowIso : null);
    if (deletedAt === null) continue;
    if (meta.deletedAt === null) {
      ledger[taskId] = { ...meta, deletedAt, updatedAt: nowIso };
      ledgerChanged = true;
    }
    entries.push({
      id: ScheduledTaskId.make(taskId),
      title: "Deleted",
      prompt: "",
      desiredEnabled: false,
      schedule: { type: "interval", everyMs: 60_000 },
      threadMode: "continue",
      sendMode: "queue",
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: DEFAULT_MODEL },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "server",
      updatedAt: ledger[taskId]!.updatedAt,
      lastRunAt: null,
      nextRunAt: null,
      runCount: 0,
      deletedAt,
    });
  }

  if (ledgerChanged) {
    yield* saveScheduleLedger(input.stateDir, ledger);
  }
  return entries;
});

function entryStamp(entry: BotScheduledTaskSyncEntry): number {
  const deletedMs = entry.deletedAt ? Date.parse(entry.deletedAt) : -1;
  const updatedMs = Date.parse(entry.updatedAt);
  return Math.max(
    Number.isFinite(deletedMs) ? deletedMs : -1,
    Number.isFinite(updatedMs) ? updatedMs : -1,
  );
}

/**
 * The routines each machine still needs from the other one. A machine that has none under an id takes
 * the other one's, also when that is a record of a deletion. Of two that differ, the one of the
 * machine that leads stays, and without such a machine the newer one.
 */
export function reconcileBotScheduledTasks(
  local: ReadonlyArray<BotScheduledTaskSyncEntry>,
  remote: ReadonlyArray<BotScheduledTaskSyncEntry>,
  leader: "local" | "remote" | null,
): {
  readonly pull: ReadonlyArray<BotScheduledTaskSyncEntry>;
  readonly push: ReadonlyArray<BotScheduledTaskSyncEntry>;
} {
  const localMap = new Map(local.map((entry) => [entry.id, entry]));
  const remoteMap = new Map(remote.map((entry) => [entry.id, entry]));
  const pull: BotScheduledTaskSyncEntry[] = [];
  const push: BotScheduledTaskSyncEntry[] = [];

  for (const id of new Set([...localMap.keys(), ...remoteMap.keys()])) {
    const l = localMap.get(id);
    const r = remoteMap.get(id);
    if (l && r) {
      if (sameEntry(l, r)) continue;
      if (leader === null ? entryStamp(r) >= entryStamp(l) : leader === "remote") pull.push(r);
      else push.push(l);
    } else if (l) {
      push.push(l);
    } else if (r) {
      pull.push(r);
    }
  }
  return { pull, push };
}

function sameEntry(a: BotScheduledTaskSyncEntry, b: BotScheduledTaskSyncEntry): boolean {
  return (
    a.deletedAt === b.deletedAt &&
    a.desiredEnabled === b.desiredEnabled &&
    a.title === b.title &&
    a.prompt === b.prompt &&
    a.threadMode === b.threadMode &&
    a.sendMode === b.sendMode &&
    a.runtimeMode === b.runtimeMode &&
    a.interactionMode === b.interactionMode &&
    a.gateScript === b.gateScript &&
    JSON.stringify(a.schedule) === JSON.stringify(b.schedule) &&
    JSON.stringify(a.modelSelection) === JSON.stringify(b.modelSelection) &&
    JSON.stringify(a.workspaceStrategy) === JSON.stringify(b.workspaceStrategy)
  );
}

export const applyBotScheduledTasks = Effect.fn("BotScheduledSync.apply")(function* (input: {
  readonly id: EnvironmentId;
  readonly stateDir: string;
  readonly entries: ReadonlyArray<BotScheduledTaskSyncEntry>;
  readonly activateEnabled: boolean;
  readonly ensureThread: Effect.Effect<void, Error>;
}) {
  if (input.entries.length === 0) return;
  const scheduled = yield* Effect.serviceOption(ScheduledTaskService.ScheduledTaskService);
  const folders = yield* Effect.serviceOption(ManagedProjectFolders.ManagedProjectFolders);
  if (scheduled._tag === "None" || folders._tag === "None") return;

  const threadId = botThreadId(input.id);
  const { projectId } = yield* folders.value.ensureScratchProject;
  const { tasks } = yield* scheduled.value.list();
  const localTasks = new Map(tasks.map((task) => [task.id, task]));
  const ledger = { ...(yield* loadScheduleLedger(input.stateDir)) };
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  let ensuredThread = false;

  for (const entry of input.entries) {
    const localTask = localTasks.get(entry.id);
    // The other machine never gets such a routine, so what it has under the id is older.
    if (localTask !== undefined && sensitive(localTask.prompt)) continue;
    const { updatedAt, deletedAt } = entry;
    if (deletedAt !== null) {
      yield* scheduled.value.delete({ id: entry.id });
      ledger[entry.id] = { keptOff: false, updatedAt, deletedAt };
      continue;
    }
    if (sensitive(entry.prompt)) continue;
    const upsertSchedule = toUpsertSchedule(entry.schedule);
    if (upsertSchedule === null) continue;
    if (!ensuredThread) {
      yield* input.ensureThread;
      ensuredThread = true;
    }

    // The scheduler refuses to turn on a one-time routine whose time is over.
    const isOver = upsertSchedule.type === "once" && !(Date.parse(upsertSchedule.runAt) > nowMs);
    const enabled = input.activateEnabled && entry.desiredEnabled && !isOver;

    const saved = yield* scheduled.value
      .upsert({
        id: entry.id,
        title: entry.title,
        prompt: entry.prompt,
        enabled,
        schedule: upsertSchedule,
        projectId,
        threadId,
        threadMode: entry.threadMode,
        sendMode: entry.sendMode,
        workspaceStrategy: entry.workspaceStrategy,
        modelSelection: entry.modelSelection,
        runtimeMode: entry.runtimeMode,
        interactionMode: entry.interactionMode,
        createdBy: entry.createdBy,
        creationSource: entry.creationSource,
        ...(entry.gateScript === undefined ? {} : { gateScript: entry.gateScript }),
      })
      .pipe(Effect.result);
    if (saved._tag === "Failure") {
      yield* Effect.logWarning("Bot sync could not mirror scheduled task", {
        taskId: entry.id,
        reason: saved.failure._tag,
      });
      continue;
    }
    ledger[entry.id] = { keptOff: entry.desiredEnabled && !enabled, updatedAt, deletedAt };
  }

  yield* saveScheduleLedger(input.stateDir, ledger);
});

/**
 * Turns the bot's routines off on standby, and turns on again what was off for that once the machine
 * leads. A one-time routine that came due while no machine ran the bot runs then.
 */
export const alignBotScheduledTasks = Effect.fn("BotScheduledSync.align")(function* (input: {
  readonly id: EnvironmentId;
  readonly stateDir: string;
  readonly leads: boolean;
  /** Since when the other machine may have missed one-time routines. It ran the ones before. */
  readonly missedSinceMs?: number;
}) {
  const scheduled = yield* Effect.serviceOption(ScheduledTaskService.ScheduledTaskService);
  if (scheduled._tag === "None") return;
  const ledger = { ...(yield* loadScheduleLedger(input.stateDir)) };
  if (input.leads && !Object.values(ledger).some((entry) => entry.keptOff)) return;
  const mark = (task: ScheduledTask, keptOff: boolean) => {
    ledger[task.id] = { keptOff, updatedAt: task.updatedAt, deletedAt: null };
    return saveScheduleLedger(input.stateDir, ledger);
  };
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);

  const align = Effect.fnUntraced(function* (task: ScheduledTask) {
    const { id, enabled, schedule } = task;
    const { keptOff, desiredEnabled } = ledger[id] ?? {};
    if (!input.leads) {
      const isKeptOffByOlderBuild = keptOff === undefined && desiredEnabled === true;
      if (!enabled && !isKeptOffByOlderBuild) return;
      yield* mark(task, true);
      if (enabled) yield* scheduled.value.setEnabled({ id, enabled: false });
      return;
    }
    if (enabled || keptOff !== true) return;
    const endsAtMs = schedule.type === "once" ? Date.parse(schedule.runAt) : Infinity;
    if (endsAtMs > nowMs) {
      yield* scheduled.value.setEnabled({ id, enabled: true });
    } else if (endsAtMs >= (input.missedSinceMs ?? nowMs) && !hasRunOnce(task)) {
      yield* scheduled.value.runNow({ id });
    }
    yield* mark(task, false);
  });

  const { tasks } = yield* scheduled.value.list();
  yield* Effect.forEach(
    tasks.filter(
      (task) => task.threadId === botThreadId(input.id) && task.schedule.type !== "webhook",
    ),
    (task) =>
      align(task).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Bot sync could not turn a routine on or off", {
            taskId: task.id,
            reason: error._tag,
          }),
        ),
      ),
    { discard: true },
  );
});

/** Counts non-webhook scheduled tasks currently bound to this machine's bot thread. */
export const countBotScheduledTasks = Effect.fn("BotScheduledSync.count")(function* (
  id: EnvironmentId,
) {
  const scheduled = yield* Effect.serviceOption(ScheduledTaskService.ScheduledTaskService);
  if (scheduled._tag === "None") return 0;
  const threadId = botThreadId(id);
  const { tasks } = yield* scheduled.value
    .list()
    .pipe(
      Effect.orElseSucceed(() => ({ tasks: [] as ReadonlyArray<ScheduledTask>, timeZone: "UTC" })),
    );
  return tasks.filter((task) => task.threadId === threadId && task.schedule.type !== "webhook")
    .length;
});

const TAKEN_MESSAGE = /^bot-failover:msg:(\d+):([a-f0-9]{64})$/;

/** The epoch in which a machine took the message over, or 0 on the machine it was sent to. */
const takenIn = (messageId: string) => Number(TAKEN_MESSAGE.exec(messageId)?.[1] ?? 0);

/** Whether the message moved on: a machine took it over later than the copy with this id was made. */
const movedOn = (
  { key, messageId }: { readonly key: string; readonly messageId: string },
  takenRuns: ReadonlyArray<BotTakenRun>,
) => takenRuns.some((taken) => taken.key === key && taken.epoch > takenIn(messageId));

/**
 * Sends on here what waits in the queue of the other machine, and returns what this machine has now.
 * The ids hold the epoch, so a message is sent once in each and can move back and forth.
 */
export const takePendingRuns = Effect.fn("BotScheduledSync.takePendingRuns")(function* (input: {
  readonly id: EnvironmentId;
  readonly epoch: number;
  readonly pendingRuns: ReadonlyArray<BotPendingRun>;
  readonly takenRuns: ReadonlyArray<BotTakenRun>;
  readonly ensureThread: Effect.Effect<void, Error>;
}) {
  const taken: BotTakenRun[] = [];
  const waiting = input.pendingRuns.filter(
    (run) => !sensitive(run.text) && !movedOn(run, input.takenRuns),
  );
  if (waiting.length === 0) return taken;
  const threads = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  const folders = yield* Effect.serviceOption(ManagedProjectFolders.ManagedProjectFolders);
  if (threads._tag === "None" || folders._tag === "None") return taken;

  const { projectId } = yield* folders.value.ensureScratchProject;
  yield* input.ensureThread;
  for (const run of waiting) {
    const copy = `${input.epoch}:${run.key}`;
    const sent = yield* threads.value
      .sendToThread({
        projectId,
        commandId: CommandId.make(`bot-failover:queued:${copy}`),
        threadId: botThreadId(input.id),
        messageId: MessageId.make(`bot-failover:msg:${copy}`),
        ...(run.scheduledTaskId ? { scheduledTaskId: run.scheduledTaskId } : {}),
        text: run.text,
        ...(run.reply ? { context: { version: 1, records: [run.reply] } } : {}),
        attachments: [],
        ...(run.followsThreadSelection ? {} : { modelSelection: run.modelSelection }),
        ...(run.freshContext ? { freshContext: true } : {}),
        mode: "queue",
        createdBy: run.createdBy,
        creationSource: run.creationSource,
      })
      .pipe(Effect.result);
    if (sent._tag === "Success") {
      taken.push({ key: run.key, epoch: input.epoch });
    } else {
      yield* Effect.logWarning("Bot sync could not send on a waiting message", {
        runKey: run.key.slice(0, 12),
        reason: sent.failure._tag,
      });
    }
  }
  return taken;
});

function pendingRunKey(
  messageId: string,
  createdAt: string,
  text: string,
  scheduledTaskId: ScheduledTaskId | null,
): string {
  return (
    TAKEN_MESSAGE.exec(messageId)?.[2] ??
    digest(JSON.stringify(["queued-run", messageId, createdAt, text, scheduledTaskId]))
  );
}

const readQueue = Effect.fn("BotScheduledSync.readQueue")(function* (id: EnvironmentId) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = botThreadId(id);
  const shell = yield* store.getThreadShell(threadId);
  if (!shell || shell.deletedAt !== null) return [];
  const { thread, runs } = yield* store.getThreadRecords(threadId, ["runs"], {
    runStatuses: ["queued"],
  });
  if (runs.length === 0) return [];
  const { messages } = yield* store.getThreadRecords(threadId, ["messages"], {
    messageIds: runs.map((run) => run.userMessageId),
  });
  const messageById = new Map(messages.map((message) => [message.id, message]));
  return runs.flatMap((run) => {
    const message = messageById.get(run.userMessageId);
    if (message === undefined) return [];
    const createdAt = DateTime.formatIso(run.requestedAt);
    const key = pendingRunKey(message.id, createdAt, message.text, message.scheduledTaskId ?? null);
    const modelSelection = queuedRunModelSelection({ thread, messages }, run);
    return [{ run, message, key, createdAt, modelSelection, thread }];
  });
});

/** Goes on with a turn or a process of this machine, so it means nothing to the other one. */
const belongsToThisMachine = (
  run: OrchestrationV2Run,
  message: OrchestrationV2ConversationMessage,
) =>
  run.restartContinuationOfRunId !== undefined ||
  run.usageLimitContinuationOfRunId !== undefined ||
  run.manualContinuationOfRunId !== undefined ||
  isBufferedProviderNotification(message);

/**
 * Takes out of the queue what the other machine took over. On standby also what only this machine
 * could run: it would start much later, once the bot is back.
 */
export const dropQueuedRuns = Effect.fn("BotScheduledSync.dropQueuedRuns")(function* (input: {
  readonly id: EnvironmentId;
  readonly takenRuns: ReadonlyArray<BotTakenRun>;
  readonly onStandby: boolean;
}) {
  const threads = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  if (threads._tag === "None") return;
  for (const { run, message, key } of yield* readQueue(input.id)) {
    const stale =
      movedOn({ key, messageId: message.id }, input.takenRuns) ||
      (input.onStandby && belongsToThisMachine(run, message));
    if (!stale) continue;
    yield* threads.value.dispatch({
      type: "queued-run.cancel",
      commandId: CommandId.make(`bot-sync:drop:${run.id}`),
      threadId: run.threadId,
      runId: run.id,
    });
  }
});

/** What waits in the bot's queue here and could run on the other machine as well. Files stay here. */
export const readBotPendingRuns = Effect.fn("BotScheduledSync.readPendingRuns")(function* (
  id: EnvironmentId,
) {
  const queue = yield* readQueue(id);
  return queue.flatMap(
    ({ run, message, key, createdAt, modelSelection, thread }): BotPendingRun[] => {
      const sendable = message.text ? sendableMessage(message) : null;
      if (
        sendable === null ||
        run.queueHeld === true ||
        message.attachments.length > 0 ||
        belongsToThisMachine(run, message)
      ) {
        return [];
      }
      return [
        {
          key,
          messageId: message.id,
          ...sendable,
          createdAt,
          ...(message.scheduledTaskId ? { scheduledTaskId: message.scheduledTaskId } : {}),
          createdBy: message.createdBy,
          creationSource: message.creationSource,
          modelSelection,
          ...(message.followsThreadSelection ? { followsThreadSelection: true } : {}),
          ...(run.freshContext ? { freshContext: true } : {}),
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
        },
      ];
    },
  );
});
