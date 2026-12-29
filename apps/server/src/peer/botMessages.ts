import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { botRowOrigin } from "../orchestration-v2/BotPeerContext.ts";
import * as Documents from "./botDocuments.ts";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotMessage } from "@t3tools/contracts/botSync";
import {
  OrchestrationV2TurnItemJson,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

const DECODE_BATCH_SIZE = 50;

const decodeItem = Schema.decodeEffect(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

/** The stored item of each message read here, which holds the message's reactions. */
const storedItems = new WeakMap<BotMessage, Pick<OrchestrationV2TurnItem, "id" | "reactions">>();
export const storedItemOf = (message: BotMessage) => storedItems.get(message);
/** Whether the message was said on this machine, and not brought here by a sync. */
export const isFromHere = (message: BotMessage) =>
  storedItems.get(message)?.id.startsWith("bot-sync:") === false;

interface ReadItem {
  readonly revision: string;
  readonly runId: RunId | null;
  readonly ordinal: number;
  /** A prompt no person wrote, which makes its whole run an automatic one. */
  readonly isOwnPrompt: boolean;
  /** A routine can want a session of its own. The conversation begins one after a compaction or `/clear`. */
  readonly startsSession: "conversation" | "routine" | null;
  /** What the peer gets, or null for an item that stays here. */
  readonly message: BotMessage | null;
}

/** The bot's conversation as the other machine may get it. */
export interface BotMessages {
  readonly messages: ReadonlyArray<BotMessage>;
  /** What was said in the turn that still runs. */
  readonly unfinished: ReadonlyArray<BotMessage>;
  /** Messages that were taken back here. The peer can still hold them. */
  readonly withdrawn: ReadonlyArray<BotMessage>;
}

const isThought = (id: string) => /(?:%3A|:)thinking(?:%3A|:)/i.test(id);

type MessageItem = Extract<
  OrchestrationV2TurnItem,
  { type: "user_message" | "assistant_message" | "compaction" }
>;

const isMessageItem = (item: OrchestrationV2TurnItem): item is MessageItem =>
  item.type === "user_message" || item.type === "assistant_message" || item.type === "compaction";

const isPromptOfNoPerson = (item: OrchestrationV2TurnItem) =>
  item.type === "user_message" && (item.scheduledTaskId !== undefined || item.createdBy !== "user");

function messageOf(threadId: ThreadId, item: OrchestrationV2TurnItem): BotMessage | null {
  if (!isMessageItem(item) || item.status !== "completed") return null;
  if (item.type === "assistant_message" && (item.streaming || isThought(item.id))) return null;
  const text = item.type === "compaction" ? item.summary : item.text;
  if (!text) return null;
  const sendable = Documents.sendableMessage(item.type === "user_message" ? item : { text });
  if (sendable === null) return null;
  const role = item.type === "user_message" ? "user" : "assistant";
  const createdAt = DateTime.formatIso(item.startedAt ?? item.updatedAt);
  const ownId = item.type === "compaction" ? item.id : item.messageId;
  const sourceId = ownId.startsWith(threadId + ":") ? ownId.slice(threadId.length + 1) : ownId;
  const origin = botRowOrigin(item.id);
  const message: BotMessage = {
    key:
      origin === null
        ? Documents.digest(JSON.stringify([sourceId, role, createdAt, text]))
        : item.id.slice(-64),
    role,
    createdAt,
    ...sendable,
    ...(origin?.kind === "handoff" ? { handoff: true as const } : {}),
    ...(origin?.kind === "auto" ? { automatic: true as const } : {}),
    ...(origin?.isStart ? { startsConversation: true as const } : {}),
    ...(item.type === "compaction" ? { summary: true as const } : {}),
    ...(item.type === "user_message" && isPromptOfNoPerson(item)
      ? {
          sender: {
            createdBy: item.createdBy,
            creationSource: item.creationSource,
            ...(item.scheduledTaskId === undefined
              ? {}
              : { scheduledTaskId: item.scheduledTaskId }),
          },
        }
      : {}),
  };
  const { id, reactions } = item;
  storedItems.set(message, reactions === undefined ? { id } : { id, reactions });
  return message;
}

function marked(
  message: BotMessage,
  marks: Pick<BotMessage, "automatic" | "startsConversation">,
): BotMessage {
  const copy: BotMessage = { ...message, ...marks };
  const item = storedItems.get(message);
  if (item !== undefined) storedItems.set(copy, item);
  return copy;
}

/**
 * Reads the messages of the bot's conversation that its peer may get. A sync reads them every half
 * minute, so only the ones that changed since the last read are decoded again.
 */
export const makeReader = Effect.fn("BotMessages.makeReader")(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  let known: ReadonlyMap<string, ReadItem> = new Map();

  const readItem = (revision: string, payload: string) =>
    Effect.map(decodeItem(payload), (item): ReadItem => ({
      revision,
      runId: item.runId,
      ordinal: item.ordinal,
      isOwnPrompt: isPromptOfNoPerson(item),
      startsSession:
        item.type !== "user_message" || item.freshContext !== true
          ? null
          : item.scheduledTaskId === undefined
            ? "conversation"
            : "routine",
      message: messageOf(threadId, item),
    }));

  /** The runs that began a new session with what the one before was compacted to. */
  const runsWithCarryOver = (runIds: ReadonlyArray<string>) =>
    Effect.map(
      sql<{ readonly id: string }>`
        SELECT target_run_id AS id FROM orchestration_v2_projection_context_handoffs
        WHERE strategy = 'full_thread_summary'
          AND target_run_id IN (SELECT value FROM json_each(${encodeIds(runIds)}))
      `,
      (rows) => new Set(rows.map(({ id }) => id)),
    );

  /** The runs that began a new conversation, as `/clear` does, and the prompt of each. */
  const readStarts = Effect.fn("BotMessages.readStarts")(function* (
    items: ReadonlyArray<ReadItem>,
  ) {
    const fresh = items.flatMap(({ runId, startsSession, ordinal }) =>
      startsSession === "conversation" && runId !== null ? [{ runId, ordinal }] : [],
    );
    if (fresh.length === 0) return fresh;
    const goesOn = yield* runsWithCarryOver(fresh.map(({ runId }) => runId));
    return fresh.filter(({ runId }) => !goesOn.has(runId));
  });

  /**
   * The summary that the bot's session here goes on from. One from before a `/clear` is over, and a
   * routine's own session has nothing to do with the conversation.
   */
  const currentSummary = (items: ReadonlyArray<ReadItem>, lastStart: number) => {
    const ownSessions = new Set(
      items.flatMap(({ runId, startsSession }) => (startsSession === "routine" ? [runId] : [])),
    );
    const newest = items.findLast(
      ({ runId, message }) =>
        runId !== null && message?.summary === true && !ownSessions.has(runId),
    );
    return newest === undefined || newest.ordinal < lastStart ? null : newest.message;
  };

  return Effect.gen(function* () {
    const before = known;
    const { rows, payloads, openRuns } = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<{ readonly id: string; readonly revision: string }>`
            SELECT turn_item_id AS id,
              json_array(
                run_id, updated_at, status, octet_length(payload_json),
                json_extract(payload_json, '$.reactions')
              ) AS revision
            FROM orchestration_v2_projection_turn_items
            WHERE rowid IN (
              SELECT rowid FROM orchestration_v2_projection_turn_items
              WHERE thread_id = ${threadId}
                AND type IN ('user_message', 'assistant_message', 'compaction')
            )
            ORDER BY ordinal ASC, turn_item_id ASC
          `;
          const changed = rows.filter(({ id, revision }) => before.get(id)?.revision !== revision);
          const payloads =
            changed.length === 0
              ? []
              : yield* sql<{ readonly id: string; readonly payload: string }>`
                  SELECT turn_item_id AS id, payload_json AS payload
                  FROM orchestration_v2_projection_turn_items
                  WHERE turn_item_id IN (
                    SELECT value FROM json_each(${encodeIds(changed.map(({ id }) => id))})
                  )
                `;
          const openRuns = yield* sql<{
            readonly id: RunId;
            readonly status: OrchestrationV2Run["status"];
          }>`
            SELECT run_id AS id, status FROM orchestration_v2_projection_runs
            WHERE thread_id = ${threadId}
              AND status NOT IN ('completed', 'interrupted', 'failed')
          `;
          return { rows, payloads, openRuns };
        }),
      )
      .pipe(NodeSqliteClient.readOnly);

    const revisions = new Map(rows.map(({ id, revision }) => [id, revision]));
    const read = new Map<string, ReadItem>();
    for (let start = 0; start < payloads.length; start += DECODE_BATCH_SIZE) {
      for (const { id, payload } of payloads.slice(start, start + DECODE_BATCH_SIZE)) {
        read.set(id, yield* readItem(revisions.get(id) ?? "", payload));
      }
      yield* Effect.yieldNow;
    }

    const items = new Map<string, ReadItem>();
    for (const { id } of rows) {
      const item = read.get(id) ?? before.get(id);
      if (item !== undefined) items.set(id, item);
    }
    known = items;

    const statusOf = new Map(openRuns.map(({ id, status }) => [id, status]));
    const automaticRuns = new Set(
      [...items.values()].flatMap(({ runId, isOwnPrompt }) => (isOwnPrompt ? [runId] : [])),
    );
    const kept = [...items.values()].filter(
      ({ runId }) => runId === null || statusOf.get(runId) !== "rolled_back",
    );
    const starts = yield* readStarts(kept);
    const startRuns = new Set<RunId>(starts.map(({ runId }) => runId));
    const summary = currentSummary(kept, Math.max(0, ...starts.map(({ ordinal }) => ordinal)));
    const messages: BotMessage[] = [];
    const unfinished: BotMessage[] = [];
    const withdrawn: BotMessage[] = [];
    for (const { runId, startsSession, message } of items.values()) {
      if (message === null) continue;
      if (runId === null) {
        messages.push(message);
        continue;
      }
      if (message.summary && message !== summary) continue;
      const isStart = startsSession === "conversation" && startRuns.has(runId);
      const said =
        isStart || automaticRuns.has(runId)
          ? marked(message, {
              ...(automaticRuns.has(runId) ? { automatic: true as const } : {}),
              ...(isStart ? { startsConversation: true as const } : {}),
            })
          : message;
      const status = statusOf.get(runId);
      if (status === undefined) messages.push(said);
      else if (status === "rolled_back") withdrawn.push(said);
      else if (status !== "queued" && status !== "cancelled") unfinished.push(said);
    }
    return { messages, unfinished, withdrawn } satisfies BotMessages;
  });
});
