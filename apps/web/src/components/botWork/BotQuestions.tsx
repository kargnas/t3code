import { RegistryContext, useAtomSet, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { orderBotQuestionsForTimeline } from "@t3tools/client-runtime/state/bot-agents";
import {
  BOT_QUESTIONS_FILE,
  botAnswersAwaitRecord,
  botListRevision,
  botQuestionAnswer,
  botQuestionAnswers,
  botQuestionAnswersSendingAtom,
  botQuestionDraftsAtom,
  botQuestionGroupsOf,
  botQuestionIgnoreErrorText,
  botQuestionKey,
  botQuestionOutcome,
  botQuestionOutcomeText,
  botQuestionRows,
  botQuestionsByMessage,
  botQuestionsWaiting,
  botSentQuestionDraftsAtom,
  botTodoFileRevisionAtom,
  droppedBotAnswerKeys,
  findBotQuestionMessage,
  sendBotQuestionAnswers,
  withBotQuestionDraft,
  withoutBotAnswersSent,
  type BotAnswerBatch,
  type BotQuestion,
  type BotQuestionDraft,
  type BotQuestionDrafts,
  type BotQuestionOutcome,
} from "@t3tools/client-runtime/state/bot-work";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { splitTextLinks } from "@t3tools/shared/textLinks";

import { part, plural, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CirclePauseIcon,
  CircleXIcon,
  EyeOffIcon,
  MessageSquareTextIcon,
  SendIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import {
  memo,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type FocusEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";

import { jumpToBotMessage } from "../../botMessageJump";
import { useStableCallback } from "../../hooks/useStableCallback";
import { ignoreStrayPresses } from "../../lib/strayPresses";
import { cn, newMessageId } from "../../lib/utils";
import { ensureLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { botQuestionIgnore, botWorkspaceRootAtom } from "../../state/bot";
import {
  useQuietThreadShell,
  useThreadHistory,
  useThreadItemCount,
  useTimelineVisibleTurnItemsValue,
} from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import ChatMarkdown from "../ChatMarkdown";
import { RelativeTimeLabel } from "../sidebar/SidebarThreadRow";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Radio, RadioGroup } from "../ui/radio-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { BotQuestionPlaceContext, BotQuestionsUnderRowContext } from "./BotQuestionsUnderRow";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

const NO_BOT_WORKSPACE_ROOT = Atom.make<string | null>(null);
const NO_BOT_FILE_REVISION = Atom.make(0);
const NO_BOT_QUESTIONS_CHANGE = Atom.make<number | null>(null);
const NO_BOT_QUESTION_DRAFTS = Atom.make<BotQuestionDrafts>(new Map());
const NO_QUESTIONS: ReadonlyArray<BotQuestion> = [];

/** The bot writes its folder's files in its runs, so they are read again when one of them ends. */
export function useBotFileRevision(botShell: EnvironmentThreadShell | null) {
  // A run that starts has no end yet, and keeps the last one. Reset when switching machines.
  const environmentId = botShell?.environmentId ?? null;
  const runEndedAt = botShell?.latestRun?.completedAt ?? null;
  const [revisionState, setRevisionState] = useState<{
    readonly environmentId: EnvironmentId | null;
    readonly revision: string | null;
  }>({ environmentId, revision: runEndedAt });
  if (revisionState.environmentId !== environmentId) {
    setRevisionState({ environmentId, revision: runEndedAt });
  } else if (runEndedAt !== null && runEndedAt !== revisionState.revision) {
    setRevisionState({ environmentId, revision: runEndedAt });
  }
  return revisionState.environmentId === environmentId ? revisionState.revision : runEndedAt;
}

/** A file in the bot folder of `environmentId`; nothing is read without one. */
export function useBotFolderFile(
  environmentId: EnvironmentId | null,
  relativePath: string,
  revision: string | null,
) {
  const workspaceRoot = useAtomValue(
    environmentId === null ? NO_BOT_WORKSPACE_ROOT : botWorkspaceRootAtom(environmentId),
  );
  const localRevision = useAtomValue(
    environmentId === null ? NO_BOT_FILE_REVISION : botTodoFileRevisionAtom(environmentId),
  );
  const effectiveRevision =
    localRevision === 0 ? revision : `${revision ?? ""}:local:${localRevision}`;
  return useEnvironmentQuery(
    environmentId === null || workspaceRoot === null
      ? null
      : revisionedQuery(
          projectEnvironment.readFile({
            environmentId,
            input: { cwd: workspaceRoot, relativePath, allowMissing: true },
          }),
          effectiveRevision,
        ),
  );
}

/** The bot's question list. A null `botRef` reads nothing. */
function useBotQuestionGroups(botRef: ScopedThreadRef | null) {
  const environmentId = botRef?.environmentId ?? null;
  const runEndedAt = useBotFileRevision(useQuietThreadShell(botRef));
  const sentDrafts = useAtomValue(
    environmentId === null ? NO_BOT_QUESTION_DRAFTS : botSentQuestionDraftsAtom(environmentId),
  );
  const [awaitsRecord, setAwaitsRecord] = useState(false);
  const steps = useThreadItemCount(awaitsRecord ? botRef : null);
  const changed = useAtomValue(
    environmentId === null ? NO_BOT_QUESTIONS_CHANGE : botQuestionIgnore.changedAtom(environmentId),
  );
  const file = useBotFolderFile(
    environmentId,
    BOT_QUESTIONS_FILE,
    botListRevision(runEndedAt, steps, changed),
  );
  const groups = file.data === null ? null : botQuestionGroupsOf(file.data);
  const awaits = botAnswersAwaitRecord(groups, sentDrafts);
  if (awaits !== awaitsRecord) setAwaitsRecord(awaits);
  return { file, groups, sentDrafts };
}

export function useBotQuestions(botRef: ScopedThreadRef) {
  const { file, groups, sentDrafts } = useBotQuestionGroups(botRef);
  return { file, groups, waiting: botQuestionsWaiting(groups, sentDrafts) };
}

/**
 * The bot's questions, open and closed, by the turn item of the message each one shows under, and
 * every one the bot still waits on.
 */
export function useBotQuestionsByMessage(botRef: ScopedThreadRef | null) {
  const { groups, sentDrafts } = useBotQuestionGroups(botRef);
  const history = useThreadHistory(botRef);
  const setDrafts = useAtomSet(
    botRef === null ? NO_BOT_QUESTION_DRAFTS : botQuestionDraftsAtom(botRef.environmentId),
  );
  const dropped = useTimelineVisibleTurnItemsValue(botRef, (rows) =>
    droppedBotAnswerKeys(sentDrafts, rows).join("\n"),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop makes the server cancel an answer the bot had not read; the drafts every view shares follow the thread.
  useEffect(() => {
    if (dropped !== "") {
      setDrafts((current) => withoutBotAnswersSent(current, dropped.split("\n")));
    }
  }, [dropped, setDrafts]);
  const questions = groups === null ? NO_QUESTIONS : orderBotQuestionsForTimeline(groups);
  // Held while every question stays where it is: each step of the bot's work replaces the rows.
  const byMessage = useTimelineVisibleTurnItemsValue(botRef, (rows) =>
    Object.fromEntries(botQuestionsByMessage({ questions, rows, history })),
  );
  return { byMessage, pending: groups?.pending ?? NO_QUESTIONS };
}

/**
 * The owner's answers to the bot's open questions. Every view of them shares the picks, the
 * answers sent and a send in flight, so an answer reaches the bot once, whichever view sent it.
 */
export function useBotQuestionAnswers(input: {
  readonly botRef: ScopedThreadRef;
  readonly botShell: EnvironmentThreadShell | null;
  /** Every question the bot still waits on, so picks of questions shown elsewhere stay. */
  readonly pending: ReadonlyArray<BotQuestion>;
  /** The questions this view shows and sends, when it shows only some of `pending`. */
  readonly shown?: ReadonlyArray<BotQuestion>;
}) {
  const { botShell, pending } = input;
  const shown = input.shown ?? pending;
  const { environmentId } = input.botRef;
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canIgnore = useAtomValue(botQuestionIgnore.canIgnoreAtom(environmentId));
  const sentDrafts = useAtomValue(botSentQuestionDraftsAtom(environmentId));
  const registry = useContext(RegistryContext);
  const setDrafts = useAtomSet(botQuestionDraftsAtom(environmentId));
  const sending = useAtomValue(botQuestionAnswersSendingAtom(environmentId));
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [failure, setFailure] = useState<string | null>(null);
  const [openedAs, setOpenedAs] = useState<ReadonlyMap<string, OutcomeKind | null>>(new Map());
  const { open, sent } = botQuestionRows(shown, sentDrafts);

  const unlock = (keys: ReadonlyArray<string>) =>
    setDrafts((current) => withoutBotAnswersSent(current, keys));
  const send = async (batch: BotAnswerBatch) => {
    if (!canOperate || botShell === null || sending) return;
    setFailure(null);
    const result = await sendBotQuestionAnswers({
      registry,
      shell: botShell,
      pending,
      messageId: newMessageId(),
      batch,
      startTurn,
    });
    if (result === null || result._tag === "Success") return;
    if (!isAtomCommandInterrupted(result)) {
      setFailure(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Could not send the answers.`,
      );
    }
  };

  return {
    environmentId,
    open,
    sent,
    sending,
    failure,
    openedAs,
    setOpenedAs: (question: BotQuestion, kind: OutcomeKind | null) =>
      setOpenedAs((current) => new Map(current).set(botQuestionKey(question), kind)),
    /** For every question's controls: a send in flight anywhere holds them all. */
    disabled: !canOperate || botShell === null || sending,
    editDraft: (question: BotQuestion, change: BotQuestionDraft) =>
      setDrafts((current) => withBotQuestionDraft(current, pending, question, change)),
    unlock,
    send: () => send(botQuestionAnswers(open, registry.get(botQuestionDraftsAtom(environmentId)))),
    decline: (question: BotQuestion) => send([{ question, declined: true }]),
    canIgnore,
    ignore: async (question: BotQuestion) => {
      const confirmed = await ensureLocalApi().dialogs.confirm(
        [
          gt`Ignore question #${{ id: botQuestionKey(question) }}?`,
          gt`It leaves the question list without an answer, and the bot gets no message. Nothing is approved or declined.`,
        ].join("\n"),
      );
      if (confirmed) await botQuestionIgnore.ignore(registry, environmentId, question);
    },
  };
}

type BotQuestionAnswers = ReturnType<typeof useBotQuestionAnswers>;
type OutcomeKind = BotQuestionOutcome["kind"];

interface QuestionMessageLink {
  readonly locating: boolean;
  readonly onShowMessage: () => void;
}

/** Links each question to the message it came from, which the bot's conversation scrolls to. */
export function useBotQuestionMessageLinks(botRef: ScopedThreadRef, beforeJump?: () => void) {
  const gt = useGT();
  const [locating, setLocating] = useState<string | null>(null);
  const showMessage = async (question: BotQuestion) => {
    const key = botQuestionKey(question);
    setLocating(key);
    const item = await findBotQuestionMessage({
      registry: appAtomRegistry,
      details: environmentThreadDetails,
      loadEarlier: threadEnvironment.loadEarlierHistory,
      thread: botRef,
      question,
    });
    setLocating((current) => (current === key ? null : current));
    if (item === null) {
      toastManager.add({
        type: "warning",
        title: gt`Could not find the message for this question`,
      });
      return;
    }
    beforeJump?.();
    jumpToBotMessage(botRef, item);
  };
  return (question: BotQuestion): QuestionMessageLink => ({
    locating: locating === botQuestionKey(question),
    onShowMessage: () => void showMessage(question),
  });
}

/**
 * The bot's questions under the message that asked them, answered there: the Questions tab's rows
 * over the same picks and sent answers. A card sends only its own questions, and a closed one stays,
 * folded, for as long as the bot's list keeps it.
 */
function QuestionCard({
  botRef,
  questions,
  pending,
  surface,
}: {
  readonly botRef: ScopedThreadRef;
  readonly questions: ReadonlyArray<BotQuestion>;
  /** Every question the bot still waits on, with those of the other cards. */
  readonly pending: ReadonlyArray<BotQuestion>;
  /** Under a timeline row, as a bubble of the messages-only view, or on the floating bot's glass. */
  readonly surface: "timeline" | "pane" | "floating";
}) {
  const botShell = useQuietThreadShell(botRef);
  const answers = useBotQuestionAnswers({ botRef, botShell, pending, shown: questions });
  const compact = surface === "floating";
  const content = (
    <>
      <ul className="m-0 flex list-none flex-col divide-y divide-border/60 p-0">
        {questions.map((question) => (
          <BotQuestionRow
            key={botQuestionKey(question)}
            botRef={botRef}
            question={question}
            compact={compact}
            answers={answers}
          />
        ))}
      </ul>
      {answers.open.length === 0 ? null : (
        <div className="flex items-center gap-2 border-t border-border/60 px-2 pt-1">
          <span role="alert" className="min-w-0 flex-1 text-2xs text-destructive-foreground">
            {answers.failure}
          </span>
          <SendAnswersButton answers={answers} size={compact ? "xs" : "sm"} />
        </div>
      )}
    </>
  );
  if (surface === "timeline") {
    return (
      <div className="mb-4 flex min-w-0 flex-col rounded-xl border border-border/60 bg-card p-1">
        {content}
      </div>
    );
  }
  return (
    <div
      data-floating-glass-rect="bubble"
      data-floating-glass-radius="16"
      className="floating-bot-glass-island flex w-full max-w-[min(94%,calc(100%-1.5rem))] min-w-0 flex-col self-start rounded-2xl p-1"
    >
      {content}
    </div>
  );
}

/** Every new row of the conversation finds the cards their questions again, nearly always the same. */
export const BotQuestionCard = memo(
  QuestionCard,
  (previous, next) =>
    previous.botRef === next.botRef &&
    previous.pending === next.pending &&
    previous.surface === next.surface &&
    arrayElementsEqual(previous.questions, next.questions),
);

/** Lets the timeline's rows show the bot's questions under the messages that asked them. */
export function BotQuestionsInTimeline({
  botRef,
  children,
}: {
  readonly botRef: ScopedThreadRef | null;
  readonly children: ReactNode;
}) {
  const { byMessage, pending } = useBotQuestionsByMessage(botRef);
  const render =
    botRef === null
      ? null
      : (itemId: string) => {
          const questions = byMessage[itemId];
          return questions === undefined ? null : (
            <BotQuestionCard
              botRef={botRef}
              questions={questions}
              pending={pending}
              surface="timeline"
            />
          );
        };
  return <BotQuestionsUnderRowContext value={render}>{children}</BotQuestionsUnderRowContext>;
}

export function SendAnswersButton({
  answers,
  size,
  className,
}: {
  readonly answers: BotQuestionAnswers;
  readonly size: "xs" | "sm";
  readonly className?: string;
}) {
  const gt = useGT();
  const count = useAtomValue(
    botQuestionDraftsAtom(answers.environmentId),
    (drafts) => botQuestionAnswers(answers.open, drafts).length,
  );
  return (
    <Button
      size={size}
      className={className}
      disabled={answers.disabled || count === 0}
      onClick={({ nativeEvent }) => {
        void answers.send();
        if (nativeEvent.detail > 0) ignoreStrayPresses(nativeEvent);
      }}
    >
      {answers.sending ? <Spinner size="xs" /> : <SendIcon />}
      {count === 0
        ? gt`Send answers`
        : gt`${plural(
            { count },
            {
              one: part`Send ${{ count }} answer`,
              other: part`Send ${{ count }} answers`,
            },
          )}`}
    </Button>
  );
}

/** Scrolls the bot's conversation to the message the question came from. */
function ShowMessageButton({ link }: { readonly link: QuestionMessageLink }) {
  const gt = useGT();
  const label = gt`Show in conversation`;
  return (
    <SharedTooltipTrigger
      label={label}
      side="left"
      render={
        <Button
          size="icon-xs"
          variant="ghost"
          className="-my-0.5 shrink-0"
          aria-label={label}
          disabled={link.locating}
          onClick={link.onShowMessage}
        />
      }
    >
      {link.locating ? <Spinner size="xs" tone="muted" /> : <MessageSquareTextIcon />}
    </SharedTooltipTrigger>
  );
}

/** One way to set a question aside, with a tooltip that tells it from the other. */
function QuestionAction({
  label,
  hint,
  questionTextId,
  disabled,
  onClick,
}: {
  readonly label: string;
  readonly hint: string;
  readonly questionTextId: string;
  readonly disabled: boolean;
  readonly onClick: (event: ReactMouseEvent) => void;
}) {
  const hintId = useId();
  return (
    <>
      <SharedTooltipTrigger
        label={hint}
        render={
          <Button
            size="xs"
            variant="ghost"
            aria-describedby={`${questionTextId} ${hintId}`}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        {label}
      </SharedTooltipTrigger>
      <span id={hintId} className="sr-only">
        {hint}
      </span>
    </>
  );
}

function LinkedText({ text, botRef }: { readonly text: string; readonly botRef: ScopedThreadRef }) {
  return splitTextLinks(text).map((part, index) =>
    part.link === null ? (
      part.source
    ) : (
      <ChatMarkdown
        // oxlint-disable-next-line react/no-array-index-key -- parts never reorder and two may read alike
        key={index}
        inline
        text={part.source}
        parseRawHtml={false}
        cwd={undefined}
        threadRef={botRef}
        className="[&>p]:contents"
      />
    ),
  );
}

// Base UI takes an arrow key on a link in an option as a move to another radio, which picks it.
const ignoreKeysOffRadios: ComponentProps<typeof RadioGroup>["onKeyDown"] = (event) => {
  if (!isOnRadio(event.target)) event.preventBaseUIHandler();
};

const isOnRadio = (target: EventTarget) => (target as Element).closest("[role='radio']") !== null;

/** Apart from its row, so that a typed key draws only the input again and none of the options. */
function OwnAnswerInput({
  question,
  answers,
  compact,
  onEdit,
  onEnter,
}: {
  readonly question: BotQuestion;
  readonly answers: BotQuestionAnswers;
  readonly compact: boolean;
  readonly onEdit: (change: BotQuestionDraft) => void;
  readonly onEnter: () => void;
}) {
  const gt = useGT();
  const key = botQuestionKey(question);
  const custom = useAtomValue(
    botQuestionDraftsAtom(answers.environmentId),
    (drafts) => drafts.get(key)?.custom ?? "",
  );
  return (
    <Input
      size={compact ? "compact" : "sm"}
      value={custom}
      disabled={answers.disabled}
      placeholder={gt`Your own answer`}
      aria-label={gt`Your own answer`}
      onChange={(event) => onEdit({ custom: event.currentTarget.value })}
      onKeyDown={(event) => {
        const { isComposing, keyCode } = event.nativeEvent;
        if (event.key !== "Enter" || isComposing || keyCode === 229) return;
        // The key would go on to the button that has the focus once the question has folded.
        event.preventDefault();
        onEnter();
      }}
    />
  );
}

const DONE = "text-muted-foreground/60";
const UNDER_WAY = "text-info-foreground";
const OUTCOME_LOOKS: Readonly<
  Record<
    OutcomeKind,
    { readonly Icon: LucideIcon; readonly tone: string; readonly struck: boolean }
  >
> = {
  picked: { Icon: CheckIcon, tone: UNDER_WAY, struck: false },
  later: { Icon: CirclePauseIcon, tone: DONE, struck: false },
  sent: { Icon: SendIcon, tone: UNDER_WAY, struck: false },
  answered: { Icon: CircleCheckIcon, tone: DONE, struck: false },
  declined: { Icon: CircleXIcon, tone: DONE, struck: true },
  ignored: { Icon: EyeOffIcon, tone: DONE, struck: true },
  cancelled: { Icon: CircleXIcon, tone: DONE, struck: true },
};
const OPEN_LOOK = { Icon: CircleHelpIcon, tone: "text-warning-foreground", struck: false };

const topOf = (element: Element) => element.getBoundingClientRect().top;

function listAround(row: HTMLElement) {
  let list = row.parentElement;
  while (list !== null && !/auto|scroll/.test(getComputedStyle(list).overflowY)) {
    list = list.parentElement;
  }
  return list;
}

const prefersNoMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Safari gives the click it passes on from a label no `detail`, and passes one on after a drag. */
function pressLabel(event: ReactMouseEvent, onPress: (press: MouseEvent) => void) {
  if ((event.target as Element).closest("a, button") !== null) return;
  event.preventDefault();
  const selection = event.currentTarget.ownerDocument.getSelection();
  if (event.detail > 0 && selection?.isCollapsed === false) return;
  onPress(event.nativeEvent);
}

/** As a box, a chip too wide for the rest of a folded line would wrap to the hidden next one. */
const CHIPS_AS_TEXT =
  "[&_p>[data-slot]]:inline **:data-[slot=context-chip-label]:ms-[0.2em] **:data-[slot=context-chip-label]:inline **:data-[slot=context-chip-label]:whitespace-normal [&_p>[data-slot]>:is(svg,[data-markdown-copy]>:first-child)]:inline-flex [&_p>[data-slot]>:is(svg,[data-markdown-copy]>:first-child)]:align-[-0.125em]";

/** A label, because an unfocused floating bot moves on a press outside its controls. */
function FoldingText({
  id,
  toggleId,
  onPress,
  folded,
  moves,
  line,
  className,
  textClassName,
  children,
}: {
  readonly id: string;
  readonly toggleId: string | undefined;
  readonly onPress: (press: MouseEvent) => void;
  readonly folded: boolean;
  readonly moves: boolean;
  readonly line: string;
  readonly className: string;
  readonly textClassName: string;
  readonly children: ReactNode;
}) {
  const text = {
    id,
    className: cn(
      "block wrap-anywhere",
      toggleId !== undefined && "cursor-pointer",
      textClassName,
      folded && cn("line-clamp-1 has-focus-visible:line-clamp-none", CHIPS_AS_TEXT),
      // Clamped at once, the text would be one line high before the fold has begun.
      folded && moves && "animate-unclamped motion-reduce:animate-none",
    ),
    children,
  };
  return (
    <span
      className={cn(
        "block overflow-clip [interpolate-size:allow-keywords] [overflow-clip-margin:2px]",
        moves && "transition-[height] duration-200 motion-reduce:transition-none",
        className,
        folded && cn(line, "has-focus-visible:h-auto"),
      )}
    >
      {toggleId === undefined ? (
        <span {...text} />
      ) : (
        <label htmlFor={toggleId} {...text} onClick={(event) => pressLabel(event, onPress)} />
      )}
    </span>
  );
}

/**
 * One question. Once it has an outcome it folds to its number and first line with the outcome under
 * it, and opens again on a press.
 */
export function BotQuestionRow({
  botRef,
  question,
  answers,
  compact = false,
  messageLink,
}: {
  readonly botRef: ScopedThreadRef;
  readonly question: BotQuestion;
  readonly answers: BotQuestionAnswers;
  /** The floating bot's type size. */
  readonly compact?: boolean;
  readonly messageLink?: QuestionMessageLink;
}) {
  const gt = useGT();
  const m = useMessages();
  const textId = useId();
  const outcomeId = useId();
  const toggleId = useId();
  const key = botQuestionKey(question);
  const draft = useAtomValue(
    question.status === "pending"
      ? botQuestionDraftsAtom(answers.environmentId)
      : NO_BOT_QUESTION_DRAFTS,
    (drafts) => drafts.get(key),
  );
  const holdPlace = useContext(BotQuestionPlaceContext);
  const rowRef = useRef<HTMLLIElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const editedRef = useRef(false);
  const [still, setStill] = useState(prefersNoMotion);

  const outcome = botQuestionOutcome(question, draft);
  const kind = outcome?.kind ?? null;
  const open = kind === null || answers.openedAs.get(key) === kind;
  // Its content stays in sight while the question folds. Undefined while it was never open here.
  const [lastOpenKind, setLastOpenKind] = useState(open ? kind : undefined);
  if (open && lastOpenKind !== kind) setLastOpenKind(kind);
  const editable = lastOpenKind === null || lastOpenKind === "picked";
  const moves = !still && lastOpenKind !== undefined;
  const { Icon, tone, struck } = kind === null ? OPEN_LOOK : OUTCOME_LOOKS[kind];
  const { disabled } = answers;
  const line = compact ? "h-4" : "h-5";
  const size = compact ? "text-xs" : "text-sm";

  const settle = (press: MouseEvent | null, openedAs: OutcomeKind | null, act?: () => void) => {
    const row = rowRef.current;
    const list = row === null ? null : listAround(row);
    const scrolled = list?.scrollTop ?? 0;
    const covered =
      holdPlace?.(openedAs !== null) ??
      (list === null ? 0 : Number.parseFloat(getComputedStyle(list).scrollPaddingTop) || 0);
    const above = row === null || list === null ? 0 : topOf(list) - topOf(row);
    const foldsAbove = openedAs === null && above > 0;
    // Typing in one question can end with a press far below it, whose place matters then.
    const inSight = row !== null && row.offsetHeight > above;
    if (list !== null) {
      // When a fold shortens the list at its end, Chromium gives that scroll back as the list grows
      // again, which would move the question that opens. A scroll makes it forget.
      list.scrollTop = scrolled - 1;
      list.scrollTop = scrolled;
    }
    const hadFocus = row !== null && row.contains(row.ownerDocument.activeElement);
    const pressed = press !== null && press.detail > 0;
    editedRef.current = false;
    flushSync(() => {
      setStill(foldsAbove || prefersNoMotion());
      answers.setOpenedAs(question, openedAs);
      act?.();
    });
    if (list !== null && foldsAbove && inSight) list.scrollTop = scrolled - above - covered;
    if (hadFocus) toggleRef.current?.focus({ preventScroll: true, focusVisible: !pressed });
    if (pressed) ignoreStrayPresses(press);
  };
  const toggle = (press: MouseEvent) => settle(press, open ? null : kind);
  const edit = useStableCallback((change: BotQuestionDraft) => {
    editedRef.current = true;
    answers.editDraft(question, change);
  });
  const decide = useStableCallback((press: MouseEvent | null, pick?: BotQuestionDraft) => {
    if (botQuestionAnswer(question, { ...draft, ...pick }) === null) return false;
    settle(press, null, () => answers.editDraft(question, { ...pick, decided: true }));
    return true;
  });
  const decideOnLeave = (event: FocusEvent<HTMLLIElement>) => {
    const row = event.currentTarget;
    const page = row.ownerDocument;
    if (!editedRef.current || row.contains(event.relatedTarget) || !page.hasFocus()) return;
    const leave = (press: MouseEvent | null) =>
      void setTimeout(() => {
        if (!editedRef.current || row.contains(page.activeElement)) return;
        if (decide(null) && press !== null) ignoreStrayPresses(press);
      });
    // The floating bot's page is in quirks mode, where a bare `:active` matches links only.
    if (!page.documentElement.matches("html:active")) {
      leave(null);
      return;
    }
    // Folding under a press that is still down would move its target away.
    const landing = new AbortController();
    for (const type of ["pointerup", "mouseup", "pointercancel"] as const) {
      page.addEventListener(
        type,
        (press) => {
          landing.abort();
          leave(press);
        },
        { capture: true, signal: landing.signal },
      );
    }
  };

  const picked = draft?.custom?.trim() ? null : (draft?.choice ?? null);
  const ignoreFailure = draft?.ignoreFailure;
  const ignorable = open && question.status === "pending" && draft?.sent === undefined;
  return (
    <li
      ref={rowRef}
      // A press beside its controls keeps the focus in the question.
      tabIndex={-1}
      className="flex list-none items-start gap-2 px-2 py-1.5 whitespace-pre-line outline-none"
      onBlur={decideOnLeave}
    >
      <span className={cn("flex shrink-0 items-center", line)}>
        <Icon aria-hidden className={cn("size-3.5", tone)} />
      </span>
      <Collapsible
        open={open}
        onOpenChange={(_open, { event }) => toggle(event as MouseEvent)}
        className="flex min-w-0 flex-1 flex-col"
      >
        <span className="flex min-w-0 items-start gap-1">
          <FoldingText
            id={textId}
            toggleId={kind === null ? undefined : toggleId}
            onPress={toggle}
            folded={!open}
            moves={moves}
            line={line}
            className="min-w-0 flex-1"
            textClassName={cn(
              size,
              kind === null ? "text-foreground" : "text-muted-foreground",
              struck && "line-through",
            )}
          >
            <span className="me-1.5 text-muted-foreground tabular-nums">#{key}</span>
            <LinkedText text={question.text} botRef={botRef} />
          </FoldingText>
          <span
            className={cn(
              "flex shrink-0 items-center gap-1 empty:hidden pointer-coarse:gap-5",
              line,
            )}
          >
            {messageLink === undefined ? null : <ShowMessageButton link={messageLink} />}
            {answers.canIgnore && ignorable ? (
              <SharedTooltipTrigger
                label={gt({ context: "ignore a bot question" })`Ignore`}
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt({ context: "ignore a bot question" })`Ignore`}
                    aria-describedby={textId}
                    disabled={disabled}
                    onClick={() => {
                      // Its dialog borrows the focus, which does not leave the question then.
                      const edited = editedRef.current;
                      editedRef.current = false;
                      void answers.ignore(question).then(() => {
                        editedRef.current = edited;
                      });
                    }}
                  />
                }
              >
                <XIcon />
              </SharedTooltipTrigger>
            ) : null}
            {kind === null ? null : (
              <CollapsibleTrigger
                ref={toggleRef}
                id={toggleId}
                aria-labelledby={textId}
                aria-describedby={outcomeId}
                onKeyDown={(event) => {
                  // An Enter still held from the answer that folded the question.
                  if (event.key === "Enter" && event.repeat) event.preventDefault();
                }}
                render={<Button size="icon-xs" variant="ghost" />}
              >
                <ChevronDownIcon
                  aria-hidden
                  className={cn(
                    "transition-transform motion-reduce:transition-none",
                    !open && "-rotate-90",
                  )}
                />
              </CollapsibleTrigger>
            )}
          </span>
        </span>
        {outcome === null ? null : (
          <FoldingText
            id={outcomeId}
            toggleId={toggleId}
            onPress={toggle}
            folded={!open || kind === "picked"}
            moves={moves}
            line="h-4"
            className={cn("mt-1", moves && "starting:h-0")}
            textClassName="text-2xs text-muted-foreground"
          >
            <LinkedText text={botQuestionOutcomeText(outcome, m)} botRef={botRef} />
          </FoldingText>
        )}
        <CollapsiblePanel animate={!still} inert={!open}>
          <div className="flex flex-col gap-1 pt-1">
            {question.reason === null ? null : (
              <span className="text-2xs text-muted-foreground wrap-anywhere">
                <LinkedText text={question.reason} botRef={botRef} />
              </span>
            )}
            {editable ? (
              <>
                <RadioGroup
                  aria-labelledby={textId}
                  disabled={disabled}
                  value={picked}
                  onValueChange={(value) => edit({ choice: String(value), custom: "" })}
                  onKeyDownCapture={ignoreKeysOffRadios}
                  onKeyDown={ignoreKeysOffRadios}
                >
                  {question.options.map((option, index) => (
                    // Without aria-labelledby, the radio asks for its labels, which searches the page.
                    <label
                      key={option}
                      id={`${textId}-${index}`}
                      className={cn("flex cursor-pointer items-start gap-2 text-foreground", size)}
                      // An arrow key also picks, but only Space, which presses the radio, gets here.
                      onClick={(event) =>
                        pressLabel(event, (press) => {
                          if (!disabled) decide(press, { choice: option, custom: "" });
                        })
                      }
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" || !isOnRadio(event.target)) return;
                        decide(null, { choice: option, custom: "" });
                      }}
                    >
                      <span className={cn("flex shrink-0 items-center", line)}>
                        <Radio value={option} aria-labelledby={`${textId}-${index}`} />
                      </span>
                      <span className="min-w-0 flex-1 wrap-anywhere">
                        <LinkedText text={option} botRef={botRef} />
                      </span>
                      {option === question.recommended ? (
                        <span
                          className={cn(
                            "shrink-0 text-2xs text-info-foreground",
                            compact ? "leading-4" : "leading-5",
                          )}
                        >
                          {gt({ context: "the answer the bot suggests" })`Recommended`}
                        </span>
                      ) : null}
                    </label>
                  ))}
                </RadioGroup>
                <OwnAnswerInput
                  question={question}
                  answers={answers}
                  compact={compact}
                  onEdit={edit}
                  onEnter={() => decide(null)}
                />
              </>
            ) : question.options.length === 0 ? null : (
              <ul className={cn("m-0 list-disc space-y-1 ps-4 text-muted-foreground", size)}>
                {question.options.map((option) => (
                  <li key={option} className="wrap-anywhere">
                    <LinkedText text={option} botRef={botRef} />
                  </li>
                ))}
              </ul>
            )}
            <span className="flex flex-wrap items-center justify-end gap-1.5">
              <span className="me-auto text-2xs text-muted-foreground tabular-nums">
                <RelativeTimeLabel timestamp={question.resolvedAt ?? question.askedAt} />
              </span>
              {editable ? (
                <>
                  <QuestionAction
                    label={gt`Answer later`}
                    hint={gt`Keeps the question open and leaves it out of the next send.`}
                    questionTextId={textId}
                    disabled={disabled}
                    onClick={({ nativeEvent }) =>
                      settle(nativeEvent, null, () =>
                        answers.editDraft(question, { skipped: true }),
                      )
                    }
                  />
                  <QuestionAction
                    label={gt({ context: "decline a bot question" })`Decline`}
                    hint={gt`Declines what the bot suggests and closes the question.`}
                    questionTextId={textId}
                    disabled={disabled}
                    onClick={({ nativeEvent }) =>
                      settle(nativeEvent, null, () => void answers.decline(question))
                    }
                  />
                </>
              ) : lastOpenKind === "later" ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={({ nativeEvent }) =>
                    settle(nativeEvent, "picked", () =>
                      answers.editDraft(question, { skipped: false }),
                    )
                  }
                >
                  {gt`Put back`}
                </Button>
              ) : lastOpenKind === "sent" ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={({ nativeEvent }) =>
                    settle(nativeEvent, "picked", () => answers.unlock([key]))
                  }
                >
                  {gt`Answer again`}
                </Button>
              ) : null}
            </span>
          </div>
        </CollapsiblePanel>
        {ignoreFailure === undefined ? null : (
          <p
            role="alert"
            className={cn("mt-1 flex items-start gap-1.5 text-destructive-foreground", size)}
          >
            <span className={cn("flex shrink-0 items-center", line)}>
              <CircleAlertIcon aria-hidden className="size-3.5" />
            </span>
            <span className="min-w-0 break-keep wrap-anywhere">
              {botQuestionIgnoreErrorText(ignoreFailure, m)}
            </span>
          </p>
        )}
      </Collapsible>
    </li>
  );
}
