import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { updatePreferences, type Preferences } from "../../persistence/imperative";
import { appAtomRegistry } from "../../state/atom-registry";
import { pairedBotTokensSupportedAtom } from "../../state/bot";
import { mobilePreferencesAtom } from "../../state/preferences";

type BotWorkPanelPreferences = Pick<
  Preferences,
  "botWorkLastTab" | "botTodoTab" | "botTodoToggledSections" | "botCollapsedTodos"
>;

const savedAtom = Atom.make((get): BotWorkPanelPreferences => {
  const preferences = get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences)) return {};
  const { botWorkLastTab, botTodoTab, botTodoToggledSections, botCollapsedTodos } =
    preferences.value;
  return { botWorkLastTab, botTodoTab, botTodoToggledSections, botCollapsedTodos };
}).pipe(Atom.withEquality<BotWorkPanelPreferences>(Equal.equals));

const changedAtom = Atom.make<BotWorkPanelPreferences>({}).pipe(Atom.keepAlive);

/** How this device left the work panel. */
export const botWorkPanelPreferencesAtom = Atom.make((get): BotWorkPanelPreferences => ({
  ...get(savedAtom),
  ...get(changedAtom),
})).pipe(Atom.withLabel("mobile-bot-work-panel-preferences"));

/** The tab that shows, and whether the panel has the tokens tab. */
export function useBotWorkTab(bot: ScopedThreadRef) {
  const servesTokens = useAtomValue(pairedBotTokensSupportedAtom(bot));
  const saved = useAtomValue(botWorkPanelPreferencesAtom, ({ botWorkLastTab }) => botWorkLastTab);
  const tab = saved === undefined || (saved === "tokens" && !servesTokens) ? "coding" : saved;
  return { servesTokens, tab };
}

/**
 * Saves past `mobilePreferencesAtom`: most of the app's screens read that atom, and each of them
 * would be drawn again before the panel follows a tap on one of its tabs.
 */
export function saveBotWorkPanelPreferences(patch: BotWorkPanelPreferences) {
  appAtomRegistry.update(changedAtom, (changed) => ({ ...changed, ...patch }));
  // A failed write only costs the panel its place after a restart.
  void updatePreferences(() => patch).catch(() => undefined);
}
