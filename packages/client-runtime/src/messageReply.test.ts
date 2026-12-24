import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";

import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import {
  findBotReplySource,
  messageReplyOpening,
  responseContextRecord,
  splitMessageReply,
  userMessageReplyText,
  withReplyReference,
} from "./messageReply.ts";
import { EnvironmentId, MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

const thread = {
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make("bot-local"),
};

const replyTo = (messageId: string, text: string, author?: "user") =>
  responseContextRecord({
    citation: {
      version: 1,
      ...thread,
      messageId: MessageId.make(messageId),
      ...messageReplyOpening(text)!,
    },
    itemId: TurnItemId.make(`item:${messageId}`),
    ...(author ? { author } : {}),
  });

describe("message replies", () => {
  it("cuts a long message without splitting an emoji, and says more follows", () => {
    const opening = messageReplyOpening(`  ${"가".repeat(299)}😀 and the rest`)!;
    expect(opening.text).toBe("가".repeat(299));
    expect(opening.suffix).not.toBe("");
    expect(messageReplyOpening(" \n ")).toBeNull();
  });

  it("takes the reply back out of the text it was sent with", () => {
    const reply = replyTo("m1", "Which day [works]?", "user");
    const other = replyTo("m2", "Removed quote");
    const sent = withReplyReference("Friday", reply);
    expect(splitMessageReply(sent, [other, reply])).toEqual({ reply, text: "Friday" });
    expect(withReplyReference(sent, reply)).toBe(sent);
    // An older server drops the record, and the text keeps its readable link.
    expect(splitMessageReply(sent, [])).toEqual({ reply: null, text: sent });
  });

  it("keeps the reference and the text's own Markdown from breaking each other", () => {
    const reply = replyTo("m1", "Run `vp test --watch` and wait for $5 to clear `twice`", "user");
    expect(reply.label).not.toMatch(/[`$]/);
    const list = "1. first\n2. second";
    const sent = withReplyReference(list, reply);
    expect(sent.endsWith(`)\n\n${list}`)).toBe(true);
    expect(splitMessageReply(sent, [reply])).toEqual({ reply, text: list });
  });
});

describe("userMessageReplyText", () => {
  it("quotes what the user wrote, not the links that carry its chips", () => {
    const reply = replyTo("m1", "Which day?");
    expect(
      userMessageReplyText({
        text: withReplyReference("See ![plan.png](t3-context://v1/image/image_1) first", reply),
        context: { version: 1, records: [reply] },
      }),
    ).toBe("See plan.png first");
    expect(
      userMessageReplyText({
        text: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
        attachments: [{ name: "a.png" }, { name: "b.pdf" }],
      }),
    ).toBe("a.png, b.pdf");
  });
});

describe("findBotReplySource", () => {
  const row = (id: string) => ({
    item: { id: `item:${id}`, type: "user_message", messageId: id, text: id },
  });
  type Loaded = { readonly _tag: "loaded" | "noop" | "error" };

  function conversation(
    pages: ReadonlyArray<ReadonlyArray<string>>,
    end: Loaded,
    hasMoreHistory = false,
  ) {
    const registry = AtomRegistry.make();
    const rowsAtom = Atom.make([row("newest")]).pipe(Atom.keepAlive);
    const historyAtom = Atom.make({ hasMoreHistory, loading: false }).pipe(Atom.keepAlive);
    let page = 0;
    const find = (reply = replyTo("old", "old text")) =>
      findBotReplySource({
        registry,
        details: {
          timelineVisibleTurnItemsAtom: () => rowsAtom,
          historyAtom: () => historyAtom,
        } as never,
        loadEarlier: {
          label: "load",
          run: () => {
            const next = pages[page++];
            if (next === undefined) return Effect.succeed(end);
            registry.set(rowsAtom, [...next.map(row), ...registry.get(rowsAtom)]);
            return Effect.succeed({ _tag: "loaded" });
          },
        } as never,
        thread,
        reply,
      });
    return { find };
  }

  it("loads older history until the message is in it", async () => {
    const { find } = conversation([["b"], ["old", "a"]], { _tag: "noop" });
    expect(await find()).toMatchObject({ _tag: "found", item: { id: "item:old" } });
  });

  it("says why it cannot go to the message", async () => {
    expect(await conversation([["a"]], { _tag: "noop" }).find()).toEqual({
      _tag: "failed",
      reason: "missing",
    });
    expect(await conversation([], { _tag: "error" }).find()).toEqual({
      _tag: "failed",
      reason: "load-failed",
    });
    // A noop while older history remains is a replaced snapshot, never proof the message is gone.
    expect(await conversation([], { _tag: "noop" }, true).find()).toEqual({
      _tag: "failed",
      reason: "load-failed",
    });
    const reply = replyTo("old", "old text");
    const synced = {
      ...reply,
      citation: { ...reply.citation, threadId: ThreadId.make("bot-laptop") },
    };
    expect(await conversation([], { _tag: "noop" }).find(synced)).toEqual({
      _tag: "failed",
      reason: "other-device",
    });
  });
});
