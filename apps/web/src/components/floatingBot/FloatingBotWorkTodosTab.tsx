import {
  BOT_TODO_SUMMARY_ORDER,
  botTodoRowKey,
  canCloseBotTodo,
  canDeleteBotTodo,
  countBotTodos,
  countBotTodoSummary,
  countClosedBotTodosInTrees,
  countReviewBotTodosInTrees,
  findReviewBotTodo,
  isBotTodoClosed,
  isBotTodoCollapsed,
  isBotTodoCollapsedByDefault,
  isKnownBotTodoStatus,
  openBotTodoCount,
  resolveBotTodoRowPresentation,
  resolveClosedTodoGroupRowPresentation,
  reviewGroupItemCount,
  toggleCollapsedBotTodo,
  visibleBotTodoRows,
  type BotTodo,
  type BotTodoCounts,
  type BotTodoReviewGroupLevel,
  type BotTodoRow,
  type BotTodoStatus,
  type KnownBotTodoStatus,
} from "@t3tools/client-runtime/state/bot-work";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";
import {
  BanIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronRightIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  ClockIcon,
  CornerDownRightIcon,
  EllipsisIcon,
  EyeIcon,
  ListTreeIcon,
  Trash2Icon,
} from "lucide-react";
import { Fragment, type MouseEvent as ReactMouseEvent, type ReactNode, useState } from "react";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { cn } from "../../lib/utils";
import { useEnvironmentScope } from "../../state/session";
import { mentionWebBotTodo, useWebBotTodoClose, type useBotTodos } from "../botWork/BotTodoClose";
import { openBotTodoContextMenu } from "../botWork/BotTodoDelete";
import {
  BotTodoSwipeError,
  BotTodoSwipeRow,
  useBotTodoTrackpadSwipe,
} from "../botWork/BotTodoSwipeRow";
import { Spinner } from "../ui/spinner";
import { formatBotMessageTimestamp, is24HourFromTimestampFormat } from "./botMessageTimestamp";
import {
  FLOATING_BOT_WORK_CLOSED_LIMIT,
  FloatingBotWorkCollapsibleHeader,
  FloatingBotWorkNote,
  FloatingBotWorkSectionHeader,
  FloatingBotWorkShowMore,
} from "./floatingBotWorkPrimitives";

const TODO_INDENT_PX = 14;
const TODO_INDENT_LEVELS = 5;
const COLLAPSED_TODOS_STORAGE_KEY = "t3code:floating-bot-collapsed-todos:v1";

function readStoredCollapsedTodos(): ReadonlyArray<string> {
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(COLLAPSED_TODOS_STORAGE_KEY) ?? "[]",
    );
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function writeStoredCollapsedTodos(keys: ReadonlyArray<string>): void {
  try {
    window.localStorage.setItem(COLLAPSED_TODOS_STORAGE_KEY, JSON.stringify(keys));
  } catch {}
}

function TodoStatusIcon({
  status,
  small = false,
}: {
  readonly status: BotTodoStatus;
  readonly small?: boolean;
}) {
  const sizeClass = small ? "size-3" : "size-3.5";
  if (!isKnownBotTodoStatus(status)) {
    return <CircleDashedIcon aria-hidden className={cn(sizeClass, "text-muted-foreground/60")} />;
  }
  switch (status) {
    case "open":
      return <CircleIcon aria-hidden className={cn(sizeClass, "text-muted-foreground/60")} />;
    case "doing":
      return <CircleDotIcon aria-hidden className={cn(sizeClass, "text-info-foreground")} />;
    case "waiting":
      return <ClockIcon aria-hidden className={cn(sizeClass, "text-warning-foreground")} />;
    case "review":
      return <EyeIcon aria-hidden className={cn(sizeClass, "text-warning-foreground")} />;
    case "done":
      return <CheckCircle2Icon aria-hidden className={cn(sizeClass, "text-success-foreground")} />;
    case "cancelled":
      return <BanIcon aria-hidden className={cn(sizeClass, "text-muted-foreground/60")} />;
  }
}

/**
 * Modeled on mobile's `BotWorkPanel` To-dos tab: Open / Waiting for review (immediate close,
 * collapsible review groups, and context-menu mention) / collapsible Closed to-dos (+ auto-closed
 * badge & reason), folded completed child groups, and vertical indent guides.
 */
export function FloatingBotWorkTodosTab({
  botRef,
  botShell,
  todoState,
  layoutMode,
  onCloseSidebar,
  onFocusComposer,
}: {
  readonly botRef: ScopedThreadRef;
  readonly botShell: EnvironmentThreadShell | null;
  readonly todoState: ReturnType<typeof useBotTodos>;
  readonly layoutMode?: "wide" | "narrow";
  readonly onCloseSidebar?: () => void;
  readonly onFocusComposer?: (() => void) | undefined;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const is24Hour = is24HourFromTimestampFormat(timestampFormat);
  const canOperate = useEnvironmentScope(botRef.environmentId, AuthOrchestrationOperateScope);
  const canOperateTodos = canOperate && botShell !== null;
  const { todoFile, file, rawTodos, todos } = todoState;

  const {
    canClose: canCloseTodos,
    closeTodo,
    closeSwipedTodo,
    closeAllReviewTodos,
    swipeCloseErrors,
  } = useWebBotTodoClose(botRef.environmentId, rawTodos);

  const [closedShown, setClosedShown] = useState(0);
  const [collapsedKeys, setCollapsedKeys] = useState<ReadonlyArray<string>>(() =>
    readStoredCollapsedTodos(),
  );
  const [expandedClosedTodoIds, setExpandedClosedTodoIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [expandedReviewGroupIds, setExpandedReviewGroupIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const collapsedPrefix = `${botRef.environmentId}:`;
  const collapsedTodos = new Set(
    collapsedKeys.flatMap((key) =>
      key.startsWith(collapsedPrefix) ? [key.slice(collapsedPrefix.length)] : [],
    ),
  );

  const toggleTodo = (id: string) => {
    if (todos === null) return;
    const next = [
      ...collapsedKeys.filter((key) => !key.startsWith(collapsedPrefix)),
      ...toggleCollapsedBotTodo(collapsedTodos, id, todos).map(
        (todoId) => collapsedPrefix + todoId,
      ),
    ];
    setCollapsedKeys(next);
    writeStoredCollapsedTodos(next);
  };

  const toggleExpandedClosedTodos = (id: string) => {
    setExpandedClosedTodoIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleExpandedReviewGroup = (id: string) => {
    setExpandedReviewGroupIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const collapseExpandedGroupsFor = (closedRoot: BotTodo | ReadonlyArray<BotTodo>) => {
    const roots = Array.isArray(closedRoot) ? closedRoot : [closedRoot];
    const ids = new Set<string>();
    const collect = (node: BotTodo) => {
      ids.add(node.id);
      for (const child of node.children) collect(child);
    };
    for (const root of roots) collect(root);
    setExpandedReviewGroupIds((current) => {
      if (current.size === 0) return current;
      let changed = false;
      const next = new Set<string>();
      for (const id of current) {
        if (ids.has(id)) changed = true;
        else next.add(id);
      }
      return changed ? next : current;
    });
  };

  const handleCloseTodo = (targetTodo: BotTodo) => {
    if (!canCloseTodos) return;
    collapseExpandedGroupsFor(targetTodo);
    void closeTodo(targetTodo);
  };

  const onTodosWheel = useBotTodoTrackpadSwipe(async (todoId) => {
    const swiped = todos === null ? null : findReviewBotTodo(todos, todoId);
    if (swiped === null) return;
    collapseExpandedGroupsFor(swiped);
    await closeSwipedTodo(swiped);
  });

  const handleCloseAllReviewTodos = () => {
    if (!canCloseTodos || todos === null || todos.review.length === 0) return;
    collapseExpandedGroupsFor(todos.review);
    void closeAllReviewTodos(todos);
  };

  const handleMentionTodo = (targetTodo: BotTodo) => {
    if (!canOperateTodos) return;
    mentionWebBotTodo(botRef, targetTodo);
    if (layoutMode === "narrow") onCloseSidebar?.();
    onFocusComposer?.();
  };

  const formatClosedTime = (closedAt: string | null): string | null => {
    if (closedAt === null) return null;
    const parts = formatBotMessageTimestamp(closedAt, {
      is24Hour,
      nowMs: Number.isNaN(nowMs) ? undefined : nowMs,
      locale,
    });
    return parts?.label ?? null;
  };

  const makeContextHandler = (todo: BotTodo) => {
    const closeable = canCloseBotTodo(todo);
    if (!canDeleteBotTodo(todo) && !closeable) return undefined;
    return (event: ReactMouseEvent<HTMLElement>) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      void openBotTodoContextMenu({
        botRef,
        todo,
        rawTodos,
        canDelete: canOperateTodos,
        canMention: canOperateTodos,
        onMention: closeable ? handleMentionTodo : undefined,
        canClose: canCloseTodos,
        onClose: closeable ? handleCloseTodo : undefined,
        position: { x: event.clientX, y: event.clientY },
        source: contextMenuSourceOf(event),
      });
    };
  };

  const renderTodoRow = (row: BotTodoRow) => {
    if (row.kind === "closed-group") {
      const closedPresentation = resolveClosedTodoGroupRowPresentation({
        parent: row.parent,
        depth: row.depth,
        insideReviewGroup: row.insideReviewGroup,
        maxIndentLevels: TODO_INDENT_LEVELS,
      });
      return (
        <TodoBranchRow
          key={`todo-closed:${row.parent.id}`}
          indentLevel={closedPresentation.indentLevel}
          branch={row.count}
          expanded={row.expanded}
          under={closedPresentation.parentLabel}
          onToggle={() => toggleExpandedClosedTodos(row.parent.id)}
        />
      );
    }
    const { todo, depth, parent, reviewGroupDepth, insideReviewGroup } = row;
    const presentation = resolveBotTodoRowPresentation({
      todo,
      depth,
      parent,
      reviewGroupDepth,
      insideReviewGroup,
      maxIndentLevels: TODO_INDENT_LEVELS,
    });
    const isCollapsed =
      todo.children.length === 0
        ? null
        : isBotTodoCollapsed(todo, collapsedTodos, expandedReviewGroupIds, reviewGroupDepth);
    const onToggleRow = () => {
      if (isBotTodoCollapsedByDefault(todo, reviewGroupDepth)) {
        toggleExpandedReviewGroup(todo.id);
      } else {
        toggleTodo(botTodoRowKey(todo));
      }
    };
    if (todo.contextOnly) {
      return (
        <TodoBranchRow
          key={botTodoRowKey(todo)}
          indentLevel={presentation.indentLevel}
          branch={todo.title}
          expanded={!isCollapsed}
          under={presentation.parentLabel}
          onToggle={onToggleRow}
        />
      );
    }
    const closeable = canCloseBotTodo(todo);
    const onCloseRow = closeable ? () => handleCloseTodo(todo) : undefined;
    const onContextRow = makeContextHandler(todo);
    if (presentation.reviewGroupLevel !== null) {
      return (
        <ReviewGroupTodoRow
          key={`todo:${todo.id}`}
          todo={todo}
          indentLevel={presentation.indentLevel}
          level={presentation.reviewGroupLevel}
          depthClamped={presentation.depthClamped}
          under={presentation.parentLabel}
          count={reviewGroupItemCount(todo)}
          expanded={isCollapsed === false}
          onToggle={onToggleRow}
          canOperateMenu={canOperateTodos}
          hasMentionAction={closeable}
          onContextMenu={onContextRow}
          canClose={canCloseTodos}
          onClose={onCloseRow}
        />
      );
    }
    const closedTime = isBotTodoClosed(todo.status) ? formatClosedTime(todo.closedAt) : null;
    return (
      <TodoRow
        key={`todo:${todo.id}`}
        todo={todo}
        indentLevel={presentation.indentLevel}
        under={presentation.parentLabel}
        closedTime={closedTime}
        collapsed={isCollapsed}
        onToggle={onToggleRow}
        canOperateMenu={canOperateTodos}
        hasMentionAction={closeable}
        onContextMenu={onContextRow}
        canClose={canCloseTodos}
        onClose={onCloseRow}
      />
    );
  };

  /** A row that a swipe closes holds the rows under it, which close and move with it. */
  const renderTodoRows = (rows: ReadonlyArray<BotTodoRow>): ReactNode => {
    const nodes: ReactNode[] = [];
    for (let index = 0; index < rows.length;) {
      const row = rows[index]!;
      index += 1;
      if (row.kind !== "todo" || !canCloseTodos || !canCloseBotTodo(row.todo)) {
        nodes.push(renderTodoRow(row));
        continue;
      }
      const start = index;
      while (index < rows.length && rows[index]!.depth > row.depth) index += 1;
      const { id } = row.todo;
      nodes.push(
        <Fragment key={`todo:${id}`}>
          <BotTodoSwipeRow todoId={id}>
            {renderTodoRow(row)}
            {renderTodoRows(rows.slice(start, index))}
          </BotTodoSwipeRow>
          {swipeCloseErrors.has(id) ? <BotTodoSwipeError error={swipeCloseErrors.get(id)} /> : null}
        </Fragment>,
      );
    }
    return nodes;
  };
  const renderTodoTrees = (trees: ReadonlyArray<BotTodo>) =>
    renderTodoRows(
      visibleBotTodoRows(trees, collapsedTodos, expandedClosedTodoIds, expandedReviewGroupIds),
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="floating-bot-work-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3"
        onWheel={onTodosWheel}
      >
        {todos !== null && todos.open.length > 0 ? (
          <>
            <FloatingBotWorkSectionHeader
              title={gt({
                context: "section title, the to-dos not done or cancelled yet",
              })`Open to-dos`}
              count={openBotTodoCount(countBotTodos(todos.open))}
            />
            {renderTodoTrees(todos.open)}
          </>
        ) : null}

        {todos !== null && todos.review.length > 0 ? (
          <>
            <FloatingBotWorkSectionHeader
              title={gt({
                context: "section title, finished to-dos waiting for the user to check and close",
              })`Waiting for review`}
              count={countReviewBotTodosInTrees(todos.review)}
              action={
                <button
                  type="button"
                  disabled={!canCloseTodos}
                  onClick={handleCloseAllReviewTodos}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border/70 bg-foreground/[0.06] px-2 py-0.5 text-3xs font-medium text-foreground transition-opacity hover:bg-foreground/[0.1] disabled:cursor-default disabled:opacity-45 dark:bg-white/[0.08] dark:hover:bg-white/[0.14]"
                >
                  <CheckIcon aria-hidden className="size-2.5" />
                  {gt({ context: "verb, close every to-do waiting for review" })`Close all`}
                </button>
              }
            />
            {renderTodoTrees(todos.review)}
          </>
        ) : null}

        {todos !== null && todos.closed.length > 0 ? (
          <>
            <FloatingBotWorkCollapsibleHeader
              title={gt`Closed to-dos`}
              count={countClosedBotTodosInTrees(todos.closed)}
              expanded={closedShown > 0}
              onToggle={() => setClosedShown(closedShown > 0 ? 0 : FLOATING_BOT_WORK_CLOSED_LIMIT)}
            />
            {closedShown > 0 ? (
              <>
                {todos.closed.slice(0, closedShown).map((tree) => renderTodoTrees([tree]))}
                {todos.closed.length - closedShown > 0 ? (
                  <FloatingBotWorkShowMore
                    count={Math.min(
                      todos.closed.length - closedShown,
                      FLOATING_BOT_WORK_CLOSED_LIMIT,
                    )}
                    onPress={() => setClosedShown(closedShown + FLOATING_BOT_WORK_CLOSED_LIMIT)}
                  />
                ) : null}
              </>
            ) : null}
          </>
        ) : null}

        {file === null ? (
          todoFile.error !== null ? (
            <FloatingBotWorkNote>{gt`Could not read the to-do list.`}</FloatingBotWorkNote>
          ) : todoFile.isPending ? (
            <div className="py-3">
              <Spinner size="xs" tone="muted" />
            </div>
          ) : null
        ) : todos === null ? (
          <FloatingBotWorkNote>
            {file.exists === false
              ? gt`The bot folder has no to-do list.`
              : gt`The to-do list has a format this version cannot read.`}
          </FloatingBotWorkNote>
        ) : todos.open.length + todos.review.length + todos.closed.length === 0 ? (
          <FloatingBotWorkNote>{gt`The to-do list is empty.`}</FloatingBotWorkNote>
        ) : null}
      </div>
    </div>
  );
}

function TodoBranchRow({
  indentLevel,
  branch,
  expanded,
  under,
  onToggle,
}: {
  readonly indentLevel: number;
  readonly branch: string | number;
  readonly expanded: boolean;
  readonly under: string | null;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <div
      className="relative flex min-h-7 items-center py-1"
      style={{ paddingLeft: indentLevel * TODO_INDENT_PX }}
    >
      {Array.from({ length: indentLevel }, (_, level) => (
        <span
          key={level}
          aria-hidden
          className="pointer-events-none absolute inset-y-0 flex w-4 justify-center"
          style={{ left: level * TODO_INDENT_PX }}
        >
          <span className="h-full w-px bg-border/60" />
        </span>
      ))}
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-lg py-0.5 text-left transition-opacity hover:opacity-80"
      >
        <span className="flex w-4 shrink-0 justify-center">
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
          />
        </span>
        <span className="flex w-3.5 shrink-0 justify-center">
          {typeof branch === "string" ? (
            <ListTreeIcon aria-hidden className="size-3 text-muted-foreground" />
          ) : (
            <TodoStatusIcon status="done" small />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate text-2xs font-medium text-muted-foreground tabular-nums">
          {typeof branch === "string"
            ? branch
            : gt({
                context: "toggle label for folded completed sub-to-dos",
              })`${{ count: branch }} completed`}
        </span>
        {under === null ? null : (
          <span className="ml-1 flex max-w-24 shrink items-center gap-0.5 text-3xs text-muted-foreground">
            <CornerDownRightIcon aria-hidden className="size-2.5 shrink-0 opacity-70" />
            <span className="truncate">{under}</span>
          </span>
        )}
      </button>
    </div>
  );
}

function ReviewGroupTodoRow({
  todo,
  indentLevel,
  level,
  depthClamped,
  under,
  count,
  expanded,
  onToggle,
  canOperateMenu,
  hasMentionAction,
  onContextMenu,
  canClose,
  onClose,
}: {
  readonly todo: BotTodo;
  readonly indentLevel: number;
  readonly level: BotTodoReviewGroupLevel;
  readonly depthClamped: boolean;
  readonly under: string | null;
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly canOperateMenu: boolean;
  readonly hasMentionAction: boolean;
  readonly onContextMenu?: ((event: ReactMouseEvent<HTMLElement>) => void) | undefined;
  readonly canClose: boolean;
  readonly onClose?: (() => void) | undefined;
}) {
  const gt = useGT();
  const countLabel = gt({
    context: "item count on a grouped review to-do row, e.g. 3 items",
  })`${plural(
    { count },
    {
      one: part`${{ count }} item`,
      other: part`${{ count }} items`,
    },
  )}`;
  const closeGroupLabel = gt({
    context: "button label, close every to-do in a review group",
  })`${plural(
    { count },
    {
      one: part`Close group “${{ title: todo.title }}” (${{ count }} item)`,
      other: part`Close group “${{ title: todo.title }}” (${{ count }} items)`,
    },
  )}`;
  const showUnder = under !== null && (expanded || depthClamped);

  return (
    <div
      data-review-group-level={level}
      data-indent-level={indentLevel}
      onContextMenu={onContextMenu}
      className={cn("group/todo relative", level === 3 ? "py-0.5" : "py-1")}
      style={{ paddingLeft: indentLevel * TODO_INDENT_PX }}
    >
      {Array.from({ length: indentLevel }, (_, guideIndex) => (
        <span
          key={guideIndex}
          aria-hidden
          className="pointer-events-none absolute inset-y-0 flex w-4 justify-center"
          style={{ left: guideIndex * TODO_INDENT_PX }}
        >
          <span className="h-full w-px bg-border/60" />
        </span>
      ))}
      <div
        className={cn(
          "flex items-start gap-1.5 transition-colors",
          level === 1 &&
            "rounded-xl border border-border/50 bg-foreground/[0.045] px-2 py-2 hover:bg-foreground/[0.07] dark:bg-white/[0.055] dark:hover:bg-white/[0.085]",
          level === 2 &&
            "rounded-lg border border-border/35 bg-foreground/[0.025] px-2 py-1.5 hover:bg-foreground/[0.05] dark:bg-white/[0.03] dark:hover:bg-white/[0.06]",
          level === 3 &&
            "rounded-lg bg-foreground/[0.015] px-1.5 py-1 hover:bg-foreground/[0.045] dark:bg-white/[0.02] dark:hover:bg-white/[0.05]",
        )}
      >
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          onKeyDown={onContextMenu === undefined ? undefined : openContextMenuFromKeyboard}
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-1.5 text-left"
        >
          <span className="flex h-4.5 shrink-0 items-center gap-1">
            <span className="flex w-4 justify-center">
              <ChevronRightIcon
                aria-hidden
                className={cn(
                  "size-3 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
                  expanded && "rotate-90",
                )}
              />
            </span>
            <span className="flex w-3.5 justify-center">
              <ListTreeIcon
                aria-hidden
                className={cn(
                  level === 3 ? "size-3" : "size-3.5",
                  "text-warning-foreground",
                  level === 2 && "opacity-85",
                  level === 3 && "opacity-75",
                )}
              />
            </span>
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className={cn("flex gap-1.5", expanded ? "items-start" : "items-center")}>
              <span
                className={cn(
                  "min-w-0 flex-1 font-medium",
                  level === 3 ? "text-2xs" : "text-xs",
                  !expanded && "truncate",
                  expanded && "wrap-anywhere",
                  level === 3 ? "text-foreground/90" : "text-foreground",
                )}
              >
                {todo.title}
              </span>
              <span
                className={cn(
                  "shrink-0 rounded px-1.5 py-0.5 text-3xs font-semibold tabular-nums",
                  level === 3
                    ? "bg-foreground/[0.06] text-muted-foreground dark:bg-white/[0.08]"
                    : "bg-warning/15 text-warning-foreground",
                )}
              >
                {countLabel}
              </span>
            </span>
            {expanded && todo.content !== null ? (
              <span className="text-2xs text-muted-foreground wrap-anywhere">{todo.content}</span>
            ) : null}
            {showUnder ? (
              <span className="inline-flex max-w-full min-w-0 items-center gap-0.5 text-3xs text-muted-foreground">
                <CornerDownRightIcon aria-hidden className="size-2.5 shrink-0 opacity-70" />
                <span className="truncate">{under}</span>
              </span>
            ) : null}
          </span>
        </button>

        {onContextMenu !== undefined && canOperateMenu ? (
          <button
            type="button"
            aria-label={
              hasMentionAction
                ? gt({ context: "button label, open to-do actions menu" })`More actions`
                : gt({ context: "verb, delete the to-do" })`Delete`
            }
            onClick={onContextMenu}
            className={cn(
              "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover/todo:opacity-100 focus-visible:opacity-100",
              hasMentionAction
                ? "hover:bg-foreground/10 hover:text-foreground"
                : "hover:bg-destructive/15 hover:text-destructive-foreground",
            )}
          >
            {hasMentionAction ? (
              <EllipsisIcon aria-hidden className="size-3" />
            ) : (
              <Trash2Icon aria-hidden className="size-3" />
            )}
          </button>
        ) : null}

        {onClose === undefined ? null : (
          <button
            type="button"
            aria-label={closeGroupLabel}
            disabled={!canClose}
            onClick={onClose}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border/70 bg-foreground/[0.06] px-2 py-0.5 text-3xs font-medium text-foreground transition-opacity hover:bg-foreground/[0.1] disabled:cursor-default disabled:opacity-45 dark:bg-white/[0.08] dark:hover:bg-white/[0.14]"
          >
            <CheckIcon aria-hidden className="size-2.5" />
            {gt({ context: "verb, close a reviewed to-do as done" })`Close`}
          </button>
        )}
      </div>
    </div>
  );
}

function TodoRow({
  todo,
  indentLevel,
  under,
  closedTime,
  collapsed,
  onToggle,
  canOperateMenu,
  hasMentionAction,
  onContextMenu,
  canClose,
  onClose,
}: {
  readonly todo: BotTodo;
  readonly indentLevel: number;
  readonly under: string | null;
  readonly closedTime: string | null;
  readonly collapsed: boolean | null;
  readonly onToggle: () => void;
  readonly canOperateMenu: boolean;
  readonly hasMentionAction: boolean;
  readonly onContextMenu?: ((event: ReactMouseEvent<HTMLElement>) => void) | undefined;
  readonly canClose: boolean;
  readonly onClose?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [textOpen, setTextOpen] = useState(false);
  const closed = isBotTodoClosed(todo.status);
  const autoClosedLabel = gt({
    context: "badge on a closed to-do automatically closed by the assistant",
  })`Auto-closed`;
  const summary = collapsed === true ? countBotTodoSummary(todo.children) : null;
  const due =
    todo.dueAt === null
      ? null
      : new Date(todo.dueAt).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        });
  const showContent = todo.content !== null && (!closed || textOpen);
  const showDue = due !== null && (!closed || textOpen);
  const showUnder = under !== null && (!closed || textOpen);
  const inlineSummary = closed && !textOpen && summary !== null;
  const showMetaRow = showUnder || showDue || (summary !== null && !inlineSummary);

  return (
    <div
      data-indent-level={indentLevel}
      onContextMenu={onContextMenu}
      className={cn(
        "group/todo relative flex items-start rounded-lg transition-colors hover:bg-foreground/[0.04] dark:hover:bg-white/[0.045]",
        closed ? "min-h-7 py-1" : "min-h-9 py-1.5",
      )}
      style={{ paddingLeft: indentLevel * TODO_INDENT_PX }}
    >
      {Array.from({ length: indentLevel }, (_, level) => (
        <span
          key={level}
          aria-hidden
          className="pointer-events-none absolute inset-y-0 flex w-4 justify-center"
          style={{ left: level * TODO_INDENT_PX }}
        >
          <span className="h-full w-px bg-border/60" />
        </span>
      ))}

      {collapsed === null ? (
        <span className="flex h-4.5 shrink-0 items-center gap-1 pr-1.5">
          <span className="w-4" aria-hidden />
          <span className="flex w-3.5 justify-center">
            <TodoStatusIcon status={todo.status} small={closed} />
          </span>
        </span>
      ) : (
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={
            collapsed ? gt`Expand ${{ name: todo.title }}` : gt`Collapse ${{ name: todo.title }}`
          }
          onClick={onToggle}
          className="flex h-4.5 shrink-0 cursor-pointer items-center gap-1 pr-1.5 transition-opacity hover:opacity-70"
        >
          <span className="flex w-4 justify-center">
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
                !collapsed && "rotate-90",
              )}
            />
          </span>
          <span className="flex w-3.5 justify-center">
            <TodoStatusIcon status={todo.status} small={closed} />
          </span>
        </button>
      )}

      <button
        type="button"
        aria-expanded={textOpen}
        onClick={() => setTextOpen(!textOpen)}
        onKeyDown={onContextMenu === undefined ? undefined : openContextMenuFromKeyboard}
        className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-left"
      >
        <span className={cn("flex gap-1.5", textOpen ? "items-start" : "items-center")}>
          <span
            className={cn(
              "min-w-0 flex-1",
              !textOpen && "truncate",
              textOpen && "wrap-anywhere",
              closed
                ? textOpen
                  ? "text-2xs text-foreground"
                  : "text-2xs text-muted-foreground"
                : "text-xs font-medium text-foreground",
              todo.status === "cancelled" && "line-through",
            )}
          >
            {todo.title}
          </span>
          {closed && todo.autoClosed ? (
            <span className="shrink-0 rounded bg-foreground/[0.07] px-1.5 py-0.5 text-3xs font-medium text-info-foreground dark:bg-white/[0.09]">
              {autoClosedLabel}
            </span>
          ) : null}
          {inlineSummary ? <TodoSummary counts={summary} /> : null}
          {closed && closedTime !== null ? (
            <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">
              {closedTime}
            </span>
          ) : null}
        </span>

        {closed && todo.autoCloseReason !== null ? (
          <span
            className={cn("text-3xs text-muted-foreground wrap-anywhere", !textOpen && "truncate")}
          >
            {todo.autoCloseReason}
          </span>
        ) : null}

        {showContent ? (
          <span
            className={cn(
              "text-2xs text-muted-foreground wrap-anywhere",
              !textOpen && "line-clamp-2",
            )}
          >
            {todo.content}
          </span>
        ) : null}

        {showMetaRow ? (
          <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-3xs text-muted-foreground">
            {showUnder ? (
              <span className="inline-flex max-w-full min-w-0 items-center gap-0.5">
                <CornerDownRightIcon aria-hidden className="size-2.5 shrink-0 opacity-70" />
                <span className="truncate">{under}</span>
              </span>
            ) : null}
            {showDue ? <span>{due}</span> : null}
            {summary !== null && !inlineSummary ? <TodoSummary counts={summary} /> : null}
          </span>
        ) : null}
      </button>

      {onContextMenu !== undefined && canOperateMenu ? (
        <button
          type="button"
          aria-label={
            hasMentionAction
              ? gt({ context: "button label, open to-do actions menu" })`More actions`
              : gt({ context: "verb, delete the to-do" })`Delete`
          }
          onClick={onContextMenu}
          className={cn(
            "ml-1 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover/todo:opacity-100 focus-visible:opacity-100",
            hasMentionAction
              ? "hover:bg-foreground/10 hover:text-foreground"
              : "hover:bg-destructive/15 hover:text-destructive-foreground",
          )}
        >
          {hasMentionAction ? (
            <EllipsisIcon aria-hidden className="size-3" />
          ) : (
            <Trash2Icon aria-hidden className="size-3" />
          )}
        </button>
      ) : null}

      {onClose === undefined ? null : (
        <button
          type="button"
          aria-label={gt`Close ${{ title: todo.title }}`}
          disabled={!canClose}
          onClick={onClose}
          className="ml-1.5 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border/70 bg-foreground/[0.06] px-2 py-0.5 text-3xs font-medium text-foreground transition-opacity hover:bg-foreground/[0.1] disabled:cursor-default disabled:opacity-45 dark:bg-white/[0.08] dark:hover:bg-white/[0.14]"
        >
          <CheckIcon aria-hidden className="size-2.5" />
          {gt({ context: "verb, close a reviewed to-do as done" })`Close`}
        </button>
      )}
    </div>
  );
}

function TodoSummary({ counts }: { readonly counts: BotTodoCounts }) {
  return (
    <span className="inline-flex items-center gap-2">
      {BOT_TODO_SUMMARY_ORDER.filter((status: KnownBotTodoStatus) => counts[status] > 0).map(
        (status) => (
          <span key={status} className="inline-flex items-center gap-0.5 text-3xs tabular-nums">
            <TodoStatusIcon status={status} small />
            <span>{counts[status]}</span>
          </span>
        ),
      )}
      {counts.unknown > 0 ? (
        <span className="inline-flex items-center gap-0.5 text-3xs tabular-nums">
          <TodoStatusIcon status="unknown" small />
          <span>{counts.unknown}</span>
        </span>
      ) : null}
    </span>
  );
}
