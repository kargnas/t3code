import {
  hasBotMessageReaction,
  MORE_REACTION_EMOJI,
  QUICK_REACTION_EMOJI,
  shownBotMessageReactions,
} from "@t3tools/shared/botMessageReactions";
import * as Haptics from "expo-haptics";
import { msg, useMessages } from "gt-react-native";
import { createContext, Fragment, use, useState } from "react";
import { Platform, Pressable, View, type ColorValue } from "react-native";
import Animated from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { useReduceMotionEnabled } from "../../lib/appState";
import type { BotMessageReaction, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { css } from "react-native-reanimated";

type Reactions = ReadonlyArray<BotMessageReaction> | undefined;

/**
 * Puts the user's reaction on a message of the bot, or takes it off when `removed`. Only the
 * bot's conversation sets it; other threads only show reactions.
 */
export const ReactToMessageContext = createContext<
  ((itemId: TurnItemId, emoji: string, removed: boolean) => void) | null
>(null);

const MORE_ACTION_ID = "more";
const STICKER_SIZE = 30;
// How far a corner sticker lies above and left of the corner it is on.
const STICKER_RISE = 21;
const STICKER_OVERHANG = 10;
const STICKER_TILTS = ["-9deg", "7deg", "-4deg"] as const;
const STICKER_EDGE = "rgba(255, 255, 255, 0.95)";
const edgeShadow = (offsetX: number, offsetY: number) => ({
  dropShadow: { offsetX, offsetY, standardDeviation: 0, color: STICKER_EDGE },
});
const STICKER_STYLE = {
  width: STICKER_SIZE,
  height: STICKER_SIZE,
  alignItems: "center",
  justifyContent: "center",
} as const;
const STICKER_PAPER_STYLE = {
  // Android clips a filtered view to its own box, so this one is larger than the sticker.
  width: STICKER_SIZE + 8,
  height: STICKER_SIZE + 8,
  alignItems: "center",
  justifyContent: "center",
  // Four hard shadows cut a paper edge around the emoji's own shape; the fifth lifts it off the
  // bubble. Only Android draws drop shadows, from version 12.
  ...(Platform.OS === "android"
    ? {
        filter: [
          edgeShadow(1.5, 0),
          edgeShadow(-1.5, 0),
          edgeShadow(0, 1.5),
          edgeShadow(0, -1.5),
          {
            dropShadow: {
              offsetX: 0,
              offsetY: 2,
              standardDeviation: 1,
              color: "rgba(0, 0, 0, 0.3)",
            },
          },
        ],
      }
    : null),
} as const;
const STICKER_GLYPH_STYLE = {
  fontSize: 24,
  lineHeight: STICKER_SIZE,
  textAlign: "center",
  includeFontPadding: false,
} as const;
const edgeTextShadow = (width: number, height: number) => ({
  textShadowColor: STICKER_EDGE,
  textShadowOffset: { width, height },
  textShadowRadius: 0,
});
const STICKER_GLYPH_UNDERLAY_PLACE = {
  position: "absolute",
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
} as const;
// iOS has no drop shadow filter and a text takes one shadow, so copies of the glyph under it draw
// the same lift and paper edge, one shadow each.
const STICKER_GLYPH_UNDERLAY_STYLES = (
  Platform.OS === "ios"
    ? [
        {
          textShadowColor: "rgba(0, 0, 0, 0.3)",
          textShadowOffset: { width: 0, height: 3.5 },
          textShadowRadius: 2,
        },
        edgeTextShadow(1.5, 0),
        edgeTextShadow(-1.5, 0),
        edgeTextShadow(0, 1.5),
        edgeTextShadow(0, -1.5),
      ]
    : []
).map((shadow) => ({ ...STICKER_GLYPH_STYLE, ...STICKER_GLYPH_UNDERLAY_PLACE, ...shadow }));
const STICKER_OVERLAP_STYLE = { marginLeft: -5 } as const;
const CORNER_STYLE = {
  position: "absolute",
  top: -STICKER_RISE,
  left: -STICKER_OVERHANG,
  flexDirection: "row",
  alignItems: "flex-end",
} as const;
// Both insets give the row the width of its shape whatever sized that shape; a percentage would
// resolve only under a shape that was laid out at a known width. The spacer keeps stickers that
// fit at the corner, and has nothing left to give once they do not.
const CORNER_AT_END_STYLE = {
  ...CORNER_STYLE,
  right: STICKER_OVERHANG,
  justifyContent: "flex-end",
} as const;
const CORNER_AT_END_SPACER_STYLE = { flexGrow: 1 } as const;
const ROW_STYLE = {
  flexDirection: "row",
  flexWrap: "wrap",
  alignItems: "flex-end",
  marginBottom: 4,
} as const;
const STICKER_ROOM_STYLE = { marginTop: 16 } as const;
const BOT_MARK_STYLE = { width: 15, height: 15, marginLeft: -6, marginBottom: -2 } as const;

// The sticker comes down on its message once: larger from above, pressed in, then flat. Its own
// style is the first keyframe, for the frame before the animation starts.
const STICKER_STAMP_STYLE = {
  opacity: 0,
  animationName: css.keyframes({
    from: { opacity: 0, transform: [{ translateY: -8 }, { scale: 1.9 }] },
    "45%": { opacity: 1, transform: [{ translateY: 0 }, { scale: 0.88 }] },
    "75%": { opacity: 1, transform: [{ translateY: 0 }, { scale: 1.07 }] },
    to: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] },
  }),
  animationDuration: 360,
  animationTimingFunction: "ease-out",
  animationFillMode: "forwards",
} as const;

// Taking a reaction off and putting it back makes a new record, which lands again.
const arrivalKey = (reaction: BotMessageReaction) =>
  `${reaction.by}:${reaction.emoji}:${reaction.at}`;

/** The room a bubble leaves above itself for the stickers that lie across its corner. */
export const messageReactionStickerRoom = (reactions: Reactions) =>
  shownBotMessageReactions(reactions).length > 0 ? STICKER_ROOM_STYLE : null;

/**
 * The emoji on a message, as stickers. The bot's end with a bot mark, and the user's own comes off
 * with a press. `corner` lays them across the top-left corner of the view they are in, which
 * leaves `messageReactionStickerRoom` above itself; `row` is a line of its own, for text that
 * has no bubble.
 */
export function MessageReactionStickers(props: {
  readonly reactions: Reactions;
  /** The stored message the user's reactions are on; absent where they cannot be taken off. */
  readonly itemId: TurnItemId | undefined;
  readonly placement: "corner" | "row";
  /**
   * For a shape at the end of its row: stickers that do not fit across it run on past its start,
   * where the row has room, and not past its end.
   */
  readonly end?: boolean;
}) {
  const m = useMessages();
  const react = use(ReactToMessageContext);
  const reduceMotion = useReduceMotionEnabled();
  // A sticker the message was drawn with stays still; one put on afterwards lands.
  const [drawnWith] = useState(
    () => new Set(shownBotMessageReactions(props.reactions).map(arrivalKey)),
  );
  const shown = shownBotMessageReactions(props.reactions);
  if (shown.length === 0) return null;
  const { itemId } = props;
  const lastByBot = shown.findLastIndex((reaction) => reaction.by === "bot");
  return (
    <View
      pointerEvents="box-none"
      style={props.placement === "row" ? ROW_STYLE : props.end ? CORNER_AT_END_STYLE : CORNER_STYLE}
    >
      {shown.map((reaction, index) => {
        const { emoji } = reaction;
        const label =
          reaction.by === "user"
            ? m(msg`You reacted with ${{ emoji }}`)
            : m(msg`The bot reacted with ${{ emoji }}`);
        const tilt = {
          transform: [{ rotate: STICKER_TILTS[index % STICKER_TILTS.length]! }],
        };
        const glyph = (
          <View style={STICKER_PAPER_STYLE}>
            <View>
              {STICKER_GLYPH_UNDERLAY_STYLES.map((style, layer) => (
                // oxlint-disable-next-line react/no-array-index-key -- the layers never reorder
                <Text key={layer} allowFontScaling={false} style={style}>
                  {emoji}
                </Text>
              ))}
              <Text allowFontScaling={false} style={STICKER_GLYPH_STYLE}>
                {emoji}
              </Text>
            </View>
          </View>
        );
        return (
          <Fragment key={`${reaction.by}:${emoji}`}>
            <Animated.View
              style={[
                index > 0 ? STICKER_OVERLAP_STYLE : null,
                !reduceMotion && !drawnWith.has(arrivalKey(reaction)) ? STICKER_STAMP_STYLE : null,
              ]}
            >
              {reaction.by === "user" && react !== null && itemId !== undefined ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  accessibilityHint={m(msg("Removes your reaction"))}
                  hitSlop={8}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    react(itemId, emoji, true);
                  }}
                  className="active:opacity-60"
                  style={[STICKER_STYLE, tilt]}
                >
                  {glyph}
                </Pressable>
              ) : (
                <View
                  accessible
                  accessibilityRole="image"
                  accessibilityLabel={label}
                  style={[STICKER_STYLE, tilt]}
                >
                  {glyph}
                </View>
              )}
            </Animated.View>
            {index === lastByBot ? (
              <View
                accessible={false}
                importantForAccessibility="no-hide-descendants"
                className="z-10 items-center justify-center rounded-full border border-foreground-muted bg-screen"
                style={BOT_MARK_STYLE}
              >
                <SymbolView name="robot" size={10} tintColorClassName="accent-foreground" />
              </View>
            ) : null}
          </Fragment>
        );
      })}
      {props.placement === "corner" && props.end ? (
        <View style={CORNER_AT_END_SPACER_STYLE} />
      ) : null}
    </View>
  );
}

/** Opens the emoji to react with. Renders nothing where the conversation takes no reactions. */
export function ReactToMessageButton(props: {
  /** Absent on a message that takes no reaction yet. */
  readonly itemId: TurnItemId | undefined;
  readonly reactions: Reactions;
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
        className="items-center justify-center"
        style={{ width: props.buttonSize, height: props.buttonSize }}
      >
        <SymbolView
          name="face.smiling"
          size={props.iconSize}
          tintColor={props.tintColor}
          type="monochrome"
        />
      </View>
    </Menu>
  );
}
