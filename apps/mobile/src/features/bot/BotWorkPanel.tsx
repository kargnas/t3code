import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  BOT_ACTIVITY_TURN_ITEM_TAIL,
  findLatestActiveBotAssistantItemId,
  resolveBotAgentText,
  type PairedBotPeer,
} from "@t3tools/client-runtime/state/bot";
import {
  deriveBotWorkAgents,
  deriveThreadTurnSubagents,
  resolveSubagentPillSegment,
  type BotWorkAgent as Agent,
} from "@t3tools/client-runtime/state/bot-agents";
import {
  BOT_TODO_SUMMARY_ORDER,
  botMessageSourceId,
  botQuestionKey,
  botThreadAgent,
  botTodoRowKey,
  canCloseBotTodo,
  canDeleteBotTodo,
  collectReopenedRemoteTaskIds,
  countBotTodos,
  countBotTodoSummary,
  countClosedBotTodosInTrees,
  deriveBotReviewSection,
  findBotQuestionMessage,
  groupBotAgentsByRepository,
  hasBotReviewRows,
  isBotTodoClosed,
  isBotTodoCollapsed,
  isBotTodoCollapsedByDefault,
  isKnownBotTodoStatus,
  openBotTodoCount,
  partitionBotSettledAgents,
  resolveBotTodoRowPresentation,
  resolveClosedTodoGroupRowPresentation,
  reviewBotTodoCount,
  toggleCollapsedBotTodo,
  totalBotTodoCount,
  visibleBotTodoRows,
  type BotAgentGroup,
  type BotCodingRepoGroup,
  type BotQuestion,
  type BotTodo,
  type BotTodoCounts,
  type BotTodoStatus,
  type BotWorkTab,
  type KnownBotTodoStatus,
} from "@t3tools/client-runtime/state/bot-work";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import {
  resolveThreadWorkingStartedAt,
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  formatModelSelectionEffort,
  presentProviderGoal,
  splitPendingBackgroundWork,
  threadLimitRecoveryOwnsSnooze,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  effectiveSnoozed,
  isThreadWokeUnseen,
  snoozeRemainingLabel,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  subagentThreadTarget,
  type SubagentThreadTarget,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import { subagentRequest } from "@t3tools/client-runtime/state/threads";
import { resolveThreadCurrentPullRequestLink } from "@t3tools/client-runtime/thread-pull-requests";

import { formatModelSlugName, resolveSelectableModel } from "@t3tools/shared/model";
import { formatLiveDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";

import { AnimatedLegendList } from "@legendapp/list/reanimated";
import { part, plural, useGT, useMessages } from "gt-react-native";
import {
  startTransition,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Keyboard,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type ScrollViewInstance,
  type ViewInstance,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { LIST_SECTION_RADIUS } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { useStableCallback } from "../../lib/useStableCallback";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { botCleanViewAtom, pairedBotWorkSourcesAtom } from "../../state/bot";
import { useEnvironmentServerConfig, useProjects, useQuietThreadShell } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useLinkedThreadReach } from "../../state/linkedThread";
import { saveMobilePreferences } from "../../state/preferences";
import { serverEnvironment } from "../../state/server";
import type { BotTodoTab } from "../../persistence/mobile-preferences";
import { useEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
  threadFamilies,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  useAssistantMessageText,
  useTimelineVisibleTurnItemsWithLiveReasoning,
} from "../../state/use-thread-detail";
import { setThreadCompletionsMuted } from "../home/useThreadListActions";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useBotDeviceTimestampPartsFormatter, WorkingDots } from "../threads/BotFeedBubbles";
import { ComposerContextWindowMeter } from "../threads/ComposerContextWindowMeter";
import { useSubagentElapsed, useThreadHasSubagents } from "../threads/ThreadAgentsSheet";
import { ThreadDeliveryStatusBar } from "../threads/ThreadDeliveryStatusBar";
import { useThreadQueuedCount } from "../threads/ThreadQueueControl";
import type { ExistingThreadSettingsRouteParams } from "../threads/ThreadSettingsSheet";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { useVisibleElapsedClock } from "../threads/use-visible-second-clock";
import { useOpenLinkedThreadRead } from "../threads/useOpenLinkedThread";
import { useBotQuestionLinks } from "./BotQuestionLinks";
import { REPEATED_PRESS_GUARD } from "./BotQuestionsUnderRow";
import {
  BotQuestionRow,
  SendBotAnswersButton,
  useBotQuestionAnswers,
  useBotQuestions,
} from "./BotQuestions";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import {
  BotReviewHeader,
  BotReviewHint,
  BotReviewProvider,
  BotReviewSinglesLabel,
  BotReviewTodo,
  BotReviewUndoRow,
  BotTodoCloseError,
  BotTodoRowProblem,
  ShowTodoMessageButton,
  SwipeToCloseTodo,
} from "./BotReviewTodos";
import { useBotTodoMessageLinks, type BotTodoMessageLinks } from "./BotTodoMessages";
import { BotTodoTimeLabelsRow, useBotTodoTimeLabels } from "./BotTodoTimes";
import { BotTokenUsagePage } from "./BotTokenUsagePage";
import { mentionMobileBotTodo, useBotTodos, useMobileBotTodoClose } from "./botTodoClose";
import {
  botWorkPanelPreferencesAtom,
  saveBotWorkPanelPreferences,
  useBotWorkTab,
} from "./botWorkPanelPreferences";
import { requestMobileBotTodoDelete } from "./botTodoDelete";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { hasAnyThreadDeliveryStatus } from "@t3tools/contracts/threadDeliveryStatus";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import {
  MessageId,
  type EnvironmentId,
  type NodeId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { BotSyncedCodingAgent } from "@t3tools/contracts/botSync";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import {
  Easing,
  LinearTransition,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

const OPEN_MS = 280;
const CLOSE_MS = 220;
const MIN_SETTLE_MS = 120;
const FLING_VELOCITY = 500;
const EDGE_WIDTH = 32;
const DRAWER_MAX_WIDTH = 380;
const CONVERSATION_PEEK = 56;
const CLOSED_LIST_LIMIT = 20;
const TODO_INDENT = 16;
// Deeper to-dos keep the indent of this level, so a deep tree still fits the drawer.
const TODO_INDENT_LEVELS = 5;
const TODO_TAB_ORDER: ReadonlyArray<BotTodoTab> = ["review", "open"];
type TodoSection = "open" | "review" | "ungrouped" | "closed";
const SCRIM_COLOR = {
  light: "rgba(0, 0, 0, 0.35)",
  dark: "rgba(0, 0, 0, 0.5)",
} as const;

const ROW_LAYOUT = LinearTransition.duration(OPEN_MS)
  .easing(Easing.out(Easing.cubic))
  .reduceMotion(ReduceMotion.System);
const PAGE_TIMING = {
  duration: OPEN_MS,
  easing: Easing.out(Easing.cubic),
  reduceMotion: ReduceMotion.System,
};

function settleDrawer(progress: SharedValue<number>, toOpen: boolean, onClosed: () => void) {
  "worklet";
  const remaining = toOpen ? 1 - progress.value : progress.value;
  progress.value = withTiming(
    toOpen ? 1 : 0,
    {
      duration: Math.max(MIN_SETTLE_MS, (toOpen ? OPEN_MS : CLOSE_MS) * remaining),
      easing: Easing.out(Easing.cubic),
    },
    (finished) => {
      if (finished && !toOpen) runOnJS(onClosed)();
    },
  );
}

/**
 * The state of the bot sheet's work drawer, which slides in from the trailing edge so it does
 * not share an axis with the sheet's own drag down. `shown` stays true until the drawer has
 * slid out, so its content can leave with it.
 */
export function useBotWorkDrawer(options?: {
  readonly width?: number;
  readonly edge?: "left" | "right";
  readonly enabled?: boolean;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const width = options?.width ?? Math.min(windowWidth - CONVERSATION_PEEK, DRAWER_MAX_WIDTH);
  const edge = options?.edge ?? "right";
  const enabled = options?.enabled ?? true;
  const progress = useSharedValue(0);
  const drawerWidth = useSharedValue(width);
  const dragStart = useSharedValue(0);
  const [shown, setShown] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the worklet drawer width aligned after fold, unfold, or rotation
  useEffect(() => {
    drawerWidth.set(width);
  }, [drawerWidth, width]);

  if (!enabled && shown) {
    setShown(false);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets slide progress when transitioning from overlay drawer into docked mode
  useEffect(() => {
    if (!enabled) progress.set(0);
  }, [enabled, progress]);

  const show = () => {
    Keyboard.dismiss();
    setShown(true);
  };
  const hide = () => setShown(false);
  // The slide starts first: it runs on the UI thread, so it need not wait until the content is drawn.
  const open = () => {
    settleDrawer(progress, true, hide);
    show();
  };
  const [gestures] = useState(() => {
    // Both pans move the drawer from where it is, so one that starts on an open or moving
    // drawer does not make it jump. Outside a `Gesture` chain the Babel plugin does not see
    // these callbacks, so each one says it is a worklet to stay on the UI thread.
    const follow = (pan: ReturnType<typeof Gesture.Pan>, sign: 1 | -1) =>
      pan
        .failOffsetY([-16, 16])
        .onStart(() => {
          "worklet";
          dragStart.value = progress.value;
          runOnJS(show)();
        })
        .onUpdate((event) => {
          "worklet";
          progress.value = Math.min(
            1,
            Math.max(0, dragStart.value - (sign * event.translationX) / drawerWidth.value),
          );
        })
        .onEnd((event) => {
          "worklet";
          const fling = Math.abs(event.velocityX) > FLING_VELOCITY;
          settleDrawer(progress, fling ? sign * event.velocityX < 0 : progress.value > 0.5, hide);
        });
    return {
      openRight: follow(
        Gesture.Pan().hitSlop({ right: 0, width: EDGE_WIDTH }).activeOffsetX(-12),
        1,
      ),
      closeRight: follow(Gesture.Pan().activeOffsetX(12), 1),
      openLeft: follow(Gesture.Pan().hitSlop({ left: 0, width: EDGE_WIDTH }).activeOffsetX(12), -1),
      closeLeft: follow(Gesture.Pan().activeOffsetX(-12), -1),
      disabledOpen: Gesture.Pan().enabled(false),
      dismiss: Gesture.Tap().onStart(() => settleDrawer(progress, false, hide)),
    };
  });

  return {
    width,
    edge,
    progress,
    drawerWidth,
    onLayout: (event: LayoutChangeEvent) => {
      drawerWidth.set(event.nativeEvent.layout.width);
    },
    shown,
    gestures: {
      open: !enabled
        ? gestures.disabledOpen
        : edge === "left"
          ? gestures.openLeft
          : gestures.openRight,
      close: edge === "left" ? gestures.closeLeft : gestures.closeRight,
      dismiss: gestures.dismiss,
    },
    open,
    toggle: () => (shown ? settleDrawer(progress, false, hide) : open()),
    close: () => settleDrawer(progress, false, hide),
    closeAtOnce: () => {
      progress.set(0);
      hide();
    },
  };
}

type BotWorkDrawer = ReturnType<typeof useBotWorkDrawer>;

/** The drawer over the bot's conversation: live status, agents, questions, to-dos, tokens, and controls. */
export function BotWorkPanel(props: {
  readonly drawer: BotWorkDrawer;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly hideTabs?: boolean;
  readonly railInset?: number;
  readonly topInset?: number;
  readonly onCloseSheet: () => void;
}) {
  const { drawer } = props;
  const edge = drawer.edge;
  const railInset = props.railInset ?? 0;
  const gt = useGT();
  const { themeAppearance } = useAppearancePreferences();
  const { progress, drawerWidth } = drawer;
  const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const drawerStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: (edge === "left" ? -1 : 1) * (1 - progress.value) * drawerWidth.value,
      },
    ],
  }));

  return (
    <GestureDetector gesture={drawer.gestures.close}>
      <View
        className="absolute inset-y-0 z-20 overflow-hidden"
        style={{
          left: edge === "left" ? railInset : 0,
          right: edge === "right" ? railInset : 0,
        }}
        pointerEvents={drawer.shown ? "box-none" : "none"}
        accessibilityViewIsModal={drawer.shown && railInset === 0}
      >
        <GestureDetector gesture={drawer.gestures.dismiss}>
          <Animated.View
            accessibilityRole="button"
            accessibilityLabel={gt`Close agents, questions, and to-dos`}
            accessibilityElementsHidden={!drawer.shown}
            importantForAccessibility={drawer.shown ? "yes" : "no-hide-descendants"}
            className="absolute inset-0"
            style={[{ backgroundColor: SCRIM_COLOR[themeAppearance] }, scrimStyle]}
          />
        </GestureDetector>
        <Animated.View
          className={cn(
            "absolute inset-y-0 overflow-hidden bg-sheet-solid",
            edge === "left" ? "left-0" : "right-0",
          )}
          style={[
            {
              width: drawer.width,
              ...(edge === "left"
                ? {
                    borderTopRightRadius: LIST_SECTION_RADIUS,
                    borderBottomRightRadius: LIST_SECTION_RADIUS,
                  }
                : {
                    borderTopLeftRadius: LIST_SECTION_RADIUS,
                    borderBottomLeftRadius: LIST_SECTION_RADIUS,
                  }),
            },
            drawerStyle,
          ]}
          onLayout={drawer.onLayout}
        >
          {drawer.shown ? (
            <BotWorkContent
              environmentId={props.environmentId}
              threadId={props.threadId}
              width={drawer.width}
              hideTabs={props.hideTabs}
              topInset={props.topInset}
              onCloseDrawer={drawer.close}
              onCloseSheet={props.onCloseSheet}
            />
          ) : null}
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const isoOf = (value: DateTime.Utc | null) => (value === null ? null : DateTime.formatIso(value));
const modelName = (slug: string | null | undefined) =>
  slug ? formatModelSlugName(slug.slice(slug.lastIndexOf("/") + 1)) : null;

const EMPTY_REOPENED_REMOTE_TASKS: ReadonlySet<NodeId> = new Set();

const reopenedRemoteTasksAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  let previous: ReadonlySet<NodeId> = EMPTY_REOPENED_REMOTE_TASKS;
  return Atom.make((get) => {
    const tasks = get(environmentThreadDetails.subagentsSourceAtom(ref))?.subagents ?? [];
    const next = collectReopenedRemoteTaskIds(tasks, (child) =>
      get(environmentThreadShells.quietThreadShellAtom(child)),
    );
    if (previous.size === next.size) {
      let same = true;
      for (const id of next) {
        if (!previous.has(id)) {
          same = false;
          break;
        }
      }
      if (same) return previous;
    }
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`mobile-bot-reopened-remote-tasks:${key}`));
});

/** Mounts a paired peer bot's lightweight thread-family shells so its settled local delegations load. */
function PeerBotFamilyMount({ peer }: { readonly peer: PairedBotPeer }) {
  useAtomMount(threadFamilies.mountAtom(peer.environmentId, peer.threadId, "sheet"));
  return null;
}

/** What any paired bot started, newest first, in the groups the web sidebar uses. */
function useBotAgents(environmentId: EnvironmentId, threadId: ThreadId) {
  const messages = useMessages();
  const botRef = scopeThreadRef(environmentId, threadId);
  const shells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  useAtomMount(threadFamilies.mountAtom(environmentId, threadId, "sheet"));
  const excludedChildIds = useAtomValue(environmentThreadShells.excludedSubagentIdsAtom(botRef));
  const projection = useAtomValue(environmentThreadDetails.subagentsSourceAtom(botRef));
  const subagentShells = useAtomValue(environmentThreadShells.descendantSubagentsAtom(botRef));
  const reopenedRemoteTasks = useAtomValue(reopenedRemoteTasksAtomFamily(threadKey(botRef)));
  const pairedWork = useAtomValue(pairedBotWorkSourcesAtom({ environmentId, threadId }));
  const { agents } = deriveBotWorkAgents({
    botRef,
    shells,
    projection,
    subagentShells,
    reopenedRemoteTasks,
    excludedChildIds,
    pairedWork,
    resolve: messages,
  });
  return { agents, peers: pairedWork.peers };
}

export function BotWorkContent(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly width: number;
  readonly hideTabs?: boolean;
  readonly topInset?: number;
  readonly surfaceClassName?: "bg-sheet-solid" | "bg-drawer";
  readonly onCloseDrawer?: () => void;
  readonly onCloseSheet: () => void;
}) {
  const { width } = props;
  const surfaceClassName = props.surfaceClassName ?? "bg-sheet-solid";
  const gt = useGT();
  const botRef = scopeThreadRef(props.environmentId, props.threadId);
  const botShell = useQuietThreadShell(botRef);
  const { agents, peers } = useBotAgents(props.environmentId, props.threadId);
  const projects = useProjects();
  const { todoFile, file, rawTodos, todos, todosWithHeld, held, reviewCount } = useBotTodos(
    props.environmentId,
    botShell,
  );
  const questions = useBotQuestions(props.environmentId, botShell);
  const { environments } = useEnvironments();
  const showSettledMachine = peers.length > 1;
  const remotePeers = peers.filter(
    (peer) => peer.environmentId !== props.environmentId || peer.threadId !== props.threadId,
  );
  const reach = useLinkedThreadReach(
    props.environmentId,
    agents.flatMap((agent) =>
      agent.kind === "task" && agent.row.subagent !== null ? [agent.row.subagent] : [],
    ),
  );
  const toggledTodoSections =
    useAtomValue(botWorkPanelPreferencesAtom, (saved) => saved.botTodoToggledSections) ?? [];
  const collapsedKeys =
    useAtomValue(botWorkPanelPreferencesAtom, (saved) => saved.botCollapsedTodos) ?? [];
  // Closed to-dos only grow, so that section starts collapsed and the others start open.
  const todoSectionExpanded = (section: TodoSection) =>
    (section !== "closed") !== toggledTodoSections.includes(section);
  const toggleTodoSection = (section: TodoSection) =>
    saveBotWorkPanelPreferences({
      botTodoToggledSections: toggledTodoSections.includes(section)
        ? toggledTodoSections.filter((key) => key !== section)
        : [...toggledTodoSections, section],
    });
  const [finishedShown, setFinishedShown] = useState(CLOSED_LIST_LIMIT);
  const [settledExpanded, setSettledExpanded] = useState(true);
  const [settledShowAll, setSettledShowAll] = useState(false);
  const [closedShown, setClosedShown] = useState(CLOSED_LIST_LIMIT);
  const [expandedClosedTodoIds, setExpandedClosedTodoIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [openTexts, setOpenTexts] = useState<ReadonlySet<string>>(() => new Set());
  const toggleText = (rowKey: string) => {
    setOpenTexts((current) => {
      const next = new Set(current);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  };
  const toggleExpandedClosedTodos = (id: string) => {
    setExpandedClosedTodoIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const [expandedReviewGroupIds, setExpandedReviewGroupIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const toggleExpandedReviewGroup = (id: string) => {
    setExpandedReviewGroupIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const [collapsedCodingRepoKeys, setCollapsedCodingRepoKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const toggleCodingRepo = (nodeKey: string) => {
    setCollapsedCodingRepoKeys((current) => {
      const next = new Set(current);
      if (next.has(nodeKey)) next.delete(nodeKey);
      else next.add(nodeKey);
      return next;
    });
  };
  const nowMs = useNowMinuteMs();
  const formatTimestamp = useBotDeviceTimestampPartsFormatter();
  const projectsByKey = new Map<string, EnvironmentProject>();
  const projectsByTitle = new Map<string, EnvironmentProject>();
  for (const project of projects) {
    projectsByKey.set(
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project,
    );
    const normalizedTitle = project.title.trim().toLowerCase();
    if (!project.isScratch && normalizedTitle.length > 0 && !projectsByTitle.has(normalizedTitle)) {
      projectsByTitle.set(normalizedTitle, project);
    }
  }
  const machineOf = (environmentId: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === environmentId)?.label ??
    peers.find((peer) => peer.environmentId === environmentId)?.peerLabel ??
    null;
  const describeAgent = (agent: Agent) => {
    if (agent.kind === "synced") {
      const normalizedTitle = agent.agent.projectTitle?.trim().toLowerCase() ?? "";
      const matchedProject =
        normalizedTitle.length > 0 ? (projectsByTitle.get(normalizedTitle) ?? null) : null;
      return {
        project: matchedProject,
        machine: machineOf(agent.agent.environmentId) ?? agent.machineLabel,
        fallbackRepoName: matchedProject === null ? agent.agent.projectTitle : null,
      };
    }
    return {
      project:
        agent.projectRef === null
          ? null
          : (projectsByKey.get(scopedProjectKey(agent.projectRef)) ?? null),
      machine:
        agent.kind === "thread"
          ? machineOf(agent.shell.environmentId)
          : (agent.row.subagent?.remoteChild?.label ??
            machineOf(
              agent.row.subagent?.remoteChild?.environmentId ?? agent.sourceBotRef.environmentId,
            )),
    };
  };
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const canOperateTodos = canOperate && botShell !== null;
  const {
    canClose: canCloseTodos,
    closeErrors,
    closeNow,
    closeSwipedTodo,
    holdClose,
    undoClose,
  } = useMobileBotTodoClose(props.environmentId);
  const todoListRef = useRef<ScrollViewInstance>(null);
  const handleSwipeCloseTodo = useStableCallback((targetTodo: BotTodo) => {
    void closeSwipedTodo(targetTodo);
  });
  const handleMentionTodo = (targetTodo: BotTodo) => {
    if (!canOperateTodos) return;
    props.onCloseDrawer?.();
    mentionMobileBotTodo(botRef, targetTodo);
  };
  const { links: messageLinks, sheet: messageSheet } = useBotTodoMessageLinks(
    botRef,
    props.onCloseDrawer,
  );
  const collapsedPrefix = `${props.environmentId}:`;
  const collapsedTodos = new Set(
    collapsedKeys.flatMap((key) =>
      key.startsWith(collapsedPrefix) ? [key.slice(collapsedPrefix.length)] : [],
    ),
  );
  const toggleTodo = (id: string) => {
    if (todosWithHeld === null) return;
    saveBotWorkPanelPreferences({
      botCollapsedTodos: [
        ...collapsedKeys.filter((key) => !key.startsWith(collapsedPrefix)),
        ...toggleCollapsedBotTodo(collapsedTodos, id, todosWithHeld).map(
          (todoId) => collapsedPrefix + todoId,
        ),
      ],
    });
  };

  // Every section's rows of a tab are items of that tab's one list, so a row that changes
  // section keeps its element and slides to its new place. Rows are opaque because on Android a
  // re-inserted row can start its slide a JS task after its siblings, so rows pass over rows.
  const reviewRows: ReactElement[] = [];
  const openRows: ReactElement[] = [];
  const agentRows: ReactElement[] = [];
  const add = (rows: ReactElement[], key: string, child: ReactNode) =>
    rows.push(
      <View key={key} className={surfaceClassName}>
        {child}
      </View>,
    );
  const addTreeAgent = (agent: Agent, showMachine: boolean, isLast: boolean) =>
    add(
      agentRows,
      agent.key,
      agent.kind === "thread" ? (
        <ThreadAgentRow
          shell={agent.shell}
          machine={machineOf(agent.shell.environmentId)}
          showMachine={showMachine}
          isLast={isLast}
        />
      ) : agent.kind === "task" ? (
        <TaskAgentRow
          row={agent.row}
          group={agent.group}
          machine={
            agent.row.subagent?.remoteChild?.label ??
            machineOf(
              agent.row.subagent?.remoteChild?.environmentId ?? agent.sourceBotRef.environmentId,
            )
          }
          workingStartedAt={agent.workingStartedAt}
          showMachine={showMachine}
          isLast={isLast}
          environmentId={agent.sourceBotRef.environmentId}
          threadId={agent.sourceBotRef.threadId}
          reach={reach}
        />
      ) : (
        <SyncedAgentRow
          agent={agent.agent}
          machine={machineOf(agent.agent.environmentId) ?? agent.machineLabel}
          showMachine={showMachine}
          isLast={isLast}
        />
      ),
    );
  const addCodingRepoGroups = (
    sectionKey: Exclude<BotAgentGroup, "settled">,
    list: ReadonlyArray<Agent>,
    dimmed = false,
  ) => {
    const groups = groupBotAgentsByRepository(list, describeAgent);
    for (const group of groups) {
      const nodeKey = `${sectionKey}:${group.key}`;
      const expanded = !collapsedCodingRepoKeys.has(nodeKey);
      add(
        agentRows,
        `repo:${nodeKey}`,
        <CodingRepoHeaderRow
          group={group}
          expanded={expanded}
          dimmed={dimmed}
          onToggle={() => toggleCodingRepo(nodeKey)}
        />,
      );
      if (expanded) {
        group.items.forEach((agent, index) =>
          addTreeAgent(agent, group.hasMultipleMachines, index === group.items.length - 1),
        );
      }
    }
  };
  const addCodingRepoSection = (
    sectionKey: Exclude<BotAgentGroup, "settled">,
    rowKey: string,
    title: string,
    list: ReadonlyArray<Agent>,
  ) => {
    if (list.length === 0) return;
    add(agentRows, rowKey, <SectionHeader title={title} count={list.length} />);
    addCodingRepoGroups(sectionKey, list);
  };
  const addSettledAgent = (agent: Agent) =>
    add(
      agentRows,
      agent.key,
      agent.kind === "thread" ? (
        <SettledThreadAgentRow
          shell={agent.shell}
          machine={showSettledMachine ? machineOf(agent.shell.environmentId) : null}
          settledAt={agent.settledAtIso}
        />
      ) : agent.kind === "task" ? (
        <SettledTaskAgentRow
          row={agent.row}
          remoteTitle={agent.remoteTitle}
          machine={
            showSettledMachine
              ? (agent.row.subagent?.remoteChild?.label ??
                machineOf(agent.sourceBotRef.environmentId))
              : null
          }
          settledAt={agent.settledAtIso}
          environmentId={agent.sourceBotRef.environmentId}
          threadId={agent.sourceBotRef.threadId}
          reach={reach}
        />
      ) : (
        <SettledSyncedAgentRow
          agent={agent.agent}
          machine={machineOf(agent.agent.environmentId) ?? agent.machineLabel}
          settledAt={agent.settledAtIso}
        />
      ),
    );
  const addTodoRow = (rows: ReactElement[], todo: BotTodo, row: ReactElement) => {
    const failure = canCloseBotTodo(todo) ? closeErrors.get(todo.id) : undefined;
    const messageNotice = messageLinks?.noticeOf(todo) ?? null;
    add(
      rows,
      `todo:${todo.id}`,
      <>
        {canCloseTodos && canCloseBotTodo(todo) ? (
          <SwipeToCloseTodo
            environmentId={props.environmentId}
            todo={todo}
            width={width - 2 * pagePaddingOf(width)}
            surfaceClassName={surfaceClassName}
            onClose={handleSwipeCloseTodo}
          >
            {row}
          </SwipeToCloseTodo>
        ) : (
          row
        )}
        {failure === undefined ? null : <BotTodoCloseError failure={failure} />}
        {messageNotice === null ? null : <BotTodoRowProblem text={messageNotice} />}
      </>,
    );
  };
  const addTodoTrees = (rows: ReactElement[], trees: ReadonlyArray<BotTodo>) => {
    for (const row of visibleBotTodoRows(
      trees,
      collapsedTodos,
      expandedClosedTodoIds,
      expandedReviewGroupIds,
    )) {
      if (row.kind === "closed-group") {
        const closedPresentation = resolveClosedTodoGroupRowPresentation({
          parent: row.parent,
          depth: row.depth,
          insideReviewGroup: row.insideReviewGroup,
          maxIndentLevels: TODO_INDENT_LEVELS,
        });
        add(
          rows,
          `todo-closed:${row.parent.id}`,
          <CompletedTodosRow
            indentLevel={closedPresentation.indentLevel}
            count={row.count}
            expanded={row.expanded}
            under={closedPresentation.parentLabel}
            onToggle={() => toggleExpandedClosedTodos(row.parent.id)}
          />,
        );
        continue;
      }
      const { todo, depth, parent, reviewGroupDepth, insideReviewGroup } = row;
      const presentation = resolveBotTodoRowPresentation({
        depth,
        parent,
        insideReviewGroup,
        maxIndentLevels: TODO_INDENT_LEVELS,
      });
      const isCollapsed =
        todo.children.length === 0
          ? null
          : isBotTodoCollapsed(todo, collapsedTodos, expandedReviewGroupIds, reviewGroupDepth);
      const onToggleRow = () => {
        if (isBotTodoCollapsedByDefault(todo, reviewGroupDepth)) {
          toggleExpandedReviewGroup(todo.id);
        } else {
          toggleTodo(botTodoRowKey(todo));
        }
      };
      const closeable = canCloseBotTodo(todo);
      const closedTime =
        isBotTodoClosed(todo.status) && todo.closedAt !== null
          ? (formatTimestamp(todo.closedAt, nowMs)?.label ?? null)
          : null;
      addTodoRow(
        rows,
        todo,
        <TodoRow
          todo={todo}
          indentLevel={presentation.indentLevel}
          under={presentation.parentLabel}
          closedTime={closedTime}
          collapsed={isCollapsed}
          onToggle={onToggleRow}
          textOpen={openTexts.has(`todo:${todo.id}`)}
          onToggleText={() => toggleText(`todo:${todo.id}`)}
          canDelete={canOperateTodos}
          onDelete={
            canDeleteBotTodo(todo)
              ? () => requestMobileBotTodoDelete({ botRef, todo, rawTodos })
              : undefined
          }
          canMention={canOperateTodos}
          onMention={isBotTodoClosed(todo.status) ? undefined : () => handleMentionTodo(todo)}
          canClose={canCloseTodos}
          onClose={closeable ? () => void closeNow(todo) : undefined}
          messages={messageLinks}
        />,
      );
    }
  };
  const agentsIn = (group: BotAgentGroup) => agents.filter((agent) => agent.group === group);
  const needsYou = agentsIn("needsYou");

  const openExpanded = todoSectionExpanded("open");
  const openCount = todos === null ? 0 : openBotTodoCount(countBotTodos(todos.open));
  if (todos !== null && todos.open.length > 0) {
    add(
      openRows,
      "todos-open",
      <CollapsibleHeader
        title={gt({ context: "section title, the to-dos not done or cancelled yet" })`Open to-dos`}
        count={openCount}
        expanded={openExpanded}
        onToggle={() => toggleTodoSection("open")}
      />,
    );
    if (openExpanded) addTodoTrees(openRows, todos.open);
  }
  const reviewSection = deriveBotReviewSection({
    review: todosWithHeld?.review ?? [],
    held,
    collapsed: collapsedTodos,
    expandedClosed: expandedClosedTodoIds,
  });
  const showsReview = hasBotReviewRows(reviewSection);
  const reviewExpanded = todoSectionExpanded("review");
  if (showsReview) {
    const { closeIds, heldAbove, branches, singles } = reviewSection;
    const failure = closeErrors.get(null);
    add(
      reviewRows,
      "todos-review",
      <BotReviewHeader
        title={gt({
          context: "section title, finished to-dos waiting for the user to check and close",
        })`Waiting for review`}
        todoIds={closeIds}
        expanded={reviewExpanded}
        onToggle={() => toggleTodoSection("review")}
      />,
    );
    if (failure !== undefined) {
      add(reviewRows, "review-error", <BotTodoCloseError failure={failure} />);
    }
    // A collapsed section keeps Close all, so what it closed can still be taken back.
    for (const held of heldAbove) add(reviewRows, held.id, <BotReviewUndoRow held={held} />);
    if (reviewExpanded) {
      for (const node of branches) {
        add(reviewRows, `review:${node.key}`, <BotReviewTodo node={node} boxed />);
      }
      const singlesLabeled = branches.length > 0 && singles.length > 0;
      const singlesExpanded = !singlesLabeled || todoSectionExpanded("ungrouped");
      if (singlesLabeled) {
        add(
          reviewRows,
          "review-singles",
          <BotReviewSinglesLabel
            count={singles.reduce(
              (sum, node) => sum + (node.kind === "todo" ? node.closeIds.length : 0),
              0,
            )}
            expanded={singlesExpanded}
            onToggle={() => toggleTodoSection("ungrouped")}
          />,
        );
      }
      if (singlesExpanded) {
        for (const node of singles) {
          add(reviewRows, `review:${node.key}`, <BotReviewTodo node={node} />);
        }
      }
      if (closeIds.length > 0) add(reviewRows, "review-hint", <BotReviewHint />);
    }
  }
  const todoFileNote =
    file === null ? (
      todoFile.error !== null ? (
        <Note>{gt`Could not read the to-do list.`}</Note>
      ) : todoFile.isPending ? (
        <View className="items-start py-3">
          <AppActivityIndicator />
        </View>
      ) : null
    ) : todos === null ? (
      <Note>
        {file.exists === false
          ? gt`The bot folder has no to-do list.`
          : gt`The to-do list has a format this version cannot read.`}
      </Note>
    ) : null;
  if (todoFileNote !== null) {
    add(reviewRows, "note:todos", todoFileNote);
    add(openRows, "note:todos", todoFileNote);
  } else if (todos !== null) {
    if (!showsReview) {
      add(reviewRows, "note:todos", <Note>{gt`Nothing waits for review.`}</Note>);
    }
    if (todos.open.length === 0) {
      add(openRows, "note:todos", <Note>{gt`No open to-dos.`}</Note>);
    }
  }
  const closedTrees = todos?.closed ?? [];
  if (closedTrees.length > 0) {
    const closedExpanded = todoSectionExpanded("closed");
    add(
      reviewRows,
      "closed",
      <CollapsibleHeader
        title={gt`Closed to-dos`}
        count={countClosedBotTodosInTrees(closedTrees)}
        expanded={closedExpanded}
        onToggle={() => {
          setClosedShown(CLOSED_LIST_LIMIT);
          toggleTodoSection("closed");
        }}
      />,
    );
    if (closedExpanded) {
      // Closed to-dos only grow, so they open a page at a time.
      addTodoTrees(reviewRows, closedTrees.slice(0, closedShown));
      const hidden = closedTrees.length - closedShown;
      if (hidden > 0) {
        add(
          reviewRows,
          "closed:more",
          <ShowMore
            count={Math.min(hidden, CLOSED_LIST_LIMIT)}
            onPress={() => setClosedShown(closedShown + CLOSED_LIST_LIMIT)}
          />,
        );
      }
    }
  }

  const finishedAgents = agentsIn("finished");
  addCodingRepoSection("needsYou", "needs-you", gt`Waiting on you`, needsYou);
  addCodingRepoSection(
    "running",
    "running",
    gt({ context: "agents that are working now" })`Running`,
    agentsIn("running"),
  );
  addCodingRepoSection(
    "mergeWaiting",
    "merge-waiting",
    gt`Waiting for merge`,
    agentsIn("mergeWaiting"),
  );
  if (finishedAgents.length > 0) {
    add(
      agentRows,
      "finished",
      <CollapsibleHeader
        title={gt`Finished agents`}
        count={finishedAgents.length}
        expanded={finishedShown > 0}
        onToggle={() => setFinishedShown(finishedShown > 0 ? 0 : CLOSED_LIST_LIMIT)}
      />,
    );
    if (finishedShown > 0) {
      addCodingRepoGroups("finished", finishedAgents.slice(0, finishedShown), true);
      const hidden = finishedAgents.length - finishedShown;
      if (hidden > 0) {
        add(
          agentRows,
          "finished:more",
          <ShowMore
            count={Math.min(hidden, CLOSED_LIST_LIMIT)}
            onPress={() => setFinishedShown(finishedShown + CLOSED_LIST_LIMIT)}
          />,
        );
      }
    }
  }
  const settled = partitionBotSettledAgents(agentsIn("settled"), { nowMs });
  if (settled.all.length > 0) {
    add(
      agentRows,
      "settled",
      <CollapsibleHeader
        title={gt({ context: "thread list section" })`Settled`}
        count={settled.all.length}
        expanded={settledExpanded}
        onToggle={() => setSettledExpanded(!settledExpanded)}
      />,
    );
    if (settledExpanded) {
      (settledShowAll ? settled.all : settled.visible).forEach(addSettledAgent);
      if (!settledShowAll && settled.hidden.length > 0) {
        add(
          agentRows,
          "settled:more",
          <ShowMore count={settled.hidden.length} onPress={() => setSettledShowAll(true)} />,
        );
      }
    }
  }
  if (botShell !== null && agents.length === 0) {
    add(agentRows, "note:agents", <Note>{gt`The bot has started no agents yet.`}</Note>);
  }

  return (
    <View className="flex-1" style={props.topInset ? { paddingTop: props.topInset } : undefined}>
      {remotePeers.map((peer) => (
        <PeerBotFamilyMount key={`${peer.environmentId}:${peer.threadId}`} peer={peer} />
      ))}
      <BotControlsHeader
        environmentId={props.environmentId}
        threadId={props.threadId}
        botRef={botRef}
        botShell={botShell}
        onCloseDrawer={props.onCloseDrawer}
        onCloseSheet={props.onCloseSheet}
      />
      {props.hideTabs ? null : (
        <BotWorkTabs
          environmentId={props.environmentId}
          threadId={props.threadId}
          needsYou={needsYou.length}
          questions={questions.waiting}
          review={reviewCount}
        />
      )}
      <BotLiveStatusSection
        environmentId={props.environmentId}
        threadId={props.threadId}
        botRef={botRef}
        botShell={botShell}
        spacedTop={props.hideTabs === true}
      />
      <BotReviewProvider
        value={{
          environmentId: props.environmentId,
          scrollRef: todoListRef,
          width: width - 2 * pagePaddingOf(width),
          surfaceClassName,
          canClose: canCloseTodos,
          canOperate: canOperateTodos,
          closeErrors,
          onHold: holdClose,
          onUndo: undoClose,
          onSwipeClose: handleSwipeCloseTodo,
          onToggle: toggleTodo,
          openTexts,
          onToggleText: toggleText,
          onToggleCompleted: toggleExpandedClosedTodos,
          onMention: handleMentionTodo,
          onDelete: (todo) => requestMobileBotTodoDelete({ botRef, todo, rawTodos }),
          messages: messageLinks,
          renderClosed: (trees) => {
            const rows: ReactElement[] = [];
            addTodoTrees(rows, trees);
            return rows;
          },
        }}
      >
        <BotWorkPages
          environmentId={props.environmentId}
          threadId={props.threadId}
          width={width}
          reviewCount={reviewCount}
          openCount={openCount}
          launchedThreads={agents.some(
            (agent) =>
              agent.kind === "thread" || (agent.kind === "synced" && agent.agent.kind === "thread"),
          )}
          coding={<BotWorkList width={width} rowHeight={72} rows={agentRows} />}
          questions={
            <BotQuestionsPage
              width={width}
              surfaceClassName={surfaceClassName}
              environmentId={props.environmentId}
              threadId={props.threadId}
              onCloseDrawer={props.onCloseDrawer}
              botShell={botShell}
              questions={questions}
            />
          }
          review={
            <BotWorkList
              width={width}
              rowHeight={160}
              rows={reviewRows}
              stickyFirstRow={showsReview}
              scrollRef={todoListRef}
            />
          }
          open={<BotWorkList width={width} rowHeight={96} rows={openRows} />}
        />
      </BotReviewProvider>
      {messageSheet}
    </View>
  );
}

/** The panel's tabs, each with how much there waits on the user. */
function BotWorkTabs(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly needsYou: number;
  readonly questions: number;
  readonly review: number;
}) {
  const gt = useGT();
  const { servesTokens, tab } = useBotWorkTab(scopeThreadRef(props.environmentId, props.threadId));
  return (
    <View className="min-h-12 justify-center px-4">
      <SegmentedControl
        role="tab"
        selected={tab}
        onSelect={(next) => saveBotWorkPanelPreferences({ botWorkLastTab: next })}
        options={[
          {
            value: "coding",
            label:
              props.needsYou > 0
                ? gt({
                    context:
                      "tab, the threads and tasks the bot started, with how many wait on the user",
                  })`Coding · ${{ count: props.needsYou }}`
                : gt({ context: "tab, the threads and tasks the bot started" })`Coding`,
          },
          {
            value: "questions",
            label:
              props.questions > 0
                ? gt({
                    context:
                      "tab, the bot's questions for the user, with how many wait on the user",
                  })`Questions · ${{ count: props.questions }}`
                : gt({ context: "tab, the bot's questions for the user" })`Questions`,
          },
          {
            value: "todos",
            label:
              props.review > 0
                ? gt({
                    context: "tab, the bot's to-do list, with how many wait for review",
                  })`To-dos · ${{ count: props.review }}`
                : gt({ context: "tab, the bot's to-do list" })`To-dos`,
          },
          ...(servesTokens
            ? [
                {
                  value: "tokens" as const,
                  label: gt({ context: "tab, the bot's token usage" })`Tokens`,
                },
              ]
            : []),
        ]}
      />
    </View>
  );
}

/**
 * The page of each tab, side by side. Only this follows the chosen tab: the rows of the pages come
 * from the caller, so none of them is drawn again by a switch.
 */
function BotWorkPages(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly width: number;
  readonly reviewCount: number;
  readonly openCount: number;
  readonly launchedThreads: boolean;
  readonly coding: ReactNode;
  readonly questions: ReactNode;
  readonly review: ReactNode;
  readonly open: ReactNode;
}) {
  const { width } = props;
  const gt = useGT();
  const { servesTokens, tab } = useBotWorkTab(scopeThreadRef(props.environmentId, props.threadId));
  const todoTab =
    useAtomValue(botWorkPanelPreferencesAtom, (saved) => saved.botTodoTab) ?? "review";
  const pageMounted = useMountedPages(
    servesTokens ? [...PAGE_ORDER, "tokens"] : PAGE_ORDER,
    tab === "todos" ? todoTab : tab,
  );
  const pages: Array<readonly [BotWorkTab, ReactNode]> = [
    ["coding", pageMounted("coding") ? props.coding : null],
    ["questions", pageMounted("questions") ? props.questions : null],
    [
      "todos",
      <>
        <View className="pb-1 pt-2" style={{ paddingHorizontal: pagePaddingOf(width) }}>
          <SegmentedControl
            role="tab"
            selected={todoTab}
            onSelect={(next) => saveBotWorkPanelPreferences({ botTodoTab: next })}
            options={[
              {
                value: "review",
                label:
                  props.reviewCount > 0
                    ? gt({
                        context:
                          "tab in the bot's to-do list, the to-dos that wait for the user's review and the closed ones, with how many wait for review",
                      })`Review · ${{ count: props.reviewCount }}`
                    : gt({
                        context:
                          "tab in the bot's to-do list, the to-dos that wait for the user's review and the closed ones",
                      })`Review`,
              },
              {
                value: "open",
                label:
                  props.openCount > 0
                    ? gt({
                        context:
                          "tab in the bot's to-do list, the to-dos not done yet, with their count",
                      })`Open · ${{ count: props.openCount }}`
                    : gt({
                        context: "tab in the bot's to-do list, the to-dos not done yet",
                      })`Open`,
              },
            ]}
          />
        </View>
        <Pager
          width={width}
          shown={todoTab}
          pages={[
            ["review", pageMounted("review") ? props.review : null],
            ["open", pageMounted("open") ? props.open : null],
          ]}
        />
      </>,
    ],
  ];
  if (servesTokens) {
    pages.push([
      "tokens",
      pageMounted("tokens") ? (
        <BotWorkPage width={width}>
          <BotTokenUsagePage
            environmentId={props.environmentId}
            threadId={props.threadId}
            shown={tab === "tokens"}
            launchedThreads={props.launchedThreads}
          />
        </BotWorkPage>
      ) : null,
    ]);
  }
  return <Pager width={width} shown={tab} pages={pages} />;
}

/** Pages in a row, which slides until the shown one is in view. */
function Pager<Key extends string>({
  width,
  shown,
  pages,
}: {
  readonly width: number;
  readonly shown: Key;
  readonly pages: ReadonlyArray<readonly [Key, ReactNode]>;
}) {
  const index = pages.findIndex(([key]) => key === shown);
  const place = useDerivedValue(() => withTiming(index, PAGE_TIMING));
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: -place.value * width }] }));
  return (
    <View className="flex-1 overflow-hidden">
      <Animated.View className="flex-1 flex-row" style={[{ width: width * pages.length }, slide]}>
        {pages.map(([key, page]) => (
          <View
            key={key}
            style={{ width }}
            accessibilityElementsHidden={key !== shown}
            importantForAccessibility={key === shown ? "auto" : "no-hide-descendants"}
          >
            {page}
          </View>
        ))}
      </Animated.View>
    </View>
  );
}

const pagePaddingOf = (width: number) => (width <= 360 ? 16 : 20);

type Page = Exclude<BotWorkTab, "todos"> | BotTodoTab;
const PAGE_ORDER: ReadonlyArray<Page> = ["coding", "questions", ...TODO_TAB_ORDER];

/**
 * Mounts the shown page with the panel, so the panel opens at once. The others follow one by one
 * after the panel has slid in, and stay, so each is there when its tab is chosen.
 */
function useMountedPages(pages: ReadonlyArray<Page>, shown: Page) {
  const [mounted, setMounted] = useState<ReadonlyArray<Page>>([shown]);
  if (!mounted.includes(shown)) setMounted([...mounted, shown]);
  const next = pages.find((page) => page !== shown && !mounted.includes(page));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits for the native slide to end, then mounts a page out of sight
  useEffect(() => {
    if (next === undefined) return;
    const timer = setTimeout(
      () => startTransition(() => setMounted((current) => [...new Set([...current, next])])),
      OPEN_MS,
    );
    return () => clearTimeout(timer);
  }, [next]);
  return (page: Page) => mounted.includes(page) || page === shown;
}

/** One tab's list. All tabs stay mounted, so each keeps its scroll and its open sections. */
function BotWorkPage({
  width,
  scrollRef,
  footer,
  children,
}: {
  readonly width: number;
  readonly scrollRef?: RefObject<ScrollViewInstance | null>;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const horizontalPadding = pagePaddingOf(width);
  return (
    <>
      <ScrollView
        ref={scrollRef}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: horizontalPadding,
          paddingBottom: footer ? 16 : Math.max(insets.bottom, 16) + 8,
        }}
      >
        {children}
      </ScrollView>
      {footer ? (
        <View
          {...REPEATED_PRESS_GUARD}
          className="gap-2 border-t border-border-subtle pt-3"
          style={{
            paddingHorizontal: horizontalPadding,
            paddingBottom: Math.max(insets.bottom, 16),
          }}
        >
          {footer}
        </View>
      ) : null}
    </>
  );
}

/** A page of many rows, of which only those near the screen are mounted. */
function BotWorkList({
  width,
  rowHeight,
  rows,
  stickyFirstRow = false,
  scrollRef,
}: {
  readonly width: number;
  /** A row's usual height. The panel waits for its first rows, and too low a value mounts rows below the screen. */
  readonly rowHeight: number;
  readonly rows: ReadonlyArray<ReactElement>;
  /** Whether the first row stays at the top while the others scroll. */
  readonly stickyFirstRow?: boolean;
  readonly scrollRef?: RefObject<ScrollViewInstance | null>;
}) {
  const insets = useSafeAreaInsets();
  return (
    <>
      {/* oxlint-disable-next-line t3code/require-registered-list-scroll -- the panel sits in the bot sheet, which draws its own header */}
      <AnimatedLegendList
        refScrollView={scrollRef}
        data={rows}
        keyExtractor={rowKeyOf}
        renderItem={renderRow}
        itemLayoutAnimation={ROW_LAYOUT}
        estimatedItemSize={rowHeight}
        stickyHeaderIndices={stickyFirstRow ? STICKY_FIRST_ROW : undefined}
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: pagePaddingOf(width),
          paddingBottom: Math.max(insets.bottom, 16) + 8,
        }}
      />
    </>
  );
}

const STICKY_FIRST_ROW = [0];
const rowKeyOf = (row: ReactElement) => String(row.key);
const renderRow = ({ item }: { readonly item: ReactElement }) => item;

function Note(props: { readonly children: string }) {
  return (
    <Text textRole="footnote" className="py-3 text-foreground-muted">
      {props.children}
    </Text>
  );
}

const SECTION_HEADER_CLASS = "min-h-14 flex-row items-end gap-2 pb-2 pt-4";

function SectionLabel(props: { readonly title: string; readonly count: number }) {
  return (
    <>
      <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
        {props.title}
      </Text>
      <Text textRole="footnote" className="tabular-nums text-foreground-muted">
        {props.count}
      </Text>
    </>
  );
}

function SectionHeader(props: { readonly title: string; readonly count: number }) {
  return (
    <View accessibilityRole="header" className={SECTION_HEADER_CLASS}>
      <SectionLabel title={props.title} count={props.count} />
    </View>
  );
}

function CollapsibleHeader(props: {
  readonly title: string;
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const chevronStyle = useAnimatedStyle(() => ({
    transform: [
      { rotate: withTiming(props.expanded ? "90deg" : "0deg", { duration: MOBILE_MOTION.enter }) },
    ],
  }));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.expanded }}
      onPress={props.onToggle}
      className={cn(SECTION_HEADER_CLASS, "active:opacity-70")}
    >
      <SectionLabel title={props.title} count={props.count} />
      <View className="flex-1" />
      <Animated.View className="pb-0.5" style={chevronStyle}>
        <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
      </Animated.View>
    </Pressable>
  );
}

function ShowMore(props: { readonly count: number; readonly onPress: () => void }) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      className="min-h-14 justify-center active:opacity-70"
    >
      <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
        {gt`Show ${{ count: props.count }} more`}
      </Text>
    </Pressable>
  );
}

const TODO_ICON: Readonly<Record<KnownBotTodoStatus, readonly [AppSymbolName, string]>> = {
  open: ["circle", "accent-icon-subtle"],
  doing: ["circle.inset.filled", "accent-adaptive-sky-600-400"],
  waiting: ["clock", "accent-adaptive-amber-700-300"],
  review: ["eye", "accent-adaptive-amber-700-300"],
  done: ["checkmark.circle.fill", "accent-adaptive-emerald-600-400"],
  cancelled: ["slash.circle", "accent-icon-subtle"],
};

const todoIconOf = (status: BotTodoStatus): readonly [AppSymbolName, string] =>
  isKnownBotTodoStatus(status) ? TODO_ICON[status] : ["circle.dashed", "accent-icon-subtle"];

function CompletedTodosRow(props: {
  readonly indentLevel: number;
  readonly count: number;
  readonly expanded: boolean;
  readonly under: string | null;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const [icon, tint] = TODO_ICON.done;
  const levels = props.indentLevel;
  const chevronStyle = useAnimatedStyle(() => ({
    transform: [
      {
        rotate: withTiming(props.expanded ? "90deg" : "0deg", {
          duration: MOBILE_MOTION.enter,
        }),
      },
    ],
  }));
  return (
    <View className="flex-row py-1.5" style={{ paddingLeft: levels * TODO_INDENT }}>
      {Array.from({ length: levels }, (_, level) => (
        <View
          key={level}
          className="absolute inset-y-0 w-5 items-center"
          style={{ left: level * TODO_INDENT }}
        >
          <View className="h-full w-px bg-border-subtle" />
        </View>
      ))}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: props.expanded }}
        onPress={props.onToggle}
        className="-my-1.5 min-h-[46px] flex-1 flex-row items-center py-1.5 active:opacity-60"
      >
        <View className="h-5 flex-row items-center gap-2 pr-2.5">
          <View className="w-5 items-center">
            <Animated.View style={chevronStyle}>
              <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
            </Animated.View>
          </View>
          <View className="w-4 items-center">
            <SymbolView name={icon} size={14} tintColorClassName={tint} />
          </View>
        </View>
        <Text
          numberOfLines={1}
          className="min-w-0 flex-1 font-t3-medium text-xs tabular-nums text-foreground-muted"
        >
          {gt({
            context: "toggle label for folded completed sub-to-dos",
          })`${{ count: props.count }} completed`}
        </Text>
        {props.under === null ? null : (
          <View className="ml-2 max-w-28 shrink flex-row items-center gap-1">
            <SymbolView
              name="arrow.turn.down.right"
              size={11}
              tintColorClassName="accent-icon-subtle"
            />
            <Text textRole="label" numberOfLines={1} className="shrink text-foreground-muted">
              {props.under}
            </Text>
          </View>
        )}
      </Pressable>
    </View>
  );
}

/** One row of the to-do tree. `collapsed` is null for a to-do with nothing under it. */
function TodoRow(props: {
  readonly todo: BotTodo;
  readonly indentLevel: number;
  /** The parent's title, for a to-do deeper than the indent goes, which sits level with it. */
  readonly under: string | null;
  readonly closedTime: string | null;
  readonly collapsed: boolean | null;
  readonly onToggle: () => void;
  readonly textOpen: boolean;
  readonly onToggleText: () => void;
  readonly canDelete: boolean;
  readonly onDelete?: (() => void) | undefined;
  readonly canMention: boolean;
  readonly onMention?: (() => void) | undefined;
  readonly canClose: boolean;
  readonly onClose?: (() => void) | undefined;
  readonly messages: BotTodoMessageLinks | null;
}) {
  const {
    todo,
    indentLevel,
    under,
    closedTime,
    collapsed,
    textOpen,
    canDelete,
    onDelete,
    canMention,
    onMention,
    canClose,
    onClose,
    messages,
  } = props;
  const gt = useGT();
  const [icon, tint] = todoIconOf(todo.status);
  const closed = isBotTodoClosed(todo.status);
  const autoClosedLabel = gt({
    context: "badge on a closed to-do automatically closed by the assistant",
  })`Auto-closed`;
  const mentionLabel = gt({
    context: "verb, mention a review to-do in the bot composer",
  })`Mention this`;
  const closeLabel = gt({ context: "verb, close a reviewed to-do as done" })`Close`;
  const deleteLabel = gt({ context: "verb, delete the to-do" })`Delete`;
  const unfoldAndShowMessage = () => {
    if (!textOpen) props.onToggleText();
    messages?.show(todo);
  };
  const menuActions = [
    ...(onMention === undefined
      ? []
      : [
          {
            id: "mention",
            title: mentionLabel,
            image: "bubble.left",
            attributes: { disabled: !canMention },
          },
        ]),
    ...(messages === null ? [] : [{ id: "message", title: messages.label, image: "text.bubble" }]),
    ...(onDelete === undefined
      ? []
      : [
          {
            id: "delete",
            title: deleteLabel,
            image: "trash",
            attributes: { destructive: true, disabled: !canDelete },
          },
        ]),
  ];
  const accessibilityActions = [
    ...(onMention !== undefined && canMention ? [{ name: "mention", label: mentionLabel }] : []),
    ...(messages === null ? [] : [{ name: "message", label: messages.label }]),
    ...(onClose !== undefined && canClose ? [{ name: "close", label: closeLabel }] : []),
    ...(onDelete !== undefined && canDelete ? [{ name: "delete", label: deleteLabel }] : []),
  ];
  const levels = indentLevel;
  const summary = collapsed === true ? countBotTodoSummary(todo.children) : null;
  const summaryLabel =
    summary === null
      ? null
      : reviewBotTodoCount(summary) > 0
        ? gt`Open below: ${{ open: openBotTodoCount(summary) }} of ${{ total: totalBotTodoCount(summary) }}, ${{ review: reviewBotTodoCount(summary) }} waiting for review`
        : gt`Open below: ${{ open: openBotTodoCount(summary) }} of ${{ total: totalBotTodoCount(summary) }}`;
  const due =
    todo.dueAt === null
      ? null
      : new Date(todo.dueAt).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        });
  const showContent = todo.content !== null && (!closed || textOpen);
  const showDue = due !== null && (!closed || textOpen);
  const showUnder = under !== null && (!closed || textOpen);
  const inlineSummary = closed && !textOpen && summary !== null;
  const times = useBotTodoTimeLabels(todo);
  const showMetaRow =
    showUnder || showDue || times !== null || (summary !== null && !inlineSummary);
  const chevronStyle = useAnimatedStyle(() => ({
    transform: [
      {
        rotate: withTiming(collapsed === false ? "90deg" : "0deg", {
          duration: MOBILE_MOTION.enter,
        }),
      },
    ],
  }));
  // A touch past a parent's bounds never reaches the child on Android, so the toggle takes the
  // whole row height and the status icon's width instead of reaching out of a small slot.
  const marker = (
    <View className="h-5 flex-row items-center gap-2">
      <View className="w-5 items-center">
        {collapsed === null ? null : (
          <Animated.View style={chevronStyle}>
            <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
          </Animated.View>
        )}
      </View>
      <View className="w-4 items-center">
        <SymbolView name={icon} size={closed ? 14 : 16} tintColorClassName={tint} />
      </View>
    </View>
  );
  const content = (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: textOpen }}
      accessibilityLabel={[
        todo.title,
        closed && todo.autoClosed ? autoClosedLabel : null,
        closed ? todo.autoCloseReason : null,
        showContent ? todo.content : null,
        showDue ? due : null,
        times?.added ?? null,
        times?.worked ?? null,
        closed ? closedTime : null,
        summaryLabel,
      ]
        .filter((part) => part !== null)
        .join(", ")}
      accessibilityActions={accessibilityActions.length > 0 ? accessibilityActions : undefined}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === "mention" && canMention) onMention?.();
        else if (nativeEvent.actionName === "message") unfoldAndShowMessage();
        else if (nativeEvent.actionName === "close" && canClose) onClose?.();
        else if (nativeEvent.actionName === "delete" && canDelete) onDelete?.();
      }}
      hitSlop={closed ? { top: 4, bottom: 4 } : undefined}
      onPress={props.onToggleText}
      className={cn(
        "active:opacity-70",
        closed ? "justify-center gap-0.5 py-1.5" : "min-h-[46px] gap-1 py-2.5",
      )}
    >
      <View className={cn("flex-row gap-1.5", textOpen ? "items-start" : "items-center")}>
        <Text
          numberOfLines={textOpen ? undefined : 1}
          className={cn(
            "min-w-0 flex-1",
            closed
              ? textOpen
                ? "text-xs text-foreground"
                : "text-xs text-foreground-muted"
              : "font-t3-medium text-sm text-foreground",
            todo.status === "cancelled" && "line-through",
          )}
        >
          {todo.title}
        </Text>
        {closed && todo.autoClosed ? (
          <View className="shrink-0 rounded bg-subtle px-1.5 py-0.5">
            <Text className="font-t3-medium text-[10px] text-adaptive-sky-600-400">
              {autoClosedLabel}
            </Text>
          </View>
        ) : null}
        {inlineSummary ? <TodoSummary counts={summary} /> : null}
        {closed && closedTime !== null ? (
          <Text
            textRole="label"
            numberOfLines={1}
            className="shrink-0 tabular-nums text-foreground-muted"
          >
            {closedTime}
          </Text>
        ) : null}
      </View>
      {closed && todo.autoCloseReason !== null ? (
        <Text
          textRole="caption"
          numberOfLines={textOpen ? undefined : 1}
          className="text-foreground-muted"
        >
          {todo.autoCloseReason}
        </Text>
      ) : null}
      {showContent ? (
        <Text numberOfLines={textOpen ? undefined : 2} className="text-xs text-foreground-muted">
          {todo.content}
        </Text>
      ) : null}
      {showMetaRow ? (
        <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
          {showUnder ? (
            <View className="min-w-0 max-w-full flex-row items-center gap-1">
              <SymbolView
                name="arrow.turn.down.right"
                size={12}
                tintColorClassName="accent-icon-subtle"
              />
              <Text textRole="label" numberOfLines={1} className="shrink text-foreground-muted">
                {under}
              </Text>
            </View>
          ) : null}
          {showDue ? (
            <Text textRole="label" className="text-foreground-muted">
              {due}
            </Text>
          ) : null}
          <BotTodoTimeLabelsRow labels={times} />
          {summary !== null && !inlineSummary ? <TodoSummary counts={summary} /> : null}
        </View>
      ) : null}
    </Pressable>
  );
  return (
    <View
      className={cn("flex-row", closed ? "min-h-9 py-1.5" : "min-h-14 py-2.5")}
      style={{ paddingLeft: levels * TODO_INDENT }}
    >
      {Array.from({ length: levels }, (_, level) => (
        <View
          key={level}
          className="absolute inset-y-0 w-5 items-center"
          style={{ left: level * TODO_INDENT }}
        >
          <View className="h-full w-px bg-border-subtle" />
        </View>
      ))}
      {collapsed === null ? (
        <View className="pr-2.5">{marker}</View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: !collapsed }}
          accessibilityLabel={
            collapsed ? gt`Expand ${{ name: todo.title }}` : gt`Collapse ${{ name: todo.title }}`
          }
          hitSlop={closed ? { top: 4, bottom: 4 } : undefined}
          onPress={props.onToggle}
          className={cn("pr-2.5 active:opacity-60", closed ? "-my-1.5 py-1.5" : "-my-2.5 py-2.5")}
        >
          {marker}
        </Pressable>
      )}
      <View className={cn("min-w-0 flex-1", closed ? "-my-1.5" : "-my-2.5")}>
        {menuActions.length === 0 ? (
          content
        ) : (
          <Menu
            shouldOpenOnLongPress
            actions={menuActions}
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event === "mention" && canMention) onMention?.();
              else if (nativeEvent.event === "message") unfoldAndShowMessage();
              else if (nativeEvent.event === "delete" && canDelete) onDelete?.();
            }}
          >
            {content}
          </Menu>
        )}
        {textOpen && messages !== null ? (
          <View className="flex-row pb-2 pt-1">
            <ShowTodoMessageButton todo={todo} messages={messages} />
          </View>
        ) : null}
      </View>
      {onClose === undefined ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Close ${{ title: todo.title }}`}
          accessibilityState={{ disabled: !canClose }}
          disabled={!canClose}
          onPress={onClose}
          className={cn(
            "-my-2.5 min-h-[46px] shrink-0 self-start justify-center pl-2 active:opacity-70",
            !canClose && "opacity-50",
          )}
        >
          <View className="flex-row items-center gap-1 rounded-full border border-border bg-grouped-card px-2.5 py-1">
            <SymbolView name="checkmark" size={11} tintColorClassName="accent-foreground" />
            <Text className="font-t3-medium text-xs text-foreground">{closeLabel}</Text>
          </View>
        </Pressable>
      )}
    </View>
  );
}

/** How many to-dos of each status a collapsed to-do holds, in the icons its rows use. */
function TodoSummary({ counts }: { readonly counts: BotTodoCounts }) {
  return (
    <View className="flex-row items-center gap-2.5">
      {BOT_TODO_SUMMARY_ORDER.filter((status) => counts[status] > 0).map((status) => {
        const [icon, tint] = TODO_ICON[status];
        return (
          <View key={status} className="flex-row items-center gap-1">
            <SymbolView name={icon} size={12} tintColorClassName={tint} />
            <Text textRole="label" className="tabular-nums text-foreground-muted">
              {counts[status]}
            </Text>
          </View>
        );
      })}
      {counts.unknown > 0 ? (
        <View className="flex-row items-center gap-1">
          <SymbolView name="circle.dashed" size={12} tintColorClassName="accent-icon-subtle" />
          <Text textRole="label" className="tabular-nums text-foreground-muted">
            {counts.unknown}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

interface AgentStatusBadge {
  readonly label: string;
  readonly containerClassName: string;
  readonly textClassName: string;
}

function AgentTime(props: { readonly agent: Agent }) {
  const { agent } = props;
  if (agent.kind === "synced") {
    return <RelativeTimeLabel timestamp={agent.agent.activityAt} />;
  }
  if (agent.kind === "thread") {
    return agent.group === "running" ? (
      <WorkingFor
        environmentId={agent.shell.environmentId}
        startedAt={resolveThreadWorkingStartedAt(agent.shell)}
      />
    ) : (
      <RelativeTimeLabel timestamp={agent.shell.latestRun?.completedAt ?? agent.shell.updatedAt} />
    );
  }
  if (agent.row.active) {
    return (
      <WorkingFor
        environmentId={agent.sourceBotRef.environmentId}
        startedAt={agent.workingStartedAt ?? isoOf(agent.row.startedAt)}
      />
    );
  }
  return <RelativeTimeLabel timestamp={isoOf(agent.row.completedAt ?? agent.row.updatedAt)} />;
}

function RelativeTimeLabel(props: { readonly timestamp: string | null }) {
  if (props.timestamp === null) return null;
  return (
    <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">
      <RelativeTime timestamp={props.timestamp} />
    </Text>
  );
}

function CodingRepoHeaderRow(props: {
  readonly group: BotCodingRepoGroup<Agent>;
  readonly expanded: boolean;
  readonly dimmed: boolean;
  readonly onToggle: () => void;
}) {
  const { group, expanded, dimmed } = props;
  const gt = useGT();
  const chevronStyle = useAnimatedStyle(() => ({
    transform: [
      { rotate: withTiming(expanded ? "90deg" : "0deg", { duration: MOBILE_MOTION.enter }) },
    ],
  }));
  const repoLabel =
    group.name ??
    gt({ context: "repository tree bucket for agents with no repository" })`Other tasks`;
  const firstMachine = group.machines[0] ?? null;
  const machineSummary =
    firstMachine === null
      ? null
      : group.machines.length > 1
        ? gt({
            context: "machine list summary on a repository header, e.g. mbp-m3 +1",
          })`${{ machine: firstMachine }} +${{ count: group.machines.length - 1 }}`
        : firstMachine;
  const newest = group.items[0];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={props.onToggle}
      className="mt-1.5 min-h-10 flex-row items-center gap-2 rounded-lg bg-grouped-card px-2.5 py-2 active:opacity-70"
    >
      <Animated.View style={chevronStyle}>
        <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-muted" />
      </Animated.View>
      {group.project !== null ? (
        <View className={dimmed ? "opacity-60" : undefined}>
          <ProjectFavicon
            environmentId={group.project.environmentId}
            size={16}
            projectTitle={group.project.title}
            workspaceRoot={group.project.workspaceRoot}
            faviconPath={group.project.faviconPath}
            projectIcon={group.project.projectIcon}
            fallbackProjects={group.fallbackProjects}
          />
        </View>
      ) : (
        <SymbolView name="folder" size={14} tintColorClassName="accent-icon-muted" />
      )}
      <View className="min-w-0 flex-1 flex-row items-baseline gap-1.5">
        <Text
          numberOfLines={1}
          className={cn(
            "shrink text-xs",
            dimmed ? "font-t3-medium text-foreground-muted" : "font-t3-semibold text-foreground",
          )}
        >
          {repoLabel}
        </Text>
        {machineSummary === null ? null : (
          <Text numberOfLines={1} className="shrink-0 text-xs text-foreground-muted">
            {machineSummary}
          </Text>
        )}
      </View>
      <Text className="w-6 shrink-0 text-right text-xs tabular-nums text-foreground-muted">
        {group.items.length}
      </Text>
      <View className="w-14 shrink-0 items-end">
        {newest === undefined ? null : <AgentTime agent={newest} />}
      </View>
    </Pressable>
  );
}

function SettledAgentRow(props: {
  readonly title: string;
  readonly machine: string | null;
  readonly settledAt: string | null;
  readonly hint: string;
  readonly onOpen: (() => void) | null;
}) {
  return (
    <Pressable
      accessibilityRole={props.onOpen === null ? undefined : "link"}
      accessibilityHint={props.hint}
      disabled={props.onOpen === null}
      onPress={props.onOpen ?? undefined}
      className="min-h-11 flex-row items-center gap-2 py-2 active:opacity-70"
    >
      <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground-muted">
        {props.title}
      </Text>
      {props.machine === null ? null : (
        <Text numberOfLines={1} className="max-w-24 shrink-0 text-xs text-foreground-muted">
          {props.machine}
        </Text>
      )}
      {props.settledAt === null ? null : (
        <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">
          <RelativeTime timestamp={props.settledAt} />
        </Text>
      )}
    </Pressable>
  );
}

function SettledThreadAgentRow(props: {
  readonly shell: EnvironmentThreadShell;
  readonly machine: string | null;
  readonly settledAt: string | null;
}) {
  const { shell } = props;
  const gt = useGT();
  const navigation = useNavigation();
  return (
    <SettledAgentRow
      title={shell.title}
      machine={props.machine}
      settledAt={props.settledAt}
      hint={gt`Opens this agent's thread`}
      onOpen={() =>
        navigation.dispatch(
          StackActions.push("Thread", {
            environmentId: String(shell.environmentId),
            threadId: String(shell.id),
          }),
        )
      }
    />
  );
}

function SettledTaskAgentRow(props: {
  readonly row: ThreadSubagentOverviewRow;
  readonly remoteTitle: string | null;
  readonly machine: string | null;
  readonly settledAt: string | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly reach: ReturnType<typeof useLinkedThreadReach>;
}) {
  const { row } = props;
  const { subagent, childShell } = row;
  const gt = useGT();
  const navigation = useNavigation();
  const openLinkedRead = useOpenLinkedThreadRead();
  const title =
    childShell?.title.trim() ||
    props.remoteTitle?.trim() ||
    subagent?.title?.trim() ||
    gt`Subagent`;
  const target: SubagentThreadTarget | null =
    subagent !== null
      ? subagentThreadTarget(
          subagent,
          props.environmentId,
          props.reach.ownConnection,
          props.reach.isLinked,
        )
      : row.childThreadId !== null
        ? { environmentId: props.environmentId, threadId: row.childThreadId }
        : null;
  return (
    <SettledAgentRow
      title={title}
      machine={props.machine}
      settledAt={props.settledAt}
      hint={
        target === null
          ? gt`Provider-managed agent`
          : target.linked === undefined
            ? gt`Opens this agent's thread`
            : gt`Opens a read-only view of this agent's thread on ${{ label: target.linked.label }}`
      }
      onOpen={
        target === null
          ? null
          : () => {
              if (target.linked !== undefined) {
                openLinkedRead(target, target.linked, title, {
                  source: { environmentId: props.environmentId, threadId: props.threadId },
                });
                return;
              }
              navigation.dispatch(
                StackActions.push("Thread", {
                  environmentId: String(target.environmentId),
                  threadId: String(target.threadId),
                }),
              );
            }
      }
    />
  );
}

function SettledSyncedAgentRow(props: {
  readonly agent: BotSyncedCodingAgent;
  readonly machine: string | null;
  readonly settledAt: string | null;
}) {
  const gt = useGT();
  const offlineLabel = gt({ context: "machine status when disconnected" })`Offline`;
  const machineLabel = props.machine === null ? offlineLabel : `${props.machine} · ${offlineLabel}`;
  return (
    <SettledAgentRow
      title={props.agent.title}
      machine={machineLabel}
      settledAt={props.settledAt}
      hint={gt`This machine is offline`}
      onOpen={null}
    />
  );
}

function SyncedAgentRow(props: {
  readonly agent: BotSyncedCodingAgent;
  readonly machine: string | null;
  readonly showMachine: boolean;
  readonly isLast: boolean;
}) {
  const { agent } = props;
  const gt = useGT();
  return (
    <AgentRow
      statusBadge={{
        label: gt({ context: "compact status pill on a coding tree row" })`Offline`,
        containerClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      }}
      dimmed={agent.group === "finished" || agent.group === "settled"}
      isLast={props.isLast}
      title={agent.title}
      meta={[props.showMachine ? props.machine : null, modelName(agent.model)]}
      time={<RelativeTimeLabel timestamp={agent.activityAt} />}
      {...(agent.pullRequest === null ? {} : { badge: `#${agent.pullRequest.number}` })}
      hint={gt`This machine is offline`}
      onOpen={null}
    />
  );
}

function resolveThreadStatusBadge(
  gt: ReturnType<typeof useGT>,
  agent: ReturnType<typeof botThreadAgent>,
  unread: boolean,
): AgentStatusBadge {
  switch (agent.status) {
    case "approval":
      return {
        label: gt({ context: "compact status pill on a coding tree row" })`Approval`,
        containerClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "input":
      return {
        label: gt({ context: "compact status pill on a coding tree row" })`Input`,
        containerClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "action":
      return {
        label: gt({ context: "compact status pill on a coding tree row" })`Needs you`,
        containerClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "request":
      return {
        label: gt({ context: "compact status pill on a coding tree row" })`Request`,
        containerClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "limited":
      return {
        label: gt({ context: "compact status pill on a coding tree row" })`Limited`,
        containerClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "failed":
      return {
        label: gt({ context: "compact status pill on a coding tree row" })`Failed`,
        containerClassName: "bg-danger",
        textClassName: "text-danger-foreground",
      };
    case "preparing":
      return {
        label: gt({ context: "compact status pill on a coding tree row" })`Starting`,
        containerClassName: "bg-subtle",
        textClassName: "text-adaptive-sky-600-400",
      };
    case "working":
      return {
        label: gt({ context: "compact status pill on a coding tree row" })`Running`,
        containerClassName: "bg-subtle",
        textClassName: "text-adaptive-sky-600-400",
      };
    case "waiting":
      return {
        label: gt({ context: "compact status pill on a coding tree row" })`Waiting`,
        containerClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      };
    case "connecting":
    case "reconnecting":
      return {
        label: gt({ context: "compact status pill on a coding tree row" })`Connecting`,
        containerClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      };
    case "offline":
      return {
        label: gt({ context: "compact status pill on a coding tree row" })`Offline`,
        containerClassName: "bg-subtle",
        textClassName: "text-foreground-muted",
      };
    case "ready":
      if (agent.group === "mergeWaiting") {
        return {
          label: gt({ context: "compact status pill on a coding tree row" })`Merge`,
          containerClassName: "bg-subtle",
          textClassName: "text-adaptive-sky-600-400",
        };
      }
      return {
        label: gt({ context: "compact status pill on a coding tree row" })`Done`,
        containerClassName: "bg-subtle",
        textClassName: unread ? "text-adaptive-emerald-600-400" : "text-foreground-muted",
      };
  }
}

/** One agent, a launched thread or a delegated task alike, drawn as a right-angle tree child. */
function AgentRow(props: {
  readonly statusBadge: AgentStatusBadge;
  readonly dimmed?: boolean;
  readonly isLast: boolean;
  readonly title: string;
  readonly meta: ReadonlyArray<string | null>;
  readonly time: ReactNode;
  readonly badge?: string;
  readonly failure?: { readonly reason: string; readonly className: string } | null;
  readonly hint: string;
  readonly onOpen: (() => void) | null;
}) {
  return (
    <View className="pl-6">
      <View
        pointerEvents="none"
        className={cn(
          "absolute left-3 top-0 w-px bg-border-subtle",
          props.isLast ? "h-[22px]" : "bottom-0",
        )}
      />
      <View
        pointerEvents="none"
        className="absolute left-3 top-[22px] h-px w-2.5 bg-border-subtle"
      />
      <Pressable
        accessibilityRole={props.onOpen === null ? undefined : "link"}
        accessibilityHint={props.hint}
        disabled={props.onOpen === null}
        onPress={props.onOpen ?? undefined}
        className="gap-1 py-2 active:opacity-70"
      >
        <View className="min-h-5 flex-row items-center gap-1.5">
          <View
            className={cn("shrink-0 rounded px-1.5 py-0.5", props.statusBadge.containerClassName)}
          >
            <Text className={cn("font-t3-semibold text-[10px]", props.statusBadge.textClassName)}>
              {props.statusBadge.label}
            </Text>
          </View>
          <Text
            numberOfLines={1}
            className={cn(
              "min-w-0 flex-1 text-sm",
              props.dimmed ? "text-foreground-muted" : "font-t3-medium text-foreground",
            )}
          >
            {props.title}
          </Text>
          {props.badge === undefined ? null : (
            <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">
              {props.badge}
            </Text>
          )}
          {props.onOpen === null ? null : (
            <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-subtle" />
          )}
        </View>
        <View className="flex-row items-center gap-2">
          <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
            {props.meta.filter((part) => part !== null).join(" · ")}
          </Text>
          {props.time}
        </View>
        {props.failure ? (
          <Text numberOfLines={1} className={cn("text-xs", props.failure.className)}>
            {props.failure.reason}
          </Text>
        ) : null}
      </Pressable>
    </View>
  );
}

function ElapsedLabel(props: { readonly children: string }) {
  return (
    <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">{props.children}</Text>
  );
}

/** A thread the bot started with `t3_thread_launch`, here or on a linked machine. */
function ThreadAgentRow(props: {
  readonly shell: EnvironmentThreadShell;
  readonly machine: string | null;
  readonly showMachine: boolean;
  readonly isLast: boolean;
}) {
  const { shell } = props;
  const gt = useGT();
  const navigation = useNavigation();
  const pullRequest = resolveThreadCurrentPullRequestLink(shell.pullRequests);
  const agent = botThreadAgent(shell);
  const unread = hasUnseenCompletion(shell);
  return (
    <AgentRow
      statusBadge={resolveThreadStatusBadge(gt, agent, unread)}
      dimmed={agent.group === "finished"}
      isLast={props.isLast}
      title={shell.title}
      meta={[
        props.showMachine ? props.machine : null,
        modelName(shell.modelSelection.model),
        shell.branch,
      ]}
      time={
        agent.group === "running" ? (
          <WorkingFor
            environmentId={shell.environmentId}
            startedAt={resolveThreadWorkingStartedAt(shell)}
          />
        ) : (
          <RelativeTimeLabel timestamp={shell.latestRun?.completedAt ?? shell.updatedAt} />
        )
      }
      failure={
        agent.failure === null
          ? null
          : {
              reason: agent.failure,
              className:
                agent.status === "limited" ? "text-warning-foreground" : "text-danger-foreground",
            }
      }
      {...(pullRequest === null ? {} : { badge: `#${pullRequest.number}` })}
      hint={gt`Opens this agent's thread`}
      onOpen={() =>
        navigation.dispatch(
          StackActions.push("Thread", {
            environmentId: String(shell.environmentId),
            threadId: String(shell.id),
          }),
        )
      }
    />
  );
}

function WorkingFor(props: {
  readonly environmentId: EnvironmentId;
  readonly startedAt: string | null;
}) {
  const messages = useMessages();
  const locale = useFormattingLocale();
  const startedAtMs = props.startedAt === null ? null : Date.parse(props.startedAt);
  const nowMs = useVisibleElapsedClock(props.environmentId, startedAtMs);
  if (startedAtMs === null) return null;
  return (
    <ElapsedLabel>
      {formatLiveDuration(Math.max(0, nowMs - startedAtMs), messages, locale)}
    </ElapsedLabel>
  );
}

/** A task the bot delegated, or a subagent its provider runs. */
function TaskAgentRow(props: {
  readonly row: ThreadSubagentOverviewRow;
  readonly group: BotAgentGroup;
  readonly machine: string | null;
  readonly workingStartedAt: string | null;
  readonly showMachine: boolean;
  readonly isLast: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly reach: ReturnType<typeof useLinkedThreadReach>;
}) {
  const { row } = props;
  const { subagent, childShell } = row;
  const gt = useGT();
  const navigation = useNavigation();
  const openLinkedRead = useOpenLinkedThreadRead();
  const elapsed = useSubagentElapsed(props.environmentId, row, row.active);
  const request = childShell === null ? null : subagentRequest(childShell);
  const title = childShell?.title.trim() || subagent?.title?.trim() || gt`Subagent`;
  const target: SubagentThreadTarget | null =
    subagent !== null
      ? subagentThreadTarget(
          subagent,
          props.environmentId,
          props.reach.ownConnection,
          props.reach.isLinked,
        )
      : row.childThreadId !== null
        ? { environmentId: props.environmentId, threadId: row.childThreadId }
        : null;
  const statusBadge: AgentStatusBadge =
    request !== null
      ? {
          label:
            request === "approval"
              ? gt({ context: "compact status pill on a coding tree row" })`Approval`
              : gt({ context: "compact status pill on a coding tree row" })`Input`,
          containerClassName: "bg-warning",
          textClassName: "text-warning-foreground",
        }
      : row.active
        ? {
            label: gt({ context: "compact status pill on a coding tree row" })`Running`,
            containerClassName: "bg-subtle",
            textClassName: "text-adaptive-sky-600-400",
          }
        : row.status === "failed"
          ? {
              label: gt({ context: "compact status pill on a coding tree row" })`Failed`,
              containerClassName: "bg-danger",
              textClassName: "text-danger-foreground",
            }
          : {
              label: gt({ context: "compact status pill on a coding tree row" })`Done`,
              containerClassName: "bg-subtle",
              textClassName: "text-foreground-muted",
            };
  return (
    <AgentRow
      statusBadge={statusBadge}
      dimmed={!row.active && request === null && row.status !== "failed"}
      isLast={props.isLast}
      title={title}
      meta={[
        props.showMachine ? (subagent?.remoteChild?.label ?? props.machine) : null,
        modelName(subagent?.executedModel ?? subagent?.model ?? childShell?.modelSelection.model),
      ]}
      time={
        row.active ? (
          elapsed !== null ? (
            <ElapsedLabel>{elapsed}</ElapsedLabel>
          ) : (
            <WorkingFor environmentId={props.environmentId} startedAt={props.workingStartedAt} />
          )
        ) : (
          <RelativeTimeLabel timestamp={isoOf(row.completedAt ?? row.updatedAt)} />
        )
      }
      hint={
        target === null
          ? gt`Provider-managed agent`
          : target.linked === undefined
            ? gt`Opens this agent's thread`
            : gt`Opens a read-only view of this agent's thread on ${{ label: target.linked.label }}`
      }
      onOpen={
        target === null
          ? null
          : () => {
              if (target.linked !== undefined) {
                openLinkedRead(target, target.linked, title, {
                  source: { environmentId: props.environmentId, threadId: props.threadId },
                });
                return;
              }
              navigation.dispatch(
                StackActions.push("Thread", {
                  environmentId: String(target.environmentId),
                  threadId: String(target.threadId),
                }),
              );
            }
      }
    />
  );
}

function BotQuestionsPage(props: {
  readonly width: number;
  readonly surfaceClassName: "bg-sheet-solid" | "bg-drawer";
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onCloseDrawer?: () => void;
  readonly botShell: EnvironmentThreadShell | null;
  readonly questions: ReturnType<typeof useBotQuestions>;
}) {
  const { environmentId, botShell } = props;
  const { file, groups, waiting } = props.questions;
  const gt = useGT();
  const botRef = scopeThreadRef(environmentId, props.threadId);
  const pending = groups?.pending ?? [];
  const answers = useBotQuestionAnswers({ botRef, botShell, pending });
  const links = useBotQuestionLinks(botRef);
  const [closedShown, setClosedShown] = useState(0);
  // The drawer stays open while the message is looked up, so a miss shows under its question.
  const [locating, setLocating] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const showMessage = async (question: BotQuestion) => {
    const key = botQuestionKey(question);
    setLocating(key);
    setMissing(null);
    const item = await findBotQuestionMessage({
      registry: appAtomRegistry,
      details: environmentThreadDetails,
      loadEarlier: threadEnvironment.loadEarlierHistory,
      thread: botRef,
      question,
    });
    setLocating((current) => (current === key ? null : current));
    if (item === null) {
      setMissing(key);
      return;
    }
    requestThreadMessageJump(scopedThreadKey(botRef), MessageId.make(botMessageSourceId(item)));
    props.onCloseDrawer?.();
  };
  const showMessageOf = (question: BotQuestion) => {
    const key = botQuestionKey(question);
    return {
      locating: locating === key,
      missing: missing === key,
      onShowMessage: () => void showMessage(question),
    };
  };

  const scrollRef = useRef<ScrollViewInstance>(null);
  const [animates, setAnimates] = useState(true);
  const keepInPlace = (row: ViewInstance, opens: boolean) => {
    const list = scrollRef.current;
    const contentTop = list?.getInnerViewRef()?.getBoundingClientRect().top;
    if (list === null || contentTop === undefined) return;
    const topEdge = list.getBoundingClientRect().top;
    const { top, bottom } = row.getBoundingClientRect();
    const inSight = opens || top >= topEdge - 1;
    if (!inSight && bottom > topEdge) list.scrollTo({ y: top - contentTop, animated: false });
    setAnimates(inSight);
  };

  const rows: ReactElement[] = [];
  const add = (key: string, child: ReactNode) =>
    rows.push(
      <Animated.View
        key={key}
        {...REPEATED_PRESS_GUARD}
        layout={animates ? ROW_LAYOUT : undefined}
        className={props.surfaceClassName}
      >
        {child}
      </Animated.View>,
    );
  const addQuestions = (prefix: string, list: ReadonlyArray<BotQuestion>) => {
    for (const question of list) {
      add(
        `${prefix}:${botQuestionKey(question)}`,
        <BotQuestionRow
          question={question}
          answers={answers}
          links={links}
          keepInPlace={keepInPlace}
          messageLink={showMessageOf(question)}
        />,
      );
    }
  };
  const addPending = (key: string, title: string, list: ReadonlyArray<BotQuestion>) => {
    if (list.length === 0) return;
    add(key, <SectionHeader title={title} count={list.length} />);
    addQuestions("question", list);
  };
  addPending("questions-open", gt`Waiting for your answer`, answers.open);
  addPending("questions-sent", gt`Sent to the bot`, answers.sent);
  const closed = groups?.closed ?? [];
  if (closed.length > 0) {
    add(
      "questions-closed",
      <CollapsibleHeader
        title={gt`Closed questions`}
        count={closed.length}
        expanded={closedShown > 0}
        onToggle={() => setClosedShown(closedShown > 0 ? 0 : CLOSED_LIST_LIMIT)}
      />,
    );
    addQuestions("closed-question", closed.slice(0, closedShown));
    const hidden = closed.length - closedShown;
    if (closedShown > 0 && hidden > 0) {
      add(
        "questions-closed:more",
        <ShowMore
          count={Math.min(hidden, CLOSED_LIST_LIMIT)}
          onPress={() => setClosedShown(closedShown + CLOSED_LIST_LIMIT)}
        />,
      );
    }
  }
  if (file.data === null) {
    if (file.error !== null) {
      add("note:questions", <Note>{gt`Could not read the questions.`}</Note>);
    } else if (file.isPending) {
      add(
        "note:questions",
        <View className="items-start py-3">
          <AppActivityIndicator />
        </View>,
      );
    }
  } else if (groups === null) {
    add(
      "note:questions",
      <Note>{gt`The question list has a format this version cannot read.`}</Note>,
    );
  } else if (answers.open.length + answers.sent.length + closed.length === 0) {
    add("note:questions", <Note>{gt`The bot has no questions for you.`}</Note>);
  }

  return (
    <BotWorkPage
      width={props.width}
      scrollRef={scrollRef}
      footer={
        waiting === 0 ? null : (
          <>
            {answers.failure === null ? null : (
              <Text textRole="label" className="text-danger-foreground">
                {answers.failure}
              </Text>
            )}
            <SendBotAnswersButton answers={answers} />
          </>
        )
      }
    >
      {rows}
      {links.preview}
    </BotWorkPage>
  );
}

/** Model picker, context meter, folder, view mode, and close controls moved out of the chat chrome. */
function BotControlsHeader(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly botRef: ScopedThreadRef;
  readonly botShell: EnvironmentThreadShell | null;
  readonly onCloseDrawer?: () => void;
  readonly onCloseSheet: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const { environments } = useEnvironments();
  const current = environments.find((entry) => entry.environmentId === props.environmentId);
  const config = useEnvironmentServerConfig(props.environmentId);
  const canUpdate = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(props.environmentId),
  );
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const cleanView = useAtomValue(botCleanViewAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);

  const folderLocked =
    !canUpdate ||
    current?.connection.phase !== "connected" ||
    !config ||
    isManagedSettingPath(config.managedPolicy, "botDirectory");

  const editFolder = () => {
    if (!config) return;
    Dialog.prompt({
      title: gt`Bot folder`,
      message: gt`The folder the bot works in. Leave empty to use the default folder.`,
      initialValue: config.settings.botDirectory,
      placeholder: config.settings.botDirectory ? gt`Default folder` : config.bot?.workspaceRoot,
      confirmText: gt`Save`,
      onConfirm: async (value) => {
        const botDirectory = value.trim();
        if (botDirectory === config.settings.botDirectory) return;
        const result = await updateSettings({
          environmentId: props.environmentId,
          input: { patch: { botDirectory } },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          Dialog.alert(
            gt`Could not save settings`,
            errorDisplayMessage(squashAtomCommandFailure(result), messages),
          );
        }
      },
    });
  };

  const selection = props.botShell?.modelSelection ?? null;
  const provider =
    selection === null
      ? null
      : (config?.providers.find((entry) => entry.instanceId === selection.instanceId) ?? null);
  const resolvedModelSlug =
    selection === null || provider === null
      ? null
      : resolveSelectableModel(provider.driver, selection.model, provider.models);
  const catalogModel =
    resolvedModelSlug === null || provider === null
      ? null
      : (provider.models.find((entry) => entry.slug === resolvedModelSlug) ?? null);
  const modelBase =
    selection === null ? gt`Model` : (catalogModel?.name ?? formatModelSlugName(selection.model));
  const effort =
    selection === null ? null : formatModelSelectionEffort(selection, provider?.models);
  const modelLabel = effort ? `${modelBase} · ${effort}` : modelBase;

  const listStatus = props.botShell === null ? "ready" : resolveThreadListStatus(props.botShell);
  const busy = listStatus === "working" || listStatus === "preparing";
  const compactSupported =
    provider?.slashCommands.some((command) => command.name === "compact") ?? false;
  const compactDisabledReason = !canOperate
    ? gt`This connection cannot change threads.`
    : busy || props.botShell === null
      ? gt`Compacting is unavailable right now`
      : null;

  const completionsMuted = props.botShell?.completionNotifications?.muted === true;

  const compactContext = () => {
    if (props.botShell === null || !canOperate) return;
    void startTurn({
      environmentId: props.environmentId,
      input: {
        threadId: props.threadId,
        message: {
          messageId: MessageId.make(uuidv4()),
          role: "user",
          text: "/compact",
          attachments: [],
        },
        modelSelection: props.botShell.modelSelection,
        runtimeMode: props.botShell.runtimeMode,
        interactionMode: props.botShell.interactionMode,
        dispatchMode: "queue",
      },
    });
  };

  const openModelSettings = () => {
    if (props.botShell === null) return;
    Keyboard.dismiss();
    navigation.dispatch(
      StackActions.push("ThreadSettingsSheet", {
        environmentId: props.environmentId,
        threadId: props.threadId,
        draftKey: scopedThreadKey(props.botRef),
      } satisfies ExistingThreadSettingsRouteParams),
    );
  };

  return (
    <View className="flex-row items-center gap-2 px-4 pb-1 pt-3.5">
      {props.onCloseDrawer ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Close agents, questions, and to-dos`}
          onPress={props.onCloseDrawer}
          className="size-9 shrink-0 items-center justify-center rounded-full bg-grouped-card active:opacity-70"
        >
          <SymbolView name="xmark" size={14} tintColorClassName="accent-foreground" />
        </Pressable>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Model & reasoning`}
        accessibilityValue={{ text: modelLabel }}
        disabled={props.botShell === null}
        onPress={openModelSettings}
        className="h-9 min-w-0 flex-1 flex-row items-center gap-1.5 rounded-full bg-grouped-card px-3 active:opacity-70 disabled:opacity-50"
      >
        <SymbolView name="slider.horizontal.3" size={14} tintColorClassName="accent-icon-muted" />
        <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-xs text-foreground">
          {modelLabel}
        </Text>
        <SymbolView name="chevron.down" size={10} tintColorClassName="accent-icon-subtle" />
      </Pressable>
      <ComposerContextWindowMeter
        threadRef={props.botRef}
        compactSupported={compactSupported}
        compactDisabledReason={compactDisabledReason}
        onCompact={compactContext}
      />
      <Menu
        accessibilityLabel={gt`Bot options`}
        actions={[
          {
            id: "bot-folder",
            title: gt`Bot folder`,
            ...(config?.settings.botDirectory ? { subtitle: config.settings.botDirectory } : {}),
            ...(folderLocked ? { attributes: { disabled: true } } : {}),
          },
          {
            id: "messages-only",
            title: gt`Messages only`,
            state: cleanView ? "on" : "off",
          },
          ...(props.botShell !== null &&
          config?.environment.capabilities.threadCompletionMute === true
            ? [
                {
                  ...(completionsMuted
                    ? { id: "unmute-completions", title: gt`Unmute completion notifications` }
                    : { id: "mute-completions", title: gt`Mute completion notifications` }),
                  ...(canOperate ? {} : { attributes: { disabled: true } }),
                },
              ]
            : []),
          {
            id: "close-bot",
            title: gt`Close bot`,
          },
        ]}
        onPressAction={({ nativeEvent }) => {
          if (nativeEvent.event === "bot-folder") {
            editFolder();
          } else if (nativeEvent.event === "messages-only") {
            void savePreferences({ botCleanView: !cleanView });
          } else if (
            props.botShell !== null &&
            (nativeEvent.event === "mute-completions" || nativeEvent.event === "unmute-completions")
          ) {
            void setThreadCompletionsMuted(
              props.botShell,
              nativeEvent.event === "mute-completions",
              messages,
            );
          } else if (nativeEvent.event === "close-bot") {
            props.onCloseSheet();
          }
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Bot options`}
          className="size-9 items-center justify-center rounded-full bg-grouped-card active:opacity-70"
        >
          <SymbolView name="ellipsis" size={16} tintColorClassName="accent-foreground" />
        </Pressable>
      </Menu>
    </View>
  );
}

/**
 * Live status moved out of the conversation and composer bar: working activity, active subagents,
 * queued messages, background work, delivery labels, goals, and snooze/settle state.
 */
function BotLiveStatusSection(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly botRef: ScopedThreadRef;
  readonly botShell: EnvironmentThreadShell | null;
  readonly spacedTop?: boolean;
}) {
  const { botShell, botRef } = props;
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const navigation = useNavigation();
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const unsnoozeThread = useAtomCommand(threadEnvironment.unsnooze, { reportFailure: false });
  const unsettleThread = useAtomCommand(threadEnvironment.unsettle, { reportFailure: false });
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const [lifecyclePending, setLifecyclePending] = useState(false);

  const listStatus = botShell === null ? "ready" : resolveThreadListStatus(botShell);
  const working = listStatus === "working" || listStatus === "preparing";
  const anyRunStop = useAtomValue(environmentThreadDetails.runStopAtom(botRef));
  const runStop =
    anyRunStop?.background && (botShell?.pendingBackgroundTasks.length ?? 0) === 0
      ? null
      : anyRunStop;
  const hasSubagents = useThreadHasSubagents(botRef);
  const subagentsSource = useAtomValue(environmentThreadDetails.subagentsSourceAtom(botRef));
  const descendantShells = useAtomValue(environmentThreadShells.descendantSubagentsAtom(botRef));
  const excludedChildIds = useAtomValue(environmentThreadShells.excludedSubagentIdsAtom(botRef));
  const turnSubagents =
    subagentsSource === null
      ? null
      : deriveThreadTurnSubagents(subagentsSource, { shells: descendantShells, excludedChildIds });
  const agentsSegment = hasSubagents ? resolveSubagentPillSegment(turnSubagents, messages) : null;
  const queuedCount = useThreadQueuedCount(botRef);
  const tasks = botShell?.pendingBackgroundTasks ?? [];
  const { background } = splitPendingBackgroundWork(tasks, messages);
  const hasDelivery = hasAnyThreadDeliveryStatus(botShell?.deliveryStatus);
  const goalPresentation =
    botShell?.goal != null ? presentProviderGoal(botShell.goal, working, messages, locale) : null;

  const [nowIso] = useState(() => new Date().toISOString());
  const snoozed = botShell !== null && effectiveSnoozed(botShell, { now: nowIso });
  const lifecycleSnoozed =
    snoozed && botShell !== null && !threadLimitRecoveryOwnsSnooze(botShell, Date.parse(nowIso));
  const settled = botShell !== null && botShell.settledOverride === "settled";
  const wokeAt = botShell !== null ? threadWokeAt(botShell, { now: nowIso }) : null;
  const woke =
    botShell !== null &&
    isThreadWokeUnseen({
      wokeAt,
      settled,
      lastVisitedAt: botShell.lastVisitedAt,
      latestRunCompletedAt: botShell.latestRun?.completedAt ?? null,
    });
  const hasLifecycle = lifecycleSnoozed || settled || woke;

  if (
    !working &&
    runStop === null &&
    agentsSegment === null &&
    queuedCount === 0 &&
    background === null &&
    !hasDelivery &&
    goalPresentation === null &&
    !hasLifecycle
  ) {
    return null;
  }

  const snoozedUntil = botShell?.snoozedUntil ?? null;

  const runLifecycleAction = async () => {
    if (!canOperate || lifecyclePending) return;
    setLifecyclePending(true);
    const target = { environmentId: props.environmentId, input: { threadId: props.threadId } };
    const result = lifecycleSnoozed
      ? await unsnoozeThread({ ...target, input: { ...target.input, reason: "user" } })
      : settled
        ? await unsettleThread({ ...target, input: { ...target.input, reason: "user" } })
        : await visitThread({
            ...target,
            input: { ...target.input, visitedAt: wokeAt ?? nowIso },
          });
    setLifecyclePending(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(
        gt`Could not update thread`,
        errorDisplayMessage(squashAtomCommandFailure(result), messages) ?? gt`Try again.`,
      );
    }
  };

  return (
    <View
      className={cn(
        "mx-4 mb-2 gap-1.5 rounded-2xl bg-grouped-card px-3.5 py-2.5",
        props.spacedTop && "mt-2",
      )}
    >
      {working || runStop !== null ? (
        <BotWorkingStatusRow
          botRef={botRef}
          listStatus={listStatus}
          startedAt={botShell ? resolveThreadWorkingStartedAt(botShell) : null}
          stoppingLabel={
            runStop === null
              ? null
              : runStop.state === "unresponsive"
                ? gt`Not responding to Stop`
                : gt`Stopping…`
          }
        />
      ) : null}
      {agentsSegment !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open agents, ${{ agents: agentsSegment.accessibilityLabel }}`}
          onPress={() => {
            Keyboard.dismiss();
            navigation.dispatch(
              StackActions.push("ThreadAgents", {
                environmentId: props.environmentId,
                threadId: props.threadId,
              }),
            );
          }}
          className="min-h-8 flex-row items-center gap-2 active:opacity-70"
        >
          <SymbolView name="person.2" size={14} tintColorClassName="accent-icon-muted" />
          <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-xs text-foreground">
            {gt`Agents`}
          </Text>
          <Text className="font-t3-medium text-xs tabular-nums text-foreground-muted">
            {agentsSegment.label}
          </Text>
          <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-subtle" />
        </Pressable>
      ) : null}
      {queuedCount > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`${plural(
            { count: queuedCount },
            {
              one: part`Open queue, ${{ count: queuedCount }} message`,
              other: part`Open queue, ${{ count: queuedCount }} messages`,
            },
          )}`}
          onPress={() => {
            Keyboard.dismiss();
            navigation.dispatch(
              StackActions.push("ThreadQueue", {
                environmentId: props.environmentId,
                threadId: props.threadId,
              }),
            );
          }}
          className="min-h-8 flex-row items-center gap-2 active:opacity-70"
        >
          <SymbolView name="list.number" size={14} tintColorClassName="accent-icon-muted" />
          <Text
            numberOfLines={1}
            className="min-w-0 flex-1 font-t3-medium text-xs tabular-nums text-foreground"
          >
            {gt`${plural(
              { count: queuedCount },
              {
                other: part`${{ count: queuedCount }} queued`,
              },
            )}`}
          </Text>
          <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-subtle" />
        </Pressable>
      ) : null}
      {background !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={background.title}
          onPress={() => {
            Keyboard.dismiss();
            navigation.dispatch(
              StackActions.push("ThreadBackgroundWork", {
                environmentId: props.environmentId,
                threadId: props.threadId,
              }),
            );
          }}
          className="min-h-8 flex-row items-center gap-2 active:opacity-70"
        >
          <SymbolView
            name={background.waiting ? "person.2" : "terminal"}
            size={14}
            tintColorClassName="accent-icon-muted"
          />
          <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-xs text-foreground">
            {background.title}
          </Text>
          <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-subtle" />
        </Pressable>
      ) : null}
      {goalPresentation !== null ? (
        <View className="min-h-8 flex-row items-center gap-2">
          <SymbolView name="target" size={14} tintColorClassName="accent-icon-muted" />
          <Text
            numberOfLines={1}
            className="min-w-0 flex-1 font-t3-medium text-xs tabular-nums text-foreground"
          >
            {goalPresentation.title}
            {goalPresentation.usage !== null ? ` · ${goalPresentation.usage}` : ""}
          </Text>
        </View>
      ) : null}
      {hasLifecycle ? (
        <View className="min-h-8 flex-row items-center gap-2">
          <SymbolView
            name={settled && !lifecycleSnoozed ? "checkmark.circle" : "alarm"}
            size={14}
            tintColorClassName="accent-icon-muted"
          />
          <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-xs text-foreground">
            {lifecycleSnoozed
              ? (snoozeRemainingLabel(snoozedUntil, { now: nowIso }, messages) ??
                gt({ context: "thread state" })`Snoozed`)
              : settled
                ? gt({ context: "thread state" })`Settled`
                : gt`Woke from snooze`}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={!canOperate || lifecyclePending}
            onPress={() => void runLifecycleAction()}
            className="rounded-full bg-subtle-strong px-2.5 py-1 active:opacity-70 disabled:opacity-50"
          >
            <Text className="font-t3-medium text-xs text-foreground">
              {lifecycleSnoozed
                ? gt`Wake now`
                : settled
                  ? gt({ context: "verb, thread action" })`Un-settle`
                  : gt`Dismiss`}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {hasDelivery ? (
        <View className="-mx-4 -mb-1.5 pt-0.5">
          <ThreadDeliveryStatusBar deliveryStatus={botShell?.deliveryStatus} />
        </View>
      ) : null}
    </View>
  );
}

/** Mounted only while the bot is working, so an idle drawer never subscribes to streaming deltas. */
function BotWorkingStatusRow(props: {
  readonly botRef: ScopedThreadRef;
  readonly listStatus: ReturnType<typeof resolveThreadListStatus>;
  readonly startedAt: string | null;
  readonly stoppingLabel: string | null;
}) {
  const gt = useGT();
  const turnItems = useTimelineVisibleTurnItemsWithLiveReasoning(props.botRef);
  const tail = turnItems.slice(-BOT_ACTIVITY_TURN_ITEM_TAIL);
  const latestAssistantItemId = findLatestActiveBotAssistantItemId(tail);
  const liveAssistantText = useAssistantMessageText(props.botRef, latestAssistantItemId);
  const { text, hasReasoning } = resolveBotAgentText(
    tail,
    latestAssistantItemId,
    liveAssistantText,
  );
  const label =
    props.stoppingLabel ??
    text ??
    (hasReasoning ? gt`Thinking` : props.listStatus === "preparing" ? gt`Starting…` : gt`Thinking`);

  return (
    <View accessible accessibilityLabel={label} className="min-h-8 flex-row items-center gap-2.5">
      <WorkingDots />
      <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-xs text-foreground">
        {label}
      </Text>
      {props.startedAt !== null ? (
        <WorkingFor environmentId={props.botRef.environmentId} startedAt={props.startedAt} />
      ) : null}
    </View>
  );
}
