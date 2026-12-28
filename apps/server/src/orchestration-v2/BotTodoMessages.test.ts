import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as BotTodoMessages from "./BotTodoMessages.ts";
import { ThreadId } from "@t3tools/contracts/baseSchemas";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const threadId = ThreadId.make("bot-env");
const layer = Layer.merge(SqlitePersistence.layerMemory, NodeServices.layer);

const at = (minute: number, second = 0) =>
  `2026-12-20T10:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`;

type Row = Record<string, unknown> & { readonly id: string };

const says = (id: string, minute: number, text: string, createdBy = "user"): Row => ({
  id,
  type: "user_message",
  messageId: `message-${id}`,
  createdBy,
  creationSource: "web",
  inputIntent: "turn_start",
  text,
  attachments: [],
  startedAt: at(minute),
});
const tells = (id: string, minute: number, text: string): Row => ({
  id,
  type: "dynamic_tool",
  toolName: "mcp__t3-code__send_message",
  input: { message: text },
  output: { sentMessage: text, emotion: { label: "happy" }, final: false },
  startedAt: at(minute),
});
const todoCommand = (id: string, minute: number, change: Record<string, unknown>): Row => ({
  id,
  type: "command_execution",
  input: `node "/bot/hooks.mjs" todo '${encodeJson(change).replaceAll("'", `'\\''`)}'`,
  startedAt: at(minute),
  updatedAt: at(minute, 10),
});
const handsOver = (id: string, minute: number, toolName: string, input: object): Row => ({
  id,
  type: "dynamic_tool",
  toolName,
  input,
  output: {},
  startedAt: at(minute),
});

const conversation = Effect.fn("test.conversation")(function* (
  todos: ReadonlyArray<object>,
  turns: ReadonlyArray<{ readonly status?: string; readonly rows: ReadonlyArray<Row> }>,
) {
  const sql = yield* SqlClient.SqlClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bot-todos-" });
  yield* fileSystem.writeFileString(path.join(folder, "TODO.json"), encodeJson(todos));
  let ordinal = 0;
  for (const [index, { status = "completed", rows }] of turns.entries()) {
    const runId = `run-${index + 1}`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
      run_id: runId,
      thread_id: threadId,
      ordinal: index + 1,
      provider: "claudeAgent",
      status,
      requested_at: at(0),
      payload_json: "{}",
    })}`;
    for (const row of rows) {
      ordinal += 1;
      const item = {
        threadId,
        runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        completedAt: null,
        updatedAt: row.startedAt,
        ...row,
      };
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert({
        turn_item_id: item.id,
        thread_id: threadId,
        run_id: runId,
        ordinal,
        type: String(row.type),
        status: item.status,
        updated_at: String(item.updatedAt),
        payload_json: encodeJson(item),
      })}`;
    }
  }
  return (todoId: string) => BotTodoMessages.find({ threadId, todoId }, Option.some(folder));
});

it.effect("lists the messages of a to-do's life, from the request to the close", () =>
  Effect.gen(function* () {
    const find = yield* conversation(
      [
        {
          id: "todo-sort",
          title: "Sort the invoice list by due date",
          text: "It's in the order of creation now",
          closedAt: at(31, 5),
        },
      ],
      [
        {
          rows: [
            says("ask", 1, "Please sort the **invoice list** by due date\n\n- newest first"),
            says("aside", 2, "By the way, will it rain in Lisbon tomorrow?"),
            todoCommand("add", 3, {
              op: "add",
              id: "todo-sort",
              title: "Sort the invoice list by due date",
              text: "It's in the order of creation now",
            }),
            handsOver("delegate", 4, "mcp__t3-code__delegate_task", {
              clientRequestId: "todo-sort",
              task: "In the invoice list, order the rows by due date.",
            }),
            tells("started", 5, "On it, and Lisbon stays dry."),
          ],
        },
        {
          rows: [
            says(
              "more",
              11,
              "The invoice list has to keep its due date order after a refresh too, and after a filter was set or cleared",
            ),
            handsOver("send", 12, "t3-code-direct.t3_thread_send", {
              clientRequestId: "todo-sort--refresh",
              message: "Keep the due date order of the invoice list after a refresh.",
            }),
          ],
        },
        {
          rows: [
            says("wake", 21, "The task to sort the invoice list by due date ended.", "agent"),
            tells("weather", 22, "Rain is coming to Lisbon after all."),
            tells(
              "done",
              23,
              "## Sorted\nThe invoice list is in due date order in 1\\-2 s: [`PR` \\[#12\\]](https://example.com/12)",
            ),
            todoCommand("review", 24, { op: "set", id: "todo-sort", status: "review" }),
          ],
        },
        {
          rows: [
            says(
              "answer",
              30,
              '[t3-answers v1]\n- Merge it now? → Yes\n{"answers":[{"id":1,"answer":"Yes"}]}',
            ),
            todoCommand("close", 31, { op: "set", id: "todo-sort", status: "done", byUser: true }),
            tells("closed", 32, "Closed the invoice list work."),
          ],
        },
      ],
    );

    assert.deepStrictEqual(yield* find("todo-sort"), [
      {
        sourceId: "message-ask",
        kinds: ["added", "assigned"],
        at: at(1),
        excerpt: "Please sort the invoice list by due date newest first",
      },
      {
        sourceId: "message-more",
        kinds: ["continued"],
        at: at(11),
        excerpt:
          "The invoice list has to keep its due date order after a refresh too, and after a filter was set or…",
      },
      {
        sourceId: "done",
        kinds: ["result"],
        at: at(23),
        excerpt: "Sorted The invoice list is in due date order in 1-2 s: PR [#12]",
      },
      {
        sourceId: "message-answer",
        kinds: ["closed"],
        at: at(30),
        excerpt: "Merge it now? → Yes",
      },
    ]);
    assert.deepStrictEqual(yield* find("todo-gone"), []);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("tells of no close that the bot did not do", () =>
  Effect.gen(function* () {
    const todo = (id: string, closedAt: string) => ({ id, text: `Renew the ${id} pass`, closedAt });
    const find = yield* conversation(
      [todo("todo-bus", at(5, 5)), todo("todo-gym", at(5, 5)), todo("todo-pool", at(20))],
      [
        {
          rows: [
            says("ask", 1, "Renew my passes"),
            todoCommand("add-gym", 2, { op: "add", id: "todo-gym", text: "Renew the pass" }),
            todoCommand("add-pool", 3, { op: "add", id: "todo-pool", text: "Renew the pass" }),
            // The user opened this one again later.
            todoCommand("close-gym", 4, { op: "set", id: "todo-gym", status: "done" }),
            // Runs while the app's window closes the other two.
            todoCommand("note", 5, { op: "set", id: "todo-pool", status: "doing" }),
          ],
        },
        {
          rows: [
            says("late", 30, "Renew the todo-pool pass is done"),
            todoCommand("again", 31, { op: "set", id: "todo-pool", status: "done", byUser: true }),
          ],
        },
      ],
    );

    assert.deepStrictEqual(yield* find("todo-bus"), []);
    for (const id of ["todo-gym", "todo-pool"]) {
      assert.deepStrictEqual(
        (yield* find(id)).map(({ sourceId, kinds }) => ({ sourceId, kinds })),
        [{ sourceId: "message-ask", kinds: ["added"] }],
      );
    }
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("lists the close of a group on the to-do that closed with it", () =>
  Effect.gen(function* () {
    const find = yield* conversation(
      [
        { id: "todo-trip", text: "Plan the trip", closedAt: at(3, 5) },
        { id: "todo-hotel", text: "Book a hotel", closedAt: at(3, 5) },
        { id: "todo-train", text: "Book a train", closedAt: at(3, 8) },
      ],
      [
        {
          rows: [
            says("train", 0, "The train is booked"),
            says("all", 2, "All of the trip is planned"),
            todoCommand("close-trip", 3, {
              op: "set",
              id: "todo-trip",
              status: "done",
              autoClosed: true,
            }),
            todoCommand("close-train", 3, { op: "set", id: "todo-train", status: "done" }),
          ],
        },
      ],
    );

    assert.deepStrictEqual(yield* find("todo-hotel"), [
      {
        sourceId: "message-all",
        kinds: ["closed"],
        at: at(2),
        excerpt: "All of the trip is planned",
      },
    ]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("leaves out a to-do with a longer id and a turn that was rolled back", () =>
  Effect.gen(function* () {
    const turn = (name: string, minute: number, todoId: string) => [
      says(name, minute, "Water the plants on the balcony"),
      todoCommand(`add-${name}`, minute + 1, { op: "add", id: todoId, text: "Water the plants" }),
      handsOver(`send-${name}`, minute + 2, "mcp__t3-code__t3_thread_launch", {
        clientRequestId: todoId,
        message: "Water the plants on the balcony",
      }),
    ];
    const find = yield* conversation(
      [
        { id: "todo-1", text: "Water the plants" },
        { id: "todo-10", text: "Water the plants" },
      ],
      [
        { status: "rolled_back", rows: turn("undone", 1, "todo-1") },
        { rows: turn("first", 11, "todo-1") },
        { rows: turn("tenth", 21, "todo-10") },
      ],
    );

    const sources = (todoId: string) =>
      find(todoId).pipe(Effect.map((found) => found.map(({ sourceId }) => sourceId)));
    assert.deepStrictEqual(yield* sources("todo-1"), ["message-first"]);
    assert.deepStrictEqual(yield* sources("todo-10"), ["message-tenth"]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
