import * as DateTime from "effect/DateTime";
import { copySorted } from "@t3tools/shared/Array";
import { mSource, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

import { scopeProjectRef, scopeThreadRef } from "../environment/index.ts";
import type { PairedBotWorkSources } from "./bot.ts";
import {
  botTaskAgent,
  botThreadAgent,
  isBotLaunchedThread,
  isBotRemoteDelegatedThread,
  selectOfflineSyncedAgents,
  type BotAgentGroup,
  type BotQuestion,
  type BotQuestionGroups,
} from "./botWork.ts";
import { threadKey } from "./entities.ts";
import { resolveThreadWorkingStartedAt, type EnvironmentThreadShell } from "./models.ts";
import { isActiveSubagentStatus, isTerminalSubagentStatus } from "./subagentRuntime.ts";
import { selectLatestSubagentsByChildThread } from "./threadRelationships.ts";
import { resolveActiveThreadRun } from "./threadWorkflows.ts";
import {
  deriveThreadSubagentsOverview,
  isGoneChildSubagent,
  isPreferredRemoteSubagent,
  type ThreadSubagentOverviewRow,
} from "./threadSubagents.ts";
import { subagentRequest } from "./threads.ts";
import type { BotSyncedCodingAgent } from "@t3tools/contracts/botSync";
import type { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";

export type BotWorkAgent =
  | {
      readonly kind: "thread";
      readonly key: string;
      readonly group: BotAgentGroup;
      readonly at: number;
      readonly settledAt: number | null;
      readonly settledAtIso: string | null;
      readonly projectRef: ScopedProjectRef;
      readonly shell: EnvironmentThreadShell;
    }
  | {
      readonly kind: "task";
      readonly key: string;
      readonly group: BotAgentGroup;
      readonly at: number;
      readonly settledAt: number | null;
      readonly settledAtIso: string | null;
      readonly projectRef: ScopedProjectRef | null;
      readonly workingStartedAt: string | null;
      readonly remoteTitle: string | null;
      readonly sourceBotRef: ScopedThreadRef;
      readonly row: ThreadSubagentOverviewRow;
    }
  | {
      readonly kind: "synced";
      readonly key: string;
      readonly group: BotAgentGroup;
      readonly at: number;
      readonly settledAt: number | null;
      readonly settledAtIso: string | null;
      readonly machineLabel: string | null;
      readonly capturedAt: string;
      readonly agent: BotSyncedCodingAgent;
    };

export interface BotWorkTaskLookup {
  readonly row: ThreadSubagentOverviewRow;
  readonly botRef: ScopedThreadRef;
}

export interface DerivedBotWorkAgents {
  readonly agents: ReadonlyArray<BotWorkAgent>;
  readonly threadsById: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly tasksById: ReadonlyMap<string, BotWorkTaskLookup>;
}

const parsedTimeOf = (value: string | null | undefined): number | null => {
  if (value == null) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
};

const timeOf = (value: string | null | undefined) => parsedTimeOf(value) ?? 0;

const isoOf = (value: DateTime.Utc | null) => (value === null ? null : DateTime.formatIso(value));

/**
 * Derives the unified Coding tab agent list (local tasks, peer delegations, bot-launched and
 * remote-delegated threads, and offline synced peer snapshots), newest first, along with id lookups.
 */
export function deriveBotWorkAgents(input: {
  readonly botRef: ScopedThreadRef;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly projection: Pick<OrchestrationV2ThreadProjection, "runs" | "subagents"> | null;
  readonly subagentShells: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly reopenedRemoteTasks: ReadonlySet<NodeId>;
  readonly excludedChildIds?: ReadonlySet<ThreadId> | null;
  readonly pairedWork: PairedBotWorkSources;
  readonly resolve?: M | undefined;
}): DerivedBotWorkAgents {
  const { botRef, shells, pairedWork } = input;
  const { peers, botGroupIds, peerDelegations, connectedEnvironmentIds, peerWorkSnapshots } =
    pairedWork;
  const pairedBotKeys = new Set(peers.map((peer) => threadKey(peer)));
  const snapshotSources = new Set(
    peerWorkSnapshots.map((snapshot) => snapshot.sourceEnvironmentId),
  );

  const threadsById = new Map<string, EnvironmentThreadShell>();
  const shellsByScopedKey = new Map<string, EnvironmentThreadShell>();
  for (const shell of shells) {
    if (!threadsById.has(shell.id)) threadsById.set(shell.id, shell);
    shellsByScopedKey.set(
      threadKey({ environmentId: shell.environmentId, threadId: shell.id }),
      shell,
    );
  }

  const agents: BotWorkAgent[] = [];
  const tasksById = new Map<string, BotWorkTaskLookup>();
  const coveredThreadKeys = new Set<string>();
  const liveThreadKeys = new Set<string>();
  const liveSubagentIds = new Set<string>();

  const addTaskRows = (
    sourceBotRef: ScopedThreadRef,
    rows: ReadonlyArray<ThreadSubagentOverviewRow>,
  ) => {
    for (const row of rows) {
      if (row.depth !== 0) continue;
      if (row.subagent !== null) {
        liveSubagentIds.add(row.subagent.id);
        if (!tasksById.has(row.subagent.id)) {
          tasksById.set(row.subagent.id, { row, botRef: sourceBotRef });
        }
      }
      if (row.childThreadId !== null) {
        if (!tasksById.has(row.childThreadId)) {
          tasksById.set(row.childThreadId, { row, botRef: sourceBotRef });
        }
        const localKey = threadKey({
          environmentId: sourceBotRef.environmentId,
          threadId: row.childThreadId,
        });
        coveredThreadKeys.add(localKey);
        liveThreadKeys.add(localKey);
      }
      const remote = row.subagent?.remoteChild;
      if (remote !== undefined) {
        const remoteKey = threadKey(remote);
        coveredThreadKeys.add(remoteKey);
        liveThreadKeys.add(remoteKey);
      }
      const remoteShell =
        remote === undefined ? undefined : shellsByScopedKey.get(threadKey(remote));
      const localChildShell =
        row.childThreadId === null
          ? undefined
          : shellsByScopedKey.get(
              threadKey({ environmentId: sourceBotRef.environmentId, threadId: row.childThreadId }),
            );
      const taskShell = row.childShell ?? remoteShell?.source ?? null;
      const asks = row.childShell !== null && subagentRequest(row.childShell) !== null;
      const taskAgent = botTaskAgent({
        active: row.active,
        asksUser: asks,
        settledOverride: taskShell?.settledOverride,
        settledAt: isoOf(taskShell?.settledAt ?? null),
      });
      const workingStartedAt = row.active
        ? (isoOf(row.startedAt) ??
          (remoteShell ? resolveThreadWorkingStartedAt(remoteShell) : null) ??
          isoOf(row.updatedAt))
        : null;
      const projectRef =
        remoteShell !== undefined
          ? scopeProjectRef(remoteShell.environmentId, remoteShell.projectId)
          : localChildShell !== undefined
            ? scopeProjectRef(localChildShell.environmentId, localChildShell.projectId)
            : row.childShell !== null
              ? scopeProjectRef(sourceBotRef.environmentId, row.childShell.projectId)
              : null;
      agents.push({
        kind: "task",
        key: `task:${sourceBotRef.environmentId}:${row.key}`,
        group: taskAgent.group,
        at: timeOf(
          taskAgent.group === "settled"
            ? (taskAgent.settledAt ?? isoOf(row.completedAt ?? row.updatedAt))
            : row.active
              ? workingStartedAt
              : isoOf(row.completedAt ?? row.updatedAt),
        ),
        settledAt: parsedTimeOf(taskAgent.settledAt),
        settledAtIso: taskAgent.settledAt,
        projectRef,
        workingStartedAt,
        remoteTitle: remoteShell?.title ?? null,
        sourceBotRef,
        row,
      });
    }
  };

  const currentOverview = deriveThreadSubagentsOverview({
    currentThreadId: botRef.threadId,
    projection: input.projection,
    shells: input.subagentShells,
    reopenedRemoteTaskIds: input.reopenedRemoteTasks,
    ...(input.excludedChildIds === undefined ? {} : { excludedChildIds: input.excludedChildIds }),
    ...(input.resolve === undefined ? {} : { resolve: input.resolve }),
  });
  addTaskRows(botRef, currentOverview.rows);

  for (const { peer, shells: peerShells } of peerDelegations) {
    if (peerShells.length === 0) continue;
    if (
      !connectedEnvironmentIds.has(peer.environmentId) &&
      snapshotSources.has(peer.environmentId)
    ) {
      continue;
    }
    const peerOverview = deriveThreadSubagentsOverview({
      currentThreadId: peer.threadId,
      projection: null,
      shells: peerShells,
      ...(input.resolve === undefined ? {} : { resolve: input.resolve }),
    });
    addTaskRows(scopeThreadRef(peer.environmentId, peer.threadId), peerOverview.rows);
  }

  for (const shell of shells) {
    const scopedKey = threadKey({ environmentId: shell.environmentId, threadId: shell.id });
    if (coveredThreadKeys.has(scopedKey)) continue;
    if (
      shell.connectionPhase !== "connected" &&
      !connectedEnvironmentIds.has(shell.environmentId) &&
      snapshotSources.has(shell.environmentId)
    ) {
      continue;
    }
    const isLaunched = isBotLaunchedThread(
      shell.source,
      shell.environmentId,
      pairedBotKeys,
      botGroupIds,
    );
    const isRemoteDelegated =
      !isLaunched && isBotRemoteDelegatedThread(shell.source, pairedBotKeys);
    if (!isLaunched && !isRemoteDelegated) continue;
    liveThreadKeys.add(scopedKey);
    const { group } = botThreadAgent(shell);
    const settledAtIso = group === "settled" ? shell.settledAt : null;
    agents.push({
      kind: "thread",
      key: `thread:${shell.environmentId}:${shell.id}`,
      group,
      at: timeOf(
        group === "running"
          ? (resolveThreadWorkingStartedAt(shell) ?? shell.updatedAt)
          : group === "settled"
            ? (shell.settledAt ?? shell.latestRun?.completedAt ?? shell.updatedAt)
            : (shell.latestRun?.completedAt ?? shell.updatedAt),
      ),
      settledAt: parsedTimeOf(settledAtIso),
      settledAtIso,
      projectRef: scopeProjectRef(shell.environmentId, shell.projectId),
      shell,
    });
  }

  const offlineSynced = selectOfflineSyncedAgents({
    snapshots: peerWorkSnapshots,
    connectedEnvironmentIds,
    liveThreadKeys,
    liveSubagentIds,
  });
  for (const entry of offlineSynced) {
    const { agent } = entry;
    const settledAtIso = agent.group === "settled" ? agent.settledAt : null;
    agents.push({
      kind: "synced",
      key: `synced:${entry.sourceEnvironmentId}:${agent.key}`,
      group: agent.group,
      at: timeOf(agent.group === "settled" ? (settledAtIso ?? agent.activityAt) : agent.activityAt),
      settledAt: parsedTimeOf(settledAtIso),
      settledAtIso,
      machineLabel: agent.machineLabel ?? entry.sourceMachineLabel,
      capturedAt: entry.capturedAt,
      agent,
    });
  }

  agents.sort((left, right) => right.at - left.at);
  return { agents, threadsById, tasksById };
}

function compareQuestionId(left: BotQuestion["id"], right: BotQuestion["id"]): number {
  const leftNumber = Number(left);
  const rightNumber = Number(right);
  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber) && leftNumber !== rightNumber) {
    return leftNumber - rightNumber;
  }
  const leftKey = String(left);
  const rightKey = String(right);
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

/**
 * Orders open and closed questions chronologically for inline timeline cards, breaking same-timestamp
 * ties by question id. Uses `.sort()` on a fresh array so Hermes stays compatible.
 */
export function orderBotQuestionsForTimeline(
  groups: BotQuestionGroups,
): ReadonlyArray<BotQuestion> {
  return [...groups.pending, ...groups.closed].sort((left, right) => {
    const leftTime = Date.parse(left.askedAt);
    const rightTime = Date.parse(right.askedAt);
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
      return leftTime - rightTime;
    }
    return compareQuestionId(left.id, right.id);
  });
}

export interface ThreadTurnSubagents {
  readonly runId: OrchestrationV2ThreadProjection["runs"][number]["id"] | null;
  readonly turnActive: boolean;
  /** No later turn has run since these agents' turn. */
  readonly latestTurn: boolean;
  readonly subagents: ReadonlyArray<OrchestrationV2Subagent>;
  readonly liveCount: number;
  readonly settledCount: number;
}

export interface SubagentPillSegment {
  readonly label: string;
  readonly accessibilityLabel: string;
  /** Agents running now. The label counts finished ones when this is 0. */
  readonly liveCount: number;
}

function orderKey(subagent: OrchestrationV2Subagent): number {
  return DateTime.toEpochMillis(subagent.startedAt ?? subagent.updatedAt);
}

function deduplicateSubagentsByThread(
  subagents: ReadonlyArray<OrchestrationV2Subagent>,
): ReadonlyArray<OrchestrationV2Subagent> {
  const latestByChildThread = selectLatestSubagentsByChildThread(subagents);
  const latestByRemoteKey = new Map<string, OrchestrationV2Subagent>();
  const threadless: OrchestrationV2Subagent[] = [];
  for (const subagent of subagents) {
    if (subagent.childThreadId !== null) continue;
    if (subagent.remoteChild !== undefined) {
      const key = `${subagent.remoteChild.environmentId}:${subagent.remoteChild.threadId}`;
      const existing = latestByRemoteKey.get(key);
      if (existing === undefined || isPreferredRemoteSubagent(subagent, existing)) {
        latestByRemoteKey.set(key, subagent);
      }
      continue;
    }
    threadless.push(subagent);
  }
  return [...latestByChildThread.values(), ...latestByRemoteKey.values(), ...threadless];
}

export function deriveThreadTurnSubagents(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">,
  family?: {
    readonly shells: ReadonlyArray<OrchestrationV2ThreadShell>;
    readonly excludedChildIds?: ReadonlySet<ThreadId> | null;
  },
): ThreadTurnSubagents | null {
  const rolledBackRunIds = new Set(
    projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const excludedChildIds = family?.excludedChildIds ?? null;
  const shellIds = new Set(
    excludedChildIds === null ? [] : family?.shells.map((shell) => shell.id),
  );
  const eligible = projection.subagents.filter(
    (subagent) =>
      (subagent.runId === null || !rolledBackRunIds.has(subagent.runId)) &&
      (excludedChildIds === null || !isGoneChildSubagent(subagent, excludedChildIds, shellIds)),
  );
  const [first] = eligible;
  if (first === undefined) return null;
  const activeRun = resolveActiveThreadRun(projection);
  const latestUpdated = eligible.reduce(
    (latest, subagent) =>
      DateTime.toEpochMillis(subagent.updatedAt) > DateTime.toEpochMillis(latest.updatedAt)
        ? subagent
        : latest,
    first,
  );
  // Ordinal, not array position: a reordered queue can leave the projection's runs out of order.
  // Queued and never-started runs have not replaced anything yet.
  const latestStartedRun = projection.runs.reduce<
    OrchestrationV2ThreadProjection["runs"][number] | null
  >(
    (latest, run) =>
      run.startedAt !== null &&
      !rolledBackRunIds.has(run.id) &&
      (latest === null || run.ordinal > latest.ordinal)
        ? run
        : latest,
    null,
  );
  const latestStartedRunHasAgents =
    latestStartedRun !== null &&
    eligible.some((subagent) => subagent.runId === latestStartedRun.id);
  const runId =
    activeRun?.id ?? (latestStartedRunHasAgents ? latestStartedRun.id : latestUpdated.runId);
  const subagents = copySorted(
    deduplicateSubagentsByThread(
      eligible.filter(
        (subagent) =>
          subagent.runId === runId ||
          isActiveSubagentStatus(subagent.status) ||
          subagent.workflow !== undefined,
      ),
    ),
    (left, right) => orderKey(left) - orderKey(right) || left.id.localeCompare(right.id),
  );
  if (subagents.length === 0) return null;

  let liveCount = 0;
  let settledCount = 0;
  for (const subagent of subagents) {
    if (isActiveSubagentStatus(subagent.status)) liveCount += 1;
    else if (isTerminalSubagentStatus(subagent.status)) settledCount += 1;
  }
  return {
    runId,
    turnActive: activeRun !== null,
    latestTurn: runId === null || latestStartedRun === null || runId === latestStartedRun.id,
    subagents,
    liveCount,
    settledCount,
  };
}

export function resolveSubagentPillSegment(
  turn: ThreadTurnSubagents | null,
  resolve: M = mSource,
): SubagentPillSegment | null {
  if (turn === null) return null;
  // Finished agents stay reachable until a later turn replaces them; workflows always stay reachable.
  if (
    !turn.turnActive &&
    !turn.latestTurn &&
    turn.liveCount === 0 &&
    !turn.subagents.some((subagent) => subagent.workflow !== undefined)
  ) {
    return null;
  }
  const total = turn.subagents.length;
  if (turn.liveCount > 0) {
    return {
      label: `${turn.liveCount}/${total}`,
      accessibilityLabel: resolve(
        msg`${plural(
          { total },
          {
            one: part`${{ live: turn.liveCount }} of ${{ total }} agent working`,
            other: part`${{ live: turn.liveCount }} of ${{ total }} agents working`,
          },
        )}`,
      ),
      liveCount: turn.liveCount,
    };
  }
  return {
    label: resolve(msg`${{ count: turn.settledCount }} done`),
    accessibilityLabel: resolve(
      msg`${plural(
        { count: turn.settledCount },
        {
          one: part`${{ count: turn.settledCount }} agent done`,
          other: part`${{ count: turn.settledCount }} agents done`,
        },
      )}`,
    ),
    liveCount: 0,
  };
}
