import * as Effect from "effect/Effect";

import * as BotMessageReactions from "../../../orchestration-v2/BotMessageReactions.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { MessageToolkit } from "./tools.ts";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";

const NO_MESSAGE_TO_REACT_TO = {
  turn_start:
    "No message from the user started this turn. Use target `latest` for one that arrived while you worked.",
  latest: "The user wrote no message in this turn.",
  latest_unreacted: "You already reacted to every message the user wrote in this turn.",
} as const;

const handlers = {
  send_to_user: McpToolAccess.actsAsCaller((input) =>
    Effect.succeed({
      sentMessage: input.message,
      message: "Shown to the user. Don't repeat it.",
    }),
  ),
  send_message: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      if (!McpInvocationContext.isBotMainCaller(yield* McpInvocationContext.McpInvocationContext)) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only the bot conversation sends messages with send_message. Use send_to_user.",
        });
      }
      return {
        sentMessage: input.message,
        emotion: input.emotion,
        final: input.final,
        message: input.final
          ? "Shown to the user as your reply. End your turn with exactly the same text."
          : "Shown to the user. Don't repeat it.",
      };
    }),
  ),
  send_reaction: McpToolAccess.actsAsCaller((input, activeRunId) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      if (!McpInvocationContext.isBotMainCaller(scope) || scope.thread === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only the bot conversation reacts to messages with send_reaction.",
        });
      }
      const target = input.target ?? "turn_start";
      const reactions = yield* BotMessageReactions.BotMessageReactions;
      const sent = yield* reactions
        .sendFromBot({
          threadId: scope.thread.threadId,
          runId: activeRunId,
          emoji: input.emoji,
          target,
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: error.reason === "write_failed" ? "orchestration_error" : "invalid_request",
                message:
                  error.reason === "message_unavailable"
                    ? NO_MESSAGE_TO_REACT_TO[target]
                    : error.message,
              }),
          ),
        );
      return {
        reaction: { emoji: input.emoji, onMessage: sent.messageExcerpt },
        message:
          "Shown under the user's message. End your turn without send_message unless you have something to tell the user.",
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof MessageToolkit.tools>;

export const layer = McpToolAccess.toLayer(MessageToolkit, handlers);
