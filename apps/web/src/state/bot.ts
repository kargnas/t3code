import {
  type BotMachineChoice,
  createBotMachineAtoms,
  createBotOutbox,
  createBotWorkspaceRootAtom,
  createConnectedEnvironmentIdsAtom,
  createPairedBotPeersAtom,
  createPairedBotPeerWorkSnapshotsAtom,
  createPairedBotTokensSupportedAtom,
  createPairedBotWorkSourcesAtom,
} from "@t3tools/client-runtime/state/bot";
import { createBotQuestionIgnore } from "@t3tools/client-runtime/state/bot-work";

import type { FloatingBotOptimisticMessage } from "../components/floatingBot/floatingBotTimeline";
import { environmentCatalog } from "../connection/catalog";
import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { botSync } from "./botSync";
import { projectEnvironment } from "./projects";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";
import * as Equal from "effect/Equal";
import * as Atom from "effect/reactivity/Atom";

export const floatingBotOutbox = createBotOutbox<FloatingBotOptimisticMessage>();

const readBotMachineChoice = (): BotMachineChoice => {
  const { botEnvironmentId, botFollowsRunningMachine } = getClientSettings();
  return { botEnvironmentId, botFollowsRunningMachine };
};

const botMachineChoiceAtom = Atom.make((get) => {
  get.addFinalizer(subscribeClientSettings(() => get.setSelf(readBotMachineChoice())));
  return readBotMachineChoice();
}).pipe(
  Atom.withEquality<BotMachineChoice>(Equal.equals),
  Atom.withLabel("web-bot-machine-choice"),
);

const botMachineAtoms = createBotMachineAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
  botSyncStatusValueAtom: botSync.statusValueAtom,
  botMachineChoiceAtom,
});

/** The bot this device shows: its machine and thread, or null when no machine offers one. */
export const botTargetAtom = botMachineAtoms.botTargetAtom;

/** Every machine that offers a bot, for choosing which one this device shows. */
export const botMachinesAtom = botMachineAtoms.botMachinesAtom;

/** The shown bot together with every BotSync peer paired with it. */
export const pairedBotPeersAtom = createPairedBotPeersAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  botSyncStatusValueAtom: botSync.statusValueAtom,
});

/** Connected environment IDs across the enabled catalog, preserving set identity when unchanged. */
export const connectedEnvironmentIdsAtom = createConnectedEnvironmentIdsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
  label: "web-connected-environment-ids",
});

/** Synced coding/token metadata snapshots stored by any paired bot peer. */
export const pairedBotPeerWorkSnapshotsAtom = createPairedBotPeerWorkSnapshotsAtom({
  pairedBotPeersAtom,
  peerWorkValueAtom: botSync.peerWorkValueAtom,
  labelPrefix: "web",
});

/** Group IDs and peer local delegated shells across the shown bot and its paired peers. */
export const pairedBotWorkSourcesAtom = createPairedBotWorkSourcesAtom({
  pairedBotPeersAtom,
  connectedEnvironmentIdsAtom,
  pairedBotPeerWorkSnapshotsAtom,
  quietThreadShellAtom: environmentThreadShells.quietThreadShellAtom,
  descendantSubagentsAtom: environmentThreadShells.descendantSubagentsAtom,
  labelPrefix: "web",
});

/** True when the shown bot or any paired peer advertises token usage support. */
export const pairedBotTokensSupportedAtom = createPairedBotTokensSupportedAtom({
  pairedBotPeersAtom,
  pairedBotPeerWorkSnapshotsAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  labelPrefix: "web",
});

/** Closes the bot's questions without an answer or a message, on machines that can. */
export const botQuestionIgnore = createBotQuestionIgnore({
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  questionsLiveAtom: projectEnvironment.botQuestionsLive,
  ignoreQuestion: projectEnvironment.ignoreBotQuestion,
});

/** The folder a machine's bot works in, or null while it offers no bot. */
export const botWorkspaceRootAtom = createBotWorkspaceRootAtom({
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  labelPrefix: "web",
});
