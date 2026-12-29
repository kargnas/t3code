import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { parse, type ParseError } from "jsonc-parser";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as BotLease from "../orchestration-v2/BotLease.ts";
import * as BotMessageReactions from "../orchestration-v2/BotMessageReactions.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { importedMessageEvents } from "../orchestration-v2/importedHistory.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as UsageService from "../usage/UsageService.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as Negotiation from "./BotNegotiation.ts";
import * as Documents from "./botDocuments.ts";
import * as Failover from "./botFailover.ts";
import * as GitSync from "./botGitSync.ts";
import * as Messages from "./botMessages.ts";
import * as QuestionStore from "./botQuestionStore.ts";
import * as ScheduledSync from "./botScheduledSync.ts";
import * as SqliteSnapshot from "./botSqliteSnapshot.ts";
import * as TodoStore from "./botTodoStore.ts";
import * as WorkSync from "./botWorkSync.ts";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import {
  BOT_SQLITE_PATH,
  BOT_SYNC_CANDIDATES_ROUTE,
  BOT_SYNC_FAILOVER_ROUTE,
  BOT_SYNC_PAIR_ROUTE,
  BOT_SYNC_PEER_WORK_ROUTE,
  BOT_SYNC_ROUTE,
  BOT_SYNC_STATUS_ROUTE,
  BOT_SYNC_SYNC_NOW_ROUTE,
  BOT_SYNC_UNPAIR_ROUTE,
  BotCloseTodosError,
  BotIgnoreQuestionError,
  BotSyncCandidatesResult,
  BotSyncFailoverInput,
  BotSyncPairInput,
  BotSyncPeerWorkResponse,
  BotSyncRequest,
  BotSyncResult,
  BotSyncStatus,
  type BotChange,
  type BotCloseTodosInput,
  type BotCloseTodosResult,
  type BotHaSummary,
  type BotIgnoreQuestionInput,
  type BotMessage,
  type BotModelSubstitution,
  type BotProposal,
  type BotQuestionId,
  type BotQuestionsChange,
  type BotSyncedMessageReactions,
  type BotSyncSkippedFile,
} from "@t3tools/contracts/botSync";
import { CommandId, EnvironmentId, botThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { PeerLinkError } from "@t3tools/contracts/peerLink";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES,
  RUN_STOPPED_ON_STANDBY_REASON,
} from "@t3tools/contracts/orchestrationV2";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

const budget = 8 * 1024 * 1024;
// A reaction reaches the other device within a few syncs, so only recent changes travel each time.
const REACTION_SYNC_WINDOW_DAYS = 7;
/** A machine that was off for longer gets only what people wrote, the answers, and the last summary. */
const AUTOMATIC_SYNC_WINDOW_DAYS = 3;
/** The summaries a machine lists of the ones it got. The peer only ever sends its newest. */
const LISTED_SUMMARIES = 20;
const FULL_SYNC_INTERVAL_MS = 30_000;
const PAIR_NONCE_TTL_MS = 30_000;
/** The longest time in which a move leaves both machines without the bot. */
const MOVE_TIME_MS = 120_000;
const NO_MAIN_MACHINE = "no main machine is set; pair with a preferred primary first";

const Policy = Schema.Struct({
  folder: Schema.String,
  outbound: Schema.Array(EnvironmentId),
  inbound: Schema.Array(Schema.Struct({ environmentId: EnvironmentId, sessionId: Schema.String })),
  preferredPrimary: Schema.optionalKey(EnvironmentId),
  gitAutoPush: Schema.optionalKey(Schema.Boolean),
  gitPushIntervalSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 86_400 })),
  ),
});
type Policy = typeof Policy.Type;
type Pairing = Policy & { readonly peer: EnvironmentId };

export class Refused extends Schema.TaggedError<Refused>()("BotSyncRefused", {
  status: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {}

export class BotSync extends Context.Service<
  BotSync,
  {
    readonly accept: (
      caller: EnvironmentAuth.McpClientSession,
      request: BotSyncRequest,
    ) => Effect.Effect<BotSyncResult, Refused>;
    readonly getStatus: () => Effect.Effect<BotSyncStatus, Refused>;
    readonly getPeerWork: () => Effect.Effect<BotSyncPeerWorkResponse, Refused>;
    readonly listCandidates: () => Effect.Effect<BotSyncCandidatesResult, Refused>;
    readonly pair: (input: BotSyncPairInput) => Effect.Effect<BotSyncStatus, Refused>;
    readonly unpair: () => Effect.Effect<BotSyncStatus, Refused>;
    readonly failover: (input: BotSyncFailoverInput) => Effect.Effect<BotSyncStatus, Refused>;
    readonly syncNow: () => Effect.Effect<BotSyncStatus, Refused>;
    /** Closes a question on the machine that runs the bot, without a message to the bot. */
    readonly ignoreQuestion: (
      input: BotIgnoreQuestionInput,
    ) => Effect.Effect<void, BotIgnoreQuestionError>;
    /** Closes to-dos on the machine that runs the bot, without a message to the bot. */
    readonly closeTodos: (
      input: BotCloseTodosInput,
    ) => Effect.Effect<BotCloseTodosResult, BotCloseTodosError>;
    /** Later changes of this machine's question and to-do lists that no turn of the bot made here. */
    readonly questionChanges: Stream.Stream<BotQuestionsChange>;
    readonly runMonitorTick: () => Effect.Effect<void>;
  }
>()("t3/peer/BotSync") {}

const decodePolicy = Schema.decodeUnknownEffect(Policy);
const encodePolicy = Schema.encodeEffect(Schema.fromJsonString(Policy));
const decodeRequest = Schema.decodeUnknownEffect(BotSyncRequest);
const decodeResponse = Schema.decodeUnknownEffect(BotSyncResult);
const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(BotSyncRequest));
const encodeResponse = Schema.encodeEffect(Schema.fromJsonString(BotSyncResult));
const encodeStatus = Schema.encodeEffect(Schema.fromJsonString(BotSyncStatus));
const encodePeerWork = Schema.encodeEffect(Schema.fromJsonString(BotSyncPeerWorkResponse));
const encodeCandidates = Schema.encodeEffect(Schema.fromJsonString(BotSyncCandidatesResult));
const decodePairInput = Schema.decodeUnknownEffect(BotSyncPairInput);
const decodeFailoverInput = Schema.decodeUnknownEffect(BotSyncFailoverInput);

const isLinkError = Schema.is(PeerLinkError);
const isRefused = Schema.is(Refused);
const refused = (cause: unknown): Refused => (isRefused(cause) ? cause : new Refused({ cause }));
const isIgnoreQuestionError = Schema.is(BotIgnoreQuestionError);
const notIgnored = (cause: unknown): BotIgnoreQuestionError =>
  isIgnoreQuestionError(cause)
    ? cause
    : new BotIgnoreQuestionError({ reason: "write_failed", cause });
const isCloseTodosError = Schema.is(BotCloseTodosError);
const notClosed = (cause: unknown): BotCloseTodosError =>
  isCloseTodosError(cause) ? cause : new BotCloseTodosError({ reason: "write_failed", cause });

const failureKind = (error: unknown): string => {
  if (isLinkError(error)) return error.reason;
  if (isRefused(error)) {
    if (typeof error.cause === "number") return "HTTP " + error.cause;
    if (typeof error.cause === "string") return error.cause;
    if (error.cause !== undefined) return failureKind(error.cause);
    return "not approved or folder unavailable";
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    typeof error._tag === "string"
  ) {
    return error._tag;
  }
  if (error instanceof Error) return error.name;
  return "sync failed";
};

// Shares the enclosing BotSync.post or BotSync.postToPeer span.
const readPeerErrorCause = Effect.fnUntraced(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  if (response.status === 409) return 409;
  const body = yield* response.json.pipe(Effect.orElseSucceed(() => null));
  const detail =
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    typeof body.error === "string" &&
    body.error.length > 0
      ? body.error.slice(0, 200)
      : null;
  return detail !== null && detail !== `HTTP ${response.status}`
    ? `HTTP ${response.status}: ${detail}`
    : response.status;
});

/** The answer to a machine that still has the pair after this one ended it. */
const NOT_PAIRED = "not paired";
const saysNotPaired = (error: Refused) => failureKind(error) === `HTTP 403: ${NOT_PAIRED}`;

const ensureBotThread = Effect.fn("BotSync.ensureThread")(function* (input: {
  readonly id: EnvironmentId;
  readonly botFolder: Effect.Effect<Option.Option<string>>;
  readonly store: ProjectionStore.ProjectionStoreV2["Service"];
  readonly folders: ManagedProjectFolders.ManagedProjectFolders["Service"];
  readonly threads: ThreadManagement.ThreadManagementService["Service"];
  readonly settings: ServerSettings.ServerSettingsService["Service"];
}) {
  const threadId = botThreadId(input.id);
  const existing = yield* input.store.getThreadShell(threadId);
  if (existing !== null) {
    if (existing.deletedAt === null) return;
    return yield* new Refused({ cause: "bot thread is deleted" });
  }
  const { projectId } = yield* input.folders.ensureScratchProject;
  const current = yield* input.settings.getSettings;
  const root = yield* input.botFolder;
  if (Option.isNone(root)) return yield* new Refused({ cause: "bot folder unavailable" });
  yield* input.threads.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`bot-sync:create:${input.id}`),
    threadId,
    projectId,
    title: "Bot",
    modelSelection: current.defaultModelSelection ?? {
      instanceId: ProviderInstanceId.make("codex"),
      model: DEFAULT_MODEL,
    },
    runtimeMode: current.defaultRuntimeMode,
    interactionMode: "default",
    worktreePath: root.value,
    branch: null,
    createdBy: "user",
    creationSource: "server",
  });
}, Effect.mapError(refused));

const fileOperation = <A>(run: () => Promise<A>) => Effect.tryPromise({ try: run, catch: refused });

/** The lists that clients read, and read again when a sync changed them. */
const listFiles = [QuestionStore.QUESTIONS_FILE, TodoStore.TODO_FILE];

/** The hashes of a machine's documents and of its to-do store, by path. */
const hashesOf = (files: BotSyncResult["files"], sqliteHash: string | null | undefined) => {
  const hashes = new Map(files.map((file) => [file.path, file.hash]));
  if (sqliteHash) hashes.set(BOT_SQLITE_PATH, sqliteHash);
  return hashes;
};

const isAutomatic = (row: BotMessage) => row.automatic === true || row.summary === true;
const keysOf = (rows: readonly BotMessage[]) => rows.map(({ key }) => key);

/** What a machine lists besides people's messages, and what it sends to a peer that takes the rest. */
const automaticRows = (
  { messages: rows, withdrawn }: Messages.BotMessages,
  now: DateTime.Utc,
  isPrimary: boolean,
) => {
  const since = (days: number) => DateTime.formatIso(DateTime.subtract(now, { days }));
  const sentSince = since(AUTOMATIC_SYNC_WINDOW_DAYS);
  // A day more than what is sent, so that two clocks that differ send nothing twice.
  const listedSince = since(AUTOMATIC_SYNC_WINDOW_DAYS + 1);
  const turns = rows.filter((row) => row.automatic);
  const summaries = rows.filter((row) => row.summary);
  return {
    known: keysOf([
      ...turns.filter(({ createdAt }) => createdAt >= listedSince),
      ...summaries.slice(-LISTED_SUMMARIES),
      ...withdrawn,
    ]),
    sends: (row: BotMessage) =>
      // Only the machine that runs the bot has the session that its summary belongs to.
      row.summary
        ? isPrimary && Messages.isFromHere(row)
        : !row.automatic || row.createdAt >= sentSince,
  };
};

const isOrdinary = (row: BotMessage) => !isAutomatic(row);

/** The keys that make a peer send its other messages. With the ones that were taken back here, they stay away. */
const listOrdinary = ({ messages, withdrawn }: Messages.BotMessages) =>
  keysOf([...messages, ...withdrawn].filter(isOrdinary));

const heldKeys = ({ messages, unfinished, withdrawn }: Messages.BotMessages) =>
  keysOf([...messages, ...unfinished, ...withdrawn]);

const page = (messages: readonly BotMessage[], known: readonly string[]) => {
  const seen = new Set(known);
  const pending: BotMessage[] = [];
  let bytes = 0;
  for (const message of messages) {
    if (seen.has(message.key)) continue;
    bytes += Buffer.byteLength(JSON.stringify(message));
    if (bytes > budget / 3 && pending.length > 0) break;
    pending.push(message);
  }
  return pending;
};

function peerOfPolicy(policy: Policy): EnvironmentId | null {
  return policy.outbound[0] ?? policy.inbound[0]?.environmentId ?? null;
}

function explicitPreferredPrimary(
  localId: EnvironmentId,
  peerId: EnvironmentId,
  policy: Policy,
): EnvironmentId | null {
  if (policy.preferredPrimary === localId || policy.preferredPrimary === peerId) {
    return policy.preferredPrimary;
  }
  return null;
}

function formatJsonPretty(rawJson: string): string {
  try {
    return JSON.stringify(JSON.parse(rawJson), null, 2) + "\n";
  } catch {
    return rawJson;
  }
}

export const makeReplica = Effect.fn("BotSync.makeReplica")(function* (input: {
  id: EnvironmentId;
  dir: string;
  root: string;
  label?: string | null;
  ensureThread: Effect.Effect<void, Refused>;
  negotiate: Negotiation.Negotiate;
  isPrimary?: boolean;
  reconcileMode?: Documents.ReconcileMode;
  skippedFiles?: Ref.Ref<readonly BotSyncSkippedFile[]>;
  announceLists?: Effect.Effect<void>;
  messageReader?: Effect.Success<ReturnType<typeof Messages.makeReader>>;
  /** The messages that the peer has for sure, or null when it takes no others than people's. */
  peerKeys?: Ref.Ref<ReadonlySet<string> | null>;
}) {
  const { id, dir, root } = input;
  const localLabel = input.label ?? null;
  const isPrimary = input.isPrimary ?? true;
  const reconcileMode = input.reconcileMode ?? "three-way";
  const threadId = botThreadId(id);
  const messageReader = input.messageReader ?? (yield* Messages.makeReader(threadId));
  const negotiation = yield* Negotiation.make(dir, id, input.negotiate);
  const folderId = Documents.digest(root);
  const scan = fileOperation(() => Documents.scan(root)).pipe(
    Effect.tap(({ skippedFiles }) =>
      input.skippedFiles ? Ref.set(input.skippedFiles, skippedFiles) : Effect.void,
    ),
  );
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const sink = yield* EventSink.EventSinkV2;
  const commands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const replicaScheduled = yield* Effect.serviceOption(ScheduledTaskService.ScheduledTaskService);
  const replicaFolders = yield* Effect.serviceOption(ManagedProjectFolders.ManagedProjectFolders);
  const replicaSql = yield* SqlClient.SqlClient;
  const replicaUsage = yield* Effect.serviceOption(UsageService.UsageService);

  const provideReplicaCore = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      ProjectionStore.ProjectionStoreV2 | FileSystem.FileSystem | Path.Path
    >,
  ): Effect.Effect<A, E> => {
    let out: Effect.Effect<A, E> = effect.pipe(
      Effect.provideService(ProjectionStore.ProjectionStoreV2, store),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(SqlClient.SqlClient, replicaSql),
    );
    if (Option.isSome(replicaScheduled)) {
      out = out.pipe(
        Effect.provideService(ScheduledTaskService.ScheduledTaskService, replicaScheduled.value),
      );
    }
    if (Option.isSome(replicaFolders)) {
      out = out.pipe(
        Effect.provideService(ManagedProjectFolders.ManagedProjectFolders, replicaFolders.value),
      );
    }
    if (Option.isSome(replicaUsage)) {
      out = out.pipe(Effect.provideService(UsageService.UsageService, replicaUsage.value));
    }
    return out;
  };

  const checkFolder = Effect.fn("BotSync.checkFolder")(function* () {
    const shell = yield* store.getThreadShell(threadId);
    if (!shell) return false;
    if (shell.deletedAt !== null || shell.worktreePath !== root) {
      return yield* new Refused({ cause: "bot thread deleted or worktree mismatch" });
    }
    return true;
  });

  const idle = Effect.fn("BotSync.idle")(function* () {
    const shell = yield* store.getThreadShell(threadId);
    if (!shell) return false;
    if (shell.activeRunId !== null) return yield* new Refused({ cause: 409 });
    if (shell.deletedAt !== null || shell.worktreePath !== root) {
      return yield* new Refused({ cause: "bot thread deleted or worktree mismatch" });
    }
    return true;
  });

  const readMessages = Effect.fn("BotSync.messages")(function* (requireIdle: boolean) {
    const present = requireIdle ? yield* idle() : yield* checkFolder();
    if (!present)
      return { messages: [], unfinished: [], withdrawn: [] } satisfies Messages.BotMessages;
    return yield* messageReader;
  });

  const rememberPeerKeys = (keys: readonly string[] | null) =>
    input.peerKeys ? Ref.set(input.peerKeys, keys && new Set(keys)) : Effect.void;

  const recentReactions = Effect.fn("BotSync.recentReactions")(function* (
    rows: readonly BotMessage[],
  ) {
    const since = DateTime.formatIso(
      DateTime.subtract(yield* DateTime.now, { days: REACTION_SYNC_WINDOW_DAYS }),
    );
    return rows.flatMap((row): BotSyncedMessageReactions[] => {
      const reactions = Messages.storedItemOf(row)?.reactions?.filter(({ at }) => at >= since);
      return reactions?.length ? [{ key: row.key, reactions }] : [];
    });
  });

  // A message that has not arrived here yet gets its reactions in a later sync.
  const mergeReactions = Effect.fn("BotSync.mergeReactions")(function* (
    rows: readonly BotMessage[],
    incoming: readonly BotSyncedMessageReactions[] | undefined,
  ) {
    if (!incoming?.length) return;
    const items = new Map(rows.map((row) => [row.key, Messages.storedItemOf(row)]));
    yield* BotMessageReactions.mergeIntoMessages(
      { store, sink, commands },
      {
        threadId,
        entries: incoming.flatMap(({ key, reactions }) => {
          const item = items.get(key);
          const valid = reactions.filter(
            ({ emoji, at }) =>
              BotMessageReactions.isReactionEmoji(emoji) && Option.isSome(DateTime.make(at)),
          );
          return item === undefined || valid.length === 0
            ? []
            : [{ itemId: item.id, reactions: valid }];
        }),
      },
    ).pipe(Effect.mapError(refused));
  });

  const append = Effect.fn("BotSync.append")(function* (
    from: EnvironmentId,
    rows: readonly BotMessage[],
  ) {
    if (!rows.length) return;
    if (
      rows.some(
        (row) =>
          Documents.sensitive(row.text) || !row.text || Option.isNone(DateTime.make(row.createdAt)),
      )
    ) {
      return yield* new Refused({ status: 400, cause: "invalid or sensitive message" });
    }
    if (!(yield* store.getThreadShell(threadId))) yield* input.ensureThread;
    yield* commands.withLock(
      threadId,
      Effect.gen(function* () {
        const existing = new Set(heldKeys(yield* readMessages(false)));
        const events = rows.flatMap((message, index) => {
          if (existing.has(message.key)) return [];
          existing.add(message.key);
          const context = message.reply && { version: 1 as const, records: [message.reply] };
          const sendable = Documents.sendableMessage({ text: message.text, context });
          if (sendable === null) return [];
          const mark = message.handoff ? "handoff:" : message.automatic ? "auto:" : "";
          const start = message.startsConversation ? "clear:" : "";
          return importedMessageEvents({
            prefix: `bot-sync:${mark}${start}${botThreadId(from)}`,
            threadId,
            index,
            stableKey: message.key,
            message: {
              ...message,
              role: message.summary ? "compaction" : message.role,
              text: sendable.text,
              ...(sendable.reply ? { context } : {}),
            },
          });
        });
        if (events.length) yield* sink.write({ events });
      }),
    );
  });

  const baseFileOf = (peer: EnvironmentId, peerFolderId: string) =>
    path.join(dir, `bot-base-${Documents.digest([id, peer, root, peerFolderId].join("\0"))}.json`);

  /** Keeps the base of a machine that only receives right too: it may be the one that merges later. */
  const updateBase = (
    { from, fromFolderId }: Extract<BotSyncRequest, { type: "compare" | "apply" }>,
    change: (base: Map<string, string>) => Map<string, string>,
  ) =>
    fileOperation(async () => {
      if (fromFolderId === undefined) return;
      const file = baseFileOf(from, fromFolderId);
      await Documents.saveBase(file, change(await Documents.loadBase(file)));
    });

  const writeFiles = (changes: readonly BotChange[], write: () => Promise<void>) =>
    fileOperation(write).pipe(
      Effect.ensuring(
        changes.some((change) => listFiles.includes(change.path))
          ? (input.announceLists ?? Effect.void)
          : Effect.void,
      ),
    );

  const receive = Effect.fn("BotSync.receive")(function* (
    request: Extract<BotSyncRequest, { type: "compare" | "apply" | "review" }>,
    ha?: BotHaSummary,
  ): Effect.fn.Return<BotSyncResult, Error> {
    if (request.to !== id || request.from === id) {
      return yield* new Refused({ status: 403, cause: "peer identity mismatch" });
    }
    const address = { from: id, to: request.from, folderId };
    const empty: BotSyncResult = {
      ...address,
      known: [],
      messages: [],
      files: [],
      blocked: [],
      ...(ha ? { ha } : {}),
    };

    if (request.type === "review") {
      const { from, key, round, proposal } = request;
      if (request.folderId !== folderId || (proposal && !Negotiation.safeProposal(proposal))) {
        return yield* new Refused();
      }
      const read = yield* readMessages(true);
      const rows = read.messages;
      const completed = rows.find((row) => row.handoff && row.key === key);
      if (completed) return { ...empty, messages: [completed] };
      const branch = (yield* negotiation.pending(from))[0];
      const known = new Set(heldKeys(read));
      if (
        !branch ||
        branch.key !== key ||
        ![...branch.source, ...branch.target].every((k) => known.has(k))
      ) {
        return yield* new Refused();
      }
      const last = round > 1 ? yield* negotiation.cached(key, round - 1) : undefined;
      if ((round > 1 && (!last || last.accept)) || (proposal?.accept && !last)) {
        return yield* new Refused();
      }
      const review =
        proposal && !proposal.accept
          ? yield* negotiation.decide({
              source: from,
              target: id,
              branch,
              rows,
              round,
              previous: proposal,
            })
          : null;
      if (review && !review.accept && round < 3) return { ...empty, counter: review };
      const agreed = proposal?.accept ? last : review?.accept ? proposal : null;
      const result = Negotiation.handoff(branch, yield* DateTime.now, agreed ?? null, [
        proposal?.question ?? "",
        review?.question ?? "",
        last?.question ?? "",
      ]);
      yield* append(from, [result]);
      return { ...empty, messages: [result] };
    }

    if (request.type === "apply") {
      if (request.folderId !== folderId) {
        return yield* new Refused({ cause: "bot folder mismatch" });
      }
      yield* append(request.from, request.messages);
      if (request.changes.length > 0 || request.sqlite !== undefined) {
        yield* commands.withLock(
          threadId,
          idle().pipe(
            Effect.andThen(
              writeFiles(request.changes, async () => {
                if (request.changes.length > 0) {
                  await Documents.apply(root, dir, request.changes);
                }
                if (request.sqlite !== undefined && request.sqlite !== null) {
                  await SqliteSnapshot.restoreSqliteSnapshot(
                    root,
                    dir,
                    request.sqlite,
                    request.sqliteExpectedHash === undefined
                      ? undefined
                      : {
                          expectedHash: request.sqliteExpectedHash,
                          ...(reconcileMode === "three-way" ? { backupPrefix: "diverged" } : {}),
                        },
                  );
                }
              }),
            ),
          ),
        );
        yield* updateBase(request, (base) => {
          for (const { path: name, text } of request.changes) {
            if (text === null) base.delete(name);
            else base.set(name, Documents.digest(text));
          }
          if (request.sqlite) base.set(BOT_SQLITE_PATH, request.sqlite.hash);
          return base;
        });
      }
      if (request.scheduledTasks && request.scheduledTasks.length > 0) {
        yield* provideReplicaCore(
          ScheduledSync.applyBotScheduledTasks({
            id,
            stateDir: dir,
            entries: request.scheduledTasks,
            activateEnabled: isPrimary,
            ensureThread: input.ensureThread,
          }),
        );
      }
      if (request.workSnapshot !== undefined && request.workSnapshot !== null) {
        yield* provideReplicaCore(
          WorkSync.savePeerWorkSnapshot(dir, request.from, request.workSnapshot),
        ).pipe(Effect.ignoreCause);
      }
      return empty;
    }

    // Read-only compare can serve snapshots from a busy primary; standby recipients stay idle.
    const read = yield* readMessages(!isPrimary);
    const rows = read.messages;
    const reactions = yield* recentReactions(rows);
    yield* mergeReactions(rows, request.reactions);
    const takesAutomatic = request.alsoKnown !== undefined;
    const automatic = automaticRows(read, yield* DateTime.now, isPrimary);
    const peerKnows = [...request.known, ...(request.alsoKnown ?? [])];
    const outgoing = page(rows.filter(takesAutomatic ? automatic.sends : isOrdinary), peerKnows);
    yield* rememberPeerKeys(takesAutomatic ? [...peerKnows, ...keysOf(outgoing)] : null);
    const alsoKnown = new Set(request.alsoKnown);
    const branch = yield* negotiation.observe(
      request.from,
      { ordinary: request.known.filter((key) => !alsoKnown.has(key)), all: peerKnows },
      rows,
      heldKeys(read),
    );
    const { files, blocked } = yield* scan;
    const localSqliteDigest = yield* fileOperation(() =>
      SqliteSnapshot.snapshotSqlite(root, dir, { includePayload: false }),
    );
    const sqliteNeedsPayload =
      localSqliteDigest !== null && localSqliteDigest.hash !== (request.sqliteHash ?? null);
    const sqlite =
      localSqliteDigest === null
        ? null
        : sqliteNeedsPayload
          ? yield* fileOperation(() =>
              SqliteSnapshot.snapshotSqlite(root, dir, { includePayload: true }),
            )
          : localSqliteDigest;
    const scheduledTasks = yield* provideReplicaCore(
      ScheduledSync.exportBotScheduledTasks({ id, stateDir: dir }),
    );
    const localWork = yield* provideReplicaCore(
      WorkSync.exportLocalBotWorkSnapshot({ id, label: localLabel }),
    ).pipe(Effect.orElseSucceed(() => null));
    const storedPeerWorkHash = yield* provideReplicaCore(
      WorkSync.getPeerWorkHash(dir, request.from),
    ).pipe(Effect.orElseSucceed(() => null));
    const workSnapshotChanged =
      localWork !== null && localWork.contentHash !== (request.workSnapshotHash ?? null);
    const hashes = hashesOf(request.files, request.sqliteHash);
    yield* updateBase(request, (base) =>
      Documents.commonBase(base, hashesOf(files, sqlite?.hash), hashes),
    );
    let remaining = budget / 2;
    if (sqlite?.gzipBase64) {
      remaining = Math.max(0, remaining - Buffer.byteLength(sqlite.gzipBase64));
    }

    return {
      ...address,
      ...(branch ? { branch } : {}),
      blocked,
      known: listOrdinary(read),
      ...(takesAutomatic ? { alsoKnown: automatic.known } : {}),
      messages: outgoing,
      reactions,
      files: files.map((doc) => {
        const metadata = {
          path: doc.path,
          hash: doc.hash,
          ...(doc.executable ? { executable: true } : {}),
        };
        if (doc.hash === hashes.get(doc.path)) return metadata;
        const size = Buffer.byteLength(JSON.stringify(doc));
        if (size > remaining) return metadata;
        remaining -= size;
        return doc;
      }),
      sqlite,
      scheduledTasks,
      workSnapshotHash: storedPeerWorkHash,
      ...(workSnapshotChanged ? { workSnapshot: localWork } : {}),
      ...(ha ? { ha } : {}),
    };
  });

  /**
   * Brings the two machines in line, and returns what is left for later, or null. That is a further
   * sync for files that were too much for one, or what the two bots have to settle after they worked
   * apart, which can take minutes.
   */
  const sync = Effect.fn("BotSync.sync")(function* (
    to: EnvironmentId,
    claim?: {
      readonly ha: BotHaSummary;
      /** Fails once `ha` no longer holds here: what was planned for one role must not follow another. */
      readonly check: Effect.Effect<void, Refused>;
    },
  ) {
    const links = yield* PeerLinks.PeerLinks;
    const client = yield* HttpClient.HttpClient;
    if (links.disabled || to === id) return yield* new Refused();
    const peer = yield* links.resolve(to);
    if (peer.link.access !== "full-access") return yield* new Refused();

    const post = Effect.fn("BotSync.post")(
      function* (request: BotSyncRequest) {
        if (claim && request.type === "apply") yield* claim.check;
        const body = yield* encodeRequest(request);
        if (Buffer.byteLength(body) > budget) return yield* new Refused();
        const response = yield* HttpClient.withScope(client).execute(
          HttpClientRequest.post(`${peer.url}${BOT_SYNC_ROUTE}`).pipe(
            HttpClientRequest.setHeaders({ authorization: `Bearer ${peer.token}` }),
            HttpClientRequest.bodyText(body, "application/json"),
          ),
        );
        if (response.status !== 200) {
          return yield* new Refused({ cause: yield* readPeerErrorCause(response) });
        }
        const result = yield* decodeResponse(yield* response.json);
        if (result.from !== to || result.to !== id) return yield* new Refused();
        const expiresAt = response.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER];
        if (expiresAt) {
          const expires = DateTime.make(expiresAt);
          if (Option.isSome(expires)) yield* links.recordExpiry(to, expires.value);
        }
        return result;
      },
      Effect.scoped,
      (effect, request) =>
        effect.pipe(Effect.timeout(request.type === "review" ? "130 seconds" : "20 seconds")),
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(budget)),
    );

    const sender = { fromFolderId: folderId, ...(claim ? { ha: claim.ha } : {}) };
    const read = yield* readMessages(!isPrimary);
    const rows = read.messages;
    const automatic = automaticRows(read, yield* DateTime.now, isPrimary);
    const local = yield* scan;
    const localSqliteMeta = yield* fileOperation(() =>
      SqliteSnapshot.snapshotSqlite(root, dir, { includePayload: false }),
    );
    const localTasks = yield* provideReplicaCore(
      ScheduledSync.exportBotScheduledTasks({ id, stateDir: dir }),
    );
    const localWork = yield* provideReplicaCore(
      WorkSync.exportLocalBotWorkSnapshot({ id, label: localLabel }),
    ).pipe(Effect.orElseSucceed(() => null));
    const storedPeerWorkHash = yield* provideReplicaCore(WorkSync.getPeerWorkHash(dir, to)).pipe(
      Effect.orElseSucceed(() => null),
    );

    const remote = yield* post({
      type: "compare",
      from: id,
      to,
      known: listOrdinary(read),
      alsoKnown: automatic.known,
      reactions: yield* recentReactions(rows),
      files: local.files.map(({ path: filePath, hash, executable }) => ({
        path: filePath,
        hash,
        ...(executable ? { executable: true } : {}),
      })),
      sqliteHash: localSqliteMeta?.hash ?? null,
      scheduledTasks: localTasks,
      workSnapshotHash: storedPeerWorkHash,
      ...sender,
    });
    if (claim && remote.ha && !Failover.sameClaim(claim.ha, remote.ha)) {
      return yield* new Refused({ cause: 409 });
    }

    if (remote.workSnapshot !== undefined && remote.workSnapshot !== null) {
      yield* provideReplicaCore(WorkSync.savePeerWorkSnapshot(dir, to, remote.workSnapshot)).pipe(
        Effect.ignoreCause,
      );
    }

    yield* append(to, remote.messages);
    yield* mergeReactions(rows, remote.reactions);
    const takesAutomatic = remote.alsoKnown !== undefined;
    const peerKnows = [...remote.known, ...(remote.alsoKnown ?? [])];
    const outgoing = page(rows.filter(takesAutomatic ? automatic.sends : isOrdinary), peerKnows);
    const baseFile = baseFileOf(to, remote.folderId);
    const base = yield* fileOperation(() => Documents.loadBase(baseFile));
    const plan = yield* Effect.try({
      try: () =>
        Documents.reconcile(
          local.files,
          remote.files,
          base,
          new Set([...local.blocked, ...remote.blocked]),
          reconcileMode,
          isPrimary ? "local" : "remote",
        ),
      catch: refused,
    });

    const baseSqliteHash = base.get(BOT_SQLITE_PATH);
    const localSqliteHash = localSqliteMeta?.hash ?? null;
    const remoteSqlite = remote.sqlite ?? null;
    const remoteSqliteHash = remoteSqlite?.hash ?? null;
    let sqliteAction: "none" | "push" | "pull" = "none";
    let sqliteDiverged = false;
    if (localSqliteHash === remoteSqliteHash) {
      if (localSqliteHash !== null) plan.next.set(BOT_SQLITE_PATH, localSqliteHash);
    } else if (reconcileMode === "prefer-local") {
      if (localSqliteHash !== null) {
        sqliteAction = "push";
        plan.next.set(BOT_SQLITE_PATH, localSqliteHash);
      }
    } else if (reconcileMode === "prefer-remote") {
      if (remoteSqlite !== null && remoteSqlite.gzipBase64 !== undefined) {
        sqliteAction = "pull";
        plan.next.set(BOT_SQLITE_PATH, remoteSqlite.hash);
      }
    } else if (
      localSqliteHash !== null &&
      (remoteSqliteHash === (baseSqliteHash ?? null) ||
        remoteSqliteHash === null ||
        (isPrimary && localSqliteHash !== (baseSqliteHash ?? null)))
    ) {
      sqliteAction = "push";
      plan.next.set(BOT_SQLITE_PATH, localSqliteHash);
    } else if (remoteSqlite !== null && remoteSqlite.gzipBase64 !== undefined) {
      sqliteAction = "pull";
      sqliteDiverged =
        localSqliteHash !== null &&
        localSqliteHash !== (baseSqliteHash ?? null) &&
        remoteSqliteHash !== (baseSqliteHash ?? null);
      plan.next.set(BOT_SQLITE_PATH, remoteSqlite.hash);
    } else if (baseSqliteHash !== undefined) {
      plan.next.set(BOT_SQLITE_PATH, baseSqliteHash);
    }

    const otherLeads = claim !== undefined && !isPrimary;
    const taskPlan = ScheduledSync.reconcileBotScheduledTasks(
      localTasks,
      remote.scheduledTasks ?? [],
      // A machine that has just taken the bot over still gets the routines of the old one.
      reconcileMode === "prefer-remote" || otherLeads ? "remote" : isPrimary ? "local" : null,
    );

    if (outgoing.length) {
      yield* post({
        type: "apply",
        from: id,
        to,
        folderId: remote.folderId,
        messages: outgoing,
        changes: [],
        ...sender,
      });
    }
    yield* rememberPeerKeys(
      takesAutomatic ? [...peerKnows, ...keysOf(outgoing), ...keysOf(remote.messages)] : null,
    );
    for (const change of plan.push) {
      yield* post({
        type: "apply",
        from: id,
        to,
        folderId: remote.folderId,
        messages: [],
        changes: [change],
        ...sender,
      });
    }
    if (sqliteAction === "push") {
      const fullSnapshot = yield* fileOperation(() =>
        SqliteSnapshot.snapshotSqlite(root, dir, { includePayload: true }),
      );
      if (fullSnapshot !== null) {
        yield* post({
          type: "apply",
          from: id,
          to,
          folderId: remote.folderId,
          messages: [],
          changes: [],
          sqlite: fullSnapshot,
          sqliteExpectedHash: remoteSqliteHash,
          ...sender,
        });
      }
    }
    if (taskPlan.push.length > 0) {
      yield* post({
        type: "apply",
        from: id,
        to,
        folderId: remote.folderId,
        messages: [],
        changes: [],
        scheduledTasks: taskPlan.push,
        ...sender,
      });
    }
    if (localWork !== null && localWork.contentHash !== (remote.workSnapshotHash ?? null)) {
      yield* post({
        type: "apply",
        from: id,
        to,
        folderId: remote.folderId,
        messages: [],
        changes: [],
        workSnapshot: localWork,
        ...sender,
      });
    }

    const needsWrite = plan.pull.length > 0 || sqliteAction === "pull";
    if (claim) yield* claim.check;
    yield* commands.withLock(
      threadId,
      (needsWrite ? idle() : checkFolder()).pipe(
        Effect.andThen(
          writeFiles(plan.pull, async () => {
            if (plan.pull.length > 0) {
              await Documents.apply(root, dir, plan.pull);
            }
            if (sqliteAction === "pull" && remoteSqlite !== null) {
              await SqliteSnapshot.restoreSqliteSnapshot(root, dir, remoteSqlite, {
                expectedHash: localSqliteHash,
                ...(sqliteDiverged ? { backupPrefix: "diverged" } : {}),
              });
            }
            await Documents.saveBase(baseFile, plan.next);
          }),
        ),
      ),
    );

    if (taskPlan.pull.length > 0) {
      yield* provideReplicaCore(
        ScheduledSync.applyBotScheduledTasks({
          id,
          stateDir: dir,
          entries: taskPlan.pull,
          activateEnabled: isPrimary,
          ensureThread: input.ensureThread,
        }),
      );
    }

    const branch = remote.branch;
    const combined = [...rows, ...remote.messages];
    const shared = new Set([...peerKnows, ...keysOf(outgoing)]);
    const present = new Set([...heldKeys(read), ...keysOf(remote.messages)]);
    if (
      !branch ||
      ![...branch.source, ...branch.target].every((key) => present.has(key) && shared.has(key))
    ) {
      return plan.isComplete ? null : Effect.void;
    }
    return Effect.gen(function* () {
      let previous: BotProposal | undefined;
      for (const round of [1, 2, 3] as const) {
        yield* idle();
        const proposal = yield* negotiation.decide({
          source: id,
          target: to,
          branch,
          rows: combined,
          round,
          previous,
        });
        const response = yield* post({
          type: "review",
          from: id,
          to,
          folderId: remote.folderId,
          key: branch.key,
          round,
          proposal,
        });
        if (!response.counter) {
          const result = response.messages[0];
          if (!result?.handoff || result.key !== branch.key || result.role !== "assistant") {
            return yield* new Refused();
          }
          yield* append(to, [result]);
          return;
        }
        if (!Negotiation.safeProposal(response.counter)) return yield* new Refused();
        previous = response.counter;
      }
      return yield* new Refused();
    });
  });

  return { receive, sync, readMessages, append, folderId };
});

export const make = Effect.fn("BotSync.make")(function* (input: {
  stateDir: string;
  botFolder: Effect.Effect<Option.Option<string>>;
  ensureThread?: Effect.Effect<void, Refused>;
  negotiate: Negotiation.Negotiate;
  /** Starts the next message in the bot's queue. */
  startWaitingRun?: Effect.Effect<void, Error>;
  /** Whether this machine can run the bot on the model. Asks the providers again for `isSure`. */
  hasModel?: (selection: ModelSelection, isSure: boolean) => Effect.Effect<boolean>;
  autoStartMonitor?: boolean;
}) {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const settings = yield* ServerSettings.ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const links = yield* PeerLinks.PeerLinks;
  const httpClient = yield* HttpClient.HttpClient;
  const descriptor = yield* environment.getDescriptor;
  const id = descriptor.environmentId;
  const threadId = botThreadId(id);
  const localLabel = descriptor.label;

  const scope = yield* Effect.scope;
  /** Held for a whole sync or a move of the bot. */
  const lock = yield* Semaphore.make(1);
  /** Held while the saved state is read and written back. */
  const stateLock = yield* Semaphore.make(1);
  const moves = yield* Semaphore.make(1);
  /** Held while this machine gives the bot away, and while it closes a question or to-dos. */
  const handingOver = yield* Semaphore.make(1);
  const reviewing = yield* Semaphore.make(1);
  const settling = yield* Semaphore.make(1);
  const policyFile = path.join(input.stateDir, BotLease.BOT_SYNC_POLICY_FILE);

  const lease = yield* BotLease.BotLease;
  const movesUnderWay = yield* Ref.make(0);
  /** Since when this machine has waited to hear who leads, or null while it knows. */
  const unsureSinceMs = yield* Ref.make<number | null>(null);
  /** How often in a row the peer answered that it has no pair with this machine. */
  const notPairedAnswers = yield* Ref.make(0);
  /** What the last sync from here left for later. Only the machine that began it can go on. */
  const unfinished = yield* Ref.make<Effect.Effect<void, Error> | null>(null);

  // Runtime monitor state (not persisted; reinitialized cleanly on boot).
  const startedAtMs = yield* Clock.currentTimeMillis;
  const lastFullSyncAttemptMs = yield* Ref.make(0);
  const hasModel = input.hasModel ?? (() => Effect.succeed(true));
  const messageReader = yield* Messages.makeReader(threadId);
  const peerKeys = yield* Ref.make<ReadonlySet<string> | null>(null);
  const skippedFiles = yield* Ref.make<readonly BotSyncSkippedFile[]>([]);
  const listsRevision = yield* Ref.make(startedAtMs);
  // Each change makes a client read the whole list again, so a slow one needs only the newest.
  const questionChanges = yield* PubSub.sliding<BotQuestionsChange>(1);
  const announceLists = Ref.updateAndGet(listsRevision, (revision) => revision + 1).pipe(
    Effect.flatMap((revision) => PubSub.publish(questionChanges, { revision })),
    Effect.asVoid,
  );
  const lastGitPushAtMs = yield* Ref.make(0);
  const pendingPairHandshake = yield* Ref.make<{
    readonly peerId: EnvironmentId;
    readonly nonce: string;
    readonly expiresAtMs: number;
    inboundSessionId: string | null;
  } | null>(null);

  const services = yield* Effect.context<
    | ProjectionStore.ProjectionStoreV2
    | EventSink.EventSinkV2
    | ThreadCommandExecutor.ThreadCommandExecutor
    | FileSystem.FileSystem
    | Path.Path
    | SqlClient.SqlClient
  >();
  const store = Context.get(services, ProjectionStore.ProjectionStoreV2);
  const commands = Context.get(services, ThreadCommandExecutor.ThreadCommandExecutor);
  const optionalScheduled = yield* Effect.serviceOption(ScheduledTaskService.ScheduledTaskService);
  const optionalFolders = yield* Effect.serviceOption(ManagedProjectFolders.ManagedProjectFolders);
  const optionalRunner = yield* Effect.serviceOption(ProcessRunner.ProcessRunner);
  const optionalThreads = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  const optionalUsage = yield* Effect.serviceOption(UsageService.UsageService);
  const ensureThread =
    input.ensureThread ??
    (Option.isSome(optionalFolders) && Option.isSome(optionalThreads)
      ? ensureBotThread({
          id,
          botFolder: input.botFolder,
          store,
          folders: optionalFolders.value,
          threads: optionalThreads.value,
          settings,
        })
      : Effect.fail(new Refused({ cause: "bot thread creation unavailable" })));

  const provideServices = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      | ProjectionStore.ProjectionStoreV2
      | EventSink.EventSinkV2
      | ThreadCommandExecutor.ThreadCommandExecutor
      | FileSystem.FileSystem
      | Path.Path
      | SqlClient.SqlClient
    >,
  ): Effect.Effect<A, E> => {
    let out: Effect.Effect<A, E> = effect.pipe(Effect.provide(services));
    if (Option.isSome(optionalScheduled)) {
      out = out.pipe(
        Effect.provideService(ScheduledTaskService.ScheduledTaskService, optionalScheduled.value),
      );
    }
    if (Option.isSome(optionalFolders)) {
      out = out.pipe(
        Effect.provideService(ManagedProjectFolders.ManagedProjectFolders, optionalFolders.value),
      );
    }
    if (Option.isSome(optionalRunner)) {
      out = out.pipe(Effect.provideService(ProcessRunner.ProcessRunner, optionalRunner.value));
    }
    if (Option.isSome(optionalThreads)) {
      out = out.pipe(
        Effect.provideService(ThreadManagement.ThreadManagementService, optionalThreads.value),
      );
    }
    if (Option.isSome(optionalUsage)) {
      out = out.pipe(Effect.provideService(UsageService.UsageService, optionalUsage.value));
    }
    return out;
  };

  const policyAllowedByManagedLimits = () => {
    const limits = settings.managedPolicy?.limits;
    return !(
      limits?.linkedEnvironments === false ||
      (limits?.maxRuntimeMode && limits.maxRuntimeMode !== "full-access")
    );
  };

  const readPolicy = Effect.gen(function* () {
    if (!policyAllowedByManagedLimits() || !(yield* fs.exists(policyFile))) {
      return null;
    }
    const errors: ParseError[] = [];
    const parsed: unknown = parse(yield* fs.readFileString(policyFile), errors);
    if (errors.length) return yield* new Refused({ cause: "invalid policy jsonc" });
    const approved = yield* decodePolicy(parsed);
    const distinctPeers = new Set([
      ...approved.outbound,
      ...approved.inbound.map((entry) => entry.environmentId),
    ]);
    if (approved.outbound.length > 1 || approved.inbound.length > 1 || distinctPeers.size > 1) {
      return yield* new Refused({ cause: "policy allows at most one peer" });
    }
    const peer = peerOfPolicy(approved);
    return peer === null ? null : ({ ...approved, peer } satisfies Pairing);
  });

  const noPair = () => Effect.succeed(null);
  /** The pair whose role this machine takes. A policy that makes no sense names none. */
  const readPairing = readPolicy.pipe(
    Effect.catchTags({ BotSyncRefused: noPair, SchemaError: noPair }),
  );

  const writePolicy = Effect.fn("BotSync.writePolicy")(function* (next: Policy) {
    const raw = yield* encodePolicy(next);
    yield* writeFileStringAtomically({
      filePath: policyFile,
      contents: formatJsonPretty(raw),
    }).pipe(Effect.provide(services));
    yield* Ref.set(skippedFiles, []);
  });

  const resolveBotRoot = Effect.fn("BotSync.resolveBotRoot")(function* (expectedFolder?: string) {
    const root = yield* input.botFolder;
    if (Option.isNone(root)) return yield* new Refused({ cause: "bot folder unavailable" });
    const folder = expectedFolder ?? root.value;
    if (
      root.value !== folder ||
      path.dirname(folder) === folder ||
      folder === input.stateDir ||
      folder.startsWith(input.stateDir + path.sep) ||
      input.stateDir.startsWith(folder + path.sep)
    ) {
      return yield* new Refused({ cause: "invalid bot folder" });
    }
    if (!(yield* fs.exists(folder))) return yield* new Refused({ cause: "bot folder missing" });
    if ((yield* fs.realPath(folder)) !== folder) {
      return yield* new Refused({ cause: "bot folder must be physical path" });
    }
    return folder;
  });

  /** The saved state of the pair in line with its policy, or the one that a new pair begins with. */
  const readState = Effect.fn("BotSync.readState")(function* ({ peer, ...policy }: Pairing) {
    const preferredPrimaryId = explicitPreferredPrimary(id, peer, policy);
    const initial = Failover.initialHaState({
      localId: id,
      peerId: peer,
      preferredPrimaryId,
      nowIso: DateTime.formatIso(yield* DateTime.now),
    });
    const saved = yield* Failover.loadHaState(input.stateDir).pipe(
      Effect.provide(services),
      Effect.mapError(refused),
    );
    if (saved === null || saved.peerEnvironmentId !== peer) return initial;
    if (saved.preferredPrimaryId === preferredPrimaryId) return saved;
    if (saved.role !== null && preferredPrimaryId !== null) return { ...saved, preferredPrimaryId };
    const { role, primaryEnvironmentId, epoch } = initial;
    return { ...saved, preferredPrimaryId, role, primaryEnvironmentId, epoch };
  });

  const saveState = (next: Failover.BotHaState) =>
    Failover.saveHaState(input.stateDir, next).pipe(
      Effect.provide(services),
      Effect.mapError(refused),
    );

  /** Changes the newest saved state, so that a slow step cannot bring back what it read before. */
  const updateState = (
    pairing: Pairing,
    change: (state: Failover.BotHaState) => Failover.BotHaState,
  ) =>
    readState(pairing).pipe(
      Effect.map(change),
      Effect.tap(saveState),
      stateLock.withPermit,
      Effect.uninterruptible,
    );

  const openReplica = Effect.fn("BotSync.openReplica")(function* (
    folder: string,
    { role, diverged }: Pick<Failover.BotHaState, "role" | "diverged">,
  ) {
    const validFolder = yield* resolveBotRoot(folder);
    return yield* provideServices(
      makeReplica({
        id,
        root: validFolder,
        dir: input.stateDir,
        label: localLabel,
        ensureThread,
        negotiate: input.negotiate,
        isPrimary: role === "primary",
        reconcileMode: Failover.reconcileModeForHa(role, diverged),
        skippedFiles,
        announceLists,
        messageReader,
        peerKeys,
      }),
    );
  }, Effect.mapError(refused));

  const summarize = Effect.fn("BotSync.summarize")(function* (state: Failover.BotHaState) {
    const shell = yield* store.getThreadShell(threadId).pipe(Effect.mapError(refused));
    return Failover.toHaSummary(state, shell !== null && shell.activeRunId !== null);
  });

  /**
   * What was said here since the last sync, for a peer that takes over right now. Undefined until a
   * sync has told what the peer has, so that it keeps what it heard before.
   */
  const readUnsent = Effect.fn("BotSync.readUnsent")(function* () {
    const known = yield* Ref.get(peerKeys);
    if (known === null) return undefined;
    const read = yield* messageReader;
    const { sends } = automaticRows(read, yield* DateTime.now, true);
    return page([...read.messages.filter(sends), ...read.unfinished], [...known]);
  }, Effect.mapError(refused));

  /** The model that the bot should run on, also while this machine has to use another one. */
  const readModel = Effect.fn("BotSync.readModel")(function* ({
    modelSubstitution,
  }: Failover.BotHaState) {
    const shell = yield* store.getThreadShell(threadId).pipe(Effect.mapError(refused));
    if (shell === null) return undefined;
    return modelSubstitution && modelSelectionsEqual(shell.modelSelection, modelSubstitution.used)
      ? modelSubstitution.wanted
      : shell.modelSelection;
  });

  /** What the two machines tell each other: who leads, and what waits or was taken over here. */
  const report = Effect.fn("BotSync.report")(function* (state: Failover.BotHaState) {
    const ha = yield* summarize(state);
    if (ha === undefined) return undefined;
    const pendingRuns = yield* provideServices(ScheduledSync.readBotPendingRuns(id)).pipe(
      Effect.mapError(refused),
    );
    const modelSelection = yield* readModel(state);
    const unsent = yield* readUnsent();
    return {
      ha,
      pendingRuns,
      takenRuns: state.takenRuns,
      ...(unsent === undefined ? {} : { unsent }),
      ...(modelSelection === undefined ? {} : { modelSelection }),
    };
  });

  const postToPeer = Effect.fn("BotSync.postToPeer")(
    function* (to: EnvironmentId, request: BotSyncRequest, _timeoutSeconds = 10) {
      if (links.disabled || to === id) return yield* new Refused({ cause: "peer links disabled" });
      const peer = yield* links.resolve(to).pipe(Effect.mapError(refused));
      if (peer.link.access !== "full-access") {
        return yield* new Refused({ cause: "peer link requires full-access" });
      }
      const body = yield* encodeRequest(request).pipe(Effect.mapError(refused));
      if (Buffer.byteLength(body) > budget)
        return yield* new Refused({ cause: "payload too large" });
      const response = yield* HttpClient.withScope(httpClient)
        .execute(
          HttpClientRequest.post(`${peer.url}${BOT_SYNC_ROUTE}`).pipe(
            HttpClientRequest.setHeaders({ authorization: `Bearer ${peer.token}` }),
            HttpClientRequest.bodyText(body, "application/json"),
          ),
        )
        .pipe(Effect.mapError(refused));
      if (response.status !== 200) {
        return yield* new Refused({ cause: yield* readPeerErrorCause(response) });
      }
      const result = yield* response.json.pipe(
        Effect.flatMap(decodeResponse),
        Effect.mapError(refused),
      );
      if (result.from !== to || result.to !== id) {
        return yield* new Refused({ cause: "peer identity mismatch" });
      }
      const expiresAt = response.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER];
      if (expiresAt) {
        const expires = DateTime.make(expiresAt);
        if (Option.isSome(expires)) yield* links.recordExpiry(to, expires.value);
      }
      return result;
    },
    Effect.scoped,
    (effect, _to, _req, timeoutSeconds = 10) =>
      effect.pipe(
        Effect.timeout(`${timeoutSeconds} seconds`),
        Effect.mapError(refused),
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(budget)),
      ),
  );

  /** Turns the routines on or off. `heardAt` is when the other machine last ran the bot for sure. */
  const alignRoutines = (leads: boolean, heardAt: string | null = null) =>
    provideServices(
      ScheduledSync.alignBotScheduledTasks({
        id,
        stateDir: input.stateDir,
        leads,
        ...(heardAt === null ? {} : { missedSinceMs: Date.parse(heardAt) - MOVE_TIME_MS }),
      }),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Bot sync could not align the bot's routines", {
          reason: failureKind(error),
        }),
      ),
    );

  const takePendingRuns = Effect.fn("BotSync.takePendingRuns")(function* (
    pairing: Pairing,
    { epoch, pendingRuns, takenRuns }: Failover.BotHaState,
  ) {
    if (pendingRuns.length === 0) return;
    // A message can ask for a model that only the other machine has.
    const runnable = yield* Effect.forEach(pendingRuns, (run) =>
      run.followsThreadSelection
        ? Effect.succeed(run)
        : Effect.map(hasModel(run.modelSelection, false), (isHere) =>
            isHere ? run : { ...run, followsThreadSelection: true as const },
          ),
    );
    const taken = yield* provideServices(
      ScheduledSync.takePendingRuns({
        id,
        epoch,
        pendingRuns: runnable,
        takenRuns,
        ensureThread,
      }),
    );
    const isTaken = ({ key }: { readonly key: string }) => taken.some((run) => run.key === key);
    yield* updateState(pairing, (current) => ({
      ...current,
      pendingRuns: current.pendingRuns.filter((run) => !isTaken(run)),
      takenRuns: [...current.takenRuns.filter((run) => !isTaken(run)), ...taken],
    }));
  });

  /** The bot's thread, once the commands that were under way on it are done. */
  const readThread = commands
    .withLock(threadId, store.getThreadShell(threadId))
    .pipe(Effect.mapError(refused));
  const isAtWork = Effect.map(readThread, (shell) => shell !== null && shell.activeRunId !== null);

  /** Stops the bot's turn. Without one, ends its processes: they could start a turn on their own. */
  const stopBot = Effect.fn("BotSync.stopBot")(
    function* () {
      const shell = yield* readThread;
      if (shell === null || Option.isNone(optionalThreads)) return;
      const threads = optionalThreads.value;
      const nowMs = yield* Clock.currentTimeMillis;
      if (shell.activeRunId !== null) {
        yield* threads.interruptThread({
          projectId: shell.projectId,
          threadId,
          commandId: CommandId.make(`bot-sync:stop:${shell.activeRunId}:${nowMs}`),
          reason: RUN_STOPPED_ON_STANDBY_REASON,
        });
      } else {
        const { providerSessions } = yield* store.getThreadRecords(threadId, ["providerSessions"]);
        for (const session of providerSessions) {
          yield* threads.dispatch({
            type: "provider-session.detach",
            commandId: CommandId.make(`bot-sync:end:${session.id}:${nowMs}`),
            threadId,
            providerSessionId: session.id,
            reason: RUN_STOPPED_ON_STANDBY_REASON,
          });
        }
      }
    },
    Effect.catch((error) =>
      Effect.logWarning("Bot sync could not stop the bot", { reason: error._tag }),
    ),
  );

  const dropQueuedRuns = (input: Omit<Parameters<typeof ScheduledSync.dropQueuedRuns>[0], "id">) =>
    provideServices(ScheduledSync.dropQueuedRuns({ id, ...input })).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Bot sync could not take a message out of the queue", {
          reason: failureKind(error),
        }),
      ),
    );

  /** Goes on where the other machine was: with what was said there last, and on the same model. */
  const takeUp = Effect.fn("BotSync.takeUp")(
    function* (pairing: Pairing, state: Failover.BotHaState) {
      if (state.unsent.length > 0) {
        const replica = yield* openReplica(pairing.folder, state);
        yield* provideServices(replica.append(pairing.peer, state.unsent));
        yield* updateState(pairing, (current) => ({ ...current, unsent: [] }));
      }
      const { leaderModel, modelSubstitution: standIn } = state;
      const wanted = leaderModel ?? standIn?.wanted;
      if (wanted === undefined || Option.isNone(optionalThreads)) return;
      const settled = (modelSubstitution?: BotModelSubstitution) =>
        updateState(
          pairing,
          ({ leaderModel: _model, modelSubstitution: _substitution, ...current }) => ({
            ...current,
            ...(modelSubstitution ? { modelSubstitution } : {}),
          }),
        );
      const shell = yield* store.getThreadShell(threadId);
      if (shell === null) return;
      const used = shell.modelSelection;
      const wasPickedHere =
        leaderModel === undefined &&
        standIn !== undefined &&
        !modelSelectionsEqual(used, standIn.used);
      if (wasPickedHere || modelSelectionsEqual(used, wanted)) {
        yield* settled();
        return;
      }
      if (!(yield* hasModel(wanted, leaderModel !== undefined))) {
        if (leaderModel === undefined) return;
        yield* Effect.logWarning(
          "The bot runs on another model: this machine does not have its own",
          {
            wanted: wanted.model,
            used: used.model,
          },
        );
        yield* settled({ wanted, used });
        return;
      }
      yield* optionalThreads.value.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make(
          `bot-sync:model:${state.epoch}:${yield* Clock.currentTimeMillis}`,
        ),
        threadId,
        modelSelection: wanted,
      });
      yield* settled();
    },
    Effect.catch((error) =>
      Effect.logWarning("Bot sync could not go on where the other machine was", {
        reason: failureKind(error),
      }),
    ),
  );

  /** Makes what runs on this machine fit its role. */
  const settle = Effect.fn("BotSync.settle")(
    function* () {
      const pairing = yield* readPairing;
      const state = pairing && (yield* readState(pairing));
      if (state?.role === "standby") {
        yield* lease.setUntil(0);
        yield* stopBot();
        yield* alignRoutines(false);
        yield* dropQueuedRuns({ takenRuns: [], onStandby: true });
        return;
      }
      if ((yield* Ref.get(movesUnderWay)) > 0) {
        yield* lease.setUntil(0);
        return;
      }
      const leads = state?.role === "primary";
      const nowMs = yield* Clock.currentTimeMillis;
      const unsure = yield* Ref.get(unsureSinceMs);
      if (leads && unsure !== null && nowMs - unsure < Failover.PEER_SILENT_AFTER_MS) return;
      yield* Ref.set(unsureSinceMs, null);
      if (pairing && state && leads) yield* takeUp(pairing, state);
      const waited = yield* lease.isOver(threadId);
      yield* lease.setUntil(leads ? nowMs + Failover.PEER_SILENT_AFTER_MS : Infinity);
      if (leads) yield* alignRoutines(true, state.lastPeerContactAt);
      if (waited && input.startWaitingRun) yield* input.startWaitingRun;
      if (pairing && state && leads) yield* takePendingRuns(pairing, state);
    },
    settling.withPermit,
    Effect.catchCause((cause) =>
      Effect.logWarning("Bot sync could not apply this machine's role", {
        reason: failureKind(cause),
      }),
    ),
  );

  /** Starts nothing new here until the move has ended. */
  const whileMoving = <A, E, R>(move: Effect.Effect<A, E, R>) =>
    Ref.update(movesUnderWay, (count) => count + 1).pipe(
      Effect.andThen(settle()),
      Effect.andThen(move),
      Effect.ensuring(
        Ref.update(movesUnderWay, (count) => count - 1).pipe(Effect.andThen(settle())),
      ),
    );

  /** Waits for a question that is being closed, so that the last sync brings it over. */
  const whileHandingOver = <A, E, R>(move: Effect.Effect<A, E, R>) =>
    handingOver.withPermit(whileMoving(move));

  const changeRole = Effect.fn("BotSync.changeRole")(function* (
    pairing: Pairing,
    change: (state: Failover.BotHaState) => Failover.BotHaState,
  ) {
    let before: Failover.BotHaState["role"] = null;
    const state = yield* updateState(pairing, (current) => {
      before = current.role;
      return change(current);
    });
    if (state.role !== before) {
      yield* Effect.logInfo("Bot role changed", {
        role: state.role,
        epoch: state.epoch,
        peer: pairing.peer,
        diverged: state.diverged,
      });
    }
    yield* settle();
    return yield* readState(pairing);
  });

  const hear = Effect.fn("BotSync.hear")(function* (
    pairing: Pairing,
    {
      ha,
      pendingRuns,
      takenRuns = [],
      unsent,
      modelSelection,
    }: Pick<BotSyncResult, "ha" | "pendingRuns" | "takenRuns" | "unsent" | "modelSelection">,
  ) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    yield* Ref.set(unsureSinceMs, null);
    // First, so that a machine that leads from now on does not start what the other one has taken.
    if (takenRuns.length > 0) yield* dropQueuedRuns({ takenRuns, onStandby: false });
    return yield* changeRole(pairing, (current) => ({
      ...(ha === undefined ? current : Failover.afterHearing(current, id, ha)),
      lastPeerContactAt: nowIso,
      ...(pendingRuns === undefined ? {} : { pendingRuns }),
      // Only a machine that did not run the bot so far goes on from what the other one tells.
      ...(current.role !== "standby"
        ? {}
        : {
            ...(unsent === undefined ? {} : { unsent }),
            ...(modelSelection === undefined ? {} : { leaderModel: modelSelection }),
          }),
    }));
  });

  /**
   * Syncs with the peer in the way this machine's part asks for, and returns why it failed. The
   * caller holds `lock`.
   */
  const syncWithPeer = Effect.fn("BotSync.syncWithPeer")(function* (
    pairing: Pairing,
    part?: Pick<Failover.BotHaState, "role" | "diverged">,
  ): Effect.fn.Return<string | null, Refused> {
    const state = yield* readState(pairing);
    const replica = yield* openReplica(pairing.folder, part ?? state);
    const ha = yield* summarize(state);
    const check = Effect.gen(function* () {
      if (!Failover.sameClaim(yield* readState(pairing), state)) {
        return yield* new Refused({ cause: 409 });
      }
    });
    const outcome = yield* replica
      .sync(pairing.peer, ha && { ha, check })
      .pipe(
        Effect.provideService(PeerLinks.PeerLinks, links),
        Effect.provideService(HttpClient.HttpClient, httpClient),
        Effect.result,
      );
    if (outcome._tag === "Success") {
      const left = outcome.success;
      yield* Ref.set(unfinished, left);
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      yield* updateState(pairing, (current) => ({
        ...current,
        lastPeerContactAt: nowIso,
        lastSyncAt: nowIso,
        lastSyncError: null,
        diverged: current.diverged && (left !== null || !Failover.sameClaim(current, state)),
      }));
      return null;
    }
    const reason = failureKind(outcome.failure);
    const deferred = reason === "HTTP 409";
    yield* updateState(pairing, (current) => ({
      ...current,
      lastSyncError: deferred ? null : reason,
    }));
    if (deferred || reason === "unreachable") {
      yield* Effect.logDebug("Bot sync deferred", { peer: pairing.peer, reason });
    } else {
      yield* Effect.logWarning("Bot sync failed", { peer: pairing.peer, reason });
    }
    return reason;
  });

  /**
   * Gives the bot to the peer after a last sync, which brings over what this machine wrote since the
   * one before. A running turn or a failed sync keeps the bot here when this machine's user asked.
   * When the peer's user did, the turn is stopped, and the two machines merge later. The caller holds
   * `lock`.
   */
  const stepDown = Effect.fn("BotSync.stepDown")(function* (
    pairing: Pairing,
    asked: { readonly by: "local" | "peer"; readonly epoch: number },
  ) {
    if (asked.by === "peer") {
      yield* stopBot();
      // A stopped turn still writes its last words.
      yield* isAtWork.pipe(
        Effect.repeat({ while: (atWork) => atWork, schedule: Schedule.spaced("200 millis") }),
        Effect.timeoutOption("10 seconds"),
      );
    } else if (yield* isAtWork) {
      return yield* new Refused({ cause: "the bot is working; move it once its turn has ended" });
    }
    const failure = pairing.outbound.includes(pairing.peer)
      ? yield* syncWithPeer(pairing)
      : "no link to the other machine";
    if (failure !== null && asked.by === "local") {
      const isBusy = failure === "HTTP 409";
      return yield* new Refused({
        cause: isBusy ? "the other machine is busy; try again in a moment" : failure,
      });
    }
    const isInLine =
      failure === null && (yield* Ref.get(unfinished)) === null && !(yield* isAtWork);
    return yield* changeRole(pairing, (current) =>
      Failover.withClaim(current, id, {
        epoch: Math.max(asked.epoch, current.epoch + 1),
        primaryEnvironmentId: pairing.peer,
        diverged: !isInLine,
      }),
    );
  }, whileHandingOver);

  /** Saves a new pair and takes the role that it gives this machine. */
  const beginPair = Effect.fn("BotSync.beginPair")(function* (
    policy: Policy,
    peer: EnvironmentId,
    preferredPrimaryId: EnvironmentId,
  ) {
    yield* writePolicy(policy);
    const state = Failover.initialHaState({
      localId: id,
      peerId: peer,
      preferredPrimaryId,
      nowIso: DateTime.formatIso(yield* DateTime.now),
    });
    yield* stateLock.withPermit(saveState(state));
    yield* Ref.set(unsureSinceMs, null);
    yield* Ref.set(notPairedAnswers, 0);
    yield* Ref.set(unfinished, null);
    yield* settle();
    return state;
  });

  const forgetPair = Effect.gen(function* () {
    if (yield* fs.exists(policyFile)) {
      yield* fs.remove(policyFile).pipe(Effect.ignore);
    }
    yield* Failover.removeHaState(input.stateDir).pipe(Effect.provide(services));
    yield* WorkSync.removePeerWorkSnapshots(input.stateDir).pipe(Effect.provide(services));
    yield* settle();
  });

  /**
   * A backup turns its routines on again, unless the peer runs them: it has had them since the first
   * sync, and it is still there. The caller holds `lock`.
   */
  const endPair = Effect.fn("BotSync.endPair")(function* (pairing: Pairing, peerIsThere: boolean) {
    const { role, lastSyncAt, lastPeerContactAt } = yield* readState(pairing);
    yield* forgetPair;
    if (role === "standby" && !(peerIsThere && lastSyncAt !== null)) {
      yield* alignRoutines(true, lastPeerContactAt);
    }
  });

  /** Runs to its end even when the client or the peer that asked for it has gone. */
  const toTheEnd = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.forkIn(scope), Effect.flatMap(Fiber.join));

  const orBusy =
    (semaphore: Semaphore.Semaphore) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        semaphore.withPermitsIfAvailable(1),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(new Refused({ cause: 409 })),
            onSome: Effect.succeed,
          }),
        ),
      );

  /**
   * Two machines that sync at once would wait for the end of each other's sync. So the one that leads
   * waits, and the other one says that it is busy.
   */
  const inTurn = Effect.fn("BotSync.inTurn")(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
    const pairing = yield* readPolicy;
    const role = pairing && (yield* readState(pairing)).role;
    const waits = role === null ? pairing === null || id < pairing.peer : role === "primary";
    return yield* waits ? lock.withPermit(effect) : orBusy(lock)(effect);
  });

  /** Waits for a move under way, after which another machine can run the bot. */
  const onceMoved = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    moves.withPermit(handingOver.withPermit(effect));

  const beginsSyncs = (pairing: Pairing, state: Failover.BotHaState) =>
    Effect.map(Ref.get(unfinished), (left) => {
      // After a takeover, the machine that lost the bot merges: its last sync tells what changed since.
      const initiator = state.diverged ? "standby" : "primary";
      return (
        pairing.outbound.includes(pairing.peer) &&
        (pairing.inbound.length === 0 ||
          state.role === null ||
          state.role === initiator ||
          left !== null)
      );
    });

  const logged = <A, E>(step: Effect.Effect<A, E>) =>
    step.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Bot sync monitor tick failed", { reason: failureKind(cause) }),
      ),
    );

  /** Brings what was closed to the other machine in the background, before the next round. */
  const syncSoon = Effect.gen(function* () {
    const pairing = yield* readPairing;
    if (pairing === null) return;
    const state = yield* readState(pairing);
    // One that the last sync did not reach gets it in the next round.
    if (state.lastSyncError !== null || !(yield* beginsSyncs(pairing, state))) return;
    yield* syncWithPeer(pairing);
  }).pipe(lock.withPermit, logged, Effect.forkIn(scope));

  /**
   * The machine that runs the bot, or null while this one does not know. Only that machine changes
   * the bot's lists, because a sync overwrites the copy on the other one.
   */
  const runningMachine = Effect.gen(function* () {
    const pairing = yield* readPairing;
    if (pairing !== null && (yield* readState(pairing)).role === "standby") return pairing.peer;
    return (yield* lease.isOver(threadId)) ? null : id;
  });

  /** Whether an answer waits in the queue or in the running turn, where the bot may not have read it. */
  const hasAnswerOnItsWay = Effect.fn("BotSync.hasAnswerOnItsWay")(function* (
    questionId: BotQuestionId,
  ) {
    const shell = yield* store.getThreadShell(threadId);
    if (shell === null || shell.deletedAt !== null) return false;
    const { runs } = yield* store.getThreadRecords(threadId, ["runs"], {
      runStatuses: ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES,
    });
    const { messages } = yield* store.getThreadRecords(threadId, ["messages"], {
      messageRoles: ["user"],
      messageRunIds: runs.map((run) => run.id),
    });
    return messages.some(({ text }) => QuestionStore.answersQuestion(text, questionId));
  });

  /** Closes a question in this machine's store. The caller waited for moves and has checked the role. */
  const closeQuestion = Effect.fn("BotSync.closeQuestion")(function* (questionId: BotQuestionId) {
    const root = yield* resolveBotRoot().pipe(
      Effect.mapError(
        (cause) => new BotIgnoreQuestionError({ reason: "bot_folder_unavailable", cause }),
      ),
    );
    const now = yield* DateTime.now;
    const wasOpen = yield* commands.withLock(
      threadId,
      Effect.gen(function* () {
        if (yield* hasAnswerOnItsWay(questionId)) {
          return yield* new BotIgnoreQuestionError({ reason: "already_closed" });
        }
        return yield* Effect.tryPromise({
          try: () => QuestionStore.ignoreQuestion(root, questionId, now),
          catch: notIgnored,
        });
      }),
    );
    yield* announceLists;
    yield* syncSoon;
    if (!wasOpen) return yield* new BotIgnoreQuestionError({ reason: "already_closed" });
  }, Effect.mapError(notIgnored));

  const ignoreQuestion = Effect.fn("BotSync.ignoreQuestion")(
    function* ({ questionId }: BotIgnoreQuestionInput) {
      const { role, peerConnection } = yield* getStatus();
      // Hears who leads, and takes over an answer that waits on the peer. A silent peer is asked only
      // when it may have taken the bot over.
      if (
        role === "primary" &&
        (peerConnection === "connected" || (yield* lease.isOver(threadId)))
      ) {
        yield* logged(checkPeer());
      }
      const machine = yield* Effect.gen(function* () {
        const runsBot = yield* runningMachine;
        if (runsBot === null) {
          return yield* new BotIgnoreQuestionError({ reason: "running_machine_unknown" });
        }
        if (runsBot === id) {
          yield* closeQuestion(questionId);
        } else if (yield* hasAnswerOnItsWay(questionId)) {
          // An answer sent to this machine waits here until the other one takes it over.
          return yield* new BotIgnoreQuestionError({ reason: "already_closed" });
        }
        return runsBot;
      }).pipe(onceMoved);
      if (machine === id) return;
      const { ignoreFailure } = yield* postToPeer(
        machine,
        { type: "ignore-question", from: id, to: machine, questionId },
        30,
      ).pipe(
        Effect.mapError(
          (cause) => new BotIgnoreQuestionError({ reason: "running_machine_unreachable", cause }),
        ),
      );
      yield* syncSoon;
      if (ignoreFailure !== undefined) {
        return yield* new BotIgnoreQuestionError({ reason: ignoreFailure });
      }
    },
    toTheEnd,
    Effect.mapError(notIgnored),
  );

  /** Closes to-dos in this machine's store. The caller waited for moves and has checked the role. */
  const closeTodosHere = Effect.fn("BotSync.closeTodosHere")(function* (
    todoIds: ReadonlyArray<string>,
  ) {
    const root = yield* input.botFolder;
    if (Option.isNone(root)) {
      return yield* new BotCloseTodosError({ reason: "bot_folder_unavailable" });
    }
    const now = yield* DateTime.now;
    const closedIds = yield* commands.withLock(
      threadId,
      Effect.tryPromise({
        try: () => TodoStore.closeTodos(root.value, todoIds, now),
        catch: notClosed,
      }),
    );
    yield* syncSoon;
    return closedIds;
  });

  const closeTodos = Effect.fn("BotSync.closeTodos")(
    function* ({ todoIds }: BotCloseTodosInput) {
      // After a start or a sleep, only the peer can tell whether it has taken the bot over.
      if ((yield* runningMachine) === null) yield* logged(checkPeer());
      const { machine, closedIds } = yield* Effect.gen(function* () {
        const runsBot = yield* runningMachine;
        if (runsBot === null) {
          return yield* new BotCloseTodosError({ reason: "running_machine_unknown" });
        }
        return {
          machine: runsBot,
          closedIds: runsBot === id ? yield* closeTodosHere(todoIds) : null,
        };
      }).pipe(onceMoved);
      if (closedIds !== null) return { closedIds };
      const reply = yield* postToPeer(
        machine,
        { type: "close-todos", from: id, to: machine, todoIds },
        30,
      ).pipe(
        Effect.mapError(
          (cause) => new BotCloseTodosError({ reason: "running_machine_unreachable", cause }),
        ),
      );
      yield* syncSoon;
      if (reply.closedTodoIds !== undefined) return { closedIds: reply.closedTodoIds };
      return yield* new BotCloseTodosError({
        reason: reply.closeFailure ?? "running_machine_unreachable",
      });
    },
    toTheEnd,
    Effect.mapError(notClosed),
  );

  const emptyReply = (to: EnvironmentId, folder: string): BotSyncResult => ({
    from: id,
    to,
    folderId: Documents.digest(folder),
    blocked: [],
    known: [],
    messages: [],
    files: [],
  });

  const accept = Effect.fn("BotSync.accept")(
    function* (caller: EnvironmentAuth.McpClientSession, request: BotSyncRequest) {
      if (request.to !== id || request.from === id) {
        return yield* new Refused({ status: 403, cause: "peer identity mismatch" });
      }

      // One-click pairing handshake over an authenticated full-access peer link.
      if (request.type === "pair-back") {
        const pending = yield* Ref.get(pendingPairHandshake);
        const nowMs = yield* Clock.currentTimeMillis;
        if (
          pending === null ||
          pending.peerId !== request.from ||
          pending.nonce !== request.pairNonce ||
          nowMs > pending.expiresAtMs
        ) {
          return yield* new Refused({ status: 403, cause: "invalid pairing handshake" });
        }
        pending.inboundSessionId = caller.sessionId;
        return emptyReply(request.from, yield* resolveBotRoot());
      }

      if (request.type === "pair-setup") {
        if (!policyAllowedByManagedLimits()) {
          return yield* new Refused({ status: 403, cause: "managed policy disables bot sync" });
        }
        const existing = yield* readPolicy.pipe(Effect.orElseSucceed(() => null));
        if (existing !== null && existing.peer !== request.from) {
          return yield* new Refused({ cause: 409 });
        }
        const folder = yield* resolveBotRoot();
        // Check if this host also has a full-access link back to request.from.
        let bidirectional = false;
        const backLink = yield* links.resolve(request.from).pipe(Effect.option);
        if (Option.isSome(backLink) && backLink.value.link.access === "full-access") {
          const backAck = yield* postToPeer(
            request.from,
            {
              type: "pair-back",
              from: id,
              to: request.from,
              pairNonce: request.pairNonce,
            },
            10,
          ).pipe(Effect.result);
          bidirectional = backAck._tag === "Success";
        }
        const nextPolicy: Policy = {
          folder,
          outbound: bidirectional ? [request.from] : [],
          inbound: [{ environmentId: request.from, sessionId: caller.sessionId }],
          preferredPrimary: request.preferredPrimaryId,
          gitAutoPush: request.gitAutoPush,
          gitPushIntervalSeconds: request.gitPushIntervalSeconds,
        };
        const state = yield* beginPair(nextPolicy, request.from, request.preferredPrimaryId);
        const ha = Failover.toHaSummary(state, false);
        return { ...emptyReply(request.from, folder), ...(ha ? { ha } : {}), bidirectional };
      }

      const pairing = yield* readPolicy;
      if (pairing?.peer !== request.from) {
        return yield* new Refused({ status: 403, cause: NOT_PAIRED });
      }
      if (!pairing.inbound.some(({ sessionId }) => sessionId === caller.sessionId)) {
        return yield* new Refused({ status: 403, cause: "peer session not approved" });
      }
      const reply = emptyReply(request.from, pairing.folder);

      if (request.type === "pair-remove") {
        yield* endPair(pairing, true);
        return reply;
      }

      if (request.type === "heartbeat") {
        const state = yield* hear(pairing, request);
        return { ...reply, ...(yield* report(state)) };
      }

      if (request.type === "handover") {
        const current = yield* readState(pairing);
        const state =
          current.role === "primary"
            ? yield* stepDown(pairing, { by: "peer", epoch: request.nextEpoch })
            : current;
        return { ...reply, ...(yield* report(state)) };
      }

      if (request.type === "ignore-question" || request.type === "close-todos") {
        if ((yield* readState(pairing)).role === "standby") {
          return yield* new Refused({ cause: 409 });
        }
        if (request.type === "close-todos") {
          return yield* closeTodosHere(request.todoIds).pipe(
            Effect.match({
              onSuccess: (closedTodoIds) => ({ ...reply, closedTodoIds }),
              onFailure: ({ reason }) => ({ ...reply, closeFailure: reason }),
            }),
          );
        }
        return yield* closeQuestion(request.questionId).pipe(
          Effect.match({
            onSuccess: () => reply,
            onFailure: ({ reason }) => ({ ...reply, ignoreFailure: reason }),
          }),
        );
      }

      // compare / apply / review
      const claim = "ha" in request ? request.ha : undefined;
      const state = yield* hear(pairing, claim ? { ha: claim } : {});
      // The peer planned the change for a role that one of the two no longer has.
      if (
        request.type === "apply" &&
        claim !== undefined &&
        state.role !== null &&
        !Failover.sameClaim(state, claim)
      ) {
        return yield* new Refused({ cause: 409 });
      }
      const replica = yield* openReplica(pairing.folder, state);
      const result = yield* provideServices(replica.receive(request, yield* summarize(state))).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Bot sync could not process peer changes", {
            reason: failureKind(error),
          }),
        ),
      );
      if (request.type === "apply") {
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        yield* updateState(pairing, (current) => ({
          ...current,
          lastSyncAt: nowIso,
          lastSyncError: null,
        }));
      }
      return result;
    },
    (effect, _caller, request) => {
      switch (request.type) {
        case "review":
          return orBusy(reviewing)(effect);
        case "heartbeat":
        case "pair-back":
          return effect;
        case "compare":
        case "apply":
          return inTurn(effect);
        case "handover":
          return toTheEnd(lock.withPermit(effect));
        case "ignore-question":
        case "close-todos":
          return toTheEnd(onceMoved(effect));
        case "pair-setup":
        case "pair-remove":
          return lock.withPermit(effect);
      }
    },
    Effect.mapError(refused),
  );

  /** Tells the peer who runs the bot as far as this machine knows, and hears the same from it. */
  const checkPeer = Effect.fn("BotSync.checkPeer")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    if ((yield* Ref.get(movesUnderWay)) === 0 && (yield* lease.isOver(threadId))) {
      yield* Ref.update(unsureSinceMs, (since) => since ?? nowMs);
    }
    const pairing = yield* readPairing;
    const state = pairing && (yield* updateState(pairing, (current) => current));
    const news = state && (yield* report(state));
    if (pairing && news && pairing.outbound.includes(pairing.peer)) {
      const answer = yield* postToPeer(
        pairing.peer,
        {
          type: "heartbeat",
          from: id,
          to: pairing.peer,
          folderId: Documents.digest(pairing.folder),
          sentAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
          ...news,
        },
        10,
      ).pipe(Effect.result);
      if (answer._tag === "Success") {
        yield* Ref.set(notPairedAnswers, 0);
        yield* hear(pairing, answer.success);
        return;
      }
      const refusals = yield* Ref.updateAndGet(notPairedAnswers, (count) =>
        saysNotPaired(answer.failure) ? count + 1 : 0,
      );
      // Not at the first one: a machine that sets up a pair saves it after the one it asks.
      if (refusals > 1) {
        yield* orBusy(lock)(endPair(pairing, true));
        return;
      }
    }
    yield* settle();
  });

  const keepInSync = Effect.fn("BotSync.keepInSync")(function* () {
    const pairing = yield* readPolicy;
    if (pairing === null) return;
    const nowMs = yield* Clock.currentTimeMillis;
    const state = yield* readState(pairing);

    if (
      (yield* beginsSyncs(pairing, state)) &&
      (nowMs - (yield* Ref.get(lastFullSyncAttemptMs)) >= FULL_SYNC_INTERVAL_MS ||
        state.diverged ||
        state.lastSyncAt === null ||
        (yield* Ref.get(unfinished)) !== null)
    ) {
      yield* Ref.set(lastFullSyncAttemptMs, nowMs);
      yield* lock.withPermit(syncWithPeer(pairing));
      const left = yield* Ref.get(unfinished);
      if (left !== null) {
        // Without `lock`, so that the bot can move meanwhile.
        yield* left.pipe(
          Effect.catch((error) =>
            Effect.logDebug("Bot sync goes on later", { reason: failureKind(error) }),
          ),
        );
      }
    }

    const { role, gitAheadCount, lastGitPushError } = yield* readState(pairing);
    const pushIntervalMs =
      (pairing.gitPushIntervalSeconds ?? Failover.DEFAULT_GIT_PUSH_INTERVAL_SECONDS) * 1_000;
    if (
      role !== "primary" ||
      pairing.gitAutoPush === false ||
      nowMs - (yield* Ref.get(lastGitPushAtMs)) < pushIntervalMs
    ) {
      return;
    }
    yield* Ref.set(lastGitPushAtMs, nowMs);
    const pushed = yield* provideServices(GitSync.pushBotRepoIfAhead(pairing.folder));
    if (pushed.status === "pushed") {
      yield* Effect.logInfo("Bot repository pushed commits", { aheadCount: pushed.aheadCount });
      yield* updateState(pairing, (current) => ({
        ...current,
        lastGitPushAt: pushed.at,
        lastGitPushError: null,
        gitAheadCount: 0,
      }));
    } else if (pushed.status === "error") {
      yield* Effect.logWarning("Bot repository auto-push failed", { reason: pushed.error });
      yield* updateState(pairing, (current) => ({
        ...current,
        lastGitPushError: pushed.error,
        gitAheadCount: pushed.aheadCount,
      }));
    } else if (
      pushed.status === "up-to-date" &&
      (gitAheadCount !== 0 || lastGitPushError !== null)
    ) {
      yield* updateState(pairing, (current) => ({
        ...current,
        lastGitPushError: null,
        gitAheadCount: 0,
      }));
    }
  });

  const runMonitorTick = () => Effect.andThen(logged(checkPeer()), logged(keepInSync()));

  const getStatus = Effect.fn("BotSync.getStatus")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const scheduledTaskCount = yield* provideServices(ScheduledSync.countBotScheduledTasks(id));
    const pairing = yield* readPolicy.pipe(Effect.orElseSucceed(() => null));
    if (pairing === null) {
      return Failover.buildBotSyncStatus({
        environmentId: id,
        enabled: false,
        peerLabel: null,
        state: null,
        gitAutoPush: true,
        scheduledTaskCount,
        nowMs,
        nowIso,
      });
    }
    const peerLink = yield* links.get(pairing.peer).pipe(Effect.orElseSucceed(Option.none));
    return Failover.buildBotSyncStatus({
      environmentId: id,
      enabled: true,
      peerLabel: Option.isSome(peerLink) ? peerLink.value.label : null,
      skippedFiles: yield* Ref.get(skippedFiles),
      state: yield* readState(pairing),
      gitAutoPush: pairing.gitAutoPush !== false,
      scheduledTaskCount,
      nowMs,
      nowIso,
    });
  }, Effect.mapError(refused));

  const probePeerSupport = Effect.fn("BotSync.probePeerSupport")(function* (
    environmentId: EnvironmentId,
  ) {
    const resolved = yield* links.resolve(environmentId).pipe(Effect.result);
    if (resolved._tag === "Failure") {
      return resolved.failure.reason === "incompatible"
        ? "Peer needs a newer T3 Code version for bot sync"
        : "Peer is currently unreachable";
    }
    const probe = yield* Effect.scoped(
      HttpClient.withScope(httpClient)
        .execute(HttpClientRequest.get(`${resolved.success.url}${BOT_SYNC_STATUS_ROUTE}`))
        .pipe(
          Effect.map((response) => ({
            status: response.status,
            contentType: response.headers["content-type"] ?? "",
          })),
        ),
    ).pipe(Effect.timeout("3 seconds"), Effect.result);
    if (probe._tag === "Failure") {
      return "Peer is currently unreachable";
    }
    const isJson = probe.success.contentType.toLowerCase().includes("application/json");
    if (
      isJson &&
      (probe.success.status === 401 || probe.success.status === 403 || probe.success.status === 200)
    ) {
      return null;
    }
    return "Peer needs a newer T3 Code version for bot sync";
  });

  const listCandidates = Effect.fn("BotSync.listCandidates")(function* () {
    const pairing = yield* readPolicy.pipe(Effect.orElseSucceed(() => null));
    const all = yield* links.list.pipe(Effect.mapError(refused));
    const checked = yield* Effect.forEach(
      all,
      Effect.fn("BotSync.checkCandidate")(function* (entry) {
        const basicReason =
          entry.access !== "full-access"
            ? "Requires full-access peer link"
            : entry.status === "expired"
              ? "Peer link expired"
              : entry.status === "unreachable"
                ? "Peer is currently unreachable"
                : null;
        const ineligibleReason = basicReason ?? (yield* probePeerSupport(entry.environmentId));
        return {
          environmentId: entry.environmentId,
          label: entry.label,
          access: entry.access,
          status: entry.status,
          eligible: ineligibleReason === null,
          ineligibleReason,
        };
      }),
      { concurrency: "unbounded" },
    );
    const candidates = [...checked].sort((left, right) => {
      const leftCurrent = left.environmentId === pairing?.peer ? 0 : 1;
      const rightCurrent = right.environmentId === pairing?.peer ? 0 : 1;
      if (leftCurrent !== rightCurrent) return leftCurrent - rightCurrent;
      if (left.eligible !== right.eligible) return left.eligible ? -1 : 1;
      return 0;
    });
    return { candidates } satisfies BotSyncCandidatesResult;
  });

  const pair = Effect.fn("BotSync.pair")(
    function* (pairInput: BotSyncPairInput) {
      if (!policyAllowedByManagedLimits()) {
        return yield* new Refused({ cause: "managed policy disables bot sync" });
      }
      if (pairInput.peerEnvironmentId === id) {
        return yield* new Refused({ cause: "cannot pair environment with itself" });
      }
      const folder = yield* resolveBotRoot();
      const preferredPrimaryId = pairInput.preferredPrimaryId ?? id;
      if (preferredPrimaryId !== id && preferredPrimaryId !== pairInput.peerEnvironmentId) {
        return yield* new Refused({ cause: "preferred primary must be one of the paired hosts" });
      }
      const gitAutoPush = pairInput.gitAutoPush ?? true;
      const gitPushIntervalSeconds = Failover.DEFAULT_GIT_PUSH_INTERVAL_SECONDS;

      const nonce = Hex.encode(yield* random.randomBytes(24).pipe(Effect.orDie));
      const nowMs = yield* Clock.currentTimeMillis;
      const handshake = {
        peerId: pairInput.peerEnvironmentId,
        nonce,
        expiresAtMs: nowMs + PAIR_NONCE_TTL_MS,
        inboundSessionId: null as string | null,
      };
      yield* Ref.set(pendingPairHandshake, handshake);
      const reply = yield* postToPeer(
        pairInput.peerEnvironmentId,
        {
          type: "pair-setup",
          from: id,
          to: pairInput.peerEnvironmentId,
          preferredPrimaryId,
          gitAutoPush,
          gitPushIntervalSeconds,
          pairNonce: nonce,
        },
        15,
      ).pipe(Effect.ensuring(Ref.set(pendingPairHandshake, null)));

      const inbound =
        reply.bidirectional && handshake.inboundSessionId !== null
          ? [{ environmentId: pairInput.peerEnvironmentId, sessionId: handshake.inboundSessionId }]
          : [];
      const nextPolicy: Policy = {
        folder,
        outbound: [pairInput.peerEnvironmentId],
        inbound,
        preferredPrimary: preferredPrimaryId,
        gitAutoPush,
        gitPushIntervalSeconds,
      };
      yield* beginPair(nextPolicy, pairInput.peerEnvironmentId, preferredPrimaryId);
      // Run an immediate initial sync so both sides are warm right after pairing.
      yield* syncWithPeer({ ...nextPolicy, peer: pairInput.peerEnvironmentId }).pipe(Effect.ignore);
      return yield* getStatus();
    },
    (effect) => lock.withPermit(effect),
    Effect.mapError(refused),
  );

  const unpair = Effect.fn("BotSync.unpair")(
    function* () {
      const pairing = yield* readPolicy.pipe(Effect.orElseSucceed(() => null));
      if (pairing === null) {
        yield* forgetPair;
        return yield* getStatus();
      }
      const { peerConnection } = yield* getStatus();
      const { peer, outbound } = pairing;
      const knows =
        outbound.includes(peer) &&
        (yield* postToPeer(peer, { type: "pair-remove", from: id, to: peer }, 8).pipe(
          Effect.match({ onSuccess: () => true, onFailure: saysNotPaired }),
        ));
      yield* endPair(pairing, knows || peerConnection === "connected");
      return yield* getStatus();
    },
    (effect) => toTheEnd(lock.withPermit(effect)),
    Effect.mapError(refused),
  );

  const failover = Effect.fn("BotSync.failover")(
    function* (actionInput: BotSyncFailoverInput) {
      const pairing = yield* readPolicy;
      if (pairing === null) return yield* new Refused({ cause: "bot sync is not enabled" });
      const state = yield* readState(pairing);
      if (state.role === null) return yield* new Refused({ cause: NO_MAIN_MACHINE });
      if (actionInput.action === "handover-to-peer") {
        if (state.role !== "primary") {
          return yield* new Refused({ cause: "this machine is already standby" });
        }
        if (!pairing.outbound.includes(pairing.peer)) {
          return yield* new Refused({ cause: "outbound peer link required for handover" });
        }
        yield* lock.withPermit(stepDown(pairing, { by: "local", epoch: state.epoch + 1 }));
        yield* checkPeer().pipe(Effect.ignore);
        return yield* getStatus();
      }

      if (state.role === "primary") return yield* getStatus();
      const forced = actionInput.force === true;
      yield* Effect.gen(function* () {
        // Asked without `lock`, because the old primary syncs to this machine before it answers.
        const answer = pairing.outbound.includes(pairing.peer)
          ? yield* postToPeer(
              pairing.peer,
              {
                type: "handover",
                from: id,
                to: pairing.peer,
                folderId: Documents.digest(pairing.folder),
                nextEpoch: state.epoch + 1,
              },
              forced ? 10 : 60,
            ).pipe(Effect.option)
          : Option.none<BotSyncResult>();
        const told = Option.getOrUndefined(answer);
        const given = told?.ha?.primaryEnvironmentId === id;
        if (!given && !forced) {
          return yield* new Refused({
            cause: "peer is unreachable; confirm forced takeover to promote locally",
          });
        }
        if (!given) {
          const epoch = Math.max(state.epoch, told?.ha?.epoch ?? 0) + 1;
          yield* Ref.set(unsureSinceMs, null);
          yield* changeRole(pairing, (current) =>
            Failover.withClaim(current, id, { epoch, primaryEnvironmentId: id, diverged: true }),
          );
          return;
        }
        const taken = yield* hear(pairing, told);
        if (taken.diverged) {
          // As the backup once more, this machine gets what the last sync did not bring.
          const { diverged } = state;
          yield* lock.withPermit(syncWithPeer(pairing, { role: "standby", diverged }));
        }
      }).pipe(whileMoving);
      return yield* getStatus();
    },
    (effect) => toTheEnd(moves.withPermit(effect)),
    Effect.mapError(refused),
  );

  const syncNow = Effect.fn("BotSync.syncNow")(
    function* () {
      const pairing = yield* readPolicy;
      if (pairing === null) return yield* new Refused({ cause: "bot sync is not enabled" });
      if ((yield* readState(pairing)).role === null) {
        return yield* new Refused({ cause: NO_MAIN_MACHINE });
      }
      if (!pairing.outbound.includes(pairing.peer)) {
        return yield* new Refused({ cause: "sync must be initiated from the outbound peer" });
      }
      yield* syncWithPeer(pairing);
      return yield* getStatus();
    },
    (effect) => lock.withPermit(effect),
    Effect.mapError(refused),
  );

  const pruneBackups = Effect.fn("BotSync.pruneBackups")(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* Effect.promise(() => Documents.pruneBackups(input.stateDir, now));
  });

  if (input.autoStartMonitor !== false) {
    yield* forkParked(
      Effect.promise(() => SqliteSnapshot.removeStaleTempFiles(input.stateDir, startedAtMs)),
    );
    yield* forkParked(Effect.repeat(pruneBackups(), Schedule.spaced("1 hour")));
    yield* forkParked(
      Effect.gen(function* () {
        const existing = yield* readPolicy.pipe(Effect.orElseSucceed(() => null));
        if (!existing) {
          yield* Effect.logInfo("Bot sync is not configured (bot-sync.jsonc absent)");
        }
        // Apart, so that a long sync does not keep the peer from hearing this machine.
        const often = Schedule.spaced(`${Failover.HEARTBEAT_INTERVAL_SECONDS} seconds`);
        yield* Effect.all(
          [Effect.repeat(logged(checkPeer()), often), Effect.repeat(logged(keepInSync()), often)],
          { concurrency: "unbounded" },
        );
      }),
    );
  }

  const getPeerWork = Effect.fn("BotSync.getPeerWork")(function* () {
    const snapshots = yield* provideServices(WorkSync.listPeerWorkSnapshots(input.stateDir));
    return { snapshots } satisfies BotSyncPeerWorkResponse;
  }, Effect.mapError(refused));

  return BotSync.of({
    accept,
    getStatus,
    getPeerWork,
    listCandidates,
    pair,
    unpair,
    failover,
    syncNow,
    ignoreQuestion,
    closeTodos,
    questionChanges: Stream.fromPubSub(questionChanges),
    runMonitorTick,
  });
});

export const layer = Layer.effect(
  BotSync,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const generators = yield* TextGenerators.TextGenerators;
    const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const settings = yield* ServerSettings.ServerSettingsService;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const registry = yield* ProviderRegistry.ProviderRegistry;
    const descriptor = yield* environment.getDescriptor;
    const id = descriptor.environmentId;

    const hasModel = Effect.fn("BotSync.hasModel")(function* (
      { instanceId, model }: ModelSelection,
      isSure: boolean,
    ) {
      const cwd = Option.getOrUndefined(yield* folders.botFolder);
      const offersIt = (providers: ReadonlyArray<ServerProvider>) =>
        providers.some(
          (provider) =>
            provider.instanceId === instanceId &&
            provider.enabled &&
            provider.installed &&
            provider.auth.status !== "unauthenticated" &&
            // The bot folder's own provider settings can add models.
            (
              provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd)?.models ??
              provider.models
            ).some(({ slug, aliases }) => slug === model || aliases?.includes(model)),
        );
      if (offersIt(yield* registry.getProviders)) return true;
      if (!isSure) return false;
      const checked = yield* registry.refreshInstance(instanceId);
      if (offersIt(checked) || cwd === undefined) return offersIt(checked);
      return offersIt(yield* registry.refreshWorkspaceSnapshot({ instanceId, cwd }));
    });

    return yield* make({
      hasModel,
      stateDir: config.stateDir,
      botFolder: folders.botFolder,
      negotiate: generators.negotiateBotHandoff,
      startWaitingRun: orchestrator.startWaitingRun(botThreadId(id)),
      ensureThread: ensureBotThread({
        id,
        botFolder: folders.botFolder,
        store,
        folders,
        threads,
        settings,
      }),
    });
  }),
).pipe(Layer.provide(TextGenerators.layer));

const authenticateClientScope = Effect.fn("BotSync.authenticateClientScope")(function* (
  scope: AuthEnvironmentScope,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth
    .authenticateHttpRequest(request)
    .pipe(Effect.mapError(() => new Refused({ cause: 401 })));
  if (!session.scopes.includes(scope)) {
    return yield* new Refused({ cause: 403 });
  }
  return session;
});

function jsonErrorResponse(error: unknown) {
  const kind = failureKind(error);
  const status =
    kind === "HTTP 401"
      ? 401
      : kind === "HTTP 403"
        ? 403
        : kind === "HTTP 409"
          ? 409
          : kind === "HTTP 400"
            ? 400
            : 400;
  return HttpServerResponse.text(JSON.stringify({ error: kind }), {
    status,
    contentType: "application/json",
    headers: { "cache-control": "no-store" },
  });
}

function jsonOkResponse(body: string) {
  return HttpServerResponse.text(body, {
    contentType: "application/json",
    headers: { "cache-control": "no-store" },
  });
}

function peerErrorResponse(status: number, reason: string) {
  return HttpServerResponse.text(JSON.stringify({ error: reason }), {
    status,
    contentType: "application/json",
    headers: { "cache-control": "no-store" },
  });
}

function peerRouteErrorResponse(error: unknown) {
  const reason = failureKind(error);
  if (isRefused(error)) {
    if (error.status !== undefined) {
      return peerErrorResponse(error.status, reason);
    }
    if (typeof error.cause === "number") {
      return peerErrorResponse(error.cause, reason);
    }
  }
  return peerErrorResponse(500, reason);
}

export const route = Layer.unwrap(
  Effect.gen(function* () {
    const sync = yield* BotSync;

    const peerRoute = HttpRouter.add(
      "POST",
      BOT_SYNC_ROUTE,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        if (request.headers.origin !== undefined) {
          return peerErrorResponse(403, "origin not allowed");
        }
        const caller = yield* auth
          .authenticateMcpClient(request)
          .pipe(
            Effect.mapError((error) =>
              EnvironmentAuth.isServerAuthCredentialError(error)
                ? new Refused({ status: 401, cause: "unauthorized" })
                : new Refused({ status: 500, cause: error }),
            ),
          );
        if (!caller.peerLink || caller.access !== "full-access") {
          return peerErrorResponse(403, "peer link requires full-access");
        }
        const contentLength = Number(request.headers["content-length"] ?? "0");
        if (!Number.isFinite(contentLength) || contentLength > budget) {
          return peerErrorResponse(413, "payload too large");
        }
        const rawJson = yield* request.json.pipe(
          Effect.mapError(() => new Refused({ status: 400, cause: "invalid request json" })),
        );
        const input = yield* decodeRequest(rawJson).pipe(
          Effect.mapError(() => new Refused({ status: 400, cause: "invalid request payload" })),
        );
        const output = yield* sync.accept(caller, input);
        const body = yield* encodeResponse(output);
        if (Buffer.byteLength(body) > budget) {
          return peerErrorResponse(413, "response too large");
        }
        return HttpServerResponse.text(body, {
          contentType: "application/json",
          headers: {
            "cache-control": "no-store",
            ...(caller.linkExpiresAt
              ? {
                  [McpInvocationContext.LINK_EXPIRES_AT_HEADER]: DateTime.formatIso(
                    caller.linkExpiresAt,
                  ),
                }
              : {}),
          },
        });
      }).pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(budget)),
        Effect.catch((error) => Effect.succeed(peerRouteErrorResponse(error))),
      ),
    );

    const statusRoute = HttpRouter.add(
      "GET",
      BOT_SYNC_STATUS_ROUTE,
      Effect.gen(function* () {
        yield* authenticateClientScope(AuthOrchestrationReadScope);
        const status = yield* sync.getStatus();
        return jsonOkResponse(yield* encodeStatus(status));
      }).pipe(Effect.catch((error) => Effect.succeed(jsonErrorResponse(error)))),
    );

    const peerWorkRoute = HttpRouter.add(
      "GET",
      BOT_SYNC_PEER_WORK_ROUTE,
      Effect.gen(function* () {
        yield* authenticateClientScope(AuthOrchestrationReadScope);
        const peerWork = yield* sync.getPeerWork();
        return jsonOkResponse(yield* encodePeerWork(peerWork));
      }).pipe(Effect.catch((error) => Effect.succeed(jsonErrorResponse(error)))),
    );

    const candidatesRoute = HttpRouter.add(
      "GET",
      BOT_SYNC_CANDIDATES_ROUTE,
      Effect.gen(function* () {
        yield* authenticateClientScope(AuthAccessReadScope);
        const result = yield* sync.listCandidates();
        return jsonOkResponse(yield* encodeCandidates(result));
      }).pipe(Effect.catch((error) => Effect.succeed(jsonErrorResponse(error)))),
    );

    const pairRoute = HttpRouter.add(
      "POST",
      BOT_SYNC_PAIR_ROUTE,
      Effect.gen(function* () {
        yield* authenticateClientScope(AuthAccessWriteScope);
        const request = yield* HttpServerRequest.HttpServerRequest;
        const input = yield* request.json.pipe(
          Effect.flatMap(decodePairInput),
          Effect.mapError(() => new Refused({ cause: 400 })),
        );
        const status = yield* sync.pair(input);
        return jsonOkResponse(yield* encodeStatus(status));
      }).pipe(Effect.catch((error) => Effect.succeed(jsonErrorResponse(error)))),
    );

    const unpairRoute = HttpRouter.add(
      "POST",
      BOT_SYNC_UNPAIR_ROUTE,
      Effect.gen(function* () {
        yield* authenticateClientScope(AuthAccessWriteScope);
        const status = yield* sync.unpair();
        return jsonOkResponse(yield* encodeStatus(status));
      }).pipe(Effect.catch((error) => Effect.succeed(jsonErrorResponse(error)))),
    );

    const failoverRoute = HttpRouter.add(
      "POST",
      BOT_SYNC_FAILOVER_ROUTE,
      Effect.gen(function* () {
        yield* authenticateClientScope(AuthOrchestrationOperateScope);
        const request = yield* HttpServerRequest.HttpServerRequest;
        const input = yield* request.json.pipe(
          Effect.flatMap(decodeFailoverInput),
          Effect.mapError(() => new Refused({ cause: 400 })),
        );
        const status = yield* sync.failover(input);
        return jsonOkResponse(yield* encodeStatus(status));
      }).pipe(Effect.catch((error) => Effect.succeed(jsonErrorResponse(error)))),
    );

    const syncNowRoute = HttpRouter.add(
      "POST",
      BOT_SYNC_SYNC_NOW_ROUTE,
      Effect.gen(function* () {
        yield* authenticateClientScope(AuthOrchestrationOperateScope);
        const status = yield* sync.syncNow();
        return jsonOkResponse(yield* encodeStatus(status));
      }).pipe(Effect.catch((error) => Effect.succeed(jsonErrorResponse(error)))),
    );

    return Layer.mergeAll(
      peerRoute,
      statusRoute,
      peerWorkRoute,
      candidatesRoute,
      pairRoute,
      unpairRoute,
      failoverRoute,
      syncNowRoute,
    );
  }),
);
