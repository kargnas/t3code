import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type { ReconcileMode } from "./botDocuments.ts";
import {
  BotDigest,
  BotFailoverRole,
  BotPendingRun,
  type BotHaSummary,
  type BotSyncStatus,
} from "@t3tools/contracts/botSync";
import { EnvironmentId, IsoDateTime, NonNegativeInt } from "@t3tools/contracts/baseSchemas";

export const HEARTBEAT_INTERVAL_SECONDS = 15;
export const DEFAULT_GIT_PUSH_INTERVAL_SECONDS = 300;
const PEER_SILENT_AFTER_MS = 60_000;
const SYNC_STALE_AFTER_MS = 120_000;
const MAX_DISPATCHED_KEYS = 200;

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
  pendingRuns: Schema.Array(BotPendingRun),
  dispatchedFailoverRunKeys: Schema.Array(BotDigest),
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
      dispatchedFailoverRunKeys: [],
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
    diverged: false,
    pendingRuns: [],
    dispatchedFailoverRunKeys: [],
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
  const bounded: BotHaState =
    state.dispatchedFailoverRunKeys.length > MAX_DISPATCHED_KEYS
      ? {
          ...state,
          dispatchedFailoverRunKeys: state.dispatchedFailoverRunKeys.slice(-MAX_DISPATCHED_KEYS),
        }
      : state;
  const contents = yield* encodeHaState(bounded);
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

export interface LeadershipDecision {
  readonly winner: "local" | "remote";
  readonly epoch: number;
  readonly primaryEnvironmentId: EnvironmentId;
  readonly diverged: boolean;
}

/**
 * Total-order leadership resolution between two paired nodes:
 * 1. Higher monotonic epoch always wins.
 * 2. On equal epoch, the preferred primary wins (or lexicographically smaller environmentId).
 * Sets `diverged: true` whenever both sides believed they were primary (split-brain recovery).
 */
export function decideLeadership(
  local: {
    readonly id: EnvironmentId;
    readonly epoch: number;
    readonly role: BotFailoverRole;
    readonly preferredPrimaryId: EnvironmentId;
  },
  remote: {
    readonly id: EnvironmentId;
    readonly epoch: number;
    readonly role: BotFailoverRole;
    readonly preferredPrimaryId: EnvironmentId;
  },
): LeadershipDecision {
  const diverged = local.role === "primary" && remote.role === "primary";
  if (remote.epoch > local.epoch) {
    const primaryEnvironmentId = remote.role === "primary" ? remote.id : local.id;
    return {
      winner: primaryEnvironmentId === local.id ? "local" : "remote",
      epoch: remote.epoch,
      primaryEnvironmentId,
      diverged,
    };
  }
  if (local.epoch > remote.epoch) {
    const primaryEnvironmentId = local.role === "primary" ? local.id : remote.id;
    return {
      winner: primaryEnvironmentId === local.id ? "local" : "remote",
      epoch: local.epoch,
      primaryEnvironmentId,
      diverged,
    };
  }
  // Equal epoch: if exactly one side already holds primary role, keep it; otherwise tie-break.
  if (local.role === "primary" && remote.role === "standby") {
    return { winner: "local", epoch: local.epoch, primaryEnvironmentId: local.id, diverged: false };
  }
  if (remote.role === "primary" && local.role === "standby") {
    return {
      winner: "remote",
      epoch: remote.epoch,
      primaryEnvironmentId: remote.id,
      diverged: false,
    };
  }
  const preferred = local.preferredPrimaryId;
  const localWins =
    preferred === local.id
      ? true
      : preferred === remote.id
        ? false
        : local.id.localeCompare(remote.id) <= 0;
  return {
    winner: localWins ? "local" : "remote",
    epoch: local.epoch,
    primaryEnvironmentId: localWins ? local.id : remote.id,
    diverged,
  };
}

/** Primary overwrites passive standby cleanly; legacy or split-brain recovery uses three-way merge. */
export function reconcileModeForHa(role: BotFailoverRole | null, diverged: boolean): ReconcileMode {
  if (diverged || role === null) return "three-way";
  return role === "primary" ? "prefer-local" : "prefer-remote";
}

export function toHaSummary(
  state: BotHaState,
  botBusy: boolean,
  accepted?: boolean,
): BotHaSummary | undefined {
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
    ...(accepted === undefined ? {} : { accepted }),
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
    diverged: state.diverged,
    pendingRunCount: state.pendingRuns.length,
    scheduledTaskCount: input.scheduledTaskCount,
    stale,
    serverTime: input.nowIso,
  };
}
