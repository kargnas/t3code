import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

interface AndroidLaunchIntentControls {
  consumeLaunchIntent?(kind: "url" | "shortcut" | "notification"): Promise<boolean> | boolean;
  wasActivityRestored?(): boolean;
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<AndroidLaunchIntentControls>("T3NativeControls")
    : null;

/**
 * Consumes the current Android activity's cold-start navigation intent once so an
 * in-process JS reload cannot replay it. Returns true on iOS and on older Android
 * binaries that do not expose `consumeLaunchIntent` yet.
 */
export async function consumeAndroidLaunchIntent(
  kind: "url" | "shortcut" | "notification",
): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  if (typeof native?.consumeLaunchIntent !== "function") return true;
  return await native.consumeLaunchIntent(kind);
}

/**
 * Whether Android created the activity again with its saved state, as it does for a new text size,
 * display size or language. False for a launch, also when the process outlived an app the user closed.
 */
export function androidActivityRestored(): boolean {
  return native?.wasActivityRestored?.() ?? false;
}
