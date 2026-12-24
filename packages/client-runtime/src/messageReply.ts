import {
  type AssistantTextSelector,
  createAssistantTextSelector,
  splitsSurrogatePair,
} from "@t3tools/shared/assistantCitations";
import {
  referencedReply,
  replaceComposerContextReferences,
  sanitizeComposerContextLabel,
  stripAttachmentOnlyBootstrapPrompt,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";

import {
  collectInlineContextIds,
  formatInlineContextReference,
  removeInlineContextReference,
} from "./composerEditor/inlineContextReferences.ts";
import {
  foundBotMessage,
  searchBotHistory,
  type BotHistorySource,
  type BotMessageSearch,
} from "./state/botHistorySearch.ts";
import type {
  ComposerContextRecord,
  OrchestrationMessageContext,
  ResponseContextRecord,
} from "@t3tools/contracts/composerContext";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

const REPLY_LABEL_MAX_CHARS = 64;
/** How much of a message a reply carries: enough to recognise it, not to resend it. */
const REPLY_OPENING_LENGTH = 300;

export function isResponseContextRecord(
  record: ComposerContextRecord,
): record is ResponseContextRecord {
  return record.kind === "response" && "citation" in record;
}

/** The part of a message its replies quote. Null when it has no text. */
export function messageReplyOpening(text: string): AssistantTextSelector | null {
  const start = text.length - text.trimStart().length;
  let end = Math.min(text.trimEnd().length, start + REPLY_OPENING_LENGTH);
  if (splitsSurrogatePair(text, end)) end -= 1;
  return createAssistantTextSelector(text, start, end);
}

/** One record per message, so replying to it again reuses the same reference. */
export function responseContextRecord(
  input: Pick<ResponseContextRecord, "citation" | "itemId" | "author"> & {
    readonly subagents?: ReadonlyArray<{
      readonly threadId: ThreadId;
      readonly title: string;
      readonly environmentId?: EnvironmentId;
    }>;
  },
): ResponseContextRecord {
  const { citation, itemId, author, subagents = [] } = input;
  const labelEnd = splitsSurrogatePair(citation.text, REPLY_LABEL_MAX_CHARS)
    ? REPLY_LABEL_MAX_CHARS - 1
    : REPLY_LABEL_MAX_CHARS;
  return {
    version: 1,
    kind: "response",
    contextId: toKindScopedComposerContextId("response", citation.messageId),
    // A code span or a formula the cut left open would swallow the reference it labels.
    label: sanitizeComposerContextLabel(
      citation.text.slice(0, labelEnd).replace(/[`$]/g, ""),
      "response",
    ),
    citation,
    itemId,
    ...(author === "user" ? { author } : {}),
    ...(subagents.length > 0
      ? {
          subagents: subagents.slice(0, 20).map(({ title, ...subagent }) => ({
            ...subagent,
            title: sanitizeComposerContextLabel(title, "response"),
          })),
        }
      : {}),
  };
}

const OPENS_MARKDOWN_BLOCK = /^(?:```|~~~|[-*+] |\d+[.)] |#{1,6} |>|\||\$\$| {4}|\t)/;

/**
 * The reply leads the message, so its quote sits above the text it is about. Text that already
 * points at that message, from a pasted quote, keeps its one reference. A list, a code block or
 * another block starts on a line of its own, or it would read as plain text.
 */
export function withReplyReference(prompt: string, replyTo: ResponseContextRecord | null): string {
  if (!replyTo || collectInlineContextIds(prompt).includes(replyTo.contextId)) return prompt;
  const separator = OPENS_MARKDOWN_BLOCK.test(prompt) ? "\n\n" : " ";
  return `${formatInlineContextReference(replyTo)}${separator}${prompt}`;
}

/** Undoes `withReplyReference` for a message that is shown or edited with its reply apart. */
export function splitMessageReply(
  text: string,
  records: ReadonlyArray<ComposerContextRecord>,
): { readonly reply: ResponseContextRecord | null; readonly text: string } {
  const reply = referencedReply(text, records);
  return reply === undefined
    ? { reply: null, text }
    : {
        reply,
        text: removeInlineContextReference(text, reply.contextId).prompt.replace(/^\n\n/, ""),
      };
}

/**
 * The user's own message as a reply to it quotes it: without the reply it carries, its chips as
 * their labels, and one of attachments alone as their names.
 */
export function userMessageReplyText(message: {
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
  readonly attachments?: ReadonlyArray<{ readonly name: string }> | undefined;
}): string {
  const { text } = splitMessageReply(message.text, message.context?.records ?? []);
  const words = replaceComposerContextReferences(
    stripAttachmentOnlyBootstrapPrompt(text),
    (reference) => reference.label,
  );
  return words.trim() ? words : (message.attachments ?? []).map(({ name }) => name).join(", ");
}

export type BotReplySource =
  | BotMessageSearch
  /** The reply came with bot sync, and its message is in that device's bot thread. */
  | { readonly _tag: "failed"; readonly reason: "other-device" };

/**
 * Loads the bot's history until the message a reply is about is in it. All of the history between
 * is loaded, because the messages-only views draw no gap.
 */
export async function findBotReplySource(
  input: BotHistorySource & { readonly reply: ResponseContextRecord },
): Promise<BotReplySource> {
  const { thread, reply } = input;
  const { environmentId, threadId, messageId } = reply.citation;
  if (environmentId !== thread.environmentId || threadId !== thread.threadId) {
    return { _tag: "failed", reason: "other-device" };
  }
  return searchBotHistory(input, (rows, history) => {
    const source = rows.find(
      ({ item }) =>
        item.id === reply.itemId || ("messageId" in item && item.messageId === messageId),
    )?.item;
    if (source !== undefined) return foundBotMessage(rows, source);
    // A jump in the timeline can leave a gap, which a load from the oldest row never fills.
    const gap = history.gaps?.[0];
    return gap
      ? { _tag: "load", gapSeamItemId: gap.seamItemId }
      : { _tag: "load", throughEntryId: messageId };
  });
}
