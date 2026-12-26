// oxlint-disable effecttsgo/node-builtin-import -- a node:sqlite transaction that also writes the mirror needs synchronous file APIs.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { checkFile, writeAtomicallySync } from "./botDocuments.ts";
import { findSqlite } from "./botSqliteSnapshot.ts";
import {
  BOT_ANSWERS_MARKER,
  BOT_QUESTION_IGNORED,
  BotIgnoreQuestionError,
  BotQuestionId,
} from "@t3tools/contracts/botSync";

export const QUESTIONS_FILE = "QUESTIONS.json";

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

/** The question list as the bot's own hook writes it: what is open, and what closed within a week. */
export function exportQuestions(db: NodeSqlite.DatabaseSync, now: DateTime.Utc): string {
  const rows = db
    .prepare(
      "SELECT id, text, options, recommended, reason, answer, asked_at, answered_at, cancelled_at, close_reason FROM questions WHERE (answer IS NULL AND cancelled_at IS NULL) OR coalesce(answered_at, cancelled_at) >= ? ORDER BY id",
    )
    .all(DateTime.formatIso(DateTime.subtract(now, { days: 7 }))) as unknown as SqliteQuestionRow[];
  const questions = rows.map((row) => ({
    id: row.id,
    text: row.text,
    options: JSON.parse(row.options) as unknown,
    recommended: row.recommended,
    reason: row.reason,
    status: row.cancelled_at !== null ? "cancelled" : row.answer !== null ? "answered" : "pending",
    answer: row.answer,
    askedAt: row.asked_at,
    resolvedAt: row.answered_at ?? row.cancelled_at,
    closeReason: row.close_reason,
  }));
  return `${JSON.stringify({ version: 1, questions }, null, 2)}\n`;
}

const isQuestionList = Schema.is(
  Schema.Struct({
    version: Schema.Literal(1),
    questions: Schema.Array(Schema.Struct({ id: BotQuestionId, status: Schema.String })),
  }),
);

const sameId = (left: BotQuestionId, right: BotQuestionId) => String(left) === String(right);

const unreadable = (cause?: unknown): never => {
  throw new BotIgnoreQuestionError({ reason: "question_list_unreadable", cause });
};

const reading = <A>(read: () => A): A => {
  try {
    return read();
  } catch (cause) {
    return unreadable(cause);
  }
};

function ignoreInSqlite(
  root: string,
  sqlitePath: string,
  questionId: BotQuestionId,
  now: DateTime.Utc,
): boolean {
  const db = new NodeSqlite.DatabaseSync(sqlitePath);
  try {
    db.exec("PRAGMA busy_timeout = 3000;");
    const close = reading(() =>
      db.prepare(
        "UPDATE questions SET close_reason = ?, cancelled_at = ? WHERE id = ? AND answer IS NULL AND cancelled_at IS NULL",
      ),
    );
    db.exec("BEGIN IMMEDIATE;");
    try {
      const { changes } = close.run(BOT_QUESTION_IGNORED, DateTime.formatIso(now), questionId);
      // Also without a change: a client that still shows the question has read an old mirror.
      const contents = reading(() => exportQuestions(db, now));
      writeAtomicallySync(NodePath.join(root, QUESTIONS_FILE), contents, 0o600);
      db.exec("COMMIT;");
      return Number(changes) > 0;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK;");
      throw error;
    }
  } finally {
    db.close();
  }
}

function ignoreInFile(file: string, questionId: BotQuestionId, now: DateTime.Utc): boolean {
  const list = reading((): unknown => JSON.parse(NodeFS.readFileSync(file, "utf8")));
  if (!isQuestionList(list)) return unreadable();
  const open = list.questions.find(
    ({ id, status }) => status === "pending" && sameId(id, questionId),
  );
  if (open === undefined) return false;
  const closed = {
    ...open,
    status: "cancelled",
    resolvedAt: DateTime.formatIso(now),
    closeReason: BOT_QUESTION_IGNORED,
  };
  const questions = list.questions.map((question) => (question === open ? closed : question));
  writeAtomicallySync(file, `${JSON.stringify({ ...list, questions }, null, 2)}\n`, 0o600);
  return true;
}

/** Closes a question as ignored, and returns whether it was still open. */
export async function ignoreQuestion(
  root: string,
  questionId: BotQuestionId,
  now: DateTime.Utc,
): Promise<boolean> {
  const sqlitePath = await findSqlite(root).catch(unreadable);
  if (sqlitePath !== null) return ignoreInSqlite(root, sqlitePath, questionId, now);
  const file = NodePath.join(root, QUESTIONS_FILE);
  return (await checkFile(file).catch(unreadable)) && ignoreInFile(file, questionId, now);
}

const decodeAnswers = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ answers: Schema.Array(Schema.Struct({ id: BotQuestionId })) }),
  ),
);

export function answersQuestion(message: string, questionId: BotQuestionId): boolean {
  const lines = message.trimEnd().split("\n");
  if (lines[0] !== BOT_ANSWERS_MARKER) return false;
  return Option.match(decodeAnswers(lines.at(-1)), {
    onNone: () => false,
    onSome: ({ answers }) => answers.some(({ id }) => sameId(id, questionId)),
  });
}
