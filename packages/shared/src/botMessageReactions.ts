import type { BotMessageReaction } from "@t3tools/contracts/baseSchemas";

/** The bot's own way to put an emoji on a message of the user. */
export const SEND_REACTION_TOOL_NAME = "send_reaction";

export const MAX_BOT_MESSAGE_REACTIONS = 20;

/** Offered first when the user reacts to a message. */
// Six rows and "More" fit the floating bot's menu at the panel's default height.
export const QUICK_REACTION_EMOJI = ["👍", "❤️", "😂", "🙏", "👀", "✅"] as const;

export const MORE_REACTION_EMOJI = [
  "👌",
  "🎉",
  "😀",
  "😊",
  "😍",
  "🥰",
  "😎",
  "🤔",
  "😮",
  "😢",
  "😭",
  "😡",
  "🥳",
  "🤯",
  "😴",
  "🙌",
  "👏",
  "💪",
  "🤝",
  "🙇",
  "🤞",
  "👎",
  "🔥",
  "✨",
  "⭐",
  "💯",
  "💡",
  "🚀",
  "🎯",
  "🏆",
  "🍀",
  "☕",
  "🍻",
  "🌈",
  "❓",
  "❗",
  "⚠️",
  "⛔",
  "⏳",
  "🐛",
  "🔧",
  "📌",
] as const;

// "❤" and "❤️" are one emoji written without and with its variation selector.
const reactionKey = (reaction: Pick<BotMessageReaction, "emoji" | "by">) =>
  `${reaction.by}:${reaction.emoji.replaceAll("\uFE0F", "")}`;

/**
 * `current` with `incoming` put in, or null when that changes nothing. Per emoji and author the
 * newest record stays, and at the same time a removal does, so every device ends with the same
 * reactions whatever the order the records arrive in.
 */
export function mergeBotMessageReactions(
  current: ReadonlyArray<BotMessageReaction> | undefined,
  incoming: ReadonlyArray<BotMessageReaction>,
): ReadonlyArray<BotMessageReaction> | null {
  const merged = new Map((current ?? []).map((reaction) => [reactionKey(reaction), reaction]));
  let changed = false;
  for (const reaction of incoming) {
    const key = reactionKey(reaction);
    const known = merged.get(key);
    if (
      known !== undefined &&
      (known.at > reaction.at ||
        (known.at === reaction.at && (known.removed === true || reaction.removed !== true)))
    ) {
      continue;
    }
    merged.set(key, reaction);
    changed = true;
  }
  return changed ? [...merged.values()] : null;
}

/** The reactions a message shows, oldest first. */
export function shownBotMessageReactions(
  reactions: ReadonlyArray<BotMessageReaction> | undefined,
): ReadonlyArray<BotMessageReaction> {
  if (reactions === undefined || reactions.length === 0) return [];
  return reactions
    .filter((reaction) => reaction.removed !== true)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** Whether `emoji` already shows on a message as a reaction of `by`. */
export function hasBotMessageReaction(
  reactions: ReadonlyArray<BotMessageReaction> | undefined,
  reaction: Pick<BotMessageReaction, "emoji" | "by">,
): boolean {
  const key = reactionKey(reaction);
  return (reactions ?? []).some((known) => known.removed !== true && reactionKey(known) === key);
}
