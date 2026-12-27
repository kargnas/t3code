import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as Documents from "./botDocuments.ts";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotMessage } from "@t3tools/contracts/botSync";
import {
  OrchestrationV2TurnItemJson,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

const DECODE_BATCH_SIZE = 50;

const decodeItem = Schema.decodeEffect(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

/** The stored item of each message read here, which holds the message's reactions. */
const storedItems = new WeakMap<BotMessage, Pick<OrchestrationV2TurnItem, "id" | "reactions">>();
export const storedItemOf = (message: BotMessage) => storedItems.get(message);

interface ReadItem {
  readonly revision: string;
  readonly runId: RunId | null;
  /** A prompt no person wrote, which keeps its whole run off the other machine. */
  readonly isOwnPrompt: boolean;
  /** What the peer gets, or null for an item that stays here. */
  readonly message: BotMessage | null;
}

const isThought = (id: string) => /(?:%3A|:)thinking(?:%3A|:)/i.test(id);

function messageOf(threadId: ThreadId, item: OrchestrationV2TurnItem): BotMessage | null {
  if (
    (item.type !== "user_message" && item.type !== "assistant_message") ||
    item.status !== "completed" ||
    (item.type === "assistant_message" && (item.streaming || isThought(item.id))) ||
    !item.text
  ) {
    return null;
  }
  const sendable = Documents.sendableMessage(
    item.type === "user_message" ? item : { text: item.text },
  );
  if (sendable === null) return null;
  const role = item.type === "user_message" ? "user" : "assistant";
  const createdAt = DateTime.formatIso(item.startedAt ?? item.updatedAt);
  const sourceId = item.messageId.startsWith(threadId + ":")
    ? item.messageId.slice(threadId.length + 1)
    : item.messageId;
  const message: BotMessage = {
    key: item.id.startsWith("bot-sync:")
      ? item.id.slice(-64)
      : Documents.digest(JSON.stringify([sourceId, role, createdAt, item.text])),
    role,
    createdAt,
    ...sendable,
    ...(item.id.startsWith("bot-sync:handoff:") ? { handoff: true as const } : {}),
  };
  const { id, reactions } = item;
  storedItems.set(message, reactions === undefined ? { id } : { id, reactions });
  return message;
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
      isOwnPrompt:
        item.type === "user_message" &&
        (item.scheduledTaskId !== undefined || item.createdBy !== "user"),
      message: messageOf(threadId, item),
    }));

  return Effect.gen(function* () {
    const before = known;
    const { rows, payloads, unfinishedRuns } = yield* sql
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
              WHERE thread_id = ${threadId} AND type IN ('user_message', 'assistant_message')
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
          const unfinishedRuns = yield* sql<{ readonly id: RunId }>`
            SELECT run_id AS id FROM orchestration_v2_projection_runs
            WHERE thread_id = ${threadId}
              AND status NOT IN ('completed', 'interrupted', 'failed')
          `;
          return { rows, payloads, unfinishedRuns };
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

    const excluded = new Set(unfinishedRuns.map(({ id }) => id));
    for (const { runId, isOwnPrompt } of items.values()) {
      if (isOwnPrompt && runId !== null) excluded.add(runId);
    }
    return [...items.values()].flatMap(({ runId, message }) =>
      message === null || (runId !== null && excluded.has(runId)) ? [] : [message],
    );
  });
});
