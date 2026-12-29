import {
  botReplyCopyItemIds,
  botReplyMetadataByAssistantItemId,
  turnItemIsWithdrawnReply,
  turnItemIsWorkspacePreparation,
} from "@t3tools/client-runtime/state/turn-item-presentation";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  botMessageFromToolItem,
  sameBotSentMessageMeta,
  sentMessageFromToolItem,
  type BotSentMessageMeta,
} from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import type { ChatAttachment } from "../../types";
import type {
  BotMessageReaction,
  MessageId,
  RunId,
  ScheduledTaskId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { hasAnyThreadDeliveryStatus } from "@t3tools/contracts/threadDeliveryStatus";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type {
  OrchestrationV2MessageMediaSizes,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

export interface FloatingBotOptimisticMessage {
  readonly id: string;
  readonly text: string;
  /** The draft's attachments; images carry the blob preview the bubble shows until the server's copy has an address. */
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly context?: OrchestrationMessageContext;
  readonly createdAt: string;
}

export interface FloatingBotAutomationRun {
  readonly id: string;
  /** Absent on a prompt from before messages named their task. */
  readonly scheduledTaskId?: ScheduledTaskId;
  /** The prompt's first line, shown when the task's title is not known. */
  readonly summary: string;
  readonly createdAt: string;
}

export type FloatingBotBubble =
  | {
      readonly kind: "user";
      readonly id: string;
      readonly messageId: string;
      /** Absent until the message is saved. */
      readonly itemId?: TurnItemId;
      readonly text: string;
      readonly attachments: ReadonlyArray<ChatAttachment>;
      /** The records the text's references name, such as an attached image or file. */
      readonly context?: OrchestrationMessageContext;
      /** What the bot put on the message. */
      readonly reactions?: ReadonlyArray<BotMessageReaction>;
      readonly pending: boolean;
      readonly createdAt: string;
    }
  | {
      readonly kind: "assistant";
      readonly id: string;
      readonly messageId?: MessageId;
      readonly runId?: RunId | null;
      readonly text: string;
      readonly streaming: boolean;
      readonly botMessage?: BotSentMessageMeta;
      /** What the user put on the message. */
      readonly reactions?: ReadonlyArray<BotMessageReaction>;
      /** The stored message a reaction of the user goes on; absent on what takes none. */
      readonly reactionItemId?: TurnItemId;
      readonly mediaSizes?: OrchestrationV2MessageMediaSizes;
      readonly createdAt: string;
    }
  | {
      readonly kind: "error";
      /** The first of the merged errors, so a repeat updates the bubble in place. */
      readonly id: string;
      readonly message: string;
      readonly tone: "failure" | "limit";
      /** How many times in a row the error came, with no message in between. */
      readonly count: number;
      readonly createdAt: string;
    }
  | {
      readonly kind: "automation";
      /** The first of the merged runs, so another run updates the row in place. */
      readonly id: string;
      /** The scheduled prompts that came in a row, with no message in between. */
      readonly runs: ReadonlyArray<FloatingBotAutomationRun>;
    };

type UserMessageItem = Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>;

/** A message a person wrote, as bot sync also tells it from a prompt an agent or a task sent. */
function isWrittenByUser(item: UserMessageItem): boolean {
  return item.createdBy === "user" && item.scheduledTaskId === undefined;
}

/**
 * The last bubble, looking past rows of the kind given. An error passes over automation rows and an
 * automation run over errors, so a task that fails on every run stays two rows.
 */
function lastBubbleIndexPast(
  bubbles: ReadonlyArray<FloatingBotBubble>,
  passed: FloatingBotBubble["kind"],
): number {
  let index = bubbles.length - 1;
  while (index >= 0 && bubbles[index]?.kind === passed) index -= 1;
  return index;
}

type MessageBubble = Extract<FloatingBotBubble, { readonly kind: "user" | "assistant" }>;

const messageBubbles = new WeakMap<OrchestrationV2TurnItem, MessageBubble>();

/** One item keeps one bubble, so an update of the conversation re-renders only the rows it changed. */
function messageBubble(item: OrchestrationV2TurnItem, make: () => MessageBubble): MessageBubble {
  const known = messageBubbles.get(item);
  if (known !== undefined) return known;
  const bubble = make();
  messageBubbles.set(item, bubble);
  return bubble;
}

/** The rows `deriveFloatingBotBubbles` reads. A step of the bot's work leaves them as they are. */
export function selectFloatingBotRows(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  return rows.filter(({ item }) => {
    switch (item.type) {
      case "user_message":
      case "proposed_plan":
      case "error":
        return true;
      case "assistant_message":
        return !item.streaming;
      case "dynamic_tool":
        return item.status === "completed" && sentMessageFromToolItem(item) !== undefined;
      case "user_input_request":
        return item.questionAnswer !== undefined;
      default:
        return false;
    }
  });
}

/**
 * What the floating bot shows of a conversation: what the user wrote, what the bot sent them, and
 * a light row for each scheduled prompt. The bot's other text and its tool calls stay out; the
 * feed shows a working indicator for them.
 */
export function deriveFloatingBotBubbles(input: {
  readonly visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly optimisticMessages: ReadonlyArray<FloatingBotOptimisticMessage>;
  readonly resolve?: MessageResolver;
}): ReadonlyArray<FloatingBotBubble> {
  const m = input.resolve ?? mSource;
  const foldedAnswerRunIdByMessageId = new Map<string, OrchestrationV2TurnItem["runId"]>(
    input.visibleTurnItems.flatMap(({ item }) =>
      item.type === "user_input_request" && item.questionAnswer
        ? [[`async-answer:${item.questionAnswer.requestId}`, item.runId] as const]
        : [],
    ),
  );
  const sentReplyCopies = botReplyCopyItemIds(input.visibleTurnItems);
  const sentReplyMeta = botReplyMetadataByAssistantItemId(input.visibleTurnItems);
  const committedMessageIds = new Set<string>();
  const bubbles: FloatingBotBubble[] = [];

  for (const { item } of input.visibleTurnItems) {
    if (turnItemIsWorkspacePreparation(item) && !item.deferredWork) continue;
    if (turnItemIsWithdrawnReply(item) || sentReplyCopies.has(item.id)) continue;

    const createdAt = DateTime.formatIso(item.startedAt ?? item.updatedAt);

    if (item.type === "user_message") {
      if (item.inputIntent === "queued_turn" && item.status === "pending") continue;
      if (foldedAnswerRunIdByMessageId.get(item.messageId) === item.runId) continue;
      committedMessageIds.add(item.messageId);
      const presentation = resolveUserMessagePresentation({
        ...item,
        id: item.messageId,
        role: "user",
      });
      if (presentation.attribution === "automation") {
        const run: FloatingBotAutomationRun = {
          id: item.id,
          ...(presentation.scheduledTaskId !== undefined
            ? { scheduledTaskId: presentation.scheduledTaskId }
            : {}),
          summary: presentation.text.trim().split(/\r?\n/, 1)[0] ?? "",
          createdAt,
        };
        const index = lastBubbleIndexPast(bubbles, "error");
        const previous = bubbles[index];
        if (previous?.kind === "automation") {
          bubbles[index] = { ...previous, runs: [...previous.runs, run] };
        } else {
          bubbles.push({ kind: "automation", id: item.id, runs: [run] });
        }
        continue;
      }
      if (!isWrittenByUser(item)) continue;
      bubbles.push(
        messageBubble(item, () => ({
          kind: "user",
          // The message's own id, as while it was pending: the bubble stays the same one once sent.
          id: item.messageId,
          messageId: item.messageId,
          itemId: item.id,
          // A message of attachments alone is stored with a placeholder prompt for the model.
          text: presentation.text,
          attachments: item.attachments ?? [],
          ...(item.context !== undefined ? { context: item.context } : {}),
          ...(item.reactions !== undefined ? { reactions: item.reactions } : {}),
          pending: false,
          createdAt,
        })),
      );
    } else if (item.type === "assistant_message") {
      const meta = sentReplyMeta.get(item.id);
      if (meta === undefined) continue;
      const known = messageBubbles.get(item);
      if (known?.kind === "assistant" && !sameBotSentMessageMeta(known.botMessage, meta)) {
        messageBubbles.delete(item);
      }
      bubbles.push(
        messageBubble(item, () => ({
          kind: "assistant",
          id: item.id,
          messageId: item.messageId,
          runId: item.runId,
          text: item.text,
          streaming: false,
          botMessage: meta,
          ...(item.reactions !== undefined ? { reactions: item.reactions } : {}),
          ...(item.status === "completed" && !item.streaming ? { reactionItemId: item.id } : {}),
          ...(item.mediaSizes !== undefined ? { mediaSizes: item.mediaSizes } : {}),
          createdAt: DateTime.formatIso(item.updatedAt),
        })),
      );
    } else if (item.type === "proposed_plan") {
      bubbles.push({
        kind: "assistant",
        id: item.id,
        runId: item.runId,
        text: item.markdown,
        streaming: item.streaming,
        createdAt: DateTime.formatIso(item.updatedAt),
      });
    } else if (item.type === "dynamic_tool" && item.status === "completed") {
      const sentMessage = sentMessageFromToolItem(item);
      if (sentMessage === undefined) continue;
      bubbles.push(
        messageBubble(item, () => {
          const botSent = botMessageFromToolItem(item);
          return {
            kind: "assistant",
            id: item.id,
            runId: item.runId,
            text: sentMessage,
            streaming: false,
            ...(botSent !== undefined
              ? { botMessage: { emotion: botSent.emotion?.label, final: botSent.final } }
              : {}),
            ...(item.reactions !== undefined ? { reactions: item.reactions } : {}),
            reactionItemId: item.id,
            createdAt,
          };
        }),
      );
    } else if (item.type === "error") {
      const message = item.failure.message || m(msg("Turn failed"));
      const tone = item.failure.class === "usage_limit" ? "limit" : "failure";
      const index = lastBubbleIndexPast(bubbles, "automation");
      const previous = bubbles[index];
      if (previous?.kind === "error" && previous.message === message && previous.tone === tone) {
        bubbles[index] = { ...previous, count: previous.count + 1, createdAt };
      } else {
        bubbles.push({ kind: "error", id: item.id, message, tone, count: 1, createdAt });
      }
    }
  }

  for (const optimistic of input.optimisticMessages) {
    if (committedMessageIds.has(optimistic.id)) continue;
    bubbles.push({
      kind: "user",
      id: optimistic.id,
      messageId: optimistic.id,
      text: optimistic.text,
      attachments: optimistic.attachments,
      ...(optimistic.context !== undefined ? { context: optimistic.context } : {}),
      pending: true,
      createdAt: optimistic.createdAt,
    });
  }

  return bubbles;
}

/** Bubbles that are skipped, and put in the page, together. */
export interface FloatingBotBubbleGroup {
  readonly key: number;
  readonly bubbles: ReadonlyArray<FloatingBotBubble>;
  /** In the page as soon as it is there. The others wait for their turn. */
  readonly atOnce: boolean;
  /**
   * Laid out off screen too: an arrival glides by the heights of the newest, and a group drawn for
   * the first time beside the place a view was put on would move that place.
   */
  readonly laidOut: boolean;
}

/**
 * The groups whose turn has come. The rows of a `hidden` one are in the page for a turn before it
 * is `built`: controls in them ask for their style and size as they mount, and the browser would
 * lay out the whole group to answer.
 */
export type FloatingBotGroupTurns = ReadonlyMap<number, "hidden" | "built">;

const BUBBLES_PER_GROUP = 8;
/** They fill a tall panel. Not a number of groups, because some hold a single bubble. */
const NEWEST_BUBBLES = 17;

/**
 * Groups the conversation's bubbles. A bubble stays in the group it was first put in while others
 * arrive at either end: in another group its row would be built again. The newest groups are in the
 * page at once and laid out, and so are those a view shows with `placeBubbleId` in its upper part.
 */
export function groupFloatingBotBubbles(
  previous: ReadonlyArray<FloatingBotBubbleGroup>,
  bubbles: ReadonlyArray<FloatingBotBubble>,
  placeBubbleId?: string,
): ReadonlyArray<FloatingBotBubbleGroup> {
  const known = new Map(previous.map((group) => [group.key, group]));
  const keyOf = new Map(
    previous.flatMap((group) => group.bubbles.map(({ id }) => [id, group.key] as const)),
  );
  const lastIndexOf = new Map<number, number>();
  for (const [index, { id }] of bubbles.entries()) {
    const key = keyOf.get(id);
    if (key !== undefined) lastIndexOf.set(key, index);
  }
  let nextKey = previous.reduce((highest, { key }) => Math.max(highest, key), 0) + 1;
  const groups: { readonly key: number; readonly bubbles: FloatingBotBubble[] }[] = [];
  for (const [index, bubble] of bubbles.entries()) {
    const key = keyOf.get(bubble.id);
    const current = groups.at(-1);
    if (
      current !== undefined &&
      (index <= (lastIndexOf.get(current.key) ?? -1) ||
        (key === undefined && current.bubbles.length < BUBBLES_PER_GROUP))
    ) {
      current.bubbles.push(bubble);
    } else {
      groups.push({ key: key ?? nextKey++, bubbles: [bubble] });
    }
  }
  const placeIndex =
    placeBubbleId === undefined
      ? -1
      : groups.findIndex((group) => group.bubbles.some(({ id }) => id === placeBubbleId));
  let newer = bubbles.length;
  const next = groups.map((group, index): FloatingBotBubbleGroup => {
    const before = known.get(group.key);
    newer -= group.bubbles.length;
    const laidOut =
      newer < NEWEST_BUBBLES ||
      (placeIndex >= 0 && index >= placeIndex - 1 && index <= placeIndex + 2);
    const atOnce = laidOut || before?.atOnce === true;
    return before !== undefined &&
      before.atOnce === atOnce &&
      before.laidOut === laidOut &&
      before.bubbles.length === group.bubbles.length &&
      before.bubbles.every((bubble, at) => bubble === group.bubbles[at])
      ? before
      : { ...group, atOnce, laidOut };
  });
  return next.length === previous.length && next.every((group, index) => group === previous[index])
    ? previous
    : next;
}

/** An `empty` group only holds its bubbles' place in the page. */
export function floatingBotGroupStage(
  { key, atOnce }: FloatingBotBubbleGroup,
  turns: FloatingBotGroupTurns,
): "empty" | "hidden" | "built" {
  return atOnce ? "built" : (turns.get(key) ?? "empty");
}

/** Gives the next turn to the empty group nearest to the one at `viewIndex`. */
export function takeFloatingBotGroupTurn(
  turns: FloatingBotGroupTurns,
  groups: ReadonlyArray<FloatingBotBubbleGroup>,
  viewIndex: number,
): FloatingBotGroupTurns {
  const next = new Map<number, "hidden" | "built">();
  for (const key of turns.keys()) next.set(key, "built");
  let nearest: number | null = null;
  let distance = Infinity;
  for (const [index, group] of groups.entries()) {
    if (floatingBotGroupStage(group, turns) !== "empty") continue;
    if (Math.abs(index - viewIndex) > distance) break;
    nearest = group.key;
    distance = Math.abs(index - viewIndex);
  }
  if (nearest !== null) next.set(nearest, "hidden");
  return next;
}

/**
 * The local previews a user bubble holds for its images, one slot per image. A pending bubble
 * holds its own. A sent one keeps them, so its tiles do not blink to the file name, only until
 * each of those images has the address of the server's copy: the sender revokes a local preview
 * once that copy has loaded, and an image that loads it afterwards shows as broken.
 */
export function heldLocalImagePreviews(input: {
  readonly held: ReadonlyArray<string | null> | null;
  /** The previews of a pending bubble's images; null once the message is sent. */
  readonly pending: ReadonlyArray<string | null> | null;
  readonly server: ReadonlyArray<string | null>;
}): ReadonlyArray<string | null> | null {
  const { held, pending, server } = input;
  if (pending !== null) {
    const unchanged =
      held !== null &&
      held.length === pending.length &&
      held.every((url, index) => url === pending[index]);
    return unchanged ? held : pending;
  }
  const awaitsServerCopy = held?.some((url, index) => url !== null && !server[index]) ?? false;
  return awaitsServerCopy ? held : null;
}

export function resolveFloatingBotDeliveryStatusBubbleId(input: {
  readonly bubbles: ReadonlyArray<FloatingBotBubble>;
  readonly visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly deliveryStatus: EnvironmentThreadShell["deliveryStatus"] | null | undefined;
}): string | null {
  if (!hasAnyThreadDeliveryStatus(input.deliveryStatus)) return null;
  const { messageId } = input.deliveryStatus;
  const exactMatch = input.bubbles.find(
    (bubble) => bubble.kind === "assistant" && bubble.messageId === messageId,
  );
  if (exactMatch !== undefined) return exactMatch.id;
  // A bot turn can send its final reply via `send_message` while its plain `assistant_message`
  // stays hidden; attach the delivery badges to that run's last visible assistant bubble.
  const matchingItem = input.visibleTurnItems.find(
    ({ item }) => item.type === "assistant_message" && item.messageId === messageId,
  );
  const runId = matchingItem?.item.runId ?? null;
  if (runId === null) return null;
  for (let index = input.bubbles.length - 1; index >= 0; index -= 1) {
    const bubble = input.bubbles[index];
    if (bubble?.kind === "assistant" && bubble.runId === runId) {
      return bubble.id;
    }
  }
  return null;
}

export const FLOATING_BOT_INFINITE_SCROLL_THRESHOLD_PX = 140;

export function shouldAutoLoadEarlierFloatingBotHistory(input: {
  readonly scrollTop: number;
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly hasError: boolean;
  readonly thresholdPx?: number;
}): boolean {
  if (!input.hasMoreHistory || input.loading || input.hasError) return false;
  return input.scrollTop <= (input.thresholdPx ?? FLOATING_BOT_INFINITE_SCROLL_THRESHOLD_PX);
}

/**
 * Preserves the reader's exact visual bubble position when older turns prepend at the top
 * during upward infinite scroll.
 */
export function computePreservedUpwardScrollTop(
  prevScrollHeight: number,
  prevScrollTop: number,
  nextScrollHeight: number,
): number {
  const growth = Math.max(0, nextScrollHeight - prevScrollHeight);
  return prevScrollTop + growth;
}
