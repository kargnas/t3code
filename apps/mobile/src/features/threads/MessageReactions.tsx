import type { BotMessageReaction, TurnItemId } from "@t3tools/contracts";
import {
  hasBotMessageReaction,
  MORE_REACTION_EMOJI,
  QUICK_REACTION_EMOJI,
  shownBotMessageReactions,
} from "@t3tools/shared/botMessageReactions";
import * as Haptics from "expo-haptics";
import { msg, useMessages } from "gt-react-native";
import { createContext, use } from "react";
import { Pressable, View, type ColorValue } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";

type Reactions = ReadonlyArray<BotMessageReaction> | undefined;

/**
 * Puts the user's reaction on a message of the bot, or takes it off when `removed`. Only the
 * bot's conversation sets it; other threads only show reactions.
 */
export const ReactToMessageContext = createContext<
  ((itemId: TurnItemId, emoji: string, removed: boolean) => void) | null
>(null);

const MORE_ACTION_ID = "more";
const CHIP_CLASS_NAME =
  "min-h-7 min-w-9 items-center justify-center rounded-full border border-foreground-muted/50 px-2";

/** The emoji under a message. The user's own comes off with a press. */
export function MessageReactionChips(props: {
  readonly reactions: Reactions;
  /** The stored message the user's reactions are on; absent where they cannot be taken off. */
  readonly itemId: TurnItemId | undefined;
  readonly align?: "end";
}) {
  const m = useMessages();
  const react = use(ReactToMessageContext);
  const shown = shownBotMessageReactions(props.reactions);
  if (shown.length === 0) return null;
  const { itemId } = props;
  return (
    <View className={cn("mt-1 flex-row flex-wrap gap-1", props.align === "end" && "justify-end")}>
      {shown.map((reaction) => {
        const { emoji } = reaction;
        const key = `${reaction.by}:${emoji}`;
        const label =
          reaction.by === "user"
            ? m(msg`You reacted with ${{ emoji }}`)
            : m(msg`The bot reacted with ${{ emoji }}`);
        return reaction.by === "user" && react !== null && itemId !== undefined ? (
          <Pressable
            key={key}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint={m(msg("Removes your reaction"))}
            hitSlop={8}
            onPress={() => {
              void Haptics.selectionAsync();
              react(itemId, emoji, true);
            }}
            className={cn(CHIP_CLASS_NAME, "active:opacity-60")}
          >
            <Text className="text-sm">{emoji}</Text>
          </Pressable>
        ) : (
          <View
            key={key}
            accessible
            accessibilityRole="image"
            accessibilityLabel={label}
            className={CHIP_CLASS_NAME}
          >
            <Text className="text-sm">{emoji}</Text>
          </View>
        );
      })}
    </View>
  );
}

/** Opens the emoji to react with. Renders nothing where the conversation takes no reactions. */
export function ReactToMessageButton(props: {
  /** Absent on a message that takes no reaction yet. */
  readonly itemId: TurnItemId | undefined;
  readonly reactions: Reactions;
  /** Shows the words beside the icon, in the row a long press opens. */
  readonly labelled: boolean;
  readonly tintColor: ColorValue;
  readonly buttonSize: number;
  readonly iconSize: number;
  readonly onReacted?: (() => void) | undefined;
}) {
  const m = useMessages();
  const react = use(ReactToMessageContext);
  const { itemId, reactions } = props;
  if (react === null || itemId === undefined) return null;
  const label = m(msg("Add a reaction"));
  const action = (emoji: string) => ({
    id: emoji,
    title: emoji,
    ...(hasBotMessageReaction(reactions, { emoji, by: "user" }) ? { state: "on" as const } : {}),
  });
  return (
    <Menu
      actions={[
        ...QUICK_REACTION_EMOJI.map(action),
        {
          id: MORE_ACTION_ID,
          title: m(msg({ context: "more emoji to react with" })`More`),
          subactions: MORE_REACTION_EMOJI.map(action),
        },
      ]}
      onPressAction={({ nativeEvent }) => {
        const emoji = nativeEvent.event;
        if (emoji === MORE_ACTION_ID) return;
        void Haptics.selectionAsync();
        react(itemId, emoji, hasBotMessageReaction(reactions, { emoji, by: "user" }));
        props.onReacted?.();
      }}
    >
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={10}
        className={
          props.labelled
            ? "mr-1 flex-row items-center gap-1.5 rounded-full border border-foreground-muted/50 px-3 py-1.5"
            : "items-center justify-center"
        }
        style={
          props.labelled
            ? { minHeight: props.buttonSize }
            : { width: props.buttonSize, height: props.buttonSize }
        }
      >
        <SymbolView
          name="face.smiling"
          size={props.iconSize}
          tintColor={props.tintColor}
          type="monochrome"
        />
        {props.labelled ? (
          <Text className="shrink font-t3-medium text-xs text-foreground">{label}</Text>
        ) : null}
      </View>
    </Menu>
  );
}
