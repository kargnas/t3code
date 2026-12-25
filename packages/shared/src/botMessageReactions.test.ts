import { describe, expect, it } from "vite-plus/test";

import {
  hasBotMessageReaction,
  mergeBotMessageReactions,
  shownBotMessageReactions,
} from "./botMessageReactions.ts";
import type { BotMessageReaction } from "@t3tools/contracts/baseSchemas";

const at = (second: number) => `2026-12-23T10:00:0${second}.000Z`;
const merged = (current: ReadonlyArray<BotMessageReaction>, incoming: BotMessageReaction[]) =>
  mergeBotMessageReactions(current, incoming) ?? current;

describe("mergeBotMessageReactions", () => {
  it("ends with the same reactions on both devices whatever order the records arrive in", () => {
    const added: BotMessageReaction = { emoji: "👍", by: "user", at: at(1) };
    const removed: BotMessageReaction = { emoji: "👍", by: "user", at: at(2), removed: true };
    const fromBot: BotMessageReaction = { emoji: "👍", by: "bot", at: at(3) };

    const one = merged(merged([], [added, fromBot]), [removed]);
    const other = merged(merged([], [removed]), [fromBot, added]);

    expect(shownBotMessageReactions(one)).toEqual([fromBot]);
    expect(shownBotMessageReactions(other)).toEqual([fromBot]);
    // A record that is already known, or older than what is known, changes nothing.
    expect(mergeBotMessageReactions(one, [added, removed, fromBot])).toBeNull();
    // The same emoji put on again after its removal shows again.
    const again: BotMessageReaction = { emoji: "👍", by: "user", at: at(4) };
    expect(shownBotMessageReactions(merged(one, [again]))).toEqual([fromBot, again]);
  });

  it("keeps one reaction for an emoji written with and without its variation selector", () => {
    const reactions = merged(
      [{ emoji: "❤️", by: "bot", at: at(1) }],
      [{ emoji: "❤", by: "bot", at: at(2) }],
    );
    expect(shownBotMessageReactions(reactions)).toHaveLength(1);
    expect(hasBotMessageReaction(reactions, { emoji: "❤️", by: "bot" })).toBe(true);
    expect(hasBotMessageReaction(reactions, { emoji: "❤️", by: "user" })).toBe(false);
  });
});
