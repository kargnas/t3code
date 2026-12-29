import { useAtomValue } from "@effect/atom-react";
import { HeaderHeightContext } from "@react-navigation/elements";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { botMachineStateLabel, pickedBotMachine } from "@t3tools/client-runtime/state/bot";
import { deriveBotSyncPresentation } from "@t3tools/client-runtime/state/bot-sync";
import type { BotWorkTab } from "@t3tools/client-runtime/state/bot-work";
import {
  type EnsureBotThreadInput,
  isScratchProject,
} from "@t3tools/client-runtime/state/projects";

import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";

import { part, plural, useGT, useMessages } from "gt-react-native";
import { use, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import {
  Keyboard,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  useWindowDimensions,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import {
  KeyboardController,
  useReanimatedKeyboardAnimation,
} from "react-native-keyboard-controller";
import Animated from "react-native-reanimated";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";

import { LoadingScreen } from "../../components/LoadingScreen";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import type { Preferences } from "../../persistence/mobile-preferences";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { AndroidHingeObserver } from "../../native/AndroidHingeObserver";
import {
  NativeColumnLayoutMetricsContext,
  useDeviceType,
  useNativeColumnLayoutMetrics,
  useNativeLayoutMetrics,
} from "../../native/native-layout-metrics";
import { WindowHingeContext } from "../../native/window-hinge-context";
import { botMachineChoiceAtom, botMachinesAtom, botTargetAtom } from "../../state/bot";
import { botSync } from "../../state/botSync";
import { useProjects, useThreadShell } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { saveMobilePreferences } from "../../state/preferences";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentShellReadiness } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import {
  WorkspaceContentWidthContext,
  WorkspaceSettledContentWidthContext,
} from "../layout/workspace-content-width";
import { KeptScreenContext, useScreenClose } from "../layout/useKeptScreen";
import {
  botSheetAway,
  botSheetMoves,
  workspaceShownHeight,
} from "../layout/workspace-presentation-context";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { openSettings } from "../settings/settings-navigation";
import { BotTimestampRevealConfigContext, FeedLandedContext } from "../threads/BotFeedBubbles";
import { ComposerAutoFocusContext } from "../threads/ThreadComposer";
import { ThreadRouteScreen } from "../threads/ThreadRouteScreen";
import { ThreadFeedPositionMemoryContext } from "../threads/thread-feed-position-memory";
import { resolveNewThreadRuntimeMode } from "../threads/thread-settings-options";
import {
  type BotSheetLayoutMode,
  deriveBotSheetLayout,
  deriveSheetHeaderFadeMetrics,
  resolveBotFloatingTopInset,
} from "./botSheetLayout";
import { BotMessageReactions } from "./BotMessageReactions";
import { BotMessageReplies } from "./BotMessageReplies";
import { BotQuestionsInTimeline } from "./BotQuestions";
import {
  BotGlassPillSurface,
  BotMessagesOnlyToggle,
  BotVerticalRail,
  CloseBotButton,
  useBotChromeIndicators,
} from "./BotVerticalRail";
import { BotSheetPicture } from "./BotSheetPicture";
import { BotSyncSheet } from "./BotSyncSheet";
import { BotWorkContent, BotWorkPanel, useBotWorkDrawer } from "./BotWorkPanel";
import { saveBotWorkPanelPreferences } from "./botWorkPanelPreferences";
import { registerClosedBotSheet, type BotSheetParams } from "./bot-navigation";
import { holdBotSheetUpdates, releaseBotSheetUpdates } from "./botSheetUpdates";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_PROVIDER_INTERACTION_MODE } from "@t3tools/contracts/providerPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  Easing,
  runOnJS,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";

// Critically damped like the desktop's floating bot window, so it settles without a bounce and a
// released drag carries its speed into the return. A fast flick could still carry the sheet past
// its top, which would open a gap under it, so the spring stops there.
const OPEN_SPRING = { duration: 420, dampingRatio: 1, overshootClamping: true };
const CLOSE_TIMING = { duration: 220, easing: Easing.in(Easing.cubic) };
const DRAG_CLOSE_DISTANCE = 72;
const DRAG_CLOSE_VELOCITY = 700;
const BACKDROP_COLOR = {
  light: "rgba(0, 0, 0, 0.35)",
  dark: "rgba(128, 128, 128, 0.38)",
} as const;
const SHEET_TOP_GAP = 48;
const SHEET_CORNER_RADIUS = 28;
// Top grabber strip + 44pt floating pills + breathing room so the feed starts below them and
// glides behind the fade when scrolled.
const FLOATING_HEADER_HEIGHT = 68;
const COMPACT_CHIP_HEADER_HEIGHT = 50;
const DOCKED_PILL_HEADER_HEIGHT = 60;
const HOST_BAR = { hostBar: true } as const;
// The iOS menu view takes no class name, and the pill has to give way to the toggle beside it.
const MACHINE_MENU_STYLE = { flexShrink: 1, minWidth: 0 } as const;

function putSheetAway() {
  "worklet";
  botSheetAway.set(true);
  botSheetMoves.set(false);
  workspaceShownHeight.set(Number.MAX_SAFE_INTEGER);
}

type BotMachinePreferences = Pick<Preferences, "botEnvironmentId" | "botFollowsRunningMachine">;

export function BotSheetRouteScreen(props: StaticScreenProps<BotSheetParams>) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const windowDimensions = useWindowDimensions();
  const rootMetrics = useNativeLayoutMetrics();
  const columnMetrics = useNativeColumnLayoutMetrics();
  const deviceType = useDeviceType();
  const contextHinge = use(WindowHingeContext);
  const [observedHinge, setObservedHinge] = useState(contextHinge);
  const windowHinge = observedHinge ?? contextHinge;
  const nativeMetrics = columnMetrics ?? rootMetrics;
  const viewportWidth = nativeMetrics?.width ?? windowDimensions.width;
  const viewportHeight = nativeMetrics?.height ?? windowDimensions.height;
  const { themeAppearance } = useAppearancePreferences();
  const { open } = use(KeptScreenContext);
  const slidOutFraction = useSharedValue(1);
  const leaving = useRef(false);
  const environmentId = EnvironmentId.make(props.route.params.environmentId);
  const threadId = ThreadId.make(props.route.params.threadId);
  const botRef = scopeThreadRef(environmentId, threadId);
  const liveBotTarget = useAtomValue(botTargetAtom);
  const [syncSheetOpen, setSyncSheetOpen] = useState(false);
  const savePreferences = useAtomCommand(saveMobilePreferences);

  const followsBotTarget = props.route.params.followsBotTarget === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows this device's bot to another machine in this open route's navigation params
  useEffect(() => {
    if (
      open &&
      liveBotTarget !== null &&
      liveBotTarget.environmentId !== environmentId &&
      (followsBotTarget || liveBotTarget.failoverFrom === environmentId)
    ) {
      navigation.setParams({
        environmentId: liveBotTarget.environmentId,
        threadId: liveBotTarget.threadId,
        followsBotTarget: true,
      });
    }
  }, [environmentId, followsBotTarget, liveBotTarget, navigation, open]);

  const botLayout = deriveBotSheetLayout({
    width: viewportWidth,
    height: viewportHeight,
    deviceType,
    nativeMetrics,
    windowHinge,
    safeAreaTop: insets.top,
    safeAreaLeft: insets.left,
    safeAreaRight: insets.right,
  });

  const [dockedOpen, setDockedOpen] = useState(true);
  const [measuredHeader, setMeasuredHeader] = useState<{
    readonly mode: BotSheetLayoutMode;
    readonly height: number;
  } | null>(null);
  const workDrawer = useBotWorkDrawer({
    width: botLayout.workPaneWidth,
    edge: botLayout.railEdge === "left" ? "left" : "right",
    enabled: !botLayout.dockedWorkPanel,
  });

  const closingSheet = useRef(false);
  const close = () => {
    closingSheet.current = true;
    navigation.goBack();
  };
  const requestClose = useEffectEvent(close);
  // On Android the composer keeps the focus until the sheet is gone, or it folds up while it slides.
  const startLeaving = useEffectEvent(() => {
    leaving.current = true;
    holdBotSheetUpdates();
    void KeyboardController.dismiss({ keepFocus: Platform.OS === "android" });
  });
  const leave = useEffectEvent((action: Parameters<typeof navigation.dispatch>[0] | null) => {
    if (!open) return;
    if (action === null) navigation.goBack();
    else navigation.dispatch(action);
  });
  useScreenClose(() => {
    void KeyboardController.dismiss();
    setDockedOpen(true);
    workDrawer.closeAtOnce();
  });
  // Android Back removes this route whichever handler takes it, the thread screen's included,
  // so an open overlay drawer is closed here instead. Docked panels close with the sheet.
  const closeDrawerInstead = useEffectEvent((action: { readonly type: string }) => {
    if (botLayout.dockedWorkPanel || !workDrawer.shown || closingSheet.current) return false;
    if (action.type !== "GO_BACK" && action.type !== "POP") return false;
    workDrawer.close();
    return true;
  });
  const slideIn = useEffectEvent(() => slidOutFraction.set(withSpring(0, OPEN_SPRING)));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the route: a sheet that is kept does not mount or unmount with it
  useEffect(() => {
    if (!open) {
      slidOutFraction.set(1);
      return;
    }
    leaving.current = false;
    closingSheet.current = false;
    slideIn();
  }, [open, slidOutFraction]);
  const [landedOn, setLandedOn] = useState<EnvironmentId | null>(null);
  const landed = landedOn === environmentId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- readies the closed sheet for the press that opens it
  useEffect(() => {
    if (open) return;
    if (landed) holdBotSheetUpdates();
    else releaseBotSheetUpdates();
    return registerClosedBotSheet({
      environmentId,
      slideIn: () => {
        holdBotSheetUpdates();
        slideIn();
      },
    });
  }, [environmentId, open, landed]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the route while the sheet slides down, whichever way it was closed
  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if (leaving.current) return;
        event.preventDefault();
        if (closeDrawerInstead(event.data.action)) return;
        startLeaving();
        const { action } = event.data;
        slidOutFraction.value = withTiming(1, CLOSE_TIMING, () => runOnJS(leave)(action));
      }),
    [navigation, slidOutFraction],
  );

  const [tapBackdrop] = useState(() => Gesture.Tap().onStart(() => runOnJS(requestClose)()));
  const height = useDerivedValue(() => viewportHeight);
  const [dragDown] = useState(() =>
    Gesture.Pan()
      .activeOffsetY(8)
      .failOffsetX([-24, 24])
      .onUpdate((event) => {
        slidOutFraction.value = Math.max(0, event.translationY / height.value);
      })
      .onEnd((event) => {
        const speed = event.velocityY / height.value;
        if (event.translationY > DRAG_CLOSE_DISTANCE || event.velocityY > DRAG_CLOSE_VELOCITY) {
          runOnJS(startLeaving)();
          // Goes on at the speed the finger left it with, and is out no later than a button's close.
          const left = 1 - slidOutFraction.value;
          const steady = Math.min(1, (Math.max(speed, 0) * CLOSE_TIMING.duration) / 1000 / left);
          const duration = steady < 1 ? CLOSE_TIMING.duration : (left / speed) * 1000;
          slidOutFraction.value = withTiming(
            1,
            { duration, easing: (time) => steady * time + (1 - steady) * time ** 3 },
            () => runOnJS(leave)(null),
          );
        } else {
          slidOutFraction.value = withSpring(0, { ...OPEN_SPRING, velocity: speed });
        }
      }),
  );
  const backdropStyle = useAnimatedStyle(() => ({ opacity: 1 - slidOutFraction.value }));
  const { scale } = windowDimensions;
  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: Math.round(slidOutFraction.value * viewportHeight * scale) / scale }],
  }));
  // Out of its place the sheet is one picture to Android, and so is the workspace under it. The sheet's
  // is drawn while it is still out of sight, and a frame of the slide only puts the two together.
  const sheetProps = useAnimatedProps(() => ({
    renderToHardwareTextureAndroid: slidOutFraction.value !== 0,
  }));
  const keyboard = useReanimatedKeyboardAnimation();
  const { fullScreenSheet } = botLayout;
  const hiddenFrom = fullScreenSheet ? 0 : insets.top + SHEET_TOP_GAP + SHEET_CORNER_RADIUS;
  useAnimatedReaction(
    () => slidOutFraction.value,
    (now, before) => {
      if (now === 1) {
        // What comes back without the sheet takes a frame of its own, once nothing moves any more. The
        // keyboard that leaves with the sheet is slower than it.
        let keyboardHeight = keyboard.height.value;
        const putAwayAtRest = () => {
          if (slidOutFraction.value !== 1) return;
          if (keyboard.height.value === keyboardHeight) {
            putSheetAway();
            return;
          }
          keyboardHeight = keyboard.height.value;
          requestAnimationFrame(putAwayAtRest);
        };
        requestAnimationFrame(putAwayAtRest);
      } else {
        botSheetAway.value = false;
        botSheetMoves.value = now !== 0;
        // Does not follow the moving sheet: each value that changes in a frame takes some of it.
        workspaceShownHeight.value = now === 0 ? hiddenFrom : hiddenFrom + viewportHeight;
      }
      if ((now === 0) === (before === 0)) return;
      runOnJS(now === 0 ? releaseBotSheetUpdates : holdBotSheetUpdates)();
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a route reset removes the sheet without sliding it away
  useEffect(() => putSheetAway, []);

  const chooseMachine = (choice: BotMachinePreferences) => {
    void savePreferences(choice);
    navigation.setParams({ followsBotTarget: true });
  };

  const handleToggleWork = () => {
    Keyboard.dismiss();
    if (botLayout.dockedWorkPanel) {
      setDockedOpen((current) => !current);
      return;
    }
    workDrawer.toggle();
  };

  const handleSelectRailTab = (tab: BotWorkTab) => {
    Keyboard.dismiss();
    if (botLayout.dockedWorkPanel) setDockedOpen(true);
    else if (!workDrawer.shown) workDrawer.open();
    saveBotWorkPanelPreferences({ botWorkLastTab: tab });
  };

  const dockedVisible = botLayout.dockedWorkPanel && dockedOpen;
  const activeChatPaneWidth = dockedVisible
    ? botLayout.chatPaneWidth
    : botLayout.chatPaneWidthCollapsed;
  const paneTopInset =
    botLayout.fullScreenSheet && !botLayout.usesNativeVerticalBar ? Math.round(insets.top) : 0;
  const headerBarTopPadding =
    botLayout.mode === "horizontal-bar-overlay"
      ? Math.max(Math.round(insets.top), 12) + 10
      : botLayout.fullScreenSheet
        ? Math.max(Math.round(insets.top), 8)
        : 0;
  const estimatedChatTopInset =
    botLayout.mode === "vertical-rail-compact"
      ? (botLayout.usesNativeVerticalBar ? 0 : paneTopInset + 6) + COMPACT_CHIP_HEADER_HEIGHT
      : botLayout.mode === "vertical-rail-docked"
        ? paneTopInset + DOCKED_PILL_HEADER_HEIGHT
        : botLayout.mode === "horizontal-bar-overlay"
          ? headerBarTopPadding + 52
          : botLayout.fullScreenSheet
            ? headerBarTopPadding + 52
            : FLOATING_HEADER_HEIGHT;
  const measuredHeaderHeight =
    measuredHeader !== null && measuredHeader.mode === botLayout.mode
      ? measuredHeader.height
      : null;
  const chatTopInset = resolveBotFloatingTopInset({
    estimatedTopInset: estimatedChatTopInset,
    measuredHeaderHeight,
  });
  const headerFade = deriveSheetHeaderFadeMetrics({
    headerHeight: measuredHeaderHeight ?? Math.max(0, estimatedChatTopInset - 8),
    topInset: chatTopInset,
  });
  const handleFloatingHeaderLayout = (event: LayoutChangeEvent) => {
    const height = Math.round(event.nativeEvent.layout.height);
    if (height <= 0) return;
    setMeasuredHeader((current) =>
      current !== null && current.mode === botLayout.mode && current.height === height
        ? current
        : { mode: botLayout.mode, height },
    );
  };
  const overlayTopInset =
    botLayout.mode === "horizontal-bar-overlay"
      ? Math.max(Math.round(insets.top), 8)
      : botLayout.mode === "vertical-rail-compact"
        ? botLayout.usesNativeVerticalBar
          ? 0
          : paneTopInset + 2
        : botLayout.fullScreenSheet && !botLayout.usesNativeVerticalBar
          ? Math.round(insets.top)
          : 0;

  const chatSafeLeft = botLayout.railEdge === "left" ? 0 : Math.round(insets.left);
  const chatSafeRight =
    botLayout.railEdge === "right" || dockedVisible ? 0 : Math.round(insets.right);
  const timestampRevealConfig = {
    paneWidth: activeChatPaneWidth,
    windowWidth: viewportWidth,
    safeLeft: Math.round(insets.left),
    safeRight: Math.round(insets.right),
    drawerEdge:
      !botLayout.dockedWorkPanel && botLayout.railEdge === null ? ("right" as const) : null,
    drawerProgress: workDrawer.progress,
  };

  const chatPane = (
    <View
      className="min-w-0 flex-1"
      accessibilityElementsHidden={!botLayout.dockedWorkPanel && workDrawer.shown}
      importantForAccessibility={
        !botLayout.dockedWorkPanel && workDrawer.shown ? "no-hide-descendants" : "auto"
      }
    >
      <BotChatContextScope
        topInset={chatTopInset}
        paneWidth={activeChatPaneWidth}
        safeLeft={chatSafeLeft}
        safeRight={chatSafeRight}
      >
        <BotTimestampRevealConfigContext value={timestampRevealConfig}>
          <ComposerAutoFocusContext value={open}>
            <BotThreadGate key={environmentId} environmentId={environmentId} threadId={threadId}>
              <BotQuestionsInTimeline botRef={botRef}>
                <BotMessageReplies botRef={botRef}>
                  <BotMessageReactions botRef={botRef}>
                    <ThreadFeedPositionMemoryContext value>
                      <FeedLandedContext value={() => setLandedOn(environmentId)}>
                        <ThreadRouteScreen route={props.route} inspectorPresentation={HOST_BAR} />
                      </FeedLandedContext>
                    </ThreadFeedPositionMemoryContext>
                  </BotMessageReactions>
                </BotMessageReplies>
              </BotQuestionsInTimeline>
            </BotThreadGate>
          </ComposerAutoFocusContext>
        </BotTimestampRevealConfigContext>
      </BotChatContextScope>
      <SheetHeaderFade
        colorClassName="accent-screen"
        height={headerFade.totalHeight}
        solidStopPercent={headerFade.solidStopPercent}
      />
      {botLayout.railEdge !== null ? (
        <BotMachineCornerHeader
          environmentId={environmentId}
          onChooseMachine={chooseMachine}
          onOpenSync={() => setSyncSheetOpen(true)}
          compact={botLayout.mode === "vertical-rail-compact"}
          topPadding={
            botLayout.mode === "vertical-rail-compact"
              ? botLayout.usesNativeVerticalBar
                ? 10
                : paneTopInset + 16
              : paneTopInset + 14
          }
          leftPadding={chatSafeLeft + 12}
          onLayout={handleFloatingHeaderLayout}
        />
      ) : (
        <BotFloatingHeader
          environmentId={environmentId}
          onChooseMachine={chooseMachine}
          onOpenSync={() => setSyncSheetOpen(true)}
          workShown={workDrawer.shown}
          onToggleWork={handleToggleWork}
          onClose={close}
          dragDown={botLayout.fullScreenSheet ? null : dragDown}
          topPadding={headerBarTopPadding}
          horizontalInsetLeft={chatSafeLeft}
          horizontalInsetRight={chatSafeRight}
          onLayout={handleFloatingHeaderLayout}
        />
      )}
    </View>
  );

  const mainStage = (
    <View className="min-w-0 flex-1 flex-row">
      {chatPane}
      {dockedVisible ? (
        <>
          {botLayout.hingeGap > 0 ? (
            <View
              pointerEvents="none"
              style={{ width: botLayout.hingeGap }}
              className="items-center bg-screen"
            >
              <View className="h-full w-px bg-border" />
            </View>
          ) : (
            <View pointerEvents="none" className="w-px bg-border" />
          )}
          <View style={{ width: botLayout.workPaneWidth }} className="bg-drawer">
            <BotWorkContent
              environmentId={environmentId}
              threadId={threadId}
              width={botLayout.workPaneWidth}
              hideTabs
              topInset={botLayout.usesNativeVerticalBar ? 4 : paneTopInset + 2}
              surfaceClassName="bg-drawer"
              onCloseSheet={close}
            />
          </View>
        </>
      ) : null}
    </View>
  );

  const body = (
    <View
      collapsable={false}
      className={cn("flex-1", botLayout.railEdge === "left" ? "flex-row-reverse" : "flex-row")}
    >
      {mainStage}
      {botLayout.railEdge !== null ? (
        <BotVerticalRail
          edge={botLayout.railEdge}
          width={botLayout.railWidth}
          topInset={botLayout.railTopInset}
          usesNativeVerticalBar={botLayout.usesNativeVerticalBar}
          docked={botLayout.dockedWorkPanel}
          workOpen={botLayout.dockedWorkPanel ? dockedOpen : workDrawer.shown}
          environmentId={environmentId}
          onClose={close}
          onToggleWork={handleToggleWork}
          onSelectTab={handleSelectRailTab}
        />
      ) : null}
      {botLayout.dockedWorkPanel ? null : (
        <BotWorkPanel
          drawer={workDrawer}
          environmentId={environmentId}
          threadId={threadId}
          hideTabs={botLayout.railEdge !== null}
          railInset={botLayout.overlayRailInset}
          topInset={overlayTopInset}
          onCloseSheet={close}
        />
      )}
    </View>
  );

  return (
    <View className="flex-1">
      <AndroidHingeObserver onChange={(_, nextWindow) => setObservedHinge(nextWindow)} />
      {botLayout.fullScreenSheet ? null : (
        <GestureDetector gesture={tapBackdrop}>
          <Animated.View
            className="absolute inset-0"
            style={[{ backgroundColor: BACKDROP_COLOR[themeAppearance] }, backdropStyle]}
          />
        </GestureDetector>
      )}
      {/* React Native sends a moving view its whole style again with each commit, so its look is another view's. */}
      <Animated.View
        animatedProps={sheetProps}
        className="flex-1"
        style={[
          { marginTop: botLayout.fullScreenSheet ? 0 : insets.top + SHEET_TOP_GAP },
          sheetStyle,
        ]}
      >
        <BotSheetPicture>
          <View
            className={cn(
              "flex-1 overflow-hidden bg-screen",
              !botLayout.fullScreenSheet && "rounded-t-[28px]",
            )}
          >
            <GestureDetector gesture={workDrawer.gestures.open}>{body}</GestureDetector>
          </View>
        </BotSheetPicture>
      </Animated.View>
      {syncSheetOpen ? (
        <BotSyncSheet environmentId={environmentId} onClose={() => setSyncSheetOpen(false)} />
      ) : null}
    </View>
  );
}

function BotSyncStatusDot({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const status = useAtomValue(botSync.statusValueAtom(environmentId));
  const presentation = deriveBotSyncPresentation(status);
  if (presentation === null) return null;
  const colorClass =
    presentation.tone === "error"
      ? "bg-danger-foreground"
      : presentation.tone === "warning"
        ? "bg-warning-foreground"
        : presentation.tone === "success"
          ? "bg-adaptive-emerald-600-400"
          : "bg-adaptive-sky-600-400";
  return <View className={cn("size-2 shrink-0 rounded-full", colorClass)} />;
}

function BotMachineMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly onChooseMachine: (choice: BotMachinePreferences) => void;
  readonly onOpenSync: () => void;
  readonly children: (machine: string) => ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { environments } = useEnvironments();
  const syncStatus = useAtomValue(botSync.statusValueAtom(props.environmentId));
  const syncPresentation = deriveBotSyncPresentation(syncStatus);
  const botMachines = useAtomValue(botMachinesAtom);
  const { botFollowsRunningMachine } = useAtomValue(botMachineChoiceAtom);
  const shown = botMachines.find((machine) => machine.environmentId === props.environmentId);
  const labelOf = (id: EnvironmentId) =>
    environments.find((entry) => entry.environmentId === id)?.label ?? id;
  const shownLabel = labelOf(props.environmentId);
  const syncActionTitle =
    syncPresentation?.kind === "off"
      ? gt`Bot sync: Off (set up…)`
      : syncPresentation?.kind === "no-main-machine"
        ? gt`Bot sync: No main machine (set up…)`
        : syncPresentation?.kind === "different-model"
          ? gt`Bot sync: Different model…`
          : syncPresentation?.kind === "peer-offline"
            ? syncStatus?.role === "standby"
              ? gt`Bot sync: Running machine offline…`
              : gt`Bot sync: Backup offline…`
            : syncPresentation?.kind === "error"
              ? gt`Bot sync: Sync error…`
              : syncPresentation?.kind === "stale"
                ? gt`Bot sync: Sync delayed…`
                : syncPresentation?.kind === "failover-active"
                  ? gt`Bot sync: Running as backup…`
                  : syncPresentation?.kind === "healthy-primary"
                    ? gt`Bot sync: Running here…`
                    : syncPresentation?.kind === "healthy-standby"
                      ? gt`Bot sync: Backup ready…`
                      : gt`Bot sync…`;
  const stateLabel =
    shown?.state === "backup"
      ? m(botMachineStateLabel("backup"))
      : syncPresentation?.kind === "different-model"
        ? gt`Different model`
        : null;

  return (
    <Menu
      accessibilityLabel={gt`Choose the bot's machine`}
      style={MACHINE_MENU_STYLE}
      actions={[
        ...botMachines.map(({ environmentId, state, selectable }) => ({
          id: JSON.stringify(environmentId),
          title: labelOf(environmentId),
          ...(state === null ? {} : { subtitle: m(botMachineStateLabel(state)) }),
          attributes: { disabled: !selectable },
          state: environmentId === props.environmentId ? ("on" as const) : ("off" as const),
        })),
        ...(shown?.paired
          ? [
              {
                id: "follow-running-bot",
                title: gt`Follow the running bot`,
                state: botFollowsRunningMachine ? ("on" as const) : ("off" as const),
              },
            ]
          : []),
        { id: "bot-sync", title: syncActionTitle },
        { id: "manage-environments", title: gt`Manage environments` },
      ]}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "bot-sync") {
          props.onOpenSync();
          return;
        }
        if (nativeEvent.event === "manage-environments") {
          openSettings(navigation, "SettingsEnvironments");
          return;
        }
        if (nativeEvent.event === "follow-running-bot") {
          props.onChooseMachine(
            botFollowsRunningMachine
              ? pickedBotMachine(props.environmentId)
              : { botFollowsRunningMachine: true },
          );
          return;
        }
        const selected = botMachines.find(
          (entry) => JSON.stringify(entry.environmentId) === nativeEvent.event,
        );
        if (selected) props.onChooseMachine(pickedBotMachine(selected.environmentId));
      }}
    >
      {props.children(stateLabel === null ? shownLabel : `${shownLabel} · ${stateLabel}`)}
    </Menu>
  );
}

/** Top-left machine picker used when close and work controls live on the vertical rail. */
function BotMachineCornerHeader(props: {
  readonly environmentId: EnvironmentId;
  readonly onChooseMachine: (choice: BotMachinePreferences) => void;
  readonly onOpenSync: () => void;
  readonly compact: boolean;
  readonly topPadding: number;
  readonly leftPadding: number;
  readonly onLayout: (event: LayoutChangeEvent) => void;
}) {
  const gt = useGT();
  return (
    <View
      pointerEvents="box-none"
      onLayout={props.onLayout}
      className="absolute inset-x-0 top-0 z-10 flex-row items-center gap-2"
      style={{ paddingTop: props.topPadding, paddingLeft: props.leftPadding, paddingRight: 12 }}
    >
      <BotMachineMenu
        environmentId={props.environmentId}
        onChooseMachine={props.onChooseMachine}
        onOpenSync={props.onOpenSync}
      >
        {(machine) =>
          props.compact ? (
            <BotGlassPillSurface className="h-9 max-w-full justify-center">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Choose the bot's machine`}
                accessibilityValue={{ text: machine }}
                className="h-9 max-w-full flex-row items-center gap-1.5 px-3 active:opacity-70"
              >
                <SymbolView name="robot" size={14} tintColorClassName="accent-foreground" />
                <Text numberOfLines={1} className="shrink font-t3-semibold text-xs text-foreground">
                  {machine}
                </Text>
                <BotSyncStatusDot environmentId={props.environmentId} />
                <SymbolView name="chevron.down" size={10} tintColorClassName="accent-icon-muted" />
              </Pressable>
            </BotGlassPillSurface>
          ) : (
            <BotGlassPillSurface className="h-10 max-w-full justify-center">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Choose the bot's machine`}
                accessibilityValue={{ text: machine }}
                className="h-10 max-w-full flex-row items-center gap-1.5 px-3.5 active:opacity-70"
              >
                <SymbolView name="robot" size={15} tintColorClassName="accent-foreground" />
                <Text numberOfLines={1} className="shrink font-t3-semibold text-sm text-foreground">
                  {machine}
                </Text>
                <BotSyncStatusDot environmentId={props.environmentId} />
                <SymbolView name="chevron.down" size={11} tintColorClassName="accent-icon-muted" />
              </Pressable>
            </BotGlassPillSurface>
          )
        }
      </BotMachineMenu>
      <BotMessagesOnlyToggle
        className={props.compact ? "size-9" : "size-10"}
        iconSize={props.compact ? 15 : 16}
      />
    </View>
  );
}

function BotFloatingHeader(props: {
  readonly environmentId: EnvironmentId;
  readonly onChooseMachine: (choice: BotMachinePreferences) => void;
  readonly onOpenSync: () => void;
  readonly workShown: boolean;
  readonly onToggleWork: () => void;
  readonly onClose: () => void;
  readonly dragDown: ReturnType<typeof Gesture.Pan> | null;
  readonly topPadding: number;
  readonly horizontalInsetLeft: number;
  readonly horizontalInsetRight: number;
  readonly onLayout: (event: LayoutChangeEvent) => void;
}) {
  const gt = useGT();
  const content = (
    <View
      collapsable={false}
      pointerEvents="box-none"
      style={props.topPadding > 0 ? { paddingTop: props.topPadding } : undefined}
    >
      {props.dragDown !== null ? (
        <View className="items-center pb-1.5 pt-2">
          <View className="h-1 w-9 rounded-full bg-foreground/25" />
        </View>
      ) : null}
      <View
        pointerEvents="box-none"
        className="h-11 flex-row items-center"
        style={{
          paddingLeft: props.horizontalInsetLeft + 16,
          paddingRight: props.horizontalInsetRight + 16,
        }}
      >
        <CloseBotButton onPress={props.onClose} />
        <View
          pointerEvents="box-none"
          className="min-w-0 flex-1 flex-row items-center justify-center gap-2 px-2"
        >
          <BotMachineMenu
            environmentId={props.environmentId}
            onChooseMachine={props.onChooseMachine}
            onOpenSync={props.onOpenSync}
          >
            {(machine) => (
              <BotGlassPillSurface className="h-11 max-w-full justify-center">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Choose the bot's machine`}
                  accessibilityValue={{ text: machine }}
                  className="h-11 max-w-full flex-row items-center gap-1.5 px-4 active:opacity-70"
                >
                  <SymbolView name="robot" size={16} tintColorClassName="accent-foreground" />
                  <Text
                    numberOfLines={1}
                    className="shrink font-t3-semibold text-sm text-foreground"
                  >
                    {machine}
                  </Text>
                  <BotSyncStatusDot environmentId={props.environmentId} />
                  <SymbolView
                    name="chevron.down"
                    size={11}
                    tintColorClassName="accent-icon-muted"
                  />
                </Pressable>
              </BotGlassPillSurface>
            )}
          </BotMachineMenu>
          <BotMessagesOnlyToggle className="size-11" iconSize={17} />
        </View>
        <BotWorkButton
          environmentId={props.environmentId}
          shown={props.workShown}
          onPress={props.onToggleWork}
        />
      </View>
    </View>
  );

  return (
    <View
      pointerEvents="box-none"
      onLayout={props.onLayout}
      accessibilityElementsHidden={props.workShown}
      importantForAccessibility={props.workShown ? "no-hide-descendants" : "auto"}
      className="absolute inset-x-0 top-0 z-10"
    >
      {props.dragDown !== null ? (
        <GestureDetector gesture={props.dragDown}>{content}</GestureDetector>
      ) : (
        content
      )}
    </View>
  );
}

/**
 * Floating button opening the right-side work drawer, with a subtle stepping dot while the bot
 * works and a count badge when questions wait on the owner.
 */
function BotWorkButton(props: {
  readonly environmentId: EnvironmentId;
  readonly shown: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const { waitingCount: count, working, dotOpacity } = useBotChromeIndicators(props.environmentId);

  const baseLabel =
    count === 0
      ? gt`Agents, questions, and to-dos`
      : gt`${plural(
          { count },
          {
            one: part`Agents, questions, and to-dos, ${{ count }} waiting on you`,
            other: part`Agents, questions, and to-dos, ${{ count }} waiting on you`,
          },
        )}`;
  const accessibilityLabel = working ? gt`${{ label: baseLabel }}, working` : baseLabel;

  return (
    <View>
      <BotGlassPillSurface className="size-11 items-center justify-center">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          accessibilityState={{ busy: working, selected: props.shown }}
          onPress={props.onPress}
          className="size-11 items-center justify-center rounded-full active:opacity-70"
        >
          <SymbolView name="sidebar.right" size={20} tintColorClassName="accent-foreground" />
        </Pressable>
      </BotGlassPillSurface>
      {count > 0 ? (
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className="absolute -right-0.5 -top-0.5 min-w-[18px] items-center justify-center rounded-full bg-warning px-1 py-px"
        >
          <Text className="text-3xs font-t3-bold tabular-nums text-warning-foreground">
            {count}
          </Text>
        </View>
      ) : null}
      {working ? (
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className="absolute bottom-0.5 right-0.5 size-2.5 rounded-full border-[1.5px] border-screen bg-adaptive-sky-600-400"
          style={{ opacity: dotOpacity }}
        />
      ) : null}
    </View>
  );
}

/** Fades scrolled conversation smoothly behind the floating header pills. */
const SheetHeaderFade = withUniwind(
  function SheetHeaderFadeView({
    color,
    height,
    solidStopPercent,
  }: {
    color?: string;
    height: number;
    solidStopPercent: number;
  }) {
    if (!color) return null;
    const midAlpha = Platform.OS === "android" ? 0.96 : 0.85;
    return (
      <View
        pointerEvents="none"
        className="absolute inset-x-0 top-0"
        style={{
          height,
          experimental_backgroundImage: `linear-gradient(to bottom, ${color} 0%, ${themeColorWithAlpha(color, midAlpha)} ${solidStopPercent}%, ${themeColorWithAlpha(color, 0)} 100%)`,
        }}
      />
    );
  },
  { color: { fromClassName: "colorClassName", styleProperty: "accentColor" } },
);

/** Pins the bot chat pane's own top inset, settled width, and rail-cleared native metrics. */
function BotChatContextScope(props: {
  readonly topInset: number;
  readonly paneWidth: number;
  readonly safeLeft: number;
  readonly safeRight: number;
  readonly children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const column = useNativeColumnLayoutMetrics();
  return (
    <WorkspaceContentWidthContext value={null}>
      <WorkspaceSettledContentWidthContext value={props.paneWidth > 0 ? props.paneWidth : null}>
        <SafeAreaInsetsContext
          value={{ ...insets, top: 0, left: props.safeLeft, right: props.safeRight }}
        >
          <NativeColumnLayoutMetricsContext
            value={
              column === null
                ? null
                : {
                    ...column,
                    width: props.paneWidth > 0 ? props.paneWidth : column.width,
                    verticalBarEdge: "none",
                    reservedRegions: [],
                    safeArea: {
                      ...column.safeArea,
                      top: props.topInset,
                      left: props.safeLeft,
                      right: props.safeRight,
                    },
                  }
            }
          >
            <HeaderHeightContext value={props.topInset}>{props.children}</HeaderHeightContext>
          </NativeColumnLayoutMetricsContext>
        </SafeAreaInsetsContext>
      </WorkspaceSettledContentWidthContext>
    </WorkspaceContentWidthContext>
  );
}

/** What a new No project thread on the machine would start with, or null without a usable model. */
function botThreadLaunchInput(
  config: ServerConfig,
  projects: ReadonlyArray<EnvironmentProject>,
): EnsureBotThreadInput | null {
  const scratch =
    projects.find((project) => isScratchProject(project, config.scratchWorkspaceRoot)) ?? null;
  const modelSelection = scheduledTaskDefaultModel(config, scratch);
  if (modelSelection === null) return null;
  return {
    modelSelection,
    runtimeMode: resolveNewThreadRuntimeMode(
      undefined,
      config.settings.defaultRuntimeMode,
      config.managedPolicy,
    ),
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    creationSource: "mobile",
  };
}

/**
 * Creates the machine's bot thread the first time the sheet finds it missing on a synced
 * machine. Until the machine syncs, the thread screen shows its own connection states. Keyed by
 * machine, so picking another one starts over.
 */
function BotThreadGate(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const shell = useThreadShell(scopeThreadRef(props.environmentId, props.threadId));
  const readiness = useEnvironmentShellReadiness(props.environmentId);
  const runtime = useRemoteEnvironmentRuntime(props.environmentId);
  const projects = useProjects();
  const ensureBotThread = useAtomCommand(projectEnvironment.ensureBotThread, {
    label: "ensure bot thread",
    reportFailure: false,
  });
  const [outcome, setOutcome] = useState<
    { readonly created: true } | { readonly error: unknown } | null
  >(null);
  const failure = outcome !== null && "error" in outcome ? outcome : null;
  const { open } = use(KeptScreenContext);
  if (!open && failure !== null) setOutcome(null);
  const settled = outcome !== null;
  const missing = shell === null && readiness.synced && runtime?.connectionState === "connected";
  const config = runtime?.serverConfig ?? null;
  const launchInput =
    !missing || config === null
      ? null
      : botThreadLaunchInput(
          config,
          projects.filter((project) => project.environmentId === props.environmentId),
        );
  const canLaunch = launchInput !== null;
  const create = useEffectEvent(() =>
    launchInput === null
      ? null
      : ensureBotThread({ environmentId: props.environmentId, input: launchInput }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- creates the bot thread on the server once the sheet shows a synced machine without one
  useEffect(() => {
    if (!open || !missing || !canLaunch || settled) return;
    void create()?.then((result) => {
      if (result._tag === "Success") setOutcome({ created: true });
      else if (!isAtomCommandInterrupted(result)) {
        setOutcome({ error: squashAtomCommandFailure(result) });
      }
    });
  }, [open, missing, canLaunch, settled]);

  // A created thread opens even before its row reaches the shell; the thread screen waits for it.
  if (!missing || (outcome !== null && "created" in outcome)) return props.children;
  if (!canLaunch || failure !== null) {
    return (
      <View className="flex-1 items-center justify-center gap-4 px-8">
        <View className="items-center gap-1.5">
          <Text textRole="title" className="text-center font-t3-bold text-foreground">
            {gt`Could not start the bot`}
          </Text>
          <Text textRole="body" className="text-center text-foreground-muted">
            {failure === null
              ? gt`No model is available on this machine.`
              : (errorDisplayMessage(failure.error, m) ??
                gt`The bot's thread could not be created.`)}
          </Text>
        </View>
        {failure === null ? null : (
          <Button label={gt`Try again`} onPress={() => setOutcome(null)} />
        )}
      </View>
    );
  }
  return (
    <LoadingScreen message={gt`Starting the bot…`} messagePlacement="above-spinner" embedded />
  );
}
