import { createContext, use, useSyncExternalStore } from "react";
import { KeyboardController, KeyboardEvents } from "react-native-keyboard-controller";

// Follows the will-events so a layout gives the keyboard's room back as soon as it starts hiding.
// Android can skip them: a cancelled show ends with didHide alone, and a nonanimated IME change
// resyncs with a lone did-event, so the did-events settle the state.
const subscribers = new Set<() => void>();
let keyboardShowing = KeyboardController.isVisible();

const update = (showing: boolean) => () => {
  keyboardShowing = showing;
  for (const subscriber of subscribers) subscriber();
};
KeyboardEvents.addListener("keyboardWillShow", update(true));
KeyboardEvents.addListener("keyboardDidShow", update(true));
KeyboardEvents.addListener("keyboardWillHide", update(false));
KeyboardEvents.addListener("keyboardDidHide", update(false));

function subscribeKeyboardShowing(onChange: () => void) {
  subscribers.add(onChange);
  return () => {
    subscribers.delete(onChange);
  };
}

/**
 * On where the soft keyboard can only be another surface's: in what lies behind the open bot sheet,
 * and in that sheet while it is closed. `useSoftKeyboardShowing` and `useScreenKeyboard` find none
 * there, so nothing is laid out again as it comes and goes.
 */
export const KeyboardElsewhereContext = createContext(false);

export function useSoftKeyboardShowing() {
  const elsewhere = use(KeyboardElsewhereContext);
  return useSyncExternalStore(subscribeKeyboardShowing, () => !elsewhere && keyboardShowing);
}
