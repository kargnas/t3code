import {
  BOT_TODO_UNDO_SECONDS,
  botTodoCloseErrorText,
  botTodoUndoSecondsLeft,
  canCloseBotTodo,
  canDeleteBotTodo,
  isBotTodoClosed,
  type BotReviewNode,
  type BotTodo,
  type BotTodoCloseFailure,
  type BotTodoHeldClose,
} from "@t3tools/client-runtime/state/bot-work";

import { part, plural, useGT, useMessages } from "gt-react-native";
import { createContext, use, type ReactElement, type ReactNode, type RefObject } from "react";
import { Pressable, View, type ScrollViewInstance, type ViewInstance } from "react-native";
import Animated from "react-native-reanimated";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { ThreadSwipeable } from "../home/thread-swipe-actions";
import { useVisibleSecondClock } from "../threads/use-visible-second-clock";
import { BotTodoTimeLabelsRow, BotTodoTimes, useBotTodoTimeLabels } from "./BotTodoTimes";
import { botTodoRowDismissalKey } from "./botTodoClose";
import type { BotTodoMessageLinks } from "./BotTodoMessages";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAnimatedStyle, withTiming } from "react-native-reanimated";

/** Where a tree line runs, from the left edge of the rows it holds. */
const LINE_INSET = 9;
const BRANCH_INDENT = 24;
/** The height of a row's first line, which its tree line and its close circle meet the middle of. */
const FIRST_LINE = 26;
const ROW_TOP = 10;
const TICK_WIDTH = 34;
const LINE_STYLE = { width: 1.5 } as const;
/** What the header that sticks to the top covers of the list, with a gap under it. */
const STICKY_HEIGHT = 56;

type TodoNode = Extract<BotReviewNode, { readonly kind: "todo" }>;
type Close = Pick<BotTodoHeldClose, "rowKey" | "title" | "todoIds">;

export interface BotReviewActions {
  readonly environmentId: EnvironmentId;
  /** The list the rows are in. */
  readonly scrollRef: RefObject<ScrollViewInstance | null>;
  /** The rows' width on the page, for how far a full swipe goes. */
  readonly width: number;
  readonly surfaceClassName: string;
  readonly canClose: boolean;
  /** Whether the user may mention or delete to-dos. */
  readonly canOperate: boolean;
  readonly closeErrors: ReadonlyMap<string | null, BotTodoCloseFailure>;
  readonly onHold: (close: Close) => void;
  readonly onUndo: (heldId: string) => void;
  readonly onSwipeClose: (todo: BotTodo) => void;
  readonly onToggle: (rowKey: string) => void;
  /** The rows whose whole text shows, by key. */
  readonly openTexts: ReadonlySet<string>;
  readonly onToggleText: (rowKey: string) => void;
  readonly onToggleCompleted: (todoId: string) => void;
  readonly onMention: (todo: BotTodo) => void;
  readonly onDelete: (todo: BotTodo) => void;
  readonly messages: BotTodoMessageLinks | null;
  readonly renderClosed: (todos: ReadonlyArray<BotTodo>) => ReactNode;
}

const ReviewContext = createContext<BotReviewActions | null>(null);
export const BotReviewProvider = ReviewContext.Provider;

function useReview() {
  const actions = use(ReviewContext);
  if (actions === null) throw new Error("A review row is only drawn inside BotReviewProvider.");
  return {
    ...actions,
    onHold: (close: Close) => {
      expectUndo();
      actions.onHold(close);
    },
  };
}

let undoArrives = false;
const expectUndo = () => {
  undoArrives = true;
};

/** Brings the undo row of a close made here into view: the group it replaces can start above it. */
function receiveUndo(row: ViewInstance | null, list: ScrollViewInstance | null) {
  if (row === null || !undoArrives) return;
  undoArrives = false;
  const contentTop = list?.getInnerViewRef()?.getBoundingClientRect().top;
  if (list === null || contentTop === undefined) return;
  const y = row.getBoundingClientRect().top - contentTop - STICKY_HEIGHT;
  if (y < list.getBoundingClientRect().top - contentTop) {
    list.scrollTo({ y: Math.max(0, y), animated: false });
  }
}

/** Sticks to the top of the list, so closing everything stays in reach. */
export function BotReviewHeader(props: {
  readonly title: string;
  readonly todoIds: ReadonlyArray<string>;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const count = props.todoIds.length;
  return (
    <View
      accessibilityRole="header"
      className="min-h-14 flex-row items-center gap-2 border-b border-border"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: props.expanded }}
        onPress={props.onToggle}
        className="min-w-0 flex-1 flex-row items-center gap-2 self-stretch py-1.5 active:opacity-70"
      >
        <Text className="font-t3-semibold text-sm">{props.title}</Text>
        <Text className="text-sm tabular-nums">{count}</Text>
      </Pressable>
      {count > 1 ? <BulkClose rowKey={null} title={null} todoIds={props.todoIds} /> : null}
      <Pressable
        accessibilityElementsHidden
        importantForAccessibility="no"
        onPress={props.onToggle}
        className="w-8 items-end justify-center self-stretch active:opacity-60"
      >
        <Chevron expanded={props.expanded} />
      </Pressable>
    </View>
  );
}

export function BotReviewSinglesLabel(props: {
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.expanded }}
      onPress={props.onToggle}
      className="min-h-14 justify-end pb-1 active:opacity-70"
    >
      <View className="flex-row items-center gap-2">
        <Text className="font-t3-semibold text-xs tabular-nums">
          {gt({
            context: "heading over the to-dos that belong to no group, with their count",
          })`In no group: ${{ count: props.count }}`}
        </Text>
        <View className="h-px flex-1 bg-foreground-muted/60" />
        <Chevron expanded={props.expanded} />
      </View>
    </Pressable>
  );
}

export function BotReviewHint() {
  const gt = useGT();
  return (
    <Text className="py-3 text-xs text-foreground-muted">
      {gt`Swiping a row left closes it too. Hold a row for more.`}
    </Text>
  );
}

/** Closes several to-dos at once and says how many. */
function BulkClose({ rowKey, title, todoIds }: Close) {
  const gt = useGT();
  const { canClose, onHold } = useReview();
  const count = todoIds.length;
  const label = gt({
    context: "button, close every to-do of a group or section",
  })`Close all ${{ count }}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title === null ? label : gt`Close all ${{ count }} in “${{ title }}”`}
      accessibilityHint={gt`You can undo it for ${{ seconds: BOT_TODO_UNDO_SECONDS }} seconds.`}
      accessibilityState={{ disabled: !canClose }}
      disabled={!canClose}
      hitSlop={{ top: 7, bottom: 7, left: 8, right: 8 }}
      onPress={() => onHold({ rowKey, title, todoIds })}
      className={cn(
        "min-h-10 shrink-0 flex-row items-center gap-1.5 rounded-lg border border-foreground-muted/60 bg-sheet-solid px-3 active:opacity-70",
        !canClose && "opacity-50",
      )}
    >
      <SymbolView
        name="checkmark.rectangle.stack"
        size={15}
        tintColorClassName="accent-foreground"
      />
      <Text className="font-t3-semibold text-xs tabular-nums">{label}</Text>
    </Pressable>
  );
}

/** The round check before a title, which closes the row with every to-do under it. */
function CloseCheck({ node: { key, todo, branch, closeIds } }: { readonly node: TodoNode }) {
  const gt = useGT();
  const { canClose, onHold } = useReview();
  const { title } = todo;
  const disabled = !canClose || closeIds.length === 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Close ${{ title }}`}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => onHold({ rowKey: key, title, todoIds: closeIds })}
      className={cn("active:opacity-60", branch && "self-start", disabled && "opacity-50")}
      style={{ width: TICK_WIDTH, paddingVertical: ROW_TOP }}
    >
      <View
        className="items-center justify-center rounded-full border border-foreground-muted"
        style={{ width: FIRST_LINE, height: FIRST_LINE }}
      >
        <SymbolView name="checkmark" size={13} tintColorClassName="accent-foreground-muted" />
      </View>
    </Pressable>
  );
}

/** In place of what was just closed, while it can still be taken back. */
export function BotReviewUndoRow({ held }: { readonly held: BotTodoHeldClose }) {
  const gt = useGT();
  const { onUndo, scrollRef } = useReview();
  const secondsLeft = useVisibleSecondClock(true, (nowMs) => botTodoUndoSecondsLeft(held, nowMs));
  const closed = gt({
    context: "in place of to-dos just closed, which can still be undone",
  })`Closed ${{ count: held.todoIds.length }}`;
  const undo = gt({ context: "button, bring back the to-dos just closed" })`Undo`;
  return (
    <View
      ref={(row) => receiveUndo(row, scrollRef.current)}
      className="my-1 min-h-14 flex-row items-center gap-2 rounded-lg border border-dashed border-adaptive-emerald-600-400 py-1 pl-3 pr-1.5"
    >
      <SymbolView name="checkmark" size={14} tintColorClassName="accent-adaptive-emerald-600-400" />
      <View
        accessible
        accessibilityLiveRegion="polite"
        accessibilityLabel={held.title === null ? closed : `${closed}, ${held.title}`}
        className="min-w-0 flex-1 flex-row items-center gap-2"
      >
        <Text className="shrink-0 font-t3-semibold text-xs tabular-nums">{closed}</Text>
        <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
          {held.title}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={undo}
        onPress={() => onUndo(held.id)}
        className="min-h-10 shrink-0 flex-row items-center gap-1.5 rounded-lg border border-foreground-muted/60 px-3 active:opacity-70"
      >
        <SymbolView name="arrow.uturn.backward" size={13} tintColorClassName="accent-foreground" />
        <Text className="font-t3-semibold text-xs">{undo}</Text>
        <Text className="min-w-4 text-right font-t3-semibold text-xs tabular-nums">
          {secondsLeft}
        </Text>
      </Pressable>
    </View>
  );
}

/** Why the last close of a row or of the section failed. */
export function BotTodoCloseError({ failure }: { readonly failure: BotTodoCloseFailure }) {
  const m = useMessages();
  return <BotTodoRowProblem text={botTodoCloseErrorText(failure, m)} />;
}

export function BotTodoRowProblem({ text }: { readonly text: string }) {
  return (
    <View
      accessible
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      accessibilityLabel={text}
      className="flex-row items-start gap-2 pb-2.5 pl-1"
    >
      <SymbolView
        name="exclamationmark.circle"
        size={14}
        tintColorClassName="accent-danger-foreground"
      />
      <Text textRole="label" className="min-w-0 flex-1 text-danger-foreground">
        {text}
      </Text>
    </View>
  );
}

const noDelete = () => {};

/** A to-do waiting for review, which a full left swipe closes. */
export function SwipeToCloseTodo(props: {
  readonly environmentId: EnvironmentId;
  readonly todo: BotTodo;
  readonly width: number;
  readonly surfaceClassName: string;
  readonly onClose: (todo: BotTodo) => void;
  readonly children: ReactNode;
}) {
  const { todo, onClose } = props;
  const gt = useGT();
  return (
    <ThreadSwipeable
      threadKey={botTodoRowDismissalKey(props.environmentId, todo.id)}
      threadTitle={todo.title}
      backgroundColor="transparent"
      fullSwipeAction="primary"
      fullSwipeOnly
      fullSwipeWidth={props.width}
      listAnimatesLayout
      primaryAction={{
        accessibilityLabel: gt`Close ${{ title: todo.title }}`,
        icon: "checkmark",
        label: gt({ context: "verb, close a reviewed to-do as done" })`Close`,
        onPress: () => onClose(todo),
      }}
      secondaryAction={null}
      onDelete={noDelete}
    >
      {() => <View className={props.surfaceClassName}>{props.children}</View>}
    </ThreadSwipeable>
  );
}

/** One row of Waiting for review with the rows under it. A `boxed` one draws the box around them. */
export function BotReviewTodo({
  node,
  boxed = false,
}: {
  readonly node: BotReviewNode;
  readonly boxed?: boolean;
}) {
  const review = useReview();
  if (node.kind === "held") return <BotReviewUndoRow held={node.held} />;
  if (node.kind === "completed") return <CompletedRow node={node} />;
  const { todo } = node;
  const failure = review.closeErrors.get(node.key);
  const messageNotice = todo.contextOnly ? null : (review.messages?.noticeOf(todo) ?? null);
  const row = node.branch ? <BranchHeader node={node} /> : <LeafRow node={node} />;
  const swipeable = review.canClose && canCloseBotTodo(todo) && node.closeIds.length > 0;
  return (
    <View
      className={cn(
        boxed && "my-1.5 overflow-hidden rounded-xl border border-foreground-muted/60 px-2 pb-1",
        boxed && todo.contextOnly && "border-dashed",
      )}
    >
      {swipeable ? (
        <SwipeToCloseTodo
          environmentId={review.environmentId}
          todo={todo}
          width={review.width}
          surfaceClassName={review.surfaceClassName}
          onClose={review.onSwipeClose}
        >
          {row}
        </SwipeToCloseTodo>
      ) : (
        row
      )}
      {failure === undefined ? null : <BotTodoCloseError failure={failure} />}
      {messageNotice === null ? null : <BotTodoRowProblem text={messageNotice} />}
      {node.children.map((child, index) => (
        <View key={child.key} style={{ paddingLeft: BRANCH_INDENT }}>
          <View
            className="absolute bg-foreground-muted"
            style={[
              LINE_STYLE,
              { left: LINE_INSET, top: 0 },
              index === node.children.length - 1
                ? { height: ROW_TOP + FIRST_LINE / 2 }
                : { bottom: 0 },
            ]}
          />
          <View
            className="absolute bg-foreground-muted"
            style={{
              left: LINE_INSET,
              top: ROW_TOP + FIRST_LINE / 2 - LINE_STYLE.width / 2,
              width: BRANCH_INDENT - LINE_INSET - 3,
              height: LINE_STYLE.width,
            }}
          />
          <BotReviewTodo node={child} />
        </View>
      ))}
    </View>
  );
}

function Chevron({ expanded }: { readonly expanded: boolean }) {
  const style = useAnimatedStyle(() => ({
    transform: [
      { rotate: withTiming(expanded ? "90deg" : "0deg", { duration: MOBILE_MOTION.enter }) },
    ],
  }));
  return (
    <Animated.View style={style}>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground" />
    </Animated.View>
  );
}

/** What a row's long-press menu and its screen reader actions offer. */
function useRowActions(node: TodoNode) {
  const gt = useGT();
  const { canClose, canOperate, messages, onDelete, onHold, onMention, openTexts, onToggleText } =
    useReview();
  const { todo, closeIds } = node;
  const count = closeIds.length;
  const actions = [
    {
      id: "mention",
      title: gt({
        context: "verb, mention a review to-do in the bot composer",
      })`Mention this`,
      image: "bubble.left",
      enabled: canOperate,
      run: () => onMention(todo),
    },
    ...(messages === null || todo.contextOnly
      ? []
      : [
          {
            id: "message",
            title: messages.label,
            image: "text.bubble",
            enabled: true,
            run: () => {
              // The button that shows the search is under the open text. A group has no such button.
              if (!node.branch && !openTexts.has(node.key)) onToggleText(node.key);
              messages.show(todo);
            },
          },
        ]),
    ...(todo.contextOnly
      ? []
      : [
          {
            id: "close",
            title:
              count > 1
                ? gt({
                    context: "button, close every to-do of a group or section",
                  })`Close all ${{ count }}`
                : gt({ context: "verb, close a reviewed to-do as done" })`Close`,
            image: "checkmark",
            enabled: canClose && count > 0,
            run: () => onHold({ rowKey: node.key, title: todo.title, todoIds: closeIds }),
          },
        ]),
    ...(canDeleteBotTodo(todo)
      ? [
          {
            id: "delete",
            title: gt({ context: "verb, delete the to-do" })`Delete`,
            image: "trash",
            enabled: canOperate,
            run: () => onDelete(todo),
          },
        ]
      : []),
  ];
  const run = (id: string) => {
    const action = actions.find((entry) => entry.id === id);
    if (action?.enabled) action.run();
  };
  return {
    accessibility: {
      accessibilityActions: actions
        .filter((action) => action.enabled)
        .map((action) => ({ name: action.id, label: action.title })),
      onAccessibilityAction: ({ nativeEvent }: { nativeEvent: { actionName: string } }) =>
        run(nativeEvent.actionName),
    },
    menu: (trigger: ReactElement) => (
      <Menu
        shouldOpenOnLongPress
        actions={actions.map((action) => ({
          id: action.id,
          title: action.title,
          image: action.image,
          attributes: { disabled: !action.enabled, destructive: action.id === "delete" },
        }))}
        onPressAction={({ nativeEvent }) => run(nativeEvent.event)}
      >
        {trigger}
      </Menu>
    ),
  };
}

/** A group, or a parent whose own work goes on, over the rows under it. */
function BranchHeader({ node }: { readonly node: TodoNode }) {
  const gt = useGT();
  const { messages, onToggle, openTexts, onToggleText } = useReview();
  const { todo, closeIds, expanded } = node;
  const { accessibility, menu } = useRowActions(node);
  const textOpen = openTexts.has(node.key);
  // A record without a title has its text as the title, and nothing to open.
  const textIsTitle = todo.content === null;
  const count = closeIds.length;
  const contextOnly = todo.contextOnly === true;
  const locating = !contextOnly && messages?.locatingId === todo.id;
  // Everything under the group is closed, and only the group itself still waits.
  const onlyGroupLeft = count === 1 && closeIds[0] === todo.id;
  const showsBulk = count > 1;
  const toggle = () => onToggle(node.key);
  const title = (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded, busy: locating }}
      accessibilityLabel={todo.title}
      {...accessibility}
      onPress={toggle}
      className="active:opacity-60"
      style={{ paddingTop: ROW_TOP + 3, paddingBottom: 6 }}
    >
      <Text
        numberOfLines={textOpen || (textIsTitle && expanded) ? undefined : 3}
        className="font-t3-semibold text-sm"
      >
        {todo.title}
      </Text>
    </Pressable>
  );
  return (
    <View className="flex-row">
      <Pressable
        accessibilityElementsHidden
        importantForAccessibility="no"
        onPress={toggle}
        className="active:opacity-60"
        style={{ width: BRANCH_INDENT, paddingTop: ROW_TOP }}
      >
        <View className="w-5 items-center justify-center" style={{ height: FIRST_LINE }}>
          <Chevron expanded={expanded} />
        </View>
      </Pressable>
      {contextOnly ? null : <CloseCheck node={node} />}
      <View className="min-w-0 flex-1">
        {menu(title)}
        {node.under === null ? null : <Under title={node.under} />}
        {contextOnly || textIsTitle ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: textOpen }}
            // The row below lets touches through, so its count opens the text too.
            hitSlop={{ top: 4, bottom: 32 }}
            onPress={() => onToggleText(node.key)}
            className="active:opacity-70"
          >
            <Text
              numberOfLines={textOpen ? undefined : 1}
              className="text-xs text-foreground-muted"
            >
              {todo.content}
            </Text>
          </Pressable>
        )}
        {!contextOnly && (textOpen || textIsTitle) ? <DueTime dueAt={todo.dueAt} /> : null}
        <View
          pointerEvents="box-none"
          className={cn(
            "flex-row content-center items-center gap-1.5 py-1",
            !contextOnly && "flex-wrap",
            showsBulk ? "min-h-14" : "min-h-8",
          )}
        >
          <View
            pointerEvents="none"
            className={cn("flex-row items-center gap-1.5", contextOnly && "min-w-0 flex-1")}
          >
            {contextOnly ? (
              <ParentState todo={todo} />
            ) : locating ? (
              <AppActivityIndicator size={13} />
            ) : (
              <SymbolView
                name="list.bullet.indent"
                size={13}
                tintColorClassName="accent-icon-muted"
              />
            )}
            <Text numberOfLines={1} className="shrink text-xs tabular-nums text-foreground-muted">
              {count === 0 || onlyGroupLeft
                ? gt({ context: "state of a group whose to-dos were all just closed" })`All closed`
                : contextOnly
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
            </Text>
          </View>
          {showsBulk ? (
            <View className="ml-auto">
              <BulkClose rowKey={node.key} title={todo.title} todoIds={closeIds} />
            </View>
          ) : null}
        </View>
        {/* Under the count, which the text button above reaches with its hit slop. */}
        <BotTodoTimes todo={todo} />
      </View>
    </View>
  );
}

/** That the parent itself is not finished, so closing what is under it leaves it open. */
function ParentState({ todo }: { readonly todo: BotTodo }) {
  const gt = useGT();
  if (isBotTodoClosed(todo.status)) return null;
  const waiting = todo.status === "waiting";
  const [icon, tint]: readonly [AppSymbolName, string] = waiting
    ? ["clock", "accent-adaptive-amber-700-300"]
    : ["circle.inset.filled", "accent-adaptive-sky-600-400"];
  return (
    <>
      <SymbolView name={icon} size={13} tintColorClassName={tint} />
      <Text
        className={cn(
          "shrink-0 font-t3-semibold text-xs",
          waiting ? "text-adaptive-amber-700-300" : "text-adaptive-sky-600-400",
        )}
      >
        {waiting
          ? gt({ context: "state of a to-do that waits on something else" })`Waiting`
          : gt({ context: "state of a to-do whose work is not finished" })`In progress`}
      </Text>
    </>
  );
}

function Under({ title }: { readonly title: string }) {
  return (
    <View className="min-w-0 max-w-full flex-row items-center gap-1">
      <SymbolView name="arrow.turn.down.right" size={12} tintColorClassName="accent-icon-subtle" />
      <Text textRole="label" numberOfLines={1} className="shrink text-foreground-muted">
        {title}
      </Text>
    </View>
  );
}

function LeafRow({ node }: { readonly node: TodoNode }) {
  const gt = useGT();
  const { canClose, canOperate, messages, openTexts, onHold, onMention, onToggleText } =
    useReview();
  const { todo, closeIds } = node;
  const { accessibility, menu } = useRowActions(node);
  const open = openTexts.has(node.key);
  const times = useBotTodoTimeLabels(todo);
  const close = () => onHold({ rowKey: node.key, title: todo.title, todoIds: closeIds });
  return (
    <View className="flex-row">
      {/* The whole left edge of the row closes it: a touch outside a parent never arrives on Android. */}
      <CloseCheck node={node} />
      <View className="min-w-0 flex-1">
        {menu(
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={[
              todo.title,
              todo.content,
              times?.added ?? null,
              times?.worked ?? null,
            ]
              .filter((text) => text !== null)
              .join(", ")}
            {...accessibility}
            onPress={() => onToggleText(node.key)}
            className="min-h-14 gap-0.5 active:opacity-70"
            style={{ paddingTop: ROW_TOP + 3, paddingBottom: ROW_TOP }}
          >
            <Text numberOfLines={open ? undefined : 3} className="text-sm">
              {todo.title}
            </Text>
            {todo.content === null ? null : (
              <Text numberOfLines={open ? undefined : 1} className="text-xs text-foreground-muted">
                {todo.content}
              </Text>
            )}
            <BotTodoTimeLabelsRow labels={times} />
          </Pressable>,
        )}
        {node.under === null ? null : <Under title={node.under} />}
        {open ? (
          <View className="gap-1 pb-2">
            <DueTime dueAt={todo.dueAt} />
            <View className="flex-row flex-wrap gap-2">
              <DetailButton
                icon="checkmark"
                label={gt({ context: "verb, close a reviewed to-do as done" })`Close`}
                disabled={!canClose}
                onPress={close}
              />
              <DetailButton
                icon="bubble.left"
                label={gt({
                  context: "verb, mention a review to-do in the bot composer",
                })`Mention this`}
                disabled={!canOperate}
                onPress={() => onMention(todo)}
              />
              {messages === null ? null : <ShowTodoMessageButton todo={todo} messages={messages} />}
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );
}

function DueTime({ dueAt }: { readonly dueAt: string | null }) {
  if (dueAt === null) return null;
  return (
    <Text textRole="label" className="text-foreground-muted">
      {new Date(dueAt).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })}
    </Text>
  );
}

export function ShowTodoMessageButton(props: {
  readonly todo: BotTodo;
  readonly messages: BotTodoMessageLinks;
}) {
  const { todo, messages } = props;
  return (
    <DetailButton
      icon="text.bubble"
      label={messages.label}
      disabled={false}
      busy={messages.locatingId === todo.id}
      onPress={() => messages.show(todo)}
    />
  );
}

function DetailButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly disabled: boolean;
  readonly busy?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled, busy: props.busy === true }}
      disabled={props.disabled}
      hitSlop={{ top: 4, bottom: 4 }}
      onPress={props.onPress}
      className={cn(
        "min-h-10 flex-row items-center gap-1.5 rounded-lg border border-foreground-muted/60 px-3 active:opacity-70",
        props.disabled && "opacity-50",
      )}
    >
      {props.busy ? (
        <AppActivityIndicator accessible={false} size={13} />
      ) : (
        <SymbolView name={props.icon} size={13} tintColorClassName="accent-foreground" />
      )}
      <Text className="font-t3-medium text-xs">{props.label}</Text>
    </Pressable>
  );
}

/** The closed to-dos under a row, folded until asked for. */
function CompletedRow({
  node,
}: {
  readonly node: Extract<BotReviewNode, { readonly kind: "completed" }>;
}) {
  const gt = useGT();
  const { onToggleCompleted, renderClosed } = useReview();
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: node.expanded }}
        onPress={() => onToggleCompleted(node.parent.id)}
        className="min-h-14 flex-row items-center gap-1.5 active:opacity-60"
      >
        <View className="w-5 items-center">
          <Chevron expanded={node.expanded} />
        </View>
        <SymbolView
          name="checkmark.circle.fill"
          size={14}
          tintColorClassName="accent-adaptive-emerald-600-400"
        />
        <Text className="font-t3-medium text-xs tabular-nums text-foreground-muted">
          {gt({
            context: "toggle label for folded completed sub-to-dos",
          })`${{ count: node.count }} completed`}
        </Text>
      </Pressable>
      {node.expanded ? renderClosed(node.closed) : null}
    </>
  );
}
