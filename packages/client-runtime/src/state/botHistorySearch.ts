import { runAtomCommand } from "./runtime.ts";
import type { createThreadEnvironmentAtoms } from "./threadCommands.ts";
import type { createEnvironmentThreadDetailAtoms } from "./threadDetail.ts";
import { botReplyAssistantItemBySentItemId } from "./turnItemPresentation.ts";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

const MAX_STALE_LOADS = 3;

export type BotRows = ReadonlyArray<{ readonly item: OrchestrationV2TurnItem }>;

export type BotHistory = {
  readonly hasMoreHistory: boolean;
  readonly gaps?:
    | ReadonlyArray<{
        readonly seamItemId: string;
        readonly ordinal: number;
        readonly afterOrdinal: number;
      }>
    | undefined;
};

/** A message of the bot's conversation in the loaded rows, or what to load to find it. */
export type BotMessageStep =
  | { readonly _tag: "found"; readonly item: OrchestrationV2TurnItem }
  | { readonly _tag: "load"; readonly gapSeamItemId?: string; readonly throughEntryId?: string }
  | { readonly _tag: "missing" };

/** The message as it is drawn: a final sent message gives way to the settled reply that repeats it. */
export function foundBotMessage(rows: BotRows, message: OrchestrationV2TurnItem): BotMessageStep {
  const settled = botReplyAssistantItemBySentItemId(rows).get(message.id);
  return { _tag: "found", item: settled ?? message };
}

/** The gap in the loaded rows after `before` and ahead of `after`, where either can be their end. */
export const botHistoryGapBetween = (
  history: BotHistory,
  before: OrchestrationV2TurnItem | undefined,
  after: OrchestrationV2TurnItem | undefined,
) =>
  history.gaps?.find(
    (gap) =>
      gap.ordinal > (before?.ordinal ?? -Infinity) &&
      gap.afterOrdinal < (after?.ordinal ?? Infinity),
  );

export interface BotHistorySource {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly details: Pick<
    ReturnType<typeof createEnvironmentThreadDetailAtoms>,
    "timelineVisibleTurnItemsAtom" | "historyAtom"
  >;
  readonly loadEarlier: ReturnType<typeof createThreadEnvironmentAtoms>["loadEarlierHistory"];
  readonly thread: ScopedThreadRef;
}

export type BotMessageSearch =
  | { readonly _tag: "found"; readonly item: OrchestrationV2TurnItem }
  | { readonly _tag: "failed"; readonly reason: "missing" | "load-failed" };

/** Loads the bot's history until `step` finds its message in it, at most `maxPages` pages. */
export async function searchBotHistory(
  { registry, details, loadEarlier, thread }: BotHistorySource,
  step: (rows: BotRows, history: BotHistory) => BotMessageStep,
  maxPages = Infinity,
): Promise<BotMessageSearch> {
  const historyAtom = details.historyAtom(thread);
  let pages = 0;
  let staleLoads = 0;
  while (true) {
    const rows = registry.get(details.timelineVisibleTurnItemsAtom(thread));
    const next = step(rows, registry.get(historyAtom));
    if (next._tag === "found") return next;
    if (next._tag === "missing") {
      // Without a row the conversation itself is not loaded, which proves nothing.
      return { _tag: "failed", reason: rows.length === 0 ? "load-failed" : "missing" };
    }
    if (pages === maxPages) return { _tag: "failed", reason: "load-failed" };
    const { _tag, ...range } = next;
    const result = await runAtomCommand(
      registry,
      loadEarlier,
      {
        environmentId: thread.environmentId,
        input: { threadId: thread.threadId, ...range },
      },
      { label: "load bot message history", reportFailure: false },
    );
    if (result._tag !== "Success" || result.value._tag === "error") {
      return { _tag: "failed", reason: "load-failed" };
    }
    if (result.value._tag === "loaded") pages += 1;
    if (result.value._tag === "noop") {
      // The rows can arrive after the load that brought them, and a snapshot that replaced the
      // conversation meanwhile makes the load a noop too.
      staleLoads += 1;
      if (staleLoads > MAX_STALE_LOADS) {
        const { hasMoreHistory } = registry.get(historyAtom);
        return { _tag: "failed", reason: hasMoreHistory ? "load-failed" : "missing" };
      }
    }
    if (result.value._tag === "busy") {
      await new Promise<void>((resolve) => {
        const stop = registry.subscribe(historyAtom, (history) => {
          if (history.loading) return;
          stop();
          resolve();
        });
        if (!registry.get(historyAtom).loading) {
          stop();
          resolve();
        }
      });
    }
  }
}

/**
 * Loads the bot's history until the message a conversation row knows by `sourceId` is in it, however
 * old it is. All of the history between is loaded, because the messages-only views draw no gap.
 */
export const findBotMessage = (
  source: BotHistorySource,
  sourceId: string,
): Promise<BotMessageSearch> =>
  searchBotHistory(source, (rows, history) => {
    const message = rows.find(
      ({ item }) => item.id === sourceId || ("messageId" in item && item.messageId === sourceId),
    )?.item;
    if (message !== undefined) return foundBotMessage(rows, message);
    // A jump in the timeline can leave a gap, which a load from the oldest row never fills.
    const gap = history.gaps?.[0];
    return gap
      ? { _tag: "load", gapSeamItemId: gap.seamItemId }
      : { _tag: "load", throughEntryId: sourceId };
  });
