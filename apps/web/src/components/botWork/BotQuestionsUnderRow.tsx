import { createContext, use, type ReactNode } from "react";

/** Draws the bot's questions under the message of a turn item; only the bot's timeline sets it. */
export const BotQuestionsUnderRowContext = createContext<((itemId: string) => ReactNode) | null>(
  null,
);

/**
 * Called before a question folds or opens. The conversation around it stops following its end for
 * one that opens, and returns the height of what covers its top edge.
 */
export const BotQuestionPlaceContext = createContext<((opens: boolean) => number) | null>(null);

/** The bot's questions under the timeline row that shows the turn item `itemId`. */
export function BotQuestionsUnderRow({
  itemId,
  rowId,
  holdPlace,
}: {
  readonly itemId: string | undefined;
  readonly rowId: string;
  readonly holdPlace: (rowId: string, opens: boolean) => number;
}) {
  const render = use(BotQuestionsUnderRowContext);
  const questions = render === null || itemId === undefined ? null : render(itemId);
  return questions === null ? null : (
    <BotQuestionPlaceContext value={(opens) => holdPlace(rowId, opens)}>
      {questions}
    </BotQuestionPlaceContext>
  );
}
