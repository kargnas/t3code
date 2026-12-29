import { delayAtomUpdates } from "@t3tools/client-runtime/state/delayed-atom-updates";

import { appAtomRegistry } from "../../state/atom-registry";

const LONGER_THAN_A_SLIDE_MS = 1_000;

const updates = delayAtomUpdates(appAtomRegistry);

export const botSheetRegistry = updates.registry;

let held = false;
/** Ask before a step on a timer: one while the sheet slides has Android draw all of it anew. */
export const botSheetUpdatesHeld = () => held;

export function holdBotSheetUpdates() {
  held = true;
  updates.setDelay(LONGER_THAN_A_SLIDE_MS);
}

export function releaseBotSheetUpdates() {
  held = false;
  updates.setDelay(0);
}

export function catchUpBotSheet() {
  releaseBotSheetUpdates();
  holdBotSheetUpdates();
}
