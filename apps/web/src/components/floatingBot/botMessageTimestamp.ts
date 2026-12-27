import {
  formatBotMessageTimestamp as formatSharedBotMessageTimestamp,
  is24HourFromTimestampFormat,
  resolveBotLocale,
  type BotMessageTimestampParts,
} from "@t3tools/client-runtime/bot-message-timestamp";

export { is24HourFromTimestampFormat, type BotMessageTimestampParts };

// Read once: the desktop bridge asks the main process and blocks the page until it answers.
const hostLocale =
  typeof window === "undefined"
    ? undefined
    : resolveBotLocale(window.desktopBridge?.getSystemLocale());

/**
 * Formats a bot bubble's send timestamp following the device locale and 12h/24h preference:
 * hours and minutes for today, leading with the date for any other calendar day.
 */
export function formatBotMessageTimestamp(
  input: string,
  options?: {
    readonly nowMs?: number | undefined;
    readonly timeZone?: string | undefined;
    readonly locale?: string | undefined;
    readonly is24Hour?: boolean | undefined;
  },
): BotMessageTimestampParts | null {
  return formatSharedBotMessageTimestamp(input, {
    ...options,
    locale: options?.locale ?? hostLocale,
  });
}
