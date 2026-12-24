// oxlint-disable effecttsgo/node-builtin-import -- node:sqlite transactions and atomic mirror writes require synchronous filesystem and SQLite APIs.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import { checkDirectory } from "./botDocuments.ts";
import {
  BotCloseTodosError,
  type BotCloseTodosInput,
  type BotCloseTodosResult,
} from "@t3tools/contracts/botSync";

const TODO_CLOSED_QUESTION_REASON = "연결된 할 일이 닫혔습니다.";
const isBotCloseTodosError = Schema.is(BotCloseTodosError);

const isOpenStatus = (status: string): boolean => status !== "done" && status !== "cancelled";

const isMissingEntry = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

interface SqliteTodoRow {
  readonly id: string;
  readonly parent_id: string | null;
  readonly text: string;
  readonly status: string;
  readonly due_at: string | null;
  readonly status_at: string | null;
  readonly title: string | null;
  readonly reviewed_at: string | null;
  readonly closed_at: string | null;
  readonly auto_closed: number | null;
  readonly auto_close_reason: string | null;
  readonly review_group: number | null;
  readonly created_at: string | null;
  readonly worked_at: string | null;
}

interface SqliteQuestionRow {
  readonly id: number;
  readonly text: string;
  readonly options: string;
  readonly recommended: string | null;
  readonly reason: string | null;
  readonly answer: string | null;
  readonly asked_at: string;
  readonly answered_at: string | null;
  readonly cancelled_at: string | null;
  readonly close_reason: string | null;
}

function writeAtomicallySync(filePath: string, contents: string, mode: number): void {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${NodeCrypto.randomUUID()}.tmp`;
  try {
    NodeFS.writeFileSync(tempPath, contents, { flag: "wx", mode, flush: true });
    NodeFS.renameSync(tempPath, filePath);
  } finally {
    NodeFS.rmSync(tempPath, { force: true });
  }
}

function isRegularSingleLinkFile(filePath: string): NodeFS.Stats | null {
  try {
    const stat = NodeFS.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      throw new BotCloseTodosError({ reason: "todo_store_invalid" });
    }
    return stat;
  } catch (error) {
    if (isBotCloseTodosError(error)) throw error;
    if (isMissingEntry(error)) return null;
    throw new BotCloseTodosError({ reason: "todo_store_invalid", cause: error });
  }
}

/**
 * Computes closed status transitions for a to-do tree: marks requested open ids and all open
 * descendants as `done`, then bubbles empty `reviewGroup` ancestors to `done` (or `cancelled`
 * when every direct child is `cancelled`).
 */
function computeClosedStatuses(
  items: ReadonlyArray<{
    readonly id: string;
    readonly parentId: string | null;
    readonly status: string;
    readonly reviewGroup: boolean;
  }>,
  requestedIds: ReadonlyArray<string>,
): Map<string, "done" | "cancelled"> {
  const statusById = new Map<string, string>();
  const parentById = new Map<string, string | null>();
  const reviewGroups = new Set<string>();
  const childrenByParent = new Map<string, string[]>();

  for (const item of items) {
    statusById.set(item.id, item.status);
    parentById.set(item.id, item.parentId);
    if (item.reviewGroup) reviewGroups.add(item.id);
    if (item.parentId !== null) {
      const siblings = childrenByParent.get(item.parentId);
      if (siblings) siblings.push(item.id);
      else childrenByParent.set(item.parentId, [item.id]);
    }
  }

  const changed = new Map<string, "done" | "cancelled">();
  const markDown = (startId: string) => {
    const stack = [startId];
    const visited = new Set<string>();
    while (stack.length > 0) {
      const currentId = stack.pop()!;
      if (visited.has(currentId)) continue;
      visited.add(currentId);
      const currentStatus = statusById.get(currentId);
      if (currentStatus === undefined || !isOpenStatus(currentStatus)) continue;
      statusById.set(currentId, "done");
      changed.set(currentId, "done");
      const children = childrenByParent.get(currentId);
      if (children) {
        for (const childId of children) stack.push(childId);
      }
    }
  };

  for (const id of requestedIds) markDown(id);
  if (changed.size === 0) return changed;

  const initialClosed = Array.from(changed.keys());
  for (const id of initialClosed) {
    const visitedAncestors = new Set<string>([id]);
    let parentId = parentById.get(id) ?? null;
    while (parentId !== null && !visitedAncestors.has(parentId)) {
      visitedAncestors.add(parentId);
      const parentStatus = statusById.get(parentId);
      if (
        parentStatus === undefined ||
        !isOpenStatus(parentStatus) ||
        !reviewGroups.has(parentId)
      ) {
        break;
      }
      const kids = childrenByParent.get(parentId) ?? [];
      if (kids.length === 0 || kids.some((kidId) => isOpenStatus(statusById.get(kidId) ?? ""))) {
        break;
      }
      const nextParentStatus: "done" | "cancelled" = kids.every(
        (kidId) => statusById.get(kidId) === "cancelled",
      )
        ? "cancelled"
        : "done";
      statusById.set(parentId, nextParentStatus);
      changed.set(parentId, nextParentStatus);
      parentId = parentById.get(parentId) ?? null;
    }
  }

  return changed;
}

function shownSqliteTodo(row: SqliteTodoRow): Record<string, unknown> {
  const item: Record<string, unknown> = {
    id: row.id,
    parentId: row.parent_id,
    text: row.text,
    status: row.status,
    dueAt: row.due_at,
  };
  if (row.title !== null) item.title = row.title;
  if (!isOpenStatus(row.status) && row.closed_at !== null) {
    item.closedAt = row.closed_at;
  } else if (row.status === "review" && row.reviewed_at !== null) {
    item.reviewedAt = row.reviewed_at;
  }
  if (row.auto_closed === 1) {
    item.autoClosed = true;
    if (row.auto_close_reason !== null) item.autoCloseReason = row.auto_close_reason;
  }
  if (row.review_group === 1) item.reviewGroup = true;
  if (row.created_at !== null) item.createdAt = row.created_at;
  if (row.worked_at !== null) item.workedAt = row.worked_at;
  return item;
}

function closeTodosInSqlite(
  root: string,
  sqlitePath: string,
  todoIds: ReadonlyArray<string>,
  now: DateTime.Utc,
): ReadonlyArray<string> {
  const db = new NodeSqlite.DatabaseSync(sqlitePath);
  try {
    db.exec("PRAGMA busy_timeout = 3000;");
    db.exec("PRAGMA foreign_keys = ON;");

    const columns = new Set(
      (
        db.prepare("PRAGMA table_info(todos)").all() as ReadonlyArray<{
          readonly name?: unknown;
        }>
      ).flatMap((col) => (typeof col.name === "string" ? [col.name] : [])),
    );
    if (!columns.has("id") || !columns.has("status") || !columns.has("parent_id")) {
      throw new BotCloseTodosError({ reason: "todo_store_invalid" });
    }
    const hasColumn = (name: string) => columns.has(name);
    const hasQuestionsTable =
      db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'questions'")
        .get() !== undefined;

    db.exec("BEGIN IMMEDIATE;");
    try {
      const selectCols = [
        "id",
        "parent_id",
        "text",
        "status",
        "due_at",
        hasColumn("status_at") ? "status_at" : "NULL AS status_at",
        hasColumn("title") ? "title" : "NULL AS title",
        hasColumn("reviewed_at") ? "reviewed_at" : "NULL AS reviewed_at",
        hasColumn("closed_at") ? "closed_at" : "NULL AS closed_at",
        hasColumn("auto_closed") ? "auto_closed" : "NULL AS auto_closed",
        hasColumn("auto_close_reason") ? "auto_close_reason" : "NULL AS auto_close_reason",
        hasColumn("review_group") ? "review_group" : "NULL AS review_group",
        hasColumn("created_at") ? "created_at" : "NULL AS created_at",
        hasColumn("worked_at") ? "worked_at" : "NULL AS worked_at",
      ].join(", ");

      const readAllRows = () =>
        db
          .prepare(`SELECT ${selectCols} FROM todos ORDER BY rowid`)
          .all() as unknown as SqliteTodoRow[];

      const rows = readAllRows();
      const changes = computeClosedStatuses(
        rows.map((row) => ({
          id: row.id,
          parentId: row.parent_id,
          status: row.status,
          reviewGroup: row.review_group === 1,
        })),
        todoIds,
      );

      const at = DateTime.formatIso(now);
      const setParts = ["status = ?"];
      if (hasColumn("status_at")) setParts.push("status_at = ?");
      if (hasColumn("closed_at")) setParts.push("closed_at = ?");
      const updateTodo = db.prepare(`UPDATE todos SET ${setParts.join(", ")} WHERE id = ?`);

      const cancelQuestion = hasQuestionsTable
        ? db.prepare(
            "UPDATE questions SET cancelled_at = ?, close_reason = ? WHERE todo_id = ? AND answer IS NULL AND cancelled_at IS NULL",
          )
        : null;

      let questionsChanged = false;
      for (const [id, nextStatus] of changes) {
        const params: Array<string> = [nextStatus];
        if (hasColumn("status_at")) params.push(at);
        if (hasColumn("closed_at")) params.push(at);
        params.push(id);
        updateTodo.run(...params);

        if (cancelQuestion !== null) {
          const result = cancelQuestion.run(at, TODO_CLOSED_QUESTION_REASON, id);
          if (Number(result.changes) > 0) questionsChanged = true;
        }
      }

      const cutoffIso = DateTime.formatIso(DateTime.subtract(now, { days: 7 }));
      const exportedTodos = readAllRows()
        .filter((row) => {
          if (isOpenStatus(row.status)) return true;
          return typeof row.status_at === "string" && row.status_at >= cutoffIso;
        })
        .map(shownSqliteTodo);
      writeAtomicallySync(
        NodePath.join(root, "TODO.json"),
        `${JSON.stringify(exportedTodos, null, 2)}\n`,
        0o600,
      );

      if (questionsChanged && hasQuestionsTable) {
        const questionRows = db
          .prepare(
            "SELECT id, text, options, recommended, reason, answer, asked_at, answered_at, cancelled_at, close_reason FROM questions WHERE (answer IS NULL AND cancelled_at IS NULL) OR coalesce(answered_at, cancelled_at) >= ? ORDER BY id",
          )
          .all(cutoffIso) as unknown as SqliteQuestionRow[];
        const exportedQuestions = questionRows.map((row) => ({
          id: row.id,
          text: row.text,
          options: JSON.parse(row.options) as unknown,
          recommended: row.recommended,
          reason: row.reason,
          status:
            row.cancelled_at !== null ? "cancelled" : row.answer !== null ? "answered" : "pending",
          answer: row.answer,
          askedAt: row.asked_at,
          resolvedAt: row.answered_at ?? row.cancelled_at,
          closeReason: row.close_reason,
        }));
        writeAtomicallySync(
          NodePath.join(root, "QUESTIONS.json"),
          `${JSON.stringify({ version: 1, questions: exportedQuestions }, null, 2)}\n`,
          0o600,
        );
      }

      db.exec("COMMIT;");
      return [...changes.keys()];
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK;");
      throw error;
    }
  } finally {
    db.close();
  }
}

function closeTodosInJsonFile(
  todoJsonPath: string,
  todoIds: ReadonlyArray<string>,
  now: DateTime.Utc,
): ReadonlyArray<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(NodeFS.readFileSync(todoJsonPath, "utf8"));
  } catch (error) {
    throw new BotCloseTodosError({ reason: "todo_store_invalid", cause: error });
  }
  if (!Array.isArray(parsed)) {
    throw new BotCloseTodosError({ reason: "todo_store_invalid" });
  }
  const records: Array<Record<string, unknown>> = [];
  for (const entry of parsed) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      Array.isArray(entry) ||
      typeof (entry as { id?: unknown }).id !== "string" ||
      typeof (entry as { status?: unknown }).status !== "string"
    ) {
      throw new BotCloseTodosError({ reason: "todo_store_invalid" });
    }
    records.push(entry as Record<string, unknown>);
  }

  const changes = computeClosedStatuses(
    records.map((record) => ({
      id: record.id as string,
      parentId: typeof record.parentId === "string" ? record.parentId : null,
      status: record.status as string,
      reviewGroup: record.reviewGroup === true,
    })),
    todoIds,
  );
  if (changes.size === 0) return [];

  const at = DateTime.formatIso(now);
  const updated = records.map((record) => {
    const nextStatus = changes.get(record.id as string);
    if (nextStatus === undefined) return record;
    const { reviewedAt: _reviewedAt, ...rest } = record;
    return {
      ...rest,
      status: nextStatus,
      closedAt: at,
    };
  });
  writeAtomicallySync(todoJsonPath, `${JSON.stringify(updated, null, 2)}\n`, 0o600);
  return [...changes.keys()];
}

async function closeTodosInBotFolder(
  root: string,
  todoIds: ReadonlyArray<string>,
  now: DateTime.Utc,
): Promise<ReadonlyArray<string>> {
  const uniqueIds = Array.from(new Set(todoIds));
  if (uniqueIds.length === 0) return [];

  await checkDirectory(root).catch((error) => {
    throw new BotCloseTodosError({ reason: "bot_folder_unavailable", cause: error });
  });

  const workspaceDir = NodePath.join(root, "workspace");
  const sqlitePath = NodePath.join(workspaceDir, "bot.sqlite");
  const workspaceExists = await NodeFSP.lstat(workspaceDir)
    .then((stat) => stat.isDirectory())
    .catch((error: unknown) => {
      if (isMissingEntry(error)) return false;
      throw new BotCloseTodosError({ reason: "todo_store_invalid", cause: error });
    });

  if (workspaceExists) {
    await checkDirectory(workspaceDir).catch((error) => {
      throw new BotCloseTodosError({ reason: "todo_store_invalid", cause: error });
    });
    if (isRegularSingleLinkFile(sqlitePath) !== null) {
      return closeTodosInSqlite(root, sqlitePath, uniqueIds, now);
    }
  }

  const todoJsonPath = NodePath.join(root, "TODO.json");
  if (isRegularSingleLinkFile(todoJsonPath) === null) {
    throw new BotCloseTodosError({ reason: "todo_store_missing" });
  }
  return closeTodosInJsonFile(todoJsonPath, uniqueIds, now);
}

export class BotTodoService extends Context.Service<
  BotTodoService,
  {
    readonly closeTodos: (
      input: BotCloseTodosInput,
    ) => Effect.Effect<BotCloseTodosResult, BotCloseTodosError>;
  }
>()("t3/peer/BotTodoService") {}

export function makeForBotFolder(
  botFolder: Effect.Effect<Option.Option<string>>,
): BotTodoService["Service"] {
  const closeTodos = Effect.fn("BotTodoService.closeTodos")(function* (input: BotCloseTodosInput) {
    const folderOption = yield* botFolder;
    if (Option.isNone(folderOption)) {
      return yield* new BotCloseTodosError({ reason: "bot_folder_unavailable" });
    }
    const now = yield* DateTime.now;
    const closedIds = yield* Effect.tryPromise({
      try: () => closeTodosInBotFolder(folderOption.value, input.todoIds, now),
      catch: (cause) =>
        isBotCloseTodosError(cause)
          ? cause
          : new BotCloseTodosError({ reason: "write_failed", cause }),
    });
    return { closedIds: [...closedIds] };
  });

  return BotTodoService.of({ closeTodos });
}

export const layer = Layer.effect(
  BotTodoService,
  Effect.gen(function* () {
    const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
    return makeForBotFolder(managedFolders.botFolder);
  }),
);
