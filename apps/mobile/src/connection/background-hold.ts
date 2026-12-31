import { EnvironmentRegistry, setBackgroundUse } from "@t3tools/client-runtime/connection";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { requireOptionalNativeModule } from "expo";
import { type M, getMessages, mSource, msg } from "gt-react-native";
import { Platform } from "react-native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

interface ConnectionHoldModule {
  holdConnection?(title: string, text: string, holdMs: number): boolean;
  releaseConnection?(): void;
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<ConnectionHoldModule>("T3AgentNotifications")
    : null;

// Long enough to answer a message elsewhere and come back, short enough that a
// forgotten app stops keeping the radio awake for socket pings every 10 seconds.
const HOLD_MS = 10 * 60_000;
const HOLD = Symbol("connection-hold");

let connectedLabels: ReadonlyMap<EnvironmentId, string> = new Map();
let heldUntilMs: number | null = null;
let holdEnd: ReturnType<typeof setTimeout> | undefined;
let currentMessages: M = mSource;

/** Android only: keeps the sockets alive after the app leaves the foreground. */
export function holdConnection(nowMs: number): void {
  const connectedLabel = connectedLabels.values().next().value;
  const held =
    connectedLabel !== undefined &&
    native?.holdConnection?.(
      currentMessages(msg`Connected to ${{ environment: connectedLabel }}`),
      currentMessages(
        msg`Stays connected for ${{ minutes: HOLD_MS / 60_000 }} minutes so ${{ product: "T3 Code" }} opens ready.`,
      ),
      HOLD_MS,
    ) === true;
  heldUntilMs = held ? nowMs + HOLD_MS : null;
  clearTimeout(holdEnd);
  setBackgroundUse(HOLD, held ? Array.from(connectedLabels.keys()) : []);
  if (held) holdEnd = setTimeout(() => setBackgroundUse(HOLD, []), HOLD_MS);
  void getMessages().then((next) => {
    currentMessages = next;
  });
}

/**
 * Ends the hold and returns when it would have ended, or null when nothing was
 * held. Every wakeup subscriber runs its own AppState listener, so reading
 * leaves the value for the others; the next hold replaces it.
 */
export function releaseConnection(): number | null {
  native?.releaseConnection?.();
  clearTimeout(holdEnd);
  setBackgroundUse(HOLD, []);
  return heldUntilMs;
}

export const layerConnectedObserver = Layer.effectDiscard(
  Effect.gen(function* () {
    void getMessages().then((next) => {
      currentMessages = next;
    });
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    yield* SubscriptionRef.changes(registry.entries).pipe(
      Stream.switchMap((entries) => {
        const connected = new Map<EnvironmentId, string>();
        connectedLabels = connected;
        return Stream.mergeAll(
          Array.from(entries.values(), ({ target }) =>
            registry.stateChanges(target.environmentId).pipe(
              Stream.tap((state) =>
                Effect.sync(() => {
                  if (state.phase === "connected")
                    connected.set(target.environmentId, target.label);
                  else connected.delete(target.environmentId);
                }),
              ),
              Stream.ignore,
            ),
          ),
          { concurrency: "unbounded" },
        );
      }),
      Stream.runDrain,
      Effect.forkScoped,
    );
  }),
);
