import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  findBotReplySource,
  messageReplyOpening,
  responseContextRecord,
  type BotReplySource,
} from "@t3tools/client-runtime/message-reply";
import { botMessageSourceId } from "@t3tools/client-runtime/state/bot-work";

import * as Haptics from "expo-haptics";
import { type M, msg, useMessages } from "gt-react-native";
import { createContext, use, useState } from "react";
import { Pressable, View, type ColorValue, type DimensionValue } from "react-native";
import Animated from "react-native-reanimated";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { assistantCitationPlainText } from "../../lib/assistantCitationSelection";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import {
  isBotThreadId,
  MessageId,
  type EnvironmentId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ResponseContextRecord } from "@t3tools/contracts/composerContext";
import { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";

/** Starts a reply in the conversation's composer; only the bot's conversation sets it. */
export const StartReplyContext = createContext<((reply: ResponseContextRecord) => void) | null>(
  null,
);

/** Replies to one message. Renders nothing where the conversation takes no replies. */
export function ReplyToMessageButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  /** Absent until the server has stored the message; a reply names the stored one. */
  readonly itemId: TurnItemId | undefined;
  readonly author: "assistant" | "user";
  /** The message's Markdown, read when the reply starts. */
  readonly readText: () => string;
  /** Shows the words beside the icon, in the row a long press opens. */
  readonly labelled: boolean;
  readonly tintColor: ColorValue;
  readonly buttonSize: number;
  readonly iconSize: number;
  readonly onStarted?: (() => void) | undefined;
}) {
  const m = useMessages();
  const startReply = use(StartReplyContext);
  const { itemId } = props;
  if (startReply === null || itemId === undefined) return null;
  const label = m(msg("Reply to this message"));
  const onPress = () => {
    const text = props.readText();
    // A message of only an image or a diagram has no words of its own, so its source stands in.
    const opening =
      messageReplyOpening(assistantCitationPlainText(text, m)) ?? messageReplyOpening(text);
    if (opening === null) return;
    void Haptics.selectionAsync();
    startReply(
      responseContextRecord({
        citation: {
          version: 1,
          environmentId: props.environmentId,
          threadId: props.threadId,
          messageId: props.messageId,
          ...opening,
        },
        itemId,
        author: props.author,
      }),
    );
    props.onStarted?.();
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={10}
      onPress={onPress}
      className={
        props.labelled
          ? "mr-1 flex-row items-center gap-1.5 rounded-full border border-foreground-muted/50 px-3 py-1.5 active:opacity-60"
          : "items-center justify-center active:opacity-60"
      }
      style={
        props.labelled
          ? { minHeight: props.buttonSize }
          : { width: props.buttonSize, height: props.buttonSize }
      }
    >
      <SymbolView
        name="arrowshape.turn.up.left"
        size={props.iconSize}
        tintColor={props.tintColor}
        type="monochrome"
      />
      {props.labelled ? (
        <Text className="shrink font-t3-medium text-xs text-foreground">{label}</Text>
      ) : null}
    </Pressable>
  );
}

function replyTitle(reply: ResponseContextRecord, m: M): string {
  if (reply.author === "user") return m(msg("Replying to yourself"));
  if (isBotThreadId(reply.citation.threadId)) return m(msg("Replying to the bot"));
  return reply.subagents
    ? m(
        msg`Replying to ${{ titles: reply.subagents.map((subagent) => subagent.title).join(", ") }}`,
      )
    : m(msg({ context: "banner title; the message being replied to follows" })`Replying to`);
}

const replyExcerpt = (reply: ResponseContextRecord) =>
  reply.citation.text.replace(/\s+/g, " ").trim();

type ReplySourceFailure = Extract<BotReplySource, { _tag: "failed" }>["reason"];

const FAILURE_TEXT = {
  missing: msg("The original message is no longer available."),
  "load-failed": msg("Could not load the original message"),
  "other-device": msg("The original message is in the bot conversation on another device."),
} as const satisfies Record<ReplySourceFailure, unknown>;

/** The message a sent message replies to. Pressing it goes there, or says why it cannot. */
export function MessageReplyQuote(props: {
  readonly reply: ResponseContextRecord;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly maxWidth: DimensionValue;
}) {
  const { reply, environmentId, threadId } = props;
  const m = useMessages();
  const openLinkedThread = useOpenLinkedThread();
  const [locating, setLocating] = useState(false);
  const [failure, setFailure] = useState<ReplySourceFailure | null>(null);
  const title = replyTitle(reply, m);
  const excerpt = replyExcerpt(reply);
  const showSource = async () => {
    if (locating) return;
    const thread = scopeThreadRef(environmentId, threadId);
    if (!isBotThreadId(threadId)) {
      requestThreadMessageJump(scopedThreadKey(reply.citation), reply.citation.messageId);
      openLinkedThread(reply.citation);
      return;
    }
    setFailure(null);
    setLocating(true);
    const source = await findBotReplySource({
      registry: appAtomRegistry,
      details: environmentThreadDetails,
      loadEarlier: threadEnvironment.loadEarlierHistory,
      thread,
      reply,
    }).finally(() => setLocating(false));
    if (source._tag === "failed") {
      setFailure(source.reason);
      return;
    }
    requestThreadMessageJump(
      scopedThreadKey(thread),
      MessageId.make(botMessageSourceId(source.item)),
    );
  };
  return (
    <View className="mb-1 mt-2 items-end" style={{ maxWidth: props.maxWidth }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}: ${excerpt}`}
        accessibilityHint={m(msg("Go to the original message"))}
        accessibilityState={{ busy: locating }}
        onPress={() => void showSource()}
        className="min-h-11 max-w-full flex-row items-center gap-2.5 rounded-2xl border border-foreground-muted/50 px-3 py-2 active:opacity-60"
      >
        <ReplyMark locating={locating} />
        <View className="min-w-0 shrink">
          <Text className="font-t3-medium text-xs text-foreground">{title}</Text>
          <Text numberOfLines={2} className="text-xs text-foreground-muted">
            {excerpt}
          </Text>
        </View>
      </Pressable>
      {failure === null ? null : (
        <View className="mt-1 max-w-full flex-row items-center gap-1.5 px-1">
          <SymbolView
            name="exclamationmark.circle"
            size={13}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
          />
          <Text
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            className="shrink text-xs text-foreground-muted"
          >
            {m(FAILURE_TEXT[failure])}
          </Text>
        </View>
      )}
    </View>
  );
}

function ReplyMark(props: { readonly locating?: boolean }) {
  return (
    <View className="size-5 items-center justify-center">
      {props.locating ? (
        <AppActivityIndicator size="small" />
      ) : (
        <SymbolView
          name="arrowshape.turn.up.left"
          size={17}
          tintColorClassName="accent-foreground"
          type="monochrome"
        />
      )}
    </View>
  );
}

/** The message the draft replies to, above the composer's text, until it is sent or cancelled. */
export function ComposerReplyPreview(props: {
  readonly reply: ResponseContextRecord;
  readonly disabled: boolean;
  readonly onCancel: () => void;
}) {
  const m = useMessages();
  const title = replyTitle(props.reply, m);
  const excerpt = replyExcerpt(props.reply);
  return (
    <Animated.View
      className="px-2 pb-1 pt-2"
      entering={FadeIn.duration(160).reduceMotion(ReduceMotion.System)}
      exiting={FadeOut.duration(120).reduceMotion(ReduceMotion.System)}
    >
      <View className="flex-row items-center gap-2.5 rounded-2xl border border-foreground-muted/50 pl-3">
        <ReplyMark />
        <View
          accessible
          accessibilityLabel={`${title}: ${excerpt}`}
          accessibilityLiveRegion="polite"
          className="min-w-0 flex-1 py-2"
        >
          <Text numberOfLines={1} className="font-t3-medium text-xs text-foreground">
            {title}
          </Text>
          <Text numberOfLines={1} className="text-xs text-foreground-muted">
            {excerpt}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={m(msg("Cancel reply"))}
          hitSlop={6}
          disabled={props.disabled}
          onPress={props.onCancel}
          className="size-11 items-center justify-center active:opacity-60 disabled:opacity-40"
        >
          <SymbolView
            name="xmark"
            size={14}
            tintColorClassName="accent-foreground"
            type="monochrome"
          />
        </Pressable>
      </View>
    </Animated.View>
  );
}
