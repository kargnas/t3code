import {
  formatBotMessageTimestamp as formatSharedBotMessageTimestamp,
  is24HourFromTimestampFormat,
  resolveBotLocale,
  type BotMessageTimestampParts,
} from "@t3tools/client-runtime/bot-message-timestamp";

export { is24HourFromTimestampFormat, type BotMessageTimestampParts };

// The desktop bridge blocks the page until the main process answers, so a bubble never asks itself.
const HOST_LOCALE_AGE_MS = 60_000;
let hostLocale: { readonly value: string | undefined; readonly readAt: number } | null = null;

function readHostLocale(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const now = performance.now();
  if (hostLocale === null || now - hostLocale.readAt > HOST_LOCALE_AGE_MS) {
    hostLocale = { value: resolveBotLocale(window.desktopBridge?.getSystemLocale()), readAt: now };
  }
  return hostLocale.value;
}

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
    locale: options?.locale ?? readHostLocale(),
  });
}
