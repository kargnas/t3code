import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type { ReconcileMode } from "./botDocuments.ts";
import {
  BotFailoverRole,
  BotMessage,
  BotModelSubstitution,
  BotPendingRun,
  BotTakenRun,
  type BotHaSummary,
  type BotSyncStatus,
} from "@t3tools/contracts/botSync";
import { EnvironmentId, IsoDateTime, NonNegativeInt } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";

export const HEARTBEAT_INTERVAL_SECONDS = 15;
export const DEFAULT_GIT_PUSH_INTERVAL_SECONDS = 300;
export const PEER_SILENT_AFTER_MS = 60_000;
const SYNC_STALE_AFTER_MS = 120_000;
const MAX_TAKEN_RUNS = 200;

export const BotHaState = Schema.Struct({
  version: Schema.Literal(1),
  peerEnvironmentId: EnvironmentId,
  preferredPrimaryId: Schema.NullOr(EnvironmentId),
  role: Schema.NullOr(BotFailoverRole),
  primaryEnvironmentId: Schema.NullOr(EnvironmentId),
  epoch: NonNegativeInt,
  lastPeerContactAt: Schema.NullOr(IsoDateTime),
  lastSyncAt: Schema.NullOr(IsoDateTime),
  lastSyncError: Schema.NullOr(Schema.String),
  lastGitPushAt: Schema.NullOr(IsoDateTime),
  lastGitPushError: Schema.NullOr(Schema.String),
  gitAheadCount: Schema.NullOr(NonNegativeInt),
  diverged: Schema.Boolean,
  /** What waits in the peer's queue: this machine sends it on when it leads. */
  pendingRuns: Schema.Array(BotPendingRun),
  takenRuns: Schema.Array(BotTakenRun).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** What was said on the machine that leads since the last sync. This one adds it when it takes over. */
  unsent: Schema.Array(BotMessage).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** The model of the bot on the machine that leads, for this one to go on with when it takes over. */
  leaderModel: Schema.optionalKey(ModelSelection),
  /** Set while the bot runs here on another model than the one it should run on. */
  modelSubstitution: Schema.optionalKey(BotModelSubstitution),
});
export type BotHaState = typeof BotHaState.Type;

const decodeHaState = Schema.decodeUnknownEffect(Schema.fromJsonString(BotHaState));
const encodeHaState = Schema.encodeEffect(Schema.fromJsonString(BotHaState));

export function initialHaState(input: {
  readonly localId: EnvironmentId;
  readonly peerId: EnvironmentId;
  readonly preferredPrimaryId: EnvironmentId | null;
  readonly nowIso: string;
}): BotHaState {
  if (input.preferredPrimaryId === null) {
    return {
      version: 1,
      peerEnvironmentId: input.peerId,
      preferredPrimaryId: null,
      role: null,
      primaryEnvironmentId: null,
      epoch: 0,
      lastPeerContactAt: input.nowIso,
      lastSyncAt: null,
      lastSyncError: null,
      lastGitPushAt: null,
      lastGitPushError: null,
      gitAheadCount: null,
      diverged: false,
      pendingRuns: [],
      takenRuns: [],
      unsent: [],
    };
  }
  const isPrimary = input.preferredPrimaryId === input.localId;
  return {
    version: 1,
    peerEnvironmentId: input.peerId,
    preferredPrimaryId: input.preferredPrimaryId,
    role: isPrimary ? "primary" : "standby",
    primaryEnvironmentId: isPrimary ? input.localId : input.peerId,
    epoch: 1,
    lastPeerContactAt: input.nowIso,
    lastSyncAt: null,
    lastSyncError: null,
    lastGitPushAt: null,
    lastGitPushError: null,
    gitAheadCount: null,
    // Neither machine knows yet what the other one has.
    diverged: true,
    pendingRuns: [],
    takenRuns: [],
    unsent: [],
  };
}

export const loadHaState = Effect.fn("BotFailover.loadState")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, "bot-ha-state.json");
  if (!(yield* fs.exists(filePath))) return null;
  const raw = yield* fs.readFileString(filePath);
  return yield* decodeHaState(raw).pipe(Effect.orElseSucceed(() => null));
});

export const saveHaState = Effect.fn("BotFailover.saveState")(function* (
  stateDir: string,
  state: BotHaState,
) {
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, "bot-ha-state.json");
  const contents = yield* encodeHaState({
    ...state,
    takenRuns: state.takenRuns.slice(-MAX_TAKEN_RUNS),
  });
  yield* writeFileStringAtomically({ filePath, contents });
});

export const removeHaState = Effect.fn("BotFailover.removeState")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, "bot-ha-state.json");
  if (yield* fs.exists(filePath)) {
    yield* fs.remove(filePath).pipe(Effect.ignore);
  }
});

/** Who runs the bot, as one of the two machines knows it. */
type Claim = Pick<BotHaState, "epoch" | "primaryEnvironmentId">;

export function sameClaim(left: Claim, right: Claim): boolean {
  return left.epoch === right.epoch && left.primaryEnvironmentId === right.primaryEnvironmentId;
}

export function withClaim(
  state: BotHaState,
  localId: EnvironmentId,
  claim: Claim & Pick<BotHaState, "diverged">,
): BotHaState {
  return {
    ...state,
    epoch: claim.epoch,
    primaryEnvironmentId: claim.primaryEnvironmentId,
    role: claim.primaryEnvironmentId === localId ? "primary" : "standby",
    diverged: claim.diverged,
  };
}

/**
 * The state once the peer told its claim. The newer claim holds; of two different ones at the same
 * epoch, the one for the preferred machine does.
 */
export function afterHearing(
  state: BotHaState,
  localId: EnvironmentId,
  heard: Pick<BotHaSummary, "epoch" | "primaryEnvironmentId" | "diverged">,
): BotHaState {
  if (state.role === null) return state;
  if (sameClaim(state, heard)) {
    return { ...state, diverged: state.diverged && heard.diverged === true };
  }
  const holds =
    heard.epoch === state.epoch
      ? heard.primaryEnvironmentId === state.preferredPrimaryId
      : heard.epoch > state.epoch;
  if (!holds) return state;
  const lostLead = state.role === "primary" && heard.primaryEnvironmentId !== localId;
  return withClaim(state, localId, { ...heard, diverged: lostLead || heard.diverged !== false });
}

/** Primary overwrites passive standby cleanly; legacy or split-brain recovery uses three-way merge. */
export function reconcileModeForHa(role: BotFailoverRole | null, diverged: boolean): ReconcileMode {
  if (diverged || role === null) return "three-way";
  return role === "primary" ? "prefer-local" : "prefer-remote";
}

export function toHaSummary(state: BotHaState, botBusy: boolean): BotHaSummary | undefined {
  if (
    state.role === null ||
    state.primaryEnvironmentId === null ||
    state.preferredPrimaryId === null
  ) {
    return undefined;
  }
  return {
    epoch: state.epoch,
    role: state.role,
    primaryEnvironmentId: state.primaryEnvironmentId,
    preferredPrimaryId: state.preferredPrimaryId,
    botBusy,
    diverged: state.diverged,
  };
}

export function buildBotSyncStatus(input: {
  readonly environmentId: EnvironmentId;
  readonly enabled: boolean;
  readonly peerLabel: string | null;
  readonly state: BotHaState | null;
  readonly gitAutoPush: boolean;
  readonly scheduledTaskCount: number;
  readonly skippedFiles?: BotSyncStatus["skippedFiles"];
  readonly nowMs: number;
  readonly nowIso: string;
}): BotSyncStatus {
  const { state } = input;
  if (!input.enabled || state === null) {
    return {
      enabled: false,
      environmentId: input.environmentId,
      peerEnvironmentId: null,
      peerLabel: null,
      role: null,
      primaryEnvironmentId: null,
      preferredPrimaryId: null,
      epoch: 0,
      gitAutoPush: input.gitAutoPush,
      peerConnection: "unknown",
      lastHeartbeatAt: null,
      lastSyncAt: null,
      lastSyncError: null,
      lastGitPushAt: null,
      lastGitPushError: null,
      gitAheadCount: null,
      diverged: false,
      pendingRunCount: 0,
      scheduledTaskCount: input.scheduledTaskCount,
      stale: false,
      serverTime: input.nowIso,
    };
  }

  const lastContactMs = state.lastPeerContactAt ? Date.parse(state.lastPeerContactAt) : NaN;
  const peerConnection =
    Number.isFinite(lastContactMs) && input.nowMs - lastContactMs <= PEER_SILENT_AFTER_MS
      ? "connected"
      : state.lastPeerContactAt === null
        ? "unknown"
        : "unreachable";

  const lastSyncMs = state.lastSyncAt ? Date.parse(state.lastSyncAt) : NaN;
  const stale = !Number.isFinite(lastSyncMs) || input.nowMs - lastSyncMs > SYNC_STALE_AFTER_MS;

  return {
    enabled: true,
    environmentId: input.environmentId,
    peerEnvironmentId: state.peerEnvironmentId,
    peerLabel: input.peerLabel,
    role: state.role,
    primaryEnvironmentId: state.primaryEnvironmentId,
    preferredPrimaryId: state.preferredPrimaryId,
    epoch: state.epoch,
    gitAutoPush: input.gitAutoPush,
    peerConnection,
    lastHeartbeatAt: state.lastPeerContactAt,
    lastSyncAt: state.lastSyncAt,
    lastSyncError: state.lastSyncError,
    ...(input.skippedFiles?.length ? { skippedFiles: input.skippedFiles } : {}),
    lastGitPushAt: state.lastGitPushAt,
    lastGitPushError: state.lastGitPushError,
    gitAheadCount: state.gitAheadCount,
    // A new pair has not worked apart. It only waits for its first sync.
    diverged: state.diverged && state.lastSyncAt !== null,
    pendingRunCount: state.pendingRuns.length,
    scheduledTaskCount: input.scheduledTaskCount,
    ...(state.modelSubstitution === undefined || state.role !== "primary"
      ? {}
      : { modelSubstitution: state.modelSubstitution }),
    stale,
    serverTime: input.nowIso,
  };
}
