import { CommonActions, type NavigationState, type PartialState } from "@react-navigation/native";

import type { BotTarget } from "@t3tools/client-runtime/state/bot";

import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { isBotThreadId } from "@t3tools/contracts/baseSchemas";

export const BOT_SHEET_ROUTE = "BotSheet";

type RouteLike = { readonly name: string; readonly params?: object | undefined };

export type BotSheetParams = {
  readonly environmentId: string;
  readonly threadId: string;
  /** The sheet shows this device's bot, wherever that moves. Unset for a link to one machine's bot. */
  readonly followsBotTarget?: true;
};

function botSheetAction(params: BotSheetParams) {
  // `pop` returns to a sheet already under another sheet instead of stacking a second one.
  return CommonActions.navigate({ name: BOT_SHEET_ROUTE, params, pop: true });
}

export function botSheetParams(target: BotTarget): BotSheetParams {
  return {
    environmentId: target.environmentId,
    threadId: target.threadId,
    followsBotTarget: true,
  };
}

interface ClosedBotSheet {
  readonly environmentId: string;
  readonly slideIn: () => void;
}
let closedBotSheet: ClosedBotSheet | null = null;

/** Lets the press that opens a sheet still mounted move it at once, before React renders it open. */
export function registerClosedBotSheet(sheet: ClosedBotSheet) {
  closedBotSheet = sheet;
  return () => {
    if (closedBotSheet === sheet) closedBotSheet = null;
  };
}

export function openBotSheet(target: BotTarget) {
  whenRootNavigationReady(() => {
    if (closedBotSheet?.environmentId === target.environmentId) closedBotSheet.slideIn();
    rootNavigationRef.dispatch({
      ...botSheetAction(botSheetParams(target)),
      target: rootNavigationRef.getRootState()?.key,
    });
  });
}

function botThreadParams(route: RouteLike | undefined) {
  const params = route?.params as { environmentId?: unknown; threadId?: unknown } | undefined;
  return typeof params?.environmentId === "string" &&
    typeof params.threadId === "string" &&
    isBotThreadId(params.threadId)
    ? { environmentId: params.environmentId, threadId: params.threadId }
    : null;
}

/**
 * A link to a bot thread, such as a notification's, opens the sheet instead of a full thread.
 * React Navigation uses this state as is for the launch URL, and passes it to
 * `botSheetLinkAction` for later links.
 */
export function botSheetLinkState(
  state: PartialState<NavigationState> | undefined,
): PartialState<NavigationState> | undefined {
  const route = state?.routes.at(-1);
  const params = route?.name === "Thread" ? botThreadParams(route) : null;
  if (!state || params === null) return state;
  return { ...state, routes: [...state.routes.slice(0, -1), { name: BOT_SHEET_ROUTE, params }] };
}

/** Slides the sheet of a linked bot thread up over the current screen. */
export function botSheetLinkAction(state: { readonly routes: ReadonlyArray<RouteLike> }) {
  const route = state.routes.at(-1);
  const params = route?.name === BOT_SHEET_ROUTE ? botThreadParams(route) : null;
  return params === null ? null : botSheetAction(params);
}

/** The bot thread's path while the sheet is on top, so its notifications count as on screen. */
export function botSheetThreadPath(route: RouteLike | undefined): string | null {
  const params = route?.name === BOT_SHEET_ROUTE ? botThreadParams(route) : null;
  return params === null
    ? null
    : `/threads/${encodeURIComponent(params.environmentId)}/${encodeURIComponent(params.threadId)}`;
}
