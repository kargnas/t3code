import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";

export const SubscribeThreadSummaryInput = Schema.Struct({
  threadId: ThreadId,
  /** `threadSummaryRevision` of the thread the client shows, so each state of a thread is its own query. */
  revision: Schema.String,
});
export type SubscribeThreadSummaryInput = typeof SubscribeThreadSummaryInput.Type;

export const ThreadSummary = Schema.Struct({
  /** What the thread is about and how far it got. */
  text: Schema.String,
  /** What only the user can do next; null when nothing waits on them. */
  userAction: Schema.NullOr(Schema.String),
});
export type ThreadSummary = typeof ThreadSummary.Type;

/** `writing` comes only before a model call; `none` and `ready` end the subscription. */
export const ThreadSummaryState = Schema.Union([
  Schema.Struct({ type: Schema.Literal("none") }),
  Schema.Struct({ type: Schema.Literal("writing") }),
  Schema.Struct({ type: Schema.Literal("ready"), summary: ThreadSummary }),
]);
export type ThreadSummaryState = typeof ThreadSummaryState.Type;
