import { isBotThreadId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";

export const BOT_SYNC_POLICY_FILE = "bot-sync.jsonc";

const makeLease = (end: number) => {
  let until = end;
  return {
    isOver: (threadId: ThreadId): Effect.Effect<boolean> =>
      isBotThreadId(threadId)
        ? Effect.map(Clock.currentTimeMillis, (now) => now >= until)
        : Effect.succeed(false),
    setUntil: (next: number): Effect.Effect<void> => Effect.sync(() => void (until = next)),
  };
};

/**
 * How long this machine may start runs of its bot. One of two machines that share a bot renews its
 * lease while it leads. So the lease is over on standby, during a move, and after a start or a sleep,
 * when the other machine may have taken over. The bot's messages then wait in the queue, and its
 * routines stay due.
 */
export class BotLease extends Context.Reference<ReturnType<typeof makeLease>>(
  "t3/orchestration-v2/BotLease",
  { defaultValue: () => makeLease(Infinity) },
) {}

export const layer = Layer.effect(
  BotLease,
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sharesBot = yield* fs.exists(path.join(stateDir, BOT_SYNC_POLICY_FILE));
    return makeLease(sharesBot ? 0 : Infinity);
  }),
);
