import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";

/** A language tag such as `ko` or `pt-BR`, strict enough for `Intl` to name every value. */
export const ThreadSummaryLanguage = Schema.String.check(
  Schema.isPattern(/^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$/),
);
export type ThreadSummaryLanguage = typeof ThreadSummaryLanguage.Type;

export const SubscribeThreadSummaryInput = Schema.Struct({
  threadId: ThreadId,
  /** `threadSummaryRevision` of the thread the client shows, so each state of a thread is its own query. */
  revision: Schema.String,
  /** The language the client shows. Apps that do not send one get the thread's own language. */
  language: Schema.optionalKey(ThreadSummaryLanguage),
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
