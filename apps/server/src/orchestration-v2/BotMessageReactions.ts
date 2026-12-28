import {
  MAX_BOT_MESSAGE_REACTIONS,
  mergeBotMessageReactions,
  shownBotMessageReactions,
} from "@t3tools/shared/botMessageReactions";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import {
  type BotMessageReaction,
  EventId,
  isBotThreadId,
  type MessageId,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { BotMessageReactionError } from "@t3tools/contracts/botSync";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

export type BotReactionTarget = "turn_start" | "latest" | "latest_unreacted";

const MAX_NOTICE_LINES = 20;
// shortcut: the note reads the newest items before the prompt, so a reaction to an older message
// is not told. Mark such items in an indexed column when that matters.
const NOTICE_ITEM_WINDOW = 2000;
const EXCERPT_LENGTH = 80;

/** One emoji as a person sees it: a single grapheme that is pictographic, a flag or a keycap. */
export function isReactionEmoji(value: string): boolean {
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value);
  let count = 0;
  for (const _ of graphemes) count += 1;
  return count === 1 && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(value);
}

/** A message's text as one line, cut where it gets long. */
function excerpt(text: string): string {
  const line = Array.from(text.replace(/\s+/g, " ").trim());
  return line.length > EXCERPT_LENGTH
    ? `${line.slice(0, EXCERPT_LENGTH).join("")}…`
    : line.join("");
}

type UserMessageItem = Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>;

export const writtenByUser = (item: OrchestrationV2TurnItem): item is UserMessageItem =>
  item.type === "user_message" &&
  item.status === "completed" &&
  item.createdBy === "user" &&
  item.scheduledTaskId === undefined;

/** What the bot said in `item`, when it is a finished message of the bot. */
function botMessageText(item: OrchestrationV2TurnItem): string | undefined {
  if (item.status !== "completed") return undefined;
  if (item.type === "assistant_message") return item.streaming ? undefined : item.text;
  return item.type === "dynamic_tool" ? sentMessageFromToolItem(item) : undefined;
}

// A finished message is written once more by nobody else, so a write here loses no update of it.
const takesReaction = (item: OrchestrationV2TurnItem, by: BotMessageReaction["by"]): boolean =>
  by === "bot" ? writtenByUser(item) : botMessageText(item) !== undefined;

const reactionEventPrefix = (threadId: ThreadId, by: BotMessageReaction["by"]) =>
  `bot-reaction:${threadId}:${by}:`;

/**
 * Puts reactions on messages of a bot conversation, each merged with what the message holds.
 * `strict` fails on a message that takes none; without it, as for another device's reactions,
 * such a message is passed over.
 */
export const mergeIntoMessages = Effect.fn("BotMessageReactions.mergeIntoMessages")(function* (
  services: {
    readonly store: Pick<ProjectionStore.ProjectionStoreV2["Service"], "getTurnItem">;
    readonly sink: Pick<EventSink.EventSinkV2["Service"], "write">;
    readonly commands: Pick<ThreadCommandExecutor.ThreadCommandExecutor["Service"], "withLock">;
  },
  input: {
    readonly threadId: ThreadId;
    readonly entries: ReadonlyArray<{
      readonly itemId: TurnItemId;
      readonly reactions: ReadonlyArray<BotMessageReaction>;
    }>;
    readonly strict?: boolean;
  },
) {
  const { threadId } = input;
  if (input.entries.length === 0) return;
  const occurredAt = yield* DateTime.now;
  yield* services.commands.withLock(
    threadId,
    Effect.gen(function* () {
      const events: OrchestrationV2DomainEvent[] = [];
      for (const entry of input.entries) {
        const item = yield* services.store
          .getTurnItem({ threadId, itemId: entry.itemId })
          .pipe(
            Effect.mapError(
              (cause) => new BotMessageReactionError({ reason: "write_failed", cause }),
            ),
          );
        if (
          item === null ||
          entry.reactions.some((reaction) => !takesReaction(item, reaction.by))
        ) {
          if (input.strict !== true) continue;
          return yield* new BotMessageReactionError({ reason: "message_unavailable" });
        }
        const reactions = mergeBotMessageReactions(item.reactions, entry.reactions);
        if (reactions === null) continue;
        if (shownBotMessageReactions(reactions).length > MAX_BOT_MESSAGE_REACTIONS) {
          if (input.strict !== true) continue;
          return yield* new BotMessageReactionError({ reason: "too_many_reactions" });
        }
        // One event per author whose reactions changed. A record that won the merge is new to
        // this message, so the id made from it is new too.
        for (const by of ["user", "bot"] as const) {
          const newest = reactions
            .filter((reaction) => reaction.by === by && item.reactions?.includes(reaction) !== true)
            .reduce<BotMessageReaction | undefined>(
              (latest, reaction) =>
                latest === undefined || reaction.at > latest.at ? reaction : latest,
              undefined,
            );
          if (newest === undefined) continue;
          events.push({
            id: EventId.make(
              `${reactionEventPrefix(threadId, by)}${newest.at}:${item.id}:${newest.emoji}${newest.removed === true ? ":removed" : ""}`,
            ),
            type: "turn-item.updated",
            threadId,
            occurredAt,
            // A reaction is no activity of the conversation, so the thread's time stays.
            cleanup: true,
            payload: { ...item, reactions },
          });
        }
      }
      if (events.length > 0) {
        yield* services.sink
          .write({ events })
          .pipe(
            Effect.mapError(
              (cause) => new BotMessageReactionError({ reason: "write_failed", cause }),
            ),
          );
      }
    }),
  );
});

export class BotMessageReactions extends Context.Service<
  BotMessageReactions,
  {
    /** Puts one emoji on a message, or takes it off: the user's on the bot's, the bot's on the user's. */
    readonly set: (input: {
      readonly threadId: ThreadId;
      readonly itemId: TurnItemId;
      readonly emoji: string;
      readonly by: BotMessageReaction["by"];
      readonly removed?: boolean | undefined;
    }) => Effect.Effect<void, BotMessageReactionError>;
    /**
     * The bot's reaction to a message the user wrote in the run it works in. Returns the opening
     * of that message, so the bot can tell which one it reached.
     */
    readonly sendFromBot: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId | null;
      readonly emoji: string;
      readonly target: BotReactionTarget;
    }) => Effect.Effect<
      { readonly itemId: TurnItemId; readonly messageExcerpt: string },
      BotMessageReactionError
    >;
    /**
     * A note for the bot's turn that `messageId` starts: what the user reacted to since the
     * message that started their previous turn. Empty when there is nothing to tell.
     */
    readonly userNotice: (input: {
      readonly threadId: ThreadId;
      readonly messageId: MessageId;
    }) => Effect.Effect<string>;
  }
>()("t3/orchestration-v2/BotMessageReactions") {}

const make = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const sink = yield* EventSink.EventSinkV2;
  const commands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const sql = yield* SqlClient.SqlClient;

  const set: BotMessageReactions["Service"]["set"] = Effect.fn("BotMessageReactions.set")(
    function* (input) {
      if (!isBotThreadId(input.threadId)) {
        return yield* new BotMessageReactionError({ reason: "not_bot_conversation" });
      }
      if (!isReactionEmoji(input.emoji)) {
        return yield* new BotMessageReactionError({ reason: "invalid_emoji" });
      }
      const at = DateTime.formatIso(yield* DateTime.now);
      yield* mergeIntoMessages(
        { store, sink, commands },
        {
          threadId: input.threadId,
          strict: true,
          entries: [
            {
              itemId: input.itemId,
              reactions: [
                {
                  emoji: input.emoji,
                  by: input.by,
                  at,
                  ...(input.removed === true ? { removed: true as const } : {}),
                },
              ],
            },
          ],
        },
      );
    },
  );

  const sendFromBot: BotMessageReactions["Service"]["sendFromBot"] = Effect.fn(
    "BotMessageReactions.sendFromBot",
  )(function* (input) {
    if (input.runId === null) {
      return yield* new BotMessageReactionError({ reason: "message_unavailable" });
    }
    const { turnItems } = yield* store
      .getThreadRecords(input.threadId, ["turnItems"], {
        turnItemRunIds: [input.runId],
        turnItemTypes: ["user_message"],
      })
      .pipe(
        Effect.mapError((cause) => new BotMessageReactionError({ reason: "write_failed", cause })),
      );
    const first = turnItems[0];
    const written = turnItems.filter(writtenByUser);
    const target =
      input.target === "turn_start"
        ? first !== undefined && writtenByUser(first)
          ? first
          : undefined
        : written.findLast(
            (item) =>
              input.target === "latest" ||
              !shownBotMessageReactions(item.reactions).some((reaction) => reaction.by === "bot"),
          );
    if (target === undefined) {
      return yield* new BotMessageReactionError({ reason: "message_unavailable" });
    }
    yield* set({ threadId: input.threadId, itemId: target.id, emoji: input.emoji, by: "bot" });
    return { itemId: target.id, messageExcerpt: excerpt(target.text) };
  });

  const userNotice: BotMessageReactions["Service"]["userNotice"] = Effect.fn(
    "BotMessageReactions.userNotice",
  )(
    function* (input) {
      const { threadId } = input;
      const prompt = (yield* store.getThreadRecords(threadId, ["turnItems"], {
        firstUserMessageItemForMessageId: input.messageId,
      })).turnItems[0];
      if (prompt === undefined) return "";
      // A message sent into a running turn and a slash command get no note, so the turn after
      // them tells their reactions.
      const previous = yield* sql<{ readonly started_at: string | null }>`
        SELECT json_extract(payload_json, '$.startedAt') AS started_at
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId}
          AND type = 'user_message'
          AND ordinal < ${prompt.ordinal}
          AND json_extract(payload_json, '$.createdBy') = 'user'
          AND json_extract(payload_json, '$.scheduledTaskId') IS NULL
          AND json_extract(payload_json, '$.inputIntent') IN ('turn_start', 'queued_turn')
          AND json_extract(payload_json, '$.text') NOT LIKE '/%'
        ORDER BY ordinal DESC
        LIMIT 1
      `;
      const since = previous[0]?.started_at ?? "";
      // The event log keeps a day, and the user may answer later, so the messages are read.
      const reacted = yield* sql<{ readonly item_id: TurnItemId }>`
        SELECT turn_item_id AS item_id
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${threadId}
          AND ordinal < ${prompt.ordinal}
          AND ordinal >= COALESCE((
            SELECT ordinal
            FROM orchestration_v2_projection_turn_items
            WHERE thread_id = ${threadId} AND ordinal < ${prompt.ordinal}
            ORDER BY ordinal DESC
            LIMIT 1 OFFSET ${NOTICE_ITEM_WINDOW - 1}
          ), 0)
          AND type IN ('assistant_message', 'dynamic_tool')
          AND json_type(payload_json, '$.reactions') = 'array'
        ORDER BY ordinal ASC
      `;
      const lines: string[] = [];
      for (const { item_id } of reacted) {
        const item = yield* store.getTurnItem({ threadId, itemId: item_id });
        const text = item === null ? undefined : botMessageText(item);
        if (item === null || text === undefined) continue;
        for (const reaction of shownBotMessageReactions(item.reactions)) {
          if (reaction.by === "user" && reaction.at > since) {
            lines.push(`${reaction.emoji} on "${excerpt(text)}"`);
          }
        }
      }
      return lines.length === 0
        ? ""
        : [
            "[T3 Code: since their previous message, the user reacted with an emoji to messages you sent. Each row is the emoji and the opening of your message. A reaction alone needs no reply.]",
            ...lines.slice(-MAX_NOTICE_LINES),
          ].join("\n");
    },
    // The note is extra context: a failed read must not stop the user's turn.
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not read the user's reactions for the bot", cause).pipe(
        Effect.as(""),
      ),
    ),
  );

  return BotMessageReactions.of({ set, sendFromBot, userNotice });
});

export const layer = Layer.effect(BotMessageReactions, make);
