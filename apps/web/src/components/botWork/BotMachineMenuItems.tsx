import { useAtomValue } from "@effect/atom-react";
import { botMachineStateLabel, pickedBotMachine } from "@t3tools/client-runtime/state/bot";

import { useGT, useMessages } from "gt-react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { botMachinesAtom } from "../../state/bot";
import { useEnvironmentIdentities, useEnvironmentMachines } from "../../state/environments";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  MenuCheckboxItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
} from "../ui/menu";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/** Which machine's bot this device shows, for the menus of the bot pane and the floating bot. */
export function BotMachineMenuItems({
  environmentId,
  compact = false,
}: {
  /** The machine whose bot is shown now. */
  readonly environmentId: EnvironmentId;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const identities = useEnvironmentIdentities();
  const machineKinds = useEnvironmentMachines();
  const botMachines = useAtomValue(botMachinesAtom);
  const followsRunningMachine = useClientSettings((settings) => settings.botFollowsRunningMachine);
  const paired = botMachines.some(
    (machine) => machine.environmentId === environmentId && machine.paired,
  );
  return (
    <>
      <MenuRadioGroup
        value={environmentId}
        onValueChange={(next: EnvironmentId) => void updateClientSettings(pickedBotMachine(next))}
      >
        {botMachines.map(({ environmentId: id, state, selectable }) => (
          <MenuRadioItem key={id} value={id} disabled={!selectable} closeOnClick>
            <span className={cn("flex items-center gap-2", compact && "text-xs")}>
              <EnvironmentMachineIcon
                aria-hidden
                kind={machineKinds.get(id) ?? "server"}
                className={cn(compact && "size-3.5")}
              />
              <span className="flex-1 truncate">
                {identities.find((identity) => identity.environmentId === id)?.label ?? id}
              </span>
              {state === null ? null : (
                <span className="text-2xs text-muted-foreground">
                  {m(botMachineStateLabel(state))}
                </span>
              )}
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
      {paired ? (
        <>
          <MenuSeparator />
          <MenuCheckboxItem
            variant="icon"
            checked={followsRunningMachine}
            onCheckedChange={(follows) =>
              void updateClientSettings(
                follows ? { botFollowsRunningMachine: true } : pickedBotMachine(environmentId),
              )
            }
          >
            <span className={compact ? "text-xs" : "ps-0.5"}>{gt`Follow the running bot`}</span>
          </MenuCheckboxItem>
        </>
      ) : null}
    </>
  );
}
