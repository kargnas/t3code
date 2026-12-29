import { use, useSyncExternalStore } from "react";
import { KeyboardController, KeyboardEvents } from "react-native-keyboard-controller";

import { KeyboardElsewhereContext } from "./useSoftKeyboardShowing";

const EVENTS = ["keyboardWillShow", "keyboardDidShow", "keyboardDidHide"] as const;

function subscribeKeyboard(onChange: () => void) {
  const subscriptions = EVENTS.map((event) => KeyboardEvents.addListener(event, onChange));
  return () => {
    for (const subscription of subscriptions) subscription.remove();
  };
}

export function useScreenKeyboard<Value extends boolean | number>(
  read: (keyboard: typeof KeyboardController) => Value,
  whenElsewhere: Value,
) {
  const elsewhere = use(KeyboardElsewhereContext);
  return useSyncExternalStore(subscribeKeyboard, () =>
    elsewhere ? whenElsewhere : read(KeyboardController),
  );
}
