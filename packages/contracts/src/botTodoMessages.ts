import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/** What the bot did for a to-do in the turn of a message, in the order the work goes. */
export const BotTodoMessageKind = Schema.Literals([
  "added",
  "assigned",
  "continued",
  "result",
  "closed",
]);
export type BotTodoMessageKind = typeof BotTodoMessageKind.Type;

export const BotTodoMessage = Schema.Struct({
  /** The id a conversation row uses for it: its message id, or a sent message's turn item id. */
  sourceId: TrimmedNonEmptyString,
  kinds: Schema.NonEmptyArray(BotTodoMessageKind),
  at: IsoDateTime,
  /** Its text as one plain line, cut where it gets long. */
  excerpt: Schema.String,
});
export type BotTodoMessage = typeof BotTodoMessage.Type;

export const FindBotTodoMessagesInput = Schema.Struct({
  threadId: ThreadId,
  todoId: TrimmedNonEmptyString,
});
export type FindBotTodoMessagesInput = typeof FindBotTodoMessagesInput.Type;

/** Oldest first. */
export const BotTodoMessages = ForwardCompatibleArray(BotTodoMessage);
export type BotTodoMessages = typeof BotTodoMessages.Type;
