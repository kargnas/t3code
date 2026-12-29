import { RegistryContext, useAtomSet, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { orderBotQuestionsForTimeline } from "@t3tools/client-runtime/state/bot-agents";
import {
  BOT_QUESTIONS_FILE,
  botAnswersAwaitRecord,
  botListRevision,
  botQuestionAnswers,
  botQuestionAnswersSendingAtom,
  botQuestionDismissal,
  botQuestionDraftsAtom,
  botQuestionGroupsOf,
  botQuestionIgnoreErrorText,
  botQuestionKey,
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
  CircleAlertIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CirclePauseIcon,
  CircleXIcon,
  EyeOffIcon,
  MessageSquareTextIcon,
  SendIcon,
  XIcon,
} from "lucide-react";
import {
  memo,
  useContext,
  useEffect,
  useId,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

import { jumpToBotMessage } from "../../botMessageJump";
import { isConfirmDialogActive } from "../../confirmDialog";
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
import { Input } from "../ui/input";
import { Radio, RadioGroup } from "../ui/radio-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { BotQuestionsUnderRowContext } from "./BotQuestionsUnderRow";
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
  const { visible, open, sent } = botQuestionRows(shown, sentDrafts);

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
    visible,
    sent,
    sending,
    failure,
    /** For every question's controls: a send in flight anywhere holds them all. */
    disabled: !canOperate || botShell === null || sending,
    editDraft: (question: BotQuestion, change: BotQuestionDraft) =>
      setDrafts((current) => withBotQuestionDraft(current, pending, question, change)),
    unlock,
    send: () => send(botQuestionAnswers(open, registry.get(botQuestionDraftsAtom(environmentId)))),
    decline: (question: BotQuestion) => send([{ question, declined: true }]),
    canIgnore,
    ignore: async (question: BotQuestion) => {
      // The floating bot asks in its other window, so a quick second press can still land here.
      if (isConfirmDialogActive()) return;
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
 * answered, for as long as the bot's list keeps it.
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
  if (answers.visible.length === 0) return null;
  const compact = surface === "floating";
  const content = (
    <>
      <ul className="m-0 flex list-none flex-col divide-y divide-border/60 p-0">
        {answers.visible.map((question) =>
          question.status === "pending" ? (
            <PendingQuestionRow
              key={botQuestionKey(question)}
              botRef={botRef}
              question={question}
              compact={compact}
              answers={answers}
            />
          ) : (
            <ClosedQuestionRow
              key={botQuestionKey(question)}
              botRef={botRef}
              question={question}
              compact={compact}
            />
          ),
        )}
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
      onClick={() => void answers.send()}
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

/** Takes the question off the list, once the user has confirmed it. */
function IgnoreButton({
  questionTextId,
  disabled,
  onClick,
}: {
  readonly questionTextId: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const label = gt({ context: "ignore a bot question" })`Ignore`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          aria-describedby={questionTextId}
          disabled={disabled}
          onClick={onClick}
        />
      }
    >
      <XIcon />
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
  readonly onClick: () => void;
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

/** The bot's number for a question, which its messages cite (`#12`). */
function QuestionText({
  question,
  botRef,
}: {
  readonly question: BotQuestion;
  readonly botRef: ScopedThreadRef;
}) {
  return (
    <>
      <span className="me-1.5 text-muted-foreground tabular-nums">#{botQuestionKey(question)}</span>
      <LinkedText text={question.text} botRef={botRef} />
    </>
  );
}

// Base UI takes an arrow key on a link in an option as a move to another radio, which picks it.
const ignoreKeysOffRadios: ComponentProps<typeof RadioGroup>["onKeyDown"] = (event) => {
  if ((event.target as Element).closest("[role='radio']") === null) event.preventBaseUIHandler();
};

/** Apart from its row, so that a typed key draws only the input again and none of the options. */
function OwnAnswerInput({
  question,
  answers,
  compact,
}: {
  readonly question: BotQuestion;
  readonly answers: BotQuestionAnswers;
  readonly compact: boolean;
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
      onChange={(event) => answers.editDraft(question, { custom: event.currentTarget.value })}
    />
  );
}

export function PendingQuestionRow({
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
  const key = botQuestionKey(question);
  const draft = useAtomValue(botQuestionDraftsAtom(answers.environmentId), (drafts) =>
    drafts.get(key),
  );
  const { disabled } = answers;
  const onChange = (change: BotQuestionDraft) => answers.editDraft(question, change);
  const picked = draft?.custom?.trim() ? null : (draft?.choice ?? null);
  const sentAnswer = draft?.sent;
  const ignoreFailure = draft?.ignoreFailure;
  const state = sentAnswer !== undefined ? "sent" : draft?.skipped ? "skipped" : "open";
  const line = compact ? "h-4" : "h-5";
  return (
    <li className="flex list-none items-start gap-2 px-2 py-1.5 whitespace-pre-line">
      <span className={cn("flex shrink-0 items-center", line)}>
        {state === "sent" ? (
          <SendIcon aria-hidden className="size-3.5 text-info-foreground" />
        ) : state === "skipped" ? (
          <CirclePauseIcon aria-hidden className="size-3.5 text-muted-foreground/60" />
        ) : (
          <CircleHelpIcon aria-hidden className="size-3.5 text-warning-foreground" />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-start gap-1">
          <span
            id={textId}
            className={cn(
              "min-w-0 flex-1 wrap-anywhere",
              compact ? "text-xs" : "text-sm",
              state === "open" ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <QuestionText question={question} botRef={botRef} />
          </span>
          <span className={cn("flex shrink-0 items-center gap-1 empty:hidden", line)}>
            {messageLink === undefined ? null : <ShowMessageButton link={messageLink} />}
            {answers.canIgnore && state !== "sent" ? (
              <IgnoreButton
                questionTextId={textId}
                disabled={disabled}
                onClick={() => void answers.ignore(question)}
              />
            ) : null}
          </span>
        </span>
        {question.reason === null ? null : (
          <span className="text-2xs text-muted-foreground wrap-anywhere">
            <LinkedText text={question.reason} botRef={botRef} />
          </span>
        )}
        {state === "sent" ? (
          <span className="flex items-start gap-1.5 text-2xs text-muted-foreground">
            <span className="min-w-0 flex-1 wrap-anywhere">
              <LinkedText
                text={gt`Sent “${{ answer: sentAnswer }}”, waiting for the bot to record it`}
                botRef={botRef}
              />
            </span>
            <Button
              size="xs"
              variant="ghost"
              disabled={disabled}
              onClick={() => answers.unlock([key])}
            >
              {gt`Answer again`}
            </Button>
          </span>
        ) : state === "skipped" ? (
          <span className="flex items-center gap-1.5 text-2xs text-muted-foreground">
            <span className="min-w-0 flex-1">{gt`Left out of the next send`}</span>
            <Button
              size="xs"
              variant="ghost"
              disabled={disabled}
              onClick={() => onChange({ skipped: false })}
            >
              {gt`Put back`}
            </Button>
          </span>
        ) : (
          <>
            <RadioGroup
              aria-labelledby={textId}
              disabled={disabled}
              value={picked}
              onValueChange={(value) => onChange({ choice: String(value), custom: "" })}
              onKeyDownCapture={ignoreKeysOffRadios}
              onKeyDown={ignoreKeysOffRadios}
            >
              {question.options.map((option, index) => (
                // Without an id, the radio asks the browser for its label, which searches the page.
                <label
                  key={option}
                  id={`${textId}-${index}`}
                  className={cn(
                    "flex cursor-pointer items-start gap-2 text-foreground",
                    compact ? "text-xs" : "text-sm",
                  )}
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
            <OwnAnswerInput question={question} answers={answers} compact={compact} />
            <span className="flex flex-wrap items-center justify-end gap-1.5">
              <span className="me-auto text-2xs text-muted-foreground tabular-nums">
                <RelativeTimeLabel timestamp={question.askedAt} />
              </span>
              <QuestionAction
                label={gt`Answer later`}
                hint={gt`Keeps the question open and leaves it out of the next send.`}
                questionTextId={textId}
                disabled={disabled}
                onClick={() => onChange({ skipped: true })}
              />
              <QuestionAction
                label={gt({ context: "decline a bot question" })`Decline`}
                hint={gt`Declines what the bot suggests and closes the question.`}
                questionTextId={textId}
                disabled={disabled}
                onClick={() => void answers.decline(question)}
              />
            </span>
          </>
        )}
        {ignoreFailure === undefined ? null : (
          <p
            role="alert"
            className={cn(
              "flex items-start gap-1.5 text-destructive-foreground",
              compact ? "text-xs" : "text-sm",
            )}
          >
            <span className={cn("flex shrink-0 items-center", line)}>
              <CircleAlertIcon aria-hidden className="size-3.5" />
            </span>
            <span className="min-w-0 break-keep wrap-anywhere">
              {botQuestionIgnoreErrorText(ignoreFailure, m)}
            </span>
          </p>
        )}
      </div>
    </li>
  );
}

export function ClosedQuestionRow({
  botRef,
  question,
  compact = false,
  messageLink,
}: {
  readonly botRef: ScopedThreadRef;
  readonly question: BotQuestion;
  /** The floating bot's type size. */
  readonly compact?: boolean;
  readonly messageLink?: QuestionMessageLink;
}) {
  const gt = useGT();
  const cancelled = question.status === "cancelled";
  const dismissal = botQuestionDismissal(question);
  const Icon = dismissal === "ignored" ? EyeOffIcon : cancelled ? CircleXIcon : CircleCheckIcon;
  return (
    <li className="flex list-none items-start gap-2 px-2 py-1.5 whitespace-pre-line">
      <span className={cn("flex shrink-0 items-center", compact ? "h-4" : "h-5")}>
        <Icon aria-hidden className="size-3.5 text-muted-foreground/60" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-start gap-1">
          <span
            className={cn(
              "min-w-0 flex-1 text-muted-foreground wrap-anywhere",
              compact ? "text-xs" : "text-sm",
              cancelled && "line-through",
            )}
          >
            <QuestionText question={question} botRef={botRef} />
          </span>
          {messageLink === undefined ? null : <ShowMessageButton link={messageLink} />}
        </span>
        <span className="flex min-w-0 items-start gap-1.5 text-2xs text-muted-foreground">
          <span className="min-w-0 flex-1 wrap-anywhere">
            <LinkedText
              text={
                dismissal === "declined"
                  ? gt({ context: "the user declined a bot question" })`Declined`
                  : dismissal === "ignored"
                    ? gt({ context: "the user ignored a bot question" })`Ignored`
                    : cancelled
                      ? question.closeReason === null
                        ? gt`Cancelled`
                        : gt`Cancelled: ${{ reason: question.closeReason }}`
                      : question.answer === null
                        ? gt`Answered`
                        : gt`Answer: ${{ answer: question.answer }}`
              }
              botRef={botRef}
            />
          </span>
          <span className="shrink-0 tabular-nums">
            <RelativeTimeLabel timestamp={question.resolvedAt ?? question.askedAt} />
          </span>
        </span>
      </span>
    </li>
  );
}
