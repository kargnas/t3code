import type { OrchestrationV2TurnItem, ScopedThreadRef } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";

import { runAtomCommand } from "./runtime.ts";
import type { createThreadEnvironmentAtoms } from "./threadCommands.ts";
import type { createEnvironmentThreadDetailAtoms } from "./threadDetail.ts";
import { botReplyAssistantItemIdBySentItemId } from "./turnItemPresentation.ts";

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
  const settledId = botReplyAssistantItemIdBySentItemId(rows).get(message.id);
  return { _tag: "found", item: rows.find(({ item }) => item.id === settledId)?.item ?? message };
}

/** The gap that opens right after `rows[index]`, which can hold the rows that came next. */
export function botHistoryGapAfter(rows: BotRows, index: number, history: BotHistory) {
  const row = rows[index]?.item;
  const next = rows[index + 1]?.item;
  return row === undefined
    ? undefined
    : history.gaps?.find(
        (gap) =>
          gap.afterOrdinal >= row.ordinal &&
          (next === undefined || gap.afterOrdinal < next.ordinal),
      );
}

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
    if (next._tag === "missing" || pages === maxPages) {
      // Without a row the conversation itself is not loaded, which proves nothing.
      return { _tag: "failed", reason: rows.length === 0 ? "load-failed" : "missing" };
    }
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
      if (!registry.get(historyAtom).hasMoreHistory) return { _tag: "failed", reason: "missing" };
      // A snapshot that replaced the conversation meanwhile makes the load a noop too.
      staleLoads += 1;
      if (staleLoads > MAX_STALE_LOADS) return { _tag: "failed", reason: "load-failed" };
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
