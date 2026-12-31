import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { mSource } from "gt-i18n";
import { describe, expect, it, vi } from "vite-plus/test";

import { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import {
  BOT_CODING_UNGROUPED_REPO_KEY,
  BOT_DELETED_TODOS_MARKER,
  BOT_SETTLED_AGENT_LIMIT,
  BOT_SETTLED_AGENT_MAX_AGE_MS,
  BOT_TODO_SUMMARY_ORDER,
  BOT_TODO_UNDO_SECONDS,
  appendBotTodoMention,
  applyPendingBotTodoCloses,
  applyPendingBotTodoDeletes,
  botAgentGroup,
  botAnswersAwaitRecord,
  botListRevision,
  botQuestionAnswer,
  botQuestionAnswers,
  botQuestionOutcome,
  botQuestionOutcomeText,
  botQuestionDraftsAtom,
  botQuestionIgnoreErrorText,
  botQuestionMessageStep,
  botQuestionRows,
  botQuestionsByMessage,
  botQuestionsWaiting,
  botSentQuestionDraftsAtom,
  botTaskAgent,
  botThreadAgent,
  botTodoCloseErrorsAtom,
  botTodoCloseErrorText,
  botTodoFileRevisionAtom,
  botTodoHeldClosesAtom,
  botTodoOpenDescendantCount,
  botTodoRowKey,
  botTodoPendingClosesAtom,
  botTodoPendingDeletesAtom,
  botTodoShowsTimes,
  canCloseBotTodo,
  canDeleteBotTodo,
  collectBotTodosToClose,
  collectBotTodosToDelete,
  collectReopenedRemoteTaskIds,
  countBotTodos,
  countBotTodoSummary,
  countClosedBotTodosInTrees,
  countReviewBotTodos,
  countReviewBotTodosInTrees,
  createBotQuestionIgnore,
  createBotTodoCloser,
  createBotTodoDeleteBatcher,
  deriveBotReviewSection,
  droppedBotAnswerKeys,
  findBotTodoMessage,
  findReviewBotTodo,
  formatBotDeletedTodos,
  formatBotQuestionAnswers,
  groupBotAgentsByRepository,
  hasOpenBotTodoRegroup,
  isBotDeletedTodosMessage,
  isBotLaunchedThread,
  isBotRemoteDelegatedThread,
  isBotTodoCollapsed,
  isBotTodoCollapsedByDefault,
  openBotTodoCount,
  parseBotDeletedTodosMessage,
  parseBotQuestionGroups,
  selectOfflineSyncedAgents,
  parseBotTodoRuns,
  parseBotTodoTree,
  partitionBotSettledAgents,
  partitionBotTodoChildren,
  resolveBotTodoRowPresentation,
  resolveClosedTodoGroupRowPresentation,
  requestBotTodoRegroup,
  reviewBotTodoCount,
  sendBotQuestionAnswers,
  toggleCollapsedBotCodingRepo,
  totalBotTodoCount,
  visibleBotTodoRows,
  type BotCodingRepoProject,
  type BotTodoRow,
  type BotQueuedRunCandidate,
  type BotQuestion,
  type BotQuestionDraft,
  type BotReviewNode,
  type BotTodo,
  type BotTodoTree,
  withBotAnswersSent,
  withBotQuestionDraft,
  withoutBotAnswersSent,
} from "./botWork.ts";
import { threadKey } from "./entities.ts";
import { presentThreadShell } from "./models.ts";
import { v2MessageRow, v2Projection, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import type { AtomCommandResult } from "./runtime.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE, type EnvironmentThreadState } from "./threadState.ts";
import { deriveThreadSubagentsOverview } from "./threadSubagents.ts";
import {
  BOT_ANSWERS_MARKER,
  BotCloseTodosError,
  BotIgnoreQuestionError,
  type BotPeerWorkSnapshot,
  type BotQuestionsChange,
  type BotSyncedCodingAgent,
} from "@t3tools/contracts/botSync";
import type { BotTodoMessages } from "@t3tools/contracts/botTodoMessages";
import {
  botThreadId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2RunStatus,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

const todo = (
  id: string,
  status: string,
  parentId: string | null = null,
  extra: {
    readonly title?: string;
    readonly text?: string;
    readonly closedAt?: string | null;
    readonly statusAt?: string | null;
    readonly autoClosed?: boolean | null;
    readonly autoCloseReason?: string | null;
    readonly reviewGroup?: boolean | null;
    readonly reviewedAt?: string | null;
    readonly createdAt?: string | null;
    readonly workedAt?: string | null;
  } = {},
) => ({ id, parentId, text: `text of ${id}`, status, dueAt: null, ...extra });

const ids = (trees: ReadonlyArray<BotTodo>) => trees.map((tree) => tree.id);

const closeAllIds = (tree: BotTodoTree) => tree.review.flatMap(collectBotTodosToClose);
const listOf = (...records: ReadonlyArray<ReturnType<typeof todo>>) =>
  parseBotTodoTree(JSON.stringify(records))!;

const NONE: ReadonlySet<string> = new Set();

/** Each row of the section as `id (what closing it sends)`, indented under the box it is in. */
const reviewOutline = (nodes: ReadonlyArray<BotReviewNode>, indent = ""): string[] =>
  nodes.flatMap((node) => {
    if (node.kind === "held") return [`${indent}undo ${node.held.todoIds.join(" ")}`];
    if (node.kind === "completed") return [`${indent}${node.count} completed`];
    const name = node.branch ? `[${node.todo.id}]` : node.todo.id;
    const under = node.under === null ? "" : ` under ${node.under}`;
    return [
      `${indent}${name} (${node.closeIds.join(" ")})${under}`,
      ...reviewOutline(node.children, `${indent}  `),
    ];
  });

describe("parseBotTodoTree", () => {
  it("nests to-dos at any depth and keeps a family with work left out of the closed trees", () => {
    const tree = parseBotTodoTree(
      JSON.stringify([
        todo("a", "doing"),
        todo("a-done", "done", "a"),
        todo("a-wait", "waiting", "a"),
        todo("a-wait-1", "open", "a-wait"),
        todo("a-wait-1-1", "doing", "a-wait-1"),
        todo("b", "done"),
        todo("b-left", "open", "b"),
        todo("c", "done"),
        todo("c-dropped", "cancelled", "c"),
        todo("d", "cancelled"),
      ]),
    );
    expect(ids(tree?.open ?? [])).toEqual(["b", "a"]);
    expect(ids(tree?.closed ?? [])).toEqual(["d", "c"]);
    const rowShape = (row: BotTodoRow) =>
      row.kind === "todo"
        ? [row.todo.id, row.depth]
        : [`closed:${row.parent.id}:${row.count}:${row.expanded ? "open" : "folded"}`, row.depth];
    expect(visibleBotTodoRows(tree?.open ?? [], new Set(["a-wait-1"])).map(rowShape)).toEqual([
      ["b", 0],
      ["b-left", 1],
      ["a", 0],
      ["a-wait", 1],
      ["a-wait-1", 2],
      ["closed:a:1:folded", 1],
    ]);
    expect(
      visibleBotTodoRows(tree?.open ?? [], new Set(["a-wait-1"]), new Set(["a"])).map(rowShape),
    ).toEqual([
      ["b", 0],
      ["b-left", 1],
      ["a", 0],
      ["a-wait", 1],
      ["a-wait-1", 2],
      ["closed:a:1:open", 1],
      ["a-done", 1],
    ]);
    expect(visibleBotTodoRows(tree?.closed ?? [], new Set()).map(rowShape)).toEqual([
      ["d", 0],
      ["c", 0],
      ["c-dropped", 1],
    ]);
    expect(countBotTodos(tree?.open[1]?.children ?? [])).toEqual({
      open: 1,
      doing: 1,
      waiting: 1,
      review: 0,
      done: 1,
      cancelled: 0,
      unknown: 0,
    });
  });

  it("shows the last added to-do first in every section and under every parent", () => {
    const tree = listOf(
      todo("a", "doing"),
      todo("a-1", "open", "a"),
      todo("a-2", "waiting", "a"),
      todo("a-done-1", "done", "a"),
      todo("a-done-2", "done", "a"),
      todo("group", "review", null, { reviewGroup: true }),
      todo("group-1", "review", "group"),
      todo("group-2", "review", "group"),
      todo("solo-1", "review"),
      todo("solo-2", "review"),
      todo("c", "done"),
      todo("c-1", "done", "c"),
      todo("c-2", "done", "c"),
      todo("d", "cancelled"),
      todo("b", "open"),
    );
    const rows = (trees: ReadonlyArray<BotTodo>) =>
      visibleBotTodoRows(trees, NONE, new Set(["a"])).map((row) =>
        row.kind === "todo" ? row.todo.id : `${row.count} completed`,
      );
    expect(rows(tree.open)).toEqual([
      "b",
      "a",
      "a-2",
      "a-1",
      "2 completed",
      "a-done-2",
      "a-done-1",
    ]);
    expect(rows(tree.closed)).toEqual(["d", "c", "c-2", "c-1"]);
    const { branches, singles } = deriveBotReviewSection({
      review: tree.review,
      held: [],
      collapsed: NONE,
      expandedClosed: NONE,
    });
    expect(reviewOutline([...branches, ...singles])).toEqual([
      "[group] (group-2 group-1)",
      "  group-2 (group-2)",
      "  group-1 (group-1)",
      "solo-2 (solo-2)",
      "solo-1 (solo-1)",
    ]);
  });

  it("folds finished subtrees under an open parent, counts nested closed descendants, and avoids double-folding closed trees", () => {
    const tree = parseBotTodoTree(
      JSON.stringify([
        todo("bundle", "open"),
        todo("done-parent", "done", "bundle"),
        todo("done-grand", "done", "done-parent"),
        todo("done-leaf", "done", "bundle"),
        todo("mixed", "done", "bundle"),
        todo("mixed-open", "open", "mixed"),
        todo("mixed-done", "done", "mixed"),
        todo("all-done-children", "open"),
        todo("only-done-1", "done", "all-done-children"),
        todo("only-done-2", "done", "all-done-children"),
      ]),
    );
    const [allDoneChildren, bundle] = tree?.open ?? [];
    expect(bundle).toBeDefined();
    expect(allDoneChildren).toBeDefined();
    expect(partitionBotTodoChildren(bundle!)).toMatchObject({
      active: [{ id: "mixed" }],
      closed: [{ id: "done-leaf" }, { id: "done-parent" }],
      closedCount: 3,
    });
    expect(partitionBotTodoChildren(allDoneChildren!)).toMatchObject({
      active: [],
      closed: [{ id: "only-done-2" }, { id: "only-done-1" }],
      closedCount: 2,
    });
    const rowShape = (row: BotTodoRow) =>
      row.kind === "todo"
        ? [row.todo.id, row.depth]
        : [`closed:${row.parent.id}:${row.count}:${row.expanded ? "open" : "folded"}`, row.depth];
    expect(
      visibleBotTodoRows(tree?.open ?? [], new Set(), new Set(["bundle"])).map(rowShape),
    ).toEqual([
      ["all-done-children", 0],
      ["closed:all-done-children:2:folded", 1],
      ["bundle", 0],
      ["mixed", 1],
      ["mixed-open", 2],
      ["closed:mixed:1:folded", 2],
      ["closed:bundle:3:open", 1],
      ["done-leaf", 1],
      ["done-parent", 1],
      ["done-grand", 2],
    ]);
  });

  it("shows a to-do whose parent left as a root, and a cycle or a self parent once", () => {
    const tree = parseBotTodoTree(
      JSON.stringify([
        todo("orphan", "open", "removed"),
        todo("x", "doing", "y"),
        todo("y", "open", "x"),
        todo("self", "open", "self"),
      ]),
    );
    expect(ids(tree?.open ?? [])).toEqual(["self", "x", "orphan"]);
    expect(ids(tree?.open[1]?.children ?? [])).toEqual(["y"]);
    expect(tree?.open[0]?.children).toEqual([]);
  });

  it("titles a to-do with its title over its text, or with its text when it has no title", () => {
    const heading = (extra: Parameters<typeof todo>[3]) => {
      const first = parseBotTodoTree(JSON.stringify([todo("a", "open", null, extra)]))?.open[0];
      return { title: first?.title, content: first?.content };
    };
    expect(heading({ title: "Ship it", text: "The whole plan" })).toEqual({
      title: "Ship it",
      content: "The whole plan",
    });
    expect(heading({ title: "Same", text: "Same" })).toEqual({ title: "Same", content: null });
    expect(heading({ text: "First\nsecond" })).toEqual({ title: "First\nsecond", content: null });
  });

  it("reads when a to-do was added, and its last work from itself and the to-dos under it", () => {
    const tree = listOf(
      todo("group", "doing", null, {
        createdAt: "2026-12-20T01:00:00.000Z",
        workedAt: "2026-12-20T02:00:00.000Z",
      }),
      todo("in-review", "review", "group", { reviewedAt: "2026-12-21T05:00:00.000Z" }),
      todo("closed", "done", "group", {
        workedAt: "2026-12-22T03:00:00.000Z",
        closedAt: "2026-12-23T09:00:00.000Z",
      }),
      todo("untimed", "open", null, { createdAt: "not-a-date", workedAt: null }),
    );
    const [untimed, group] = tree.activeRoots;
    const closed = group?.children.find((child) => child.id === "closed");

    // The user closes a reviewed to-do, so a close is no work: the group has the work of 12-22.
    expect([group?.createdAt, group?.workedAt]).toEqual([
      "2026-12-20T01:00:00.000Z",
      "2026-12-22T03:00:00.000Z",
    ]);
    expect([untimed?.createdAt, untimed?.workedAt]).toEqual([null, null]);
    expect(tree.review.map((row) => [row.id, row.contextOnly, row.workedAt])).toEqual([
      ["group", true, "2026-12-22T03:00:00.000Z"],
    ]);
    expect(tree.review[0]?.children.map((row) => [row.id, row.createdAt, row.workedAt])).toEqual([
      ["in-review", null, "2026-12-21T05:00:00.000Z"],
    ]);
    expect(
      [group, untimed, closed].map((row) => row !== undefined && botTodoShowsTimes(row)),
    ).toEqual([true, false, false]);
  });

  it("reads closedAt on closed to-dos, falls back to statusAt, and leaves legacy or open items empty", () => {
    const tree = parseBotTodoTree(
      JSON.stringify([
        todo("open-with-times", "open", null, {
          closedAt: "2026-12-21T03:00:00.000Z",
          statusAt: "2026-12-21T02:00:00.000Z",
        }),
        todo("review-with-times", "review", null, {
          closedAt: "2026-12-21T03:30:00.000Z",
          statusAt: "2026-12-21T03:15:00.000Z",
        }),
        todo("done-explicit", "done", null, {
          closedAt: "2026-12-21T04:15:00.000Z",
          statusAt: "2026-12-20T09:00:00.000Z",
        }),
        todo("cancelled-status-at", "cancelled", null, {
          statusAt: "2026-12-20T09:30:00.000Z",
        }),
        todo("done-legacy", "done"),
        todo("done-null", "done", null, { closedAt: null, statusAt: null }),
        todo("done-invalid", "done", null, { closedAt: "not-a-date", statusAt: "" }),
      ]),
    );
    expect(tree?.open.map((item) => [item.id, item.closedAt])).toEqual([["open-with-times", null]]);
    expect(tree?.review.map((item) => [item.id, item.closedAt])).toEqual([
      ["review-with-times", null],
    ]);
    expect(tree?.closed.map((item) => [item.id, item.closedAt])).toEqual([
      ["done-invalid", null],
      ["done-null", null],
      ["done-legacy", null],
      ["cancelled-status-at", "2026-12-20T09:30:00.000Z"],
      ["done-explicit", "2026-12-21T04:15:00.000Z"],
    ]);
  });

  it("reports unreadable JSON structure as null and keeps unknown status strings in open without breaking", () => {
    expect(parseBotTodoTree("")).toBeNull();
    expect(parseBotTodoTree('{"items":[]}')).toBeNull();
    expect(parseBotTodoTree(JSON.stringify([{ id: "todo-a", status: 123 }]))).toBeNull();
    expect(parseBotTodoTree("[]")).toEqual({ activeRoots: [], open: [], review: [], closed: [] });

    const withUnknown = parseBotTodoTree(
      JSON.stringify([
        todo("todo-a", "blocked", null, { title: "Blocked item" }),
        todo("todo-b", "review", null, { title: "Check me" }),
        todo("todo-c", "done", null, { title: "Finished" }),
      ]),
    );
    expect(withUnknown).not.toBeNull();
    expect(ids(withUnknown!.open)).toEqual(["todo-a"]);
    expect(withUnknown!.open[0]?.status).toBe("blocked");
    expect(ids(withUnknown!.review)).toEqual(["todo-b"]);
    expect(ids(withUnknown!.closed)).toEqual(["todo-c"]);
    const counts = countBotTodos([
      ...withUnknown!.open,
      ...withUnknown!.review,
      ...withUnknown!.closed,
    ]);
    expect(counts).toEqual({
      open: 0,
      doing: 0,
      waiting: 0,
      review: 1,
      done: 1,
      cancelled: 0,
      unknown: 1,
    });
    expect(openBotTodoCount(counts)).toBe(1);
    expect(reviewBotTodoCount(counts)).toBe(1);
    expect(totalBotTodoCount(counts)).toBe(3);
  });

  it("groups review siblings and grandchildren under their shared path without closing the ancestors", () => {
    const tree = parseBotTodoTree(
      JSON.stringify([
        todo("open-root", "doing", null, { title: "Release prep" }),
        todo("open-child", "open", "open-root", { title: "Run smoke test" }),
        todo("grandchild", "review", "open-child"),
        todo("sibling", "review", "open-root"),
        todo("detached-review", "review", "open-root", { title: "Update docs" }),
        todo("detached-review-done", "done", "detached-review", { title: "Draft outline" }),
        todo("review-root", "review", null, { title: "Review PR" }),
        todo("review-child", "review", "review-root", { title: "Check mobile" }),
        todo("review-done-child", "done", "review-root", { title: "Run lint" }),
        todo("done-parent", "done", null, { title: "Cleanup" }),
        todo("done-parent-review", "review", "done-parent", { title: "Confirm delete" }),
        todo("closed-root", "done", null, { title: "Old task" }),
      ]),
    )!;

    expect(ids(tree.open)).toEqual(["open-root"]);
    expect(ids(tree.open[0]!.children)).toEqual(["open-child"]);
    const path = tree.review[2]!;
    expect(ids(tree.review)).toEqual(["done-parent", "review-root", "open-root"]);
    const branches = (collapsed: ReadonlySet<string>) =>
      deriveBotReviewSection({
        review: tree.review,
        held: [],
        collapsed,
        expandedClosed: NONE,
      }).branches;
    // Folding the parent in Open to-dos leaves what waits under it in view here.
    expect(reviewOutline(branches(new Set(["open-root"])))).toEqual([
      "[done-parent] (done-parent-review)",
      "  done-parent-review (done-parent-review)",
      "[review-root] (review-root review-child)",
      "  review-child (review-child)",
      "  1 completed",
      "[open-root] (detached-review sibling grandchild)",
      "  detached-review (detached-review)",
      "    1 completed",
      "  sibling (sibling)",
      "  [open-child] (grandchild)",
      "    grandchild (grandchild)",
    ]);
    expect(reviewOutline(branches(new Set([botTodoRowKey(path)]))).at(-1)).toBe(
      "[open-root] (detached-review sibling grandchild)",
    );
    expect(canDeleteBotTodo(path)).toBe(false);
    expect(tree.review[0]?.contextOnly).toBe(true);
    expect(ids(tree.closed)).toEqual(["closed-root", "done-parent"]);
    expect(countReviewBotTodos(tree)).toBe(6);
    const closeIds = closeAllIds(tree);
    expect(closeIds).toEqual([
      "done-parent-review",
      "review-root",
      "review-child",
      "detached-review",
      "sibling",
      "grandchild",
    ]);
    const after = applyPendingBotTodoCloses(tree, new Set(closeIds));
    expect(after.review).toEqual([]);
    expect(ids(after.open)).toEqual(["open-root"]);
    expect(after.open[0]?.children.map((child) => [child.id, child.status])).toEqual([
      ["detached-review", "done"],
      ["sibling", "done"],
      ["open-child", "open"],
    ]);
    expect(collectBotTodosToClose(tree.review[1]!)).toEqual(["review-root", "review-child"]);
    expect(canCloseBotTodo(tree.review[1]!)).toBe(true);
    expect(canCloseBotTodo(tree.open[0]!)).toBe(false);
    expect(BOT_TODO_SUMMARY_ORDER).toEqual([
      "waiting",
      "doing",
      "open",
      "review",
      "done",
      "cancelled",
    ]);
  });

  it("parses autoClosed and autoCloseReason only on closed to-dos and keeps legacy defaults", () => {
    const tree = parseBotTodoTree(
      JSON.stringify([
        todo("open-auto", "open", null, {
          autoClosed: true,
          autoCloseReason: "ignored on open",
        }),
        todo("review-auto", "review", null, {
          autoClosed: true,
          autoCloseReason: "ignored on review",
        }),
        todo("done-auto-with-reason", "done", null, {
          autoClosed: true,
          autoCloseReason: "  대화에서 확인 완료  ",
        }),
        todo("done-auto-blank-reason", "done", null, {
          autoClosed: true,
          autoCloseReason: "   ",
        }),
        todo("cancelled-auto", "cancelled", null, {
          autoClosed: true,
          autoCloseReason: "중복 요청 정리",
        }),
        todo("done-manual-with-reason", "done", null, {
          autoClosed: false,
          autoCloseReason: "ignored when autoClosed is false",
        }),
        todo("done-null-fields", "done", null, {
          autoClosed: null,
          autoCloseReason: null,
        }),
        todo("done-legacy", "done"),
      ]),
    )!;

    expect(tree.open[0]).toMatchObject({ autoClosed: false, autoCloseReason: null });
    expect(tree.review[0]).toMatchObject({ autoClosed: false, autoCloseReason: null });
    expect(tree.closed.map((item) => [item.id, item.autoClosed, item.autoCloseReason])).toEqual([
      ["done-legacy", false, null],
      ["done-null-fields", false, null],
      ["done-manual-with-reason", false, null],
      ["cancelled-auto", true, "중복 요청 정리"],
      ["done-auto-blank-reason", true, null],
      ["done-auto-with-reason", true, "대화에서 확인 완료"],
    ]);
  });

  it("expands review groups by default, avoids double-counting, and closes a group by what is under it", () => {
    const tree = parseBotTodoTree(
      JSON.stringify([
        todo("rg-1", "review", null, {
          text: "PR 머지 및 포크 빌드 배포 완료",
          reviewGroup: true,
        }),
        todo("rg-1-a", "review", "rg-1", { title: "PR #135 머지" }),
        todo("rg-1-b", "review", "rg-1", { title: "PR #136 머지" }),
        todo("rg-1-c", "review", "rg-1", { title: "포크 빌드 게시" }),
        todo("standalone-review", "review", null, { title: "문서 검토" }),
        todo("normal-review-parent", "review", null, { title: "일반 확인 부모" }),
        todo("normal-review-child", "review", "normal-review-parent", { title: "일반 확인 자식" }),
        todo("empty-rg", "review", null, { text: "빈 묶음", reviewGroup: true }),
        todo("closed-rg", "done", null, {
          text: "어제 묶음",
          reviewGroup: true,
          autoClosed: true,
          autoCloseReason: "대화에서 일괄 확인",
        }),
        todo("closed-rg-1", "done", "closed-rg", { title: "항목 1" }),
        todo("closed-rg-2", "done", "closed-rg", { title: "항목 2" }),
      ]),
    )!;

    const group = tree.review[3]!;
    const normalParent = tree.review[1]!;
    const emptyGroup = tree.review[0]!;
    const closedGroup = tree.closed[0]!;

    expect(group.reviewGroup).toBe(true);
    expect(group.title).toBe("PR 머지 및 포크 빌드 배포 완료");
    expect(group.content).toBeNull();
    expect(normalParent.reviewGroup).toBe(false);

    expect(isBotTodoCollapsedByDefault(group)).toBe(false);
    expect(isBotTodoCollapsedByDefault(normalParent)).toBe(false);
    expect(isBotTodoCollapsedByDefault(emptyGroup)).toBe(false);
    expect(isBotTodoCollapsedByDefault(closedGroup)).toBe(true);

    expect(isBotTodoCollapsed(group, new Set())).toBe(false);
    expect(isBotTodoCollapsed(group, new Set(["rg-1"]))).toBe(true);
    expect(isBotTodoCollapsed(normalParent, new Set())).toBe(false);
    expect(isBotTodoCollapsed(normalParent, new Set(["normal-review-parent"]))).toBe(true);

    const rowIds = (rows: ReadonlyArray<BotTodoRow>) =>
      rows.map((row) =>
        row.kind === "todo" ? `${row.todo.id}@${row.depth}` : `closed:${row.parent.id}`,
      );

    expect(rowIds(visibleBotTodoRows(tree.review, new Set(["rg-1"])))).toEqual([
      "empty-rg@0",
      "normal-review-parent@0",
      "normal-review-child@1",
      "standalone-review@0",
      "rg-1@0",
    ]);
    expect(rowIds(visibleBotTodoRows(tree.review, new Set()))).toEqual([
      "empty-rg@0",
      "normal-review-parent@0",
      "normal-review-child@1",
      "standalone-review@0",
      "rg-1@0",
      "rg-1-c@1",
      "rg-1-b@1",
      "rg-1-a@1",
    ]);
    expect(rowIds(visibleBotTodoRows(tree.closed, new Set()))).toEqual(["closed-rg@0"]);
    expect(
      rowIds(visibleBotTodoRows(tree.closed, new Set(), new Set(), new Set(["closed-rg"]))),
    ).toEqual(["closed-rg@0", "closed-rg-2@1", "closed-rg-1@1"]);

    // Counts do not double-count synthetic reviewGroup headers over their children.
    expect(countReviewBotTodosInTrees([group])).toBe(3);
    expect(countReviewBotTodosInTrees(tree.review)).toBe(7); // 3 (rg-1) + 1 (standalone) + 2 (normal parent+child) + 1 (empty-rg)
    expect(countReviewBotTodos(tree)).toBe(7);
    expect(countClosedBotTodosInTrees(tree.closed)).toBe(2); // 2 children of closed-rg

    // Closing a reviewGroup sends the to-dos under it; a normal review parent sends itself too.
    expect(collectBotTodosToClose(group)).toEqual(["rg-1-c", "rg-1-b", "rg-1-a"]);
    expect(collectBotTodosToClose(normalParent)).toEqual([
      "normal-review-parent",
      "normal-review-child",
    ]);
    const unfinished = listOf(
      todo("group", "review", null, { reviewGroup: true }),
      todo("done-part", "review", "group"),
      todo("open-part", "doing", "group"),
    ).activeRoots[0]!;
    expect(collectBotTodosToClose(unfinished)).toEqual(["group", "done-part"]);
    expect(closeAllIds(tree)).toEqual([
      "empty-rg",
      "normal-review-parent",
      "normal-review-child",
      "standalone-review",
      "rg-1-c",
      "rg-1-b",
      "rg-1-a",
    ]);

    // Once every to-do under it is closed, the group moves to Closed to-dos as one unit.
    const afterGroupClose = applyPendingBotTodoCloses(tree, new Set(collectBotTodosToClose(group)));
    expect(ids(afterGroupClose.review)).toEqual([
      "empty-rg",
      "normal-review-parent",
      "standalone-review",
    ]);
    expect(afterGroupClose.closed[0]?.id).toBe("rg-1");
    expect(afterGroupClose.closed[0]?.status).toBe("done");
    expect(afterGroupClose.closed[0]?.children.map((child) => [child.id, child.status])).toEqual([
      ["rg-1-c", "done"],
      ["rg-1-b", "done"],
      ["rg-1-a", "done"],
    ]);
    expect(countReviewBotTodos(afterGroupClose)).toBe(4);
    expect(countClosedBotTodosInTrees(afterGroupClose.closed)).toBe(5);

    // Closing a single child inside an expanded reviewGroup keeps the group in Waiting for review
    // and decrements the group's review item count.
    const afterOneChildClose = applyPendingBotTodoCloses(tree, new Set(["rg-1-a"]));
    expect(ids(afterOneChildClose.review)).toEqual([
      "empty-rg",
      "normal-review-parent",
      "standalone-review",
      "rg-1",
    ]);
    expect(countReviewBotTodosInTrees([afterOneChildClose.review[3]!])).toBe(2);
    expect(countReviewBotTodos(afterOneChildClose)).toBe(6);
  });

  it("supports up to 3 levels of nested reviewGroups, clamps deeper groups safely, and bubbles auto-close", () => {
    const tree = parseBotTodoTree(
      JSON.stringify([
        todo("rg-l1", "review", null, { title: "1단계 묶음", reviewGroup: true }),
        todo("rg-l2-a", "review", "rg-l1", { title: "2단계 묶음 A", reviewGroup: true }),
        todo("rg-l3-a", "review", "rg-l2-a", { title: "3단계 묶음 A", reviewGroup: true }),
        todo("item-3a-1", "review", "rg-l3-a", { title: "세부 항목 1" }),
        todo("item-3a-2", "review", "rg-l3-a", { title: "세부 항목 2" }),
        todo("item-2a-direct", "review", "rg-l2-a", { title: "2단계 직접 항목" }),
        todo("rg-l2-b", "review", "rg-l1", { title: "2단계 묶음 B", reviewGroup: true }),
        todo("item-2b-1", "review", "rg-l2-b", { title: "항목 B1" }),
        todo("rg-l2-done", "done", "rg-l1", { title: "완료된 2단계 묶음", reviewGroup: true }),
        todo("item-done-1", "done", "rg-l2-done", { title: "완료 1" }),
        todo("item-done-2", "done", "rg-l2-done", { title: "완료 2" }),
        // Deeper than 3 levels: preserved safely without breaking counts, closing, or layout bounds.
        todo("rg-over-1", "review", null, { title: "깊은 1단계", reviewGroup: true }),
        todo("rg-over-2", "review", "rg-over-1", { title: "깊은 2단계", reviewGroup: true }),
        todo("rg-over-3", "review", "rg-over-2", { title: "깊은 3단계", reviewGroup: true }),
        todo("rg-over-4", "review", "rg-over-3", { title: "깊은 4단계", reviewGroup: true }),
        todo("item-over-4", "review", "rg-over-4", { title: "4단계 아래 항목" }),
        todo("rg-over-5", "review", "rg-over-4", { title: "깊은 5단계", reviewGroup: true }),
        todo("item-over-5", "review", "rg-over-5", { title: "5단계 아래 항목" }),
      ]),
    )!;

    const l1 = tree.review[1]!;
    const l2a = l1.children[2]!;
    const over1 = tree.review[0]!;

    // Nested reviewGroup headers are never double-counted in item counts, section totals, folded
    // completed counts, collapsed summaries, or delete confirmation counts.
    expect(countReviewBotTodosInTrees(tree.review)).toBe(6);
    expect(partitionBotTodoChildren(l1).closedCount).toBe(2);
    expect(countBotTodoSummary(l1.children)).toEqual({
      open: 0,
      doing: 0,
      waiting: 0,
      review: 4,
      done: 2,
      cancelled: 0,
      unknown: 0,
    });
    expect(botTodoOpenDescendantCount(l1)).toBe(4);
    expect(collectBotTodosToDelete(l1).map((item) => item.id)).toEqual([
      "rg-l1",
      "rg-l2-b",
      "item-2b-1",
      "rg-l2-a",
      "item-2a-direct",
      "rg-l3-a",
      "item-3a-2",
      "item-3a-1",
    ]);

    // Rows deeper than three levels sit level with their group and name it.
    const section = deriveBotReviewSection({
      review: tree.review,
      held: [],
      collapsed: new Set(["rg-l2-b"]),
      expandedClosed: NONE,
    });
    expect(reviewOutline(section.branches)).toEqual([
      "[rg-over-1] (item-over-5 item-over-4)",
      "  [rg-over-2] (item-over-5 item-over-4)",
      "    [rg-over-3] (item-over-5 item-over-4)",
      "      [rg-over-4] (item-over-5 item-over-4)",
      "      [rg-over-5] (item-over-5) under 깊은 4단계",
      "      item-over-5 (item-over-5) under 깊은 5단계",
      "      item-over-4 (item-over-4) under 깊은 4단계",
      "[rg-l1] (item-2b-1 item-2a-direct item-3a-2 item-3a-1)",
      "  [rg-l2-b] (item-2b-1)",
      "  [rg-l2-a] (item-2a-direct item-3a-2 item-3a-1)",
      "    item-2a-direct (item-2a-direct)",
      "    [rg-l3-a] (item-3a-2 item-3a-1)",
      "      item-3a-2 (item-3a-2)",
      "      item-3a-1 (item-3a-1)",
      "  2 completed",
    ]);
    expect(visibleBotTodoRows([over1], new Set(["rg-over-4"]))).toHaveLength(4);
    expect(
      resolveBotTodoRowPresentation({
        depth: 4,
        parent: over1,
        insideReviewGroup: true,
        maxIndentLevels: 5,
      }),
    ).toEqual({ indentLevel: 3, parentLabel: "깊은 1단계" });
    expect(
      resolveClosedTodoGroupRowPresentation({
        parent: over1,
        depth: 1,
        insideReviewGroup: true,
        maxIndentLevels: 5,
      }),
    ).toEqual({ indentLevel: 1, parentLabel: null });

    // Closing a level-2 subgroup closes level 3 and its leaf items without closing level 1.
    const afterSubgroupClose = applyPendingBotTodoCloses(
      tree,
      new Set(collectBotTodosToClose(l2a)),
    );
    const l1AfterSubgroup = afterSubgroupClose.review[1]!;
    expect(countReviewBotTodosInTrees([l1AfterSubgroup])).toBe(1);
    expect(partitionBotTodoChildren(l1AfterSubgroup).closedCount).toBe(5);

    // Closing both items inside level-3 group bubbles done up to rg-l3-a so it folds cleanly.
    const afterL3ItemsClose = applyPendingBotTodoCloses(tree, new Set(["item-3a-1", "item-3a-2"]));
    const l2aAfterL3Close = afterL3ItemsClose.review[1]!.children[2]!;
    expect(l2aAfterL3Close.children[1]?.status).toBe("done");
    expect(partitionBotTodoChildren(l2aAfterL3Close).closedCount).toBe(2);
    expect(countReviewBotTodosInTrees([l2aAfterL3Close])).toBe(1);

    // Closing every remaining review item under rg-l1 bubbles done all the way up to rg-l1.
    const afterAllL1LeavesClose = applyPendingBotTodoCloses(
      tree,
      new Set(["item-3a-1", "item-3a-2", "item-2a-direct", "item-2b-1"]),
    );
    expect(ids(afterAllL1LeavesClose.review)).toEqual(["rg-over-1"]);
    expect(afterAllL1LeavesClose.closed[0]?.id).toBe("rg-l1");
    expect(afterAllL1LeavesClose.closed[0]?.status).toBe("done");
    expect(countClosedBotTodosInTrees(afterAllL1LeavesClose.closed)).toBe(6);

    // Deleting every item under rg-l3-a bubbles cancelled up to rg-l3-a and detaches it to closed.
    const afterL3Delete = applyPendingBotTodoDeletes(tree, new Set(["item-3a-1", "item-3a-2"]));
    expect(afterL3Delete.closed[0]?.id).toBe("rg-l3-a");
    expect(afterL3Delete.closed[0]?.status).toBe("cancelled");
    expect(countReviewBotTodosInTrees([afterL3Delete.review[1]!])).toBe(2);
  });
});

describe("parseBotTodoRuns", () => {
  it("reads a launched thread and a delegated task, and skips entries it cannot read", () => {
    expect(
      parseBotTodoRuns(
        JSON.stringify({
          key: "todo-a",
          runs: [
            { request: "todo-a", kind: "thread", id: "thread-1", child: "thread-1" },
            { request: "todo-a--2", kind: "task", id: "task-2", child: "thread-2" },
            { request: "todo-a--3", kind: "task", id: "task-3" },
            { request: "todo-a--4", kind: "task" },
            null,
          ],
        }),
      ),
    ).toEqual([
      { id: "thread-1", threadId: "thread-1" },
      { id: "task-2", threadId: "thread-2" },
      { id: "task-3", threadId: null },
    ]);
  });

  it("gives no runs for a missing or changed file", () => {
    expect(parseBotTodoRuns("")).toEqual([]);
    expect(parseBotTodoRuns("[]")).toEqual([]);
    expect(parseBotTodoRuns('{"runs":"none"}')).toEqual([]);
  });
});

describe("botAgentGroup", () => {
  it("puts a request or a failure before work, and an idle thread by its pull request", () => {
    const group = (
      status: Parameters<typeof botAgentGroup>[0]["status"],
      openPullRequest = false,
      settled = false,
    ) => botAgentGroup({ status, openPullRequest, settled });
    expect(group("approval", true)).toBe("needsYou");
    expect(group("failed")).toBe("needsYou");
    expect(group("working", true)).toBe("running");
    expect(group("ready", true)).toBe("mergeWaiting");
    expect(group("ready")).toBe("finished");
    expect(group("ready", false, true)).toBe("settled");
    expect(group("ready", true, true)).toBe("settled");
    expect(group("failed", false, true)).toBe("settled");
    expect(group("offline", false, true)).toBe("settled");
    expect(group("working", false, true)).toBe("running");
    expect(group("approval", false, true)).toBe("needsYou");
  });
});

describe("botThreadAgent", () => {
  const rateLimited =
    "API Error: Request rejected (429) · This request would exceed the rate limit.";
  // A launched thread whose first run failed and that the bot resumed with a message. The main
  // pane behind the bot pane records a visit as soon as the resumed run ends.
  const resumedThread = (
    status: "failed" | "completed",
    lastError: string | null,
    settled = false,
  ) => {
    const endedAt = DateTime.makeUnsafe("2026-12-19T09:48:24.658Z");
    return presentThreadShell(EnvironmentId.make("environment-bot"), {
      ...v2ThreadShell,
      createdBy: "agent",
      creationSource: "mcp",
      latestRunId: RunId.make("run:thread:launched:ordinal:2"),
      status,
      latestRunRequestedAt: DateTime.makeUnsafe("2026-12-19T09:48:11.518Z"),
      latestRunStartedAt: DateTime.makeUnsafe("2026-12-19T09:48:11.678Z"),
      latestRunCompletedAt: endedAt,
      lastError,
      lastErrorClass: lastError === null ? null : "provider_error",
      settledOverride: settled ? "settled" : null,
      settledAt: settled ? endedAt : null,
      updatedAt: DateTime.add(endedAt, { milliseconds: 11 }),
      lastVisitedAt: DateTime.add(endedAt, { milliseconds: 11 }),
    });
  };

  it("keeps a resumed run that failed again failed, even once the thread was shown", () => {
    expect(botThreadAgent(resumedThread("failed", rateLimited))).toEqual({
      status: "failed",
      group: "needsYou",
      failure: rateLimited,
    });
  });

  it("finishes a resumed run that succeeded, without the earlier failure's reason", () => {
    expect(botThreadAgent(resumedThread("completed", rateLimited))).toEqual({
      status: "ready",
      group: "finished",
      failure: null,
    });
  });

  it("separates settled threads from unsettled finished and failed threads", () => {
    expect(botThreadAgent(resumedThread("completed", null, true))).toEqual({
      status: "ready",
      group: "settled",
      failure: null,
    });
    expect(botThreadAgent(resumedThread("failed", rateLimited, true))).toEqual({
      status: "failed",
      group: "settled",
      failure: null,
    });
  });
});

describe("botTaskAgent", () => {
  it("groups delegated tasks by request, activity, and settlement", () => {
    const settledAt = "2026-12-19T09:48:24.658Z";
    expect(
      botTaskAgent({
        active: true,
        asksUser: true,
        settledOverride: "settled",
        settledAt,
      }),
    ).toEqual({ group: "needsYou", settledAt: null });
    expect(
      botTaskAgent({
        active: true,
        asksUser: false,
        settledOverride: "settled",
        settledAt,
      }),
    ).toEqual({ group: "running", settledAt: null });
    expect(
      botTaskAgent({
        active: false,
        asksUser: false,
        settledOverride: "settled",
        settledAt,
      }),
    ).toEqual({ group: "settled", settledAt });
    expect(
      botTaskAgent({
        active: false,
        asksUser: false,
        settledOverride: null,
        settledAt: null,
      }),
    ).toEqual({ group: "finished", settledAt: null });
  });
});

describe("collectReopenedRemoteTaskIds", () => {
  const remoteEnv = EnvironmentId.make("environment-remote");
  const botId = botThreadId(EnvironmentId.make("environment-bot"));
  const ts = (iso: string) => DateTime.makeUnsafe(iso);

  const remoteTask = (input: {
    readonly id: string;
    readonly remoteThreadId: string;
    readonly completedAt: string | null;
    readonly updatedAt: string;
  }): OrchestrationV2Subagent => ({
    id: NodeId.make(input.id),
    threadId: botId,
    runId: RunId.make("run-1"),
    parentNodeId: NodeId.make("node-1"),
    origin: "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: null,
    childThreadId: null,
    remoteChild: {
      environmentId: remoteEnv,
      threadId: ThreadId.make(input.remoteThreadId),
      label: "remote-box",
    },
    nativeTaskRef: null,
    prompt: "Delegate work",
    title: "Remote worker",
    model: "gpt-5.4",
    status: input.completedAt === null ? "running" : "completed",
    result: null,
    startedAt: ts("2026-12-19T09:00:00.000Z"),
    completedAt: input.completedAt === null ? null : ts(input.completedAt),
    updatedAt: ts(input.updatedAt),
  });

  const remoteShell = (input: {
    readonly threadId: string;
    readonly working: boolean;
    readonly connected?: boolean;
    readonly settled?: boolean;
  }) => ({
    ...presentThreadShell(remoteEnv, {
      ...v2ThreadShell,
      id: ThreadId.make(input.threadId),
      activeRunId: input.working ? RunId.make("run-live") : null,
      latestRunId: RunId.make(input.working ? "run-live" : "run-done"),
      status: input.working ? "running" : "completed",
      latestRunRequestedAt: ts("2026-12-19T10:00:00.000Z"),
      latestRunStartedAt: ts("2026-12-19T10:00:01.000Z"),
      latestRunCompletedAt: input.working ? null : ts("2026-12-19T10:05:00.000Z"),
      settledOverride: input.settled ? "settled" : null,
      settledAt: input.settled ? ts("2026-12-19T09:30:00.000Z") : null,
      updatedAt: ts("2026-12-19T10:00:05.000Z"),
    }),
    connectionPhase: (input.connected === false ? "offline" : "connected") as
      | "connected"
      | "offline",
  });

  it("reopens only the newest completed task on a connected working remote child and moves it back to running", () => {
    const olderReopened = remoteTask({
      id: "task-reopened-1",
      remoteThreadId: "remote-working",
      completedAt: "2026-12-19T09:10:00.000Z",
      updatedAt: "2026-12-19T09:10:00.000Z",
    });
    const newestReopened = remoteTask({
      id: "task-reopened-2",
      remoteThreadId: "remote-working",
      completedAt: "2026-12-19T09:20:00.000Z",
      updatedAt: "2026-12-19T09:20:00.000Z",
    });
    const olderWithLiveChild = remoteTask({
      id: "task-live-1",
      remoteThreadId: "remote-already-live",
      completedAt: "2026-12-19T09:10:00.000Z",
      updatedAt: "2026-12-19T09:10:00.000Z",
    });
    const liveTask = remoteTask({
      id: "task-live-2",
      remoteThreadId: "remote-already-live",
      completedAt: null,
      updatedAt: "2026-12-19T09:25:00.000Z",
    });
    const offlineTask = remoteTask({
      id: "task-offline",
      remoteThreadId: "remote-offline",
      completedAt: "2026-12-19T09:20:00.000Z",
      updatedAt: "2026-12-19T09:20:00.000Z",
    });
    const idleTask = remoteTask({
      id: "task-idle",
      remoteThreadId: "remote-idle",
      completedAt: "2026-12-19T09:20:00.000Z",
      updatedAt: "2026-12-19T09:20:00.000Z",
    });

    const workingSettledShell = remoteShell({
      threadId: "remote-working",
      working: true,
      settled: true,
    });
    const shellsByThreadId = new Map([
      ["remote-working", workingSettledShell],
      ["remote-already-live", remoteShell({ threadId: "remote-already-live", working: true })],
      [
        "remote-offline",
        remoteShell({ threadId: "remote-offline", working: true, connected: false }),
      ],
      ["remote-idle", remoteShell({ threadId: "remote-idle", working: false })],
    ]);

    const tasks = [
      olderReopened,
      newestReopened,
      olderWithLiveChild,
      liveTask,
      offlineTask,
      idleTask,
    ];
    const reopenedIds = collectReopenedRemoteTaskIds(tasks, (child) =>
      child.environmentId === remoteEnv ? shellsByThreadId.get(child.threadId) : undefined,
    );
    expect([...reopenedIds]).toEqual([NodeId.make("task-reopened-2")]);

    const classify = (reopenedRemoteTaskIds?: ReadonlySet<NodeId>) => {
      const overview = deriveThreadSubagentsOverview({
        currentThreadId: botId,
        projection: { runs: [], subagents: [olderReopened, newestReopened] },
        shells: [],
        ...(reopenedRemoteTaskIds === undefined ? {} : { reopenedRemoteTaskIds }),
      });
      const row = overview.rows[0]!;
      return {
        active: row.active,
        group: botTaskAgent({
          active: row.active,
          asksUser: false,
          settledOverride: workingSettledShell.source.settledOverride,
          settledAt: workingSettledShell.settledAt,
        }).group,
      };
    };

    expect(classify()).toEqual({ active: false, group: "settled" });
    expect(classify(reopenedIds)).toEqual({ active: true, group: "running" });
  });
});

describe("partitionBotSettledAgents", () => {
  const nowMs = Date.parse("2026-12-20T12:00:00.000Z");
  const dayMs = 24 * 60 * 60 * 1000;
  const item = (key: string, settledAt: number | null, at = settledAt ?? 0) => ({
    key,
    at,
    settledAt,
  });

  it("shows at most 20 items within 7 days, newest settled first, and folds the rest", () => {
    const recent = Array.from({ length: 25 }, (_, index) =>
      item(`recent-${String(index).padStart(2, "0")}`, nowMs - index * 60_000),
    );
    const old = [
      item("old-1", nowMs - BOT_SETTLED_AGENT_MAX_AGE_MS - 1),
      item("old-2", nowMs - 10 * dayMs),
      item("missing-settled-at", null, nowMs - 1_000),
    ];
    // Shuffle order to verify sorting by settledAt descending.
    const partition = partitionBotSettledAgents([...old, ...recent.toReversed()], { nowMs });

    expect(BOT_SETTLED_AGENT_LIMIT).toBe(20);
    expect(BOT_SETTLED_AGENT_MAX_AGE_MS).toBe(7 * dayMs);
    expect(partition.visible).toHaveLength(20);
    expect(partition.hidden).toHaveLength(8);
    expect(partition.all).toHaveLength(28);
    expect(partition.visible[0]?.key).toBe("recent-00");
    expect(partition.visible[19]?.key).toBe("recent-19");
    expect(partition.hidden.map((entry) => entry.key)).toEqual([
      "recent-20",
      "recent-21",
      "recent-22",
      "recent-23",
      "recent-24",
      "old-1",
      "old-2",
      "missing-settled-at",
    ]);
    expect(partition.all).toEqual([...partition.visible, ...partition.hidden]);
  });

  it("enforces the 7-day boundary inclusively and hides items older than 7 days even under 20", () => {
    const exactBoundary = item("boundary-7d", nowMs - BOT_SETTLED_AGENT_MAX_AGE_MS);
    const oneMsPast = item("past-7d", nowMs - BOT_SETTLED_AGENT_MAX_AGE_MS - 1);
    const futureSkew = item("skew", nowMs + 5_000);
    const oldFinishedRecentSettle = item("settled-today", nowMs - 60_000, nowMs - 30 * dayMs);

    const partition = partitionBotSettledAgents(
      [oneMsPast, exactBoundary, oldFinishedRecentSettle, futureSkew],
      { nowMs },
    );

    expect(partition.visible.map((entry) => entry.key)).toEqual([
      "skew",
      "settled-today",
      "boundary-7d",
    ]);
    expect(partition.hidden.map((entry) => entry.key)).toEqual(["past-7d"]);
  });

  it("returns no hidden items when all settled agents satisfy both criteria, and keeps old-only items folded", () => {
    const underBoth = partitionBotSettledAgents(
      [item("a", nowMs - dayMs), item("b", nowMs - 2 * dayMs)],
      { nowMs },
    );
    expect(underBoth.visible.map((entry) => entry.key)).toEqual(["a", "b"]);
    expect(underBoth.hidden).toEqual([]);

    const oldOnly = partitionBotSettledAgents(
      [item("old-a", nowMs - 8 * dayMs), item("old-b", nowMs - 9 * dayMs)],
      { nowMs },
    );
    expect(oldOnly.visible).toEqual([]);
    expect(oldOnly.hidden.map((entry) => entry.key)).toEqual(["old-a", "old-b"]);
    expect(oldOnly.all.map((entry) => entry.key)).toEqual(["old-a", "old-b"]);
  });
});

const question = (id: number, status: BotQuestion["status"], resolvedAt: string | null = null) => ({
  id,
  text: `question ${id}`,
  options: ["morning", "night"],
  recommended: "night",
  reason: null,
  status,
  answer: status === "answered" ? "morning" : null,
  askedAt: `2026-12-19T0${id}:00:00Z`,
  resolvedAt,
  closeReason: null,
});

describe("parseBotQuestionGroups", () => {
  it("keeps pending questions in the bot's order and lists the last closed first", () => {
    const groups = parseBotQuestionGroups(
      JSON.stringify({
        version: 1,
        questions: [
          question(1, "answered", "2026-12-19T05:00:00Z"),
          question(3, "pending"),
          question(2, "cancelled", "2026-12-19T06:00:00Z"),
          question(4, "pending"),
        ],
      }),
    );
    expect(groups?.pending.map((item) => item.id)).toEqual([3, 4]);
    expect(groups?.closed.map((item) => item.id)).toEqual([2, 1]);
  });

  it("reports a list it does not know as unreadable", () => {
    expect(parseBotQuestionGroups(JSON.stringify({ version: 2, questions: [] }))).toBeNull();
    expect(parseBotQuestionGroups(JSON.stringify([question(1, "pending")]))).toBeNull();
  });
});

describe("botQuestionAnswer", () => {
  const pending = question(1, "pending");

  it("sends the option the owner picked or their own text, and nothing before that", () => {
    expect(botQuestionAnswer(pending, undefined)).toBeNull();
    expect(botQuestionAnswer(pending, { choice: "night" })).toBe("night");
    expect(botQuestionAnswer(pending, { choice: "morning" })).toBe("morning");
    expect(botQuestionAnswer(pending, { choice: "morning", custom: "  at noon " })).toBe("at noon");
    expect(botQuestionAnswer(pending, { custom: "   " })).toBeNull();
  });

  it("leaves out a skipped or already sent question, and a pick it does not offer", () => {
    expect(botQuestionAnswer(pending, { choice: "night", skipped: true })).toBeNull();
    expect(botQuestionAnswer(pending, { choice: "night", sent: "night" })).toBeNull();
    expect(botQuestionAnswer(pending, { choice: "noon" })).toBeNull();
  });
});

describe("formatBotQuestionAnswers", () => {
  it("declines without an answer, even when the question recommends one", () => {
    const declined = { ...question(106, "pending"), text: "Which trail\nshould we feature?" };
    expect(formatBotQuestionAnswers([{ question: declined, declined: true }])).toBe(
      '[t3-answers v1]\n- Which trail should we feature? → 거절함\n{"answers":[{"id":106,"declined":true}]}',
    );
  });

  it("writes answers and declines as the bot folder's hook reads them", () => {
    const asked = (id: number, text: string) => ({ ...question(id, "pending"), text });
    expect(
      formatBotQuestionAnswers([
        { question: asked(2, "공지할까요?"), answer: "예" },
        { question: asked(3, "지울까요?"), declined: true },
      ]),
    ).toBe(
      [
        "[t3-answers v1]",
        "- 공지할까요? → 예",
        "- 지울까요? → 거절함",
        '{"answers":[{"id":2,"answer":"예"},{"id":3,"declined":true}]}',
      ].join("\n"),
    );
  });

  it("starts with the marker the bot's hook looks for and ends with every answer as JSON", () => {
    const lines = formatBotQuestionAnswers([
      { question: { ...question(1, "pending"), text: "When\nto ship?" }, answer: "night" },
      { question: question(2, "pending"), answer: "my own\nanswer" },
    ]).split("\n");
    expect(lines[0]).toBe(BOT_ANSWERS_MARKER);
    expect(lines.slice(1, -1)).toEqual(["- When to ship? → night", "- question 2 → my own answer"]);
    expect(JSON.parse(lines.at(-1) ?? "")).toEqual({
      answers: [
        { id: 1, answer: "night" },
        { id: 2, answer: "my own\nanswer" },
      ],
    });
  });
});

it("locks a single decline across views, restores failed drafts and keeps other answers", async () => {
  const environmentId = EnvironmentId.make("bot-questions");
  const shell = presentThreadShell(environmentId, {
    ...v2ThreadShell,
    id: botThreadId(environmentId),
  });
  const registry = AtomRegistry.make();
  const drafts = botQuestionDraftsAtom(environmentId);
  const first = question(1, "pending");
  const second = question(2, "pending");
  const third = question(3, "pending");
  const pending = [first, second, third];
  const picks = new Map([
    ["1", { custom: "unfinished" }],
    ["2", { choice: "morning" }],
    ["3", { custom: "at noon" }],
  ]);
  registry.set(drafts, picks);
  const startTurn = vi
    .fn<Parameters<typeof sendBotQuestionAnswers>[0]["startTurn"]>()
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Offline"))))
    .mockResolvedValue(AsyncResult.success({}));
  const input = { registry, shell, pending, startTurn, messageId: MessageId.make("decline") };
  const decline = () =>
    sendBotQuestionAnswers({ ...input, batch: [{ question: first, declined: true }] });
  const staleAnswers = botQuestionAnswers(pending, picks);
  const failed = decline();
  const locked = registry.get(drafts);
  expect(botQuestionRows([first], locked)).toEqual({ open: [], sent: [first] });
  expect(botQuestionOutcome(first, locked.get("1"))).toEqual({ kind: "declined" });
  expect(botQuestionsWaiting({ pending, closed: [] }, locked)).toBe(2);
  expect(botQuestionAnswers(pending, locked)).toEqual(staleAnswers.slice(1));
  expect(await decline()).toBeNull();
  expect((await failed)?._tag).toBe("Failure");
  expect(registry.get(drafts)).toEqual(picks);
  expect((await decline())?._tag).toBe("Success");
  // No queue pin: the server steers the answers into a running turn, as it does a typed message.
  expect(startTurn.mock.lastCall?.[0].input.dispatchMode).toBeUndefined();
  expect(botAnswersAwaitRecord({ pending, closed: [] }, registry.get(drafts))).toBe(true);
  expect(
    botAnswersAwaitRecord({ pending: [second, third], closed: [first] }, registry.get(drafts)),
  ).toBe(false);
  expect(await sendBotQuestionAnswers({ ...input, batch: staleAnswers })).toBeNull();
  expect(await decline()).toBeNull();
  expect(startTurn).toHaveBeenCalledTimes(2);
  expect(botQuestionRows(pending, registry.get(drafts)).open).toEqual([second, third]);
  registry.dispose();
});

it("sends only the questions the owner answered and keeps the others open", async () => {
  const environmentId = EnvironmentId.make("bot-question-picks");
  const shell = presentThreadShell(environmentId, {
    ...v2ThreadShell,
    id: botThreadId(environmentId),
  });
  const registry = AtomRegistry.make();
  const drafts = botQuestionDraftsAtom(environmentId);
  const pending = [question(1, "pending"), question(2, "pending"), question(3, "pending")];
  const startTurn = vi
    .fn<Parameters<typeof sendBotQuestionAnswers>[0]["startTurn"]>()
    .mockResolvedValue(AsyncResult.success({}));
  const sentDrafts = botSentQuestionDraftsAtom(environmentId);
  const sentDraftsChanged = vi.fn();
  registry.subscribe(sentDrafts, sentDraftsChanged);
  const send = () =>
    sendBotQuestionAnswers({
      registry,
      shell,
      pending,
      startTurn,
      messageId: MessageId.make("picks"),
      batch: botQuestionAnswers(pending, registry.get(drafts)),
    });
  await send();
  expect(startTurn).not.toHaveBeenCalled();

  registry.set(
    drafts,
    new Map([
      ["1", { choice: "morning" }],
      ["2", { custom: "at noon" }],
    ]),
  );
  // Every card and the whole conversation read the sent drafts, so a typed key must not reach them.
  expect(sentDraftsChanged).not.toHaveBeenCalled();
  await send();
  expect(startTurn).toHaveBeenCalledTimes(1);
  expect(startTurn.mock.lastCall?.[0].input.message.text).toBe(
    [
      "[t3-answers v1]",
      "- question 1 → morning",
      "- question 2 → at noon",
      '{"answers":[{"id":1,"answer":"morning"},{"id":2,"answer":"at noon"}]}',
    ].join("\n"),
  );
  expect(sentDraftsChanged).toHaveBeenCalled();
  expect(botQuestionRows(pending, registry.get(sentDrafts)).open).toEqual([pending[2]]);
  registry.dispose();
});

describe("createBotQuestionIgnore", () => {
  function setup(initial: { readonly served?: boolean; readonly permitted?: boolean } = {}) {
    const environmentId = EnvironmentId.make("bot-question-ignore");
    const registry = AtomRegistry.make();
    const configAtom = Atom.make({
      environment: { capabilities: { botQuestionIgnore: initial.served ?? true } },
    });
    const permissionAtom = Atom.make(initial.permitted ?? true);
    const liveAtom = Atom.make<AsyncResult.AsyncResult<BotQuestionsChange>>(AsyncResult.initial());
    const questionsLiveAtom = vi.fn(() => liveAtom);
    const run = vi.fn<Parameters<typeof createBotQuestionIgnore>[0]["ignoreQuestion"]["run"]>(
      () => Effect.void,
    );
    const { canIgnoreAtom, changedAtom, ignore } = createBotQuestionIgnore({
      serverConfigValueAtom: () => configAtom,
      questionsLiveAtom,
      ignoreQuestion: { label: "test-ignore", run, permissionAtom: () => permissionAtom },
    });
    return {
      registry,
      run,
      questionsLiveAtom,
      drafts: botQuestionDraftsAtom(environmentId),
      requests: () => run.mock.calls.map(([, input]) => input),
      ignore: (asked: BotQuestion) => ignore(registry, environmentId, asked),
      canIgnore: () => registry.get(canIgnoreAtom(environmentId)),
      changed: () => registry.get(changedAtom(environmentId)),
      push: (revision: number) => registry.set(liveAtom, AsyncResult.success({ revision })),
      environmentId,
      [Symbol.dispose]: () => registry.dispose(),
    };
  }

  it("hides the question at once, and brings it back with its picks and the reason when it fails", async () => {
    using t = setup();
    const asked = question(1, "pending");
    const kept = question(2, "pending");
    const pending = [asked, kept];
    const picks = { choice: "morning", custom: "at noon" };
    t.registry.set(
      t.drafts,
      new Map<string, BotQuestionDraft>([
        ["1", picks],
        ["2", { choice: "night" }],
      ]),
    );
    const drafts = () => t.registry.get(t.drafts);
    const waiting = () => botQuestionsWaiting({ pending, closed: [] }, drafts());
    const reason = () => {
      const failure = drafts().get("1")?.ignoreFailure;
      return failure === undefined ? null : botQuestionIgnoreErrorText(failure, mSource);
    };

    t.run.mockReturnValueOnce(Effect.fail(new BotIgnoreQuestionError({ reason: "write_failed" })));
    const failed = t.ignore(asked);
    expect(botQuestionRows(pending, drafts())).toEqual({ open: [kept], sent: [] });
    expect(botQuestionOutcome(asked, drafts().get("1"))).toEqual({ kind: "ignored" });
    expect(botQuestionAnswers(pending, drafts())).toEqual([{ question: kept, answer: "night" }]);
    expect(waiting()).toBe(1);
    // The server announces its change, so the list is not read again at each step of the bot.
    expect(botAnswersAwaitRecord({ pending, closed: [] }, drafts())).toBe(false);
    await t.ignore(asked);
    expect(t.run).toHaveBeenCalledTimes(1);

    await failed;
    expect(drafts().get("1")).toMatchObject(picks);
    expect(reason()).toBe("Could not ignore the question. Could not save the question list.");
    expect(waiting()).toBe(2);
    expect(withBotQuestionDraft(drafts(), pending, asked, { custom: "at one" }).get("1")).toEqual({
      ...picks,
      custom: "at one",
    });
    expect(
      withBotAnswersSent(
        drafts(),
        [{ question: asked, declined: true }],
        MessageId.make("decline"),
      ).get("1"),
    ).toEqual({ ...picks, sent: null, sentMessageId: "decline" });

    t.run.mockReturnValueOnce(Effect.interrupt);
    const interrupted = t.ignore(asked);
    expect(reason()).toBeNull();
    await interrupted;
    expect(reason()).toBe("Could not ignore the question. Try again.");

    await t.ignore(asked);
    expect(botQuestionRows(pending, drafts()).open).toEqual([kept]);
    expect(t.requests()).toEqual(
      Array.from({ length: 3 }, () => ({
        environmentId: t.environmentId,
        input: { questionId: 1 },
      })),
    );
  });

  it("leaves a question alone whose answer was already sent from this device", async () => {
    using t = setup();
    const drafts = new Map([["1", { sent: "morning", sentMessageId: MessageId.make("answer") }]]);
    t.registry.set(t.drafts, drafts);
    await t.ignore(question(1, "pending"));
    expect(t.run).not.toHaveBeenCalled();
    expect(t.registry.get(t.drafts)).toBe(drafts);
  });

  it("reads the list again for each change the server announces", () => {
    using t = setup();
    const revisions = [t.changed()];
    for (const revision of [7, 8]) {
      t.push(revision);
      revisions.push(t.changed());
    }
    expect(revisions).toEqual([null, 7, 8]);
    const read = revisions.flatMap((changed) =>
      [null, 3].map((steps) => botListRevision("ended", steps, changed)),
    );
    expect(read[0]).toBe("ended");
    expect(new Set(read).size).toBe(read.length);
  });

  it("needs a server that serves it and the permission to operate", () => {
    using t = setup();
    expect(t.canIgnore()).toBe(true);
    using readOnly = setup({ permitted: false });
    expect(readOnly.canIgnore()).toBe(false);
    using old = setup({ served: false });
    expect(old.canIgnore()).toBe(false);
    expect(old.changed()).toBeNull();
    expect(old.questionsLiveAtom).not.toHaveBeenCalled();
  });
});

describe("botQuestionOutcome", () => {
  const asked = question(1, "pending");
  const outcomeOf = (draft: BotQuestionDraft) => {
    const outcome = botQuestionOutcome(asked, draft);
    return outcome === null ? null : botQuestionOutcomeText(outcome, mSource);
  };

  it("leaves a question open until the owner is done with its answer", () => {
    expect(botQuestionOutcome(asked, undefined)).toBeNull();
    expect(outcomeOf({ custom: "at no" })).toBeNull();
    expect(outcomeOf({ choice: "night" })).toBeNull();
    expect(outcomeOf({ custom: "  ", decided: true })).toBeNull();
    expect(outcomeOf({ choice: "night", custom: "at noon ", decided: true })).toBe(
      "Answer: at noon",
    );
    expect(outcomeOf({ choice: "night", decided: true, skipped: true })).toBe(
      "Left out of the next send",
    );
    expect(outcomeOf({ choice: "night", decided: true, sent: "night" })).toBe(
      "Sent “night”, waiting for the bot to record it",
    );
  });

  it("stays decided through Answer later and Put back, but not without an answer", () => {
    const cleared = withBotQuestionDraft(
      new Map([["1", { custom: "at noon", decided: true }]]),
      [asked],
      asked,
      { custom: "" },
    );
    const typedAgain = withBotQuestionDraft(cleared, [asked], asked, { custom: "a" });
    expect(botQuestionOutcome(asked, typedAgain.get("1"))).toBeNull();
    const picked = new Map([["1", { choice: "night", decided: true }]]);
    const later = withBotQuestionDraft(picked, [asked], asked, { skipped: true });
    const putBack = withBotQuestionDraft(later, [asked], asked, { skipped: false });
    expect(botQuestionOutcome(asked, later.get("1"))).toEqual({ kind: "later" });
    expect(botQuestionOutcome(asked, putBack.get("1"))).toEqual({
      kind: "picked",
      answer: "night",
    });
  });

  it("tells a recorded decline or ignore from other cancellations", () => {
    const closed = (status: BotQuestion["status"], closeReason: string | null) =>
      botQuestionOutcome({ ...question(1, status), closeReason }, undefined);
    expect(closed("cancelled", "사용자가 거절함")).toEqual({ kind: "declined" });
    expect(closed("cancelled", "무시함")).toEqual({ kind: "ignored" });
    expect(closed("cancelled", "outdated")).toEqual({ kind: "cancelled", reason: "outdated" });
    expect(closed("answered", null)).toEqual({ kind: "answered", answer: "morning" });
    expect(closed("pending", "무시함")).toBeNull();
  });
});

describe("withBotAnswersSent", () => {
  it("locks a sent batch and gives each question its picks back when unlocked", () => {
    const first = question(1, "pending");
    const second = question(2, "pending");
    const drafts = new Map([
      ["1", { choice: "morning" }],
      ["2", { custom: "at noon" }],
    ]);
    const sentId = MessageId.make("answers-1");
    const locked = withBotAnswersSent(drafts, [{ question: first, answer: "morning" }], sentId);
    expect(botQuestionAnswer(first, locked.get("1"))).toBeNull();
    expect(botQuestionAnswer(second, locked.get("2"))).toBe("at noon");
    // Stop cancels a message the bot had not read, which gives that question back.
    const sentRow = (status: string) =>
      [{ item: { type: "user_message", messageId: sentId, status } }] as never;
    expect(droppedBotAnswerKeys(locked, sentRow("pending"))).toEqual([]);
    expect(droppedBotAnswerKeys(locked, sentRow("cancelled"))).toEqual(["1"]);
    const unlocked = withoutBotAnswersSent(locked, ["1"]);
    expect(unlocked.get("1")).toEqual({ choice: "morning" });
  });
});

const time = (minute: number) =>
  DateTime.makeUnsafe(`2026-12-19T10:${String(minute).padStart(2, "0")}:00.000Z`);
const row = (
  id: string,
  runId: string | null,
  minute: number,
  fields: Record<string, unknown>,
) => ({
  item: {
    id,
    runId,
    ordinal: minute,
    status: "completed",
    providerTurnId: `turn-${runId}`,
    nativeItemRef: null,
    startedAt: time(minute),
    updatedAt: time(minute),
    ...fields,
  } as unknown as OrchestrationV2TurnItem,
});
const prompt = (id: string, runId: string | null, minute: number) =>
  row(id, runId, minute, {
    type: "user_message",
    createdBy: "user",
    messageId: `message-${id}`,
    text: "Go on.",
  });
const sent = (id: string, runId: string, minute: number, text: string, final = false) =>
  row(id, runId, minute, {
    type: "dynamic_tool",
    toolName: "mcp__t3-code__send_message",
    nativeItemRef: { driver: "claudeAgent", nativeId: `toolu_${id}`, strength: "strong" },
    output: { sentMessage: text, emotion: { label: "thinking" }, final },
  });
const reply = (id: string, runId: string | null, minute: number, text: string) =>
  row(id, runId, minute, { type: "assistant_message", messageId: `message-${id}`, text });

describe("findBotTodoMessage", () => {
  const rows = [
    prompt("ask", "run-1", 0),
    sent("told", "run-1", 1, "Sorted.", true),
    reply("told-copy", "run-1", 2, "Sorted."),
  ];
  const search = async (sourceIds: ReadonlyArray<string>, picked: number | null = null) => {
    const registry = AtomRegistry.make();
    const found = sourceIds.map((sourceId) => ({
      sourceId,
      kinds: ["added"],
      at: "",
      excerpt: "",
    }));
    const pick = vi.fn(async (messages: BotTodoMessages) =>
      picked === null ? null : messages[picked]!,
    );
    const result = await findBotTodoMessage({
      registry,
      details: {
        timelineVisibleTurnItemsAtom: () => Atom.make(rows),
        historyAtom: () => Atom.make({ hasMoreHistory: false }),
      } as never,
      loadEarlier: { label: "load", run: () => Effect.succeed({ _tag: "noop" }) } as never,
      findMessages: { label: "find", run: () => Effect.succeed(found) } as never,
      thread: { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("bot") },
      todoId: "todo-sort",
      pick,
    });
    return { result, asked: pick.mock.calls.length > 0 };
  };

  it("goes to the only message, and asks which one when there are several", async () => {
    expect(await search(["message-ask"])).toMatchObject({
      result: { _tag: "found", item: { id: "ask" } },
      asked: false,
    });
    // A final sent message is drawn as the settled reply that repeats it.
    expect(await search(["message-ask", "told"], 1)).toMatchObject({
      result: { _tag: "found", item: { id: "told-copy" } },
      asked: true,
    });
    expect(await search(["message-ask", "told"])).toEqual({ result: null, asked: true });
    expect(await search([])).toEqual({
      result: { _tag: "failed", reason: "missing" },
      asked: false,
    });
  });
});

describe("botQuestionMessageStep", () => {
  const question = (
    askedMinute: number,
    fields: { readonly messageToolUseId?: string; readonly resolvedMinute?: number } = {},
  ): BotQuestion => ({
    id: 1,
    text: "Which one?",
    options: ["A", "B"],
    recommended: null,
    reason: null,
    status: fields.resolvedMinute === undefined ? "pending" : "answered",
    answer: null,
    askedAt: DateTime.formatIso(time(askedMinute)),
    resolvedAt:
      fields.resolvedMinute === undefined ? null : DateTime.formatIso(time(fields.resolvedMinute)),
    closeReason: null,
    ...(fields.messageToolUseId === undefined ? {} : { messageToolUseId: fields.messageToolUseId }),
  });
  const loaded = { hasMoreHistory: false };
  const rows = [
    prompt("start-1", "run-1", 0),
    sent("early", "run-1", 9, "Earlier update."),
    prompt("start-2", "run-2", 10),
    sent("update", "run-2", 11, "Here is the choice."),
    sent("final", "run-2", 14, "Answer in the Questions tab.", true),
    reply("final-copy", "run-2", 14, "Answer in the Questions tab."),
  ];

  it("finds the named message, as the settled reply that replaced a final one", () => {
    const step = (toolUseId: string) =>
      botQuestionMessageStep({
        question: question(12, { messageToolUseId: toolUseId }),
        rows,
        history: loaded,
      });
    expect(step("toolu_update")).toMatchObject({ _tag: "found", item: { id: "update" } });
    expect(step("toolu_final")).toMatchObject({ _tag: "found", item: { id: "final-copy" } });
  });

  it("without a name, takes the first message the bot's hook lets ask, else the last one before", () => {
    const step = (minute: number, list = rows, resolvedMinute?: number) =>
      botQuestionMessageStep({
        question: question(minute, resolvedMinute === undefined ? {} : { resolvedMinute }),
        rows: list,
        history: loaded,
      });
    // The bot sends the message that asks right after it adds the question, in this run or the next.
    expect(step(10)).toMatchObject({ _tag: "found", item: { id: "update" } });
    expect(step(13)).toMatchObject({ _tag: "found", item: { id: "final-copy" } });
    expect(step(8)).toMatchObject({ _tag: "found", item: { id: "early" } });
    // Nothing asked it after, so the bot asked before recording it.
    expect(step(15)).toMatchObject({ _tag: "found", item: { id: "final-copy" } });
    // Later than the window, a message asks only by citing the number, while the question waits.
    const cited = [...rows, sent("late", "run-3", 30, "질문 #1에 답해 주세요. PR #1도 봤습니다.")];
    expect(step(20, cited)).toMatchObject({ _tag: "found", item: { id: "late" } });
    expect(step(20, cited, 25)).toMatchObject({ _tag: "found", item: { id: "final-copy" } });
    const otherNumber = [...rows, sent("late", "run-3", 30, "질문 12와 PR #1을 봐 주세요.")];
    expect(step(20, otherNumber)).toMatchObject({ _tag: "found", item: { id: "final-copy" } });
  });

  it("falls back to the ask's time when the named message is not loaded", () => {
    expect(
      botQuestionMessageStep({
        question: question(10, { messageToolUseId: "toolu_gone" }),
        rows,
        history: loaded,
      }),
    ).toMatchObject({ _tag: "found", item: { id: "update" } });
  });

  it("loads older history until the ask is loaded, and a gap before calling it missing", () => {
    expect(
      botQuestionMessageStep({
        question: question(5),
        rows: rows.slice(1),
        history: { hasMoreHistory: true },
      }),
    ).toEqual({ _tag: "load" });
    const silent = [prompt("start-1", "run-1", 0), prompt("start-3", "run-3", 20)];
    expect(
      botQuestionMessageStep({
        question: question(21),
        rows: silent,
        history: {
          hasMoreHistory: false,
          gaps: [{ seamItemId: "seam", ordinal: 9, afterOrdinal: 0 }],
        },
      }),
    ).toEqual({ _tag: "load", gapSeamItemId: "seam" });
    expect(
      botQuestionMessageStep({ question: question(21), rows: silent, history: loaded }),
    ).toEqual({ _tag: "missing" });
  });

  it("first loads a gap that opens right after the last row before the ask", () => {
    const step = (
      minute: number,
      list: typeof rows,
      gap: { seamItemId: string; ordinal: number; afterOrdinal: number },
    ) =>
      botQuestionMessageStep({
        question: question(minute),
        rows: list,
        history: { hasMoreHistory: false, gaps: [gap] },
      });
    // The message that asked may lie in the gap.
    expect(
      step(15, [...rows.slice(0, 2), prompt("start-3", "run-3", 20)], {
        seamItemId: "start-3",
        ordinal: 20,
        afterOrdinal: 9,
      }),
    ).toEqual({ _tag: "load", gapSeamItemId: "start-3" });
    // Rows stand between the ask and the gap, so the gap holds nothing sent after the ask.
    expect(
      step(9, [...rows.slice(0, 4), prompt("start-5", "run-5", 50)], {
        seamItemId: "start-5",
        ordinal: 50,
        afterOrdinal: 11,
      }),
    ).toMatchObject({ _tag: "found", item: { id: "early" } });
  });

  it("groups questions under their messages and leaves out one whose message is not loaded", () => {
    const byMessage = botQuestionsByMessage({
      questions: [
        { ...question(10), id: 1 },
        { ...question(10), id: 2 },
        { ...question(13), id: 3 },
        { ...question(5), id: 4 },
      ],
      rows: rows.slice(1),
      history: { hasMoreHistory: true },
    });
    expect([...byMessage].map(([itemId, shown]) => [itemId, shown.map(({ id }) => id)])).toEqual([
      ["update", [1, 2]],
      ["final-copy", [3]],
    ]);
  });
});

describe("bot to-do deletion", () => {
  it("collects open descendants without overwriting already-done children and detaches cancelled subtrees", () => {
    const tree = parseBotTodoTree(
      JSON.stringify([
        todo("todo-parent", "doing", null, { title: "Ship v2" }),
        todo("todo-done", "done", "todo-parent", { title: "Already finished" }),
        todo("todo-open", "open", "todo-parent", { title: "Write tests" }),
        todo("todo-grand", "waiting", "todo-open", { title: "Check CI" }),
        todo("todo-already-cancelled", "cancelled", "todo-parent", { title: "Dropped" }),
        todo("todo-leaf", "open", null, { title: "Buy milk" }),
        todo("todo-closed-root", "done", null, { title: "Old work" }),
      ]),
    )!;

    // A cancelled child under an open parent is detached to Closed to-dos while done children stay.
    expect(ids(tree.open)).toEqual(["todo-leaf", "todo-parent"]);
    expect(ids(tree.open[1]!.children)).toEqual(["todo-open", "todo-done"]);
    expect(ids(tree.closed)).toEqual(["todo-closed-root", "todo-already-cancelled"]);

    const parent = tree.open[1]!;
    const leaf = tree.open[0]!;
    const closedRoot = tree.closed[0]!;
    expect(canDeleteBotTodo(parent)).toBe(true);
    expect(canDeleteBotTodo(leaf)).toBe(true);
    expect(canDeleteBotTodo(closedRoot)).toBe(false);
    expect(botTodoOpenDescendantCount(parent)).toBe(2);
    expect(botTodoOpenDescendantCount(leaf)).toBe(0);
    expect(collectBotTodosToDelete(parent)).toEqual([
      { id: "todo-parent", title: "Ship v2", parentId: null },
      { id: "todo-open", title: "Write tests", parentId: "todo-parent" },
      { id: "todo-grand", title: "Check CI", parentId: "todo-open" },
    ]);

    // Optimistically deleting a child detaches it out of Open to-dos immediately.
    const afterChild = applyPendingBotTodoDeletes(tree, new Set(["todo-open", "todo-grand"]));
    expect(ids(afterChild.open)).toEqual(["todo-leaf", "todo-parent"]);
    expect(ids(afterChild.open[1]!.children)).toEqual(["todo-done"]);
    expect(ids(afterChild.closed)).toEqual([
      "todo-open",
      "todo-closed-root",
      "todo-already-cancelled",
    ]);

    // Deleting the parent moves the whole parent tree (with its done child intact) to Closed to-dos.
    const afterParent = applyPendingBotTodoDeletes(
      tree,
      new Set(["todo-parent", "todo-open", "todo-grand"]),
    );
    expect(ids(afterParent.open)).toEqual(["todo-leaf"]);
    expect(afterParent.closed[0]?.id).toBe("todo-parent");
    expect(afterParent.closed[0]?.children.map((child) => [child.id, child.status])).toEqual([
      ["todo-open", "cancelled"],
      ["todo-done", "done"],
    ]);
  });

  it("formats and parses deleted to-do notifications with non-user framing and child ids", () => {
    const text = formatBotDeletedTodos([
      { id: "todo-parent", title: "Ship\nv2", parentId: null },
      { id: "todo-child", title: "Write tests", parentId: "todo-parent" },
      { id: "todo-child", title: "Duplicate ignored", parentId: "todo-parent" },
    ]);
    const lines = text.split("\n");
    expect(lines[0]).toBe(BOT_DELETED_TODOS_MARKER);
    expect(lines[1]).toContain("not typed by the user");
    expect(lines.slice(2, -1)).toEqual([
      "- todo-parent (Ship v2)",
      "- todo-child (Write tests) (sub-to-do of todo-parent)",
    ]);
    expect(isBotDeletedTodosMessage(text)).toBe(true);
    expect(isBotDeletedTodosMessage(`quoted\n${text}`)).toBe(false);
    expect(parseBotDeletedTodosMessage(text)).toEqual([
      { id: "todo-parent", title: "Ship v2", parentId: null },
      { id: "todo-child", title: "Write tests", parentId: "todo-parent" },
    ]);
    expect(parseBotDeletedTodosMessage(`${BOT_DELETED_TODOS_MARKER}\nnot json`)).toBeNull();
  });

  it("batches rapid deletes, merges into a queued notification, falls back on edit race, and rolls back on failure", async () => {
    vi.useFakeTimers();
    try {
      const environmentId = EnvironmentId.make("environment-bot-delete");
      const botRef = { environmentId, threadId: botThreadId(environmentId) };
      const shell = presentThreadShell(environmentId, {
        ...v2ThreadShell,
        id: botRef.threadId,
      });
      const registry = AtomRegistry.make();
      let queuedRuns: ReadonlyArray<BotQueuedRunCandidate> = [];
      let nextMsg = 0;
      const startTurn = vi.fn<
        (args: {
          readonly environmentId: EnvironmentId;
          readonly input: {
            readonly text?: string;
            readonly message: { readonly text: string };
            readonly dispatchMode?: string;
          };
        }) => Promise<AtomCommandResult<unknown, unknown>>
      >(async () => AsyncResult.success({ sequence: 1 }));
      const editQueuedRun = vi.fn<
        (args: {
          readonly environmentId: EnvironmentId;
          readonly input: { readonly runId: RunId; readonly text: string };
        }) => Promise<AtomCommandResult<unknown, unknown>>
      >(async () => AsyncResult.success({ sequence: 2 }));

      const batcher = createBotTodoDeleteBatcher({
        registry,
        readShell: () => shell,
        readQueuedRuns: () => queuedRuns,
        startTurn: startTurn as never,
        editQueuedRun: editQueuedRun as never,
        newMessageId: () => MessageId.make(`msg-${++nextMsg}`),
        delayMs: 1000,
      });

      // Two rapid deletes within the window flush as one queued turn.
      batcher.enqueue({
        botRef,
        items: [{ id: "todo-a", title: "First", parentId: null }],
      });
      vi.advanceTimersByTime(500);
      batcher.enqueue({
        botRef,
        items: [{ id: "todo-b", title: "Second", parentId: null }],
      });
      expect(registry.get(botTodoPendingDeletesAtom(environmentId))).toEqual(
        new Set(["todo-a", "todo-b"]),
      );
      expect(startTurn).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1000);
      expect(startTurn).toHaveBeenCalledTimes(1);
      const firstInput = startTurn.mock.calls[0]![0].input;
      expect(firstInput.dispatchMode).toBeUndefined();
      expect(parseBotDeletedTodosMessage(firstInput.message.text)).toEqual([
        { id: "todo-a", title: "First", parentId: null },
        { id: "todo-b", title: "Second", parentId: null },
      ]);

      // While that run is still queued, another delete merges into it in place via editQueuedRun.
      queuedRuns = [
        {
          run: { id: RunId.make("run-queued-1"), status: "queued" },
          message: { text: firstInput.message.text },
        },
      ];
      batcher.enqueue({
        botRef,
        items: [{ id: "todo-c", title: "Third", parentId: null }],
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(editQueuedRun).toHaveBeenCalledTimes(1);
      expect(startTurn).toHaveBeenCalledTimes(1);
      expect(parseBotDeletedTodosMessage(editQueuedRun.mock.calls[0]![0].input.text)).toEqual([
        { id: "todo-a", title: "First", parentId: null },
        { id: "todo-b", title: "Second", parentId: null },
        { id: "todo-c", title: "Third", parentId: null },
      ]);

      // If editQueuedRun fails (e.g. the queued run already started), send only the new item.
      editQueuedRun.mockResolvedValueOnce(
        AsyncResult.failure(Cause.fail(new Error("Run is no longer queued"))),
      );
      batcher.enqueue({
        botRef,
        items: [{ id: "todo-d", title: "Fourth", parentId: null }],
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(startTurn).toHaveBeenCalledTimes(2);
      expect(parseBotDeletedTodosMessage(startTurn.mock.calls[1]![0].input.message.text)).toEqual([
        { id: "todo-d", title: "Fourth", parentId: null },
      ]);

      // If startTurn fails, roll back only the failed batch's pending ids and notify caller.
      queuedRuns = [];
      startTurn.mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Offline"))));
      const onFailure = vi.fn();
      batcher.enqueue({
        botRef,
        items: [{ id: "todo-e", title: "Fifth", parentId: null }],
        onFailure,
      });
      expect(registry.get(botTodoPendingDeletesAtom(environmentId)).has("todo-e")).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(registry.get(botTodoPendingDeletesAtom(environmentId)).has("todo-e")).toBe(false);
      expect(registry.get(botTodoPendingDeletesAtom(environmentId)).has("todo-a")).toBe(true);
      expect(onFailure).toHaveBeenCalledTimes(1);

      // An item deleted while a flush is already in flight is buffered and sent once the flight settles.
      let resolveFlight!: (value: AtomCommandResult<unknown, unknown>) => void;
      startTurn.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFlight = resolve;
          }),
      );
      batcher.enqueue({
        botRef,
        items: [{ id: "todo-f", title: "Sixth", parentId: null }],
      });
      const firstFlush = batcher.flushNow(environmentId);
      batcher.enqueue({
        botRef,
        items: [{ id: "todo-g", title: "Seventh", parentId: null }],
      });
      resolveFlight(AsyncResult.success({ sequence: 3 }));
      await firstFlush;
      expect(startTurn).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1000);
      expect(startTurn).toHaveBeenCalledTimes(5);
      expect(parseBotDeletedTodosMessage(startTurn.mock.calls[4]![0].input.message.text)).toEqual([
        { id: "todo-g", title: "Seventh", parentId: null },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("bot to-do regrouping", () => {
  const environmentId = EnvironmentId.make("bot-regroup");
  const threadId = botThreadId(environmentId);
  const shell = presentThreadShell(environmentId, { ...v2ThreadShell, id: threadId });
  const at = DateTime.makeUnsafe("2026-12-29T00:00:00.000Z");
  const request = "[t3-todo-regroup v1]\n할 일을 서비스별로 다시 묶어 줘";
  const threadWith = (runStatus: OrchestrationV2RunStatus, text: string) => {
    const run: OrchestrationV2Run = {
      id: RunId.make("run"),
      threadId,
      ordinal: 1,
      providerInstanceId: shell.providerInstanceId,
      modelSelection: shell.modelSelection,
      providerThreadId: null,
      // A steered request joins a turn that another message started.
      userMessageId: MessageId.make("turn-start"),
      rootNodeId: null,
      activeAttemptId: null,
      status: runStatus,
      requestedAt: at,
      startedAt: at,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    };
    const message: OrchestrationV2ConversationMessage = {
      createdBy: "user",
      creationSource: "web",
      id: MessageId.make("regroup"),
      threadId,
      runId: run.id,
      nodeId: null,
      role: "user",
      text,
      attachments: [],
      streaming: false,
      createdAt: at,
      updatedAt: at,
    };
    return { ...v2Projection, runs: [run], messages: [message] };
  };
  const liveState = (sequence: number, data = v2Projection): EnvironmentThreadState => ({
    ...EMPTY_ENVIRONMENT_THREAD_STATE,
    status: "live",
    sequence,
    data: Option.some(data),
  });
  const setup = () => {
    const registry = AtomRegistry.make();
    const threadStateAtom = Atom.make(liveState(1)).pipe(Atom.keepAlive);
    const startTurn = vi.fn<Parameters<typeof requestBotTodoRegroup>[0]["startTurn"]>();
    const press = (messageId = "regroup") =>
      requestBotTodoRegroup({
        registry,
        shell,
        messageId: MessageId.make(messageId),
        threadStateAtom,
        startTurn,
      });
    return {
      registry,
      threadStateAtom,
      startTurn,
      press,
      [Symbol.dispose]: () => registry.dispose(),
    };
  };

  it("sends one request however often it is pressed, and the next only after that run ended", async () => {
    using fixture = setup();
    const { registry, threadStateAtom, startTurn, press } = fixture;
    const { promise: accepted, resolve: accept } =
      Promise.withResolvers<AtomCommandResult<{ readonly sequence: number }, unknown>>();
    startTurn.mockReturnValueOnce(accepted).mockResolvedValue(AsyncResult.success({ sequence: 9 }));

    const first = press();
    expect(await Promise.all([press(), press()])).toEqual([null, null]);
    accept(AsyncResult.success({ sequence: 5 }));
    await accepted;
    // The server has the request, and the thread on this device does not show it yet.
    expect(await press()).toBeNull();
    registry.set(threadStateAtom, liveState(4));
    expect(await press()).toBeNull();

    registry.set(threadStateAtom, liveState(5, threadWith("queued", request)));
    expect((await first)?._tag).toBe("Success");
    expect(await press()).toBeNull();
    registry.set(threadStateAtom, liveState(6, threadWith("running", request)));
    expect(await press()).toBeNull();
    expect(startTurn).toHaveBeenCalledTimes(1);
    const { input } = startTurn.mock.calls[0]![0];
    expect(input.threadId).toBe(threadId);
    expect(input.message.text).toBe(request);
    // No queue pin: the server steers it into a running turn, as it does a typed message.
    expect(input.dispatchMode).toBeUndefined();

    registry.set(threadStateAtom, liveState(9, threadWith("completed", request)));
    expect((await press())?._tag).toBe("Success");
    expect(startTurn).toHaveBeenCalledTimes(2);
  });

  it("can be pressed again after a send that failed, and sends nothing before the thread is loaded", async () => {
    using fixture = setup();
    const { registry, threadStateAtom, startTurn, press } = fixture;
    startTurn
      .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Offline"))))
      .mockResolvedValue(AsyncResult.success({ sequence: 1 }));
    expect((await press())?._tag).toBe("Failure");
    expect((await press())?._tag).toBe("Success");
    registry.set(threadStateAtom, EMPTY_ENVIRONMENT_THREAD_STATE);
    expect(await press()).toBeNull();
    expect(startTurn).toHaveBeenCalledTimes(2);
  });

  it("repeats a request without an answer as the same command, until the thread shows it", async () => {
    using fixture = setup();
    const { registry, threadStateAtom, startTurn, press } = fixture;
    startTurn.mockResolvedValue(
      AsyncResult.failure(
        Cause.fail(
          new EnvironmentRpcUnavailableError({
            environmentId,
            message: "Late",
            outcomeUnknown: true,
          }),
        ),
      ),
    );
    await press("regroup");
    await press("again");
    registry.set(threadStateAtom, liveState(5, threadWith("completed", request)));
    await press("later");
    const [first, repeated, later] = startTurn.mock.calls.map(([{ input }]) => ({
      commandId: input.commandId,
      messageId: input.message.messageId,
    }));
    expect(first).toEqual({ commandId: expect.any(String), messageId: "regroup" });
    expect(repeated).toEqual(first);
    expect(later).toMatchObject({ messageId: "later" });
    expect(later?.commandId).not.toBe(first?.commandId);
  });

  it("counts a request only while its run is unfinished, and never a message that quotes one", () => {
    const openIn = (status: OrchestrationV2RunStatus, text = request) =>
      hasOpenBotTodoRegroup(threadWith(status, text));
    expect([openIn("queued"), openIn("running")]).toEqual([true, true]);
    expect([openIn("failed"), openIn("interrupted"), openIn("cancelled")]).toEqual([
      false,
      false,
      false,
    ]);
    expect(openIn("running", `What does this do?\n${request}`)).toBe(false);
  });

  it("stays open after a turn that ended without reading it, until the server moved or dropped it", () => {
    const { item } = v2MessageRow(request, 1);
    if (item.type !== "user_message") throw new Error("Expected a user message");
    const openWith = (status: OrchestrationV2TurnItem["status"]) =>
      hasOpenBotTodoRegroup({
        ...threadWith("completed", request),
        turnItems: [{ ...item, inputIntent: "steer", status }],
      });
    expect([openWith("pending"), openWith("completed"), openWith("cancelled")]).toEqual([
      true,
      false,
      false,
    ]);
  });
});

describe("bot review to-do closing", () => {
  it("optimistically moves pending-closed review items to closed and supports deleting review items", () => {
    const tree = parseBotTodoTree(
      JSON.stringify([
        todo("open-1", "doing"),
        todo("rev-1", "review"),
        todo("rev-2", "review"),
        todo("rev-2-sub", "review", "rev-2"),
        todo("done-1", "done"),
      ]),
    )!;

    const afterSingle = applyPendingBotTodoCloses(tree, new Set(["rev-1"]));
    expect(ids(afterSingle.review)).toEqual(["rev-2"]);
    expect(ids(afterSingle.closed)).toEqual(["rev-1", "done-1"]);
    expect(afterSingle.closed[0]?.status).toBe("done");

    const afterChildOnly = applyPendingBotTodoCloses(tree, new Set(["rev-2-sub"]));
    expect(ids(afterChildOnly.review)).toEqual(["rev-2", "rev-1"]);
    expect(afterChildOnly.review[0]?.children[0]?.status).toBe("done");

    const afterAll = applyPendingBotTodoCloses(tree, new Set(closeAllIds(tree)));
    expect(afterAll.review).toEqual([]);
    expect(ids(afterAll.closed)).toEqual(["rev-2", "rev-1", "done-1"]);

    const afterDelete = applyPendingBotTodoDeletes(tree, new Set(["rev-1"]));
    expect(ids(afterDelete.review)).toEqual(["rev-2"]);
    expect(afterDelete.closed[0]?.id).toBe("rev-1");
    expect(afterDelete.closed[0]?.status).toBe("cancelled");
  });

  const closerFixture = (name: string) => {
    const environmentId = EnvironmentId.make(`environment-bot-close-${name}`);
    const registry = AtomRegistry.make();
    const closeTodos = vi.fn(
      async (_args: {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly todoIds: ReadonlyArray<string> };
      }): Promise<AtomCommandResult<unknown, unknown>> => AsyncResult.success({ closedIds: [] }),
    );
    const failure = (rowKey: string | null) => {
      const found = registry.get(botTodoCloseErrorsAtom(environmentId)).get(rowKey);
      return found === undefined ? null : botTodoCloseErrorText(found, mSource);
    };
    return {
      environmentId,
      registry,
      closeTodos,
      closer: createBotTodoCloser({ registry, closeTodos }),
      pending: () => [...registry.get(botTodoPendingClosesAtom(environmentId))],
      held: () => registry.get(botTodoHeldClosesAtom(environmentId)),
      revision: () => registry.get(botTodoFileRevisionAtom(environmentId)),
      failure,
      sent: () => closeTodos.mock.calls.map(([args]) => args.input.todoIds),
    };
  };

  it("closes a row now, and brings back only a failed one with the reason", async () => {
    const { environmentId, closer, closeTodos, pending, failure, revision, sent } =
      closerFixture("now");
    const tree = parseBotTodoTree(
      JSON.stringify([
        todo("parent", "review"),
        todo("child", "review", "parent"),
        todo("child-done", "done", "parent"),
        todo("solo", "review"),
      ]),
    )!;
    const parent = findReviewBotTodo(tree, "parent")!;
    expect(findReviewBotTodo(tree, "child")?.id).toBe("child");
    expect(findReviewBotTodo(tree, "child-done")).toBeNull();
    const close = { environmentId, rowKey: "parent", todoIds: collectBotTodosToClose(parent) };

    for (const [error, shown] of [
      [new BotCloseTodosError({ reason: "write_failed" }), "Could not save the to-do list."],
      [new Error("Offline"), "Offline"],
    ] as const) {
      closeTodos.mockResolvedValueOnce(AsyncResult.failure(Cause.fail(error)));
      const closing = closer.close(close);
      expect(pending()).toEqual(["parent", "child"]);
      expect(failure("parent")).toBeNull();
      // Closing what is on its way already sends nothing again.
      expect(await closer.close(close)).toBe(false);
      expect(await closing).toBe(false);
      expect(pending()).toEqual([]);
      expect(failure("parent")).toBe(`Could not close the to-dos. ${shown}`);
    }
    expect(revision()).toBe(0);

    expect(await closer.close({ environmentId, rowKey: "solo", todoIds: ["solo"] })).toBe(true);
    expect(await closer.close(close)).toBe(true);
    expect(sent().at(-1)).toEqual(["parent", "child"]);
    expect(failure("parent")).toBeNull();
    expect(revision()).toBe(2);
    expect(applyPendingBotTodoCloses(tree, new Set(pending())).review).toEqual([]);

    // The refreshed file ends what it shows as closed.
    closer.read(
      environmentId,
      listOf(todo("parent", "done"), todo("child", "done", "parent"), todo("solo", "review")),
    );
    expect(pending()).toEqual(["solo"]);
  });

  it("ends a failure with the next close, and once its to-dos no longer wait", async () => {
    const { environmentId, closer, closeTodos, failure } = closerFixture("failures");
    const close = (rowKey: string | null, ...todoIds: string[]) =>
      closer.close({ environmentId, rowKey, todoIds });
    const failOnce = () =>
      closeTodos.mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Offline"))));

    failOnce();
    await close(null, "a", "b");
    expect(failure(null)).toBe("Could not close the to-dos. Offline");
    await close("a", "a");
    expect(failure(null)).toBeNull();

    failOnce();
    await close("b", "b");
    closer.read(environmentId, listOf(todo("b", "review")));
    expect(failure("b")).toBe("Could not close the to-do. Offline");
    closer.read(environmentId, listOf(todo("b", "done"), todo("c", "review")));
    expect(failure("b")).toBeNull();
  });

  // The server closes everything open under a to-do along with it.
  it("leaves out a held to-do that would take an undone or a new one along", async () => {
    vi.useFakeTimers();
    try {
      const { environmentId, closer, held, sent } = closerFixture("parent");
      const hold = (rowKey: string | null, ...todoIds: string[]) =>
        closer.hold({ environmentId, rowKey, title: rowKey, todoIds });
      const parent = [
        todo("parent", "review"),
        todo("undone", "review", "parent"),
        todo("other", "review", "parent"),
      ];
      closer.read(
        environmentId,
        listOf(...parent, todo("solo", "review"), todo("moved", "review")),
      );
      hold("undone", "undone");
      hold(null, "parent", "other", "solo", "moved");
      closer.undo(environmentId, held()[0]!.id);
      closer.read(
        environmentId,
        listOf(
          ...parent,
          todo("solo", "review"),
          todo("solo-new", "open", "solo"),
          todo("moved", "doing"),
        ),
      );
      await vi.advanceTimersByTimeAsync(BOT_TODO_UNDO_SECONDS * 1000);
      expect(sent()).toEqual([["other"]]);

      // Closing the parent at once takes what is held under it along.
      hold("undone", "undone");
      await closer.close({ environmentId, rowKey: "parent", todoIds: ["parent", "undone"] });
      expect(held()).toEqual([]);
      expect(sent().at(-1)).toEqual(["parent", "undone"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends a held close when its time is over, unless it is taken back", async () => {
    vi.useFakeTimers();
    try {
      const { environmentId, closer, closeTodos, pending, held, failure, sent } =
        closerFixture("held");
      const hold = (rowKey: string | null, ...todoIds: string[]) =>
        closer.hold({ environmentId, rowKey, title: rowKey, todoIds });

      hold("group", "a", "b");
      hold("solo", "solo");
      expect(held().map((item) => [item.rowKey, item.todoIds])).toEqual([
        ["group", ["a", "b"]],
        ["solo", ["solo"]],
      ]);
      // Closing the rest leaves out what is held already.
      hold(null, "a", "b", "solo", "c");
      expect(held().at(-1)?.todoIds).toEqual(["c"]);

      await vi.advanceTimersByTimeAsync((BOT_TODO_UNDO_SECONDS - 1) * 1000);
      expect(closeTodos).not.toHaveBeenCalled();
      closer.undo(environmentId, held()[0]!.id);

      closeTodos.mockResolvedValueOnce(
        AsyncResult.failure(Cause.fail(new BotCloseTodosError({ reason: "write_failed" }))),
      );
      await vi.advanceTimersByTimeAsync(1000);
      expect(sent()).toEqual([["solo"], ["c"]]);
      expect(held()).toEqual([]);
      expect(pending()).toEqual(["c"]);
      expect(failure("solo")).toBe("Could not close the to-do. Could not save the to-do list.");

      // A client that stops sends everything it still holds in one request.
      hold("a", "a");
      hold("b", "b");
      closer.flush();
      expect(held()).toEqual([]);
      await vi.advanceTimersByTimeAsync(BOT_TODO_UNDO_SECONDS * 1000);
      expect(sent().slice(2)).toEqual([["a", "b"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("puts groups first and keeps a held close in its place until it is sent", () => {
    const { review } = parseBotTodoTree(
      JSON.stringify([
        todo("solo-1", "review"),
        todo("group", "review", null, { title: "Group", reviewGroup: true }),
        todo("a", "review", "group"),
        todo("b", "review", "group"),
        todo("solo-2", "review"),
        todo("release", "doing"),
        todo("release-part", "review", "release"),
      ]),
    )!;
    const held = (rowKey: string | null, ...todoIds: string[]) => ({
      id: `hold-${rowKey}`,
      rowKey,
      title: rowKey,
      todoIds,
      sendsAt: 0,
    });
    const section = (...holds: ReadonlyArray<ReturnType<typeof held>>) =>
      deriveBotReviewSection({ review, held: holds, collapsed: NONE, expandedClosed: NONE });
    const outline = (...holds: ReadonlyArray<ReturnType<typeof held>>) => {
      const { branches, singles } = section(...holds);
      return [...reviewOutline(branches), "-", ...reviewOutline(singles)];
    };

    expect(outline()).toEqual([
      "[release] (release-part)",
      "  release-part (release-part)",
      "[group] (b a)",
      "  b (b)",
      "  a (a)",
      "-",
      "solo-2 (solo-2)",
      "solo-1 (solo-1)",
    ]);
    expect(outline(held("group", "a", "b"), held("solo-1", "solo-1"))).toEqual([
      "[release] (release-part)",
      "  release-part (release-part)",
      "undo a b",
      "-",
      "solo-2 (solo-2)",
      "undo solo-1",
    ]);
    // A group stays while a row in it can come back, also when nothing in it is left to close.
    expect(outline(held("a", "a"), held("b", "b")).slice(2, 5)).toEqual([
      "[group] ()",
      "  undo b",
      "  undo a",
    ]);
    const all = held(null, "solo-1", "a", "b", "solo-2", "release-part");
    expect(section(all)).toEqual({ closeIds: [], heldAbove: [all], branches: [], singles: [] });

    // Every held close can be taken back, also a second one of the section and one whose row is gone.
    const homeless = [
      held(null, "solo-1"),
      { ...held(null, "solo-2"), id: "hold-later" },
      held("review-path:group", "a", "b"),
    ];
    expect(section(...homeless).heldAbove).toEqual(homeless);
    expect(section(held("closed-meanwhile", "closed-meanwhile")).heldAbove).toEqual([]);
  });

  it("shows what is closed under a row that was collapsed while it was open", () => {
    const { review } = listOf(todo("parent", "review"), todo("part", "done", "parent"));
    const { singles } = deriveBotReviewSection({
      review,
      held: [],
      collapsed: new Set(["parent"]),
      expandedClosed: NONE,
    });
    expect(singles).toMatchObject([
      { key: "parent", branch: false, children: [{ kind: "completed", count: 1 }] },
    ]);
  });

  it("mentions a to-do as one context reference, once per to-do", () => {
    const single = { id: "todo-fix-1", title: "  Fix   login bug \n" };
    const group = { id: "rg-cleanup", title: "PR #137 cleanup items" };
    const chip = "[Fix login bug](t3-context://v1/todo/todo_todo-fix-1)";

    expect(appendBotTodoMention("", single)).toBe(`${chip} `);
    expect(appendBotTodoMention("이거 확인해줘", single)).toBe(`이거 확인해줘 ${chip} `);
    expect(appendBotTodoMention(`${chip} `, group)).toBe(
      `${chip} [PR #137 cleanup items](t3-context://v1/todo/todo_rg-cleanup) `,
    );
    expect(appendBotTodoMention(`${chip} 확인`, single)).toBe(`${chip} 확인`);
  });
});

describe("paired bot thread matching", () => {
  const mbp4 = EnvironmentId.make("environment-mbp4");
  const mbp3 = EnvironmentId.make("environment-mbp3");
  const other = EnvironmentId.make("environment-other");

  it("matches launched threads by their launcher or a paired bot's group and excludes delegations", () => {
    const groups = new Set(["group-mbp4", "group-mbp3"]);
    const bots = new Set(
      [mbp4, mbp3].map((id) => threadKey({ environmentId: id, threadId: botThreadId(id) })),
    );
    const launched = (thread: Parameters<typeof isBotLaunchedThread>[0]) =>
      isBotLaunchedThread(thread, mbp4, bots, groups);
    const base = {
      createdBy: "agent" as const,
      creationSource: "mcp" as const,
      lineage: {
        rootThreadId: ThreadId.make("t-1"),
        parentThreadId: null,
        relationshipToParent: null,
      },
      delegatedFrom: undefined,
    };
    const here = { threadId: botThreadId(mbp4) };
    const linked = { environmentId: mbp3, threadId: botThreadId(mbp3), title: "Bot" };
    expect(launched({ ...base, launchedFrom: here })).toBe(true);
    expect(launched({ ...base, launchedFrom: linked })).toBe(true);
    expect(launched({ ...base, launchedFrom: { threadId: ThreadId.make("thread-other") } })).toBe(
      false,
    );
    expect(
      launched({
        ...base,
        launchedFrom: { environmentId: other, threadId: botThreadId(other) },
      }),
    ).toBe(false);
    expect(launched({ ...base, group: { id: "group-mbp4", name: "Bot 4" } })).toBe(true);
    expect(launched({ ...base, group: { id: "group-mbp3", name: "Bot 3" } })).toBe(true);
    expect(launched({ ...base, group: { id: "group-other", name: "Other" } })).toBe(false);
    expect(
      launched({
        ...base,
        launchedFrom: here,
        delegatedFrom: { environmentId: mbp4, threadId: botThreadId(mbp4), title: "Bot" },
      }),
    ).toBe(false);
    expect(
      launched({
        ...base,
        launchedFrom: linked,
        workflowRun: { environmentId: mbp3, runId: "run", workflow: "review", step: "check" },
      }),
    ).toBe(false);
  });

  it("matches threads remotely delegated by any paired bot", () => {
    const pairedBotKeys = new Set([
      threadKey({ environmentId: mbp4, threadId: botThreadId(mbp4) }),
      threadKey({ environmentId: mbp3, threadId: botThreadId(mbp3) }),
    ]);
    expect(
      isBotRemoteDelegatedThread(
        { delegatedFrom: { environmentId: mbp4, threadId: botThreadId(mbp4), title: "Bot" } },
        pairedBotKeys,
      ),
    ).toBe(true);
    expect(
      isBotRemoteDelegatedThread(
        { delegatedFrom: { environmentId: other, threadId: botThreadId(other), title: "Other" } },
        pairedBotKeys,
      ),
    ).toBe(false);
    expect(isBotRemoteDelegatedThread({ delegatedFrom: undefined }, pairedBotKeys)).toBe(false);
  });
});

describe("selectOfflineSyncedAgents", () => {
  const mbp4 = EnvironmentId.make("environment-mbp4");
  const mbp3 = EnvironmentId.make("environment-mbp3");
  const threadOnMbp4 = ThreadId.make("thread:mbp4-1");
  const threadOnMbp3 = ThreadId.make("thread:mbp3-1");

  const makeAgent = (
    overrides: Partial<BotSyncedCodingAgent> & Pick<BotSyncedCodingAgent, "key" | "environmentId">,
  ): BotSyncedCodingAgent => ({
    kind: "thread",
    machineLabel: null,
    threadId: null,
    subagentId: null,
    title: "Synced agent",
    projectTitle: "t3code",
    model: "claude-opus-4-6",
    group: "finished",
    status: "ready",
    pullRequest: null,
    activityAt: "2026-12-20T12:00:00.000Z",
    startedAt: null,
    settledAt: null,
    ...overrides,
  });

  const makeSnapshot = (
    agents: ReadonlyArray<BotSyncedCodingAgent>,
    capturedAt = "2026-12-20T12:05:00.000Z",
  ): BotPeerWorkSnapshot => ({
    version: 1,
    sourceEnvironmentId: mbp4,
    sourceMachineLabel: "MBP4",
    capturedAt,
    contentHash: "b".repeat(64),
    agents,
    tokenItems: [],
    tokenBuckets: [],
    pricing: "fresh",
  });

  it("hides synced agents while their machine is online and shows them when offline", () => {
    const snapshots = [
      makeSnapshot([
        makeAgent({
          key: `thread:${mbp4}:${threadOnMbp4}`,
          environmentId: mbp4,
          threadId: threadOnMbp4,
          title: "MBP4 coding session",
        }),
        makeAgent({
          key: `task:${mbp4}:remote:${mbp3}:${threadOnMbp3}`,
          kind: "task",
          environmentId: mbp3,
          threadId: threadOnMbp3,
          subagentId: "sub-remote",
          title: "Delegated onto MBP3",
        }),
        makeAgent({
          key: `task:${mbp4}:native-1`,
          kind: "task",
          environmentId: mbp4,
          threadId: null,
          subagentId: "sub-native",
          title: "Native subagent on MBP4",
        }),
      ]),
    ];

    // Both online -> nothing shown from offline snapshots.
    expect(
      selectOfflineSyncedAgents({
        snapshots,
        connectedEnvironmentIds: new Set([mbp4, mbp3]),
        liveThreadKeys: new Set(),
        liveSubagentIds: new Set(),
      }),
    ).toEqual([]);

    // MBP4 goes offline, MBP3 stays online and already shows `threadOnMbp3` live.
    const offline = selectOfflineSyncedAgents({
      snapshots,
      connectedEnvironmentIds: new Set([mbp3]),
      liveThreadKeys: new Set([threadKey({ environmentId: mbp3, threadId: threadOnMbp3 })]),
      liveSubagentIds: new Set(),
    });
    expect(offline.map((entry) => entry.agent.title)).toEqual([
      "MBP4 coding session",
      "Native subagent on MBP4",
    ]);
  });

  it("deduplicates live subagents and keeps the newest snapshot on overlap", () => {
    const older = makeSnapshot(
      [
        makeAgent({
          key: `thread:${mbp4}:${threadOnMbp4}`,
          environmentId: mbp4,
          threadId: threadOnMbp4,
          title: "Older title",
        }),
      ],
      "2026-12-20T11:00:00.000Z",
    );
    const newer = makeSnapshot(
      [
        makeAgent({
          key: `thread:${mbp4}:${threadOnMbp4}`,
          environmentId: mbp4,
          threadId: threadOnMbp4,
          title: "Newer title",
        }),
        makeAgent({
          key: `task:${mbp4}:sub-live`,
          kind: "task",
          environmentId: mbp4,
          subagentId: "sub-live",
          title: "Already live subagent",
        }),
      ],
      "2026-12-20T12:00:00.000Z",
    );
    const offline = selectOfflineSyncedAgents({
      snapshots: [older, newer],
      connectedEnvironmentIds: new Set([mbp3]),
      liveThreadKeys: new Set(),
      liveSubagentIds: new Set(["sub-live"]),
    });
    expect(offline.map((entry) => entry.agent.title)).toEqual(["Newer title"]);
  });
});

describe("groupBotAgentsByRepository", () => {
  const makeRepoIdentity = (canonicalKey: string, name: string): RepositoryIdentity => ({
    canonicalKey,
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: `https://example.com/${name}.git`,
    },
    rootPath: `/work/${name}`,
    provider: SourceControlProviderKind.make("github"),
    owner: "acme",
    name,
    displayName: `acme/${name}`,
    origin: {
      canonicalKey,
      displayName: `acme/${name}`,
    },
  });

  const makeProject = (input: {
    readonly env: string;
    readonly id: string;
    readonly title: string;
    readonly repoKey?: string;
    readonly repoName?: string;
    readonly isScratch?: true;
  }): BotCodingRepoProject => ({
    environmentId: EnvironmentId.make(input.env),
    id: ProjectId.make(input.id),
    title: input.title,
    workspaceRoot: `/work/${input.title}`,
    repositoryIdentity:
      input.repoKey === undefined
        ? null
        : makeRepoIdentity(input.repoKey, input.repoName ?? input.title),
    ...(input.isScratch ? { isScratch: true as const } : {}),
  });

  it("merges checkouts of the same repository across machines, keeps single-item repos, and buckets ungrouped items", () => {
    const ledgerLinux = makeProject({
      env: "env-linux",
      id: "p-ledger-l",
      title: "ledger-api",
      repoKey: "github:acme/ledger-api",
      repoName: "ledger-api",
    });
    const ledgerMac = makeProject({
      env: "env-mac",
      id: "p-ledger-m",
      title: "ledger-api-work",
      repoKey: "github:acme/ledger-api",
      repoName: "ledger-api",
    });
    const checkoutMac = makeProject({
      env: "env-mac",
      id: "p-checkout",
      title: "checkout-web",
      repoKey: "github:acme/checkout-web",
    });
    const localNotes = makeProject({
      env: "env-mac",
      id: "p-notes",
      title: "local-notes",
    });
    const scratch = makeProject({
      env: "env-mac",
      id: "p-scratch",
      title: "No project",
      isScratch: true,
    });

    const items = [
      { key: "t1", at: 500, project: ledgerLinux, machine: "dev-linux" },
      { key: "t2", at: 400, project: checkoutMac, machine: "mac-studio" },
      { key: "t3", at: 350, project: ledgerMac, machine: "mac-studio" },
      { key: "t4", at: 300, project: localNotes, machine: "mac-studio" },
      { key: "t5", at: 200, project: null, machine: "mac-studio" },
      { key: "t6", at: 100, project: scratch, machine: "dev-linux" },
    ];

    const groups = groupBotAgentsByRepository(items, (item) => ({
      project: item.project,
      machine: item.machine,
    }));

    expect(groups.map((g) => g.key)).toEqual([
      "repo:github:acme/ledger-api",
      "repo:github:acme/checkout-web",
      "project:env-mac:p-notes",
      BOT_CODING_UNGROUPED_REPO_KEY,
    ]);

    // Multi-machine repo merges via repositoryIdentity and resolves short repo name when titles differ.
    expect(groups[0]).toMatchObject({
      name: "ledger-api",
      project: ledgerLinux,
      fallbackProjects: [ledgerMac],
      machines: ["dev-linux", "mac-studio"],
      hasMultipleMachines: true,
      latestAt: 500,
    });
    expect(groups[0]!.items.map((item) => item.key)).toEqual(["t1", "t3"]);

    // Single-machine single-thread repo stays its own tree group with one machine.
    expect(groups[1]).toMatchObject({
      name: "checkout-web",
      machines: ["mac-studio"],
      hasMultipleMachines: false,
      latestAt: 400,
    });

    // Non-git folder stays grouped by its environment+project id.
    expect(groups[2]).toMatchObject({
      name: "local-notes",
      machines: ["mac-studio"],
      hasMultipleMachines: false,
    });

    // Null-project tasks and scratch threads share the ungrouped bucket.
    expect(groups[3]).toMatchObject({
      name: null,
      project: null,
      machines: ["mac-studio", "dev-linux"],
      hasMultipleMachines: true,
      latestAt: 200,
    });
    expect(groups[3]!.items.map((item) => item.key)).toEqual(["t5", "t6"]);
  });

  it("toggles collapsed repo keys and prunes keys no longer shown", () => {
    const present = new Set(["running:repo:a", "running:repo:b"]);
    expect(
      toggleCollapsedBotCodingRepo(new Set(["running:repo:stale"]), "running:repo:a", present),
    ).toEqual(["running:repo:a"]);
    expect(
      toggleCollapsedBotCodingRepo(
        new Set(["running:repo:a", "running:repo:b"]),
        "running:repo:a",
        present,
      ),
    ).toEqual(["running:repo:b"]);
  });

  it("groups offline synced agents by fallbackRepoName when no live checkout exists", () => {
    const groups = groupBotAgentsByRepository(
      [
        { key: "off-1", at: 300, repo: "offline-only-repo", machine: "MBP4" },
        { key: "off-2", at: 200, repo: null, machine: "MBP4" },
      ],
      (item) => ({ project: null, machine: item.machine, fallbackRepoName: item.repo }),
    );
    expect(groups.map((group) => ({ key: group.key, name: group.name }))).toEqual([
      { key: "offline-repo:offline-only-repo", name: "offline-only-repo" },
      { key: BOT_CODING_UNGROUPED_REPO_KEY, name: null },
    ]);
  });
});
