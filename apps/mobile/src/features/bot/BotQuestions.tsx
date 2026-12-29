import { RegistryContext, useAtomSet, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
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
  sendBotQuestionAnswers,
  withBotQuestionDraft,
  withoutBotAnswersSent,
  type BotAnswerBatch,
  type BotQuestion,
  type BotQuestionDraft,
  type BotQuestionDrafts,
  type BotQuestionIgnoreFailure,
  type BotQuestionOutcome,
} from "@t3tools/client-runtime/state/bot-work";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";

import { part, plural, useGT, useMessages } from "gt-react-native";
import { memo, use, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Keyboard, Pressable, View, type TextInputInstance, type ViewInstance } from "react-native";
import Animated, { Easing, LinearTransition, ReduceMotion } from "react-native-reanimated";

import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { RowButton } from "../../components/ui/RowButton";
import * as Dialog from "../../components/ui/Dialog";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { botQuestionIgnore } from "../../state/bot";
import {
  useEnvironmentServerConfig,
  useQuietThreadShell,
  useThreadItemCount,
} from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useTimelineVisibleTurnItems } from "../../state/use-thread-detail";
import { KeptScreenContext } from "../layout/useKeptScreen";
import { THREAD_DISCLOSURE_TRANSITION_MS } from "../threads/thread-work-log";
import {
  BotQuestionInlineText,
  botQuestionPlainText,
  useBotQuestionLinks,
  useBotQuestionTextParts,
  type BotQuestionLinks,
} from "./BotQuestionLinks";
import {
  BotQuestionsUnderRowContext,
  focusedByRepeatedPress,
  KeepBotQuestionInPlaceContext,
  pressMovedRows,
} from "./BotQuestionsUnderRow";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { MessageId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

const NO_QUESTIONS: ReadonlyArray<BotQuestion> = [];
const NO_QUESTIONS_BY_MESSAGE: ReadonlyMap<string, ReadonlyArray<BotQuestion>> = new Map();
const NO_BOT_FILE_REVISION = Atom.make(0);
const NO_BOT_QUESTIONS_CHANGE = Atom.make<number | null>(null);
const NO_BOT_QUESTION_DRAFTS = Atom.make<BotQuestionDrafts>(new Map());
const EMPTY_THREAD_HISTORY_ATOM = Atom.make<EnvironmentThreadState["history"]>(
  EMPTY_ENVIRONMENT_THREAD_STATE.history,
).pipe(Atom.withLabel("mobile-bot-questions-history:empty"));

const QUESTION_ICON: Readonly<
  Record<BotQuestionOutcome["kind"] | "open", readonly [AppSymbolName, string]>
> = {
  open: ["questionmark.circle.fill", "accent-adaptive-amber-700-300"],
  picked: ["checkmark", "accent-icon-muted"],
  later: ["pause", "accent-icon-subtle"],
  sent: ["clock", "accent-adaptive-sky-600-400"],
  answered: ["checkmark.circle.fill", "accent-adaptive-emerald-600-400"],
  declined: ["slash.circle", "accent-icon-subtle"],
  ignored: ["eye.slash", "accent-icon-subtle"],
  cancelled: ["slash.circle", "accent-icon-subtle"],
};

const CARD_LAYOUT = LinearTransition.duration(THREAD_DISCLOSURE_TRANSITION_MS)
  .easing(Easing.out(Easing.cubic))
  .reduceMotion(ReduceMotion.System);

/** The bot writes its folder's files in its runs, so they are read again when one of them ends. */
export function useBotFolderFile(
  environmentId: EnvironmentId | null,
  botShell: EnvironmentThreadShell | null,
  relativePath: string,
  /** The bot thread's live item count, while the file is read again at each step. */
  steps?: number | null,
  /** The server's last change to the file outside a run. */
  changed?: number | null,
) {
  const botFolder = useEnvironmentServerConfig(environmentId)?.bot?.workspaceRoot ?? null;
  // A run that starts has no end yet, and keeps the last one.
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
  const revision = botListRevision(
    revisionState.environmentId === environmentId ? revisionState.revision : runEndedAt,
    steps ?? null,
    changed ?? null,
  );
  const localRevision = useAtomValue(
    environmentId === null ? NO_BOT_FILE_REVISION : botTodoFileRevisionAtom(environmentId),
  );
  const listRevision = localRevision === 0 ? revision : `${revision ?? ""}:local:${localRevision}`;
  const { opening } = use(KeptScreenContext);
  const effectiveRevision =
    opening === undefined ? listRevision : `${listRevision ?? ""}:opening:${opening}`;
  return useEnvironmentQuery(
    environmentId === null || botFolder === null
      ? null
      : revisionedQuery(
          projectEnvironment.readFile({
            environmentId,
            input: { cwd: botFolder, relativePath, allowMissing: true },
          }),
          effectiveRevision,
        ),
  );
}

/** The bot's question list. A null `environmentId` reads nothing. */
function useBotQuestionGroups(
  environmentId: EnvironmentId | null,
  botShell: EnvironmentThreadShell | null,
) {
  const sentDrafts = useAtomValue(
    environmentId === null ? NO_BOT_QUESTION_DRAFTS : botSentQuestionDraftsAtom(environmentId),
  );
  const [awaitsRecord, setAwaitsRecord] = useState(false);
  const steps = useThreadItemCount(
    awaitsRecord && environmentId !== null && botShell !== null
      ? scopeThreadRef(environmentId, botShell.id)
      : null,
  );
  const changed = useAtomValue(
    environmentId === null ? NO_BOT_QUESTIONS_CHANGE : botQuestionIgnore.changedAtom(environmentId),
  );
  const file = useBotFolderFile(environmentId, botShell, BOT_QUESTIONS_FILE, steps, changed);
  const fileData = file.data;
  const groups = useMemo(
    () => (fileData === null ? null : botQuestionGroupsOf(fileData)),
    [fileData],
  );
  const awaits = botAnswersAwaitRecord(groups, sentDrafts);
  if (awaits !== awaitsRecord) setAwaitsRecord(awaits);
  return { file, groups, sentDrafts };
}

/** The bot's questions, and how many still wait on the owner here. */
export function useBotQuestions(
  environmentId: EnvironmentId,
  botShell: EnvironmentThreadShell | null,
) {
  const { file, groups, sentDrafts } = useBotQuestionGroups(environmentId, botShell);
  return { file, groups, waiting: botQuestionsWaiting(groups, sentDrafts) };
}

/**
 * The bot's questions, open and closed, by the turn item of the message each one shows under, and
 * every one the bot still waits on.
 */
export function useBotQuestionsByMessage(botRef: ScopedThreadRef | null) {
  const botShell = useQuietThreadShell(botRef);
  const { groups, sentDrafts } = useBotQuestionGroups(botRef?.environmentId ?? null, botShell);
  const rows = useTimelineVisibleTurnItems(botRef);
  const history = useAtomValue(
    botRef === null ? EMPTY_THREAD_HISTORY_ATOM : environmentThreadDetails.historyAtom(botRef),
  );
  const setDrafts = useAtomSet(
    botRef === null ? NO_BOT_QUESTION_DRAFTS : botQuestionDraftsAtom(botRef.environmentId),
  );
  const dropped = droppedBotAnswerKeys(sentDrafts, rows).join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop makes the server cancel an answer the bot had not read; the drafts every view shares follow the thread.
  useEffect(() => {
    if (dropped !== "") {
      setDrafts((current) => withoutBotAnswersSent(current, dropped.split("\n")));
    }
  }, [dropped, setDrafts]);
  const questions = useMemo(
    () => (groups === null ? null : orderBotQuestionsForTimeline(groups)),
    [groups],
  );
  const byMessage = useMemo(
    () =>
      questions === null
        ? NO_QUESTIONS_BY_MESSAGE
        : botQuestionsByMessage({ questions, rows, history }),
    [questions, rows, history],
  );
  return { byMessage, pending: groups?.pending ?? NO_QUESTIONS };
}

/**
 * The owner's answers to the bot's open questions. Every view of them shares the picks, the
 * answers sent, and a send in flight, so an answer reaches the bot once, whichever view sent it.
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
  const messages = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canIgnore = useAtomValue(botQuestionIgnore.canIgnoreAtom(environmentId));
  const sentDrafts = useAtomValue(botSentQuestionDraftsAtom(environmentId));
  const registry = useContext(RegistryContext);
  const setDrafts = useAtomSet(botQuestionDraftsAtom(environmentId));
  const sending = useAtomValue(botQuestionAnswersSendingAtom(environmentId));
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [sendingHere, setSendingHere] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { open, sent } = botQuestionRows(shown, sentDrafts);

  const unlock = (keys: ReadonlyArray<string>) =>
    setDrafts((current) => withoutBotAnswersSent(current, keys));
  const send = async (batch: BotAnswerBatch) => {
    if (!canOperate || botShell === null || sending) return;
    Keyboard.dismiss();
    setSendingHere(true);
    setFailure(null);
    const result = await sendBotQuestionAnswers({
      registry,
      shell: botShell,
      pending,
      messageId: MessageId.make(uuidv4()),
      batch,
      startTurn,
    }).finally(() => setSendingHere(false));
    if (result === null || result._tag === "Success") return;
    if (!isAtomCommandInterrupted(result)) {
      setFailure(
        errorDisplayMessage(squashAtomCommandFailure(result), messages) ??
          gt`Could not send the answers.`,
      );
    }
  };

  return {
    environmentId,
    open,
    sent,
    sending,
    sendingHere,
    failure,
    /** For every question's controls: a send in flight anywhere holds them all. */
    disabled: !canOperate || botShell === null || sending,
    editDraft: (question: BotQuestion, change: BotQuestionDraft) =>
      setDrafts((current) => withBotQuestionDraft(current, pending, question, change)),
    unlock,
    send: () => send(botQuestionAnswers(open, registry.get(botQuestionDraftsAtom(environmentId)))),
    decline: (question: BotQuestion) => send([{ question, declined: true }]),
    canIgnore,
    ignore: (question: BotQuestion, onConfirmed: () => void) =>
      void Dialog.confirm({
        title: gt`Ignore question #${{ id: botQuestionKey(question) }}?`,
        message: gt`It leaves the question list without an answer, and the bot gets no message. Nothing is approved or declined.`,
        confirmText: gt({ context: "ignore a bot question" })`Ignore`,
        dismissOnClickOutside: false,
        onConfirm: () => {
          Keyboard.dismiss();
          onConfirmed();
          void botQuestionIgnore.ignore(registry, environmentId, question);
        },
      }),
  };
}

export type BotQuestionAnswers = ReturnType<typeof useBotQuestionAnswers>;

export interface BotQuestionMessageLink {
  readonly locating: boolean;
  readonly missing: boolean;
  readonly onShowMessage: () => void;
}

/**
 * The bot's questions under the message that asked them, answered there: the Questions tab's rows
 * over the same picks and sent answers. A card sends only its own questions, and a closed one stays,
 * answered or cancelled, for as long as the bot's list keeps it.
 */
function QuestionCard(props: {
  readonly botRef: ScopedThreadRef;
  readonly questions: ReadonlyArray<BotQuestion>;
  /** Every question the bot still waits on, with those of the other cards. */
  readonly pending: ReadonlyArray<BotQuestion>;
}) {
  const { botRef, questions, pending } = props;
  const botShell = useQuietThreadShell(botRef);
  const answers = useBotQuestionAnswers({ botRef, botShell, pending, shown: questions });
  const links = useBotQuestionLinks(botRef);
  const keepInPlace = use(KeepBotQuestionInPlaceContext);
  const [animates, setAnimates] = useState(true);
  const layout = animates ? CARD_LAYOUT : undefined;

  return (
    <Animated.View layout={layout} className="mb-4 rounded-[20px] border border-border bg-card-alt">
      {questions.map((question, index) => (
        <Animated.View
          key={botQuestionKey(question)}
          layout={layout}
          className={cn("overflow-hidden px-3.5", index > 0 && "border-t border-border-subtle")}
        >
          <BotQuestionRow
            question={question}
            answers={answers}
            links={links}
            keepInPlace={(row, opens) => setAnimates(keepInPlace(row, opens))}
            inline
          />
        </Animated.View>
      ))}
      {answers.open.length === 0 ? null : (
        <Animated.View layout={layout} className="gap-2 border-t border-border-subtle px-3.5 py-3">
          {answers.failure === null ? null : (
            <Text textRole="label" className="text-danger-foreground">
              {answers.failure}
            </Text>
          )}
          <SendBotAnswersButton answers={answers} />
        </Animated.View>
      )}
      {links.preview}
    </Animated.View>
  );
}

/** Every new row of the conversation finds the cards their questions again, nearly always the same. */
const BotQuestionCard = memo(
  QuestionCard,
  (previous, next) =>
    previous.botRef === next.botRef &&
    previous.pending === next.pending &&
    arrayElementsEqual(previous.questions, next.questions),
);

/** Lets the bot's feed rows show the bot's questions under the messages that asked them. */
export function BotQuestionsInTimeline(props: {
  readonly botRef: ScopedThreadRef | null;
  readonly children: ReactNode;
}) {
  const environmentId = props.botRef?.environmentId ?? null;
  const threadId = props.botRef?.threadId ?? null;
  const stableBotRef = useMemo(
    () =>
      environmentId !== null && threadId !== null ? scopeThreadRef(environmentId, threadId) : null,
    [environmentId, threadId],
  );
  const { byMessage, pending } = useBotQuestionsByMessage(stableBotRef);
  const render = useMemo(
    () =>
      stableBotRef === null || byMessage.size === 0
        ? null
        : (itemId: string) => {
            const questions = byMessage.get(itemId);
            return questions === undefined ? null : (
              <BotQuestionCard
                key={itemId}
                botRef={stableBotRef}
                questions={questions}
                pending={pending}
              />
            );
          },
    [stableBotRef, byMessage, pending],
  );
  return <BotQuestionsUnderRowContext value={render}>{props.children}</BotQuestionsUnderRowContext>;
}

export function SendBotAnswersButton(props: { readonly answers: BotQuestionAnswers }) {
  const { answers } = props;
  const gt = useGT();
  const count = useAtomValue(
    botQuestionDraftsAtom(answers.environmentId),
    (drafts) => botQuestionAnswers(answers.open, drafts).length,
  );
  const label =
    count === 0
      ? gt`Send answers`
      : gt`${plural(
          { count },
          {
            one: part`Send ${{ count }} answer`,
            other: part`Send ${{ count }} answers`,
          },
        )}`;
  const send = () => void answers.send();
  return answers.sendingHere ? (
    <Button tone="primary" fullWidth loading label={label} onPress={send} />
  ) : (
    <RowButton
      tone="primary"
      fullWidth
      disabled={answers.disabled || count === 0}
      label={label}
      onPress={send}
    />
  );
}

function QuestionOption(props: {
  readonly option: string;
  readonly links: BotQuestionLinks;
  readonly recommended: boolean;
  readonly selected: boolean;
  readonly separated: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const { option, links } = props;
  const gt = useGT();
  const parts = useBotQuestionTextParts(option, links.environmentId);
  const optionLinks = parts.flatMap(({ link }) => (link === null ? [] : [link]));
  return (
    <ListChoiceRow
      label={botQuestionPlainText(parts)}
      labelContent={<BotQuestionInlineText text={option} links={links} />}
      selected={props.selected}
      separated={props.separated}
      disabled={props.disabled}
      meta={
        props.recommended ? (
          <Text textRole="label" className="text-primary-text">
            {gt({ context: "the answer the bot suggests" })`Recommended`}
          </Text>
        ) : undefined
      }
      onPress={props.onPress}
      // VoiceOver cannot focus a link inside the accessible row.
      accessibilityActions={optionLinks.map((link, index) => ({
        name: String(index),
        label: gt`Open ${{ name: link.label }}`,
      }))}
      onAccessibilityAction={({ nativeEvent }) => {
        const link = optionLinks[Number(nativeEvent.actionName)];
        if (link !== undefined) links.open(link.url);
      }}
    />
  );
}

let typedInto: TextInputInstance | null = null;
const setTypedInto = (input: TextInputInstance | null) => {
  typedInto = input;
};

/** Apart from its row, so that a typed key draws only the input again and none of the options. */
function OwnAnswerInput(props: {
  readonly question: BotQuestion;
  readonly answers: BotQuestionAnswers;
  readonly onDecide: () => void;
}) {
  const { question, answers } = props;
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const inputRef = useRef<TextInputInstance>(null);
  const edited = useRef(false);
  const key = botQuestionKey(question);
  const draftsAtom = botQuestionDraftsAtom(answers.environmentId);
  const custom = useAtomValue(draftsAtom, (drafts) => drafts.get(key)?.custom ?? "");
  return (
    <AppTextInput
      ref={inputRef}
      value={custom}
      editable={!answers.disabled}
      placeholder={gt`Your own answer`}
      accessibilityLabel={gt`Your own answer`}
      onFocus={() => {
        if (focusedByRepeatedPress()) inputRef.current?.blur();
        else setTypedInto(inputRef.current);
      }}
      onChangeText={(text) => {
        edited.current = true;
        answers.editDraft(question, { custom: text });
      }}
      // Also called when the question is skipped, sent or closed, with nothing left to decide then.
      onBlur={() => {
        setTypedInto(null);
        const answer = botQuestionAnswer(question, registry.get(draftsAtom).get(key));
        if (edited.current && answer !== null) props.onDecide();
        edited.current = false;
      }}
    />
  );
}

export function BotQuestionRow(props: {
  readonly question: BotQuestion;
  readonly answers: BotQuestionAnswers;
  readonly links: BotQuestionLinks;
  readonly keepInPlace: (row: ViewInstance, opens: boolean) => void;
  readonly inline?: boolean;
  readonly messageLink?: BotQuestionMessageLink;
}) {
  const { question, answers, links } = props;
  const gt = useGT();
  const messages = useMessages();
  const rowRef = useRef<ViewInstance>(null);
  const key = botQuestionKey(question);
  const draft = useAtomValue(botQuestionDraftsAtom(answers.environmentId), (drafts) =>
    drafts.get(key),
  );
  const outcome = botQuestionOutcome(question, draft);
  const [openedAs, setOpenedAs] = useState<BotQuestionOutcome["kind"] | null>(null);
  const kind = outcome?.kind ?? "open";
  const open = outcome === null || openedAs === outcome.kind;
  const editable = kind === "open" || kind === "picked";
  const struck = kind === "declined" || kind === "ignored" || kind === "cancelled";
  const plainText = botQuestionPlainText(
    useBotQuestionTextParts(question.text, links.environmentId),
  );
  const { disabled } = answers;
  const picked = draft?.custom?.trim() ? null : (draft?.choice ?? null);
  const [icon, tint] = QUESTION_ICON[kind];

  const move = (opens: boolean) => {
    pressMovedRows();
    if (rowRef.current !== null) props.keepInPlace(rowRef.current, opens);
  };
  const toggle = () => {
    move(!open);
    setOpenedAs(open || outcome === null ? null : outcome.kind);
  };
  const decide = (change: BotQuestionDraft) => {
    typedInto?.blur();
    move(false);
    setOpenedAs(null);
    answers.editDraft(question, change);
  };
  const stayOpen = () => {
    move(true);
    setOpenedAs(draft?.decided ? "picked" : null);
  };

  return (
    <View ref={rowRef} className="flex-row gap-3 py-3">
      <View className="h-5 justify-center">
        <SymbolView name={icon} size={16} tintColorClassName={tint} />
      </View>
      <View className="min-w-0 flex-1 gap-2">
        <View className="flex-row items-start gap-2">
          <Pressable
            accessible={false}
            focusable={false}
            disabled={outcome === null}
            onPress={toggle}
            className="min-w-0 flex-1 gap-1"
          >
            <Text
              numberOfLines={open ? undefined : 1}
              className={cn(
                "text-sm",
                outcome === null ? "text-foreground" : "text-foreground-muted",
                struck && "line-through",
              )}
            >
              {/* The bot's number for a question, which its messages cite. */}
              <Text className={cn("tabular-nums text-foreground-muted", struck && "line-through")}>
                {`#${key} `}
              </Text>
              <BotQuestionInlineText
                text={question.text}
                links={links}
                struck={struck}
                folded={!open}
              />
            </Text>
            {outcome === null ? null : (
              <View className="flex-row items-start justify-between gap-2">
                <Text
                  textRole="label"
                  numberOfLines={open ? undefined : 1}
                  className="min-w-0 flex-1 text-foreground-muted"
                >
                  <BotQuestionInlineText
                    text={botQuestionOutcomeText(outcome, messages)}
                    links={links}
                    folded={!open}
                  />
                </Text>
                {open && question.status !== "pending" ? (
                  <Text textRole="label" className="shrink-0 tabular-nums text-foreground-muted">
                    <RelativeTime timestamp={question.resolvedAt ?? question.askedAt} />
                  </Text>
                ) : null}
              </View>
            )}
          </Pressable>
          {props.messageLink === undefined ? null : (
            <ShowMessageButton
              locating={props.messageLink.locating}
              onPress={props.messageLink.onShowMessage}
            />
          )}
          {answers.canIgnore && open && (editable || kind === "later") ? (
            <QuestionIconButton
              icon="xmark"
              label={gt`Ignore question #${{ id: key }}`}
              hint={gt`Takes the question off the list without an answer. The bot gets no message.`}
              disabled={disabled}
              onPress={() => answers.ignore(question, () => move(false))}
            />
          ) : null}
          {outcome === null ? null : (
            <QuestionIconButton
              icon={open ? "chevron.down" : "chevron.right"}
              label={`#${key} ${plainText}`}
              expanded={open}
              onPress={toggle}
            />
          )}
        </View>
        {props.messageLink?.missing ? <MessageMissing /> : null}
        {!open || question.reason === null ? null : (
          <Text textRole="label" className="text-foreground-muted">
            <BotQuestionInlineText text={question.reason} links={links} />
          </Text>
        )}
        {!open ? null : editable ? (
          <>
            {question.options.length > 0 ? (
              <View
                className={cn(
                  "overflow-hidden rounded-2xl",
                  props.inline && "border border-border-subtle",
                )}
              >
                {question.options.map((option, index) => (
                  <QuestionOption
                    key={option}
                    option={option}
                    links={links}
                    recommended={option === question.recommended}
                    selected={option === picked}
                    separated={index > 0}
                    disabled={disabled}
                    onPress={() => decide({ choice: option, custom: "", decided: true })}
                  />
                ))}
              </View>
            ) : null}
            <OwnAnswerInput
              question={question}
              answers={answers}
              onDecide={() => decide({ decided: true })}
            />
            <View className="flex-row flex-wrap items-center justify-end gap-y-1">
              <Text textRole="label" className="mr-auto tabular-nums text-foreground-muted">
                <RelativeTime timestamp={question.askedAt} />
              </Text>
              <RowButton
                tone="text"
                label={gt`Answer later`}
                accessibilityHint={gt`Keeps the question open and leaves it out of the next send.`}
                disabled={disabled}
                onPress={() => decide({ skipped: true })}
              />
              <RowButton
                tone="text"
                label={gt({ context: "decline a bot question" })`Decline`}
                accessibilityLabel={gt`Decline question #${{ id: key }}`}
                accessibilityHint={gt`Declines what the bot suggests and closes the question.`}
                disabled={disabled}
                onPress={() => {
                  move(false);
                  void answers.decline(question);
                }}
              />
            </View>
          </>
        ) : (
          <>
            {question.options.map((option) => (
              <View key={option} className="flex-row gap-2">
                <Text
                  accessible={false}
                  accessibilityElementsHidden
                  importantForAccessibility="no"
                  className="text-sm text-foreground-muted"
                >
                  •
                </Text>
                <Text className="min-w-0 flex-1 text-sm text-foreground-muted">
                  <BotQuestionInlineText text={option} links={links} />
                </Text>
              </View>
            ))}
            {kind === "sent" ? (
              <RowButton
                tone="text"
                size="compact"
                label={gt`Answer again`}
                disabled={disabled}
                onPress={() => {
                  stayOpen();
                  answers.unlock([key]);
                }}
              />
            ) : kind === "later" ? (
              <RowButton
                tone="text"
                size="compact"
                label={gt`Put back`}
                disabled={disabled}
                onPress={() => {
                  stayOpen();
                  answers.editDraft(question, { skipped: false });
                }}
              />
            ) : null}
          </>
        )}
        {question.status !== "pending" || draft?.ignoreFailure === undefined ? null : (
          <IgnoreError failure={draft.ignoreFailure} />
        )}
      </View>
    </View>
  );
}

function IgnoreError({ failure }: { readonly failure: BotQuestionIgnoreFailure }) {
  const messages = useMessages();
  const text = botQuestionIgnoreErrorText(failure, messages);
  return (
    <View
      accessible
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      accessibilityLabel={text}
      className="flex-row items-start gap-2"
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

/** Scrolls the bot's conversation to the message the question came from. */
function ShowMessageButton(props: { readonly locating: boolean; readonly onPress: () => void }) {
  const gt = useGT();
  return props.locating ? (
    <View className="-my-4.5 -mr-3 size-14 items-center justify-center">
      <AppActivityIndicator />
    </View>
  ) : (
    <QuestionIconButton
      icon="text.bubble"
      label={gt`Show in conversation`}
      onPress={props.onPress}
    />
  );
}

/** A 48dp target whose negative margins keep the question's line as tall as its text. */
function QuestionIconButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly hint?: string;
  readonly expanded?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityHint={props.hint}
      accessibilityState={{ expanded: props.expanded }}
      disabled={props.disabled}
      onPress={props.onPress}
      className="-my-4.5 -mr-3 size-14 items-center justify-center rounded-full active:opacity-60 disabled:opacity-50"
    >
      <SymbolView name={props.icon} size={16} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
}

function MessageMissing() {
  const gt = useGT();
  return (
    <Text textRole="label" className="text-danger-foreground">
      {gt`Could not find the message for this question`}
    </Text>
  );
}
