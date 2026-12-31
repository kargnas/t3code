import {
  BOT_TODO_UNDO_SECONDS,
  botTodoCloseErrorText,
  botTodoUndoSecondsLeft,
  canCloseBotTodo,
  isBotTodoClosed,
  type BotReviewNode,
  type BotReviewSection,
  type BotTodo,
  type BotTodoCloseFailure,
  type BotTodoHeldClose,
  type BotTodoTree,
} from "@t3tools/client-runtime/state/bot-work";

import { part, plural, useGT, useMessages } from "gt-react";
import {
  CheckCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CirclePauseIcon,
  CornerDownRightIcon,
  LayersIcon,
  MessageSquareIcon,
  Undo2Icon,
} from "lucide-react";
import {
  createContext,
  use,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { useClientSettings } from "../../hooks/useSettings";
import { tickTextContent } from "../../lib/tickTextContent";
import { cn } from "../../lib/utils";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { openBotTodoContextMenu } from "./BotTodoDelete";
import { ShowBotTodoMessageButton, type BotTodoMessageLinks } from "./BotTodoMessage";
import { BotTodoSwipeRow } from "./BotTodoSwipeRow";
import { BotTodoTimes } from "./BotTodoTimes";
import { RowsInTurn, skippedRowStyle } from "./RowsInTurn";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

/** The bot pane's sidebar, or the floating bot's smaller and translucent one. */
const LOOKS = {
  sidebar: {
    header: "-mx-1.5 border-b bg-background px-3",
    branches: "",
    title: "text-sm",
    small: "text-xs",
    tick: "size-5",
    button: "xs",
    box: "bg-card",
    // The elbow of a tree line meets the middle of the row's first line.
    elbow: "after:top-4 last:before:h-4",
  },
  floating: {
    // The panel is translucent, so an opaque band across it would stand out. This is a bar on it.
    header: "rounded-md border bg-popover px-2.5",
    // Narrower than that bar, so no box shows past its round corners while it is stuck.
    branches: "px-1",
    title: "text-xs",
    small: "text-2xs",
    tick: "size-4.5",
    button: "micro",
    box: "bg-foreground/[0.03] dark:bg-white/[0.04]",
    elbow: "after:top-3.75 last:before:h-3.75",
  },
} as const;

type TodoNode = Extract<BotReviewNode, { readonly kind: "todo" }>;
type HeldRow = Pick<BotTodoHeldClose, "rowKey" | "title" | "todoIds">;

export interface BotReviewTodosProps {
  readonly look: keyof typeof LOOKS;
  readonly botRef: ScopedThreadRef;
  /** The list as its file has it, which a delete from a row's menu needs. */
  readonly rawTodos: BotTodoTree | null;
  readonly section: BotReviewSection;
  readonly canClose: boolean;
  /** Whether the user may mention or delete to-dos. */
  readonly canOperate: boolean;
  readonly closeErrors: ReadonlyMap<string | null, BotTodoCloseFailure>;
  readonly onHold: (close: HeldRow) => void;
  readonly onUndo: (heldId: string) => void;
  readonly onToggle: (rowKey: string) => void;
  readonly onToggleCompleted: (todoId: string) => void;
  readonly onMention: (todo: BotTodo) => void;
  readonly messageLinks: BotTodoMessageLinks | null;
  readonly renderClosed: (todos: ReadonlyArray<BotTodo>) => ReactNode;
  readonly renderRuns?: ((todoId: string) => ReactNode) | undefined;
}

/** The button that stands in for the one just pressed: Undo for a close, and the close for an undo. */
interface ArrivingButton {
  readonly kind: "undo" | "close";
  readonly rowKey: string | null;
  readonly takesFocus: boolean;
}

interface ReviewContextValue extends BotReviewTodosProps {
  readonly hold: (close: HeldRow, fromKeyboard?: boolean) => void;
  readonly undo: (held: BotTodoHeldClose, fromKeyboard: boolean) => void;
  /** Brings an arriving button into view, and gives it the focus of a press from the keyboard. */
  readonly receive: (
    button: HTMLElement | null,
    kind: ArrivingButton["kind"],
    rowKey: string | null,
  ) => void;
}

const ReviewContext = createContext<ReviewContextValue | null>(null);

function useReview() {
  const props = use(ReviewContext);
  if (props === null) throw new Error("A review row is only drawn inside BotReviewTodos.");
  return { ...props, style: LOOKS[props.look] };
}

const ROW_REM = 5;
const countRows = (node: BotReviewNode): number =>
  node.kind === "todo" ? node.children.reduce((sum, child) => sum + countRows(child), 1) : 1;

/** A click without a pointer has detail 0. */
const isKeyboardClick = (event: ReactMouseEvent) => event.detail === 0;

/** Waiting for review: groups as boxes with a tree in them, then the to-dos in no group. */
export function BotReviewTodos(props: BotReviewTodosProps) {
  const gt = useGT();
  const { section, closeErrors } = props;
  const [expanded, setExpanded] = useState(true);
  const style = LOOKS[props.look];
  const count = section.closeIds.length;
  const singleCount = section.singles.reduce(
    (sum, node) => sum + (node.kind === "todo" ? node.closeIds.length : 0),
    0,
  );
  const error = closeErrors.get(null);
  // Per list: the bot pane and the floating bot can both show the same undo row.
  const arriving = useRef<ArrivingButton | null>(null);
  const context: ReviewContextValue = {
    ...props,
    hold: (close, fromKeyboard = false) => {
      arriving.current = { kind: "undo", rowKey: close.rowKey, takesFocus: fromKeyboard };
      props.onHold(close);
    },
    undo: (held, fromKeyboard) => {
      arriving.current = { kind: "close", rowKey: held.rowKey, takesFocus: fromKeyboard };
      props.onUndo(held.id);
    },
    receive: (button, kind, rowKey) => {
      const expected = arriving.current;
      if (button === null || expected?.kind !== kind || expected.rowKey !== rowKey) return;
      arriving.current = null;
      button.scrollIntoView({ block: "nearest" });
      if (expected.takesFocus) button.focus();
    },
  };
  return (
    <ReviewContext value={context}>
      <section data-slot="bot-review-todos" className="[&_button]:scroll-mt-12">
        <div
          className={cn(
            "sticky top-0 z-2 flex min-h-10 items-center gap-2 border-border py-1.5",
            style.header,
          )}
        >
          <button
            type="button"
            aria-expanded={expanded}
            className={cn(
              "-mx-1 flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
              style.title,
            )}
            onClick={() => setExpanded(!expanded)}
          >
            <span className="truncate font-semibold">
              {gt({
                context: "section title, finished to-dos waiting for the user to check and close",
              })`Waiting for review`}
            </span>
            <span className="shrink-0 tabular-nums">
              <ItemCount count={count} />
            </span>
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                !expanded && "-rotate-90",
              )}
            />
          </button>
          {count > 1 ? (
            <span className="ms-auto flex">
              <BulkClose rowKey={null} title={null} todoIds={section.closeIds} />
            </span>
          ) : null}
        </div>
        {error === undefined ? null : <BotTodoCloseError failure={error} />}
        {section.heldAbove.map((held) => (
          <div key={held.id} className="pt-2 last:pb-2">
            <UndoRow held={held} />
          </div>
        ))}
        {expanded ? (
          <>
            <ul className="m-0 flex list-none flex-col p-0">
              <RowsInTurn>
                {section.branches.map((node) => (
                  <li
                    key={node.key}
                    className={cn("py-1 first:pt-2", style.branches)}
                    style={skippedRowStyle(countRows(node) * ROW_REM)}
                  >
                    <ReviewNode node={node} boxed />
                  </li>
                ))}
              </RowsInTurn>
            </ul>
            {section.singles.length === 0 ? null : (
              <>
                {section.branches.length === 0 ? null : (
                  <div
                    className={cn(
                      "flex items-center gap-2 px-1 pt-3 pb-1 font-semibold after:h-px after:flex-1 after:bg-muted-foreground/50",
                      style.small,
                    )}
                  >
                    {gt({
                      context: "heading over the to-dos that belong to no group, with their count",
                    })`In no group: ${{ count: singleCount }}`}
                  </div>
                )}
                <ul className="m-0 list-none p-0">
                  <RowsInTurn>
                    {section.singles.map((node) => (
                      <li
                        key={node.key}
                        className="border-b border-border/60 px-1 last:border-b-0"
                        style={skippedRowStyle(countRows(node) * ROW_REM)}
                      >
                        <ReviewNode node={node} />
                      </li>
                    ))}
                  </RowsInTurn>
                </ul>
              </>
            )}
          </>
        ) : null}
      </section>
    </ReviewContext>
  );
}

function ItemCount({ count }: { readonly count: number }) {
  const gt = useGT();
  return gt({
    context: "item count on a grouped review to-do row, e.g. 3 items",
  })`${plural({ count }, { one: part`${{ count }} item`, other: part`${{ count }} items` })}`;
}

function useBulkCloseHint(count: number) {
  const gt = useGT();
  return gt`${plural(
    { count },
    {
      one: part`Closes ${{ count }} to-do. You can undo it for ${{ seconds: BOT_TODO_UNDO_SECONDS }} seconds.`,
      other: part`Closes ${{ count }} to-dos at once. You can undo it for ${{ seconds: BOT_TODO_UNDO_SECONDS }} seconds.`,
    },
  )}`;
}

/** Closes several to-dos at once and says how many. */
function BulkClose({ rowKey, title, todoIds }: HeldRow) {
  const gt = useGT();
  const { canClose, hold, receive, style } = useReview();
  const count = todoIds.length;
  return (
    <SharedTooltipTrigger
      label={useBulkCloseHint(count)}
      render={
        <Button
          ref={(button) => receive(button, "close", rowKey)}
          size={style.button}
          variant="outline"
          disabled={!canClose}
          aria-label={title === null ? undefined : gt`Close all ${{ count }} in “${{ title }}”`}
          onClick={(event) => hold({ rowKey, title, todoIds }, isKeyboardClick(event))}
        />
      }
    >
      <CheckCheckIcon aria-hidden />
      {gt({ context: "button, close every to-do of a group or section" })`Close all ${{ count }}`}
    </SharedTooltipTrigger>
  );
}

/** The round check before a title, which closes the row with every to-do under it. */
function CloseCheck({
  node: { key, todo, closeIds },
  className,
}: {
  readonly node: TodoNode;
  readonly className?: string;
}) {
  const gt = useGT();
  const { canClose, hold, receive, style } = useReview();
  const { title } = todo;
  const count = closeIds.length;
  const bulkHint = useBulkCloseHint(count);
  return (
    <SharedTooltipTrigger
      label={count > 1 ? bulkHint : gt({ context: "verb, close a reviewed to-do as done" })`Close`}
      render={
        <button
          ref={(button) => receive(button, "close", key)}
          type="button"
          disabled={!canClose || count === 0}
          aria-label={gt`Close ${{ title }}`}
          className={cn(
            "relative flex shrink-0 cursor-pointer items-center justify-center rounded-full border border-muted-foreground text-muted-foreground transition-colors hover:border-primary hover:bg-primary hover:text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-45 pointer-coarse:after:absolute pointer-coarse:after:-inset-3",
            style.tick,
            className,
          )}
          onClick={(event) =>
            hold({ rowKey: key, title, todoIds: closeIds }, isKeyboardClick(event))
          }
        />
      }
    >
      <CheckIcon aria-hidden className="size-3" />
    </SharedTooltipTrigger>
  );
}

function UndoRow({ held }: { readonly held: BotTodoHeldClose }) {
  const gt = useGT();
  const { receive, style, undo } = useReview();
  return (
    <div
      role="status"
      data-todo-swipe-off=""
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-lg border border-dashed border-success-foreground py-1 ps-2.5 pe-1.5",
        style.small,
      )}
    >
      <CheckCheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
      <span className="shrink-0 font-semibold tabular-nums">
        {gt({
          context: "in place of to-dos just closed, which can still be undone",
        })`Closed ${{ count: held.todoIds.length }}`}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{held.title}</span>
      <Button
        ref={(button) => receive(button, "undo", held.rowKey)}
        size={style.button}
        variant="outline"
        onClick={(event) => undo(held, isKeyboardClick(event))}
      >
        <Undo2Icon aria-hidden />
        {gt({ context: "button, bring back the to-dos just closed" })`Undo`}
        <span
          aria-hidden
          ref={tickTextContent((nowMs) => String(botTodoUndoSecondsLeft(held, nowMs)), true)}
          className="min-w-[2ch] text-end tabular-nums"
        />
      </Button>
    </div>
  );
}

/** Why the last close of a row or of the section failed. */
export function BotTodoCloseError({ failure }: { readonly failure: BotTodoCloseFailure }) {
  const m = useMessages();
  return (
    <p
      role="alert"
      className="flex items-start gap-1.5 px-2 py-1.5 text-xs text-destructive-foreground"
    >
      <CircleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 break-keep wrap-anywhere">{botTodoCloseErrorText(failure, m)}</span>
    </p>
  );
}

function ReviewNode({
  node,
  boxed = false,
}: {
  readonly node: BotReviewNode;
  readonly boxed?: boolean;
}) {
  const { canClose, closeErrors, style } = useReview();
  if (node.kind === "held") {
    return (
      <div className={boxed ? undefined : "py-1"}>
        <UndoRow held={node.held} />
      </div>
    );
  }
  if (node.kind === "completed") return <CompletedNode node={node} />;
  const { todo } = node;
  const children =
    node.children.length === 0 ? null : (
      <ul className={cn("m-0 list-none p-0", boxed ? "ms-3.5 me-1.5 pb-1.5" : "ms-2")}>
        {node.children.map((child) => (
          <li
            key={child.key}
            className={cn(
              "relative ps-5 before:absolute before:inset-y-0 before:start-0 before:border-s before:border-muted-foreground after:absolute after:start-0 after:w-3.5 after:border-t after:border-muted-foreground last:before:bottom-auto",
              style.elbow,
            )}
          >
            <ReviewNode node={child} />
          </li>
        ))}
      </ul>
    );
  const failure = closeErrors.get(node.key);
  const row = (
    <>
      {node.branch ? <BranchHeader node={node} boxed={boxed} /> : <LeafRow node={node} />}
      {failure === undefined ? null : <BotTodoCloseError failure={failure} />}
      {children}
    </>
  );
  return (
    <div
      data-review-box={boxed ? "" : undefined}
      className={cn(
        boxed && "rounded-lg border border-muted-foreground/60",
        boxed && (todo.contextOnly ? "border-dashed" : style.box),
      )}
    >
      {/* Always there, because the rows in it would lose their state when it came and went. */}
      <BotTodoSwipeRow
        todoId={canClose && canCloseBotTodo(todo) && node.closeIds.length > 0 ? todo.id : null}
      >
        {row}
      </BotTodoSwipeRow>
    </div>
  );
}

/** The menu a row opens on right-click and from the keyboard. */
function useRowMenu({ key, todo, closeIds }: TodoNode, onShowMessage?: () => void) {
  const { botRef, canClose, canOperate, hold, messageLinks, onMention, rawTodos } = useReview();
  return {
    onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      void openBotTodoContextMenu({
        botRef,
        todo,
        rawTodos,
        canDelete: canOperate,
        canMention: canOperate,
        onMention,
        messageLinks:
          messageLinks === null || todo.contextOnly
            ? null
            : {
                ...messageLinks,
                show: (target, opener) => {
                  onShowMessage?.();
                  messageLinks.show(target, opener);
                },
              },
        canClose: canClose && closeIds.length > 0,
        closeCount: closeIds.length,
        onClose: todo.contextOnly
          ? undefined
          : () => hold({ rowKey: key, title: todo.title, todoIds: closeIds }),
        position: { x: event.clientX, y: event.clientY },
        source: contextMenuSourceOf(event),
      });
    },
    onKeyDown: openContextMenuFromKeyboard,
  };
}

const TEXT_BUTTON_CLASS =
  "-mx-1 min-w-0 cursor-pointer rounded-md px-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

/** A group, or a parent whose own work goes on, over the rows under it. */
function BranchHeader({ node, boxed }: { readonly node: TodoNode; readonly boxed: boolean }) {
  const gt = useGT();
  const { messageLinks, onToggle, renderRuns, style } = useReview();
  const { todo, closeIds, expanded } = node;
  const menu = useRowMenu(node);
  const [textOpen, setTextOpen] = useState(false);
  // A record without a title has its text as the title, and nothing to open.
  const textIsTitle = todo.content === null;
  const count = closeIds.length;
  // Everything under the group is closed, and only the group itself still waits.
  const onlyGroupLeft = count === 1 && closeIds[0] === todo.id;
  return (
    <div
      className={cn(
        "grid grid-cols-[auto_auto_minmax(0,1fr)] items-start gap-y-1",
        boxed ? "p-2" : "py-1.5 pe-0.5",
      )}
      onContextMenu={menu.onContextMenu}
    >
      <button
        type="button"
        aria-expanded={expanded}
        className={cn(
          TEXT_BUTTON_CLASS,
          "col-span-full row-start-1 grid grid-cols-subgrid items-start font-semibold",
          style.title,
        )}
        onClick={() => onToggle(node.key)}
        onKeyDown={menu.onKeyDown}
      >
        <span className="flex h-[1lh] items-center pe-1.5">
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3 transition-transform motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
          />
        </span>
        <span
          className={cn(
            "col-start-3 break-keep wrap-anywhere",
            !(textOpen || (textIsTitle && expanded)) && "line-clamp-3",
          )}
        >
          {todo.title}
        </span>
      </button>
      {/* A button cannot hold another, so the check lies over the column the toggle leaves empty. */}
      {todo.contextOnly ? null : (
        <CloseCheck
          node={node}
          // Narrower for a finger than on other rows, so that one on the chevron only folds the group.
          className="col-start-2 row-start-1 me-2 pointer-coarse:after:-inset-x-1.5"
        />
      )}
      <div className="col-start-3 flex flex-col gap-1">
        {node.under === null ? null : <Under title={node.under} />}
        {todo.contextOnly || textIsTitle ? null : (
          <button
            type="button"
            aria-expanded={textOpen}
            className={cn(TEXT_BUTTON_CLASS, "text-muted-foreground", style.small)}
            onClick={() => setTextOpen(!textOpen)}
          >
            <span
              className={
                textOpen ? "block break-keep whitespace-pre-wrap wrap-anywhere" : "block truncate"
              }
            >
              {todo.content}
            </span>
          </button>
        )}
        {!todo.contextOnly && (textOpen || textIsTitle) ? (
          <>
            {todo.dueAt === null ? null : <DueTime dueAt={todo.dueAt} />}
            {renderRuns?.(todo.id)}
          </>
        ) : null}
        <BotTodoTimes todo={todo} className={style.small} />
        <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1">
          <span
            className={cn("flex min-w-0 items-center gap-1.5 text-muted-foreground", style.small)}
          >
            {todo.contextOnly ? (
              <ParentState todo={todo} />
            ) : messageLinks?.locatingId === todo.id ? (
              <Spinner size="xs" />
            ) : (
              <LayersIcon aria-hidden className="size-3" />
            )}
            <span className="tabular-nums">
              {count === 0 || onlyGroupLeft
                ? gt({ context: "state of a group whose to-dos were all just closed" })`All closed`
                : todo.contextOnly
                  ? gt`${plural(
                      { count },
                      {
                        one: part`${{ count }} part waits for review`,
                        other: part`${{ count }} parts wait for review`,
                      },
                    )}`
                  : gt({
                      context: "how many to-dos a group in Waiting for review holds",
                    })`Group of ${{ count }}`}
            </span>
          </span>
          {count > 1 ? (
            <span className="ms-auto flex">
              <BulkClose rowKey={node.key} title={todo.title} todoIds={closeIds} />
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** That the parent itself is not finished, so closing what is under it leaves it open. */
function ParentState({ todo }: { readonly todo: BotTodo }) {
  const gt = useGT();
  if (isBotTodoClosed(todo.status)) return null;
  return todo.status === "waiting" ? (
    <span className="flex shrink-0 items-center gap-1 font-semibold text-warning-foreground">
      <CirclePauseIcon aria-hidden className="size-3" />
      {gt({ context: "state of a to-do that waits on something else" })`Waiting`}
    </span>
  ) : (
    <span className="flex shrink-0 items-center gap-1 font-semibold text-info-foreground">
      <CircleDotIcon aria-hidden className="size-3" />
      {gt({ context: "state of a to-do whose work is not finished" })`In progress`}
    </span>
  );
}

function Under({ title }: { readonly title: string }) {
  const { style } = useReview();
  return (
    <span className={cn("flex min-w-0 items-center gap-1 text-muted-foreground", style.small)}>
      <CornerDownRightIcon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{title}</span>
    </span>
  );
}

function LeafRow({ node }: { readonly node: TodoNode }) {
  const gt = useGT();
  const { canClose, canOperate, hold, messageLinks, onMention, renderRuns, style } = useReview();
  const { todo, closeIds } = node;
  const [open, setOpen] = useState(false);
  // Open, the row shows on its button that the message is being looked for, or that there is none.
  const menu = useRowMenu(node, () => setOpen(true));
  const closeLabel = gt({ context: "verb, close a reviewed to-do as done" })`Close`;
  const close = (event: ReactMouseEvent) =>
    hold({ rowKey: node.key, title: todo.title, todoIds: closeIds }, isKeyboardClick(event));
  return (
    <div className="flex items-start gap-2 py-1.5" onContextMenu={menu.onContextMenu}>
      <CloseCheck node={node} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <button
          type="button"
          aria-expanded={open}
          className={cn(TEXT_BUTTON_CLASS, "group/text flex flex-col gap-0.5")}
          onClick={() => setOpen(!open)}
          onKeyDown={menu.onKeyDown}
        >
          <span
            className={cn(
              "max-w-full break-keep decoration-muted-foreground/50 underline-offset-3 wrap-anywhere group-hover/text:underline",
              style.title,
              open ? "whitespace-pre-wrap" : "line-clamp-3",
            )}
          >
            {todo.title}
          </span>
          {todo.content === null ? null : (
            <span
              className={cn(
                "max-w-full text-muted-foreground",
                style.small,
                open ? "break-keep whitespace-pre-wrap wrap-anywhere" : "truncate",
              )}
            >
              {todo.content}
            </span>
          )}
        </button>
        {node.under === null ? null : <Under title={node.under} />}
        <BotTodoTimes todo={todo} className={style.small} />
        {open ? (
          <>
            {todo.dueAt === null ? null : <DueTime dueAt={todo.dueAt} />}
            {renderRuns?.(todo.id)}
            <span className="flex flex-wrap items-center gap-1 pb-1">
              <Button size={style.button} variant="outline" disabled={!canClose} onClick={close}>
                <CheckIcon aria-hidden />
                {closeLabel}
              </Button>
              <Button
                size={style.button}
                variant="ghost"
                disabled={!canOperate}
                onClick={() => onMention(todo)}
              >
                <MessageSquareIcon aria-hidden />
                {gt({
                  context: "verb, mention a review to-do in the bot composer",
                })`Mention this`}
              </Button>
              {messageLinks === null ? null : (
                <ShowBotTodoMessageButton todo={todo} links={messageLinks} size={style.button} />
              )}
            </span>
          </>
        ) : null}
      </div>
    </div>
  );
}

function DueTime({ dueAt }: { readonly dueAt: string }) {
  const { style } = useReview();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <time dateTime={dueAt} className={cn("text-muted-foreground", style.small)}>
      {formatDateTimeTimestamp(dueAt, timestampFormat)}
    </time>
  );
}

/** The closed to-dos under a row, folded until asked for. */
function CompletedNode({
  node,
}: {
  readonly node: Extract<BotReviewNode, { readonly kind: "completed" }>;
}) {
  const gt = useGT();
  const { onToggleCompleted, renderClosed, style } = useReview();
  return (
    <>
      <button
        type="button"
        aria-expanded={node.expanded}
        className={cn(
          TEXT_BUTTON_CLASS,
          "flex h-8 items-center gap-1.5 text-muted-foreground hover:text-foreground",
          style.small,
        )}
        onClick={() => onToggleCompleted(node.parent.id)}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3 transition-transform motion-reduce:transition-none",
            node.expanded && "rotate-90",
          )}
        />
        <CircleCheckIcon aria-hidden className="size-3" />
        <span className="tabular-nums">
          {gt({
            context: "toggle label for folded completed sub-to-dos",
          })`${{ count: node.count }} completed`}
        </span>
      </button>
      {node.expanded ? renderClosed(node.closed) : null}
    </>
  );
}
