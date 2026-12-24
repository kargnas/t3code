import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";

import { msg, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Alert } from "react-native";

import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ReactToMessageContext } from "../threads/MessageReactions";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TurnItemId } from "@t3tools/contracts/baseSchemas";

/**
 * Lets the user react to the bot's messages, on a server that keeps reactions and with the grant
 * to operate it. Without either the conversation only shows reactions.
 */
export function BotMessageReactions(props: {
  readonly botRef: ScopedThreadRef;
  readonly children: ReactNode;
}) {
  const m = useMessages();
  const { environmentId, threadId } = props.botRef;
  const served =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
      .botMessageReactions === true;
  const permitted = useAtomValue(
    projectEnvironment.setBotMessageReaction.permissionAtom(environmentId),
  );
  const setReaction = useAtomCommand(projectEnvironment.setBotMessageReaction, {
    reportFailure: false,
  });
  const react =
    served && permitted
      ? (itemId: TurnItemId, emoji: string, removed: boolean) => {
          void setReaction({
            environmentId,
            input: { threadId, itemId, emoji, ...(removed ? { removed: true } : {}) },
          }).then((result) => {
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              Alert.alert(m(msg("Could not save the reaction")));
            }
          });
        }
      : null;
  return <ReactToMessageContext value={react}>{props.children}</ReactToMessageContext>;
}
