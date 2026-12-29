import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  botTodoRegroupSendingAtom,
  hasOpenBotTodoRegroup,
  requestBotTodoRegroup,
} from "@t3tools/client-runtime/state/bot-work";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import { useGT, useMessages } from "gt-react";
import { ShapesIcon } from "lucide-react";
import { useContext, useState } from "react";

import { cn, newMessageId } from "../../lib/utils";
import { useThreadStructureValue } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

/** The bar under the Questions tab's list has the same looks. */
const LOOKS = {
  sidebar: { bar: "border-border/60 p-1.5", failure: "px-2 text-2xs" },
  floating: { bar: "border-border/50 px-3 py-2.5", failure: "text-3xs" },
} as const;

/**
 * Whether the bot was asked to regroup its to-dos and has not finished, from any window or device.
 * Null while its thread is not loaded.
 */
export function useBotTodoRegrouping(botRef: ScopedThreadRef): boolean | null {
  const sending = useAtomValue(botTodoRegroupSendingAtom(botRef.environmentId));
  const open = useThreadStructureValue(botRef, hasOpenBotTodoRegroup);
  return sending || open;
}

export function BotTodoRegroupFooter({
  look,
  botRef,
  botShell,
}: {
  readonly look: keyof typeof LOOKS;
  readonly botRef: ScopedThreadRef;
  readonly botShell: EnvironmentThreadShell | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const canOperate = useEnvironmentScope(botRef.environmentId, AuthOrchestrationOperateScope);
  const regrouping = useBotTodoRegrouping(botRef);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [failure, setFailure] = useState<string | null>(null);
  if (failure !== null && regrouping) setFailure(null);

  const regroup = async () => {
    if (botShell === null || regrouping) return;
    const result = await requestBotTodoRegroup({
      registry,
      shell: botShell,
      messageId: newMessageId(),
      threadStateAtom: environmentThreadDetails.stateAtom(botRef),
      startTurn,
    });
    if (result === null || result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    setFailure(
      thrownErrorMessage(squashAtomCommandFailure(result), m) ??
        gt`Could not ask the bot to regroup the to-dos.`,
    );
  };

  return (
    <div className={cn("flex shrink-0 flex-col gap-1.5 border-t", LOOKS[look].bar)}>
      {failure === null ? null : (
        <p role="alert" className={cn("text-destructive-foreground", LOOKS[look].failure)}>
          {failure}
        </p>
      )}
      <Button
        size="sm"
        variant="outline"
        className="w-full"
        disabled={!canOperate || botShell === null || regrouping === null}
        aria-disabled={regrouping || undefined}
        aria-busy={regrouping || undefined}
        onClick={() => void regroup()}
      >
        {regrouping ? <Spinner aria-hidden /> : <ShapesIcon />}
        {regrouping
          ? gt({ context: "button while the bot sorts the to-dos into groups" })`Regrouping…`
          : gt({
              context: "button, ask the bot to sort the open to-dos into one group per service",
            })`Regroup by service`}
      </Button>
    </div>
  );
}
