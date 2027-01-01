import { RegistryContext } from "@effect/atom-react";
import {
  BOT_QUESTIONS_FILE,
  BOT_TODO_FILE,
  BOT_TODO_UNDO_SECONDS,
  formatBotQuestionAnswers,
  type BotQuestion,
} from "@t3tools/client-runtime/state/bot-work";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
  EnvironmentThreadStructure,
} from "@t3tools/client-runtime/state/models";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  EMPTY_THREAD_HISTORY_META,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { useComposerDraftStore } from "~/composerDraftStore";
import { environmentCatalog } from "~/connection/catalog";
import {
  commitFloatingBotResize,
  setFloatingBotWorkOpen,
  useFloatingBotStore,
} from "~/floatingBotStore";
import {
  botMachinesAtom,
  botQuestionIgnore,
  botTargetAtom,
  botWorkspaceRootAtom,
  connectedEnvironmentIdsAtom,
  pairedBotPeersAtom,
  pairedBotTokensSupportedAtom,
  pairedBotWorkSourcesAtom,
} from "~/state/bot";
import { botSync } from "~/state/botSync";
import { environmentSummaries } from "~/state/presentation";
import { orchestrationEnvironment } from "~/state/orchestration";
import { environmentProjects, projectEnvironment } from "~/state/projects";
import {
  primaryServerKeybindingsAtom,
  providersByEnvironmentIgnoringCheckedAtAtom,
  serverEnvironment,
} from "~/state/server";
import { environmentSession } from "~/state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
  threadFamilies,
} from "~/state/threads";
import { fakeTimers, render, stubGlobal } from "../../../test/render";
import { BotWorkSidebar } from "../BotWorkSidebar";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { FloatingBotHost } from "../FloatingBotHost";
import { toastManager } from "../ui/toast";
import { FloatingBotWorkSidebar } from "./FloatingBotWorkSidebar";
import { AuthStandardClientScopes, type AuthSessionState } from "@t3tools/contracts/auth";
import { BotCloseTodosError, BotIgnoreQuestionError } from "@t3tools/contracts/botSync";
import {
  botThreadId,
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { BotTodoMessage, BotTodoMessages } from "@t3tools/contracts/botTodoMessages";
import type { BotTokenUsage } from "@t3tools/contracts/botTokenUsage";
import {
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2RunStatus,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

const ENVIRONMENT_ID = EnvironmentId.make("env-floating-work-test");
const BOT_THREAD_ID = botThreadId(ENVIRONMENT_ID);
const PROJECT_ID = ProjectId.make("project-t3code");
const GROUP_ID = "group-bot";
const CLAUDE_INSTANCE = ProviderInstanceId.make("claudeAgent");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const MODEL_SELECTION = { instanceId: CLAUDE_INSTANCE, model: "claude-opus-4-6" } as const;
const AT = DateTime.makeUnsafe("2026-12-21T05:00:00.000Z");
const PROVIDER_THREAD_ID = ProviderThreadId.make("bot-provider-thread");
const SESSION_ID = ProviderSessionId.make("bot-session-1");
const RUN_ID = RunId.make("bot-run-1");

const AUTHENTICATED_SESSION_ATOM = Atom.make<AsyncResult.AsyncResult<AuthSessionState, unknown>>(
  AsyncResult.success({
    authenticated: true as const,
    auth: {
      policy: "loopback-browser" as const,
      bootstrapMethods: ["one-time-token" as const],
      sessionMethods: ["browser-session-cookie" as const],
      sessionCookieName: "t3_session",
    },
    scopes: AuthStandardClientScopes,
  }),
);
const NULL_SETTINGS_ATOM =
  Atom.make<
    ReturnType<typeof serverEnvironment.settingsValueAtom> extends Atom.Atom<infer A> ? A : never
  >(null);

const TEST_PROJECT: EnvironmentProject = {
  environmentId: ENVIRONMENT_ID,
  id: PROJECT_ID,
  title: "t3code",
  workspaceRoot: "/Users/dev/t3code",
  defaultModelSelection: MODEL_SELECTION,
  scripts: [],
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-21T05:00:00.000Z",
};

function makeRawShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return {
    id: BOT_THREAD_ID,
    projectId: PROJECT_ID,
    title: "Bot",
    providerInstanceId: CLAUDE_INSTANCE,
    modelSelection: MODEL_SELECTION,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: PROVIDER_THREAD_ID,
    lineage: {
      rootThreadId: BOT_THREAD_ID,
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: RUN_ID,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: AT,
    hasActionableProposedPlan: false,
    itemCount: 2,
    visibleItemCount: 2,
    createdAt: AT,
    updatedAt: AT,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: AT,
    deletedAt: null,
    ...overrides,
  };
}

function makeBotStructure(rawShell: OrchestrationV2ThreadShell): {
  readonly structure: EnvironmentThreadStructure;
  readonly timelineItems: ReadonlyArray<{
    readonly position: number;
    readonly visibility: "local";
    readonly sourceThreadId: ThreadId;
    readonly sourceItemId: TurnItemId;
    readonly item: OrchestrationV2TurnItem;
  }>;
} {
  const userItem: OrchestrationV2TurnItem = {
    id: TurnItemId.make("item-user-1"),
    threadId: BOT_THREAD_ID,
    runId: RUN_ID,
    nodeId: null,
    providerThreadId: PROVIDER_THREAD_ID,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: AT,
    completedAt: AT,
    updatedAt: AT,
    type: "user_message",
    messageId: MessageId.make("msg-u-1"),
    text: "Check the floating sidebar tasks",
    attachments: [],
    inputIntent: "turn_start",
    createdBy: "user",
    creationSource: "web",
  };
  const assistantTimelineItem: OrchestrationV2TurnItem = {
    id: TurnItemId.make("item-assistant-1"),
    threadId: BOT_THREAD_ID,
    runId: RUN_ID,
    nodeId: null,
    providerThreadId: PROVIDER_THREAD_ID,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 2,
    status: "completed",
    title: null,
    startedAt: AT,
    completedAt: AT,
    updatedAt: AT,
    type: "assistant_message",
    messageId: MessageId.make("msg-a-1"),
    text: "I have one question and one agent running.",
    streaming: false,
  };
  const turnItems: EnvironmentThreadStructure["projection"]["turnItems"] = [
    userItem,
    {
      id: assistantTimelineItem.id,
      threadId: BOT_THREAD_ID,
      runId: RUN_ID,
      nodeId: null,
      providerThreadId: PROVIDER_THREAD_ID,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      status: "completed",
      title: null,
      startedAt: AT,
      completedAt: AT,
      type: "assistant_message",
      messageId: assistantTimelineItem.messageId,
      streaming: false,
    },
  ];
  const timelineItems = [userItem, assistantTimelineItem].map((item, position) => ({
    position,
    visibility: "local" as const,
    sourceThreadId: BOT_THREAD_ID,
    sourceItemId: item.id,
    item,
  }));
  return {
    timelineItems,
    structure: {
      environmentId: ENVIRONMENT_ID,
      projection: {
        thread: {
          id: rawShell.id,
          projectId: rawShell.projectId,
          title: rawShell.title,
          providerInstanceId: rawShell.providerInstanceId,
          modelSelection: rawShell.modelSelection,
          runtimeMode: rawShell.runtimeMode,
          interactionMode: rawShell.interactionMode,
          branch: rawShell.branch,
          worktreePath: rawShell.worktreePath,
          activeProviderThreadId: PROVIDER_THREAD_ID,
          lineage: rawShell.lineage,
          forkedFrom: null,
          createdBy: rawShell.createdBy,
          creationSource: rawShell.creationSource,
          createdAt: AT,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          deletedAt: null,
        },
        runs: [
          {
            id: RUN_ID,
            threadId: BOT_THREAD_ID,
            ordinal: 1,
            providerInstanceId: CLAUDE_INSTANCE,
            modelSelection: MODEL_SELECTION,
            providerThreadId: PROVIDER_THREAD_ID,
            userMessageId: MessageId.make("msg-u-1"),
            rootNodeId: null,
            activeAttemptId: null,
            status: "completed",
            requestedAt: AT,
            startedAt: AT,
            completedAt: AT,
            checkpointId: null,
            contextHandoffId: null,
          },
        ],
        attempts: [],
        nodes: [],
        subagents: [],
        providerSessions: [],
        providerThreads: [
          {
            id: PROVIDER_THREAD_ID,
            driver: CLAUDE_DRIVER,
            providerInstanceId: CLAUDE_INSTANCE,
            providerSessionId: SESSION_ID,
            appThreadId: BOT_THREAD_ID,
            ownerNodeId: null,
            nativeThreadRef: null,
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            pendingBackgroundTasks: [],
            contextUsage: {
              usedTokens: 84_000,
              maxTokens: 200_000,
            },
            nativeMetadata: null,
            goal: null,
            createdAt: AT,
            updatedAt: AT,
          },
        ],
        providerTurns: [],
        runtimeRequests: [],
        messages: [],
        plans: [],
        turnItems,
        checkpointScopes: [],
        checkpoints: [],
        contextHandoffs: [],
        contextTransfers: [],
        visibleTurnItems: turnItems.map((item, position) => ({
          position,
          visibility: "local" as const,
          sourceThreadId: BOT_THREAD_ID,
          sourceItemId: item.id,
          item,
        })),
      },
    },
  };
}

const SAMPLE_QUESTIONS: ReadonlyArray<BotQuestion> = [
  {
    id: 1,
    text: "Which breakpoint should switch the sidebar to overlay?",
    options: ["640px", "720px"],
    recommended: "640px",
    reason: "Matches mobile Fold docked widths.",
    status: "pending",
    answer: null,
    askedAt: "2026-12-21T04:50:00.000Z",
    resolvedAt: null,
    closeReason: null,
    messageToolUseId: null,
  },
];

const SAMPLE_TODOS_JSON = JSON.stringify([
  {
    id: "todo-open-1",
    parentId: null,
    title: "Verify Windows glass fallback",
    text: "Confirm width resize and CSS backdrop fallback on Windows.",
    status: "doing",
    dueAt: null,
    createdAt: "2020-01-01T00:00:00.000Z",
    workedAt: "2020-01-02T00:00:00.000Z",
  },
  {
    id: "todo-review-group",
    parentId: null,
    title: "PR #137 cleanup items",
    text: "Shared client-runtime extraction checks.",
    status: "review",
    reviewGroup: true,
    dueAt: null,
  },
  {
    id: "todo-review-sub-group",
    parentId: "todo-review-group",
    title: "Client runtime refactors",
    text: "Bot work state and token helpers.",
    status: "review",
    reviewGroup: true,
    dueAt: null,
  },
  {
    id: "todo-review-sub-sub-group",
    parentId: "todo-review-sub-group",
    title: "Bot state extraction",
    text: "Shared tree and rollup logic.",
    status: "review",
    reviewGroup: true,
    dueAt: null,
  },
  {
    id: "todo-review-1",
    parentId: "todo-review-sub-sub-group",
    title: "Extract shared bot state helpers",
    text: "PR #137 merged into main.",
    status: "review",
    dueAt: null,
  },
  {
    id: "todo-review-overflow-group",
    parentId: "todo-review-sub-sub-group",
    title: "Overflow subgroup",
    text: "Level 4 group clamped safely.",
    status: "review",
    reviewGroup: true,
    dueAt: null,
  },
  {
    id: "todo-review-2",
    parentId: "todo-review-overflow-group",
    title: "Unify bot token rollup helpers",
    text: "Shared across web and mobile.",
    status: "review",
    dueAt: null,
  },
  {
    id: "todo-closed-1",
    parentId: null,
    title: "Audit mobile BotWorkPanel tabs",
    text: "Audit mobile BotWorkPanel tabs",
    status: "done",
    autoClosed: true,
    autoCloseReason: "Confirmed complete in thread.",
    dueAt: null,
    closedAt: "2026-12-21T03:00:00.000Z",
  },
]);

const SAMPLE_TOKEN_USAGE: BotTokenUsage = {
  window: "24h",
  since: "2026-12-20T05:00:00.000Z",
  readAt: "2026-12-21T05:00:00.000Z",
  items: [
    {
      key: "main",
      source: "main",
      title: null,
      threadId: BOT_THREAD_ID,
      status: null,
      model: "claude-opus-4-6",
      runs: 4,
      totals: {
        uncachedInputTokens: 15_000,
        cachedInputTokens: 120_000,
        cacheCreationTokens: 8_000,
        outputTokens: 9_500,
        reasoningTokens: 0,
      },
      cacheWriteReported: true,
      costUsd: 1.42,
      unpricedTurns: 0,
      unmeasuredTurns: 0,
      otherTokens: null,
      lastActivityAt: "2026-12-21T04:55:00.000Z",
      running: [],
    },
  ],
  hours: [
    {
      hourStart: "2026-12-21T03:00:00.000Z",
      main: 62_000,
      routine: 12_000,
      delegation: 28_000,
    },
    {
      hourStart: "2026-12-21T04:00:00.000Z",
      main: 90_500,
      routine: 0,
      delegation: 44_000,
    },
  ],
  remoteDelegations: [],
  pricing: "fresh",
};

function createSeededRegistry(questions = SAMPLE_QUESTIONS) {
  const group = {
    id: GROUP_ID,
    name: "Bot",
    icon: null,
    sortOrder: 0,
    collapsed: false,
    createdAt: AT,
    updatedAt: AT,
  };
  const botRaw = makeRawShell({ group } as never);
  const botShell = presentThreadShell(ENVIRONMENT_ID, botRaw);
  const childRaw = makeRawShell({
    id: ThreadId.make("thread-child-1"),
    title: "Add floating work sidebar",
    branch: "feat/floating-bot-work-sidebar",
    group,
    createdBy: "agent",
    creationSource: "mcp",
    status: "running",
    activeRunId: RunId.make("child-run-1"),
    latestRunId: RunId.make("child-run-1"),
    lineage: {
      rootThreadId: ThreadId.make("thread-child-1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
  } as never);
  const childShell = presentThreadShell(ENVIRONMENT_ID, childRaw);
  const shells: ReadonlyArray<EnvironmentThreadShell> = [botShell, childShell];
  const { structure: botStructure, timelineItems } = makeBotStructure(botRaw);
  const target = { environmentId: ENVIRONMENT_ID, threadId: BOT_THREAD_ID };

  const botShellAtom = Atom.make<EnvironmentThreadShell | null>(botShell);
  const childShellAtom = Atom.make<EnvironmentThreadShell | null>(childShell);
  const nullShellAtom = Atom.make<EnvironmentThreadShell | null>(null);
  const projectionAtom = Atom.make<EnvironmentThreadStructure | null>(botStructure);
  const threadStateOf = (
    sequence: number,
    changes: Partial<OrchestrationV2ThreadProjection> = {},
  ): EnvironmentThreadState => ({
    ...EMPTY_ENVIRONMENT_THREAD_STATE,
    status: "live",
    sequence,
    data: Option.some({
      ...botStructure.projection,
      ...changes,
    } as OrchestrationV2ThreadProjection),
  });
  const threadStateAtom = Atom.make(threadStateOf(1));
  const structureValueAtoms = new Map<unknown, Atom.Atom<unknown>>();
  const historyAtom = Atom.make(EMPTY_THREAD_HISTORY_META);
  const visibleItemsAtom = Atom.make(botStructure.projection.visibleTurnItems);
  const timelineItemsAtom = Atom.make(timelineItems);
  const emptySubagentsAtom = Atom.make<ReadonlyArray<never>>([]);
  const nullRunStopAtom = Atom.make(null);
  const nullQueueAtom = Atom.make(null);
  const mountNoopAtom = Atom.make(undefined);
  const serverConfigAtom = Atom.make({
    environment: {
      environmentId: ENVIRONMENT_ID,
      label: "mbp-m3",
      platform: { os: "darwin", machine: "mac" },
      capabilities: { botTokenUsage: true, botTodoMessages: true },
    },
    bot: {
      workspaceRoot: "/Users/dev/.t3/bot",
      projectId: PROJECT_ID,
      threadId: BOT_THREAD_ID,
    },
    providers: [
      {
        instanceId: CLAUDE_INSTANCE,
        driver: CLAUDE_DRIVER,
        displayName: "Claude",
        status: "ready",
        enabled: true,
        models: [],
        slashCommands: [{ name: "compact", description: "Compact context" }],
      },
    ],
    settings: {},
  } as never);
  const connectedStateAtom = Atom.make(AsyncResult.success({ phase: "connected" as const }));
  const nullSyncStatusAtom = Atom.make(null);
  const emptyPeerWorkAtom = Atom.make<ReadonlyArray<never>>([]);

  const shellLookup = (ref: { readonly threadId: ThreadId }) => {
    if (ref.threadId === BOT_THREAD_ID) return botShellAtom;
    if (ref.threadId === childShell.id) return childShellAtom;
    return nullShellAtom;
  };
  vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockImplementation(
    shellLookup as never,
  );
  vi.spyOn(environmentThreadShells, "threadShellAtom").mockImplementation(shellLookup as never);
  vi.spyOn(environmentThreadShells, "descendantSubagentsAtom").mockReturnValue(
    emptySubagentsAtom as never,
  );
  vi.spyOn(environmentThreadDetails, "quietThreadAtom").mockReturnValue(projectionAtom as never);
  vi.spyOn(environmentThreadDetails, "stateAtom").mockReturnValue(threadStateAtom);
  vi.spyOn(environmentThreadDetails, "structureValueAtom").mockImplementation(((
    _ref: unknown,
    select: (structure: OrchestrationV2ThreadProjection | null) => unknown,
  ) => {
    const known = structureValueAtoms.get(select);
    if (known !== undefined) return known;
    const atom = Atom.make((get) => select(Option.getOrNull(get(threadStateAtom).data)));
    structureValueAtoms.set(select, atom);
    return atom;
  }) as never);
  vi.spyOn(environmentThreadDetails, "historyAtom").mockReturnValue(historyAtom as never);
  vi.spyOn(environmentThreadDetails, "visibleTurnItemsAtom").mockReturnValue(
    visibleItemsAtom as never,
  );
  vi.spyOn(environmentThreadDetails, "timelineVisibleTurnItemsAtom").mockReturnValue(
    timelineItemsAtom as never,
  );
  vi.spyOn(environmentThreadDetails, "runStopAtom").mockReturnValue(nullRunStopAtom as never);
  vi.spyOn(environmentThreadDetails, "queueWorkflowAtom").mockReturnValue(nullQueueAtom as never);
  vi.spyOn(threadFamilies, "mountAtom").mockReturnValue(mountNoopAtom as never);
  vi.spyOn(environmentSession, "sessionStateAtom").mockReturnValue(
    AUTHENTICATED_SESSION_ATOM as ReturnType<typeof environmentSession.sessionStateAtom>,
  );
  vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(serverConfigAtom as never);
  vi.spyOn(serverEnvironment, "settingsValueAtom").mockReturnValue(NULL_SETTINGS_ATOM);
  vi.spyOn(environmentCatalog, "stateAtom").mockReturnValue(connectedStateAtom as never);
  vi.spyOn(botSync, "statusValueAtom").mockReturnValue(nullSyncStatusAtom as never);
  vi.spyOn(botSync, "peerWorkValueAtom").mockReturnValue(emptyPeerWorkAtom as never);

  const todoFile = { exists: true, contents: SAMPLE_TODOS_JSON, truncated: false };
  const todosAtom = Atom.make(() => AsyncResult.success({ ...todoFile }));
  const questionsAtom = Atom.make(
    AsyncResult.success({
      exists: true,
      contents: JSON.stringify({ version: 1, questions }),
      truncated: false,
    }),
  );
  const missingAtom = Atom.make(
    AsyncResult.success({ exists: false, contents: "", truncated: false }),
  );
  vi.spyOn(projectEnvironment, "readFile").mockImplementation(({ input }) => {
    if (input.relativePath === BOT_TODO_FILE) return todosAtom as never;
    if (input.relativePath === BOT_QUESTIONS_FILE) return questionsAtom as never;
    return missingAtom as never;
  });
  const closePermissionAtom = Atom.make(true);
  vi.spyOn(projectEnvironment.closeBotTodos, "permissionAtom").mockReturnValue(
    closePermissionAtom as never,
  );
  const closeBotTodosSpy = vi
    .spyOn(projectEnvironment.closeBotTodos, "run")
    .mockImplementation(
      (_reg, args) => Effect.succeed({ closedIds: [...args.input.todoIds] }) as never,
    );
  const ignoreQuestionSpy = vi
    .spyOn(projectEnvironment.ignoreBotQuestion, "run")
    .mockReturnValue(Effect.void as never);
  const startTurnSpy = vi.spyOn(threadEnvironment.startTurn, "run");
  const editQueuedRunSpy = vi.spyOn(threadEnvironment.editQueuedRun, "run");

  const tokenUsageAtom = Atom.make(AsyncResult.success(SAMPLE_TOKEN_USAGE));
  vi.spyOn(orchestrationEnvironment, "botTokenUsage").mockReturnValue(tokenUsageAtom as never);
  const findTodoMessagesSpy = vi.spyOn(orchestrationEnvironment.findBotTodoMessages, "run");

  const atoms: Array<Atom.Atom<unknown>> = [];
  const seed = <A,>(atom: Atom.Atom<A>, value: A) => {
    atoms.push(atom);
    return Atom.initialValue(atom, value, { skipInitialRun: true });
  };
  const registry = AtomRegistry.make({
    initialValues: [
      seed(botTargetAtom, target),
      seed(botMachinesAtom, [
        { environmentId: ENVIRONMENT_ID, state: null, paired: false, selectable: true },
      ]),
      seed(botWorkspaceRootAtom(ENVIRONMENT_ID), "/Users/dev/.t3/bot"),
      seed(botQuestionIgnore.canIgnoreAtom(ENVIRONMENT_ID), true),
      seed(connectedEnvironmentIdsAtom, new Set([ENVIRONMENT_ID])),
      seed(pairedBotPeersAtom(target), [
        { environmentId: ENVIRONMENT_ID, threadId: BOT_THREAD_ID, peerLabel: "mbp-m3" },
      ]),
      seed(pairedBotTokensSupportedAtom(target), true),
      seed(pairedBotWorkSourcesAtom(target), {
        peers: [{ environmentId: ENVIRONMENT_ID, threadId: BOT_THREAD_ID, peerLabel: "mbp-m3" }],
        botGroupIds: new Set([GROUP_ID]),
        peerDelegations: [],
        connectedEnvironmentIds: new Set([ENVIRONMENT_ID]),
        peerWorkSnapshots: [],
      }),
      seed(environmentProjects.projectsAtom, [TEST_PROJECT]),
      seed(environmentThreadShells.visibleThreadShellsAtom, shells),
      seed(environmentThreadShells.quietThreadShellsAtom, shells),
      seed(providersByEnvironmentIgnoringCheckedAtAtom, new Map([[ENVIRONMENT_ID, []]])),
      seed(primaryServerKeybindingsAtom, []),
      seed(environmentSummaries.identitiesAtom, [
        { environmentId: ENVIRONMENT_ID, label: "mbp-m3" },
      ]),
      seed(environmentSummaries.machineByIdAtom, new Map([[ENVIRONMENT_ID, "laptop" as const]])),
      seed(
        environmentCatalog.catalogAtom,
        AsyncResult.success({
          isReady: true,
          entries: new Map([
            [
              ENVIRONMENT_ID,
              {
                target: {
                  _tag: "PrimaryConnectionTarget",
                  environmentId: ENVIRONMENT_ID,
                  label: "mbp-m3",
                  httpBaseUrl: "http://127.0.0.1:3773",
                },
                routes: [],
                enabled: true,
              },
            ],
          ]),
        }) as never,
      ),
      seed(environmentCatalog.catalogValueAtom, {
        isReady: true,
        entries: new Map([
          [
            ENVIRONMENT_ID,
            {
              target: {
                _tag: "PrimaryConnectionTarget",
                environmentId: ENVIRONMENT_ID,
                label: "mbp-m3",
                httpBaseUrl: "http://127.0.0.1:3773",
              },
              routes: [],
              enabled: true,
            },
          ],
        ]),
      } as never),
    ],
  });
  for (const atom of atoms) registry.mount(atom);
  const botRef = { environmentId: ENVIRONMENT_ID, threadId: BOT_THREAD_ID };
  useComposerDraftStore.getState().setPrompt(botRef, "");
  return {
    registry,
    botRef,
    botShellAtom,
    threadStateAtom,
    threadStateOf,
    todoFile,
    closeBotTodosSpy,
    ignoreQuestionSpy,
    startTurnSpy,
    editQueuedRunSpy,
    findTodoMessagesSpy,
    [Symbol.dispose]() {
      registry.dispose();
      vi.restoreAllMocks();
      useComposerDraftStore.getState().setPrompt(botRef, "");
      window.localStorage.removeItem("t3code:floating-bot-work-tab:v1");
      window.localStorage.removeItem("t3code:floating-bot-work-open:v1");
      window.localStorage.removeItem("t3code:bot-work-tab:v1");
      window.localStorage.removeItem("t3code:bot-work-open:v1");
      useFloatingBotStore.setState({
        open: false,
        mounted: false,
        expanded: false,
        workOpen: false,
        workAutoWidened: false,
        workAutoHeightened: false,
      });
    },
  };
}

it("switches across Coding, Questions, To-dos, and Tokens tabs modeled on mobile BotWorkPanel", async () => {
  using fixture = createSeededRegistry();
  const onCloseSidebar = vi.fn();
  const onJumpToMessage = vi.fn();
  const onFocusComposer = vi.fn();

  await using screen = await render(
    <RegistryContext value={fixture.registry}>
      <div className="flex h-[560px] w-[340px] p-2">
        <FloatingBotWorkSidebar
          open
          target={{ environmentId: ENVIRONMENT_ID, threadId: BOT_THREAD_ID }}
          layoutMode="wide"
          onCloseSidebar={onCloseSidebar}
          onOpenMain={vi.fn()}
          onCloseBot={vi.fn()}
          onJumpToMessage={onJumpToMessage}
          onFocusComposer={onFocusComposer}
          onError={vi.fn()}
        />
      </div>
    </RegistryContext>,
    { router: "/" },
  );

  // Coding tab renders repo tree and running child agent
  await expect.element(screen.getByRole("tab", { name: "Coding" })).toBeVisible();
  await expect.element(screen.getByText("Add floating work sidebar")).toBeVisible();
  await expect.element(screen.getByText("t3code")).toBeVisible();

  // Questions tab shows count badge and a pending question, whose Recommended option enables Send once picked
  await userEvent.click(screen.getByRole("tab", { name: /Questions · 1/ }));
  await expect
    .element(screen.getByText(/Which breakpoint should switch the sidebar to overlay\?/))
    .toBeVisible();
  await expect.element(screen.getByText("Recommended")).toBeVisible();
  const recommended = screen.getByRole("radio", { name: /640px/ });
  await expect.element(recommended).not.toBeChecked();
  await expect.element(screen.getByRole("button", { name: "Send answers" })).toBeDisabled();
  await userEvent.click(recommended);
  await expect.element(recommended).toBeChecked();
  await expect.element(screen.getByRole("button", { name: "Send 1 answer" })).toBeEnabled();

  // To-dos tab shows Open, Waiting for review (3-level nested review group + Close all), and auto-closed badge in Closed
  await userEvent.click(screen.getByRole("tab", { name: /To-dos · 2/ }));
  await expect.element(screen.getByText("Verify Windows glass fallback")).toBeVisible();
  await expect.element(screen.getByText(/^Added \d+d ago$/)).toBeVisible();
  await expect.element(screen.getByText(/^Worked \d+d ago$/)).toBeVisible();
  await expect.element(screen.getByText("PR #137 cleanup items")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Close all 2", exact: true }))
    .toBeVisible();

  // The group folds, and shows its three levels with the fourth level at the third's indent.
  const groupToggle = screen.getByRole("button", { name: "PR #137 cleanup items", exact: true });
  await userEvent.click(groupToggle);
  expect(screen.getByText("Client runtime refactors").query()).toBeNull();
  await userEvent.click(groupToggle);
  await expect.element(screen.getByText("Client runtime refactors")).toBeVisible();
  await expect.element(screen.getByText("Extract shared bot state helpers")).toBeVisible();
  const leafButton = screen.getByRole("button", { name: /^Unify bot token rollup helpers/ });
  await expect.element(leafButton).toBeVisible();
  let levels = 0;
  for (let el = leafButton.element().closest("ul"); el?.closest("[data-review-box]"); levels += 1) {
    el = el.parentElement!.closest("ul");
  }
  expect(levels).toBe(3);

  // Right-clicking a Waiting for review item offers "Mention this", which inserts a mention chip
  // into the bot composer without sending a message or closing the item.
  leafButton
    .element()
    .dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }),
    );
  await expect.element(page.getByRole("menuitem", { name: "Mention this" })).toBeVisible();
  await userEvent.click(page.getByRole("menuitem", { name: "Mention this" }));
  expect(useComposerDraftStore.getState().getComposerDraft(fixture.botRef)?.prompt ?? "").toBe(
    "[Unify bot token rollup helpers](t3-context://v1/todo/todo_todo-review-2) ",
  );
  expect(onFocusComposer).toHaveBeenCalledTimes(1);
  expect(fixture.startTurnSpy).not.toHaveBeenCalled();

  // Keyboard Shift+F10 on a reviewGroup opens the same context menu and appends a group mention.
  groupToggle
    .element()
    .dispatchEvent(
      new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }),
    );
  await expect.element(page.getByRole("menuitem", { name: "Mention this" })).toBeVisible();
  await userEvent.click(page.getByRole("menuitem", { name: "Mention this" }));
  expect(useComposerDraftStore.getState().getComposerDraft(fixture.botRef)?.prompt ?? "").toBe(
    "[Unify bot token rollup helpers](t3-context://v1/todo/todo_todo-review-2) [PR #137 cleanup items](t3-context://v1/todo/todo_todo-review-group) ",
  );
  expect(onFocusComposer).toHaveBeenCalledTimes(2);
  expect(fixture.startTurnSpy).not.toHaveBeenCalled();

  // A to-do that is still open is mentioned the same way.
  screen
    .getByText("Verify Windows glass fallback")
    .element()
    .dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }),
    );
  await userEvent.click(page.getByRole("menuitem", { name: "Mention this" }));
  expect(useComposerDraftStore.getState().getComposerDraft(fixture.botRef)?.prompt).toContain(
    "[Verify Windows glass fallback](t3-context://v1/todo/todo_todo-open-1) ",
  );

  // Closing keeps the row's place for ten seconds, in which one click brings it back. Only then does
  // bot.closeTodos run, without a chat message.
  {
    using _timers = fakeTimers({ shouldAdvanceTime: true });
    const closeLeaf = screen.getByRole("button", { name: "Close Unify bot token rollup helpers" });
    await userEvent.click(closeLeaf);
    await expect.element(screen.getByText("Closed 1")).toBeVisible();
    await expect.element(screen.getByRole("tab", { name: /To-dos · 1/ })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await expect.element(closeLeaf).toBeVisible();
    await expect.element(screen.getByRole("tab", { name: /To-dos · 2/ })).toBeVisible();

    await userEvent.click(closeLeaf);
    await vi.advanceTimersByTimeAsync(BOT_TODO_UNDO_SECONDS * 1000);
    await expect.poll(() => screen.getByRole("button", { name: "Undo" }).query()).toBeNull();
    // The empty level-4 subgroup went with its last to-do.
    expect(screen.getByText("Overflow subgroup").query()).toBeNull();
    expect(fixture.closeBotTodosSpy.mock.calls.map(([, args]) => args)).toEqual([
      { environmentId: ENVIRONMENT_ID, input: { todoIds: ["todo-review-2"] } },
    ]);

    // The menu closes the whole group, and the section goes away with it.
    groupToggle.element().dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 80,
        clientY: 120,
      }),
    );
    await userEvent.click(page.getByRole("menuitem", { name: "Close", exact: true }));
    await expect.element(screen.getByText("Closed 1")).toBeVisible();
    await vi.advanceTimersByTimeAsync(BOT_TODO_UNDO_SECONDS * 1000);
  }
  await expect.poll(() => screen.getByText("Waiting for review").query()).toBeNull();
  expect(fixture.closeBotTodosSpy.mock.calls[1]?.[1]).toEqual({
    environmentId: ENVIRONMENT_ID,
    input: { todoIds: ["todo-review-1"] },
  });
  expect(fixture.startTurnSpy).not.toHaveBeenCalled();
  expect(fixture.editQueuedRunSpy).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: /Closed to-dos/ }));
  await expect.element(screen.getByText("Auto-closed")).toBeVisible();
  await expect.element(screen.getByText("Confirmed complete in thread.")).toBeVisible();

  // Tokens tab shows Estimated cost and Usage over time
  await userEvent.click(screen.getByRole("tab", { name: "Tokens" }));
  await expect.element(screen.getByText("Estimated cost")).toBeVisible();
  await expect.element(screen.getByText(/\$1\.42/).first()).toBeVisible();

  // Close sidebar button calls callback
  await userEvent.click(
    screen.getByRole("button", { name: "Close agents, questions, and to-dos" }),
  );
  expect(onCloseSidebar).toHaveBeenCalledTimes(1);
});

it("opens the links of a question without answering it", async () => {
  const text =
    "통과했습니다(https://github.com/example/repo/pull/12). [비교 페이지](https://example.com/compare)를 보고 골라 주세요. [설정](file:///etc/hosts)";
  const published = "https://example.com/a/index.html (Tailscale에 연결된 기기에서 열립니다)";
  const draft = "[초안](https://example.com/draft) 사용";
  using fixture = createSeededRegistry([
    {
      ...SAMPLE_QUESTIONS[0]!,
      text,
      reason:
        'https://example.com/a를 봐 주세요. [실행](javascript:alert(1)) [<a href="file:///etc/hosts">설정</a>](https://example.com/c)',
      options: [published, draft],
      recommended: null,
    },
  ]);
  fixture.startTurnSpy.mockReturnValue(Effect.succeed({ sequence: 1 }));

  // The click keeps its default action, which would pick the answer whose label holds the link.
  const opened: string[] = [];
  const recordOpenedLink = (event: MouseEvent) => {
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[target=_blank]");
    if (link === null || event.defaultPrevented) return;
    opened.push(link.href);
    link.removeAttribute("target");
    link.setAttribute("href", "#");
  };
  window.addEventListener("click", recordOpenedLink);
  using cleanup = new DisposableStack();
  cleanup.defer(() => window.removeEventListener("click", recordOpenedLink));

  await using screen = await render(
    <RegistryContext value={fixture.registry}>
      <div className="flex h-[560px] w-[340px] p-2">
        <FloatingBotWorkSidebar
          open
          target={fixture.botRef}
          layoutMode="wide"
          onCloseSidebar={vi.fn()}
          onOpenMain={vi.fn()}
          onCloseBot={vi.fn()}
          onJumpToMessage={vi.fn()}
          onFocusComposer={vi.fn()}
          onError={vi.fn()}
        />
      </div>
    </RegistryContext>,
  );
  await userEvent.click(screen.getByRole("tab", { name: /Questions · 1/ }));
  const publishedRadio = screen.getByRole("radio", { name: /index\.html/ });
  const draftRadio = screen.getByRole("radio", { name: /초안/ });
  await expect.element(draftRadio).toBeVisible();

  const hrefs = () =>
    [...screen.container.querySelectorAll("a[href]")].map((link) => link.getAttribute("href"));
  expect(hrefs()).toEqual([
    "https://github.com/example/repo/pull/12",
    "https://example.com/compare",
    "https://example.com/a",
    "https://example.com/c",
    "https://example.com/a/index.html",
    "https://example.com/draft",
  ]);

  const expectNothingPicked = async () => {
    await expect.element(publishedRadio).not.toBeChecked();
    await expect.element(draftRadio).not.toBeChecked();
  };
  const publishedLink = screen.getByRole("link", { name: /index\.html/ });
  await userEvent.click(publishedLink);
  expect(opened).toEqual(["https://example.com/a/index.html"]);
  await expectNothingPicked();

  screen.getByRole("link", { name: "초안" }).element().focus();
  await userEvent.keyboard("{Enter}");
  expect(opened).toEqual(["https://example.com/a/index.html", "https://example.com/draft"]);
  await expectNothingPicked();
  expect(fixture.startTurnSpy).not.toHaveBeenCalled();

  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(publishedLink).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(publishedLink).toHaveFocus();
  await expectNothingPicked();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(publishedRadio).toHaveFocus();
  await expectNothingPicked();

  await userEvent.click(screen.getByText(/사용$/));
  const question = screen.getByRole("button", { name: /^#1/ });
  await userEvent.click(question);
  const answer = screen.getByText("Answer: 초안 사용");
  await expect.element(answer).toBeVisible();
  await userEvent.click(answer.getByRole("link", { name: "초안" }));
  expect(opened.slice(2)).toEqual(["https://example.com/draft"]);
  await expect.element(question).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(question);
  await expect.element(draftRadio).toBeChecked();
  await userEvent.click(publishedLink);
  await expect.element(draftRadio).toBeChecked();

  await userEvent.click(screen.getByRole("button", { name: "Send 1 answer" }));
  await expect.element(screen.getByText(/^Sent “초안 사용”/)).toBeVisible();
  expect(fixture.startTurnSpy).toHaveBeenCalledTimes(1);
  expect(fixture.startTurnSpy.mock.calls[0]![1].input.message.text).toContain(
    `- ${text} → ${draft}\n`,
  );
  await userEvent.click(question);
  await expect.poll(hrefs).toContain("https://example.com/draft");
});

it("lets the user pick one of a closed to-do's messages from the keyboard, goes straight to an only one, and turns off without one", async () => {
  using fixture = createSeededRegistry();
  const added: BotTodoMessage = {
    sourceId: "msg-u-1",
    kinds: ["added", "assigned"],
    at: "2020-01-01T09:05:00.000Z",
    excerpt: "Check the floating sidebar tasks",
  };
  const closed: BotTodoMessage = {
    sourceId: "msg-a-1",
    kinds: ["closed"],
    at: "2020-01-02T09:05:00.000Z",
    excerpt: "",
  };
  const messagesOf: Readonly<Record<string, BotTodoMessages>> = {
    "todo-closed-1": [added, closed],
    "todo-open-1": [added],
  };
  fixture.findTodoMessagesSpy.mockImplementation(
    (_registry, { input }) => Effect.succeed(messagesOf[input.todoId] ?? []) as never,
  );
  const onJumpToMessage = vi.fn();
  const onError = vi.fn();
  await using screen = await render(
    <RegistryContext value={fixture.registry}>
      <div className="flex h-[560px] w-[340px] p-2">
        <FloatingBotWorkSidebar
          open
          target={fixture.botRef}
          layoutMode="wide"
          onCloseSidebar={vi.fn()}
          onOpenMain={vi.fn()}
          onCloseBot={vi.fn()}
          onJumpToMessage={onJumpToMessage}
          onFocusComposer={vi.fn()}
          onError={onError}
        />
      </div>
    </RegistryContext>,
    { router: "/" },
  );
  await userEvent.click(screen.getByRole("tab", { name: /To-dos/ }));
  await userEvent.click(screen.getByRole("button", { name: /^Closed to-dos/ }));
  const goToMessage = screen.getByRole("button", { name: "Go to related message" });

  const closedRow = screen.getByRole("button", { name: /^Audit mobile BotWorkPanel tabs/ });
  await userEvent.click(closedRow);
  goToMessage.element().focus();
  await userEvent.keyboard("{Enter}");
  const list = page.getByRole("menu", { name: "Related messages" });
  await expect
    .element(
      list.getByRole("menuitem", {
        name: /^Added · Handed over, .*2020.*:05.*, Check the floating sidebar tasks$/,
      }),
    )
    .toHaveFocus();
  expect(onJumpToMessage).not.toHaveBeenCalled();
  await userEvent.keyboard("{ArrowDown}");
  await expect
    .element(list.getByRole("menuitem", { name: /^Closed, .*2020.*:05[^,]*$/ }))
    .toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => onJumpToMessage.mock.calls).toEqual([["item-assistant-1"]]);
  await userEvent.click(closedRow);

  const openRow = screen.getByRole("button", { name: /^Verify Windows glass fallback/ });
  await userEvent.click(openRow);
  await userEvent.click(goToMessage);
  await expect.poll(() => onJumpToMessage.mock.calls).toEqual([["item-assistant-1"], ["msg-u-1"]]);
  expect(list.query()).toBeNull();
  await userEvent.click(openRow);

  expect(onError).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: /^Unify bot token rollup helpers/ }));
  await userEvent.click(goToMessage);
  await expect.element(goToMessage).toHaveAttribute("aria-disabled", "true");
  expect(onError.mock.calls).toEqual([["No message about this to-do was found"]]);
  expect(onJumpToMessage).toHaveBeenCalledTimes(2);
});

it("takes a question off the list after asking, without a message, and brings it back when that fails", async () => {
  using fixture = createSeededRegistry();
  fixture.startTurnSpy.mockReturnValue(Effect.succeed({ sequence: 1 }));
  fixture.ignoreQuestionSpy.mockReturnValueOnce(
    Effect.fail(new BotIgnoreQuestionError({ reason: "running_machine_unreachable" })) as never,
  );
  await using screen = await render(
    <RegistryContext value={fixture.registry}>
      <div className="flex h-[560px] w-[340px] p-2">
        <FloatingBotWorkSidebar
          open
          target={fixture.botRef}
          layoutMode="wide"
          onCloseSidebar={vi.fn()}
          onOpenMain={vi.fn()}
          onCloseBot={vi.fn()}
          onJumpToMessage={vi.fn()}
          onFocusComposer={vi.fn()}
          onError={vi.fn()}
        />
      </div>
      <ConfirmDialogHost />
    </RegistryContext>,
  );
  const badged = screen.getByRole("tab", { name: /Questions · 1/ });
  await userEvent.click(badged);
  const picked = screen.getByRole("radio", { name: /720px/ });
  const typed = screen.getByRole("textbox", { name: "Your own answer" });
  const question = screen.getByRole("button", { name: /^#1/ });
  await userEvent.click(picked);
  await userEvent.fill(typed, "680px");

  const dialog = page.getByRole("alertdialog", { name: "Ignore question #1?" });
  const pressIgnore = async (answer: "Cancel" | "Confirm") => {
    const ignore = screen
      .getByRole("button", { name: "Ignore", exact: true })
      .element() as HTMLElement;
    await userEvent.click(ignore);
    ignore.click();
    expect(fixture.startTurnSpy).not.toHaveBeenCalled();
    await expect.element(dialog.getByText(/the bot gets no message/)).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: answer }));
    await expect.element(dialog).not.toBeInTheDocument();
  };

  await pressIgnore("Cancel");
  await expect.element(typed).toHaveValue("680px");
  expect(fixture.ignoreQuestionSpy).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Answer later" }));
  await userEvent.click(question);
  await pressIgnore("Confirm");
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "Could not ignore the question. The machine that runs the bot did not answer. Check that it is on and up to date, and that both machines are linked to each other.",
    );
  await expect.element(badged).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Put back" }));
  await expect.element(typed).toHaveValue("680px");
  await userEvent.clear(typed);
  await expect.element(picked).toBeChecked();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();

  await pressIgnore("Confirm");
  await expect.element(screen.getByText("The bot has no questions for you.")).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "Questions", exact: true })).toBeVisible();
  const request = { environmentId: ENVIRONMENT_ID, input: { questionId: 1 } };
  expect(fixture.ignoreQuestionSpy.mock.calls.map(([, args]) => args)).toEqual([request, request]);
  expect(fixture.startTurnSpy).not.toHaveBeenCalled();
  expect(fixture.editQueuedRunSpy).not.toHaveBeenCalled();
});

it("keeps an answered question open until it is sent, and hands no stray press to what slides under a fold", async () => {
  const questions = ["Which day?", "Which hour?", "Which room?"].map((text, index) => ({
    ...SAMPLE_QUESTIONS[0]!,
    id: index + 1,
    text,
    reason: null,
    options: ["first", "second", "third"].map((option) => `${option} of ${index + 1}`),
    recommended: null,
  }));
  using fixture = createSeededRegistry(questions);
  fixture.startTurnSpy.mockReturnValue(Effect.succeed({ sequence: 1 }));
  await using screen = await render(
    <RegistryContext value={fixture.registry}>
      <style>{"* { transition: none !important }"}</style>
      <div className="flex h-[720px] w-[340px] p-2">
        <FloatingBotWorkSidebar
          open
          target={fixture.botRef}
          layoutMode="wide"
          onCloseSidebar={vi.fn()}
          onOpenMain={vi.fn()}
          onCloseBot={vi.fn()}
          onJumpToMessage={vi.fn()}
          onFocusComposer={vi.fn()}
          onError={vi.fn()}
        />
      </div>
    </RegistryContext>,
  );
  await userEvent.click(screen.getByRole("tab", { name: /Questions · 3/ }));
  const question = (id: number) => screen.getByRole("button", { name: new RegExp(`^#${id}`) });
  const option = (name: string) => screen.getByRole("radio", { name });
  const ownAnswer = (id: number) =>
    screen
      .getByRole("listitem")
      .filter({ hasText: `#${id}` })
      .getByRole("textbox");
  const expectFolded = async (id: number, outcome: string) => {
    await expect.element(question(id)).toHaveAttribute("aria-expanded", "false");
    await expect.element(question(id)).toHaveAccessibleDescription(outcome);
  };

  const third = option("third of 1");
  const pressedAt = third.element().getBoundingClientRect();
  await userEvent.dblClick(third);
  await expect.element(third).toBeChecked();
  await expect.element(question(1)).toHaveAttribute("aria-expanded", "true");
  expect(third.element().getBoundingClientRect()).toEqual(pressedAt);
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(option("second of 1")).toBeChecked();
  await userEvent.click(option("first of 1"));

  await userEvent.type(ownAnswer(2), "at noon{Enter}");
  await userEvent.click(screen.getByText("Waiting for your answer"));
  await expect.element(ownAnswer(2)).toHaveValue("at noon");
  await expect.element(question(2)).toHaveAttribute("aria-expanded", "true");
  await expect.element(option("first of 1")).toBeChecked();
  expect(question(3).query()).toBeNull();

  await userEvent.click(screen.getByText(/Which day\?/));
  await expectFolded(1, "Answer: first of 1");
  await expect.element(ownAnswer(2)).toBeVisible();
  await userEvent.click(question(1));
  await expect.element(option("first of 1")).toBeChecked();

  const later = screen
    .getByRole("listitem")
    .filter({ hasText: "#2" })
    .getByRole("button", { name: "Answer later" });
  await userEvent.dblClick(later);
  await expectFolded(2, "Left out of the next send");
  await expect.element(question(2)).toHaveFocus();
  expect(question(3).query()).toBeNull();
  await userEvent.click(question(2));
  await userEvent.click(screen.getByRole("button", { name: "Put back" }));
  await expect.element(ownAnswer(2)).toHaveValue("at noon");

  fixture.startTurnSpy.mockReturnValueOnce(Effect.fail("offline") as never);
  const send = screen.getByRole("button", { name: "Send 2 answers" });
  await userEvent.click(send);
  await expect.element(screen.getByText("offline")).toBeVisible();
  await expect.element(option("first of 1")).toBeChecked();
  await expect.element(ownAnswer(2)).toHaveValue("at noon");

  send.element().focus();
  await userEvent.keyboard("{Enter}");
  await expectFolded(1, "Sent “first of 1”, waiting for the bot to record it");
  await expectFolded(2, "Sent “at noon”, waiting for the bot to record it");
  await expect.element(option("first of 3")).toBeVisible();
  const text = formatBotQuestionAnswers([
    { question: questions[0]!, answer: "first of 1" },
    { question: questions[1]!, answer: "at noon" },
  ]);
  expect(fixture.startTurnSpy.mock.calls.map(([, { input }]) => input.message.text)).toEqual([
    text,
    text,
  ]);
});

it("closes the whole review section with a way back, and sends it when the page goes away, in main BotWorkSidebar", async () => {
  using fixture = createSeededRegistry();
  await page.viewport(1280, 720);

  await using screen = await render(
    <RegistryContext value={fixture.registry}>
      <div className="flex h-[560px] w-[420px]">
        <BotWorkSidebar target={{ environmentId: ENVIRONMENT_ID, threadId: BOT_THREAD_ID }} />
      </div>
    </RegistryContext>,
    { router: "/" },
  );

  await userEvent.click(screen.getByRole("button", { name: /To-dos/ }));
  await expect.element(screen.getByText("PR #137 cleanup items")).toBeVisible();
  expect(screen.getByRole("button", { name: "Don't send" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: /^Send \d+$/ }).query()).toBeNull();

  // Right-clicking the reviewGroup offers "Mention this" and populates the bot composer draft.
  screen
    .getByRole("button", { name: "PR #137 cleanup items", exact: true })
    .element()
    .dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 120 }),
    );
  await expect.element(page.getByRole("menuitem", { name: "Mention this" })).toBeVisible();
  await userEvent.click(page.getByRole("menuitem", { name: "Mention this" }));
  expect(useComposerDraftStore.getState().getComposerDraft(fixture.botRef)?.prompt ?? "").toBe(
    "[PR #137 cleanup items](t3-context://v1/todo/todo_todo-review-group) ",
  );
  expect(fixture.startTurnSpy).not.toHaveBeenCalled();

  // From the keyboard, the button that brings everything back takes the focus of the one pressed.
  const closeAll = screen.getByRole("button", { name: "Close all 2", exact: true });
  closeAll.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("Closed 2")).toBeVisible();
  expect(screen.getByText("PR #137 cleanup items").query()).toBeNull();
  await expect.element(screen.getByRole("button", { name: "Undo" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("PR #137 cleanup items")).toBeVisible();

  // The round check of a group closes the to-do under it, without counting the group.
  const groupCheck = screen.getByRole("button", { name: "Close Overflow subgroup" });
  await userEvent.click(groupCheck);
  await expect.element(screen.getByText("Closed 1")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  await expect.element(groupCheck).toBeVisible();
  expect(fixture.closeBotTodosSpy).not.toHaveBeenCalled();

  // A page that goes away sends what it still holds.
  await userEvent.click(closeAll);
  await expect.element(screen.getByText("Closed 2")).toBeVisible();
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  await expect.poll(() => screen.getByText("Waiting for review").query()).toBeNull();
  expect(fixture.closeBotTodosSpy.mock.calls.map(([, args]) => args)).toEqual([
    {
      environmentId: ENVIRONMENT_ID,
      input: { todoIds: ["todo-review-2", "todo-review-1"] },
    },
  ]);
  expect(fixture.startTurnSpy).not.toHaveBeenCalled();
  expect(fixture.editQueuedRunSpy).not.toHaveBeenCalled();
});

function swipeLeft(target: Element, distance: number) {
  for (const deltaX of [distance / 2, distance / 2, 0]) {
    target.dispatchEvent(new WheelEvent("wheel", { deltaX, bubbles: true, composed: true }));
  }
}

it.each([
  ["the bot pane's sidebar", false],
  ["the floating bot's sidebar", true],
] as const)(
  "closes a review to-do with a two-finger left swipe in %s, returns it when short, and says why it failed",
  async (_name, floating) => {
    using fixture = createSeededRegistry();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const toastSpy = vi.spyOn(toastManager, "add");
    await page.viewport(1280, 720);
    const target = { environmentId: ENVIRONMENT_ID, threadId: BOT_THREAD_ID };
    await using screen = await render(
      <RegistryContext value={fixture.registry}>
        <div className="flex h-[560px] w-[420px]">
          {floating ? (
            <FloatingBotWorkSidebar
              open
              target={target}
              layoutMode="wide"
              onCloseSidebar={vi.fn()}
              onOpenMain={vi.fn()}
              onCloseBot={vi.fn()}
              onJumpToMessage={vi.fn()}
              onFocusComposer={vi.fn()}
              onError={vi.fn()}
            />
          ) : (
            <BotWorkSidebar target={target} />
          )}
        </div>
      </RegistryContext>,
      { router: "/" },
    );
    await userEvent.click(screen.getByRole(floating ? "tab" : "button", { name: /To-dos/ }));
    const leaf = screen.getByRole("button", { name: /^Unify bot token rollup helpers/ });
    await expect.element(leaf).toBeVisible();

    swipeLeft(leaf.element(), 60);
    await expect.poll(() => document.querySelector("[data-swiping]")).toBeNull();
    expect(fixture.closeBotTodosSpy).not.toHaveBeenCalled();

    fixture.closeBotTodosSpy.mockImplementationOnce(
      () => Effect.fail(new BotCloseTodosError({ reason: "write_failed" })) as never,
    );
    swipeLeft(leaf.element(), 400);
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not close the to-do. Could not save the to-do list.");
    await expect.element(leaf).toBeVisible();

    // The group's row takes every to-do under it along.
    const group = screen.getByRole("button", { name: "PR #137 cleanup items", exact: true });
    swipeLeft(group.element(), 400);
    await expect.poll(() => screen.getByText("Waiting for review").query()).toBeNull();
    expect(fixture.closeBotTodosSpy.mock.calls.map(([, args]) => args.input.todoIds)).toEqual([
      ["todo-review-2"],
      ["todo-review-2", "todo-review-1"],
    ]);
    expect(toastSpy).not.toHaveBeenCalled();
    expect(fixture.startTurnSpy).not.toHaveBeenCalled();
    expect(fixture.editQueuedRunSpy).not.toHaveBeenCalled();
  },
);

it("asks the bot to regroup the to-dos, and shows both sidebars the request until its run ended", async () => {
  using fixture = createSeededRegistry();
  const { registry, botShellAtom, threadStateAtom, threadStateOf, startTurnSpy } = fixture;
  startTurnSpy
    .mockReturnValueOnce(
      Effect.fail(
        new OrchestrationV2DispatchCommandError({
          commandId: CommandId.make("regroup"),
          commandType: "message.dispatch",
          message: "The bot's machine is asleep.",
        }),
      ) as never,
    )
    .mockReturnValue(Effect.succeed({ sequence: 5 }));
  await page.viewport(1280, 720);
  await using screen = await render(
    <RegistryContext value={registry}>
      <div className="flex h-[560px]">
        <div data-testid="pane" className="flex w-[420px]">
          <BotWorkSidebar target={fixture.botRef} />
        </div>
        <div data-testid="floating" className="flex w-[340px]">
          <FloatingBotWorkSidebar
            open
            target={fixture.botRef}
            layoutMode="wide"
            onCloseSidebar={vi.fn()}
            onOpenMain={vi.fn()}
            onCloseBot={vi.fn()}
            onJumpToMessage={vi.fn()}
            onFocusComposer={vi.fn()}
            onError={vi.fn()}
          />
        </div>
      </div>
    </RegistryContext>,
    { router: "/" },
  );
  const pane = screen.getByTestId("pane");
  const floating = screen.getByTestId("floating");
  await userEvent.click(pane.getByRole("button", { name: /To-dos/ }));
  await userEvent.click(floating.getByRole("tab", { name: /To-dos/ }));
  const idle = { name: "Regroup by service" };
  const busy = { name: "Regrouping…" };
  await expect.element(floating.getByRole("button", idle)).toBeEnabled();

  await userEvent.click(pane.getByRole("button", idle));
  await expect.element(pane.getByRole("alert")).toHaveTextContent("The bot's machine is asleep.");
  startTurnSpy.mockClear();

  await userEvent.click(pane.getByRole("button", idle));
  await expect.element(pane.getByRole("button", busy)).toHaveAttribute("aria-disabled", "true");
  await expect.element(pane.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(floating.getByRole("button", busy)).toHaveAttribute("aria-disabled", "true");

  // The bot took the request into a running turn, and regroups the list before that turn ends.
  const showRequest = (sequence: number, status: OrchestrationV2RunStatus) => {
    const { runs } = Option.getOrThrow(threadStateOf(1).data);
    const message: OrchestrationV2ConversationMessage = {
      createdBy: "user",
      creationSource: "web",
      id: startTurnSpy.mock.calls[0]![1].input.message.messageId,
      threadId: BOT_THREAD_ID,
      runId: RUN_ID,
      nodeId: null,
      role: "user",
      text: startTurnSpy.mock.calls[0]![1].input.message.text,
      attachments: [],
      streaming: false,
      createdAt: AT,
      updatedAt: AT,
    };
    registry.set(
      threadStateAtom,
      threadStateOf(sequence, { runs: [{ ...runs[0]!, status }], messages: [message] }),
    );
  };
  showRequest(5, "running");
  fixture.todoFile.contents = JSON.stringify([
    { id: "group-t3", parentId: null, title: "T3 Code", text: "", status: "open", dueAt: null },
  ]);
  registry.set(botShellAtom, { ...registry.get(botShellAtom)!, itemCount: 3 });
  for (const sidebar of [pane, floating]) {
    await expect.element(sidebar.getByText("T3 Code", { exact: true })).toBeVisible();
    await expect.element(sidebar.getByRole("button", busy)).toBeVisible();
  }
  expect(startTurnSpy.mock.calls.map(([, { input }]) => input.message.text)).toEqual([
    "[t3-todo-regroup v1]\n할 일을 서비스별로 다시 묶어 줘",
  ]);

  showRequest(6, "completed");
  for (const sidebar of [pane, floating])
    await expect.element(sidebar.getByRole("button", idle)).not.toHaveAttribute("aria-disabled");
});

it("renders chat + work sidebar side by side when wide and as a toggled overlay when narrow", async () => {
  using fixture = createSeededRegistry();
  useFloatingBotStore.setState({
    open: true,
    mounted: true,
    expanded: false,
    workOpen: false,
    workAutoWidened: false,
    workAutoHeightened: false,
  });

  await page.viewport(960, 720);
  await using _screen = await render(
    <RegistryContext value={fixture.registry}>
      <FloatingBotHost />
    </RegistryContext>,
    { router: "/" },
  );

  // Badge on work toggle shows waitingQuestions (1) + reviewTodos (2) = 3
  const workToggle = page.getByRole("button", { name: /Show work panel/ });
  await expect.element(workToggle).toBeVisible();
  expect(document.querySelector('[data-slot="floating-bot-work-badge"]')?.textContent).toBe("3");

  // Clicking opens the sidebar in wide side-by-side mode on a 960px viewport. It is never laid out
  // for the width the panel had before, and the chat keeps its width, so no message wraps again.
  const chatColumn = document.querySelector<HTMLElement>('[data-slot="floating-bot-chat-column"]')!;
  const chatWidth = chatColumn.offsetWidth;
  const layouts: Array<string | undefined> = [];
  const panel = chatColumn.parentElement!;
  const recordLayouts = new MutationObserver(() => layouts.push(panel.dataset.workLayout));
  recordLayouts.observe(panel, { attributeFilter: ["data-work-layout"] });
  await userEvent.click(workToggle);
  await expect
    .element(page.getByRole("complementary", { name: "Agents, questions, and to-dos" }))
    .toBeVisible();
  expect(
    document
      .querySelector('[data-slot="floating-bot-work-sidebar"]')
      ?.getAttribute("data-layout-mode"),
  ).toBe("wide");
  recordLayouts.disconnect();
  expect(layouts).toEqual(["wide"]);
  expect(chatColumn.offsetWidth).toBe(chatWidth);
  expect(chatColumn.hasAttribute("data-floating-glass-suppressed")).toBe(false);

  // Shrinking the viewport below 640px switches live to narrow toggled overlay and suppresses hidden chat glass
  await page.viewport(420, 720);
  await expect
    .poll(() =>
      document
        .querySelector('[data-slot="floating-bot-work-sidebar"]')
        ?.getAttribute("data-layout-mode"),
    )
    .toBe("narrow");
  expect(
    document
      .querySelector('[data-slot="floating-bot-chat-column"]')
      ?.hasAttribute("data-floating-glass-suppressed"),
  ).toBe(true);

  // Closed, the sidebar is kept as it was built, out of reach, and opens again as the same one.
  const builtSidebar = document.querySelector('[data-slot="floating-bot-work-sidebar"]');
  const sidebar = page.getByRole("complementary", { name: "Agents, questions, and to-dos" });
  setFloatingBotWorkOpen(false);
  await expect.element(sidebar).not.toBeInTheDocument();
  setFloatingBotWorkOpen(true);
  await expect.element(sidebar).toBeVisible();
  expect(sidebar.element()).toBe(builtSidebar);

  // The page cannot widen the panel past itself, so the sidebar opens over the chat at once.
  setFloatingBotWorkOpen(false);
  await expect.element(sidebar).not.toBeInTheDocument();
  layouts.length = 0;
  recordLayouts.observe(panel, { attributeFilter: ["data-work-layout"] });
  setFloatingBotWorkOpen(true);
  await expect.element(sidebar).toBeVisible();
  recordLayouts.disconnect();
  expect(useFloatingBotStore.getState().resizingToWidth).toBeNull();
  expect(panel.dataset.workLayout).toBe("narrow");
});

it("saves only a dragged width when the panel collapses to its composer beside an open sidebar", async () => {
  const before = useFloatingBotStore.getState();
  await using stack = new AsyncDisposableStack();
  stack.defer(() => {
    useFloatingBotStore.setState(before);
    window.localStorage.removeItem("t3code:floating-bot-size:v1");
  });
  const widened = { width: 721, height: 480 };
  stack.use(
    stubGlobal("desktopBridge", { getFloatingBotContentSize: () => Promise.resolve(widened) }),
  );
  useFloatingBotStore.setState({
    size: { width: 380, height: 336 },
    composerOnly: true,
    workOpen: true,
    workAutoWidened: true,
    workAutoHeightened: true,
  });

  await commitFloatingBotResize(Promise.resolve(widened));
  expect(useFloatingBotStore.getState()).toMatchObject({
    size: { width: 380, height: 336 },
    workAutoWidened: true,
  });

  await commitFloatingBotResize(Promise.resolve({ width: 700, height: 480 }));
  expect(useFloatingBotStore.getState()).toMatchObject({
    size: { width: 721, height: 336 },
    workAutoWidened: false,
  });
});
