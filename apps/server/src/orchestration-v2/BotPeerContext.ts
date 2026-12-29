import {
  isBotThreadId,
  type ContextHandoffId,
  type ProviderThreadId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ContextHandoff,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { compactedBotSession, isScheduledFreshRun } from "./contextBoundary.ts";
import { isSlashCommandMessage, quoteSlashCommands } from "./ContextHandoffDelivery.ts";
import { isBotCarryOverHandoff, textWithContextSources } from "./ContextHandoffService.ts";
import type { ProjectionStoreV2Shape } from "./ProjectionStore.ts";

const CONVERSATION_CHARS = 32_000;
/** Routines run every few minutes, so what they said must not push the user's words out. */
const AUTOMATIC_CHARS = 16_000;
const AUTOMATIC_ROW_CHARS = 1_000;
const PAGE_SIZE = 100;
const PEER_ROW_TYPES = [
  "user_message",
  "assistant_message",
  "compaction",
] as const satisfies ReadonlyArray<OrchestrationV2TurnItem["type"]>;

type PeerRow = Extract<OrchestrationV2TurnItem, { type: (typeof PEER_ROW_TYPES)[number] }>;

const isPeerRow = (item: OrchestrationV2TurnItem): item is PeerRow =>
  PEER_ROW_TYPES.some((type) => type === item.type);

interface BotRowOrigin {
  readonly kind: "handoff" | "auto" | null;
  /** The row began a new conversation, as `/clear` does. */
  readonly isStart: boolean;
}

/** What a sync marked a row as in its id: the joint handoff, or a turn that no person began. */
export const botRowOrigin = (id: string): BotRowOrigin | null => {
  const match = /^bot-sync:(?:(handoff|auto):)?(clear:)?/.exec(id);
  if (match === null) return null;
  const kind = match[1] === "handoff" || match[1] === "auto" ? match[1] : null;
  return { kind, isStart: match[2] !== undefined };
};

const INTRO =
  "[T3 Code: You run on one of the user's two machines at a time. This is the part of your own conversation from the other machine that you have not seen yet, oldest first. Go on from it as if you had been there: what the user asked for and decided in it still holds, and finished work stays finished. A request at the end without an answer was cut off by the move, so take it up. Each row is [who, text]. Who is user, you, agent (another agent wrote it, not the user) or schedule (a scheduled prompt, not the user).]";

function whoSaid(item: Exclude<PeerRow, { type: "compaction" }>): string {
  if (botRowOrigin(item.id)?.kind === "handoff") return "joint_handoff";
  if (item.type === "assistant_message") return "you";
  if (item.scheduledTaskId !== undefined) return "schedule";
  return item.createdBy === "user" ? "user" : "agent";
}

/** What was said on the other machine, as one block ahead of a prompt. */
export function formatBotPeerRows(threadId: ThreadId, unseen: ReadonlyArray<PeerRow>): string {
  const sorted = unseen.toSorted(
    (left, right) =>
      DateTime.toEpochMillis(left.startedAt ?? left.updatedAt) -
        DateTime.toEpochMillis(right.startedAt ?? right.updatedAt) || left.ordinal - right.ordinal,
  );
  const start = sorted.findLastIndex(({ id }) => botRowOrigin(id)?.isStart);
  const rows = start === -1 ? sorted : sorted.slice(start);
  const summary = rows.findLast((row) => row.type === "compaction")?.summary;
  const lines: string[] = [];
  let left = CONVERSATION_CHARS;
  let automaticLeft = AUTOMATIC_CHARS;
  let omitted = false;
  let hasJointHandoff = false;
  for (const row of rows.toReversed()) {
    if (row.type === "compaction") continue;
    if (left <= 0) {
      omitted = true;
      break;
    }
    const who = whoSaid(row);
    const isAutomatic = botRowOrigin(row.id)?.kind === "auto" && who !== "user";
    if (isAutomatic && automaticLeft <= 0) {
      omitted = true;
      continue;
    }
    const full = row.type === "user_message" ? textWithContextSources(row) : row.text;
    let text = full;
    if (isAutomatic && full.length > AUTOMATIC_ROW_CHARS) {
      text = `${full.slice(0, AUTOMATIC_ROW_CHARS).toWellFormed()}…[cut, whole in item ${row.id}]`;
    } else if (full.length > left) {
      text = `…${full.slice(-left).toWellFormed()}`;
    }
    const line = JSON.stringify([who, quoteSlashCommands(text)]);
    lines.push(line);
    left -= line.length;
    if (isAutomatic) automaticLeft -= line.length;
    hasJointHandoff ||= who === "joint_handoff";
  }
  if (lines.length === 0 && !summary) return "";
  return [
    INTRO,
    ...(summary
      ? ["Summary of your session there, up to its last compaction:", quoteSlashCommands(summary)]
      : []),
    ...(hasJointHandoff
      ? [
          "A joint_handoff row summarizes a time in which you ran on both machines. Ask the user about unresolved decisions before acting on them.",
        ]
      : []),
    ...(omitted
      ? [
          `Some earlier rows are left out. Read them with t3_thread_read on thread ${threadId} when you need them.`,
        ]
      : []),
    ...lines.reverse(),
  ].join("\n");
}

/**
 * The record that a session of the bot was given what the other machine had sent so far. Its one
 * item is the newest row at that time, so the rows after it are the ones the session has not seen.
 */
export const isBotPeerHandoff = (handoff: OrchestrationV2ContextHandoff): boolean =>
  handoff.strategy === "manual_context" &&
  handoff.transferId == null &&
  handoff.history === undefined &&
  isBotThreadId(handoff.threadId);

/** A record without its delivery is one whose prompt never reached the provider. */
const isDroppedPeerHandoff = (handoff: OrchestrationV2ContextHandoff): boolean =>
  isBotPeerHandoff(handoff) && handoff.delivery === undefined;

export function botPeerHandoff(input: {
  readonly id: ContextHandoffId;
  readonly run: Pick<OrchestrationV2Run, "id" | "threadId" | "ordinal">;
  readonly toProviderThreadId: ProviderThreadId;
  readonly nativeThreadId: string;
  readonly newestRowId: TurnItemId;
  readonly createdAt: DateTime.Utc;
}): OrchestrationV2ContextHandoff {
  const { run, createdAt } = input;
  return {
    id: input.id,
    transferId: null,
    threadId: run.threadId,
    targetRunId: run.id,
    fromProviderThreadIds: [],
    toProviderThreadId: input.toProviderThreadId,
    coveredRunOrdinals: { from: run.ordinal, to: run.ordinal },
    strategy: "manual_context",
    status: "ready",
    summaryMessageId: null,
    summaryText: "",
    delivery: {
      nativeThreadId: input.nativeThreadId,
      status: "inline",
      runId: run.id,
      itemIds: [input.newestRowId],
    },
    createdByProviderInstanceId: null,
    createdAt,
    updatedAt: createdAt,
  };
}

type Store = Pick<ProjectionStoreV2Shape, "getThreadRecords" | "getTurnItemTail">;

interface Session {
  readonly threadId: ThreadId;
  readonly run: OrchestrationV2Run;
  readonly providerThread: Pick<OrchestrationV2ProviderThread, "id" | "nativeThreadRef">;
  /** The provider lost the session, so its replacement has seen nothing yet. */
  readonly isLost: boolean;
  readonly projection: Pick<OrchestrationV2ThreadProjection, "runs" | "contextHandoffs">;
  /** What this session goes on from, when the bot's previous one was compacted. */
  readonly carryOver: OrchestrationV2ContextHandoff | undefined;
}

/** The last run whose prompt the carried summary covers. What came later is not in this session. */
const summarizedThrough = Effect.fn("BotPeerContext.summarizedThrough")(function* (
  store: Store,
  { threadId, projection, carryOver }: Session,
) {
  const start = projection.runs.find(({ id }) => id === carryOver?.targetRunId);
  if (start === undefined) return 0;
  const compacted = yield* compactedBotSession(store, threadId, start.ordinal);
  if (compacted === undefined) return 0;
  const compactedIn = new Set(compacted.compactions.map(({ runId }) => runId));
  return Math.max(
    0,
    ...compacted.runs.flatMap(({ id, ordinal }) => (compactedIn.has(id) ? [ordinal] : [])),
  );
});

/**
 * How far a session read before such records were kept. Only what the user typed brought the other
 * machine's rows then, and a `/clear` leaves the older ones behind.
 */
const seenWithoutRecord = Effect.fn("BotPeerContext.seenWithoutRecord")(function* (
  store: Store,
  { threadId, run, providerThread, projection }: Session,
  coveredThrough: number,
  firstRecorded: number,
) {
  const carried = new Set(
    projection.contextHandoffs.filter(isBotCarryOverHandoff).map(({ targetRunId }) => targetRunId),
  );
  const { runs } = yield* store.getThreadRecords(threadId, ["runs"]);
  const earlier = runs.filter(
    ({ ordinal, status }) => ordinal < run.ordinal && status !== "rolled_back",
  );
  const { turnItems } = yield* store.getThreadRecords(threadId, ["turnItems"], {
    turnItemRunIds: earlier.map(({ id }) => id),
    turnItemTypes: ["user_message"],
  });
  const cleared = new Set(
    earlier.flatMap((source) =>
      source.freshContext && !carried.has(source.id) && !isScheduledFreshRun(source, turnItems)
        ? [source.id]
        : [],
    ),
  );
  const dropped = new Set(
    projection.contextHandoffs.filter(isDroppedPeerHandoff).map(({ targetRunId }) => targetRunId),
  );
  const read = new Set(
    earlier.flatMap(({ id, ordinal, providerThreadId, status }) =>
      !dropped.has(id) &&
      ((providerThreadId === providerThread.id && ordinal < firstRecorded) ||
        ordinal <= coveredThrough) &&
      (status === "completed" || status === "interrupted")
        ? [id]
        : [],
    ),
  );
  const last = turnItems.findLast(
    (item) =>
      item.type === "user_message" &&
      item.runId !== null &&
      item.createdBy === "user" &&
      item.scheduledTaskId === undefined &&
      item.inputIntent !== "steer" &&
      item.inputIntent !== "promoted_queued_to_steer" &&
      (cleared.has(item.runId) ||
        (read.has(item.runId) && !isSlashCommandMessage({ role: "user", text: item.text }))),
  );
  return last?.ordinal ?? 0;
});

/**
 * What the other machine sent that the session of `run` has not seen, and the newest row to record
 * with it. Null when there is nothing to give or to record.
 */
export const readBotPeerContext = Effect.fn("BotPeerContext.read")(function* (
  store: Store,
  session: Session,
) {
  const { threadId, run, providerThread, isLost, projection } = session;
  const readPage = (before?: OrchestrationV2TurnItem) =>
    store.getTurnItemTail(threadId, {
      runIds: [null],
      types: PEER_ROW_TYPES,
      limit: PAGE_SIZE,
      before,
    });
  let page = yield* readPage();
  const newest = page[0];
  if (newest === undefined) return null;

  const records = projection.contextHandoffs.flatMap((handoff) => {
    const target = projection.runs.find(({ id }) => id === handoff.targetRunId);
    return isBotPeerHandoff(handoff) && target !== undefined && target.status !== "rolled_back"
      ? [{ handoff, ordinal: target.ordinal }]
      : [];
  });
  const ownRecords = records.filter(
    ({ handoff }) => handoff.toProviderThreadId === providerThread.id,
  );
  const lastDropped = Math.max(
    0,
    ...ownRecords.flatMap(({ handoff, ordinal }) =>
      isDroppedPeerHandoff(handoff) ? [ordinal] : [],
    ),
  );
  const delivered = records.flatMap(({ handoff, ordinal }) =>
    handoff.delivery === undefined
      ? []
      : [
          {
            ordinal,
            itemIds: handoff.delivery.itemIds,
            isThisSession:
              !isLost &&
              handoff.toProviderThreadId === providerThread.id &&
              // A rewind can go on in a copy of the session, which holds what the kept runs got.
              (ordinal > lastDropped ||
                handoff.delivery.nativeThreadId === providerThread.nativeThreadRef?.nativeId),
          },
        ],
  );
  if (delivered.some(({ isThisSession, itemIds }) => isThisSession && itemIds.includes(newest.id)))
    return null;

  const coveredThrough = yield* summarizedThrough(store, session);
  const seen = new Set(
    delivered.flatMap(({ isThisSession, ordinal, itemIds }) =>
      isThisSession || ordinal <= coveredThrough ? itemIds : [],
    ),
  );
  const firstRecorded = isLost
    ? 0
    : Math.min(run.ordinal, ...ownRecords.map(({ ordinal }) => ordinal));
  const seenOrdinal =
    seen.size > 0 ? 0 : yield* seenWithoutRecord(store, session, coveredThrough, firstRecorded);

  const unseen: PeerRow[] = [];
  const isUnseen = (item: OrchestrationV2TurnItem) =>
    !seen.has(item.id) && item.ordinal > seenOrdinal;
  while (page.length > 0) {
    const firstSeen = page.findIndex((item) => !isUnseen(item));
    unseen.push(...(firstSeen === -1 ? page : page.slice(0, firstSeen)).filter(isPeerRow));
    if (firstSeen !== -1 || page.length < PAGE_SIZE) break;
    page = yield* readPage(page.at(-1));
  }
  return { text: formatBotPeerRows(threadId, unseen), newestRowId: newest.id };
});
