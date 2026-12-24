import {
  BOT_EMOTION_DOT_TONE,
  BOT_EMOTION_TEXT_TONE,
  type BotEmotionTone,
} from "@t3tools/client-runtime/bot-bubble-colors";

import type { BotSentMessageMeta } from "@t3tools/shared/toolOutput";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { BotEmotionLabel } from "@t3tools/contracts/baseSchemas";

const DOT_TONE_CLASS: Readonly<Record<BotEmotionTone, string>> = {
  muted: "bg-foreground-muted",
  secondary: "bg-foreground-secondary",
  emerald: "bg-adaptive-emerald-600-400",
  fuchsia: "bg-adaptive-fuchsia-600-300",
  sky: "bg-adaptive-sky-600-400",
  violet: "bg-adaptive-violet-600-400",
  warning: "bg-warning-foreground",
  amber: "bg-adaptive-amber-700-300",
  rose: "bg-adaptive-rose-600-400",
};

const TEXT_TONE_CLASS: Readonly<Record<BotEmotionTone, string>> = {
  muted: "text-foreground-muted",
  secondary: "text-foreground-secondary",
  emerald: "text-adaptive-emerald-600-400",
  fuchsia: "text-adaptive-fuchsia-600-300",
  sky: "text-adaptive-sky-600-400",
  violet: "text-adaptive-violet-600-400",
  warning: "text-warning-foreground",
  amber: "text-adaptive-amber-700-300",
  rose: "text-adaptive-rose-600-400",
};

const ICON_TONE_CLASS: Readonly<Record<BotEmotionTone, string>> = {
  muted: "accent-foreground-muted",
  secondary: "accent-foreground-secondary",
  emerald: "accent-adaptive-emerald-600-400",
  fuchsia: "accent-adaptive-fuchsia-600-300",
  sky: "accent-adaptive-sky-600-400",
  violet: "accent-adaptive-violet-600-400",
  warning: "accent-warning-foreground",
  amber: "accent-adaptive-amber-700-300",
  rose: "accent-adaptive-rose-600-400",
};

// The mark on a bubble's corner lies over the bubble's edge, so it has its own ground and outline.
const BADGE_TONE_CLASS: Readonly<Record<BotEmotionTone, string>> = {
  muted: "border-foreground-muted",
  secondary: "border-foreground-secondary",
  emerald: "border-adaptive-emerald-600-400",
  fuchsia: "border-adaptive-fuchsia-600-300",
  sky: "border-adaptive-sky-600-400",
  violet: "border-adaptive-violet-600-400",
  warning: "border-warning-foreground",
  amber: "border-adaptive-amber-700-300",
  rose: "border-adaptive-rose-600-400",
};

// A shape for each tone, so the tone does not rest on its color alone. Neutral stays a plain dot.
const EMOTION_ICON: Readonly<Record<Exclude<BotEmotionLabel, "neutral">, AppSymbolName>> = {
  happy: { ios: "face.smiling", android: "mood" },
  excited: "star",
  thinking: "ellipsis.bubble",
  surprised: "bolt",
  concerned: "exclamationmark.triangle",
  sad: "cloud",
  apologetic: "exclamationmark.circle",
};

export function botEmotionDotClassName(emotion: BotEmotionLabel | undefined): string {
  return DOT_TONE_CLASS[BOT_EMOTION_DOT_TONE[emotion ?? "neutral"]];
}

export function BotEmotionDotButton(props: {
  readonly meta: BotSentMessageMeta;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  /** Draws the mark as a badge for the corner of a bubble. */
  readonly badge?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  const emotion = props.meta.emotion ?? "neutral";
  const label = props.meta.emotion
    ? gt`Bot message tone: ${{ emotion: props.meta.emotion }}`
    : gt`Bot message details`;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: props.expanded }}
      hitSlop={10}
      onPress={props.onToggle}
      className={cn(
        "shrink-0 items-center justify-center rounded-full active:opacity-70",
        props.badge
          ? cn("size-6 border bg-screen", BADGE_TONE_CLASS[BOT_EMOTION_DOT_TONE[emotion]])
          : "size-5",
        props.className,
      )}
    >
      {emotion === "neutral" ? (
        <View
          className={cn(
            "size-1.5 rounded-full",
            botEmotionDotClassName(emotion),
            props.expanded && "scale-125",
          )}
        />
      ) : (
        <SymbolView
          name={EMOTION_ICON[emotion]}
          size={13}
          tintColorClassName={ICON_TONE_CLASS[BOT_EMOTION_DOT_TONE[emotion]]}
        />
      )}
    </Pressable>
  );
}

export function BotEmotionInspector(props: {
  readonly meta: BotSentMessageMeta;
  readonly className?: string;
}) {
  return (
    <View
      className={cn(
        "mt-1.5 self-start flex-row flex-wrap items-center gap-1 rounded-md border border-border bg-card px-2 py-0.5",
        props.className,
      )}
    >
      <Text className="font-mono text-2xs text-foreground-muted">send_message</Text>
      {props.meta.emotion !== undefined ? (
        <>
          <Text className="font-mono text-2xs text-foreground-muted">·</Text>
          <Text className="font-mono text-2xs text-foreground-muted">
            emotion:{" "}
            <Text
              className={cn(
                "font-mono text-2xs",
                TEXT_TONE_CLASS[BOT_EMOTION_TEXT_TONE[props.meta.emotion]],
              )}
            >
              {props.meta.emotion}
            </Text>
          </Text>
        </>
      ) : null}
      <Text className="font-mono text-2xs text-foreground-muted">·</Text>
      <Text className="font-mono text-2xs text-foreground-muted">
        final: {props.meta.final ? "true" : "false"}
      </Text>
    </View>
  );
}
