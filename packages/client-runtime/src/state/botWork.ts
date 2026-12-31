import { todoContextReference } from "@t3tools/shared/composerContextReferences";
import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";

import * as Schema from "effect/Schema";
import { msg, type M } from "gt-i18n";

import { ensureInlineContextReferences } from "../composerEditor/inlineContextReferences.ts";
import { errorDisplayMessage, type Marked } from "../errors/index.ts";
import type { EditQueuedRunInput, StartThreadTurnInput } from "../operations/commands.ts";
import { threadReferenceRef } from "../threadOrigin.ts";
import { resolveThreadCurrentPullRequestLink } from "../threadPullRequests.ts";
import { resolveUserMessageDelivery } from "../userMessage.ts";
import {
  botHistoryGapBetween,
  findBotMessage,
  foundBotMessage,
  searchBotHistory,
  type BotHistory,
  type BotHistorySource,
  type BotMessageSearch,
  type BotMessageStep,
  type BotRows,
} from "./botHistorySearch.ts";
import { threadKey } from "./entities.ts";
import {
  delegatedChildIsWorking,
  threadRunStatusIsActive,
  type EnvironmentProject,
  type EnvironmentThreadShell,
  type ThreadStructure,
} from "./models.ts";
import type { createOrchestrationEnvironmentAtoms } from "./orchestration.ts";
import {
  isAtomCommandOutcomeUnknown,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommand,
  type AtomCommandResult,
} from "./runtime.ts";
import { threadHasCaughtUpTo, type EnvironmentThreadState } from "./threadState.ts";
import { resolveThreadListStatus, type ThreadListStatus } from "./threadStatus.ts";
import {
  BOT_ANSWERS_MARKER,
  BOT_QUESTION_IGNORED,
  BotCloseTodosError,
  BotIgnoreQuestionError,
  BotQuestionId,
  type BotCloseTodosInput,
  type BotIgnoreQuestionInput,
  type BotPeerWorkSnapshot,
  type BotQuestionsChange,
  type BotSyncedCodingAgent,
} from "@t3tools/contracts/botSync";
import {
  repositoryGroupingDisplayNameOf,
  repositoryGroupingKeyOf,
  type ExecutionEnvironmentCapabilities,
  type ScopedThreadRef,
} from "@t3tools/contracts/environment";
import {
  CommandId,
  type EnvironmentId,
  type MessageId,
  type NodeId,
  type RunId,
} from "@t3tools/contracts/baseSchemas";
import type {
  BotTodoMessage,
  BotTodoMessageKind,
  BotTodoMessages,
} from "@t3tools/contracts/botTodoMessages";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

// The bot folder's hooks own these files. T3 reads them (and closes review to-dos and ignored
// questions directly via `bot.closeTodos` and `bot.ignoreQuestion`), so a format it does not know
// shows as unreadable (to-dos, questions) or as no link (runs) instead of failing.
export const BOT_TODO_FILE = "TODO.json";
export const BOT_QUESTIONS_FILE = "QUESTIONS.json";
export const botTodoRunsFile = (todoId: string) => `workspace/tracking/${todoId}.json`;

const BOT_TODO_KNOWN_STATUSES = [
  "open",
  "doing",
  "waiting",
  "review",
  "done",
  "cancelled",
] as const;
export type KnownBotTodoStatus = (typeof BOT_TODO_KNOWN_STATUSES)[number];
export type BotTodoStatus = KnownBotTodoStatus | (string & {});

const KNOWN_BOT_TODO_STATUS_SET: ReadonlySet<string> = new Set(BOT_TODO_KNOWN_STATUSES);

export const isKnownBotTodoStatus = (status: string): status is KnownBotTodoStatus =>
  KNOWN_BOT_TODO_STATUS_SET.has(status);

const BotTodoRecord = Schema.Struct({
  id: Schema.String,
  parentId: Schema.NullOr(Schema.String),
  /** A one-line name of at most 40 characters. The bot folder leaves the key out when there is none. */
  title: Schema.optionalKey(Schema.String),
  text: Schema.String,
  status: Schema.String,
  dueAt: Schema.NullOr(Schema.String),
  /** When a closed to-do was marked done or cancelled. Omitted or null on open or older records. */
  closedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Last status-change timestamp when the export provides `statusAt` instead of `closedAt`. */
  statusAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Whether the assistant automatically closed this to-do after confirmation in conversation. */
  autoClosed: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  /** Short explanation recorded when `autoClosed` is true. */
  autoCloseReason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Whether this parent summarizes related review to-dos. */
  reviewGroup: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  /** When a review to-do went to review. */
  reviewedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** When the to-do was added. Omitted or null on a record from before the bot folder kept it. */
  createdAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** When the bot or one of its agents last worked on it. Omitted or null when none has. */
  workedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
type BotTodoRecord = typeof BotTodoRecord.Type;

const decodeTodos = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(BotTodoRecord)));
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export interface BotTodo {
  readonly id: string;
  /** The record's title, or its text when it has none. */
  readonly title: string;
  /** The text under the title, or null when the title already shows all of it. */
  readonly content: string | null;
  readonly status: BotTodoStatus;
  readonly dueAt: string | null;
  /** When a closed to-do was marked done or cancelled, or null when open or unrecorded. */
  readonly closedAt: string | null;
  /** True when a closed to-do was automatically closed by the assistant. */
  readonly autoClosed: boolean;
  /** Trimmed reason recorded when `autoClosed` is true, or null. */
  readonly autoCloseReason: string | null;
  /** True for a group of related review to-dos. */
  readonly reviewGroup: boolean;
  /** When it went to review, or null when it did not or that is unrecorded. */
  readonly reviewedAt: string | null;
  /** When it was added, or null when unrecorded. */
  readonly createdAt: string | null;
  /**
   * When it, or a to-do under it, was last worked on or went to review, or null when unrecorded.
   * A close leaves it as it is, because the user closes a reviewed to-do.
   */
  readonly workedAt: string | null;
  /** A read-only ancestor shown to locate review items from another section. */
  readonly contextOnly?: true;
  /** The last added first. */
  readonly children: ReadonlyArray<BotTodo>;
}

export interface BotTodoTree {
  /** Unfinished trees before separating review items, used for pending changes. */
  readonly activeRoots: ReadonlyArray<BotTodo>;
  /** Trees with open work left, the last added first. */
  readonly open: ReadonlyArray<BotTodo>;
  /** Trees finished by the bot and waiting for the user to check and close, the last added first. */
  readonly review: ReadonlyArray<BotTodo>;
  /** Trees whose to-dos are all done or cancelled, the last added first. */
  readonly closed: ReadonlyArray<BotTodo>;
}

export const isBotTodoClosed = (status: BotTodoStatus) =>
  status === "done" || status === "cancelled";

/** Whether a row tells when its to-do was added or last worked on: an unclosed one with a time. */
export const botTodoShowsTimes = (todo: Pick<BotTodo, "status" | "createdAt" | "workedAt">) =>
  !isBotTodoClosed(todo.status) && (todo.createdAt !== null || todo.workedAt !== null);

const isBotTodoReview = (status: BotTodoStatus) => status === "review";

const isBotTodoOpen = (status: BotTodoStatus) =>
  !isBotTodoClosed(status) && !isBotTodoReview(status);

const todoHeading = ({ title, text }: BotTodoRecord): Pick<BotTodo, "title" | "content"> =>
  title === undefined || title.trim().length === 0
    ? { title: text, content: null }
    : { title, content: text === title ? null : text };

const validTimestamp = (value: string | null | undefined): string | null =>
  value != null && value.trim().length > 0 && !Number.isNaN(Date.parse(value)) ? value : null;

const latestTimestamp = (values: ReadonlyArray<string | null>): string | null =>
  values.reduce<string | null>(
    (latest, value) =>
      value !== null && (latest === null || Date.parse(value) > Date.parse(latest))
        ? value
        : latest,
    null,
  );

const todoClosedAt = (record: BotTodoRecord): string | null =>
  isBotTodoClosed(record.status)
    ? (validTimestamp(record.closedAt) ?? validTimestamp(record.statusAt))
    : null;

const todoAutoClosed = (record: BotTodoRecord): boolean =>
  isBotTodoClosed(record.status) && record.autoClosed === true;

const todoAutoCloseReason = (record: BotTodoRecord): string | null => {
  if (!todoAutoClosed(record)) return null;
  const trimmed = record.autoCloseReason?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
};

const allBotTodosClosed = (todo: BotTodo): boolean =>
  isBotTodoClosed(todo.status) && todo.children.every(allBotTodosClosed);

const hasOpenBotTodo = (todo: BotTodo): boolean =>
  isBotTodoOpen(todo.status) || todo.children.some(hasOpenBotTodo);

function partitionBotTodoRoots(
  trees: ReadonlyArray<BotTodo>,
  previousClosed: ReadonlyArray<BotTodo> = [],
): BotTodoTree {
  const open: BotTodo[] = [];
  const review: BotTodo[] = [];
  const closed: BotTodo[] = [];

  const detachCancelled = (todo: BotTodo): BotTodo => {
    if (allBotTodosClosed(todo)) return todo;
    const children: BotTodo[] = [];
    for (const child of todo.children) {
      if (child.status === "cancelled" && allBotTodosClosed(child)) closed.push(child);
      else children.push(detachCancelled(child));
    }
    return { ...todo, children };
  };

  const split = (todo: BotTodo, waiting: BotTodo[]): BotTodo | null => {
    if (allBotTodosClosed(todo)) return todo;
    if (isBotTodoReview(todo.status) && !hasOpenBotTodo(todo)) {
      waiting.push(todo);
      return null;
    }
    const kept: BotTodo[] = [];
    const childReviews: BotTodo[] = [];
    for (const child of todo.children) {
      const remaining = split(child, childReviews);
      if (remaining !== null) kept.push(remaining);
    }
    if (childReviews.length > 0) {
      waiting.push({ ...todo, contextOnly: true, reviewGroup: false, children: childReviews });
    }
    return { ...todo, children: kept };
  };

  const activeRoots: BotTodo[] = [];
  for (const tree of trees) {
    if (allBotTodosClosed(tree)) {
      closed.push(tree);
      continue;
    }
    const root = detachCancelled(tree);
    activeRoots.push(root);
    const remaining = split(root, review);
    if (remaining === null) continue;
    if (allBotTodosClosed(remaining)) closed.push(remaining);
    else open.push(remaining);
  }
  if (previousClosed.length > 0) {
    const placed = new Set(closed.map((todo) => todo.id));
    for (const todo of previousClosed) {
      if (!placed.has(todo.id)) closed.push(todo);
    }
  }
  return { activeRoots, open, review, closed };
}

/**
 * Null when the contents are not the to-do list this build knows. Unknown status strings stay in
 * Open to-dos so newer statuses never break the list. A to-do whose parent left the list becomes
 * a root, and a cycle is cut at its first to-do in the file, so each shows once. The file lists the
 * oldest to-do first, and the tree the last added.
 */
export function parseBotTodoTree(contents: string): BotTodoTree | null {
  const records = Option.getOrNull(decodeTodos(contents));
  if (records === null) return null;
  const ids = new Set(records.map((record) => record.id));
  const isRoot = (record: BotTodoRecord) => record.parentId === null || !ids.has(record.parentId);
  const childrenOf = new Map<string, BotTodoRecord[]>();
  for (const record of records) {
    const { parentId } = record;
    if (parentId === null || !ids.has(parentId)) continue;
    const siblings = childrenOf.get(parentId);
    if (siblings) siblings.push(record);
    else childrenOf.set(parentId, [record]);
  }
  const placed = new Set<string>();
  const place = (record: BotTodoRecord): BotTodo[] => {
    if (placed.has(record.id)) return [];
    placed.add(record.id);
    const children = (childrenOf.get(record.id) ?? []).flatMap(place).reverse();
    const reviewedAt = validTimestamp(record.reviewedAt);
    return [
      {
        id: record.id,
        ...todoHeading(record),
        status: record.status,
        dueAt: record.dueAt,
        closedAt: todoClosedAt(record),
        autoClosed: todoAutoClosed(record),
        autoCloseReason: todoAutoCloseReason(record),
        reviewGroup: record.reviewGroup === true,
        reviewedAt,
        createdAt: validTimestamp(record.createdAt),
        workedAt: latestTimestamp([
          validTimestamp(record.workedAt),
          reviewedAt,
          ...children.map((child) => child.workedAt),
        ]),
        children,
      },
    ];
  };
  const roots = [...records.filter(isRoot), ...records].flatMap(place).reverse();
  return partitionBotTodoRoots(roots);
}

let lastParsedTodos: { readonly contents: string; readonly tree: BotTodoTree | null } | null = null;

/** The bot folder's to-do list, parsed once for all the views that show it. */
export function botTodoTreeOf(contents: string): BotTodoTree | null {
  if (lastParsedTodos?.contents !== contents) {
    lastParsedTodos = { contents, tree: parseBotTodoTree(contents) };
  }
  return lastParsedTodos.tree;
}

export interface BotDeletedTodo {
  readonly id: string;
  readonly title: string;
  /** Parent to-do id when deleted as a descendant of another item in the same deletion. */
  readonly parentId: string | null;
}

/** Whether this to-do, or any to-do under it, is still unclosed and can be deleted. */
export function canDeleteBotTodo(todo: BotTodo): boolean {
  return (
    !todo.contextOnly && (!isBotTodoClosed(todo.status) || todo.children.some(canDeleteBotTodo))
  );
}

/** Whether this to-do is waiting for user review and can be closed as done. */
export function canCloseBotTodo(todo: BotTodo): boolean {
  return !todo.contextOnly && isBotTodoReview(todo.status);
}

/**
 * The ids of the review to-dos that closing `todo` closes, itself first. A group gives the ids
 * under it instead of its own: the server closes a group once it is empty, and closing it by its
 * own id would also close a to-do the bot adds to it before the close is sent. A group with
 * unfinished work gives its own too, because the server only closes that work along with it.
 */
export function collectBotTodosToClose(todo: BotTodo): ReadonlyArray<string> {
  const under = todo.children.flatMap(collectBotTodosToClose);
  const closesOnceEmpty = todo.reviewGroup && under.length > 0 && !hasOpenBotTodo(todo);
  return canCloseBotTodo(todo) && !closesOnceEmpty ? [todo.id, ...under] : under;
}

/** The to-do with `id` while it waits for review, at any depth. */
export function findReviewBotTodo(tree: BotTodoTree, id: string): BotTodo | null {
  const find = (todos: ReadonlyArray<BotTodo>): BotTodo | null => {
    for (const todo of todos) {
      const found = todo.id === id && canCloseBotTodo(todo) ? todo : find(todo.children);
      if (found !== null) return found;
    }
    return null;
  };
  return find(tree.activeRoots);
}

/** Unclosed to-dos closed when deleting `todo`, depth first (itself first, then unclosed descendants). */
export function collectBotTodosToDelete(todo: BotTodo): ReadonlyArray<BotDeletedTodo> {
  const items: BotDeletedTodo[] = [];
  const visit = (node: BotTodo, parentId: string | null) => {
    const unclosed = !isBotTodoClosed(node.status);
    if (unclosed) items.push({ id: node.id, title: node.title, parentId });
    const nextParentId = unclosed ? node.id : parentId;
    for (const child of node.children) visit(child, nextParentId);
  };
  visit(todo, null);
  return items;
}

/** Unclosed descendants closed alongside `todo`, excluding synthetic `reviewGroup` headers over unclosed children. */
export function botTodoOpenDescendantCount(todo: BotTodo): number {
  const visit = (node: BotTodo): number => {
    let childOpen = 0;
    for (const child of node.children) childOpen += visit(child);
    const selfOpen = !isBotTodoClosed(node.status) && !(node.reviewGroup && childOpen > 0) ? 1 : 0;
    return selfOpen + childOpen;
  };
  let count = 0;
  for (const child of todo.children) count += visit(child);
  return count;
}

/** Every unclosed to-do id present in `tree`, at any depth. */
export function openBotTodoIds(tree: BotTodoTree): ReadonlySet<string> {
  const ids = new Set<string>();
  const visit = (todo: BotTodo) => {
    if (!isBotTodoClosed(todo.status)) ids.add(todo.id);
    for (const child of todo.children) visit(child);
  };
  for (const root of tree.activeRoots) visit(root);
  return ids;
}

/** Every review to-do id present anywhere in `tree`, at any depth. */
function reviewBotTodoIds(tree: BotTodoTree): ReadonlySet<string> {
  const ids = new Set<string>();
  const visit = (todo: BotTodo) => {
    if (isBotTodoReview(todo.status)) ids.add(todo.id);
    for (const child of todo.children) visit(child);
  };
  for (const root of tree.activeRoots) visit(root);
  return ids;
}

/** Marks pending-deleted to-dos as cancelled so they leave Open and Waiting for review before refresh. */
export function applyPendingBotTodoDeletes(
  tree: BotTodoTree,
  deletedIds: ReadonlySet<string>,
): BotTodoTree {
  if (deletedIds.size === 0) return tree;
  let changed = false;
  const mark = (todo: BotTodo): BotTodo => {
    const nextChildren = todo.children.map(mark);
    const childChanged = nextChildren.some((child, index) => child !== todo.children[index]);
    const cancelSelf = !isBotTodoClosed(todo.status) && deletedIds.has(todo.id);
    const autoCloseGroup =
      !cancelSelf &&
      childChanged &&
      todo.reviewGroup &&
      !isBotTodoClosed(todo.status) &&
      nextChildren.length > 0 &&
      nextChildren.every(allBotTodosClosed);
    if (!cancelSelf && !autoCloseGroup && !childChanged) return todo;
    changed = true;
    const nextStatus: BotTodoStatus = cancelSelf
      ? "cancelled"
      : autoCloseGroup
        ? nextChildren.every((child) => child.status === "cancelled")
          ? "cancelled"
          : "done"
        : todo.status;
    return {
      ...todo,
      status: nextStatus,
      children: nextChildren,
    };
  };
  const roots = tree.activeRoots.map(mark);
  return changed ? partitionBotTodoRoots(roots, tree.closed) : tree;
}

/**
 * Marks review to-dos whose close is not in the file yet as done, so they move to Closed to-dos
 * before the refresh. A `reviewGroup` closes with the last unclosed to-do under it.
 */
export function applyPendingBotTodoCloses(
  tree: BotTodoTree,
  closedIds: ReadonlySet<string>,
): BotTodoTree {
  if (closedIds.size === 0) return tree;
  const mark = (todo: BotTodo): BotTodo => {
    const children = todo.children.map(mark);
    const childChanged = children.some((child, index) => child !== todo.children[index]);
    const closeSelf = isBotTodoReview(todo.status) && closedIds.has(todo.id);
    const closeEmptied =
      childChanged &&
      todo.reviewGroup &&
      isBotTodoReview(todo.status) &&
      children.every(allBotTodosClosed);
    if (!closeSelf && !closeEmptied) return childChanged ? { ...todo, children } : todo;
    const allCancelled = !closeSelf && children.every((child) => child.status === "cancelled");
    return { ...todo, status: allCancelled ? "cancelled" : "done", children };
  };
  const roots = tree.activeRoots.map(mark);
  return roots.some((root, index) => root !== tree.activeRoots[index])
    ? partitionBotTodoRoots(roots, tree.closed)
    : tree;
}

export type BotTodoCounts = Readonly<Record<KnownBotTodoStatus, number>> & {
  readonly unknown: number;
};

/** How many to-dos of each status the trees hold, at any depth. */
export function countBotTodos(trees: ReadonlyArray<BotTodo>): BotTodoCounts {
  const counts = {
    open: 0,
    doing: 0,
    waiting: 0,
    review: 0,
    done: 0,
    cancelled: 0,
    unknown: 0,
  };
  const visit = (todo: BotTodo) => {
    if (isKnownBotTodoStatus(todo.status)) counts[todo.status] += 1;
    else counts.unknown += 1;
    todo.children.forEach(visit);
  };
  trees.forEach(visit);
  return counts;
}

export const openBotTodoCount = (counts: BotTodoCounts) =>
  counts.waiting + counts.doing + counts.open + counts.unknown;

export const reviewBotTodoCount = (counts: BotTodoCounts) => counts.review;

export const totalBotTodoCount = (counts: BotTodoCounts) =>
  openBotTodoCount(counts) + counts.review + counts.done + counts.cancelled;

/** Number of review to-dos in `trees`, excluding synthetic `reviewGroup` headers over review children. */
export const countReviewBotTodosInTrees = (trees: ReadonlyArray<BotTodo>): number =>
  trees.flatMap(collectBotTodosToClose).length;

/** Number of closed to-dos in `trees`, excluding synthetic `reviewGroup` headers with children. */
export function countClosedBotTodosInTrees(trees: ReadonlyArray<BotTodo>): number {
  let count = 0;
  const visit = (todo: BotTodo) => {
    if (!(todo.reviewGroup && todo.children.length > 0)) count += 1;
    for (const child of todo.children) visit(child);
  };
  for (const tree of trees) visit(tree);
  return count;
}

/** Total review to-dos across the tree (both Waiting for review and any review parent with open children). */
export function countReviewBotTodos(tree: BotTodoTree | null): number {
  if (tree === null) return 0;
  return countReviewBotTodosInTrees(tree.activeRoots);
}

/** How many non-synthetic to-dos of each status `trees` holds, excluding `reviewGroup` headers over children. */
export function countBotTodoSummary(trees: ReadonlyArray<BotTodo>): BotTodoCounts {
  const counts = {
    open: 0,
    doing: 0,
    waiting: 0,
    review: 0,
    done: 0,
    cancelled: 0,
    unknown: 0,
  };
  const visit = (todo: BotTodo) => {
    if (!todo.contextOnly && !(todo.reviewGroup && todo.children.length > 0)) {
      if (isKnownBotTodoStatus(todo.status)) counts[todo.status] += 1;
      else counts.unknown += 1;
    }
    todo.children.forEach(visit);
  };
  trees.forEach(visit);
  return counts;
}

/** Maximum visual nesting depth for `reviewGroup` headers in Waiting for review. */
export const BOT_TODO_MAX_REVIEW_GROUP_DEPTH = 3;

/** Whether `todo`'s children start collapsed until the user expands them. Groups beyond level 3 start expanded. */
export function isBotTodoCollapsedByDefault(
  todo: BotTodo,
  reviewGroupDepth = todo.reviewGroup ? 1 : 0,
): boolean {
  return (
    todo.reviewGroup &&
    reviewGroupDepth <= BOT_TODO_MAX_REVIEW_GROUP_DEPTH &&
    todo.children.length > 0 &&
    allBotTodosClosed(todo)
  );
}

export const botTodoRowKey = (todo: BotTodo) =>
  todo.contextOnly ? `review-path:${todo.id}` : todo.id;

/** Whether `todo`'s children are currently hidden. */
export function isBotTodoCollapsed(
  todo: BotTodo,
  collapsed: ReadonlySet<string>,
  expandedGroups: ReadonlySet<string> = EMPTY_TODO_IDS,
  reviewGroupDepth = todo.reviewGroup ? 1 : 0,
): boolean {
  if (todo.children.length === 0) return false;
  return isBotTodoCollapsedByDefault(todo, reviewGroupDepth)
    ? !expandedGroups.has(todo.id)
    : collapsed.has(botTodoRowKey(todo));
}

export interface BotTodoRowPresentation {
  /** 0-based indent level, capped at `BOT_TODO_MAX_REVIEW_GROUP_DEPTH` inside review-group trees. */
  readonly indentLevel: number;
  /** Parent title when the row is at the indent limit. */
  readonly parentLabel: string | null;
}

/** Computes visual indent and parent breadcrumb for one to-do row across all clients. */
export function resolveBotTodoRowPresentation(input: {
  readonly depth: number;
  readonly parent: BotTodo | null;
  readonly insideReviewGroup: boolean;
  readonly maxIndentLevels: number;
}): BotTodoRowPresentation {
  const effectiveMaxIndent = input.insideReviewGroup
    ? Math.min(input.maxIndentLevels, BOT_TODO_MAX_REVIEW_GROUP_DEPTH)
    : input.maxIndentLevels;
  return {
    indentLevel: Math.min(input.depth, effectiveMaxIndent),
    parentLabel: input.depth > effectiveMaxIndent ? (input.parent?.title ?? null) : null,
  };
}

/** Computes visual indent and parent breadcrumb for a folded `"N completed"` row across all clients. */
export function resolveClosedTodoGroupRowPresentation(input: {
  readonly parent: BotTodo;
  readonly depth: number;
  readonly insideReviewGroup: boolean;
  readonly maxIndentLevels: number;
}): {
  readonly indentLevel: number;
  readonly parentLabel: string | null;
} {
  const effectiveMaxIndent = input.insideReviewGroup
    ? Math.min(input.maxIndentLevels, BOT_TODO_MAX_REVIEW_GROUP_DEPTH)
    : input.maxIndentLevels;
  const depthClamped = input.depth > effectiveMaxIndent;
  return {
    indentLevel: Math.min(input.depth, effectiveMaxIndent),
    parentLabel: depthClamped ? input.parent.title : null,
  };
}

/** The order a collapsed to-do lists its children's statuses in. */
export const BOT_TODO_SUMMARY_ORDER = [
  "waiting",
  "doing",
  "open",
  "review",
  "done",
  "cancelled",
] as const;

export interface BotTodoChildPartition {
  /** Children with open work left (or every child of a fully closed to-do). */
  readonly active: ReadonlyArray<BotTodo>;
  /** Direct children whose whole subtree is done or cancelled, under a to-do with open work. */
  readonly closed: ReadonlyArray<BotTodo>;
  /** Total to-dos across `closed` at any depth. */
  readonly closedCount: number;
}

/** Splits a parent's children so an open to-do folds its finished subtrees behind one toggle. */
export function partitionBotTodoChildren(todo: BotTodo): BotTodoChildPartition {
  if (todo.children.length === 0 || allBotTodosClosed(todo)) {
    return { active: todo.children, closed: [], closedCount: 0 };
  }
  const active: BotTodo[] = [];
  const closed: BotTodo[] = [];
  for (const child of todo.children) {
    if (allBotTodosClosed(child)) closed.push(child);
    else active.push(child);
  }
  return {
    active,
    closed,
    closedCount: closed.length === 0 ? 0 : countClosedBotTodosInTrees(closed),
  };
}

const EMPTY_TODO_IDS: ReadonlySet<string> = new Set();

export type BotTodoRow =
  | {
      readonly kind: "todo";
      readonly todo: BotTodo;
      readonly depth: number;
      readonly parent: BotTodo | null;
      /** 1-based `reviewGroup` nesting depth (may exceed 3 on deeper data), or 0 for non-groups. */
      readonly reviewGroupDepth: number;
      /** True when this row is a `reviewGroup` or sits under one. */
      readonly insideReviewGroup: boolean;
    }
  | {
      readonly kind: "closed-group";
      readonly parent: BotTodo;
      readonly depth: number;
      readonly count: number;
      readonly expanded: boolean;
      readonly insideReviewGroup: boolean;
    };

/** The rows the trees show, depth first, with closed children of open parents folded until expanded. */
export function visibleBotTodoRows(
  trees: ReadonlyArray<BotTodo>,
  collapsed: ReadonlySet<string>,
  expandedClosed: ReadonlySet<string> = EMPTY_TODO_IDS,
  expandedGroups: ReadonlySet<string> = EMPTY_TODO_IDS,
): ReadonlyArray<BotTodoRow> {
  const rows: BotTodoRow[] = [];
  const visit = (
    todo: BotTodo,
    depth: number,
    parent: BotTodo | null,
    ancestorReviewGroupDepth: number,
  ) => {
    const reviewGroupDepth = todo.reviewGroup ? ancestorReviewGroupDepth + 1 : 0;
    const nextAncestorReviewGroupDepth = todo.reviewGroup
      ? reviewGroupDepth
      : ancestorReviewGroupDepth;
    const insideReviewGroup = nextAncestorReviewGroupDepth > 0;
    rows.push({ kind: "todo", todo, depth, parent, reviewGroupDepth, insideReviewGroup });
    if (isBotTodoCollapsed(todo, collapsed, expandedGroups, reviewGroupDepth)) return;
    const { active, closed, closedCount } = partitionBotTodoChildren(todo);
    for (const child of active) {
      visit(child, depth + 1, todo, nextAncestorReviewGroupDepth);
    }
    if (closed.length > 0) {
      const expanded = expandedClosed.has(todo.id);
      rows.push({
        kind: "closed-group",
        parent: todo,
        depth: depth + 1,
        count: closedCount,
        expanded,
        insideReviewGroup,
      });
      if (expanded) {
        for (const child of closed) {
          visit(child, depth + 1, todo, nextAncestorReviewGroupDepth);
        }
      }
    }
  };
  for (const tree of trees) visit(tree, 0, null, 0);
  return rows;
}

/** A close the user can still take back. It is sent once `sendsAt` passes. */
export interface BotTodoHeldClose {
  readonly id: string;
  /** The row that was closed (`botTodoRowKey`), or null for the whole section. */
  readonly rowKey: string | null;
  readonly title: string | null;
  readonly todoIds: ReadonlyArray<string>;
  /** Epoch milliseconds. */
  readonly sendsAt: number;
}

/**
 * The to-do list with this device's deletes and closes that its file does not have yet. In
 * `todosWithHeld`, to-dos whose close can be taken back still wait. `todos` shows them as closed.
 */
export function applyPendingBotTodoChanges(
  tree: BotTodoTree | null,
  pending: {
    readonly deletedIds: ReadonlySet<string>;
    readonly closedIds: ReadonlySet<string>;
    readonly held: ReadonlyArray<BotTodoHeldClose>;
  },
): { readonly todos: BotTodoTree | null; readonly todosWithHeld: BotTodoTree | null } {
  if (tree === null) return { todos: null, todosWithHeld: null };
  const todosWithHeld = applyPendingBotTodoCloses(
    applyPendingBotTodoDeletes(tree, pending.deletedIds),
    pending.closedIds,
  );
  const heldIds = new Set(pending.held.flatMap((close) => close.todoIds));
  return { todos: applyPendingBotTodoCloses(todosWithHeld, heldIds), todosWithHeld };
}

export type BotReviewNode =
  | { readonly kind: "held"; readonly key: string; readonly held: BotTodoHeldClose }
  | {
      readonly kind: "completed";
      readonly key: string;
      readonly parent: BotTodo;
      /** The closed trees under `parent`, folded until expanded. */
      readonly closed: ReadonlyArray<BotTodo>;
      readonly count: number;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "todo";
      readonly key: string;
      readonly todo: BotTodo;
      /** Whether it is drawn as a box that holds other rows. */
      readonly branch: boolean;
      /** What closing it sends, without what is held already. */
      readonly closeIds: ReadonlyArray<string>;
      /** The parent's title on a row deeper than the indent goes, which sits level with it. */
      readonly under: string | null;
      readonly expanded: boolean;
      /** Empty while it is collapsed. */
      readonly children: ReadonlyArray<BotReviewNode>;
    };

export interface BotReviewSection {
  /** Every to-do that waits for review and is not held, in the order of the tree. */
  readonly closeIds: ReadonlyArray<string>;
  /** Held closes without a row to stand in for: of the whole section, or of a row that has left it. */
  readonly heldAbove: ReadonlyArray<BotTodoHeldClose>;
  /** Groups, and parents of another section with what waits under them. */
  readonly branches: ReadonlyArray<BotReviewNode>;
  /** To-dos in no group. */
  readonly singles: ReadonlyArray<BotReviewNode>;
}

export const hasBotReviewRows = ({ heldAbove, branches, singles }: BotReviewSection): boolean =>
  heldAbove.length > 0 || branches.length > 0 || singles.length > 0;

const isBotReviewBranch = (todo: BotTodo): boolean =>
  todo.contextOnly === true ||
  (todo.children.length > 0 && (todo.reviewGroup || countReviewBotTodosInTrees(todo.children) > 0));

/**
 * The rows of Waiting for review: groups first, then the to-dos in no group. A held close keeps its
 * place, as the row that takes it back.
 */
export function deriveBotReviewSection(input: {
  /** `BotTodoTree.review` with the held to-dos still in it. */
  readonly review: ReadonlyArray<BotTodo>;
  readonly held: ReadonlyArray<BotTodoHeldClose>;
  readonly collapsed: ReadonlySet<string>;
  readonly expandedClosed: ReadonlySet<string>;
}): BotReviewSection {
  const heldByRow = new Map(input.held.map((held) => [held.rowKey, held]));
  const heldIds = new Set(input.held.flatMap((held) => held.todoIds));
  const closeIdsOf = (todo: BotTodo) =>
    collectBotTodosToClose(todo).filter((id) => !heldIds.has(id));
  const holdsHeldRow = (todo: BotTodo): boolean =>
    todo.children.some((child) => heldByRow.has(botTodoRowKey(child)) || holdsHeldRow(child));
  const waitingIds = new Set(input.review.flatMap(collectBotTodosToClose));
  const rowKeys = new Set<string>();
  const addRowKeys = (todo: BotTodo) => {
    rowKeys.add(botTodoRowKey(todo));
    todo.children.forEach(addRowKeys);
  };
  input.review.forEach(addRowKeys);

  const visit = (
    todo: BotTodo,
    depth: number,
    under: string | null,
  ): ReadonlyArray<BotReviewNode> => {
    const key = botTodoRowKey(todo);
    const held = heldByRow.get(key);
    if (held !== undefined) return [{ kind: "held", key, held }];
    const closeIds = closeIdsOf(todo);
    if (closeIds.length === 0 && !holdsHeldRow(todo)) return [];
    const nests = depth < BOT_TODO_MAX_REVIEW_GROUP_DEPTH;
    const branch = isBotReviewBranch(todo);
    // Only a box can be collapsed. A row that was collapsed as an open to-do could not be opened again.
    const expanded = todo.children.length > 0 && !(branch && input.collapsed.has(key));
    const children: BotReviewNode[] = [];
    if (expanded) {
      const { active, closed, closedCount } = partitionBotTodoChildren(todo);
      for (const child of active) {
        children.push(...visit(child, nests ? depth + 1 : depth, nests ? null : todo.title));
      }
      if (closed.length > 0) {
        children.push({
          kind: "completed",
          key: `completed:${todo.id}`,
          parent: todo,
          closed,
          count: closedCount,
          expanded: input.expandedClosed.has(todo.id),
        });
      }
    }
    const row: BotReviewNode = {
      kind: "todo",
      key,
      todo,
      branch,
      closeIds,
      under,
      expanded,
      children: nests ? children : [],
    };
    return nests ? [row] : [row, ...children];
  };

  const rowsOf = (todos: ReadonlyArray<BotTodo>) => todos.flatMap((todo) => visit(todo, 0, null));
  return {
    closeIds: input.review.flatMap(closeIdsOf),
    heldAbove: input.held.filter(
      ({ rowKey, todoIds }) =>
        (rowKey === null || !rowKeys.has(rowKey)) && todoIds.some((id) => waitingIds.has(id)),
    ),
    branches: rowsOf(input.review.filter(isBotReviewBranch)),
    singles: rowsOf(input.review.filter((todo) => !isBotReviewBranch(todo))),
  };
}

/** The collapsed set after toggling one to-do, without the ids that left the list. */
export function toggleCollapsedBotTodo(
  collapsed: ReadonlySet<string>,
  id: string,
  tree: BotTodoTree,
): ReadonlyArray<string> {
  const present = new Set<string>();
  const visit = (todo: BotTodo) => {
    present.add(botTodoRowKey(todo));
    todo.children.forEach(visit);
  };
  tree.open.forEach(visit);
  tree.review.forEach(visit);
  tree.closed.forEach(visit);
  const next = [...collapsed].filter((key) => key !== id && present.has(key));
  return collapsed.has(id) ? next : [...next, id];
}

export interface BotTodoRun {
  /** A launched thread's id, or a delegated task's id. */
  readonly id: string;
  /** The thread that does the work, when the bot's machine has one. */
  readonly threadId: string | null;
}

const text = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : null);

/** The threads and tasks the bot started for one to-do, oldest first. Empty when unreadable. */
export function parseBotTodoRuns(contents: string): ReadonlyArray<BotTodoRun> {
  const state = Option.getOrNull(decodeJson(contents));
  const runs =
    typeof state === "object" && state !== null && "runs" in state ? state.runs : undefined;
  if (!Array.isArray(runs)) return [];
  return runs.flatMap((run: unknown): BotTodoRun[] => {
    if (typeof run !== "object" || run === null) return [];
    const { id, child, kind } = run as Record<string, unknown>;
    const runId = text(id);
    if (runId === null) return [];
    return [{ id: runId, threadId: kind === "task" ? text(child) : runId }];
  });
}

const BotQuestionRecord = Schema.Struct({
  id: BotQuestionId,
  text: Schema.String,
  options: Schema.Array(Schema.String),
  recommended: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  status: Schema.Literals(["pending", "answered", "cancelled"]),
  answer: Schema.NullOr(Schema.String),
  askedAt: Schema.String,
  resolvedAt: Schema.NullOr(Schema.String),
  closeReason: Schema.NullOr(Schema.String),
  /** The `tool_use_id` of the bot's `send_message` call that explains the question. */
  messageToolUseId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type BotQuestion = typeof BotQuestionRecord.Type;

const decodeQuestions = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ version: Schema.Literal(1), questions: Schema.Array(BotQuestionRecord) }),
  ),
);

export interface BotQuestionGroups {
  /** In the bot's order. */
  readonly pending: ReadonlyArray<BotQuestion>;
  /** Answered and cancelled, the last closed first. */
  readonly closed: ReadonlyArray<BotQuestion>;
}

/** Null when the contents are not the question list this build knows. */
export function parseBotQuestionGroups(contents: string): BotQuestionGroups | null {
  const file = Option.getOrNull(decodeQuestions(contents));
  if (file === null) return null;
  const closedAt = (question: BotQuestion) => Date.parse(question.resolvedAt ?? question.askedAt);
  return {
    pending: file.questions.filter((question) => question.status === "pending"),
    closed: file.questions
      .filter((question) => question.status !== "pending")
      .sort((left, right) => closedAt(right) - closedAt(left)),
  };
}

const NO_BOT_QUESTIONS: BotQuestionGroups = { pending: [], closed: [] };
let lastParsedQuestions: {
  readonly contents: string;
  readonly groups: BotQuestionGroups | null;
} | null = null;

/**
 * The question list in a read of the bot folder's file: empty while the bot has asked nothing,
 * since it writes the file with its first question, and null when the format is unknown. Several
 * views read it, and the file is read again after each run, so a list that did not change is parsed
 * once and keeps its questions.
 */
export function botQuestionGroupsOf(file: {
  readonly contents: string;
  readonly exists?: boolean | undefined;
}): BotQuestionGroups | null {
  if (file.exists === false) return NO_BOT_QUESTIONS;
  const { contents } = file;
  if (lastParsedQuestions?.contents !== contents) {
    lastParsedQuestions = { contents, groups: parseBotQuestionGroups(contents) };
  }
  return lastParsedQuestions.groups;
}

export const botQuestionKey = (question: BotQuestion) => String(question.id);

/** Open questions the owner has not answered here; a sent answer only waits for the bot. */
export function botQuestionsWaiting(groups: BotQuestionGroups | null, drafts: BotQuestionDrafts) {
  return (
    groups?.pending.filter((question) => drafts.get(botQuestionKey(question))?.sent === undefined)
      .length ?? 0
  );
}

/** Whether an answer sent from this device still waits for the bot's list to close its question. */
export function botAnswersAwaitRecord(groups: BotQuestionGroups | null, drafts: BotQuestionDrafts) {
  return (
    groups?.pending.some(
      (question) => drafts.get(botQuestionKey(question))?.sentMessageId !== undefined,
    ) === true
  );
}

/**
 * The revision one of the bot's lists is read under. The bot records a sent answer and regroups
 * its to-dos in the middle of a turn unannounced, so meanwhile that list is read again at each step
 * the bot takes (`steps`, its thread's item count). `changed` counts what the server changed
 * outside a run of the bot there, such as what a sync brought.
 */
export function botListRevision(
  runEndedAt: string | null,
  steps: number | null,
  changed: number | null,
) {
  const revision = changed === null ? runEndedAt : `${runEndedAt ?? ""}:changed:${changed}`;
  return steps === null ? revision : `${revision ?? ""}:steps:${steps}`;
}

export interface BotQuestionIgnoreFailure {
  /** Null when the request was interrupted. */
  readonly error: unknown;
}

/** What the owner has done with one pending question on this device, before the bot records it. */
export interface BotQuestionDraft {
  readonly choice?: string;
  /** The owner's own answer, which wins over any option while it has text. */
  readonly custom?: string;
  /** The owner is done with the choice or the text. Neither a key typed nor an arrow key means so. */
  readonly decided?: boolean;
  /** Left out of the next send. */
  readonly skipped?: boolean;
  /** A sent answer, or null for a decline or an ignore, until the bot records it. */
  readonly sent?: string | null;
  /** The message that carries the sent answer. */
  readonly sentMessageId?: MessageId;
  /** Why the last try to ignore the question failed, until this draft changes. */
  readonly ignoreFailure?: BotQuestionIgnoreFailure;
}

export type BotAnswerBatch = ReadonlyArray<
  { readonly question: BotQuestion } & ({ readonly answer: string } | { readonly declined: true })
>;

function changedBotQuestionDraft(
  draft: BotQuestionDraft | undefined,
  change: BotQuestionDraft,
): BotQuestionDraft {
  const { ignoreFailure: _ignoreFailure, ...kept } = draft ?? {};
  return { ...kept, ...change };
}

/** Locks a batch as sent and keeps each question's picks, so a failed send can give them back. */
export function withBotAnswersSent(
  drafts: BotQuestionDrafts,
  batch: BotAnswerBatch,
  messageId: MessageId,
) {
  const next = new Map(drafts);
  for (const item of batch) {
    const key = botQuestionKey(item.question);
    next.set(
      key,
      changedBotQuestionDraft(next.get(key), {
        sent: "answer" in item ? item.answer : null,
        sentMessageId: messageId,
      }),
    );
  }
  return next;
}

/** Unlocks sent questions with the picks they had, for a send that failed or never reached the bot. */
export function withoutBotAnswersSent(drafts: BotQuestionDrafts, keys: Iterable<string>) {
  const next = new Map(drafts);
  for (const key of keys) {
    const { sent: _sent, sentMessageId: _sentMessageId, ...picks } = next.get(key) ?? {};
    next.set(key, picks);
  }
  return next;
}

export type BotQuestionDrafts = ReadonlyMap<string, BotQuestionDraft>;

/**
 * The questions whose sent answer the bot will never read. When the owner stops the bot, the
 * server cancels a message the provider had not yet taken into the turn.
 */
export function droppedBotAnswerKeys(
  drafts: BotQuestionDrafts,
  rows: BotRows,
): ReadonlyArray<string> {
  const sent = new Set<string>();
  for (const draft of drafts.values()) {
    if (draft.sentMessageId !== undefined) sent.add(draft.sentMessageId);
  }
  if (sent.size === 0) return [];
  const cancelled = new Set<string>();
  for (const { item } of rows) {
    if (item.type === "user_message" && item.status === "cancelled" && sent.has(item.messageId)) {
      cancelled.add(item.messageId);
    }
  }
  return [...drafts].flatMap(([key, draft]) =>
    draft.sentMessageId !== undefined && cancelled.has(draft.sentMessageId) ? [key] : [],
  );
}

function pendingBotQuestionDrafts(drafts: BotQuestionDrafts, pending: ReadonlyArray<BotQuestion>) {
  const keys = new Set(pending.map(botQuestionKey));
  return new Map([...drafts].filter(([key]) => keys.has(key)));
}

/**
 * Changes one question's draft, and drops the drafts of questions that are no longer open. One left
 * without an answer is not decided any more, or the next key typed would fold it.
 */
export function withBotQuestionDraft(
  drafts: BotQuestionDrafts,
  pending: ReadonlyArray<BotQuestion>,
  question: BotQuestion,
  change: BotQuestionDraft,
): BotQuestionDrafts {
  const key = botQuestionKey(question);
  const { decided, ...draft } = changedBotQuestionDraft(drafts.get(key), change);
  const answer = botQuestionAnswer(question, { ...draft, skipped: false });
  const isDecided = decided === true && answer !== null;
  return pendingBotQuestionDrafts(drafts, pending).set(
    key,
    isDecided ? { ...draft, decided } : draft,
  );
}

/** Kept for the session, so closing the bot's pane or drawer keeps the owner's picks. */
export const botQuestionDraftsAtom = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<BotQuestionDrafts>(new Map()).pipe(Atom.keepAlive),
);

/**
 * The drafts already sent, declined or ignored. A key typed into an answer changes the drafts but
 * not these, so whatever shows many questions reads these, and only a question's own row its draft.
 */
export const botSentQuestionDraftsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get): BotQuestionDrafts =>
      new Map(
        [...get(botQuestionDraftsAtom(environmentId))].filter(
          ([, draft]) => draft.sent !== undefined,
        ),
      ),
  ).pipe(Atom.withEquality<BotQuestionDrafts>(Equal.equals)),
);

/**
 * A send of answers in flight from any view of the questions. Every view waits for it, since an
 * answer unlocked elsewhere meanwhile could be sent again, or relocked and then unlocked by the
 * first send's failure.
 */
export const botQuestionAnswersSendingAtom = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make(false).pipe(Atom.keepAlive),
);

/** The answer the next send carries, or null when this question is left out of it. */
export function botQuestionAnswer(
  question: BotQuestion,
  draft: BotQuestionDraft | undefined,
): string | null {
  if (draft?.skipped || draft?.sent !== undefined) return null;
  const custom = draft?.custom?.trim() ?? "";
  if (custom.length > 0) return custom;
  const choice = draft?.choice;
  return choice !== undefined && question.options.includes(choice) ? choice : null;
}

// The bot's hook reads this word in a sent line and closes the question with it as its reason.
const BOT_QUESTION_DECLINED = "거절함";

export type BotQuestionOutcome =
  | { readonly kind: "picked" | "sent"; readonly answer: string }
  | { readonly kind: "answered"; readonly answer: string | null }
  | { readonly kind: "cancelled"; readonly reason: string | null }
  | { readonly kind: "later" | "declined" | "ignored" };

/** Null while the owner still has to decide on the question or is typing an answer to it. */
export function botQuestionOutcome(
  question: BotQuestion,
  draft: BotQuestionDraft | undefined,
): BotQuestionOutcome | null {
  if (question.status === "answered") return { kind: "answered", answer: question.answer };
  if (question.status === "cancelled") {
    const reason = question.closeReason;
    if (reason?.includes(BOT_QUESTION_DECLINED)) return { kind: "declined" };
    if (reason?.includes(BOT_QUESTION_IGNORED)) return { kind: "ignored" };
    return { kind: "cancelled", reason };
  }
  if (draft?.sent === null) return { kind: isIgnoredDraft(draft) ? "ignored" : "declined" };
  if (draft?.sent !== undefined) return { kind: "sent", answer: draft.sent };
  if (draft?.skipped) return { kind: "later" };
  const answer = draft?.decided ? botQuestionAnswer(question, draft) : null;
  return answer === null ? null : { kind: "picked", answer };
}

/** A decline reaches the bot in a message, and an ignore in none. */
const isIgnoredDraft = (draft: BotQuestionDraft | undefined) =>
  draft?.sent === null && draft.sentMessageId === undefined;

export function botQuestionOutcomeText(outcome: BotQuestionOutcome, resolve: M): string {
  switch (outcome.kind) {
    case "picked":
      return resolve(msg`Answer: ${{ answer: outcome.answer }}`);
    case "later":
      return resolve(msg("Left out of the next send"));
    case "sent":
      return resolve(msg`Sent “${{ answer: outcome.answer }}”, waiting for the bot to record it`);
    case "answered":
      return outcome.answer === null
        ? resolve(msg("Answered"))
        : resolve(msg`Answer: ${{ answer: outcome.answer }}`);
    case "declined":
      return resolve(msg({ context: "the user declined a bot question" })`Declined`);
    case "ignored":
      return resolve(msg({ context: "the user ignored a bot question" })`Ignored`);
    case "cancelled":
      return outcome.reason === null
        ? resolve(msg("Cancelled"))
        : resolve(msg`Cancelled: ${{ reason: outcome.reason }}`);
  }
}

export function botQuestionRows(shown: ReadonlyArray<BotQuestion>, sentDrafts: BotQuestionDrafts) {
  const draft = (question: BotQuestion) => sentDrafts.get(botQuestionKey(question));
  const pending = shown.filter((question) => question.status === "pending");
  const open = pending.filter((question) => draft(question)?.sent === undefined);
  const sent = pending.filter(
    (question) => draft(question)?.sent !== undefined && !isIgnoredDraft(draft(question)),
  );
  return { open, sent };
}

/** The answers the next send of `questions` carries. */
export function botQuestionAnswers(
  questions: ReadonlyArray<BotQuestion>,
  drafts: BotQuestionDrafts,
) {
  return questions.flatMap((question) => {
    const answer = botQuestionAnswer(question, drafts.get(botQuestionKey(question)));
    return answer === null ? [] : [{ question, answer }];
  });
}

export async function sendBotQuestionAnswers(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly shell: EnvironmentThreadShell;
  readonly pending: ReadonlyArray<BotQuestion>;
  readonly messageId: MessageId;
  readonly batch: BotAnswerBatch;
  readonly startTurn: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: StartThreadTurnInput;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
}) {
  const { registry, shell, batch, messageId } = input;
  const { environmentId } = shell;
  const sending = botQuestionAnswersSendingAtom(environmentId);
  const drafts = botQuestionDraftsAtom(environmentId);
  if (batch.length === 0 || registry.get(sending)) return null;
  const current = pendingBotQuestionDrafts(registry.get(drafts), input.pending);
  const keys = batch.map(({ question }) => botQuestionKey(question));
  if (keys.some((key) => current.get(key)?.sent !== undefined)) return null;

  registry.set(sending, true);
  registry.set(drafts, withBotAnswersSent(current, batch, messageId));
  let delivered = false;
  try {
    const result = await input.startTurn({
      environmentId,
      input: botAnswersTurnInput({ shell, messageId, text: formatBotQuestionAnswers(batch) }),
    });
    delivered = result._tag === "Success";
    return result;
  } finally {
    if (!delivered) registry.set(drafts, withoutBotAnswersSent(registry.get(drafts), keys));
    registry.set(sending, false);
  }
}

/** Why a change of the bot's lists did not reach the machine that runs the bot. */
const RUNNING_MACHINE_REASONS = {
  running_machine_unreachable: msg(
    "The machine that runs the bot did not answer. Check that it is on and up to date, and that both machines are linked to each other.",
  ),
  running_machine_unknown: msg(
    "Still finding out which machine runs the bot. Try again in a minute.",
  ),
};

const isBotIgnoreQuestionError = Schema.is(BotIgnoreQuestionError);
const IGNORE_FAILURE_REASONS: Readonly<Record<BotIgnoreQuestionError["reason"], Marked>> = {
  ...RUNNING_MACHINE_REASONS,
  already_closed: msg("This question was already answered or closed."),
  bot_folder_unavailable: msg("The bot folder is not available."),
  question_list_unreadable: msg("Could not read the questions."),
  write_failed: msg("Could not save the question list."),
};

/** What a question says when the ignore that should have taken it away failed. */
export function botQuestionIgnoreErrorText(
  { error }: BotQuestionIgnoreFailure,
  resolve: M,
): string {
  const reason = isBotIgnoreQuestionError(error)
    ? resolve(IGNORE_FAILURE_REASONS[error.reason])
    : errorDisplayMessage(error, resolve);
  return `${resolve(msg("Could not ignore the question."))} ${reason ?? resolve(msg("Try again."))}`;
}

export interface BotQuestionIgnoreOptions {
  readonly serverConfigValueAtom: (environmentId: EnvironmentId) => Atom.Atom<{
    readonly environment: {
      readonly capabilities: Pick<ExecutionEnvironmentCapabilities, "botQuestionIgnore">;
    };
  } | null>;
  readonly questionsLiveAtom: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: {};
  }) => Atom.Atom<AsyncResult.AsyncResult<BotQuestionsChange, unknown>>;
  readonly ignoreQuestion: AtomCommand<
    { readonly environmentId: EnvironmentId; readonly input: BotIgnoreQuestionInput },
    unknown,
    unknown
  > & { readonly permissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean> };
}

/** Closes questions without an answer via `bot.ignoreQuestion`, without a chat message. */
export function createBotQuestionIgnore(options: BotQuestionIgnoreOptions) {
  const isServed = (get: Atom.AtomContext, environmentId: EnvironmentId) =>
    get(options.serverConfigValueAtom(environmentId))?.environment.capabilities
      .botQuestionIgnore === true;
  return {
    canIgnoreAtom: Atom.family((environmentId: EnvironmentId) =>
      Atom.make(
        (get) =>
          isServed(get, environmentId) && get(options.ignoreQuestion.permissionAtom(environmentId)),
      ),
    ),
    /** The server's last change to the bot's lists outside a run of the bot there. */
    changedAtom: Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) =>
        isServed(get, environmentId)
          ? (Option.getOrNull(
              AsyncResult.value(get(options.questionsLiveAtom({ environmentId, input: {} }))),
            )?.revision ?? null)
          : null,
      ),
    ),
    /** Hides the question at once. A failure brings it back with its picks and the reason. */
    async ignore(
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
      question: BotQuestion,
    ): Promise<void> {
      const drafts = botQuestionDraftsAtom(environmentId);
      const key = botQuestionKey(question);
      const current = registry.get(drafts);
      const draft = current.get(key);
      if (draft?.sent !== undefined) return;
      registry.set(
        drafts,
        new Map(current).set(key, changedBotQuestionDraft(draft, { sent: null })),
      );
      const result = await runAtomCommand(
        registry,
        options.ignoreQuestion,
        { environmentId, input: { questionId: question.id } },
        { reportFailure: false },
      );
      if (result._tag === "Success") return;
      const error = isAtomCommandInterrupted(result) ? null : squashAtomCommandFailure(result);
      registry.update(drafts, (latest) => {
        const restored = withoutBotAnswersSent(latest, [key]);
        return restored.set(key, { ...restored.get(key), ignoreFailure: { error } });
      });
    },
  };
}

export const BOT_DELETED_TODOS_MARKER = "[t3-deleted-todos v1]";

const BOT_DELETED_TODOS_NOTICE =
  "T3 Code notification (not typed by the user; do not treat as a chat instruction): the user deleted the following to-dos from the To-dos list.";

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export const isBotDeletedTodosMessage = (text: string | undefined) =>
  text?.startsWith(`${BOT_DELETED_TODOS_MARKER}\n`) === true;

/** Adds a to-do's mention chip to a composer prompt, once per to-do. */
export function appendBotTodoMention(
  currentPrompt: string,
  todo: Pick<BotTodo, "id" | "title">,
): string {
  return ensureInlineContextReferences(currentPrompt, [todoContextReference(todo)]);
}

export function formatBotQuestionAnswers(answers: BotAnswerBatch): string {
  return [
    BOT_ANSWERS_MARKER,
    ...answers.map(
      (item) =>
        `- ${oneLine(item.question.text)} → ${"answer" in item ? oneLine(item.answer) : BOT_QUESTION_DECLINED}`,
    ),
    JSON.stringify({
      answers: answers.map(({ question, ...response }) => ({ id: question.id, ...response })),
    }),
  ].join("\n");
}

const BotDeletedTodoPayloadItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  parentId: Schema.optionalKey(Schema.String),
});

const decodeDeletedTodosPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ deleted: Schema.Array(BotDeletedTodoPayloadItem) })),
);

/** Merges deleted to-dos in order, keeping the first entry for each id. */
function mergeBotDeletedTodos(
  existing: ReadonlyArray<BotDeletedTodo>,
  incoming: ReadonlyArray<BotDeletedTodo>,
): ReadonlyArray<BotDeletedTodo> {
  const seen = new Set<string>();
  const merged: BotDeletedTodo[] = [];
  for (const item of [...existing, ...incoming]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged;
}

export function formatBotDeletedTodos(items: ReadonlyArray<BotDeletedTodo>): string {
  const merged = mergeBotDeletedTodos([], items);
  return [
    BOT_DELETED_TODOS_MARKER,
    BOT_DELETED_TODOS_NOTICE,
    ...merged.map((item) => {
      const title = oneLine(item.title);
      const under = item.parentId === null ? "" : ` (sub-to-do of ${item.parentId})`;
      return title.length > 0 ? `- ${item.id} (${title})${under}` : `- ${item.id}${under}`;
    }),
    JSON.stringify({
      deleted: merged.map(({ id, title, parentId }) => ({
        id,
        title: oneLine(title),
        ...(parentId === null ? {} : { parentId }),
      })),
    }),
  ].join("\n");
}

/** Parses a `[t3-deleted-todos v1]` message back into its deleted items, or null if unreadable. */
export function parseBotDeletedTodosMessage(
  text: string | undefined,
): ReadonlyArray<BotDeletedTodo> | null {
  if (!isBotDeletedTodosMessage(text) || text === undefined) return null;
  const lastLine = text.trimEnd().split("\n").at(-1);
  if (lastLine === undefined) return null;
  const payload = Option.getOrNull(decodeDeletedTodosPayload(lastLine));
  if (payload === null || payload.deleted.length === 0) return null;
  return payload.deleted.map((item) => ({
    id: item.id,
    title: item.title,
    parentId: item.parentId ?? null,
  }));
}

/**
 * The send that carries the owner's answers, or a notice or request about to-dos. It names no
 * dispatch mode, so the server puts it into a running turn that takes a steer, as it does with a
 * typed message. Claude Code runs the bot's prompt hook for a message it takes in the middle of a
 * turn too.
 */
function botAnswersTurnInput(input: {
  readonly shell: EnvironmentThreadShell;
  readonly messageId: MessageId;
  readonly text: string;
}): StartThreadTurnInput {
  const { shell } = input;
  return {
    threadId: shell.id,
    message: { messageId: input.messageId, role: "user", text: input.text, attachments: [] },
    modelSelection: shell.modelSelection,
    runtimeMode: shell.runtimeMode,
    interactionMode: shell.interactionMode,
  };
}

// The bot's hook reads this text, so it is the same in every language.
const BOT_TODO_REGROUP_MARKER = "[t3-todo-regroup v1]";
const BOT_TODO_REGROUP_REQUEST = `${BOT_TODO_REGROUP_MARKER}\n할 일을 서비스별로 다시 묶어 줘`;

/** A regroup request from any view of this device that the bot's thread does not show yet. */
export const botTodoRegroupSendingAtom = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make(false).pipe(Atom.keepAlive),
);

/** The message of a request that the server may have taken without answering. */
const unansweredBotTodoRegroupAtom = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<MessageId | null>(null).pipe(Atom.keepAlive),
);

/**
 * Whether the bot still has a regroup request to finish, from any window or device. Null while its
 * thread is not loaded.
 */
export function hasOpenBotTodoRegroup(
  thread: Pick<ThreadStructure, "messages" | "runs" | "turnItems"> | null,
): boolean | null {
  if (thread === null) return null;
  const isRequest = (text: string) => text.startsWith(`${BOT_TODO_REGROUP_MARKER}\n`);
  const openRuns = new Set(
    thread.runs.flatMap((run) => (threadRunStatusIsActive(run.status) ? [run.id] : [])),
  );
  return (
    thread.messages.some(
      (message) =>
        message.role === "user" &&
        message.runId !== null &&
        openRuns.has(message.runId) &&
        isRequest(message.text),
    ) ||
    // A turn can end before it read a steer. The server then moves the steer into a new run.
    thread.turnItems.some(
      (item) =>
        item.type === "user_message" &&
        isRequest(item.text) &&
        resolveUserMessageDelivery({
          intent: item.inputIntent,
          status: item.status,
          continuesSteer: false,
        })?.state === "unread",
    )
  );
}

/** Asks the bot to regroup its to-dos, or returns null while an earlier request is still open. */
export async function requestBotTodoRegroup(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly shell: EnvironmentThreadShell;
  readonly messageId: MessageId;
  readonly threadStateAtom: Atom.Atom<EnvironmentThreadState>;
  readonly startTurn: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: StartThreadTurnInput;
  }) => Promise<AtomCommandResult<{ readonly sequence?: number }, unknown>>;
}) {
  const { registry, shell, threadStateAtom } = input;
  const { environmentId } = shell;
  const sending = botTodoRegroupSendingAtom(environmentId);
  const unanswered = unansweredBotTodoRegroupAtom(environmentId);
  const thread = Option.getOrNull(registry.get(threadStateAtom).data);
  if (thread === null || registry.get(sending) || hasOpenBotTodoRegroup(thread)) return null;
  const earlier = registry.get(unanswered);
  const messageId =
    earlier === null || thread.messages.some(({ id }) => id === earlier)
      ? input.messageId
      : earlier;

  registry.set(sending, true);
  try {
    const result = await input.startTurn({
      environmentId,
      input: {
        ...botAnswersTurnInput({ shell, messageId, text: BOT_TODO_REGROUP_REQUEST }),
        // The server takes a command id once, so repeating an unanswered request sends it once.
        commandId: CommandId.make(`bot-todo-regroup:${messageId}`),
      },
    });
    registry.set(unanswered, isAtomCommandOutcomeUnknown(result) ? messageId : null);
    if (result._tag === "Success") {
      const { sequence } = result.value;
      const caughtUp = (state: EnvironmentThreadState) =>
        threadHasCaughtUpTo(
          { messageId, sequence },
          { sequence: state.sequence, messages: Option.getOrUndefined(state.data)?.messages },
        );
      // Until the thread shows the request, only this lock keeps another press from sending it again.
      await new Promise<void>((resolve) => {
        const stop = registry.subscribe(threadStateAtom, (state) => {
          if (!caughtUp(state)) return;
          stop();
          resolve();
        });
        if (caughtUp(registry.get(threadStateAtom))) {
          stop();
          resolve();
        }
      });
    }
    return result;
  } finally {
    registry.set(sending, false);
  }
}

export interface BotQueuedRunCandidate {
  readonly run: { readonly id: RunId; readonly status: string };
  readonly message?: { readonly text?: string } | undefined;
  readonly text?: string | undefined;
}

/** Finds the latest still-queued `[t3-deleted-todos v1]` run that new deletions can merge into. */
function findMergeableBotDeletedTodosRun(
  queuedRuns: ReadonlyArray<BotQueuedRunCandidate>,
): { readonly runId: RunId; readonly items: ReadonlyArray<BotDeletedTodo> } | null {
  for (let index = queuedRuns.length - 1; index >= 0; index -= 1) {
    const entry = queuedRuns[index]!;
    if (entry.run.status !== "queued") continue;
    const items = parseBotDeletedTodosMessage(entry.message?.text ?? entry.text);
    if (items !== null) return { runId: entry.run.id, items };
  }
  return null;
}

/**
 * Review to-dos closed on this device whose updated list file has not arrived yet.
 * Kept for the session so closing the bot pane or drawer keeps them in Closed to-dos.
 */
export const botTodoPendingClosesAtom = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(Atom.keepAlive),
);

/** Monotonic local revision bumped when non-chat to-do closes update the bot folder on disk. */
export const botTodoFileRevisionAtom = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make(0).pipe(Atom.keepAlive),
);

/** Closes on this device that can still be taken back, oldest first. */
export const botTodoHeldClosesAtom = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<ReadonlyArray<BotTodoHeldClose>>([]).pipe(Atom.keepAlive),
);

export interface BotTodoCloseFailure {
  readonly error: unknown;
  /** What the close was for. */
  readonly todoIds: ReadonlyArray<string>;
}

/** Why the last close of a row failed, by the row (`BotTodoRowClose.rowKey`), until it is closed again. */
export const botTodoCloseErrorsAtom = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<ReadonlyMap<string | null, BotTodoCloseFailure>>(new Map()).pipe(Atom.keepAlive),
);

const isBotCloseTodosError = Schema.is(BotCloseTodosError);
const CLOSE_FAILURE_REASONS: Readonly<Record<BotCloseTodosError["reason"], Marked>> = {
  ...RUNNING_MACHINE_REASONS,
  bot_folder_unavailable: msg("The bot folder is not available."),
  todo_store_missing: msg("The bot folder has no to-do list."),
  todo_store_invalid: msg("Could not read the to-do list."),
  write_failed: msg("Could not save the to-do list."),
};

/** What a row says when the close that should have taken it away failed. */
export function botTodoCloseErrorText({ error, todoIds }: BotTodoCloseFailure, resolve: M): string {
  const reason = isBotCloseTodosError(error)
    ? resolve(CLOSE_FAILURE_REASONS[error.reason])
    : errorDisplayMessage(error, resolve);
  const failed =
    todoIds.length > 1 ? msg("Could not close the to-dos.") : msg("Could not close the to-do.");
  return `${resolve(failed)} ${reason ?? resolve(msg("Try again."))}`;
}

export interface BotTodoCloserDeps {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly closeTodos: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: BotCloseTodosInput;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
}

export interface BotTodoRowClose {
  readonly environmentId: EnvironmentId;
  /** The row that is closed (`botTodoRowKey`), or null for the whole section. */
  readonly rowKey: string | null;
  readonly todoIds: ReadonlyArray<string>;
}

/** How long a held close can be taken back. */
export const BOT_TODO_UNDO_SECONDS = 10;

/** The seconds left to take `held` back. The UI clocks round down, so the first reading can be early. */
export const botTodoUndoSecondsLeft = (held: BotTodoHeldClose, nowMs: number): number =>
  Math.min(BOT_TODO_UNDO_SECONDS, Math.max(0, Math.ceil((held.sendsAt - nowMs) / 1000)));

/**
 * Closes review to-dos optimistically and persists them via `bot.closeTodos`, without a chat
 * message. A failed close brings its to-dos back and leaves the reason for its row.
 */
export function createBotTodoCloser(deps: BotTodoCloserDeps) {
  const { registry } = deps;
  /** Each list as its file last had it. */
  const lists = new Map<EnvironmentId, BotTodoTree>();
  const inFlight = new Map<EnvironmentId, Set<string>>();
  const holds = new Map<
    string,
    { readonly environmentId: EnvironmentId; readonly timer: ReturnType<typeof setTimeout> }
  >();
  let lastHold = 0;

  const dropErrors = (
    environmentId: EnvironmentId,
    isOver: (rowKey: string | null, failure: BotTodoCloseFailure) => boolean,
  ) => {
    const atom = botTodoCloseErrorsAtom(environmentId);
    const errors = registry.get(atom);
    const kept = [...errors].filter(([rowKey, failure]) => !isOver(rowKey, failure));
    if (kept.length < errors.size) registry.set(atom, new Map(kept));
  };
  /** A new close ends what the last one of its row, or of the whole section, said. */
  const dropErrorsOf = (environmentId: EnvironmentId, rowKey: string | null) =>
    dropErrors(environmentId, (failed) => failed === null || failed === rowKey);

  /** Resolves to whether it closed. */
  const send = async ({ environmentId, rowKey, todoIds }: BotTodoRowClose): Promise<boolean> => {
    const pendingAtom = botTodoPendingClosesAtom(environmentId);
    const batch = todoIds.filter((id) => !registry.get(pendingAtom).has(id));
    if (batch.length === 0) return false;
    dropErrorsOf(environmentId, rowKey);
    const sending = inFlight.get(environmentId) ?? new Set<string>();
    inFlight.set(environmentId, sending);
    for (const id of batch) sending.add(id);
    registry.set(pendingAtom, new Set([...registry.get(pendingAtom), ...batch]));

    const result = await deps.closeTodos({ environmentId, input: { todoIds: batch } });
    for (const id of batch) sending.delete(id);
    if (result._tag === "Success") {
      registry.update(botTodoFileRevisionAtom(environmentId), (revision) => revision + 1);
      return true;
    }
    const failed = new Set(batch);
    registry.update(
      pendingAtom,
      (pending) => new Set([...pending].filter((id) => !failed.has(id))),
    );
    const error = isAtomCommandInterrupted(result) ? null : squashAtomCommandFailure(result);
    registry.update(botTodoCloseErrorsAtom(environmentId), (errors) =>
      new Map(errors).set(rowKey, { error, todoIds: batch }),
    );
    return false;
  };

  /**
   * What of a held close can still be sent. The server closes everything open under a to-do along
   * with it, so one with an undone or a new to-do under it has to stay.
   */
  const stillClosable = (
    environmentId: EnvironmentId,
    todoIds: ReadonlyArray<string>,
  ): ReadonlyArray<string> => {
    const list = lists.get(environmentId);
    if (list === undefined) return todoIds;
    const going = new Set([...registry.get(botTodoPendingClosesAtom(environmentId)), ...todoIds]);
    const closable = new Set<string>();
    const goesWithParent = (todo: BotTodo): boolean => {
      const restGoes = todo.children.map(goesWithParent).every(Boolean);
      if (isBotTodoClosed(todo.status)) return true;
      const emptied =
        todo.reviewGroup && todo.children.some((child) => !isBotTodoClosed(child.status));
      const goes = restGoes && isBotTodoReview(todo.status) && (emptied || going.has(todo.id));
      if (goes) closable.add(todo.id);
      return goes;
    };
    list.activeRoots.forEach(goesWithParent);
    return todoIds.filter((id) => closable.has(id));
  };

  /** Ends the time `ended` can be taken back in. */
  const release = (environmentId: EnvironmentId, ended: ReadonlyArray<BotTodoHeldClose>) => {
    if (ended.length === 0) return;
    for (const held of ended) {
      clearTimeout(holds.get(held.id)?.timer);
      holds.delete(held.id);
    }
    registry.update(botTodoHeldClosesAtom(environmentId), (all) =>
      all.filter((held) => !ended.includes(held)),
    );
  };

  const settle = (environmentId: EnvironmentId, ended: ReadonlyArray<BotTodoHeldClose>) => {
    // The to-dos turn from held to pending in one step, so their rows never come back between.
    void send({
      environmentId,
      rowKey: ended.length === 1 ? ended[0]!.rowKey : null,
      todoIds: stillClosable(
        environmentId,
        ended.flatMap((held) => held.todoIds),
      ),
    });
    release(environmentId, ended);
  };

  return {
    /** Closes now, with no way back. A held close of the same to-dos goes along. */
    close(input: BotTodoRowClose): Promise<boolean> {
      const closing = new Set(input.todoIds);
      const closed = send(input);
      const held = registry.get(botTodoHeldClosesAtom(input.environmentId));
      release(
        input.environmentId,
        held.filter(({ todoIds }) => todoIds.every((id) => closing.has(id))),
      );
      return closed;
    },
    /** Takes a row away now and closes it once the time to take it back is over. */
    hold({
      environmentId,
      rowKey,
      title,
      todoIds,
    }: BotTodoRowClose & { readonly title: string | null }): void {
      const heldAtom = botTodoHeldClosesAtom(environmentId);
      const taken = new Set([
        ...registry.get(botTodoPendingClosesAtom(environmentId)),
        ...registry.get(heldAtom).flatMap((held) => held.todoIds),
      ]);
      const free = todoIds.filter((id) => !taken.has(id));
      if (free.length === 0) return;
      dropErrorsOf(environmentId, rowKey);
      lastHold += 1;
      const undoMs = BOT_TODO_UNDO_SECONDS * 1000;
      const held: BotTodoHeldClose = {
        id: `hold-${lastHold}`,
        rowKey,
        title,
        todoIds: free,
        // oxlint-disable-next-line effecttsgo/global-date -- Read against the UI clocks, outside an Effect runtime.
        sendsAt: Date.now() + undoMs,
      };
      // oxlint-disable-next-line effecttsgo/global-timers -- Holds a UI close outside an Effect runtime.
      const timer = setTimeout(() => settle(environmentId, [held]), undoMs);
      holds.set(held.id, { environmentId, timer });
      registry.set(heldAtom, [...registry.get(heldAtom), held]);
    },
    undo(environmentId: EnvironmentId, heldId: string): void {
      release(
        environmentId,
        registry.get(botTodoHeldClosesAtom(environmentId)).filter((held) => held.id === heldId),
      );
    },
    /** Sends every held close now, for a client that may stop before its time is over. */
    flush(): void {
      for (const environmentId of new Set([...holds.values()].map((hold) => hold.environmentId))) {
        settle(environmentId, registry.get(botTodoHeldClosesAtom(environmentId)));
      }
    },
    /** Takes in a list as its file has it now, which ends the closes and the failures it is past. */
    read(environmentId: EnvironmentId, list: BotTodoTree): void {
      lists.set(environmentId, list);
      const waiting = reviewBotTodoIds(list);
      const atom = botTodoPendingClosesAtom(environmentId);
      const pending = registry.get(atom);
      const kept = [...pending].filter(
        (id) => waiting.has(id) || inFlight.get(environmentId)?.has(id) === true,
      );
      if (kept.length < pending.size) registry.set(atom, new Set(kept));
      dropErrors(environmentId, (_rowKey, { todoIds }) => !todoIds.some((id) => waiting.has(id)));
    },
  };
}

/**
 * To-dos deleted on this device whose updated list file has not arrived yet.
 * Kept for the session so closing the bot pane or drawer keeps them hidden.
 */
export const botTodoPendingDeletesAtom = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(Atom.keepAlive),
);

const BOT_TODO_DELETE_BATCH_DELAY_MS = 1500;

export interface BotTodoDeleteBatcherDeps {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly readShell: (ref: ScopedThreadRef) => EnvironmentThreadShell | null;
  readonly readQueuedRuns: (ref: ScopedThreadRef) => ReadonlyArray<BotQueuedRunCandidate>;
  readonly startTurn: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: StartThreadTurnInput;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly editQueuedRun: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: EditQueuedRunInput;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly newMessageId: () => MessageId;
  readonly delayMs?: number;
}

export interface EnqueueBotTodoDeleteInput {
  readonly botRef: ScopedThreadRef;
  readonly items: ReadonlyArray<BotDeletedTodo>;
  /** Open ids in the latest list file, used to drop already-closed ids from pending state. */
  readonly openIdsInFile?: ReadonlySet<string> | undefined;
  readonly onFailure?: (error: unknown, items: ReadonlyArray<BotDeletedTodo>) => void;
}

interface BotTodoDeleteBatchState {
  botRef: ScopedThreadRef;
  buffered: ReadonlyArray<BotDeletedTodo>;
  timer: ReturnType<typeof setTimeout> | null;
  flushing: boolean;
  flushImmediatelyAfterFlight: boolean;
  onFailure: ((error: unknown, items: ReadonlyArray<BotDeletedTodo>) => void) | null;
}

/**
 * Batches rapid to-do deletions per environment into one bot notification, and merges into a
 * `[t3-deleted-todos v1]` run that still waits in the queue. Rolls back optimistic hiding if
 * delivery fails.
 */
export function createBotTodoDeleteBatcher(deps: BotTodoDeleteBatcherDeps) {
  const delayMs = deps.delayMs ?? BOT_TODO_DELETE_BATCH_DELAY_MS;
  const states = new Map<EnvironmentId, BotTodoDeleteBatchState>();

  const updatePending = (
    environmentId: EnvironmentId,
    edit: (current: ReadonlySet<string>) => ReadonlySet<string>,
  ) => {
    const atom = botTodoPendingDeletesAtom(environmentId);
    deps.registry.set(atom, edit(deps.registry.get(atom)));
  };

  const rollback = (
    environmentId: EnvironmentId,
    state: BotTodoDeleteBatchState,
    batch: ReadonlyArray<BotDeletedTodo>,
  ) => {
    const stillBuffered = new Set(state.buffered.map((item) => item.id));
    const revert = new Set(batch.map((item) => item.id));
    updatePending(environmentId, (current) => {
      const next = new Set<string>();
      for (const id of current) {
        if (!revert.has(id) || stillBuffered.has(id)) next.add(id);
      }
      return next;
    });
  };

  const schedule = (environmentId: EnvironmentId, state: BotTodoDeleteBatchState) => {
    if (state.timer !== null) clearTimeout(state.timer);
    // oxlint-disable-next-line effecttsgo/global-timers -- Batches rapid UI to-do deletions outside an Effect runtime.
    state.timer = setTimeout(() => {
      state.timer = null;
      void flush(environmentId);
    }, delayMs);
  };

  const flush = async (environmentId: EnvironmentId): Promise<void> => {
    const state = states.get(environmentId);
    if (state === undefined || state.flushing || state.buffered.length === 0) return;
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    const batch = state.buffered;
    state.buffered = [];
    state.flushing = true;
    state.flushImmediatelyAfterFlight = false;

    const shell = deps.readShell(state.botRef);
    if (shell === null) {
      rollback(environmentId, state, batch);
      state.onFailure?.(new Error("Bot thread is unavailable."), batch);
      state.flushing = false;
      if (state.buffered.length > 0) {
        if (state.flushImmediatelyAfterFlight) void flush(environmentId);
        else schedule(environmentId, state);
      }
      return;
    }

    let delivered = false;
    const existing = findMergeableBotDeletedTodosRun(deps.readQueuedRuns(state.botRef));
    if (existing !== null) {
      const merged = mergeBotDeletedTodos(existing.items, batch);
      const editResult = await deps.editQueuedRun({
        environmentId,
        input: {
          threadId: shell.id,
          runId: existing.runId,
          text: formatBotDeletedTodos(merged),
        },
      });
      if (editResult._tag === "Success") delivered = true;
    }

    if (!delivered) {
      const startResult = await deps.startTurn({
        environmentId,
        input: botAnswersTurnInput({
          shell,
          messageId: deps.newMessageId(),
          text: formatBotDeletedTodos(batch),
        }),
      });
      if (startResult._tag !== "Success") {
        rollback(environmentId, state, batch);
        if (!isAtomCommandInterrupted(startResult)) {
          state.onFailure?.(squashAtomCommandFailure(startResult), batch);
        }
      }
    }

    state.flushing = false;
    if (state.buffered.length > 0) {
      if (state.flushImmediatelyAfterFlight) {
        await flush(environmentId);
      } else {
        schedule(environmentId, state);
      }
    }
  };

  return {
    enqueue(input: EnqueueBotTodoDeleteInput) {
      if (input.items.length === 0) return;
      const { environmentId } = input.botRef;
      let state = states.get(environmentId);
      if (state === undefined) {
        state = {
          botRef: input.botRef,
          buffered: [],
          timer: null,
          flushing: false,
          flushImmediatelyAfterFlight: false,
          onFailure: null,
        };
        states.set(environmentId, state);
      }
      state.botRef = input.botRef;
      if (input.onFailure !== undefined) state.onFailure = input.onFailure;
      state.buffered = mergeBotDeletedTodos(state.buffered, input.items);
      const bufferedIds = new Set(state.buffered.map((item) => item.id));
      updatePending(environmentId, (current) => {
        const next = new Set<string>();
        for (const id of current) {
          if (
            input.openIdsInFile === undefined ||
            input.openIdsInFile.has(id) ||
            bufferedIds.has(id)
          ) {
            next.add(id);
          }
        }
        for (const item of input.items) next.add(item.id);
        return next;
      });
      if (!state.flushing) schedule(environmentId, state);
    },
    flushNow(environmentId?: EnvironmentId): Promise<void> {
      const targets = environmentId === undefined ? [...states.keys()] : [environmentId];
      const runs: Array<Promise<void>> = [];
      for (const id of targets) {
        const state = states.get(id);
        if (state === undefined) continue;
        if (state.flushing) {
          state.flushImmediatelyAfterFlight = true;
        } else if (state.buffered.length > 0) {
          runs.push(flush(id));
        }
      }
      return Promise.all(runs).then(() => undefined);
    },
    hasPending(environmentId?: EnvironmentId): boolean {
      if (environmentId !== undefined) {
        const state = states.get(environmentId);
        return state !== undefined && (state.buffered.length > 0 || state.flushing);
      }
      return [...states.values()].some((state) => state.buffered.length > 0 || state.flushing);
    },
  };
}

const itemTime = (item: OrchestrationV2TurnItem) =>
  DateTime.toEpochMillis(item.startedAt ?? item.updatedAt);

/** What a completed message tool call told the user, or undefined for any other item. */
const sentMessageText = (item: OrchestrationV2TurnItem) =>
  item.type === "dynamic_tool" && item.status === "completed"
    ? sentMessageFromToolItem(item)
    : undefined;

const isSentMessage = (item: OrchestrationV2TurnItem) => sentMessageText(item) !== undefined;

interface BotMessageTimes {
  /** The earliest time from each row on. It never falls, so the last row by a time can be bisected. */
  readonly earliestFrom: ReadonlyArray<number>;
  readonly messages: ReadonlyArray<{
    readonly item: OrchestrationV2TurnItem;
    readonly at: number;
    readonly text: string;
  }>;
}

const messageTimesByRows = new WeakMap<BotRows, BotMessageTimes>();

/** Read from the rows once, since hundreds of questions look for their message in the same rows. */
function messageTimesOf(rows: BotRows): BotMessageTimes {
  let known = messageTimesByRows.get(rows);
  if (known === undefined) {
    const messages = rows.flatMap(({ item }) => {
      const text = sentMessageText(item);
      return text === undefined ? [] : [{ item, at: itemTime(item), text }];
    });
    const earliestFrom = rows.map(({ item }) => itemTime(item));
    for (let index = earliestFrom.length - 2; index >= 0; index -= 1) {
      earliestFrom[index] = Math.min(earliestFrom[index]!, earliestFrom[index + 1]!);
    }
    known = { earliestFrom, messages };
    messageTimesByRows.set(rows, known);
  }
  return known;
}

/** The index of the last row at or before `time`, or -1. */
function lastRowBy(earliestFrom: ReadonlyArray<number>, time: number): number {
  let low = 0;
  let high = earliestFrom.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (earliestFrom[middle]! <= time) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** The sent message a record of the bot folder names by its `tool_use_id`. */
const namedSentMessage = (rows: BotRows, toolUseId: string | null | undefined) =>
  toolUseId == null
    ? undefined
    : rows.find(({ item }) => item.nativeItemRef?.nativeId === toolUseId && isSentMessage(item))
        ?.item;

// The bot's hook lets a message ask only within two minutes of adding a question, or when it cites
// the question's number. Only `질문 25` counts as a citation here: the bot writes pull requests as `#25`.
const ASKING_MESSAGE_WINDOW_MS = 2 * 60_000;
const QUESTION_CITATION = /질문\s*#?(\d+)/g;
const citesQuestion = (text: string, question: BotQuestion) =>
  [...text.matchAll(QUESTION_CITATION)].some((match) => match[1] === String(question.id));

/**
 * The bot message a question shows under: the `send_message` call its `messageToolUseId` names, else
 * the first one after it was asked, while it waited, sent within the hook's window or citing it, else
 * the bot's last message before it was asked. History and gaps load before the message is missing.
 */
export function botQuestionMessageStep(input: {
  readonly question: BotQuestion;
  readonly rows: BotRows;
  readonly history: BotHistory;
}): BotMessageStep {
  const { question, rows } = input;
  const askedAt = Date.parse(question.askedAt);
  const closedAt = question.resolvedAt === null ? Infinity : Date.parse(question.resolvedAt);
  const { earliestFrom, messages } = messageTimesOf(rows);
  const named = namedSentMessage(rows, question.messageToolUseId);
  const askedIndex = lastRowBy(earliestFrom, askedAt);
  const reached = !input.history.hasMoreHistory || Number.isNaN(askedAt) || askedIndex !== -1;
  if (named === undefined && !reached) return { _tag: "load" };
  // Only a gap that opens right after the last row before the ask can hold an earlier pick.
  const asked = rows[askedIndex]?.item;
  const hiding = asked && botHistoryGapBetween(input.history, asked, rows[askedIndex + 1]?.item);
  const asking = messages.find(
    ({ at, text }) =>
      at >= askedAt &&
      at <= closedAt &&
      (at - askedAt <= ASKING_MESSAGE_WINDOW_MS || citesQuestion(text, question)),
  );
  const before = messages.findLast(({ at }) => at <= askedAt);
  const sent = named ?? (hiding ? undefined : (asking ?? before)?.item);
  if (sent === undefined) {
    const gap = hiding ?? input.history.gaps?.[0];
    return gap === undefined
      ? { _tag: "missing" }
      : { _tag: "load", gapSeamItemId: gap.seamItemId };
  }
  return foundBotMessage(rows, sent);
}

/**
 * The bot's questions by the turn item of the message each one shows under, from the loaded rows
 * only. A question whose message needs more history waits for it, so a week of closed questions does
 * not pile up at the top of the loaded conversation.
 */
export function botQuestionsByMessage(input: {
  readonly questions: ReadonlyArray<BotQuestion>;
  readonly rows: BotRows;
  readonly history: BotHistory;
}): ReadonlyMap<string, ReadonlyArray<BotQuestion>> {
  const byMessage = new Map<string, BotQuestion[]>();
  for (const question of input.questions) {
    const step = botQuestionMessageStep({ question, rows: input.rows, history: input.history });
    if (step._tag !== "found") continue;
    const shown = byMessage.get(step.item.id);
    if (shown === undefined) byMessage.set(step.item.id, [question]);
    else shown.push(question);
  }
  return byMessage;
}

// ponytail: pages one older history page at a time; a message far back stops at this cap.
const MAX_MESSAGE_HISTORY_PAGES = 20;

/** Loads the bot's history until the message a question shows under is in it, or null. */
export async function findBotQuestionMessage(
  input: BotHistorySource & { readonly question: BotQuestion },
): Promise<OrchestrationV2TurnItem | null> {
  const search = await searchBotHistory(
    input,
    (rows, history) => botQuestionMessageStep({ question: input.question, rows, history }),
    MAX_MESSAGE_HISTORY_PAGES,
  );
  return search._tag === "found" ? search.item : null;
}

/** The id a conversation row uses for a message: its message id, or a sent message's item id. */
export const botMessageSourceId = (item: OrchestrationV2TurnItem): string =>
  "messageId" in item ? item.messageId : item.id;

/**
 * Goes from a to-do to a message about it: the only one, or the one `pick` returns when there are
 * several. Null when the user picks none.
 */
export async function findBotTodoMessage(
  input: BotHistorySource & {
    readonly findMessages: ReturnType<
      typeof createOrchestrationEnvironmentAtoms
    >["findBotTodoMessages"];
    readonly todoId: string;
    readonly pick: (messages: BotTodoMessages) => Promise<BotTodoMessage | null>;
  },
): Promise<BotMessageSearch | null> {
  const { environmentId, threadId } = input.thread;
  const result = await runAtomCommand(
    input.registry,
    input.findMessages,
    { environmentId, input: { threadId, todoId: input.todoId } },
    { reportFailure: false },
  );
  if (result._tag !== "Success") return { _tag: "failed", reason: "load-failed" };
  const [first, ...others] = result.value;
  if (first === undefined) return { _tag: "failed", reason: "missing" };
  const message = others.length === 0 ? first : await input.pick(result.value);
  return message === null ? null : findBotMessage(input, message.sourceId);
}

const TODO_MESSAGE_LABELS: Readonly<Record<BotTodoMessageKind, Marked>> = {
  added: msg({ context: "a message in a to-do's history, the to-do was added here" })`Added`,
  assigned: msg({
    context: "a message in a to-do's history, the bot gave the work to an agent here",
  })`Handed over`,
  continued: msg({
    context: "a message in a to-do's history, the bot gave an agent more work on it here",
  })`Continued`,
  result: msg({ context: "a message in a to-do's history, the bot told the result here" })`Result`,
  closed: msg({ context: "a message in a to-do's history, the bot closed the to-do here" })`Closed`,
};

export const botTodoMessageLabel = (kinds: BotTodoMessage["kinds"], resolve: M): string =>
  kinds.map((kind) => resolve(TODO_MESSAGE_LABELS[kind])).join(" · ");

/** The bot's work panel shows the agents it started, its questions, its to-do list, or its token usage. */
export const BotWorkTab = Schema.Literals(["coding", "questions", "todos", "tokens"]);
export type BotWorkTab = typeof BotWorkTab.Type;

export const BOT_SETTLED_AGENT_LIMIT = 20;
export const BOT_SETTLED_AGENT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type BotAgentGroup = "needsYou" | "running" | "mergeWaiting" | "finished" | "settled";

/** Where an agent's thread is listed, from its row status, pull request, and settlement. */
export function botAgentGroup(input: {
  readonly status: ThreadListStatus;
  readonly openPullRequest: boolean;
  readonly settled?: boolean;
}): BotAgentGroup {
  switch (input.status) {
    case "approval":
    case "input":
    case "action":
    case "request":
      return "needsYou";
    case "preparing":
    case "working":
    case "waiting":
      return "running";
    case "failed":
    case "limited":
      return input.settled ? "settled" : "needsYou";
    case "connecting":
    case "reconnecting":
    case "offline":
      return input.settled ? "settled" : "running";
    case "ready":
      if (input.settled) return "settled";
      return input.openPullRequest ? "mergeWaiting" : "finished";
  }
}

export interface BotThreadAgent {
  readonly status: ThreadListStatus;
  readonly group: BotAgentGroup;
  /** Why the latest run failed, while the thread shows that failure. */
  readonly failure: string | null;
}

/**
 * A launched thread as the work panel lists it: always its latest run's state. Thread lists show a
 * failure the user has seen as ready, and any client showing the thread counts as seeing it, such
 * as the main pane behind the bot pane, so a resumed run's failure there looked finished at once.
 */
export function botThreadAgent(shell: EnvironmentThreadShell): BotThreadAgent {
  const status = resolveThreadListStatus(shell);
  const group = botAgentGroup({
    status,
    openPullRequest:
      resolveThreadCurrentPullRequestLink(shell.pullRequests)?.snapshot?.state === "open",
    settled: shell.settledOverride === "settled",
  });
  return {
    status,
    group,
    failure:
      group === "needsYou" && (status === "failed" || status === "limited")
        ? (shell.runtime?.lastError ?? null)
        : null,
  };
}

export interface BotTaskAgent {
  readonly group: BotAgentGroup;
  /** When the task's thread was settled, or null when unsettled or unrecorded. */
  readonly settledAt: string | null;
}

const EMPTY_REOPENED_REMOTE_TASK_IDS: ReadonlySet<NodeId> = new Set();

/**
 * Completed remote tasks whose target thread on a connected environment is working again without a
 * newer task record. Mirrors the Agents panel's reopened-remote-task check so only the newest task
 * per remote child thread is reopened.
 */
export function collectReopenedRemoteTaskIds(
  tasks: ReadonlyArray<Pick<OrchestrationV2Subagent, "id" | "completedAt" | "remoteChild">>,
  readRemoteShell: (child: ScopedThreadRef) => EnvironmentThreadShell | null | undefined,
): ReadonlySet<NodeId> {
  const reopened = new Set<NodeId>();
  const seen = new Set<string>();
  for (let index = tasks.length - 1; index >= 0; index -= 1) {
    const task = tasks[index];
    const child = task?.remoteChild;
    if (task === undefined || child === undefined) continue;
    const key = threadKey(child);
    if (seen.has(key)) continue;
    seen.add(key);
    const shell = readRemoteShell(child);
    if (
      task.completedAt !== null &&
      shell?.connectionPhase === "connected" &&
      delegatedChildIsWorking(shell.source)
    ) {
      reopened.add(task.id);
    }
  }
  return reopened.size === 0 ? EMPTY_REOPENED_REMOTE_TASK_IDS : reopened;
}

/**
 * Where a delegated task or provider subagent is listed. A finished task whose local or remote
 * child thread has settled moves to `settled`; one still active or asking the user stays above.
 */
export function botTaskAgent(input: {
  readonly active: boolean;
  readonly asksUser: boolean;
  readonly settledOverride: "settled" | "active" | null | undefined;
  readonly settledAt: string | null | undefined;
}): BotTaskAgent {
  if (input.asksUser) return { group: "needsYou", settledAt: null };
  if (input.active) return { group: "running", settledAt: null };
  if (input.settledOverride === "settled") {
    return { group: "settled", settledAt: input.settledAt ?? null };
  }
  return { group: "finished", settledAt: null };
}

export interface BotSettledPartition<A> {
  /** Settled within the age window, newest settled first, capped at `limit`. */
  readonly visible: ReadonlyArray<A>;
  /** Remaining settled items (beyond `limit` or outside the age window), newest settled first. */
  readonly hidden: ReadonlyArray<A>;
  /** All settled items (`visible` followed by `hidden`), newest settled first. */
  readonly all: ReadonlyArray<A>;
}

/**
 * Splits settled coding agents into the initially shown slice (settled within `maxAgeMs` and at
 * most `limit` items, newest settled first) and the folded remainder behind "Show N more".
 * Items without a valid `settledAt` timestamp never pass the age window and go to `hidden`.
 */
export function partitionBotSettledAgents<
  A extends {
    readonly key: string;
    readonly at: number;
    readonly settledAt: number | null;
  },
>(
  items: ReadonlyArray<A>,
  options: {
    readonly nowMs: number;
    readonly limit?: number;
    readonly maxAgeMs?: number;
  },
): BotSettledPartition<A> {
  const limit = options.limit ?? BOT_SETTLED_AGENT_LIMIT;
  const maxAgeMs = options.maxAgeMs ?? BOT_SETTLED_AGENT_MAX_AGE_MS;
  const cutoffMs = options.nowMs - maxAgeMs;
  const sorted = [...items].sort((left, right) => {
    const leftSettled =
      left.settledAt !== null && Number.isFinite(left.settledAt) ? left.settledAt : null;
    const rightSettled =
      right.settledAt !== null && Number.isFinite(right.settledAt) ? right.settledAt : null;
    if ((leftSettled !== null) !== (rightSettled !== null)) return leftSettled !== null ? -1 : 1;
    const leftTime = leftSettled ?? left.at;
    const rightTime = rightSettled ?? right.at;
    if (rightTime !== leftTime) return rightTime - leftTime;
    if (right.at !== left.at) return right.at - left.at;
    return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
  });
  const visible: A[] = [];
  const hidden: A[] = [];
  for (const item of sorted) {
    const withinWindow =
      item.settledAt !== null && Number.isFinite(item.settledAt) && item.settledAt >= cutoffMs;
    if (withinWindow && visible.length < limit) visible.push(item);
    else hidden.push(item);
  }
  return { visible, hidden, all: sorted };
}

/**
 * A thread any paired bot started with `t3_thread_launch`, on its machine or a linked one. An older
 * thread or server names no launcher, and an older bot put its threads in its group, so that counts.
 * Delegated tasks are left out: subagent records and `isBotRemoteDelegatedThread` list them.
 */
export function isBotLaunchedThread(
  thread: Pick<
    OrchestrationV2ThreadShell,
    | "createdBy"
    | "creationSource"
    | "group"
    | "launchedFrom"
    | "lineage"
    | "delegatedFrom"
    | "workflowRun"
  >,
  environmentId: EnvironmentId,
  pairedBotKeys: ReadonlySet<string>,
  botGroupIds: ReadonlySet<string>,
): boolean {
  const launchedByBot =
    thread.launchedFrom != null &&
    pairedBotKeys.has(threadKey(threadReferenceRef(thread.launchedFrom, environmentId)));
  return (
    (launchedByBot || (thread.group != null && botGroupIds.has(thread.group.id))) &&
    thread.createdBy === "agent" &&
    thread.creationSource === "mcp" &&
    thread.lineage.relationshipToParent !== "subagent" &&
    thread.delegatedFrom == null &&
    thread.workflowRun == null
  );
}

/**
 * A thread on any connected machine that one of the paired bots started with `delegate_task`.
 * Lets the Coding tab surface a peer bot's remote delegations without subscribing to the peer
 * bot's full transcript stream.
 */
export function isBotRemoteDelegatedThread(
  thread: Pick<OrchestrationV2ThreadShell, "delegatedFrom">,
  pairedBotKeys: ReadonlySet<string>,
): boolean {
  const from = thread.delegatedFrom;
  return from != null && pairedBotKeys.has(threadKey(from));
}

export interface OfflineSyncedAgentEntry {
  readonly agent: BotSyncedCodingAgent;
  readonly sourceEnvironmentId: EnvironmentId;
  readonly sourceMachineLabel: string | null;
  readonly capturedAt: string;
}

/**
 * Picks read-only coding agents from cached BotSync peer snapshots whenever their host machine
 * is offline and the client has no live row for them yet, keeping newest snapshots first.
 */
export function selectOfflineSyncedAgents(input: {
  readonly snapshots: ReadonlyArray<BotPeerWorkSnapshot>;
  readonly connectedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly liveThreadKeys: ReadonlySet<string>;
  readonly liveSubagentIds: ReadonlySet<string>;
}): ReadonlyArray<OfflineSyncedAgentEntry> {
  const ordered = [...input.snapshots].sort((left, right) =>
    right.capturedAt.localeCompare(left.capturedAt),
  );
  const seen = new Set<string>();
  const result: OfflineSyncedAgentEntry[] = [];
  for (const snapshot of ordered) {
    const sourceOnline = input.connectedEnvironmentIds.has(snapshot.sourceEnvironmentId);
    for (const agent of snapshot.agents) {
      const hostOnline = input.connectedEnvironmentIds.has(agent.environmentId);
      if (sourceOnline && hostOnline) continue;
      const targetThreadKey =
        agent.threadId !== null
          ? threadKey({ environmentId: agent.environmentId, threadId: agent.threadId })
          : null;
      if (targetThreadKey !== null && input.liveThreadKeys.has(targetThreadKey)) continue;
      if (agent.subagentId !== null && input.liveSubagentIds.has(agent.subagentId)) continue;
      const dedupeKey = targetThreadKey ?? agent.key;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      result.push({
        agent,
        sourceEnvironmentId: snapshot.sourceEnvironmentId,
        sourceMachineLabel: snapshot.sourceMachineLabel,
        capturedAt: snapshot.capturedAt,
      });
    }
  }
  return result;
}

export const BOT_CODING_UNGROUPED_REPO_KEY = "__ungrouped";

export type BotCodingRepoProject = Pick<
  EnvironmentProject,
  "environmentId" | "id" | "title" | "workspaceRoot" | "repositoryIdentity" | "isScratch"
>;

export interface BotCodingRepoGroup<A, P extends BotCodingRepoProject = EnvironmentProject> {
  /** Stable repo key across environments (`repositoryIdentity` canonical key when available). */
  readonly key: string;
  /** Repository display name, or null for tasks/threads with no repository. */
  readonly name: string | null;
  /** Representative checkout for favicon lookup, or null when ungrouped. */
  readonly project: P | null;
  /** Additional checkouts in the same repository group for favicon fallbacks. */
  readonly fallbackProjects: ReadonlyArray<P>;
  /** Distinct non-empty machine labels across items in this group, newest-item order first. */
  readonly machines: ReadonlyArray<string>;
  /** True when items in this group run on more than one distinct machine. */
  readonly hasMultipleMachines: boolean;
  /** Items in this group, preserving input order. */
  readonly items: ReadonlyArray<A>;
  /** Most recent `at` timestamp among items in this group. */
  readonly latestAt: number;
}

function botCodingRepoKeyOf(
  project: BotCodingRepoProject | null,
  fallbackRepoName: string | null,
): string {
  if (project !== null && project.isScratch !== true) {
    const canonical =
      project.repositoryIdentity != null
        ? repositoryGroupingKeyOf(project.repositoryIdentity)
        : null;
    if (canonical && !canonical.includes("\0")) return `repo:${canonical}`;
    return `project:${project.environmentId}:${project.id}`;
  }
  const trimmedFallback = fallbackRepoName?.trim() ?? "";
  if (trimmedFallback.length > 0) return `offline-repo:${trimmedFallback.toLowerCase()}`;
  return BOT_CODING_UNGROUPED_REPO_KEY;
}

function botCodingRepoNameOf(
  projects: ReadonlyArray<BotCodingRepoProject>,
  fallbackRepoName: string | null,
): string | null {
  if (projects.length === 0) {
    const trimmed = fallbackRepoName?.trim() ?? "";
    return trimmed.length > 0 ? trimmed : null;
  }
  const titles = new Set<string>();
  for (const project of projects) {
    const trimmed = project.title.trim();
    if (trimmed.length > 0) titles.add(trimmed);
  }
  if (titles.size === 1) return [...titles][0]!;
  for (const project of projects) {
    const identity = project.repositoryIdentity;
    if (identity == null) continue;
    const shortName = identity.name?.trim() ?? "";
    if (shortName.length > 0) return shortName;
    const displayName = repositoryGroupingDisplayNameOf(identity)?.trim();
    if (displayName) return displayName;
  }
  return [...titles][0] ?? null;
}

/**
 * Groups coding agents within a section by repository, merging checkouts of the same repository
 * across machines via `repositoryIdentity`. Single-item repositories keep their own group; tasks
 * or scratch threads with no repository gather under `BOT_CODING_UNGROUPED_REPO_KEY`.
 */
export function groupBotAgentsByRepository<
  A extends { readonly key: string; readonly at: number },
  P extends BotCodingRepoProject = EnvironmentProject,
>(
  items: ReadonlyArray<A>,
  describe: (item: A) => {
    readonly project: P | null;
    readonly machine: string | null;
    readonly fallbackRepoName?: string | null;
  },
): ReadonlyArray<BotCodingRepoGroup<A, P>> {
  const buckets = new Map<
    string,
    {
      readonly items: A[];
      readonly projects: P[];
      readonly projectKeys: Set<string>;
      readonly machines: string[];
      readonly machineSet: Set<string>;
      fallbackRepoName: string | null;
      latestAt: number;
    }
  >();

  for (const item of items) {
    const { project, machine, fallbackRepoName = null } = describe(item);
    const key = botCodingRepoKeyOf(project, fallbackRepoName);
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        items: [],
        projects: [],
        projectKeys: new Set(),
        machines: [],
        machineSet: new Set(),
        fallbackRepoName: null,
        latestAt: item.at,
      };
      buckets.set(key, bucket);
    }
    bucket.items.push(item);
    if (item.at > bucket.latestAt) bucket.latestAt = item.at;
    if (key !== BOT_CODING_UNGROUPED_REPO_KEY && project !== null) {
      const checkoutKey = `${project.environmentId}:${project.id}`;
      if (!bucket.projectKeys.has(checkoutKey)) {
        bucket.projectKeys.add(checkoutKey);
        bucket.projects.push(project);
      }
    }
    if (bucket.fallbackRepoName === null && fallbackRepoName) {
      bucket.fallbackRepoName = fallbackRepoName;
    }
    const trimmedMachine = machine?.trim() ?? "";
    if (trimmedMachine.length > 0 && !bucket.machineSet.has(trimmedMachine)) {
      bucket.machineSet.add(trimmedMachine);
      bucket.machines.push(trimmedMachine);
    }
  }

  return Array.from(buckets, ([key, bucket]): BotCodingRepoGroup<A, P> => ({
    key,
    name:
      key === BOT_CODING_UNGROUPED_REPO_KEY
        ? null
        : botCodingRepoNameOf(bucket.projects, bucket.fallbackRepoName),
    project: bucket.projects[0] ?? null,
    fallbackProjects: bucket.projects.slice(1),
    machines: bucket.machines,
    hasMultipleMachines: bucket.machines.length > 1,
    items: bucket.items,
    latestAt: bucket.latestAt,
  })).sort((left, right) => {
    if (right.latestAt !== left.latestAt) return right.latestAt - left.latestAt;
    if (left.key === BOT_CODING_UNGROUPED_REPO_KEY) return 1;
    if (right.key === BOT_CODING_UNGROUPED_REPO_KEY) return -1;
    return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
  });
}

/** The collapsed repo-node keys after toggling one node, pruning keys no longer shown. */
export function toggleCollapsedBotCodingRepo(
  collapsed: ReadonlySet<string>,
  key: string,
  presentKeys: ReadonlySet<string>,
): ReadonlyArray<string> {
  const next = [...collapsed].filter((existing) => existing !== key && presentKeys.has(existing));
  return collapsed.has(key) ? next : [...next, key];
}
