import * as Schema from "effect/Schema";

import { AuthMcpClientAccess } from "./auth.ts";
import {
  BotMessageReaction,
  BotMessageReactionEmoji,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import { BotTokenUsageSource } from "./botTokenUsage.ts";
import { ResponseContextRecord } from "./composerContext.ts";
import { ModelSelection } from "./modelSelection.ts";
import {
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "./orchestrationV2.ts";
import { PeerLinkStatus } from "./peerLink.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";
import {
  ScheduledTaskSchedule,
  ScheduledTaskSendMode,
  ScheduledTaskThreadMode,
} from "./scheduledTask.ts";
import { UsagePricingStatus, UsageTokenTotals } from "./usage.ts";

export const BOT_SYNC_ROUTE = "/api/links/bot-sync/v1";
export const BOT_SYNC_STATUS_ROUTE = "/api/bot-sync/v1/status";
export const BOT_SYNC_CANDIDATES_ROUTE = "/api/bot-sync/v1/candidates";
export const BOT_SYNC_PAIR_ROUTE = "/api/bot-sync/v1/pair";
export const BOT_SYNC_UNPAIR_ROUTE = "/api/bot-sync/v1/unpair";
export const BOT_SYNC_FAILOVER_ROUTE = "/api/bot-sync/v1/failover";
export const BOT_SYNC_SYNC_NOW_ROUTE = "/api/bot-sync/v1/sync";
export const BOT_SYNC_PEER_WORK_ROUTE = "/api/bot-sync/v1/peer-work";

export const BotDigest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
export type BotDigest = typeof BotDigest.Type;

export const BotFailoverRole = Schema.Literals(["primary", "standby"]);
export type BotFailoverRole = typeof BotFailoverRole.Type;

export const BotSyncPeerConnectionState = Schema.Literals(["connected", "unreachable", "unknown"]);
export type BotSyncPeerConnectionState = typeof BotSyncPeerConnectionState.Type;

export const BotHaSummary = Schema.Struct({
  epoch: NonNegativeInt,
  role: BotFailoverRole,
  primaryEnvironmentId: EnvironmentId,
  preferredPrimaryId: EnvironmentId,
  botBusy: Schema.Boolean,
  /** Whether the two machines may still hold changes that the other one never got. */
  diverged: Schema.optionalKey(Schema.Boolean),
});
export type BotHaSummary = typeof BotHaSummary.Type;

export const BotDocument = Schema.Struct({
  path: Schema.String,
  hash: BotDigest,
  text: Schema.optionalKey(Schema.String),
  executable: Schema.optionalKey(Schema.Boolean),
});
export type BotDocument = typeof BotDocument.Type;

export const BotChange = Schema.Struct({
  path: Schema.String,
  expected: Schema.NullOr(BotDigest),
  text: Schema.NullOr(Schema.String),
  executable: Schema.optionalKey(Schema.Boolean),
});
export type BotChange = typeof BotChange.Type;

export const BOT_SQLITE_PATH = "workspace/bot.sqlite";

/**
 * The line that starts a message with answers to the bot's questions, whose last line is the JSON.
 * The bot's prompt hook looks for it anywhere in the prompt, since the server can put context
 * before the message (`User message:`).
 */
export const BOT_ANSWERS_MARKER = "[t3-answers v1]";
/** The reason a question that the user ignored is closed with, in the words of the bot's own hook. */
export const BOT_QUESTION_IGNORED = "무시함";

/** The bot's number for a question, or its name in a list that is kept in JSON only. */
export const BotQuestionId = Schema.Union([Schema.String, Schema.Number]);
export type BotQuestionId = typeof BotQuestionId.Type;

const BotIgnoreQuestionFailure = Schema.Literals([
  "already_closed",
  "bot_folder_unavailable",
  "question_list_unreadable",
  "write_failed",
  "running_machine_unreachable",
  "running_machine_unknown",
]);

const BotCloseTodosFailure = Schema.Literals([
  "bot_folder_unavailable",
  "todo_store_missing",
  "todo_store_invalid",
  "write_failed",
  "running_machine_unreachable",
  "running_machine_unknown",
]);

export const BotSqliteSnapshot = Schema.Struct({
  path: Schema.Literal(BOT_SQLITE_PATH),
  hash: BotDigest,
  byteLength: NonNegativeInt,
  /** Gzipped SQLite online backup encoded in base64; omitted in compare digests when unchanged. */
  gzipBase64: Schema.optionalKey(Schema.String),
});
export type BotSqliteSnapshot = typeof BotSqliteSnapshot.Type;

export const BotScheduledTaskSyncEntry = Schema.Struct({
  id: ScheduledTaskId,
  title: TrimmedNonEmptyString,
  prompt: Schema.String,
  desiredEnabled: Schema.Boolean,
  schedule: ScheduledTaskSchedule,
  threadMode: ScheduledTaskThreadMode,
  sendMode: ScheduledTaskSendMode,
  workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  createdBy: OrchestrationV2Actor,
  creationSource: OrchestrationV2CreationSource,
  gateScript: Schema.optionalKey(Schema.String),
  updatedAt: IsoDateTime,
  lastRunAt: Schema.NullOr(IsoDateTime),
  nextRunAt: Schema.NullOr(IsoDateTime),
  runCount: NonNegativeInt,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type BotScheduledTaskSyncEntry = typeof BotScheduledTaskSyncEntry.Type;

export const BotPendingRun = Schema.Struct({
  key: BotDigest,
  messageId: TrimmedNonEmptyString,
  text: Schema.String,
  createdAt: IsoDateTime,
  /** The message `text` replies to. Peers from before replies ignore it. */
  reply: Schema.optionalKey(ResponseContextRecord),
  scheduledTaskId: Schema.optionalKey(ScheduledTaskId),
  createdBy: OrchestrationV2Actor,
  creationSource: OrchestrationV2CreationSource,
  modelSelection: ModelSelection,
  /** The message picked no model, so it runs on the one of the thread it is sent to. */
  followsThreadSelection: Schema.optionalKey(Schema.Literal(true)),
  /** The message starts a new session. */
  freshContext: Schema.optionalKey(Schema.Literal(true)),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
});
export type BotPendingRun = typeof BotPendingRun.Type;

/** A waiting message that the sender took over from the other machine, and the epoch it did so in. */
export const BotTakenRun = Schema.Struct({ key: BotDigest, epoch: NonNegativeInt });
export type BotTakenRun = typeof BotTakenRun.Type;

export const BotProposal = Schema.Struct({
  accept: Schema.Boolean,
  summary: Schema.String.check(Schema.isMaxLength(4096)),
  question: Schema.String.check(Schema.isMaxLength(1024)),
});
export type BotProposal = typeof BotProposal.Type;

export const BotBranch = Schema.Struct({
  key: BotDigest,
  source: Schema.Array(BotDigest),
  target: Schema.Array(BotDigest),
});
export type BotBranch = typeof BotBranch.Type;

/** Who sent a prompt that no person wrote. */
export const BotMessageSender = Schema.Struct({
  createdBy: OrchestrationV2Actor,
  creationSource: OrchestrationV2CreationSource,
  scheduledTaskId: Schema.optionalKey(ScheduledTaskId),
});
export type BotMessageSender = typeof BotMessageSender.Type;

export const BotMessage = Schema.Struct({
  handoff: Schema.optionalKey(Schema.Literal(true)),
  /** Part of a turn that a routine or another agent began. */
  automatic: Schema.optionalKey(Schema.Literal(true)),
  /** Present on the prompt of an automatic turn. */
  sender: Schema.optionalKey(BotMessageSender),
  /** `text` is the summary the bot's session was compacted to. */
  summary: Schema.optionalKey(Schema.Literal(true)),
  /** The user began a new conversation with it, as `/clear` does. What came before is over. */
  startsConversation: Schema.optionalKey(Schema.Literal(true)),
  key: BotDigest,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  /** The message `text` replies to. Peers from before replies ignore it. */
  reply: Schema.optionalKey(ResponseContextRecord),
  createdAt: Schema.String.check(Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)),
});
export type BotMessage = typeof BotMessage.Type;

/** The reactions on one message both devices hold, the removed ones included. */
export const BotSyncedMessageReactions = Schema.Struct({
  key: BotDigest,
  reactions: Schema.Array(BotMessageReaction),
});
export type BotSyncedMessageReactions = typeof BotSyncedMessageReactions.Type;

export const BotSyncedAgentGroup = Schema.Literals([
  "needsYou",
  "running",
  "mergeWaiting",
  "finished",
  "settled",
]);
export type BotSyncedAgentGroup = typeof BotSyncedAgentGroup.Type;

export const BotSyncedPullRequest = Schema.Struct({
  number: NonNegativeInt,
  state: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  isDraft: Schema.Boolean,
});
export type BotSyncedPullRequest = typeof BotSyncedPullRequest.Type;

/** Lightweight read-only metadata for a bot-launched coding thread or delegated task. */
export const BotSyncedCodingAgent = Schema.Struct({
  kind: Schema.Literals(["thread", "task"]),
  key: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  environmentId: EnvironmentId,
  machineLabel: Schema.NullOr(Schema.String.check(Schema.isMaxLength(120))),
  threadId: Schema.NullOr(ThreadId),
  subagentId: Schema.NullOr(Schema.String.check(Schema.isMaxLength(120))),
  title: Schema.String.check(Schema.isMaxLength(200)),
  projectTitle: Schema.NullOr(Schema.String.check(Schema.isMaxLength(120))),
  model: Schema.NullOr(Schema.String.check(Schema.isMaxLength(120))),
  group: BotSyncedAgentGroup,
  status: Schema.String.check(Schema.isMaxLength(40)),
  pullRequest: Schema.NullOr(BotSyncedPullRequest),
  activityAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  settledAt: Schema.NullOr(IsoDateTime),
});
export type BotSyncedCodingAgent = typeof BotSyncedCodingAgent.Type;

/** Metadata for one token-usage item (main, routine, or delegation) on its origin machine. */
export const BotSyncedTokenItemMeta = Schema.Struct({
  key: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  source: BotTokenUsageSource,
  title: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200))),
  threadId: Schema.NullOr(ThreadId),
  status: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(40))),
  model: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
  lastActivityAt: Schema.NullOr(IsoDateTime),
});
export type BotSyncedTokenItemMeta = typeof BotSyncedTokenItemMeta.Type;

/** Finished-turn token summary rolled up per UTC hour and item key on its origin machine. */
export const BotSyncedTokenBucket = Schema.Struct({
  hourStart: IsoDateTime,
  itemKey: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  source: BotTokenUsageSource,
  runs: NonNegativeInt,
  totals: UsageTokenTotals,
  cacheWriteReported: Schema.Boolean,
  costUsd: Schema.NullOr(Schema.Number),
  unpricedTurns: NonNegativeInt,
  unmeasuredTurns: NonNegativeInt,
  otherTokens: Schema.NullOr(
    Schema.Struct({ inputTokens: NonNegativeInt, outputTokens: NonNegativeInt }),
  ),
});
export type BotSyncedTokenBucket = typeof BotSyncedTokenBucket.Type;

/** Lightweight coding-session and finished-turn token metadata snapshot for one bot host. */
export const BotPeerWorkSnapshot = Schema.Struct({
  version: Schema.Literal(1),
  sourceEnvironmentId: EnvironmentId,
  sourceMachineLabel: Schema.NullOr(Schema.String.check(Schema.isMaxLength(120))),
  capturedAt: IsoDateTime,
  /** Content digest excluding `capturedAt`, used in `compare` so unchanged snapshots send 0 bytes. */
  contentHash: BotDigest,
  agents: Schema.Array(BotSyncedCodingAgent),
  tokenItems: Schema.Array(BotSyncedTokenItemMeta),
  tokenBuckets: Schema.Array(BotSyncedTokenBucket),
  pricing: UsagePricingStatus,
});
export type BotPeerWorkSnapshot = typeof BotPeerWorkSnapshot.Type;

export const BotSyncPeerWorkResponse = Schema.Struct({
  snapshots: Schema.Array(BotPeerWorkSnapshot),
});
export type BotSyncPeerWorkResponse = typeof BotSyncPeerWorkResponse.Type;

const botAddresses = { from: EnvironmentId, to: EnvironmentId };

/** What the standby keeps from the machine that runs the bot, for the case that it takes over. */
const botTakeover = {
  /** What was said since the last sync, also in the turn that still runs. */
  unsent: Schema.optionalKey(Schema.Array(BotMessage)),
  modelSelection: Schema.optionalKey(ModelSelection),
};

/**
 * The keys of automatic turns, of summaries, and of messages that were taken back. A peer from
 * before this list sends none, and it gets no automatic turn and no summary, because it would show
 * them as the user's words.
 */
const alsoKnown = Schema.optionalKey(Schema.Array(BotDigest));

export const BotSyncRequest = Schema.Union([
  Schema.Struct({
    ...botAddresses,
    type: Schema.Literal("heartbeat"),
    folderId: BotDigest,
    ha: BotHaSummary,
    sentAt: IsoDateTime,
    pendingRuns: Schema.optionalKey(Schema.Array(BotPendingRun)),
    takenRuns: Schema.optionalKey(Schema.Array(BotTakenRun)),
    ...botTakeover,
  }),
  Schema.Struct({
    ...botAddresses,
    type: Schema.Literal("handover"),
    folderId: BotDigest,
    nextEpoch: NonNegativeInt,
  }),
  Schema.Struct({
    ...botAddresses,
    type: Schema.Literal("pair-setup"),
    preferredPrimaryId: EnvironmentId,
    gitAutoPush: Schema.Boolean,
    gitPushIntervalSeconds: Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 86_400 })),
    pairNonce: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  }),
  Schema.Struct({
    ...botAddresses,
    type: Schema.Literal("pair-back"),
    pairNonce: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  }),
  Schema.Struct({
    ...botAddresses,
    type: Schema.Literal("pair-remove"),
  }),
  Schema.Struct({
    ...botAddresses,
    type: Schema.Literal("ignore-question"),
    questionId: BotQuestionId,
  }),
  Schema.Struct({
    ...botAddresses,
    type: Schema.Literal("close-todos"),
    todoIds: Schema.Array(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    ...botAddresses,
    type: Schema.Literal("review"),
    folderId: BotDigest,
    key: BotDigest,
    round: Schema.Literals([1, 2, 3]),
    proposal: Schema.NullOr(BotProposal),
  }),
  Schema.Struct({
    ...botAddresses,
    type: Schema.Literal("compare"),
    fromFolderId: Schema.optionalKey(BotDigest),
    known: Schema.Array(BotDigest),
    alsoKnown,
    files: Schema.Array(BotDocument),
    /** Recently changed reactions. Peers from before reactions ignore them. */
    reactions: Schema.optionalKey(Schema.Array(BotSyncedMessageReactions)),
    sqliteHash: Schema.optionalKey(Schema.NullOr(BotDigest)),
    scheduledTasks: Schema.optionalKey(Schema.Array(BotScheduledTaskSyncEntry)),
    workSnapshotHash: Schema.optionalKey(Schema.NullOr(BotDigest)),
    ha: Schema.optionalKey(BotHaSummary),
  }),
  Schema.Struct({
    ...botAddresses,
    type: Schema.Literal("apply"),
    folderId: BotDigest,
    fromFolderId: Schema.optionalKey(BotDigest),
    messages: Schema.Array(BotMessage),
    changes: Schema.Array(BotChange),
    sqlite: Schema.optionalKey(Schema.NullOr(BotSqliteSnapshot)),
    sqliteExpectedHash: Schema.optionalKey(Schema.NullOr(BotDigest)),
    scheduledTasks: Schema.optionalKey(Schema.Array(BotScheduledTaskSyncEntry)),
    workSnapshot: Schema.optionalKey(Schema.NullOr(BotPeerWorkSnapshot)),
    ha: Schema.optionalKey(BotHaSummary),
  }),
]);
export type BotSyncRequest = typeof BotSyncRequest.Type;

export const BotSyncResult = Schema.Struct({
  branch: Schema.optionalKey(BotBranch),
  counter: Schema.optionalKey(BotProposal),
  ...botAddresses,
  folderId: BotDigest,
  blocked: Schema.Array(BotDigest),
  known: Schema.Array(BotDigest),
  alsoKnown,
  messages: Schema.Array(BotMessage),
  files: Schema.Array(BotDocument),
  reactions: Schema.optionalKey(Schema.Array(BotSyncedMessageReactions)),
  sqlite: Schema.optionalKey(Schema.NullOr(BotSqliteSnapshot)),
  scheduledTasks: Schema.optionalKey(Schema.Array(BotScheduledTaskSyncEntry)),
  pendingRuns: Schema.optionalKey(Schema.Array(BotPendingRun)),
  takenRuns: Schema.optionalKey(Schema.Array(BotTakenRun)),
  ...botTakeover,
  workSnapshotHash: Schema.optionalKey(Schema.NullOr(BotDigest)),
  workSnapshot: Schema.optionalKey(Schema.NullOr(BotPeerWorkSnapshot)),
  ha: Schema.optionalKey(BotHaSummary),
  bidirectional: Schema.optionalKey(Schema.Boolean),
  /** Why an `ignore-question` request left the question as it was. */
  ignoreFailure: Schema.optionalKey(BotIgnoreQuestionFailure),
  /** What a `close-todos` request closed. */
  closedTodoIds: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Why a `close-todos` request closed nothing. */
  closeFailure: Schema.optionalKey(BotCloseTodosFailure),
});
export type BotSyncResult = typeof BotSyncResult.Type;

const BotSyncSkippedFile = Schema.Struct({
  path: Schema.String,
  reason: Schema.Literals(["secret", "too-large", "invalid-text", "unsafe-file", "executable"]),
});
export type BotSyncSkippedFile = typeof BotSyncSkippedFile.Type;

/** The bot runs on another model here, because this machine does not have the one it should run on. */
export const BotModelSubstitution = Schema.Struct({
  wanted: ModelSelection,
  used: ModelSelection,
});
export type BotModelSubstitution = typeof BotModelSubstitution.Type;

export const BotSyncStatus = Schema.Struct({
  enabled: Schema.Boolean,
  environmentId: EnvironmentId,
  peerEnvironmentId: Schema.NullOr(EnvironmentId),
  peerLabel: Schema.NullOr(Schema.String),
  role: Schema.NullOr(BotFailoverRole),
  primaryEnvironmentId: Schema.NullOr(EnvironmentId),
  preferredPrimaryId: Schema.NullOr(EnvironmentId),
  epoch: NonNegativeInt,
  gitAutoPush: Schema.Boolean,
  peerConnection: BotSyncPeerConnectionState,
  lastHeartbeatAt: Schema.NullOr(IsoDateTime),
  lastSyncAt: Schema.NullOr(IsoDateTime),
  lastSyncError: Schema.NullOr(Schema.String),
  skippedFiles: Schema.optionalKey(Schema.Array(BotSyncSkippedFile)),
  lastGitPushAt: Schema.NullOr(IsoDateTime),
  lastGitPushError: Schema.NullOr(Schema.String),
  gitAheadCount: Schema.NullOr(NonNegativeInt),
  diverged: Schema.Boolean,
  pendingRunCount: NonNegativeInt,
  scheduledTaskCount: NonNegativeInt,
  modelSubstitution: Schema.optionalKey(BotModelSubstitution),
  stale: Schema.Boolean,
  serverTime: IsoDateTime,
});
export type BotSyncStatus = typeof BotSyncStatus.Type;

export const BotSyncCandidate = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  access: AuthMcpClientAccess,
  status: PeerLinkStatus,
  eligible: Schema.Boolean,
  ineligibleReason: Schema.NullOr(Schema.String),
});
export type BotSyncCandidate = typeof BotSyncCandidate.Type;

export const BotSyncCandidatesResult = Schema.Struct({
  candidates: Schema.Array(BotSyncCandidate),
});
export type BotSyncCandidatesResult = typeof BotSyncCandidatesResult.Type;

export const BotSyncPairInput = Schema.Struct({
  peerEnvironmentId: EnvironmentId,
  preferredPrimaryId: Schema.optionalKey(EnvironmentId),
  gitAutoPush: Schema.optionalKey(Schema.Boolean),
});
export type BotSyncPairInput = typeof BotSyncPairInput.Type;

export const BotSyncFailoverInput = Schema.Struct({
  action: Schema.Literals(["promote-local", "handover-to-peer"]),
  force: Schema.optionalKey(Schema.Boolean),
});
export type BotSyncFailoverInput = typeof BotSyncFailoverInput.Type;

export const BotCloseTodosInput = Schema.Struct({
  todoIds: Schema.Array(TrimmedNonEmptyString),
});
export type BotCloseTodosInput = typeof BotCloseTodosInput.Type;

export const BotCloseTodosResult = Schema.Struct({
  closedIds: Schema.Array(Schema.String),
});
export type BotCloseTodosResult = typeof BotCloseTodosResult.Type;

export class BotCloseTodosError extends Schema.TaggedError<BotCloseTodosError>()(
  "BotCloseTodosError",
  { reason: BotCloseTodosFailure, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    switch (this.reason) {
      case "bot_folder_unavailable":
        return "Bot folder is unavailable.";
      case "todo_store_missing":
        return "Bot to-do list was not found.";
      case "todo_store_invalid":
        return "Bot to-do list could not be read.";
      case "write_failed":
        return "Failed to update the bot to-do list.";
      case "running_machine_unreachable":
        return "The machine that runs the bot did not take the change.";
      case "running_machine_unknown":
        return "It is not known yet which machine runs the bot.";
    }
  }
}

export const BotIgnoreQuestionInput = Schema.Struct({ questionId: BotQuestionId });
export type BotIgnoreQuestionInput = typeof BotIgnoreQuestionInput.Type;

export class BotIgnoreQuestionError extends Schema.TaggedError<BotIgnoreQuestionError>()(
  "BotIgnoreQuestionError",
  { reason: BotIgnoreQuestionFailure, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    switch (this.reason) {
      case "already_closed":
        return "The question was already answered or closed.";
      case "bot_folder_unavailable":
        return "Bot folder is unavailable.";
      case "question_list_unreadable":
        return "The bot's question list could not be read.";
      case "write_failed":
        return "Failed to update the bot's question list.";
      case "running_machine_unreachable":
        return "The machine that runs the bot did not take the change.";
      case "running_machine_unknown":
        return "It is not known yet which machine runs the bot.";
    }
  }
}

/** The bot's question or to-do list changed on the server outside a turn of the bot there. */
export const BotQuestionsChange = Schema.Struct({
  /** A new number for each change, also after a restart of the server. */
  revision: NonNegativeInt,
});
export type BotQuestionsChange = typeof BotQuestionsChange.Type;

export const BotSetMessageReactionInput = Schema.Struct({
  threadId: ThreadId,
  /** The bot's message as the feed shows it: its settled text, or the `send_message` call. */
  itemId: TurnItemId,
  emoji: BotMessageReactionEmoji,
  /** True takes the user's reaction off again. */
  removed: Schema.optionalKey(Schema.Boolean),
});
export type BotSetMessageReactionInput = typeof BotSetMessageReactionInput.Type;

export class BotMessageReactionError extends Schema.TaggedError<BotMessageReactionError>()(
  "BotMessageReactionError",
  {
    reason: Schema.Literals([
      "not_bot_conversation",
      "invalid_emoji",
      "message_unavailable",
      "too_many_reactions",
      "write_failed",
    ]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not_bot_conversation":
        return "Only messages of the bot conversation take reactions.";
      case "invalid_emoji":
        return "A reaction is one emoji.";
      case "message_unavailable":
        return "This message cannot take a reaction.";
      case "too_many_reactions":
        return "This message has too many reactions.";
      case "write_failed":
        return "Failed to save the reaction.";
    }
  }
}
