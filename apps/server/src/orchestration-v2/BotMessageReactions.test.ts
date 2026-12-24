import { shownBotMessageReactions } from "@t3tools/shared/botMessageReactions";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { makeRun, makeThread, runEvent } from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as BotMessageReactions from "./BotMessageReactions.ts";
import * as EventSink from "./EventSink.ts";
import { importedMessageEvents } from "./importedHistory.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import {
  botThreadId,
  EnvironmentId,
  EventId,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";

const threadId = botThreadId(EnvironmentId.make("env-reactions"));

const layer = BotMessageReactions.layer.pipe(
  Layer.provideMerge(ThreadCommandExecutor.layer),
  Layer.provideMerge(makePersistenceLayers().layerAll),
);

/** One message of the bot conversation, written at `second` in run `run`. */
const say = Effect.fn("test.say")(function* (input: {
  readonly second: number;
  readonly run: number;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly steer?: boolean;
}) {
  const sink = yield* EventSink.EventSinkV2;
  const runId = RunId.make(`run:${input.run}`);
  const events = importedMessageEvents({
    prefix: "test",
    threadId,
    index: input.second,
    message: {
      role: input.role,
      text: input.text,
      createdAt: DateTime.formatIso(DateTime.makeUnsafe(input.second * 1000)),
    },
  }).map((event): OrchestrationV2DomainEvent => {
    if (event.type === "message.updated") {
      return { ...event, runId, payload: { ...event.payload, runId } };
    }
    if (event.type !== "turn-item.updated") return event;
    return {
      ...event,
      runId,
      payload:
        event.payload.type === "user_message" && input.steer === true
          ? { ...event.payload, runId, inputIntent: "steer" }
          : { ...event.payload, runId },
    };
  });
  yield* sink.write({ events });
  const suffix = String(input.second).padStart(6, "0");
  return {
    itemId: TurnItemId.make(`test:turn-item:${threadId}:${suffix}`),
    messageId: MessageId.make(`${threadId}:${suffix}`),
    runId,
  };
});

const seedThread = Effect.gen(function* () {
  const sink = yield* EventSink.EventSinkV2;
  const start = DateTime.makeUnsafe(0);
  yield* sink.write({
    events: [
      {
        id: EventId.make("thread"),
        type: "thread.created",
        threadId,
        occurredAt: start,
        payload: makeThread(threadId, start),
      },
      ...[1, 2, 3].map((run) =>
        runEvent(
          `run:${run}`,
          "run.created",
          makeRun(threadId, RunId.make(`run:${run}`), start, { ordinal: run }),
        ),
      ),
    ],
  });
});

const shownOn = (itemId: TurnItemId) =>
  ProjectionStore.ProjectionStoreV2.pipe(
    Effect.flatMap((store) => store.getTurnItem({ threadId, itemId })),
    Effect.map((item) =>
      shownBotMessageReactions(item?.reactions).map(({ emoji, by }) => `${by} ${emoji}`),
    ),
  );

it.effect("puts the bot's emoji on the user messages of its turn, one per emoji", () =>
  Effect.gen(function* () {
    const reactions = yield* BotMessageReactions.BotMessageReactions;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* seedThread;
    const first = yield* say({ second: 1, run: 1, role: "user", text: "배포 스크립트 좀 봐줘" });
    const steered = yield* say({
      second: 2,
      run: 1,
      role: "user",
      text: "로그도 같이 확인해줘",
      steer: true,
    });
    const before = (yield* store.getThreadShell(threadId))?.updatedAt;
    const react = (emoji: string, target: BotMessageReactions.BotReactionTarget) =>
      reactions.sendFromBot({ threadId, runId: first.runId, emoji, target });

    yield* TestClock.setTime(3000);
    expect(yield* react("👌", "turn_start")).toEqual({
      itemId: first.itemId,
      messageExcerpt: "배포 스크립트 좀 봐줘",
    });
    yield* TestClock.setTime(3500);
    yield* react("👌", "turn_start");
    expect(yield* shownOn(first.itemId)).toEqual(["bot 👌"]);

    // The message that arrived mid-turn is reached without its id, then nothing is left.
    expect((yield* react("👀", "latest_unreacted")).itemId).toBe(steered.itemId);
    expect(yield* Effect.flip(react("👀", "latest_unreacted"))).toMatchObject({
      reason: "message_unavailable",
    });
    yield* react("✅", "latest");
    expect(yield* shownOn(steered.itemId)).toEqual(["bot 👀", "bot ✅"]);

    expect(yield* Effect.flip(react("ok", "turn_start"))).toMatchObject({
      reason: "invalid_emoji",
    });
    // A reaction is no activity of the conversation.
    expect((yield* store.getThreadShell(threadId))?.updatedAt).toEqual(before);
  }).pipe(Effect.provide(layer)),
);

it.effect("tells the bot once what the user reacted to since their previous turn", () =>
  Effect.gen(function* () {
    const reactions = yield* BotMessageReactions.BotMessageReactions;
    yield* seedThread;
    const asked = yield* say({ second: 1, run: 1, role: "user", text: "배포 스크립트 좀 봐줘" });
    const reply = yield* say({
      second: 2,
      run: 1,
      role: "assistant",
      text: "확인했고\n재시도 로직을 고쳤어요.",
    });
    const set = (emoji: string, removed = false) =>
      reactions.set({ threadId, itemId: reply.itemId, emoji, by: "user", removed });

    yield* TestClock.setTime(3000);
    yield* set("👍");
    yield* TestClock.setTime(3500);
    yield* set("🎉");
    yield* TestClock.setTime(3600);
    yield* set("🎉", true);
    expect(yield* shownOn(reply.itemId)).toEqual(["user 👍"]);

    // Another device sends its whole list: the newest record is held here, an older one is new.
    const at = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));
    yield* BotMessageReactions.mergeIntoMessages(
      {
        store: yield* ProjectionStore.ProjectionStoreV2,
        sink: yield* EventSink.EventSinkV2,
        commands: yield* ThreadCommandExecutor.ThreadCommandExecutor,
      },
      {
        threadId,
        entries: [
          {
            itemId: reply.itemId,
            reactions: [
              { emoji: "👍", by: "user", at: at(3000) },
              { emoji: "🙏", by: "user", at: at(2500) },
            ],
          },
        ],
      },
    );
    expect(yield* shownOn(reply.itemId)).toEqual(["user 🙏", "user 👍"]);

    // Only the bot's own messages take the user's reaction, and only in the bot conversation.
    expect(
      yield* Effect.flip(
        reactions.set({ threadId, itemId: asked.itemId, emoji: "👍", by: "user" }),
      ),
    ).toMatchObject({ reason: "message_unavailable" });
    expect(
      yield* Effect.flip(
        reactions.set({
          threadId: ThreadId.make("thread:other"),
          itemId: reply.itemId,
          emoji: "👍",
          by: "user",
        }),
      ),
    ).toMatchObject({ reason: "not_bot_conversation" });

    // A message sent into a running turn carries no note, so it does not use the reaction up.
    yield* say({ second: 4, run: 1, role: "user", text: "하나만 더", steer: true });
    // The event log keeps only a day, and the user may write the next message later than that.
    const sql = yield* SqlClient.SqlClient;
    yield* sql`DELETE FROM orchestration_events WHERE event_id LIKE 'bot-reaction:%'`;
    const next = yield* say({ second: 5, run: 2, role: "user", text: "고마워" });
    const notice = yield* reactions.userNotice({ threadId, messageId: next.messageId });
    expect(notice.split("\n").slice(1)).toEqual([
      '🙏 on "확인했고 재시도 로직을 고쳤어요."',
      '👍 on "확인했고 재시도 로직을 고쳤어요."',
    ]);

    const later = yield* say({ second: 6, run: 3, role: "user", text: "다음 작업" });
    expect(yield* reactions.userNotice({ threadId, messageId: later.messageId })).toBe("");
  }).pipe(Effect.provide(layer)),
);
