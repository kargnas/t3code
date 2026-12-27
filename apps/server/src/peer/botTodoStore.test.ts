// oxlint-disable effecttsgo/node-builtin-import -- SQLite fixture setup and verification require node:sqlite and node:fs/promises.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as TodoStore from "./botTodoStore.ts";

const SCHEMA_SQL = `
CREATE TABLE todos (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES todos(id) DEFERRABLE INITIALLY DEFERRED,
  text TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'doing', 'waiting', 'review', 'done', 'cancelled')),
  due_at TEXT,
  status_at TEXT,
  title TEXT,
  reviewed_at TEXT,
  closed_at TEXT,
  auto_closed INTEGER CHECK (auto_closed = 1),
  auto_close_reason TEXT,
  review_group INTEGER CHECK (review_group = 1)
) STRICT;
CREATE TABLE questions (
  id INTEGER PRIMARY KEY,
  todo_id TEXT REFERENCES todos(id) DEFERRABLE INITIALLY DEFERRED,
  text TEXT NOT NULL,
  options TEXT NOT NULL,
  recommended TEXT,
  reason TEXT,
  asked_at TEXT NOT NULL,
  answer TEXT,
  answered_at TEXT,
  cancelled_at TEXT,
  close_reason TEXT,
  last_reminded_at TEXT
) STRICT;
PRAGMA user_version = 5;
`;

const FIXED_NOW = DateTime.makeUnsafe("2026-12-21T12:00:00.000Z");
const FIXED_NOW_ISO = DateTime.formatIso(FIXED_NOW);
const ARCHIVED_OLD_ISO = DateTime.formatIso(DateTime.subtract(FIXED_NOW, { days: 10 }));

const makeTempBotDir = Effect.acquireRelease(
  Effect.promise(async () =>
    NodeFSP.realpath(await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-bot-todos-"))),
  ),
  (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
);

const closeTodos = (dir: string, ...todoIds: ReadonlyArray<string>) =>
  Effect.promise(() => TodoStore.closeTodos(dir, todoIds, FIXED_NOW));

describe("closeTodos", () => {
  it.effect(
    "closes single items, 3-level nested reviewGroups, bubbles auto-close, cancels linked questions, and mirrors TODO.json in SQLite mode",
    () =>
      Effect.gen(function* () {
        const dir = yield* makeTempBotDir;
        const workspaceDir = NodePath.join(dir, "workspace");
        yield* Effect.promise(() => NodeFSP.mkdir(workspaceDir, { recursive: true, mode: 0o700 }));
        const sqlitePath = NodePath.join(workspaceDir, "bot.sqlite");
        const db = new NodeSqlite.DatabaseSync(sqlitePath);
        try {
          db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
          db.exec(SCHEMA_SQL);
          const insertTodo = db.prepare(
            "INSERT INTO todos (id, parent_id, text, status, due_at, status_at, title, reviewed_at, closed_at, auto_closed, auto_close_reason, review_group) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          );
          insertTodo.run(
            "todo-solo",
            null,
            "Standalone review",
            "review",
            null,
            FIXED_NOW_ISO,
            "Solo",
            FIXED_NOW_ISO,
            null,
            null,
            null,
            null,
          );
          insertTodo.run(
            "rg-l1",
            null,
            "Level 1",
            "review",
            null,
            FIXED_NOW_ISO,
            "L1",
            FIXED_NOW_ISO,
            null,
            null,
            null,
            1,
          );
          insertTodo.run(
            "rg-l2-a",
            "rg-l1",
            "Level 2A",
            "review",
            null,
            FIXED_NOW_ISO,
            "L2A",
            FIXED_NOW_ISO,
            null,
            null,
            null,
            1,
          );
          insertTodo.run(
            "rg-l3-a",
            "rg-l2-a",
            "Level 3A",
            "review",
            null,
            FIXED_NOW_ISO,
            "L3A",
            FIXED_NOW_ISO,
            null,
            null,
            null,
            1,
          );
          insertTodo.run(
            "item-3a-1",
            "rg-l3-a",
            "Leaf 1",
            "review",
            null,
            FIXED_NOW_ISO,
            "Leaf 1",
            FIXED_NOW_ISO,
            null,
            null,
            null,
            null,
          );
          insertTodo.run(
            "item-3a-2",
            "rg-l3-a",
            "Leaf 2",
            "review",
            null,
            FIXED_NOW_ISO,
            "Leaf 2",
            FIXED_NOW_ISO,
            null,
            null,
            null,
            null,
          );
          insertTodo.run(
            "rg-l2-b",
            "rg-l1",
            "Level 2B",
            "review",
            null,
            FIXED_NOW_ISO,
            "L2B",
            FIXED_NOW_ISO,
            null,
            null,
            null,
            1,
          );
          insertTodo.run(
            "item-2b-1",
            "rg-l2-b",
            "Leaf B1",
            "review",
            null,
            FIXED_NOW_ISO,
            "Leaf B1",
            FIXED_NOW_ISO,
            null,
            null,
            null,
            null,
          );
          insertTodo.run(
            "todo-archived",
            null,
            "Archived old done",
            "done",
            null,
            ARCHIVED_OLD_ISO,
            "Old",
            ARCHIVED_OLD_ISO,
            ARCHIVED_OLD_ISO,
            null,
            null,
            null,
          );

          db.prepare(
            "INSERT INTO questions (id, todo_id, text, options, recommended, reason, asked_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          ).run(
            1,
            "todo-solo",
            "Need confirm?",
            JSON.stringify(["Yes", "No"]),
            "Yes",
            null,
            FIXED_NOW_ISO,
          );
        } finally {
          db.close();
        }

        const readJson = (file: string) =>
          Effect.promise(async () =>
            JSON.parse(await NodeFSP.readFile(NodePath.join(dir, file), "utf8")),
          );

        expect(yield* closeTodos(dir, "todo-solo")).toEqual(["todo-solo"]);

        const todosAfter1 = (yield* readJson("TODO.json")) as Array<Record<string, unknown>>;
        const soloRecord = todosAfter1.find((item) => item.id === "todo-solo");
        expect(soloRecord?.status).toBe("done");
        expect(soloRecord?.closedAt).toBe(FIXED_NOW_ISO);
        expect(soloRecord?.autoClosed).toBeUndefined();
        expect(soloRecord?.reviewedAt).toBeUndefined();
        expect(todosAfter1.some((item) => item.id === "todo-archived")).toBe(false);

        const questionsAfter1 = (yield* readJson("QUESTIONS.json")) as {
          version: number;
          questions: Array<Record<string, unknown>>;
        };
        expect(questionsAfter1.version).toBe(1);
        expect(questionsAfter1.questions[0]?.status).toBe("cancelled");

        expect(yield* closeTodos(dir, "item-3a-1")).toEqual(["item-3a-1"]);

        expect(new Set(yield* closeTodos(dir, "item-3a-2"))).toEqual(
          new Set(["item-3a-2", "rg-l3-a", "rg-l2-a"]),
        );

        const todosAfter3 = (yield* readJson("TODO.json")) as Array<Record<string, unknown>>;
        expect(todosAfter3.find((item) => item.id === "rg-l3-a")?.status).toBe("done");
        expect(todosAfter3.find((item) => item.id === "rg-l2-a")?.status).toBe("done");
        expect(todosAfter3.find((item) => item.id === "rg-l1")?.status).toBe("review");

        expect(new Set(yield* closeTodos(dir, "rg-l2-b"))).toEqual(
          new Set(["rg-l2-b", "item-2b-1", "rg-l1"]),
        );

        const todosAfter4 = (yield* readJson("TODO.json")) as Array<Record<string, unknown>>;
        for (const id of ["rg-l1", "rg-l2-b", "item-2b-1"]) {
          expect(todosAfter4.find((item) => item.id === id)?.status).toBe("done");
        }

        expect(yield* closeTodos(dir, "rg-l1", "todo-solo")).toEqual([]);
      }),
  );

  it.effect("mirrors when a to-do was added and last worked on once the store keeps them", () =>
    Effect.gen(function* () {
      const dir = yield* makeTempBotDir;
      const workspaceDir = NodePath.join(dir, "workspace");
      yield* Effect.promise(() => NodeFSP.mkdir(workspaceDir, { recursive: true, mode: 0o700 }));
      const db = new NodeSqlite.DatabaseSync(NodePath.join(workspaceDir, "bot.sqlite"));
      try {
        db.exec(SCHEMA_SQL);
        db.exec("ALTER TABLE todos ADD COLUMN created_at TEXT;");
        db.exec("ALTER TABLE todos ADD COLUMN worked_at TEXT;");
        const insertTodo = db.prepare(
          "INSERT INTO todos (id, text, status, created_at, worked_at) VALUES (?, ?, ?, ?, ?)",
        );
        insertTodo.run("todo-timed", "Timed", "doing", ARCHIVED_OLD_ISO, FIXED_NOW_ISO);
        insertTodo.run("todo-untimed", "Untimed", "open", null, null);
        insertTodo.run("todo-review", "Review", "review", ARCHIVED_OLD_ISO, null);
      } finally {
        db.close();
      }

      yield* closeTodos(dir, "todo-review");

      const todos = (yield* Effect.promise(async () =>
        JSON.parse(await NodeFSP.readFile(NodePath.join(dir, "TODO.json"), "utf8")),
      )) as Array<Record<string, unknown>>;
      const timesOf = (id: string) => {
        const record = todos.find((item) => item.id === id);
        return [record?.createdAt, record?.workedAt];
      };
      expect(timesOf("todo-timed")).toEqual([ARCHIVED_OLD_ISO, FIXED_NOW_ISO]);
      expect(timesOf("todo-untimed")).toEqual([undefined, undefined]);
      expect(timesOf("todo-review")).toEqual([ARCHIVED_OLD_ISO, undefined]);
    }),
  );

  it.effect(
    "closes nested reviewGroups atomically in JSON-only mode when bot.sqlite is absent",
    () =>
      Effect.gen(function* () {
        const dir = yield* makeTempBotDir;
        const todoPath = NodePath.join(dir, "TODO.json");
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            todoPath,
            JSON.stringify(
              [
                {
                  id: "rg-1",
                  parentId: null,
                  title: "Group 1",
                  text: "Group 1",
                  status: "review",
                  dueAt: null,
                  reviewGroup: true,
                  reviewedAt: "2026-12-21T01:00:00.000Z",
                },
                {
                  id: "rg-2",
                  parentId: "rg-1",
                  title: "Group 2",
                  text: "Group 2",
                  status: "review",
                  dueAt: null,
                  reviewGroup: true,
                },
                {
                  id: "leaf-1",
                  parentId: "rg-2",
                  title: "Leaf 1",
                  text: "Leaf 1",
                  status: "review",
                  dueAt: null,
                },
                {
                  id: "leaf-2",
                  parentId: "rg-2",
                  title: "Leaf 2",
                  text: "Leaf 2",
                  status: "review",
                  dueAt: null,
                },
              ],
              null,
              2,
            ),
            "utf8",
          ),
        );

        expect(yield* closeTodos(dir, "leaf-1")).toEqual(["leaf-1"]);
        expect(new Set(yield* closeTodos(dir, "leaf-2"))).toEqual(
          new Set(["leaf-2", "rg-2", "rg-1"]),
        );

        const updated = (yield* Effect.promise(async () =>
          JSON.parse(await NodeFSP.readFile(todoPath, "utf8")),
        )) as Array<Record<string, unknown>>;
        for (const item of updated) {
          expect(item.status).toBe("done");
          expect(item.closedAt).toBe(FIXED_NOW_ISO);
          expect(item.reviewedAt).toBeUndefined();
        }
      }),
  );

  it("fails with its reason when the bot folder is missing", () =>
    expect(
      TodoStore.closeTodos(NodePath.join(NodeOS.tmpdir(), "t3-no-bot"), ["todo-1"], FIXED_NOW),
    ).rejects.toMatchObject({ reason: "bot_folder_unavailable" }));
});
