import {
  referencedReply,
  replaceComposerContextReferences,
  stripAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import { linkLabelText, markdownLinksAsText } from "@t3tools/shared/markdownLinks";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { TODO_FILE } from "../peer/botTodoStore.ts";
import { writtenByUser } from "./BotMessageReactions.ts";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type {
  BotTodoMessage,
  BotTodoMessageKind,
  BotTodoMessages,
  FindBotTodoMessagesInput,
} from "@t3tools/contracts/botTodoMessages";
import {
  OrchestrationV2TurnItemJson,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

const EXCERPT_LENGTH = 100;
const COMPARED_LENGTH = 400;
// Keeps a text of two words from matching everything.
const CLOSENESS_BALLAST = 6;
// Measured on a real conversation: under 1% of random pairs of a request and a to-do pass 0.2, and
// notices from 0.1 up were right in 11 of 12 samples, while those below were nearly all wrong.
const REQUEST_CLOSENESS = 0.2;
const NOTICE_CLOSENESS = 0.1;

const optionalText = Schema.optionalKey(Schema.NullOr(Schema.String));
const optionalFlag = Schema.optionalKey(Schema.NullOr(Schema.Boolean));

const TodoRecords = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    title: optionalText,
    text: Schema.String,
    closedAt: optionalText,
  }),
);
const TodoCommand = Schema.Struct({
  op: Schema.String,
  id: Schema.String,
  status: optionalText,
  title: optionalText,
  text: optionalText,
  reason: optionalText,
  byUser: optionalFlag,
  autoClosed: optionalFlag,
});
const HandOver = Schema.Struct({
  clientRequestId: Schema.String,
  task: optionalText,
  message: optionalText,
  prompt: optionalText,
});

const decodeTodos = Schema.decodeEffect(Schema.fromJsonString(TodoRecords));
const decodeTodoCommand = Schema.decodeOption(Schema.fromJsonString(TodoCommand));
const decodeHandOver = Schema.decodeOption(Schema.fromJsonString(HandOver));
const decodeItem = Schema.decodeEffect(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const encodeRunIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

// The JSON is one single-quoted shell word, where `'\''` stands for a quote.
const TODO_COMMAND = /hooks\.mjs" todo '([^']*(?:'\\''[^']*)*)'/g;
const HAND_OVER_TOOLS: ReadonlySet<string> = new Set([
  "delegate_task",
  "t3_thread_launch",
  "t3_thread_send",
]);

interface ActRow {
  readonly run_id: RunId;
  readonly ordinal: number;
  readonly type: "command_execution" | "dynamic_tool";
  readonly at_close: 0 | 1 | null;
  readonly tool_name: string | null;
  readonly input: string | null;
}

interface Act {
  readonly kind: BotTodoMessageKind;
  readonly runId: RunId;
  readonly ordinal: number;
  readonly text: string;
  readonly closedOnUserWord: boolean;
}

interface Todo {
  readonly id: string;
  readonly closedTogether: ReadonlySet<string>;
}

function commandActs(row: ActRow, todo: Todo): Act[] {
  return [...(row.input ?? "").matchAll(TODO_COMMAND)].flatMap(([, json = ""]): Act[] => {
    const command = Option.getOrUndefined(decodeTodoCommand(json.replaceAll(`'\\''`, "'")));
    const kind = command && commandKind(command, row, todo);
    if (command === undefined || kind === undefined) return [];
    return [
      {
        kind,
        runId: row.run_id,
        ordinal: row.ordinal,
        text: [command.title, command.text, command.reason].filter(Boolean).join(" "),
        closedOnUserWord: command.byUser === true || command.autoClosed === true,
      },
    ];
  });
}

function commandKind(
  { op, id, status }: typeof TodoCommand.Type,
  row: ActRow,
  todo: Todo,
): BotTodoMessageKind | undefined {
  if (op === "add") return id === todo.id ? "added" : undefined;
  if (op !== "set") return undefined;
  if (status === "review") return id === todo.id ? "result" : undefined;
  return (status === "done" || status === "cancelled") &&
    row.at_close === 1 &&
    todo.closedTogether.has(id)
    ? "closed"
    : undefined;
}

function handOverActs(row: ActRow, todo: Todo): Act[] {
  if (!HAND_OVER_TOOLS.has(resolveT3McpToolId(row.tool_name) ?? "")) return [];
  const input = Option.getOrUndefined(decodeHandOver(row.input ?? ""));
  if (input === undefined) return [];
  const { clientRequestId: requestId } = input;
  if (requestId !== todo.id && !requestId.startsWith(`${todo.id}--`)) return [];
  return [
    {
      kind: "assigned",
      runId: row.run_id,
      ordinal: row.ordinal,
      text: input.task ?? input.message ?? input.prompt ?? "",
      closedOnUserWord: false,
    },
  ];
}

function actsFor(rows: ReadonlyArray<ActRow>, todo: Todo): Act[] {
  const acts = rows.flatMap((row) =>
    row.type === "command_execution" ? commandActs(row, todo) : handOverActs(row, todo),
  );
  const assigned = acts.find(({ kind }) => kind === "assigned");
  return acts.map((act) =>
    act.kind === "assigned" && act !== assigned ? { ...act, kind: "continued" } : act,
  );
}

// A word in these scripts can also hold particles or a whole phrase.
const JOINED_WORDS = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

const comparableWords = (text: string): ReadonlySet<string> =>
  new Set(
    (
      text
        .slice(0, COMPARED_LENGTH)
        .toLowerCase()
        .match(/[\p{L}\p{N}]{2,}/gu) ?? []
    ).flatMap((word) =>
      JOINED_WORDS.test(word)
        ? Array.from({ length: word.length - 1 }, (_, at) => word.slice(at, at + 2))
        : [word],
    ),
  );

interface Message {
  readonly sourceId: string;
  readonly runId: RunId | null;
  readonly ordinal: number;
  readonly byUser: boolean;
  readonly at: string;
  readonly plain: string;
  readonly words: ReadonlySet<string>;
}

function closestMessage(
  words: ReadonlySet<string>,
  messages: ReadonlyArray<Message>,
  least: number,
): Message | undefined {
  let closest: Message | undefined;
  let best = least;
  for (const message of messages) {
    const shared = [...words].filter((word) => message.words.has(word)).length;
    const closeness = shared / (Math.min(words.size, message.words.size) + CLOSENESS_BALLAST);
    if (closeness < best) continue;
    closest = message;
    best = closeness;
  }
  return closest;
}

function messageOfAct(
  act: Act,
  title: string,
  messages: ReadonlyArray<Message>,
): Message | undefined {
  const turn = messages.filter(({ runId }) => runId === act.runId);
  const asked = turn.filter(({ byUser, ordinal }) => byUser && ordinal < act.ordinal);
  const words = comparableWords(`${title} ${act.text}`);
  const notice = closestMessage(
    words,
    turn.filter(({ byUser }) => !byUser),
    NOTICE_CLOSENESS,
  );
  if (act.kind === "result") return notice;
  const request = closestMessage(words, asked, REQUEST_CLOSENESS);
  if (act.kind === "added") return request ?? notice ?? asked.at(-1);
  return request ?? (act.closedOnUserWord ? asked.at(-1) : undefined) ?? notice;
}

type UserMessageItem = Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>;

function userText({ text, context, attachments }: UserMessageItem): string {
  const reply = referencedReply(text, context?.records ?? []);
  const words = replaceComposerContextReferences(
    stripAttachmentOnlyBootstrapPrompt(text),
    ({ contextId, label }) => (contextId === reply?.contextId ? "" : label),
  );
  return words.trim() || attachments.map(({ name }) => name).join(", ");
}

/** A message T3 wrote for the user: a marker line, readable lines, and the same as JSON. */
const MARKED_MESSAGE = /^\[t3-[\w-]+ v\d+\]\n([\s\S]*?)(?:\n\{.*\})?\s*$/;

function excerpt(markdown: string): string {
  const line = Array.from(
    linkLabelText(
      markdownLinksAsText(markdown.replace(MARKED_MESSAGE, "$1"))
        .replace(/^[ \t]*(?:(?:#{1,6}|[-*+]|>)[ \t]+)+/gm, "")
        .replace(/\*\*|`+/g, ""),
    )
      .replace(/\s+/g, " ")
      .trim(),
  );
  return line.length > EXCERPT_LENGTH
    ? `${line
        .slice(0, EXCERPT_LENGTH - 1)
        .join("")
        .trimEnd()}…`
    : line.join("");
}

function messageOf(item: OrchestrationV2TurnItem): Message[] {
  const byUser = writtenByUser(item);
  const text = byUser
    ? item.text
    : item.type === "dynamic_tool"
      ? sentMessageFromToolItem(item)
      : undefined;
  if (text === undefined) return [];
  return [
    {
      sourceId: byUser ? item.messageId : item.id,
      runId: item.runId,
      ordinal: item.ordinal,
      byUser,
      at: DateTime.formatIso(item.startedAt ?? item.updatedAt),
      plain: byUser ? userText(item) : text,
      words: comparableWords(byUser ? stripAttachmentOnlyBootstrapPrompt(text) : text),
    },
  ];
}

export const find = Effect.fn("BotTodoMessages.find")(function* (
  input: FindBotTodoMessagesInput,
  botFolder: Option.Option<string>,
) {
  if (Option.isNone(botFolder)) return [];
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const records = yield* fileSystem
    .readFileString(path.join(botFolder.value, TODO_FILE))
    .pipe(Effect.flatMap(decodeTodos));
  const record = records.find(({ id }) => id === input.todoId);
  if (record === undefined) return [];
  const closedAt = record.closedAt ?? null;
  const todo: Todo = {
    id: record.id,
    // One close stamps one time on a group, everything open under it and the groups it empties.
    closedTogether: new Set(
      closedAt === null ? [] : records.flatMap((it) => (it.closedAt === closedAt ? [it.id] : [])),
    ),
  };

  const { acts, payloads } = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        // A close counts only while it ran at `closedAt`: the user can close a to-do in the app's
        // window before or after the bot does. The close of a group names only the group.
        const rows = yield* sql<ActRow>`
          SELECT
            item.run_id,
            item.ordinal,
            item.type,
            (
              item.updated_at >= ${closedAt}
              AND json_extract(item.payload_json, '$.startedAt') <= ${closedAt}
            ) AS at_close,
            json_extract(item.payload_json, '$.toolName') AS tool_name,
            json_extract(item.payload_json, '$.input') AS input
          FROM orchestration_v2_projection_turn_items item
          JOIN orchestration_v2_projection_runs run ON run.run_id = item.run_id
          WHERE item.thread_id = ${input.threadId}
            AND item.type IN ('command_execution', 'dynamic_tool')
            AND item.status = 'completed'
            AND run.status <> 'rolled_back'
            AND (
              instr(item.payload_json, ${todo.id}) > 0
              OR (
                item.type = 'command_execution'
                AND item.updated_at >= ${closedAt}
                AND instr(item.payload_json, 'hooks.mjs') > 0
                AND json_extract(item.payload_json, '$.startedAt') <= ${closedAt}
              )
            )
          ORDER BY item.ordinal, item.turn_item_id
        `;
        const acts = actsFor(rows, todo);
        const payloads = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json
          FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${input.threadId}
            AND run_id IN (SELECT value FROM json_each(${encodeRunIds(acts.map(({ runId }) => runId))}))
            AND status = 'completed'
            AND (
              type = 'user_message'
              OR (type = 'dynamic_tool' AND instr(payload_json, 'sentMessage') > 0)
            )
          ORDER BY ordinal, turn_item_id
        `;
        return { acts, payloads };
      }),
    )
    .pipe(NodeSqliteClient.readOnly);

  const items = yield* Effect.forEach(payloads, ({ payload_json }) => decodeItem(payload_json));
  const messages = items.flatMap(messageOf);
  const kindsByMessage = new Map<Message, BotTodoMessage["kinds"]>();
  for (const act of acts) {
    const message = messageOfAct(act, record.title ?? record.text, messages);
    if (message === undefined) continue;
    const kinds = kindsByMessage.get(message);
    if (kinds === undefined) kindsByMessage.set(message, [act.kind]);
    else if (!kinds.includes(act.kind)) kindsByMessage.set(message, [...kinds, act.kind]);
  }
  const found: BotTodoMessages = messages.flatMap((message) => {
    const kinds = kindsByMessage.get(message);
    return kinds === undefined
      ? []
      : [{ sourceId: message.sourceId, kinds, at: message.at, excerpt: excerpt(message.plain) }];
  });
  return found;
});
