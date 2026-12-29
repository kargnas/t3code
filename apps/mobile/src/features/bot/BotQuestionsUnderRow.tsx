import { createContext, use, type ReactNode } from "react";
import type { GestureResponderEvent, ViewInstance } from "react-native";

/** Draws the bot's questions under the message of a turn item; only the bot's feed sets it. */
export const BotQuestionsUnderRowContext = createContext<((itemId: string) => ReactNode) | null>(
  null,
);

/**
 * Called right before a question opens or folds, so that its row keeps its place on the screen. One
 * that folds with its top scrolled away goes to the top edge instead, unless all of it is: typing
 * in one question can end with a press on another. False says that the change must not animate.
 */
type KeepBotQuestionInPlace = (row: ViewInstance, opens: boolean) => boolean;

export const KeepBotQuestionInPlaceContext = createContext<KeepBotQuestionInPlace>(() => true);

/** The bot's questions under the feed row that shows the turn item `itemId`. */
export function BotQuestionsUnderRow(props: {
  readonly itemId: string | undefined;
  readonly rowId: string;
  readonly keepInPlace: (rowId: string, row: ViewInstance, opens: boolean) => boolean;
}) {
  const { itemId, rowId, keepInPlace } = props;
  const render = use(BotQuestionsUnderRowContext);
  const questions = render === null || itemId === undefined ? null : render(itemId);
  return questions === null ? null : (
    <KeepBotQuestionInPlaceContext value={(row, opens) => keepInPlace(rowId, row, opens)}>
      {questions}
    </KeepBotQuestionInPlaceContext>
  );
}

const REPEATED_PRESS_MS = 500;
const REPEATED_PRESS_DISTANCE = 16;

const lastPress = { x: 0, y: 0, at: 0, movedRows: false };
let repeatedAt = 0;

export const pressMovedRows = () => {
  lastPress.movedRows = true;
};

/**
 * For whatever can slide under the finger when a question opens or folds. It has to be inside the
 * scroll view: on iOS a list does not scroll while a view around it holds the touch.
 */
export const REPEATED_PRESS_GUARD = {
  onStartShouldSetResponderCapture: ({ nativeEvent }: GestureResponderEvent) => {
    const { pageX: x, pageY: y, timestamp: at } = nativeEvent;
    const repeated =
      lastPress.movedRows &&
      at - lastPress.at < REPEATED_PRESS_MS &&
      Math.hypot(x - lastPress.x, y - lastPress.y) <= REPEATED_PRESS_DISTANCE;
    if (repeated) {
      lastPress.at = at;
      repeatedAt = Date.now();
    } else Object.assign(lastPress, { x, y, at, movedRows: false });
    return repeated;
  },
  onTouchEnd: ({ nativeEvent }: GestureResponderEvent) => {
    lastPress.at = nativeEvent.timestamp;
  },
};

/** For a text input, which takes the focus from the system even when the guard has the touch. */
export const focusedByRepeatedPress = () => Date.now() - repeatedAt < REPEATED_PRESS_MS;
