import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { botSendFailureAtom } from "@t3tools/client-runtime/state/bot";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  messageReplyOpening,
  responseContextRecord,
  splitMessageReply,
} from "@t3tools/client-runtime/message-reply";
import type {
  EnvironmentThreadShell,
  EnvironmentThreadStructure,
  ThreadStructure,
} from "@t3tools/client-runtime/state/models";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EMPTY_THREAD_HISTORY_META,
  type ThreadHistoryMeta,
} from "@t3tools/client-runtime/state/threads";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { useContext, useRef } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { jumpToBotMessage, useBotMessageJumpStore } from "~/botMessageJump";
import { useComposerDraftStore } from "~/composerDraftStore";
import {
  destroyFloatingBotSurface,
  ensureFloatingBotSurface,
  useFloatingBotStore,
  type FloatingBotSurface,
} from "~/floatingBotStore";
import {
  FLOATING_BOT_INACTIVE_HISTORY_OPACITY,
  NO_FLOATING_BOT_FEED_FADE,
} from "~/lib/floatingBotSpring";
import { isMacPlatform } from "~/lib/utils";
import {
  botMachinesAtom,
  botTargetAtom,
  botWorkspaceRootAtom,
  floatingBotOutbox,
} from "~/state/bot";
import { botSync } from "~/state/botSync";
import { useQuietThreadShell } from "~/state/entities";
import { environmentPresentations } from "~/state/presentation";
import {
  primaryServerKeybindingsAtom,
  providersByEnvironmentIgnoringCheckedAtAtom,
  serverEnvironment,
} from "~/state/server";
import { environmentSession } from "~/state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  startComposerTurn,
  threadEnvironment,
} from "~/state/threads";
import type { ChatMessage } from "~/types";
import { render, stubGlobal } from "../../../test/render";
import { BotCleanFeed } from "../chat/BotCleanFeed";
import { HiddenThreadContext } from "../chat/backgroundThread";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import { FloatingBotHost } from "../FloatingBotHost";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { FloatingBotComposer } from "./FloatingBotComposer";
import { FloatingBotFeed } from "./FloatingBotFeed";
import { FloatingBotQueuedMessages } from "./FloatingBotQueuedMessages";
import { AuthStandardClientScopes, type AuthSessionState } from "@t3tools/contracts/auth";
import {
  botThreadId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

const ENVIRONMENT_ID = EnvironmentId.make("env-floating-bot-test");
const PROJECT_ID = ProjectId.make("project-floating-bot-test");
const BOT_THREAD_ID = botThreadId(ENVIRONMENT_ID);
const BOT_THREAD_REF = scopeThreadRef(ENVIRONMENT_ID, BOT_THREAD_ID);
const CLAUDE_INSTANCE = ProviderInstanceId.make("claudeAgent");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const MODEL_SELECTION = { instanceId: CLAUDE_INSTANCE, model: "claude-opus-4-6" } as const;
const AT = DateTime.makeUnsafe("2026-12-20T07:00:00.000Z");
const ACTIVE_RUN_ID = RunId.make("bot-run-active");
const INITIAL_USER_MESSAGE_ID = MessageId.make("bot-user-initial");

const STEERABLE_CAPABILITIES: OrchestrationV2ProviderCapabilities = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: true,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: true,
    canRollbackThread: false,
    canForkThread: false,
    canForkFromTurn: false,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: true,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsNativeResume: true,
    supportsActiveSteering: true,
    supportsSteeringByInterruptRestart: true,
    supportsQueuedMessages: true,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: true,
    streamsToolOutput: true,
    streamsPlanText: true,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: true,
    supportsDynamicToolCallbacks: true,
  },
  approvals: {
    supportsCommandApproval: true,
    supportsFileReadApproval: true,
    supportsFileChangeApproval: true,
    supportsApplyPatchApproval: true,
    approvalsHaveNativeRequestIds: true,
    approvalCallbacksAreLiveOnly: false,
    approvalsCanOriginateFromSubagents: true,
  },
  planning: {
    emitsPlanUpdated: true,
    emitsTodoList: true,
    emitsProposedPlan: false,
    supportsStructuredQuestions: true,
    planDeltasHaveItemIds: true,
  },
  subagents: {
    supportsSubagents: true,
    exposesSubagentThreadIds: true,
    emitsSubagentLifecycle: true,
    canWaitForSubagents: true,
    canCloseSubagents: true,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: true,
    acceptsDeveloperContext: true,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: true,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: null,
  },
  checkpointing: {
    appCanCheckpointFilesystem: true,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: false,
    providerRollbackReturnsSnapshot: false,
    providerCanReadConversationSnapshot: false,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "strong",
    nativeItemIds: "strong",
    nativeRequestIds: "strong",
  },
  runtimePolicy: { enforcement: "native" },
};

function makeRawBotShell(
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
    activeProviderThreadId: ProviderThreadId.make("bot-provider-thread"),
    lineage: {
      rootThreadId: BOT_THREAD_ID,
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: ACTIVE_RUN_ID,
    activeRunId: ACTIVE_RUN_ID,
    status: "running",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: AT,
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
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

function makeBotShell(overrides: Partial<OrchestrationV2ThreadShell> = {}): EnvironmentThreadShell {
  return presentThreadShell(ENVIRONMENT_ID, makeRawBotShell(overrides));
}

function makeBotProjection(options: {
  readonly rawShell?: OrchestrationV2ThreadShell;
  readonly runStatus?: ThreadStructure["runs"][number]["status"];
  readonly initialText?: string;
  readonly stopRequested?: boolean;
}): EnvironmentThreadStructure {
  const rawShell = options.rawShell ?? makeRawBotShell();
  const runStatus = options.runStatus ?? "running";
  const initialText = options.initialText ?? "check deployment status";
  const sessionId = ProviderSessionId.make("bot-session-1");
  const providerThreadId = ProviderThreadId.make("bot-provider-thread");
  const initialUserItem: ThreadStructure["turnItems"][number] = {
    id: TurnItemId.make("bot-item-user-1"),
    threadId: BOT_THREAD_ID,
    runId: ACTIVE_RUN_ID,
    nodeId: null,
    providerThreadId,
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
    messageId: INITIAL_USER_MESSAGE_ID,
    text: initialText,
    attachments: [],
    inputIntent: "turn_start",
    createdBy: "user",
    creationSource: "web",
  };
  const stopItem: ThreadStructure["turnItems"][number] | null = options.stopRequested
    ? {
        id: TurnItemId.make("bot-item-stop-1"),
        threadId: BOT_THREAD_ID,
        runId: ACTIVE_RUN_ID,
        nodeId: null,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 2,
        status: "running",
        title: null,
        startedAt: AT,
        completedAt: null,
        updatedAt: AT,
        type: "run_interrupt_request",
        message: "Stopped by user",
      }
    : null;
  const turnItems = stopItem === null ? [initialUserItem] : [initialUserItem, stopItem];
  return {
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
        activeProviderThreadId: providerThreadId,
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
          id: ACTIVE_RUN_ID,
          threadId: BOT_THREAD_ID,
          ordinal: 1,
          providerInstanceId: CLAUDE_INSTANCE,
          modelSelection: MODEL_SELECTION,
          providerThreadId,
          userMessageId: INITIAL_USER_MESSAGE_ID,
          rootNodeId: null,
          activeAttemptId: null,
          status: runStatus,
          requestedAt: AT,
          startedAt: runStatus === "preparing" ? null : AT,
          completedAt: runStatus === "completed" ? AT : null,
          checkpointId: null,
          contextHandoffId: null,
        },
      ],
      attempts: [],
      nodes: [],
      subagents: [],
      providerSessions: [
        {
          id: sessionId,
          driver: CLAUDE_DRIVER,
          providerInstanceId: CLAUDE_INSTANCE,
          cwd: "/bot",
          model: MODEL_SELECTION.model,
          status: "running",
          capabilities: STEERABLE_CAPABILITIES,
          lastError: null,
          createdAt: AT,
          updatedAt: AT,
        },
      ],
      providerThreads: [
        {
          id: providerThreadId,
          driver: CLAUDE_DRIVER,
          providerInstanceId: CLAUDE_INSTANCE,
          providerSessionId: sessionId,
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
          contextUsage: null,
          nativeMetadata: null,
          goal: null,
          createdAt: AT,
          updatedAt: AT,
        },
      ],
      providerTurns: [],
      runtimeRequests: [],
      messages: [
        {
          id: INITIAL_USER_MESSAGE_ID,
          threadId: BOT_THREAD_ID,
          runId: ACTIVE_RUN_ID,
          nodeId: null,
          role: "user",
          text: initialText,
          attachments: [],
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: AT,
          updatedAt: AT,
        },
      ],
      plans: [],
      turnItems,
      checkpointScopes: [],
      checkpoints: [],
      contextHandoffs: [],
      contextTransfers: [],
      visibleTurnItems: turnItems.map((item, position) => ({
        position,
        visibility: "local",
        sourceThreadId: BOT_THREAD_ID,
        sourceItemId: item.id,
        item,
      })),
    },
  };
}

const AUTHENTICATED_SESSION = AsyncResult.success({
  authenticated: true as const,
  auth: {
    policy: "loopback-browser" as const,
    bootstrapMethods: ["one-time-token" as const],
    sessionMethods: ["browser-session-cookie" as const],
    sessionCookieName: "t3_session",
  },
  scopes: AuthStandardClientScopes,
});

const AUTHENTICATED_SESSION_ATOM =
  Atom.make<AsyncResult.AsyncResult<AuthSessionState, unknown>>(AUTHENTICATED_SESSION);
const NULL_CONFIG_ATOM =
  Atom.make<
    ReturnType<typeof serverEnvironment.configValueAtom> extends Atom.Atom<infer A> ? A : never
  >(null);
const NULL_SETTINGS_ATOM =
  Atom.make<
    ReturnType<typeof serverEnvironment.settingsValueAtom> extends Atom.Atom<infer A> ? A : never
  >(null);

function createComposerRegistry() {
  const registry = AtomRegistry.make({
    initialValues: [Atom.initialValue(providersByEnvironmentIgnoringCheckedAtAtom, new Map())],
  });
  registry.mount(providersByEnvironmentIgnoringCheckedAtAtom);
  return registry;
}

function FloatingBotComposerHarness({
  threadRef,
  onError,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onError: (message: string) => void;
}) {
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const shell = useQuietThreadShell(threadRef);
  const status = shell === null ? null : resolveThreadListStatus(shell);

  return (
    <FloatingBotComposer
      threadRef={threadRef}
      status={status}
      editorRef={editorRef}
      draggable={false}
      dragHandlers={{}}
      menu={null}
      closeButton={null}
      onExpandImage={() => {}}
      onOpenFile={() => {}}
      onError={onError}
      onGeometryChange={() => {}}
    />
  );
}

type CapturedTurnInput = Parameters<typeof startComposerTurn.run>[1]["input"];

async function mountComposerTest(options: {
  readonly shell: EnvironmentThreadShell;
  readonly projection: EnvironmentThreadStructure | null;
  readonly firstReply?: Promise<void>;
  readonly providers?: ReadonlyArray<ServerProvider>;
}) {
  useComposerDraftStore.getState().clearComposerContent(BOT_THREAD_REF);
  const stack = new AsyncDisposableStack();
  const captured: CapturedTurnInput[] = [];
  const errors: string[] = [];
  const shellAtom = Atom.make<EnvironmentThreadShell | null>(options.shell);
  const projectionAtom = Atom.make<EnvironmentThreadStructure | null>(options.projection);
  stack.use(vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadShells, "threadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadDetails, "quietThreadAtom").mockReturnValue(projectionAtom));
  stack.use(
    vi
      .spyOn(environmentSession, "sessionStateAtom")
      .mockReturnValue(
        AUTHENTICATED_SESSION_ATOM as ReturnType<typeof environmentSession.sessionStateAtom>,
      ),
  );
  stack.use(vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(NULL_CONFIG_ATOM));
  stack.use(vi.spyOn(serverEnvironment, "settingsValueAtom").mockReturnValue(NULL_SETTINGS_ATOM));
  stack.use(
    vi.spyOn(startComposerTurn, "run").mockImplementation((_registry, target) => {
      captured.push(target.input);
      if (captured.length === 1 && options.firstReply) {
        return Effect.promise(() => options.firstReply!).pipe(Effect.as({ sequence: 1 }));
      }
      return Effect.succeed({ sequence: captured.length });
    }),
  );

  if (options.providers !== undefined) {
    const real = environmentPresentations.providersByEnvironmentAtom;
    environmentPresentations.providersByEnvironmentAtom = Atom.make(
      new Map([[ENVIRONMENT_ID, options.providers]]),
    );
    stack.defer(() => {
      environmentPresentations.providersByEnvironmentAtom = real;
    });
  }

  const registry = createComposerRegistry();
  stack.defer(() => registry.dispose());

  const screen = await render(
    <RegistryContext value={registry}>
      <FloatingBotComposerHarness
        threadRef={BOT_THREAD_REF}
        onError={(message) => errors.push(message)}
      />
    </RegistryContext>,
    // Standalone composer test does not navigate routes.
    { router: false },
  );
  stack.use(screen);

  const editor = page.getByRole("textbox", { name: "Message Bot" });
  await expect.element(editor).toBeVisible();
  await vi.waitFor(() => {
    expect(editor.element().getAttribute("contenteditable")).toBe("true");
  });

  const updateState = (next: {
    readonly shell: EnvironmentThreadShell;
    readonly projection: EnvironmentThreadStructure | null;
  }) => {
    registry.set(shellAtom, next.shell);
    registry.set(projectionAtom, next.projection);
  };

  return {
    editor,
    captured,
    registry,
    errors,
    updateState,
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

it("steers with the message it replies to when the floating bot just opened before thread detail hydrates", async () => {
  await using harness = await mountComposerTest({
    shell: makeBotShell({ status: "starting", activeRunId: ACTIVE_RUN_ID }),
    projection: null,
  });
  const reply = responseContextRecord({
    citation: {
      version: 1,
      ...BOT_THREAD_REF,
      messageId: MessageId.make("message:plan"),
      ...messageReplyOpening("Plan A or plan B?")!,
    },
    itemId: TurnItemId.make("item:plan"),
  });
  useComposerDraftStore.getState().setReplyTo(BOT_THREAD_REF, reply);

  await harness.editor.click();
  await userEvent.type(harness.editor, "switch to plan B{Enter}");

  await vi.waitFor(() => expect(harness.captured).toHaveLength(1));
  expect(harness.errors).toEqual([]);
  expect(harness.captured[0]?.dispatchMode).toBe("steer");
  const { message } = harness.captured[0]!;
  expect(splitMessageReply(message.text, message.context?.records ?? [])).toEqual({
    reply,
    text: "switch to plan B",
  });
  expect(useComposerDraftStore.getState().getComposerDraft(BOT_THREAD_REF)?.replyTo ?? null).toBe(
    null,
  );
});

it("steers a running bot whose list status is masked by a pending question or wait state", async () => {
  const maskedRaw = makeRawBotShell({
    status: "running",
    activeRunId: ACTIVE_RUN_ID,
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("req-question-1"),
      kind: "user_input",
      createdAt: AT,
    },
  });
  await using harness = await mountComposerTest({
    shell: presentThreadShell(ENVIRONMENT_ID, maskedRaw),
    projection: makeBotProjection({ rawShell: maskedRaw, runStatus: "running" }),
  });

  await harness.editor.click();
  await userEvent.type(harness.editor, "skip the question and check logs{Enter}");

  await vi.waitFor(() => expect(harness.captured).toHaveLength(1));
  expect(harness.captured[0]?.dispatchMode).toBe("steer");
});

it("reads live running state after attachment preparation instead of stale idle closure", async () => {
  const idleRaw = makeRawBotShell({ status: "completed", activeRunId: null });
  const idleProjection = makeBotProjection({ rawShell: idleRaw, runStatus: "completed" });
  await using harness = await mountComposerTest({
    shell: presentThreadShell(ENVIRONMENT_ID, idleRaw),
    projection: idleProjection,
  });

  let readStartedResolve = () => {};
  const readStarted = new Promise<void>((resolve) => {
    readStartedResolve = resolve;
  });
  let releaseRead = () => {};
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });

  const originalReadAsDataUrl = FileReader.prototype.readAsDataURL;
  using _reader = vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (
    this: FileReader,
    blob: Blob,
  ) {
    readStartedResolve();
    void readGate.then(() => {
      originalReadAsDataUrl.call(this, blob);
    });
  });

  const imageFile = new File([new Uint8Array([137, 80, 78, 71])], "diagram.png", {
    type: "image/png",
  });
  useComposerDraftStore.getState().addImages(BOT_THREAD_REF, [
    {
      type: "image",
      id: "att-floating-test-1",
      name: "diagram.png",
      mimeType: "image/png",
      sizeBytes: imageFile.size,
      previewUrl: "blob:test-diagram",
      file: imageFile,
    },
  ]);

  await harness.editor.click();
  await userEvent.type(harness.editor, "use this screenshot{Enter}");
  await readStarted;
  await userEvent.type(harness.editor, "next{Enter}");
  expect(useComposerDraftStore.getState().getComposerDraft(BOT_THREAD_REF)?.prompt ?? "").toBe("");
  expect(harness.captured).toHaveLength(0);

  const nextRunId = RunId.make("bot-run-next");
  harness.updateState({
    shell: makeBotShell({ status: "running", latestRunId: nextRunId, activeRunId: nextRunId }),
    projection: idleProjection,
  });
  releaseRead();

  await vi.waitFor(() => expect(harness.captured).toHaveLength(2));
  expect(harness.captured[0]?.message.attachments).toHaveLength(1);
  expect(harness.captured[1]?.message.attachments).toHaveLength(0);
  expect(harness.captured[0]?.dispatchMode).toBe("steer");
});

it("accepts five messages while a running bot's first dispatch reply is delayed", async () => {
  const gate = Promise.withResolvers<void>();
  const rawShell = makeRawBotShell({ status: "running", activeRunId: ACTIVE_RUN_ID });
  await using harness = await mountComposerTest({
    shell: presentThreadShell(ENVIRONMENT_ID, rawShell),
    projection: makeBotProjection({ rawShell, runStatus: "running" }),
    firstReply: gate.promise,
  });
  const texts = ["one", "two", "three", "four", "five"];
  const nextModel = { ...MODEL_SELECTION, model: "another-model" };
  await harness.editor.click();
  try {
    for (const text of texts) {
      await userEvent.keyboard(text);
      await expect.element(page.getByRole("button", { name: "Send message" })).toBeEnabled();
      if (text === "two") await page.getByRole("button", { name: "Send message" }).click();
      else await userEvent.keyboard("{Enter}");
      expect(useComposerDraftStore.getState().getComposerDraft(BOT_THREAD_REF)?.prompt ?? "").toBe(
        "",
      );
      expect(document.activeElement).toBe(harness.editor.element());
      if (text === "two") {
        harness.updateState({
          shell: makeBotShell({ modelSelection: nextModel }),
          projection: makeBotProjection({ rawShell, runStatus: "running" }),
        });
      }
    }
    expect(harness.captured).toHaveLength(1);
  } finally {
    gate.resolve();
  }
  await vi.waitFor(() => expect(harness.captured.map((turn) => turn.message.text)).toEqual(texts));
  expect(new Set(harness.captured.map((turn) => turn.message.messageId)).size).toBe(5);
  expect(new Set(harness.captured.map((turn) => turn.commandId)).size).toBe(5);
  expect(harness.captured.map((turn) => turn.modelSelection)).toEqual([
    MODEL_SELECTION,
    MODEL_SELECTION,
    nextModel,
    nextModel,
    nextModel,
  ]);
  expect(harness.captured.every((turn) => turn.dispatchMode === "steer")).toBe(true);
});

it("steers a rapid second send while the first message is still unprojected", async () => {
  const idleRaw = makeRawBotShell({ status: "completed", activeRunId: null });
  await using harness = await mountComposerTest({
    shell: presentThreadShell(ENVIRONMENT_ID, idleRaw),
    projection: makeBotProjection({ rawShell: idleRaw, runStatus: "completed" }),
  });

  await harness.editor.click();
  await userEvent.type(harness.editor, "first message{Enter}");
  await vi.waitFor(() => expect(harness.captured).toHaveLength(1));

  await harness.editor.click();
  await userEvent.type(harness.editor, "immediate follow-up{Enter}");
  await vi.waitFor(() => expect(harness.captured).toHaveLength(2));

  expect(harness.captured[0]?.dispatchMode).toBe("auto");
  expect(harness.captured[1]?.dispatchMode).toBe("steer");
});

it("retries the same request before the next one and leaves Korean composition in the draft", async () => {
  const gate = Promise.withResolvers<void>();
  await using harness = await mountComposerTest({
    shell: makeBotShell({ status: "completed", activeRunId: null }),
    projection: null,
    firstReply: gate.promise,
  });
  await harness.editor.click();
  await userEvent.keyboard("first{Enter}next{Enter}");
  await userEvent.type(harness.editor, "한글");
  harness.editor.element().dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  gate.reject(new Error("Offline"));
  const key = scopedThreadKey(BOT_THREAD_REF);
  const failure = botSendFailureAtom(key);
  await vi.waitFor(() => expect(harness.registry.get(failure)).not.toBeNull());
  expect(harness.captured).toHaveLength(1);
  const retry = harness.registry.get(failure)!.retry;
  retry();
  retry();
  await vi.waitFor(() =>
    expect(harness.captured.map((turn) => turn.message.text)).toEqual(["first", "first", "next"]),
  );
  expect(harness.captured[0]).toEqual(harness.captured[1]);
  expect(useComposerDraftStore.getState().getComposerDraft(BOT_THREAD_REF)?.prompt).toBe("한글");
});

it("offers the bot provider's skills at $, where Enter picks one and sends nothing", async () => {
  const skill = (name: string) => ({ name, path: `/skills/${name}/SKILL.md`, enabled: true });
  await using harness = await mountComposerTest({
    shell: makeBotShell({ status: "completed", activeRunId: null }),
    projection: null,
    providers: [
      {
        instanceId: CLAUDE_INSTANCE,
        driver: CLAUDE_DRIVER,
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-12-20T07:00:00.000Z",
        models: [
          { slug: MODEL_SELECTION.model, name: "Model", isCustom: false, capabilities: null },
        ],
        slashCommands: [],
        skills: [skill("ui-buffet"), skill("unslop"), skill("review")],
      },
    ],
  });
  const offered = () =>
    [...document.querySelectorAll<HTMLElement>("[data-composer-item-id]")].map((item) => ({
      name: item.dataset.composerItemId!.split(":").at(-1)!,
      active: item.getAttribute("aria-selected") === "true",
    }));
  const draft = () => useComposerDraftStore.getState().getComposerDraft(BOT_THREAD_REF)?.prompt;

  await harness.editor.click();
  await userEvent.keyboard("$u");
  await vi.waitFor(() => expect(offered().map((item) => item.active)).toEqual([true, false]));
  const second = offered()[1]!.name;
  await userEvent.keyboard("{ArrowDown}");
  await vi.waitFor(() => expect(offered().find((item) => item.active)?.name).toBe(second));
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(draft()).toBe(`$${second} `));
  expect(offered()).toEqual([]);

  await userEvent.keyboard("$u");
  await vi.waitFor(() => expect(offered().map((item) => item.active)).toEqual([true, false]));
  // A key that ends a Korean composition picks nothing.
  harness.editor.element().dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Tab",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(offered()).toEqual([]));
  expect(harness.captured).toEqual([]);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(harness.captured.map((turn) => turn.message.text)).toEqual([`$${second} $u`]),
  );
});

it("keeps idle sends auto and queues when steering is unavailable (compact or stop in flight)", async () => {
  const idleRaw = makeRawBotShell({ status: "completed", activeRunId: null });
  {
    await using harness = await mountComposerTest({
      shell: presentThreadShell(ENVIRONMENT_ID, idleRaw),
      projection: makeBotProjection({ rawShell: idleRaw, runStatus: "completed" }),
    });

    await harness.editor.click();
    await userEvent.type(harness.editor, "fresh idle prompt{Enter}");

    await vi.waitFor(() => expect(harness.captured).toHaveLength(1));
    expect(harness.captured[0]?.dispatchMode).toBe("auto");
  }

  const stoppingRaw = makeRawBotShell({ status: "running", activeRunId: ACTIVE_RUN_ID });
  {
    await using harness = await mountComposerTest({
      shell: presentThreadShell(ENVIRONMENT_ID, stoppingRaw),
      projection: makeBotProjection({
        rawShell: stoppingRaw,
        runStatus: "running",
        stopRequested: true,
      }),
    });

    await harness.editor.click();
    await userEvent.type(harness.editor, "after stop{Enter}");

    await vi.waitFor(() => expect(harness.captured).toHaveLength(1));
    expect(harness.captured[0]?.dispatchMode).toBe("queue");
  }

  const compactRaw = makeRawBotShell({ status: "running", activeRunId: ACTIVE_RUN_ID });
  {
    await using harness = await mountComposerTest({
      shell: presentThreadShell(ENVIRONMENT_ID, compactRaw),
      projection: makeBotProjection({
        rawShell: compactRaw,
        runStatus: "running",
        initialText: "/compact",
      }),
    });

    await harness.editor.click();
    await userEvent.type(harness.editor, "after compact{Enter}");

    await vi.waitFor(() => expect(harness.captured).toHaveLength(1));
    expect(harness.captured[0]?.dispatchMode).toBe("queue");
  }
});

function makeBotConversationItems(
  threadRef: ScopedThreadRef,
  pairCount: number,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  const rows: OrchestrationV2ProjectedTurnItem[] = [];
  for (let i = 0; i < pairCount; i += 1) {
    const runId = RunId.make(`scroll-run-${i}`);
    const userItem: OrchestrationV2TurnItem = {
      id: TurnItemId.make(`scroll-user-${i}`),
      threadId: threadRef.threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: i * 2 + 1,
      status: "completed",
      title: null,
      startedAt: AT,
      completedAt: AT,
      updatedAt: AT,
      type: "user_message",
      messageId: MessageId.make(`scroll-user-msg-${i}`),
      text: `Sample message ${i}: verifying scroll preservation with multiple lines of placeholder conversation content.`,
      attachments: [],
      inputIntent: "turn_start",
      createdBy: "user",
      creationSource: "web",
    };
    const replyText = `Sample reply ${i}: placeholder bot response content to fill the scroll viewport cleanly.`;
    const replyItem: OrchestrationV2TurnItem = {
      id: TurnItemId.make(`scroll-reply-${i}`),
      threadId: threadRef.threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: i * 2 + 2,
      status: "completed",
      title: null,
      startedAt: AT,
      completedAt: AT,
      updatedAt: AT,
      type: "dynamic_tool",
      toolName: "send_message",
      input: { message: replyText, emotion: { label: "happy" as const }, final: true },
      output: { sentMessage: replyText, emotion: { label: "happy" as const }, final: true },
    };
    rows.push(
      {
        position: rows.length,
        visibility: "local",
        sourceThreadId: threadRef.threadId,
        sourceItemId: userItem.id,
        item: userItem,
      },
      {
        position: rows.length + 1,
        visibility: "local",
        sourceThreadId: threadRef.threadId,
        sourceItemId: replyItem.id,
        item: replyItem,
      },
    );
  }
  return rows;
}

function makeBotReplyRow(
  threadRef: ScopedThreadRef,
  id: string,
  ordinal: number,
  text: string,
  final: boolean,
): OrchestrationV2ProjectedTurnItem {
  const item: OrchestrationV2TurnItem = {
    id: TurnItemId.make(id),
    threadId: threadRef.threadId,
    runId: RunId.make("scroll-stream-run"),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed",
    title: null,
    startedAt: AT,
    completedAt: AT,
    updatedAt: AT,
    type: "dynamic_tool",
    toolName: "send_message",
    input: { message: text, emotion: { label: "happy" as const }, final },
    output: { sentMessage: text, emotion: { label: "happy" as const }, final },
  };
  return {
    position: ordinal - 1,
    visibility: "local",
    sourceThreadId: threadRef.threadId,
    sourceItemId: item.id,
    item,
  };
}

function FloatingBotScrollHarness({
  threadRef,
  mounted,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly mounted: boolean;
}) {
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const fadeRef = useRef(NO_FLOATING_BOT_FEED_FADE);
  const shell = useQuietThreadShell(threadRef);
  const status = shell === null ? null : resolveThreadListStatus(shell);
  const registry = useContext(RegistryContext);
  const key = scopedThreadKey(threadRef);
  const optimistic = useAtomValue(floatingBotOutbox.messagesAtom(key));

  return (
    <div className="flex h-80 w-96 flex-col">
      {mounted ? (
        <FloatingBotFeed
          threadRef={threadRef}
          open
          desktopPanel={false}
          keepPlace
          optimisticMessages={optimistic}
          working={status === "working" || status === "preparing"}
          onPruneOptimisticMessages={(ids) => {
            floatingBotOutbox.acknowledge(registry, key, new Set(ids));
          }}
          onExpandImage={() => {}}
          onOpenFile={() => {}}
          fadeRef={fadeRef}
          onGeometryChange={() => {}}
          onGeometryFrame={() => {}}
          dock={
            <FloatingBotComposer
              threadRef={threadRef}
              status={status}
              editorRef={editorRef}
              draggable={false}
              dragHandlers={{}}
              menu={null}
              closeButton={null}
              onExpandImage={() => {}}
              onOpenFile={() => {}}
              onError={() => {}}
              onGeometryChange={() => {}}
            />
          }
        />
      ) : null}
    </div>
  );
}

/** The conversation's rows, and every value read from them. */
function provideTimelineRows(
  stack: Pick<DisposableStack, "use">,
  rows: Atom.Atom<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>,
) {
  const valueOf = Atom.family(
    (select: (rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) => unknown) =>
      Atom.make((get) => select(get(rows))),
  );
  stack.use(
    vi.spyOn(environmentThreadDetails, "timelineVisibleTurnItemsAtom").mockReturnValue(rows),
  );
  stack.use(
    vi
      .spyOn(environmentThreadDetails, "timelineVisibleTurnItemsValueAtom")
      .mockImplementation((_ref, select) => valueOf(select) as never),
  );
}

function scrollFeedTo(scroller: HTMLElement, top: number) {
  scroller.scrollTop = top;
  scroller.dispatchEvent(new Event("scroll"));
}

it("keeps floating bot scroll position when sending and streaming while scrolled up, and follows when at bottom", async () => {
  const envId = EnvironmentId.make("env-floating-bot-scroll-test");
  const threadId = botThreadId(envId);
  const threadRef = scopeThreadRef(envId, threadId);
  useComposerDraftStore.getState().clearComposerContent(threadRef);

  const initialRows = makeBotConversationItems(threadRef, 8);
  const idleRaw = makeRawBotShell({ id: threadId, status: "completed", activeRunId: null });
  const shellAtom = Atom.make<EnvironmentThreadShell | null>(presentThreadShell(envId, idleRaw));
  const projectionAtom = Atom.make<EnvironmentThreadStructure | null>(
    makeBotProjection({ rawShell: idleRaw, runStatus: "completed" }),
  );
  const visibleItemsAtom = Atom.make<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>(initialRows);
  const historyAtom = Atom.make<ThreadHistoryMeta>(EMPTY_THREAD_HISTORY_META);

  const stack = new AsyncDisposableStack();
  stack.use(vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadShells, "threadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadDetails, "quietThreadAtom").mockReturnValue(projectionAtom));
  provideTimelineRows(stack, visibleItemsAtom);
  stack.use(vi.spyOn(environmentThreadDetails, "historyAtom").mockReturnValue(historyAtom));
  stack.use(
    vi
      .spyOn(environmentSession, "sessionStateAtom")
      .mockReturnValue(
        AUTHENTICATED_SESSION_ATOM as ReturnType<typeof environmentSession.sessionStateAtom>,
      ),
  );
  stack.use(vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(NULL_CONFIG_ATOM));
  stack.use(vi.spyOn(serverEnvironment, "settingsValueAtom").mockReturnValue(NULL_SETTINGS_ATOM));
  stack.use(
    vi.spyOn(startComposerTurn, "run").mockImplementation(() => Effect.succeed({ sequence: 1 })),
  );

  const registry = createComposerRegistry();
  stack.defer(() => registry.dispose());

  const screen = await render(
    <RegistryContext value={registry}>
      <FloatingBotScrollHarness threadRef={threadRef} mounted />
    </RegistryContext>,
  );
  stack.use(screen);

  try {
    const getScroller = () => {
      const node = screen.container.querySelector<HTMLElement>('[data-slot="floating-bot-feed"]');
      if (node === null) throw new Error("expected floating-bot-feed scroller");
      return node;
    };

    await vi.waitFor(() => {
      const scroller = getScroller();
      expect(scroller.scrollHeight - scroller.clientHeight).toBeGreaterThan(200);
      expect(
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
      ).toBeLessThanOrEqual(2);
    });

    const scroller = getScroller();
    scrollFeedTo(scroller, 40);
    const latestButton = page.getByRole("button", { name: "Latest" });
    await expect.element(latestButton).toBeVisible();

    const editor = page.getByRole("textbox", { name: "Message Bot" });
    await editor.click();
    await userEvent.type(editor, "sent while reading older bubbles{Enter}");

    await expect.element(page.getByText("sent while reading older bubbles")).toBeInTheDocument();
    expect(Math.abs(scroller.scrollTop - 40)).toBeLessThanOrEqual(1);
    await expect.element(latestButton).toBeVisible();

    // Streaming reply growth while scrolled up must not pull the viewport down.
    registry.set(
      shellAtom,
      presentThreadShell(envId, makeRawBotShell({ id: threadId, status: "running" })),
    );
    const firstReplyRow = makeBotReplyRow(
      threadRef,
      "stream-reply-1",
      initialRows.length + 1,
      "First streamed paragraph while the reader stays scrolled up.",
      false,
    );
    registry.set(visibleItemsAtom, [...initialRows, firstReplyRow]);
    await expect
      .element(page.getByText("First streamed paragraph while the reader stays scrolled up."))
      .toBeInTheDocument();
    expect(Math.abs(scroller.scrollTop - 40)).toBeLessThanOrEqual(1);

    registry.set(visibleItemsAtom, [
      ...initialRows,
      makeBotReplyRow(
        threadRef,
        "stream-reply-1",
        initialRows.length + 1,
        "First streamed paragraph while the reader stays scrolled up.\n\nSecond streamed paragraph with extra height that grows the bubble.",
        false,
      ),
      makeBotReplyRow(
        threadRef,
        "stream-reply-2",
        initialRows.length + 2,
        "Final reply completing the run below the scrolled viewport.",
        true,
      ),
    ]);
    registry.set(shellAtom, presentThreadShell(envId, idleRaw));
    await expect
      .element(page.getByText("Final reply completing the run below the scrolled viewport."))
      .toBeInTheDocument();
    expect(Math.abs(scroller.scrollTop - 40)).toBeLessThanOrEqual(1);
    await expect.element(latestButton).toBeVisible();

    // Closing and reopening keeps the scrolled-up reading place instead of jumping to bottom.
    const reopen = async () => {
      for (const mounted of [false, true]) {
        await screen.rerender(
          <RegistryContext value={registry}>
            <FloatingBotScrollHarness threadRef={threadRef} mounted={mounted} />
          </RegistryContext>,
        );
      }
    };
    await reopen();
    await vi.waitFor(() => {
      const reopened = getScroller();
      expect(Math.abs(reopened.scrollTop - 40)).toBeLessThanOrEqual(2);
    });
    await expect.element(latestButton).toBeVisible();

    // So does a place inside a long old message, whose height is unknown until it is drawn again,
    // while the messages far from it come into the page after the feed has opened.
    stack.defer(registry.mount(visibleItemsAtom));
    const longText = Array.from({ length: 120 }, (_, line) => `Line ${line}`).join("\n\n");
    const olderRows = Array.from({ length: 120 }, (_, index) =>
      makeBotReplyRow(threadRef, `older-${index}`, 0, `Older message ${index}`, true),
    );
    registry.set(visibleItemsAtom, [
      ...olderRows.slice(0, 60),
      makeBotReplyRow(threadRef, "long-old-reply", 0, longText, true),
      ...olderRows.slice(60),
      ...registry.get(visibleItemsAtom),
    ]);
    const line = page.getByText("Line 100", { exact: true });
    await expect.element(line).toBeVisible();
    line.element().scrollIntoView();
    getScroller().dispatchEvent(new Event("scroll"));
    const lineTop = () =>
      line.element().getBoundingClientRect().top - getScroller().getBoundingClientRect().top;
    const readAt = lineTop();
    await reopen();
    await vi.waitFor(() => expect(Math.abs(lineTop() - readAt)).toBeLessThanOrEqual(2));
    await expect.element(page.getByText("Older message 0", { exact: true })).toBeInTheDocument();
    await expect.element(page.getByText("Older message 119", { exact: true })).toBeInTheDocument();
    await vi.waitFor(() => expect(Math.abs(lineTop() - readAt)).toBeLessThanOrEqual(2));

    // Clicking Latest returns to the bottom, after which new sends follow automatically.
    await latestButton.click();
    await vi.waitFor(() => {
      const reopened = getScroller();
      expect(
        reopened.scrollHeight - reopened.scrollTop - reopened.clientHeight,
      ).toBeLessThanOrEqual(2);
    });
    await expect.element(latestButton).not.toBeInTheDocument();

    const reopenedEditor = page.getByRole("textbox", { name: "Message Bot" });
    await reopenedEditor.click();
    await userEvent.type(reopenedEditor, "sent while already at bottom{Enter}");
    await expect.element(page.getByText("sent while already at bottom")).toBeInTheDocument();
    await vi.waitFor(() => {
      const reopened = getScroller();
      expect(
        reopened.scrollHeight - reopened.scrollTop - reopened.clientHeight,
      ).toBeLessThanOrEqual(2);
    });
  } finally {
    await stack.disposeAsync();
  }
});

it("keeps BotCleanFeed scroll position when sending or queueing while scrolled up, follows when at bottom, and opens a closed pane on the newest message", async () => {
  const envId = EnvironmentId.make("env-bot-clean-feed-scroll-test");
  const threadId = botThreadId(envId);
  const threadRef = scopeThreadRef(envId, threadId);
  const threadKey = scopedThreadKey(threadRef);

  const initialRows = makeBotConversationItems(threadRef, 8);
  const idleRaw = makeRawBotShell({ id: threadId, status: "completed", activeRunId: null });
  const shellAtom = Atom.make<EnvironmentThreadShell | null>(presentThreadShell(envId, idleRaw));
  const projectionAtom = Atom.make<EnvironmentThreadStructure | null>(
    makeBotProjection({ rawShell: idleRaw, runStatus: "completed" }),
  );
  const visibleItemsAtom = Atom.make<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>(initialRows);
  const historyAtom = Atom.make<ThreadHistoryMeta>(EMPTY_THREAD_HISTORY_META);

  const stack = new AsyncDisposableStack();
  stack.use(vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadShells, "threadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadDetails, "quietThreadAtom").mockReturnValue(projectionAtom));
  provideTimelineRows(stack, visibleItemsAtom);
  stack.use(vi.spyOn(environmentThreadDetails, "historyAtom").mockReturnValue(historyAtom));
  stack.use(vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(NULL_CONFIG_ATOM));
  stack.use(vi.spyOn(serverEnvironment, "settingsValueAtom").mockReturnValue(NULL_SETTINGS_ATOM));

  const registry = createComposerRegistry();
  stack.defer(() => registry.dispose());

  const noop = () => {};
  const listRef = { current: null };
  const makeCleanFeedElement = (
    optimisticMessages: ReadonlyArray<ChatMessage>,
    options: {
      readonly isWorking?: boolean;
      readonly queuedText?: string;
      readonly closed?: boolean;
    } = {},
  ) => (
    <RegistryContext value={registry}>
      <HiddenThreadContext value={options.closed === true}>
        <div className="flex h-80 w-96 flex-col">
          <BotCleanFeed
            threadDetailRef={threadRef}
            entriesInput={{
              optimisticMessages,
            }}
            draftEntries={null}
            activeThreadKey={threadKey}
            syncing={false}
            detailLoading={false}
            isWorking={options.isWorking ?? false}
            listRef={listRef}
            latestRun={null}
            turnDiffSummaries={[]}
            routeThreadKey={threadKey}
            onOpenThread={noop}
            supportsConversationRollback={false}
            onRevertToTurnCount={noop}
            isRevertingCheckpoint={false}
            onImageExpand={noop}
            activeThreadEnvironmentId={envId}
            markdownCwd={undefined}
            resolvedTheme="light"
            timestampFormat="24-hour"
            workspaceRoot={undefined}
            runs={[]}
            anchorMessageId={null}
            onAnchorReady={noop}
            onAnchorSizeChanged={noop}
            contentInsetEndAdjustment={64}
            onIsAtEndChange={noop}
            liveFollowEnabled
            emptyPlaceholderInset={64}
            footer={
              options.queuedText === undefined ? null : (
                <div data-testid="queued-turn" className="py-4">
                  {options.queuedText}
                </div>
              )
            }
          />
        </div>
      </HiddenThreadContext>
    </RegistryContext>
  );

  const screen = await render(makeCleanFeedElement([]));
  stack.use(screen);

  try {
    const getScroller = () => {
      const node = screen.container.querySelector<HTMLElement>('[data-slot="floating-bot-feed"]');
      if (node === null) throw new Error("expected floating-bot-feed scroller");
      return node;
    };

    await vi.waitFor(() => {
      const scroller = getScroller();
      expect(scroller.scrollHeight - scroller.clientHeight).toBeGreaterThan(200);
      expect(
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
      ).toBeLessThanOrEqual(2);
    });

    const scroller = getScroller();
    scrollFeedTo(scroller, 40);
    const latestButton = page.getByRole("button", { name: "Latest" });
    await expect.element(latestButton).toBeVisible();

    const sentWhileUp: ChatMessage = {
      id: MessageId.make("pane-sent-while-up"),
      role: "user",
      text: "pane message sent while scrolled up",
      runId: null,
      createdAt: "2026-12-20T07:05:00.000Z",
      updatedAt: "2026-12-20T07:05:00.000Z",
      streaming: false,
    };
    await screen.rerender(makeCleanFeedElement([sentWhileUp], { isWorking: true }));
    await expect.element(page.getByText("pane message sent while scrolled up")).toBeInTheDocument();
    expect(Math.abs(scroller.scrollTop - 40)).toBeLessThanOrEqual(1);
    await expect.element(latestButton).toBeVisible();

    const queuedWhileUp: ChatMessage = {
      id: MessageId.make("pane-queued-while-up"),
      role: "user",
      text: "pane queued message while scrolled up",
      runId: null,
      inputIntent: "queued_turn",
      createdAt: "2026-12-20T07:05:05.000Z",
      updatedAt: "2026-12-20T07:05:05.000Z",
      streaming: false,
    };
    await screen.rerender(
      makeCleanFeedElement([sentWhileUp, queuedWhileUp], {
        isWorking: true,
        queuedText: "Queued follow-up",
      }),
    );
    await expect.element(page.getByText("Queued follow-up")).toBeInTheDocument();
    expect(Math.abs(scroller.scrollTop - 40)).toBeLessThanOrEqual(1);

    registry.set(visibleItemsAtom, [
      ...initialRows,
      makeBotReplyRow(
        threadRef,
        "pane-stream-reply",
        initialRows.length + 1,
        "Bot reply streaming into pane while scrolled up.",
        true,
      ),
    ]);
    await expect
      .element(page.getByText("Bot reply streaming into pane while scrolled up."))
      .toBeInTheDocument();
    expect(Math.abs(scroller.scrollTop - 40)).toBeLessThanOrEqual(1);
    await expect.element(latestButton).toBeVisible();

    // Clicking Latest jumps to the bottom, and sends while already at bottom follow automatically.
    await latestButton.click();
    await vi.waitFor(() => {
      expect(
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
      ).toBeLessThanOrEqual(2);
    });
    await expect.element(latestButton).not.toBeInTheDocument();

    const sentAtBottom: ChatMessage = {
      id: MessageId.make("pane-sent-at-bottom"),
      role: "user",
      text: "pane message sent at bottom",
      runId: null,
      createdAt: "2026-12-20T07:06:00.000Z",
      updatedAt: "2026-12-20T07:06:00.000Z",
      streaming: false,
    };
    await screen.rerender(makeCleanFeedElement([sentWhileUp, sentAtBottom]));
    await expect.element(page.getByText("pane message sent at bottom")).toBeInTheDocument();
    await vi.waitFor(() => {
      expect(
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
      ).toBeLessThanOrEqual(2);
    });

    scrollFeedTo(scroller, 40);
    await expect.element(latestButton).toBeVisible();
    await screen.rerender(makeCleanFeedElement([sentWhileUp, sentAtBottom], { closed: true }));
    await screen.rerender(makeCleanFeedElement([sentWhileUp, sentAtBottom]));
    await expect.element(latestButton).not.toBeInTheDocument();
    expect(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight).toBeLessThanOrEqual(
      2,
    );

    // A jump lands on a message whose page has just loaded, and the message stays where it landed
    // while the rest of that page comes into the feed.
    const older = Array.from({ length: 160 }, (_, index) =>
      makeBotReplyRow(threadRef, `older-${index}`, 0, `Older message ${index}`, true),
    );
    registry.set(visibleItemsAtom, [...older, ...registry.get(visibleItemsAtom)]);
    jumpToBotMessage(threadRef, older[60]!.item);
    await vi.waitFor(() => expect(useBotMessageJumpStore.getState().jump).toBeNull());
    const message = page.getByText("Older message 60", { exact: true }).element();
    const row = message.closest("[data-floating-bot-feed-row]")!;
    await expect.element(page.getByText("Older message 0", { exact: true })).toBeInTheDocument();
    await expect.element(page.getByText("Older message 159", { exact: true })).toBeInTheDocument();
    expect(row.isConnected).toBe(true);
    await vi.waitFor(() => {
      const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      expect(Math.abs(top - scroller.clientHeight / 4)).toBeLessThanOrEqual(2);
    });
  } finally {
    await stack.disposeAsync();
  }
});

function floatingBotLayer(stack: AsyncDisposableStack, name: string) {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("data-testid", name);
  iframe.style.cssText = "position:fixed;inset:0;width:480px;height:400px;border:0;";
  document.body.append(iframe);
  stack.defer(() => iframe.remove());
  const childWindow = iframe.contentWindow;
  if (childWindow === null) throw new Error("Expected iframe contentWindow for floating bot test");
  for (const styleSource of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
    childWindow.document.head.appendChild(childWindow.document.importNode(styleSource, true));
  }
  childWindow.document.documentElement.setAttribute("data-floating-bot-window", "true");
  Object.defineProperties(childWindow.document, {
    createElement: { value: document.createElement.bind(document) },
    createElementNS: { value: document.createElementNS.bind(document) },
    createTextNode: { value: document.createTextNode.bind(document) },
    createComment: { value: document.createComment.bind(document) },
    createDocumentFragment: { value: document.createDocumentFragment.bind(document) },
  });
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;inset:0;width:480px;height:400px;overflow:hidden;";
  const root = document.createElement("div");
  root.style.cssText = "position:relative;width:100%;height:100%;";
  const popups = document.createElement("div");
  box.append(root, popups);
  childWindow.document.body.append(box);
  return {
    name,
    window: childWindow,
    box,
    root,
    popups,
    setBreakpointWidths: () => {},
    stopMirroringStyles: () => {},
  };
}

it("closes only the focused desktop floating bot window on Cmd/Ctrl+W while typing, using the X-button close path", async () => {
  const idleRaw = makeRawBotShell({ status: "completed", activeRunId: null });
  const shellAtom = Atom.make<EnvironmentThreadShell | null>(
    presentThreadShell(ENVIRONMENT_ID, idleRaw),
  );
  const projectionAtom = Atom.make<EnvironmentThreadStructure | null>(
    makeBotProjection({ rawShell: idleRaw, runStatus: "completed" }),
  );
  const visibleItemsAtom = Atom.make<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>(
    makeBotConversationItems(BOT_THREAD_REF, 1),
  );
  const historyAtom = Atom.make<ThreadHistoryMeta>(EMPTY_THREAD_HISTORY_META);
  const nullSyncStatusAtom = Atom.make(null);

  const hideFloatingBot = vi.fn(() => Promise.resolve());
  const setFloatingBotFrame = vi.fn();
  const setFloatingBotMouseMode = vi.fn();

  await using stack = new AsyncDisposableStack();
  stack.use(
    stubGlobal("desktopBridge", {
      getClientSettings: () => Promise.resolve(null),
      getSystemLocale: () => "en-US",
      getLocalEnvironmentEnabled: () => false,
      getLocalEnvironmentBootstraps: () => [],
      hideFloatingBot,
      setFloatingBotFrame,
      setFloatingBotMouseMode,
    }),
  );
  stack.use(vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadShells, "threadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadDetails, "quietThreadAtom").mockReturnValue(projectionAtom));
  provideTimelineRows(stack, visibleItemsAtom);
  stack.use(vi.spyOn(environmentThreadDetails, "historyAtom").mockReturnValue(historyAtom));
  stack.use(
    vi
      .spyOn(environmentSession, "sessionStateAtom")
      .mockReturnValue(
        AUTHENTICATED_SESSION_ATOM as ReturnType<typeof environmentSession.sessionStateAtom>,
      ),
  );
  stack.use(vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(NULL_CONFIG_ATOM));
  stack.use(vi.spyOn(serverEnvironment, "settingsValueAtom").mockReturnValue(NULL_SETTINGS_ATOM));
  stack.use(vi.spyOn(botSync, "statusValueAtom").mockReturnValue(nullSyncStatusAtom as never));

  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(providersByEnvironmentIgnoringCheckedAtAtom, new Map()),
      Atom.initialValue(primaryServerKeybindingsAtom, []),
      Atom.initialValue(botTargetAtom, {
        environmentId: ENVIRONMENT_ID,
        threadId: BOT_THREAD_ID,
      }),
      Atom.initialValue(botMachinesAtom, [
        { environmentId: ENVIRONMENT_ID, state: null, paired: false, selectable: true },
      ]),
      Atom.initialValue(botWorkspaceRootAtom(ENVIRONMENT_ID), "/bot"),
    ],
  });
  registry.mount(providersByEnvironmentIgnoringCheckedAtAtom);
  registry.mount(primaryServerKeybindingsAtom);
  registry.mount(botTargetAtom);
  registry.mount(botMachinesAtom);
  registry.mount(botWorkspaceRootAtom(ENVIRONMENT_ID));
  stack.defer(() => registry.dispose());

  const surface: FloatingBotSurface = {
    ...floatingBotLayer(stack, "floating-bot-history"),
    dock: floatingBotLayer(stack, "floating-bot-frame"),
  };
  const childWindow = surface.dock.window;
  stack.defer(() => {
    useFloatingBotStore.setState({
      open: false,
      mounted: false,
      surface: null,
      expanded: false,
      composerOnly: false,
      workOpen: false,
      workAutoWidened: false,
      workAutoHeightened: false,
      stash: null,
    });
    useComposerDraftStore.getState().clearComposerContent(BOT_THREAD_REF);
  });

  useComposerDraftStore.getState().clearComposerContent(BOT_THREAD_REF);
  useFloatingBotStore.setState({
    open: true,
    mounted: true,
    expanded: true,
    composerOnly: false,
    workOpen: false,
    workAutoWidened: false,
    workAutoHeightened: false,
    surface,
    stash: null,
  });

  await using _screen = await render(
    <RegistryContext value={registry}>
      <FloatingBotHost />
    </RegistryContext>,
    { router: "/" },
  );

  const editor = await vi.waitFor(() => {
    const node = childWindow.document.querySelector<HTMLElement>(
      '[role="textbox"][contenteditable="true"]',
    );
    expect(node).not.toBeNull();
    return node!;
  });
  const frameEditor = page
    .frameLocator(page.getByTestId("floating-bot-frame"))
    .getByRole("textbox", { name: "Message Bot" });
  await frameEditor.click();
  await userEvent.type(frameEditor, "draft before close");
  await vi.waitFor(() => {
    expect(useComposerDraftStore.getState().getComposerDraft(BOT_THREAD_REF)?.prompt).toBe(
      "draft before close",
    );
  });

  const isMac = isMacPlatform(childWindow.navigator.platform);
  const closeMod = isMac ? { metaKey: true, ctrlKey: false } : { metaKey: false, ctrlKey: true };
  const wrongMod = isMac ? { metaKey: false, ctrlKey: true } : { metaKey: true, ctrlKey: false };

  // Main window Cmd/Ctrl+W must stay untouched while the floating bot is open.
  const mainWindowEvent = new KeyboardEvent("keydown", {
    key: "w",
    code: "KeyW",
    ...closeMod,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(mainWindowEvent);
  expect(mainWindowEvent.defaultPrevented).toBe(false);
  expect(useFloatingBotStore.getState().open).toBe(true);
  expect(hideFloatingBot).not.toHaveBeenCalled();

  const ChildKeyboardEvent = (childWindow as Window & typeof globalThis).KeyboardEvent;

  // Wrong-platform modifier inside the floating bot composer must not close it.
  const wrongModEvent = new ChildKeyboardEvent("keydown", {
    key: "w",
    code: "KeyW",
    ...wrongMod,
    bubbles: true,
    cancelable: true,
  });
  editor.dispatchEvent(wrongModEvent);
  expect(wrongModEvent.defaultPrevented).toBe(false);
  expect(useFloatingBotStore.getState().open).toBe(true);

  // Cmd+W (macOS) / Ctrl+W (Windows/Linux) while typing in the composer closes via the X-button path.
  const closeEvent = new ChildKeyboardEvent("keydown", {
    key: "w",
    code: "KeyW",
    ...closeMod,
    bubbles: true,
    cancelable: true,
  });
  editor.dispatchEvent(closeEvent);
  expect(closeEvent.defaultPrevented).toBe(true);
  expect(useFloatingBotStore.getState().open).toBe(false);

  // Close spring settles to hideFloatingBot + markFloatingBotClosed while preserving draft & expanded state.
  await vi.waitFor(() => {
    expect(hideFloatingBot).toHaveBeenCalled();
    expect(useFloatingBotStore.getState().mounted).toBe(false);
  });
  expect(useComposerDraftStore.getState().getComposerDraft(BOT_THREAD_REF)?.prompt).toBe(
    "draft before close",
  );
  expect(useFloatingBotStore.getState().expanded).toBe(true);
});

it("uses the narrow bot column for a long reply with a thread link in a wide window", async () => {
  const reply =
    "The updated text fits the smaller screen. See the results in [the sample thread](https://app.t3.codes/threads/sample/demo).";
  const rows = [
    ...makeBotConversationItems(BOT_THREAD_REF, 1),
    makeBotReplyRow(BOT_THREAD_REF, "linked", 3, reply, false),
    makeBotReplyRow(BOT_THREAD_REF, "short", 4, "OK", true),
  ];
  using stack = new DisposableStack();
  provideTimelineRows(stack, Atom.make(rows));
  using _shell = vi
    .spyOn(environmentThreadShells, "quietThreadShellAtom")
    .mockReturnValue(Atom.make(makeBotShell({ title: "[Bot] Sample thread" })));
  const noop = () => {};
  await page.viewport(990, 858);
  await using screen = await render(
    <div className="flex h-160 w-[350px] flex-col">
      <FloatingBotFeed
        threadRef={BOT_THREAD_REF}
        open
        pane
        desktopPanel={false}
        optimisticMessages={[]}
        working={false}
        onPruneOptimisticMessages={noop}
        onExpandImage={noop}
        onOpenFile={noop}
        fadeRef={{ current: NO_FLOATING_BOT_FEED_FADE }}
        onGeometryChange={noop}
        onGeometryFrame={noop}
      />
    </div>,
  );

  const link = screen.getByRole("link", { name: /Sample thread/ });
  await expect.element(link).toBeVisible();
  const bubble = link.element().closest<HTMLElement>("[data-floating-bubble-id]")!;
  const feed = screen.container.querySelector<HTMLElement>(".floating-bot-feed")!;
  const user = feed.querySelector<HTMLElement>('[data-slot="floating-bot-user-bubble"]')!;
  const short = feed.querySelector<HTMLElement>('[data-floating-bubble-id="short"]')!;
  expect(bubble.offsetWidth).toBeGreaterThanOrEqual(user.offsetWidth);
  expect(bubble.offsetWidth).toBeGreaterThan(feed.clientWidth * 0.75);
  expect(short.offsetWidth).toBeLessThan(feed.clientWidth / 2);
  expect(feed.scrollWidth).toBe(feed.clientWidth);
});

it("keeps a message with a table clear of the messages around it in the desktop panel's window", async () => {
  const table = "| Step | Result |\n| --- | --- |\n| 1 | Passed |\n| 2 | Passed |";
  const rows = [
    ...makeBotConversationItems(BOT_THREAD_REF, 1),
    makeBotReplyRow(BOT_THREAD_REF, "before", 3, "The checks have finished.", false),
    makeBotReplyRow(BOT_THREAD_REF, "table", 4, `The results:\n\n${table}\n\n${table}`, false),
    makeBotReplyRow(BOT_THREAD_REF, "after", 5, "Nothing else is open.", true),
  ];
  using stack = new DisposableStack();
  provideTimelineRows(stack, Atom.make(rows));
  using _shell = vi
    .spyOn(environmentThreadShells, "quietThreadShellAtom")
    .mockReturnValue(Atom.make(makeBotShell()));
  using _bridge = stubGlobal("desktopBridge", {
    allowFloatingBot: () => Promise.resolve(),
    getClientSettings: () => Promise.resolve(null),
    getSystemLocale: () => "en-US",
  });
  stack.defer(destroyFloatingBotSurface);
  const surface = (await ensureFloatingBotSurface())!;
  const noop = () => {};
  await using _screen = await render(
    createPortal(
      <div className="flex h-160 w-[350px] flex-col">
        <FloatingBotFeed
          threadRef={BOT_THREAD_REF}
          open
          desktopPanel
          optimisticMessages={[]}
          working={false}
          onPruneOptimisticMessages={noop}
          onExpandImage={noop}
          onOpenFile={noop}
          fadeRef={{ current: NO_FLOATING_BOT_FEED_FADE }}
          onGeometryChange={noop}
          onGeometryFrame={noop}
        />
      </div>,
      surface.root,
    ),
  );

  await vi.waitFor(() => expect(surface.root.querySelectorAll("table")).toHaveLength(2));
  const bubbles = [...surface.root.querySelectorAll<HTMLElement>("[data-floating-bubble-id]")];
  expect(bubbles.map((bubble) => bubble.dataset.floatingBubbleId)).toEqual(
    expect.arrayContaining(["before", "table", "after"]),
  );
  const covered = bubbles.slice(1).flatMap((bubble, index) => {
    const above = bubbles[index]!;
    const pixels = above.getBoundingClientRect().bottom - bubble.getBoundingClientRect().top;
    return pixels > 0
      ? [
          `${bubble.dataset.floatingBubbleId} covers ${pixels}px of ${above.dataset.floatingBubbleId}`,
        ]
      : [];
  });
  expect(covered).toEqual([]);
});

it("keeps emotion dot buttons out of bot bubble body width while preserving inspector toggle across pane and floating surfaces", async () => {
  const envId = EnvironmentId.make("env-bot-emotion-bubble-layout");
  const threadId = botThreadId(envId);
  const threadRef = scopeThreadRef(envId, threadId);
  const threadKey = scopedThreadKey(threadRef);
  const run1 = RunId.make("emotion-layout-run-1");
  const run2 = RunId.make("emotion-layout-run-2");
  const run3 = RunId.make("emotion-layout-run-3");
  const settledTurnId = "emotion-layout-turn-3" as OrchestrationV2TurnItem["providerTurnId"];

  const makeUserRow = (
    position: number,
    runId: RunId,
    id: string,
    text: string,
  ): OrchestrationV2ProjectedTurnItem => {
    const item: OrchestrationV2TurnItem = {
      id: TurnItemId.make(id),
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: position + 1,
      status: "completed",
      title: null,
      startedAt: AT,
      completedAt: AT,
      updatedAt: AT,
      type: "user_message",
      messageId: MessageId.make(`${id}-msg`),
      text,
      attachments: [],
      inputIntent: "turn_start",
      createdBy: "user",
      creationSource: "web",
    };
    return {
      position,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item,
    };
  };

  const settledReplyText =
    "All set on mbp-m4. The server restarted cleanly and every health check is green across the pool.";
  const hiddenPlainReplyText = "Hidden plain assistant output without send_message.";
  const rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem> = [
    makeUserRow(0, run1, "el-user-1", "Show sent message without emotion metadata"),
    {
      position: 1,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: TurnItemId.make("el-plain-assistant"),
      item: {
        id: TurnItemId.make("el-plain-assistant"),
        threadId,
        runId: run1,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 2,
        status: "completed",
        title: null,
        startedAt: AT,
        completedAt: AT,
        updatedAt: AT,
        type: "dynamic_tool",
        toolName: "send_to_user",
        input: {
          message: "Sent reply without send_message metadata for left-edge alignment baseline.",
        },
        output: {
          sentMessage: "Sent reply without send_message metadata for left-edge alignment baseline.",
        },
      },
    },
    {
      position: 2,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: TurnItemId.make("el-hidden-plain-assistant"),
      item: {
        id: TurnItemId.make("el-hidden-plain-assistant"),
        threadId,
        runId: run1,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 3,
        status: "completed",
        title: null,
        startedAt: AT,
        completedAt: AT,
        updatedAt: AT,
        type: "assistant_message",
        messageId: MessageId.make("el-hidden-plain-assistant-msg"),
        text: hiddenPlainReplyText,
        streaming: false,
      },
    },
    makeUserRow(3, run2, "el-user-2", "Check port 54551"),
    {
      position: 4,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: TurnItemId.make("el-update-concerned"),
      item: {
        id: TurnItemId.make("el-update-concerned"),
        threadId,
        runId: run2,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 5,
        status: "completed",
        title: null,
        startedAt: AT,
        completedAt: AT,
        updatedAt: AT,
        type: "dynamic_tool",
        toolName: "send_message",
        input: {
          message: "Checking port 54551 and recent worker logs now.",
          emotion: { label: "concerned" as const },
          final: false,
        },
        output: {
          sentMessage: "Checking port 54551 and recent worker logs now.",
          emotion: { label: "concerned" as const },
          final: false,
        },
      },
    },
    {
      position: 5,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: TurnItemId.make("el-final-apologetic"),
      item: {
        id: TurnItemId.make("el-final-apologetic"),
        threadId,
        runId: run2,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 6,
        status: "completed",
        title: null,
        startedAt: AT,
        completedAt: AT,
        updatedAt: AT,
        type: "dynamic_tool",
        toolName: "send_message",
        input: {
          message: "Sorry, failed.",
          emotion: { label: "apologetic" as const },
          final: true,
        },
        output: {
          sentMessage: "Sorry, failed.",
          emotion: { label: "apologetic" as const },
          final: true,
        },
      },
    },
    makeUserRow(6, run3, "el-user-3", "Retry restart"),
    {
      position: 7,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: TurnItemId.make("el-settled-sent"),
      item: {
        id: TurnItemId.make("el-settled-sent"),
        threadId,
        runId: run3,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: settledTurnId,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 8,
        status: "completed",
        title: null,
        startedAt: AT,
        completedAt: AT,
        updatedAt: AT,
        type: "dynamic_tool",
        toolName: "send_message",
        input: {
          message: settledReplyText,
          emotion: { label: "happy" as const },
          final: true,
        },
        output: {
          sentMessage: settledReplyText,
          emotion: { label: "happy" as const },
          final: true,
        },
      },
    },
    {
      position: 8,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: TurnItemId.make("el-settled-assistant"),
      item: {
        id: TurnItemId.make("el-settled-assistant"),
        threadId,
        runId: run3,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: settledTurnId,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 9,
        status: "completed",
        title: null,
        startedAt: AT,
        completedAt: AT,
        updatedAt: AT,
        type: "assistant_message",
        messageId: MessageId.make("el-settled-assistant-msg"),
        text: settledReplyText,
        streaming: false,
      },
    },
  ];

  const idleRaw = makeRawBotShell({ id: threadId, status: "completed", activeRunId: null });
  const shellAtom = Atom.make<EnvironmentThreadShell | null>(presentThreadShell(envId, idleRaw));
  const projectionAtom = Atom.make<EnvironmentThreadStructure | null>(
    makeBotProjection({ rawShell: idleRaw, runStatus: "completed" }),
  );
  const visibleItemsAtom = Atom.make<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>(rows);
  const historyAtom = Atom.make<ThreadHistoryMeta>(EMPTY_THREAD_HISTORY_META);

  await using stack = new AsyncDisposableStack();
  stack.use(vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadShells, "threadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadDetails, "quietThreadAtom").mockReturnValue(projectionAtom));
  provideTimelineRows(stack, visibleItemsAtom);
  stack.use(vi.spyOn(environmentThreadDetails, "historyAtom").mockReturnValue(historyAtom));
  stack.use(vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(NULL_CONFIG_ATOM));
  stack.use(vi.spyOn(serverEnvironment, "settingsValueAtom").mockReturnValue(NULL_SETTINGS_ATOM));

  const registry = createComposerRegistry();
  stack.defer(() => registry.dispose());

  const noop = () => {};
  const listRef = { current: null };
  const fadeRef = { current: NO_FLOATING_BOT_FEED_FADE };

  await page.viewport(960, 620);
  await using screen = await render(
    <RegistryContext value={registry}>
      <div className="flex gap-6 bg-background p-4">
        <div
          data-testid="surface-pane"
          className="flex h-[540px] w-[520px] flex-col border border-border bg-background"
        >
          <BotCleanFeed
            threadDetailRef={threadRef}
            entriesInput={{ optimisticMessages: [] }}
            draftEntries={null}
            activeThreadKey={threadKey}
            syncing={false}
            detailLoading={false}
            isWorking={false}
            listRef={listRef}
            latestRun={null}
            turnDiffSummaries={[]}
            routeThreadKey={threadKey}
            onOpenThread={noop}
            supportsConversationRollback={false}
            onRevertToTurnCount={noop}
            isRevertingCheckpoint={false}
            onImageExpand={noop}
            activeThreadEnvironmentId={envId}
            markdownCwd={undefined}
            resolvedTheme="light"
            timestampFormat="24-hour"
            workspaceRoot={undefined}
            runs={[]}
            anchorMessageId={null}
            onAnchorReady={noop}
            onAnchorSizeChanged={noop}
            contentInsetEndAdjustment={0}
            onIsAtEndChange={noop}
            liveFollowEnabled
            emptyPlaceholderInset={0}
          />
        </div>
        <div
          data-testid="surface-floating"
          className="flex h-[540px] w-[360px] flex-col rounded-2xl border border-border bg-muted/40 p-3"
        >
          <FloatingBotFeed
            threadRef={threadRef}
            open
            desktopPanel={false}
            optimisticMessages={[]}
            working={false}
            onPruneOptimisticMessages={noop}
            onExpandImage={noop}
            onOpenFile={noop}
            fadeRef={fadeRef}
            onGeometryChange={noop}
            onGeometryFrame={noop}
          />
        </div>
      </div>
    </RegistryContext>,
  );

  const rectsOverlap = (a: DOMRect, b: DOMRect) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

  for (const surfaceId of ["surface-pane", "surface-floating"] as const) {
    const surface = screen.container.querySelector<HTMLElement>(`[data-testid="${surfaceId}"]`)!;
    const bubbles = await vi.waitFor(() => {
      const found = [
        ...surface.querySelectorAll<HTMLElement>('[data-slot="floating-bot-assistant-bubble"]'),
      ];
      expect(found).toHaveLength(4);
      return found;
    });

    // 1. Plain assistant_message stays hidden, while the send_to_user baseline bubble has no emotion dot.
    expect(surface.textContent).not.toContain(hiddenPlainReplyText);
    expect(bubbles[0]!.querySelector('[data-slot="bot-emotion-dot"]')).toBeNull();
    const plainBubbleRect = bubbles[0]!.getBoundingClientRect();
    const plainBodyRect = bubbles[0]!
      .querySelector<HTMLElement>(".chat-markdown")!
      .getBoundingClientRect();
    const expectedLeftInset = plainBodyRect.left - plainBubbleRect.left;

    // 2. Every bubble with botMessage keeps the exact same left inset as the plain assistant bubble
    //    and places the dot without overlapping either the message body or the copy button.
    const expectedDots = [
      { index: 1, emotion: "concerned", finalText: "final: false" },
      { index: 2, emotion: "apologetic", finalText: "final: true" },
      { index: 3, emotion: "happy", finalText: "final: true" },
    ] as const;

    for (const { index, emotion, finalText } of expectedDots) {
      const bubble = bubbles[index]!;
      const dot = bubble.querySelector<HTMLButtonElement>('[data-slot="bot-emotion-dot"]');
      expect(dot).not.toBeNull();
      expect(dot!.dataset.botEmotion).toBe(emotion);
      expect(dot!.getAttribute("aria-label")).toContain(emotion);
      expect(dot!.getAttribute("aria-expanded")).toBe("false");

      const bubbleRect = bubble.getBoundingClientRect();
      const bodyEl = bubble.querySelector<HTMLElement>(".chat-markdown")!;
      const bodyRect = bodyEl.getBoundingClientRect();
      const dotRect = dot!.getBoundingClientRect();
      const copyButton = bubble.querySelector<HTMLButtonElement>(
        'button[aria-label="Copy message"]',
      )!;
      const copyRect = copyButton.getBoundingClientRect();

      expect(Math.abs(bodyRect.left - bubbleRect.left - expectedLeftInset)).toBeLessThanOrEqual(1);
      expect(rectsOverlap(dotRect, bodyRect)).toBe(false);
      expect(rectsOverlap(dotRect, copyRect)).toBe(false);

      // Mid-turn update keeps muted body treatment while keeping dot accessible.
      if (index === 1) {
        expect(bodyEl.parentElement?.className).toContain("opacity-80");
      }

      // Clicking opens the inspector without stretching the bubble or shifting the dot button.
      await userEvent.click(dot!);
      await vi.waitFor(() => {
        expect(dot!.getAttribute("aria-expanded")).toBe("true");
        const inspectors = surface.querySelectorAll('[data-slot="bot-emotion-inspector"]');
        expect(inspectors).toHaveLength(1);
        expect(inspectors[0]!.textContent).toContain("send_message");
        expect(inspectors[0]!.textContent).toContain(`emotion: ${emotion}`);
        expect(inspectors[0]!.textContent).toContain(finalText);
      });

      const bubbleRectAfter = bubble.getBoundingClientRect();
      const dotRectAfter = dot!.getBoundingClientRect();
      expect(Math.abs(bubbleRectAfter.width - bubbleRect.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(dotRectAfter.left - dotRect.left)).toBeLessThanOrEqual(1);

      // Keyboard toggle closes the inspector from the focused dot button.
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() => {
        expect(dot!.getAttribute("aria-expanded")).toBe("false");
        expect(surface.querySelectorAll('[data-slot="bot-emotion-inspector"]')).toHaveLength(0);
      });
    }
  }
});

it("dims only the conversation history when the desktop floating bot loses focus, undims it on hover without raising it, raises it on a press, moves from every empty spot of its box, and keeps concentric rounded corners", async () => {
  const idleRaw = makeRawBotShell({ status: "completed", activeRunId: null });
  const shellAtom = Atom.make<EnvironmentThreadShell | null>(
    presentThreadShell(ENVIRONMENT_ID, idleRaw),
  );
  const projectionAtom = Atom.make<EnvironmentThreadStructure | null>(
    makeBotProjection({ rawShell: idleRaw, runStatus: "completed" }),
  );
  const visibleItemsAtom = Atom.make<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>(
    makeBotConversationItems(BOT_THREAD_REF, 2),
  );
  const historyAtom = Atom.make<ThreadHistoryMeta>(EMPTY_THREAD_HISTORY_META);
  const nullSyncStatusAtom = Atom.make(null);

  const hideFloatingBot = vi.fn(() => Promise.resolve());
  const setFloatingBotFrame = vi.fn();
  const setFloatingBotMouseMode = vi.fn();
  const setFloatingBotGesture = vi.fn();
  const showFloatingBot = vi.fn(() => Promise.resolve("none" as const));

  await using stack = new AsyncDisposableStack();
  stack.use(
    stubGlobal("desktopBridge", {
      getClientSettings: () => Promise.resolve(null),
      getSystemLocale: () => "en-US",
      getLocalEnvironmentEnabled: () => false,
      getLocalEnvironmentBootstraps: () => [],
      hideFloatingBot,
      setFloatingBotFrame,
      setFloatingBotMouseMode,
      setFloatingBotGesture,
      showFloatingBot,
    }),
  );
  stack.use(vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadShells, "threadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadDetails, "quietThreadAtom").mockReturnValue(projectionAtom));
  provideTimelineRows(stack, visibleItemsAtom);
  stack.use(vi.spyOn(environmentThreadDetails, "historyAtom").mockReturnValue(historyAtom));
  stack.use(
    vi
      .spyOn(environmentSession, "sessionStateAtom")
      .mockReturnValue(
        AUTHENTICATED_SESSION_ATOM as ReturnType<typeof environmentSession.sessionStateAtom>,
      ),
  );
  stack.use(vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(NULL_CONFIG_ATOM));
  stack.use(vi.spyOn(serverEnvironment, "settingsValueAtom").mockReturnValue(NULL_SETTINGS_ATOM));
  stack.use(vi.spyOn(botSync, "statusValueAtom").mockReturnValue(nullSyncStatusAtom as never));

  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(providersByEnvironmentIgnoringCheckedAtAtom, new Map()),
      Atom.initialValue(primaryServerKeybindingsAtom, []),
      Atom.initialValue(botTargetAtom, {
        environmentId: ENVIRONMENT_ID,
        threadId: BOT_THREAD_ID,
      }),
      Atom.initialValue(botMachinesAtom, [
        { environmentId: ENVIRONMENT_ID, state: null, paired: false, selectable: true },
      ]),
      Atom.initialValue(botWorkspaceRootAtom(ENVIRONMENT_ID), "/bot"),
    ],
  });
  registry.mount(providersByEnvironmentIgnoringCheckedAtAtom);
  registry.mount(primaryServerKeybindingsAtom);
  registry.mount(botTargetAtom);
  registry.mount(botMachinesAtom);
  registry.mount(botWorkspaceRootAtom(ENVIRONMENT_ID));
  stack.defer(() => registry.dispose());

  const surface: FloatingBotSurface = {
    ...floatingBotLayer(stack, "floating-bot-history"),
    dock: floatingBotLayer(stack, "floating-bot-opacity-frame"),
  };
  const childWindow = surface.window;
  const dockWindow = surface.dock.window;
  stack.defer(() => {
    useFloatingBotStore.setState({
      open: false,
      mounted: false,
      surface: null,
      expanded: false,
      composerOnly: false,
      workOpen: false,
      workAutoWidened: false,
      workAutoHeightened: false,
      stash: null,
    });
    useComposerDraftStore.getState().clearComposerContent(BOT_THREAD_REF);
  });

  useComposerDraftStore.getState().clearComposerContent(BOT_THREAD_REF);
  useFloatingBotStore.setState({
    open: true,
    mounted: true,
    expanded: true,
    composerOnly: false,
    workOpen: false,
    workAutoWidened: false,
    workAutoHeightened: false,
    surface,
    stash: null,
  });

  await using _screen = await render(
    <RegistryContext value={registry}>
      <FloatingBotHost />
    </RegistryContext>,
    { router: "/" },
  );

  const readNodes = () => {
    const airStack = childWindow.document.querySelector<HTMLElement>(
      '[data-slot="floating-bot-air-stack"]',
    );
    const feedReveal = childWindow.document.querySelector<HTMLElement>(
      '[data-slot="floating-bot-feed"]',
    );
    const composer = dockWindow.document.querySelector<HTMLElement>(
      '[data-slot="floating-bot-composer"]',
    );
    const outline = childWindow.document.querySelector<HTMLElement>(".floating-bot-box-outline");
    return { airStack, feedReveal, composer, outline };
  };

  await vi.waitFor(() => {
    const { airStack, feedReveal, composer, outline } = readNodes();
    expect(airStack).not.toBeNull();
    expect(feedReveal).not.toBeNull();
    expect(composer).not.toBeNull();
    expect(outline).not.toBeNull();
    expect(Number.parseFloat(childWindow.getComputedStyle(airStack!).opacity)).toBeCloseTo(1, 2);
  });

  const { airStack, feedReveal, composer, outline } = readNodes();
  const lastGlassFrame = () => {
    const calls = setFloatingBotFrame.mock.calls;
    return calls[calls.length - 1]?.[0];
  };

  // Concentric bottom-left corner geometry: 20px composer radius + 6px outline inset = 26px outline,
  // with no separate CSS outline path doubling the border curve.
  expect(dockWindow.getComputedStyle(composer!).borderBottomLeftRadius).toBe("20px");
  expect(childWindow.getComputedStyle(outline!).borderBottomLeftRadius).toBe("26px");
  expect(childWindow.getComputedStyle(outline!).outlineStyle).toBe("none");

  // Active focused state starts at full opacity for both history and composer.
  expect(airStack!.hasAttribute("data-history-inactive")).toBe(false);
  expect(Number.parseFloat(childWindow.getComputedStyle(feedReveal!).opacity)).toBeCloseTo(1, 2);
  expect(Number.parseFloat(dockWindow.getComputedStyle(composer!).opacity)).toBeCloseTo(1, 2);

  // Losing focus with no pointer inside dims only the conversation history and bubble glass rects.
  const ChildFocusEvent = (childWindow as Window & typeof globalThis).FocusEvent;
  const ChildPointerEvent = (childWindow as Window & typeof globalThis).PointerEvent;
  childWindow.dispatchEvent(new ChildFocusEvent("blur"));
  expect(airStack!.hasAttribute("data-history-inactive")).toBe(true);

  await vi.waitFor(() => {
    expect(Number.parseFloat(childWindow.getComputedStyle(feedReveal!).opacity)).toBeCloseTo(
      FLOATING_BOT_INACTIVE_HISTORY_OPACITY,
      2,
    );
  });
  expect(Number.parseFloat(dockWindow.getComputedStyle(composer!).opacity)).toBeCloseTo(1, 2);
  const dimmedFrame = lastGlassFrame();
  expect(dimmedFrame?.historyBehind).toBe(true);
  expect(dimmedFrame?.dockRect?.opacity).toBe(1);
  expect(childWindow.document.querySelector('[data-slot="floating-bot-composer"]')).toBeNull();
  expect(dimmedFrame?.feedRects.length).toBeGreaterThan(0);
  expect(dimmedFrame?.feedRects[0]?.opacity).toBeCloseTo(FLOATING_BOT_INACTIVE_HISTORY_OPACITY, 2);
  const rows = registry.get(visibleItemsAtom);
  registry.set(visibleItemsAtom, [
    ...rows,
    makeBotReplyRow(BOT_THREAD_REF, "arrived", 12, "A reply while reading", true),
  ]);
  await vi.waitFor(() => {
    expect(childWindow.document.body.textContent).toContain("A reply while reading");
    expect(lastGlassFrame()?.historyBehind).toBe(true);
    expect(readNodes().composer).toBe(composer);
  });
  expect(dimmedFrame?.rects.every((rect: { opacity: number }) => rect.opacity === 1)).toBe(true);

  // Moving the mouse onto the floating window while still blurred undims history immediately, and
  // leaves it behind the other app's windows.
  const composerRect = composer!.getBoundingClientRect();
  dockWindow.document.documentElement.dispatchEvent(
    new ChildPointerEvent("pointerenter", {
      clientX: composerRect.left + 20,
      clientY: composerRect.top + 10,
      buttons: 0,
    }),
  );
  expect(airStack!.hasAttribute("data-history-inactive")).toBe(false);
  expect(Number.parseFloat(childWindow.getComputedStyle(feedReveal!).opacity)).toBeCloseTo(1, 2);
  const hoveredFrame = lastGlassFrame();
  expect(hoveredFrame?.historyBehind).toBe(true);
  expect(hoveredFrame?.feedRects[0]?.opacity).toBe(1);
  expect(hoveredFrame?.backdrop?.cornerRadius).toBe(26);
  // Messages scrolled under the drag bar blur while it shows.
  expect(childWindow.getComputedStyle(feedReveal!).filter).toContain("start-blur");

  // Either system setting hides the native glass, so its islands need the page's own shadow again,
  // and the box that the page fills without native glass turns opaque.
  for (const [name, value] of [
    ["prefers-reduced-transparency", "reduce"],
    ["prefers-contrast", "more"],
  ] as const) {
    await cdp().send("Emulation.setEmulatedMedia", { features: [{ name, value }] });
    useFloatingBotStore.setState({ nativeGlassKind: "liquid" });
    await vi.waitFor(() => expect(airStack!.dataset.nativeGlass).toBe("liquid"));
    expect(dockWindow.getComputedStyle(composer!).boxShadow, name).not.toBe("none");
    useFloatingBotStore.setState({ nativeGlassKind: "none" });
    await vi.waitFor(() => expect(airStack!.dataset.nativeGlass).toBe("none"));
    expect(childWindow.getComputedStyle(outline!).backgroundColor, name).not.toContain("/");
  }
  await cdp().send("Emulation.setEmulatedMedia", { features: [] });

  // While the backdrop shows, the space between and beside the bubbles moves the panel.
  const bubbles = [
    ...childWindow.document.querySelectorAll('[data-floating-glass-rect="bubble"]'),
  ].map((bubble) => bubble.getBoundingClientRect());
  const box = hoveredFrame!.interactiveRect!;
  const [above, below] = bubbles.slice(-2);
  const emptySpots = {
    between: [below!.left + 4, (above!.bottom + below!.top) / 2],
    beside: [(below!.right + box.x + box.width) / 2, (below!.top + below!.bottom) / 2],
    aboveDock: [box.x + 40, (below!.bottom + composerRect.top) / 2],
    edge: [box.x + 4, (above!.top + above!.bottom) / 2],
  };
  setFloatingBotFrame.mockClear();
  for (const [spot, [clientX, clientY]] of Object.entries(emptySpots)) {
    const target = childWindow.document.elementFromPoint(clientX!, clientY!)!;
    const press = { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX, clientY };
    setFloatingBotGesture.mockClear();
    target.dispatchEvent(new ChildPointerEvent("pointermove", { ...press, buttons: 0 }));
    expect(setFloatingBotFrame.mock.calls.every(([frame]) => frame.historyBehind)).toBe(true);
    target.dispatchEvent(new ChildPointerEvent("pointerdown", { ...press, buttons: 1 }));
    await vi.waitFor(() => expect(lastGlassFrame()?.historyBehind, spot).toBe(false));
    // The press takes the focus from the composer, whose window may report that later.
    dockWindow.dispatchEvent(new ChildFocusEvent("blur"));
    target.dispatchEvent(
      new ChildPointerEvent("pointermove", { ...press, buttons: 1, clientX: clientX! + 10 }),
    );
    target.dispatchEvent(new ChildPointerEvent("pointerup", { ...press, buttons: 0 }));
    expect(setFloatingBotGesture.mock.calls, spot).toEqual([["move"], [null]]);
    // The keys went to another app, so the pointer resting here no longer holds it in front.
    await vi.waitFor(() => expect(lastGlassFrame()?.historyBehind, spot).toBe(true));
    setFloatingBotFrame.mockClear();
  }
  expect(setFloatingBotMouseMode).not.toHaveBeenCalledWith("history", "margin");
  dockWindow.document.documentElement.dispatchEvent(
    new ChildPointerEvent("pointerenter", {
      clientX: composerRect.left + 20,
      clientY: composerRect.top + 10,
      buttons: 0,
    }),
  );

  // Measured again under a pointer on the dock, the empty space behind the dock does not count. The
  // mark restyles the whole panel, so a press on a dock button must not set and clear it.
  setFloatingBotFrame.mockClear();
  airStack!.append(childWindow.document.createElement("span"));
  await vi.waitFor(() => expect(setFloatingBotFrame).toHaveBeenCalled());
  expect(airStack!.closest("[data-press-moves]")).toBeNull();

  // Leaving the dock for a place where another app covers the conversation dims history again
  // without touching the composer. Only the dock's window hears that move.
  dockWindow.document.documentElement.dispatchEvent(
    new ChildPointerEvent("pointermove", {
      bubbles: true,
      clientX: composerRect.left + 20,
      clientY: composerRect.top - 40,
      buttons: 0,
    }),
  );
  expect(airStack!.hasAttribute("data-history-inactive")).toBe(true);
  await vi.waitFor(() => {
    expect(Number.parseFloat(childWindow.getComputedStyle(feedReveal!).opacity)).toBeCloseTo(
      FLOATING_BOT_INACTIVE_HISTORY_OPACITY,
      2,
    );
  });
  expect(Number.parseFloat(dockWindow.getComputedStyle(composer!).opacity)).toBeCloseTo(1, 2);

  // Clicking into the composer and typing works cleanly and restores active history opacity,
  // and closing via the X button still hides the panel cleanly.
  const frameEditor = page
    .frameLocator(page.getByTestId("floating-bot-opacity-frame"))
    .getByRole("textbox", { name: "Message Bot" });
  await frameEditor.click();
  dockWindow.dispatchEvent(new ChildFocusEvent("focus"));
  expect(airStack!.hasAttribute("data-history-inactive")).toBe(false);
  expect(Number.parseFloat(childWindow.getComputedStyle(feedReveal!).opacity)).toBeCloseTo(1, 2);
  await userEvent.type(frameEditor, "still typing cleanly");
  await vi.waitFor(() => {
    expect(useComposerDraftStore.getState().getComposerDraft(BOT_THREAD_REF)?.prompt).toBe(
      "still typing cleanly",
    );
  });

  // A press on the conversation takes the keys from the composer's window. Moving the panel gives
  // them back, and a press on a message selects its text and keeps them.
  const pressConversation = (clientX: number, clientY: number) => {
    const target = childWindow.document.elementFromPoint(clientX, clientY)!;
    const press = { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX, clientY };
    setFloatingBotGesture.mockClear();
    showFloatingBot.mockClear();
    dockWindow.dispatchEvent(new ChildFocusEvent("blur"));
    childWindow.dispatchEvent(new ChildFocusEvent("focus"));
    target.dispatchEvent(new ChildPointerEvent("pointerdown", { ...press, buttons: 1 }));
    target.dispatchEvent(
      new ChildPointerEvent("pointermove", { ...press, buttons: 1, clientX: clientX + 10 }),
    );
    target.dispatchEvent(new ChildPointerEvent("pointerup", { ...press, buttons: 0 }));
    return {
      moved: setFloatingBotGesture.mock.calls.length > 0,
      composerGetsKeys: showFloatingBot.mock.calls.length > 0,
    };
  };
  const [besideX, besideY] = emptySpots.beside;
  expect(pressConversation(besideX!, besideY!)).toEqual({ moved: true, composerGetsKeys: true });
  dockWindow.dispatchEvent(new ChildFocusEvent("focus"));
  const message = [...childWindow.document.querySelectorAll('[data-floating-glass-rect="bubble"]')]
    .at(-1)!
    .getBoundingClientRect();
  expect(pressConversation(message.left + 20, (message.top + message.bottom) / 2)).toEqual({
    moved: false,
    composerGetsKeys: false,
  });

  const closeButton = dockWindow.document.querySelector<HTMLButtonElement>(
    '[data-slot="floating-bot-composer"] button[aria-label="Close bot"]',
  );
  expect(closeButton).not.toBeNull();
  closeButton!.click();
  expect(useFloatingBotStore.getState().open).toBe(false);
  await vi.waitFor(() => {
    expect(hideFloatingBot).toHaveBeenCalled();
    expect(useFloatingBotStore.getState().mounted).toBe(false);
  });
});

/** The bot at work, with a message that was sent later but waits behind another one. */
function mockBotQueue(stack: AsyncDisposableStack) {
  const base = makeBotProjection({});
  const [activeRun] = base.projection.runs;
  const [firstMessage] = base.projection.messages;
  const queued = (id: string, ordinal: number, queuePosition: number) => ({
    run: {
      ...activeRun!,
      id: RunId.make(`run-${id}`),
      ordinal,
      queuePosition,
      userMessageId: MessageId.make(`message-${id}`),
      status: "queued" as const,
      startedAt: null,
    },
    message: {
      ...firstMessage!,
      id: MessageId.make(`message-${id}`),
      runId: RunId.make(`run-${id}`),
      text: `${id} text`,
    },
  });
  const structureWith = (
    entries: ReadonlyArray<ReturnType<typeof queued>>,
  ): EnvironmentThreadStructure => ({
    ...base,
    projection: {
      ...base.projection,
      runs: [
        { ...activeRun!, activeAttemptId: RunAttemptId.make("bot-attempt") },
        ...entries.map(({ run }) => run),
      ],
      messages: [firstMessage!, ...entries.map(({ message }) => message)],
      providerTurns: [
        {
          id: ProviderTurnId.make("bot-turn"),
          providerThreadId: ProviderThreadId.make("bot-provider-thread"),
          nodeId: NodeId.make("bot-node"),
          runAttemptId: RunAttemptId.make("bot-attempt"),
          nativeTurnRef: null,
          ordinal: 1,
          status: "running",
          startedAt: AT,
          completedAt: null,
        },
      ],
    },
  });
  const later = queued("later", 2, 2);
  const sooner = queued("sooner", 3, 1);
  const shellAtom = Atom.make<EnvironmentThreadShell | null>(makeBotShell());
  const projectionAtom = Atom.make<EnvironmentThreadStructure | null>(
    structureWith([later, sooner]),
  );
  const structureValueOf = Atom.family((select: (structure: ThreadStructure | null) => unknown) =>
    Atom.make((get) => select(get(projectionAtom)?.projection ?? null)),
  );

  stack.use(vi.spyOn(environmentThreadShells, "quietThreadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadShells, "threadShellAtom").mockReturnValue(shellAtom));
  stack.use(vi.spyOn(environmentThreadDetails, "quietThreadAtom").mockReturnValue(projectionAtom));
  stack.use(
    vi
      .spyOn(environmentThreadDetails, "structureValueAtom")
      .mockImplementation((_ref, select) => structureValueOf(select) as never),
  );
  provideTimelineRows(
    stack,
    Atom.make<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>(
      makeBotConversationItems(BOT_THREAD_REF, 1),
    ),
  );
  stack.use(
    vi
      .spyOn(environmentThreadDetails, "historyAtom")
      .mockReturnValue(Atom.make<ThreadHistoryMeta>(EMPTY_THREAD_HISTORY_META)),
  );
  stack.use(
    vi
      .spyOn(environmentSession, "sessionStateAtom")
      .mockReturnValue(
        AUTHENTICATED_SESSION_ATOM as ReturnType<typeof environmentSession.sessionStateAtom>,
      ),
  );
  stack.use(vi.spyOn(serverEnvironment, "configValueAtom").mockReturnValue(NULL_CONFIG_ATOM));
  stack.use(vi.spyOn(serverEnvironment, "settingsValueAtom").mockReturnValue(NULL_SETTINGS_ATOM));
  stack.use(vi.spyOn(botSync, "statusValueAtom").mockReturnValue(Atom.make(null) as never));
  const done = () => Effect.succeed({ sequence: 1 }) as never;
  const promote = stack.use(
    vi.spyOn(threadEnvironment.promoteQueuedRun, "run").mockImplementation(done),
  );
  const save = stack.use(vi.spyOn(threadEnvironment.editQueuedRun, "run").mockImplementation(done));
  const cancel = stack.use(
    vi.spyOn(threadEnvironment.cancelQueuedRun, "run").mockImplementation(done),
  );
  return { later, sooner, promote, save, cancel, clearQueue: structureWith([]), projectionAtom };
}

it("lists the messages that wait in the floating bot, in their order, and sends and removes them", async () => {
  await using stack = new AsyncDisposableStack();
  stack.use(
    stubGlobal("desktopBridge", {
      getClientSettings: () => Promise.resolve(null),
      getSystemLocale: () => "en-US",
      getLocalEnvironmentEnabled: () => false,
      getLocalEnvironmentBootstraps: () => [],
    }),
  );
  const { later, sooner, promote, cancel, clearQueue, projectionAtom } = mockBotQueue(stack);

  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(providersByEnvironmentIgnoringCheckedAtAtom, new Map()),
      Atom.initialValue(primaryServerKeybindingsAtom, []),
      Atom.initialValue(
        botTargetAtom,
        { environmentId: ENVIRONMENT_ID, threadId: BOT_THREAD_ID },
        {
          skipInitialRun: true,
        },
      ),
      Atom.initialValue(botMachinesAtom, [
        { environmentId: ENVIRONMENT_ID, state: null, paired: false, selectable: true },
      ]),
      Atom.initialValue(botWorkspaceRootAtom(ENVIRONMENT_ID), "/bot"),
    ],
  });
  registry.mount(providersByEnvironmentIgnoringCheckedAtAtom);
  registry.mount(primaryServerKeybindingsAtom);
  registry.mount(botTargetAtom);
  registry.mount(botMachinesAtom);
  registry.mount(botWorkspaceRootAtom(ENVIRONMENT_ID));
  stack.defer(() => registry.dispose());
  // The message the floating bot sent itself, which the server has put in the queue.
  void floatingBotOutbox.enqueue(
    registry,
    scopedThreadKey(BOT_THREAD_REF),
    {
      id: later.message.id,
      text: "later text",
      attachments: [],
      createdAt: "2026-12-20T07:01:00Z",
    },
    () => Promise.resolve(null),
  );

  useFloatingBotStore.setState({ open: true, mounted: true, surface: null, composerOnly: false });
  stack.defer(() => useFloatingBotStore.setState({ open: false, mounted: false }));
  await using _screen = await render(
    <RegistryContext value={registry}>
      <FloatingBotHost />
    </RegistryContext>,
    { router: "/" },
  );

  const rows = page.getByRole("list").getByRole("listitem");
  await expect.element(rows.nth(1)).toBeVisible();
  expect(rows.elements().map((row) => row.querySelector("p")?.textContent)).toEqual([
    "sooner text",
    "later text",
  ]);
  await expect.element(page.getByText("later text")).toBeVisible();

  await rows.nth(1).getByRole("button", { name: "Send now" }).click();
  await vi.waitFor(() =>
    expect(promote.mock.calls.at(-1)?.[1].input).toMatchObject({ queuedRunId: later.run.id }),
  );

  // Off a Mac, only an empty composer leaves Ctrl+Enter to the queue.
  stack.use(vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64"));
  await page.getByRole("textbox", { name: "Message Bot" }).click();
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  await vi.waitFor(() =>
    expect(promote.mock.calls.at(-1)?.[1].input).toMatchObject({ queuedRunId: sooner.run.id }),
  );

  await rows.nth(0).getByRole("button", { name: "Remove queued message" }).click();
  await vi.waitFor(() =>
    expect(cancel.mock.calls.at(-1)?.[1].input).toMatchObject({ runId: sooner.run.id }),
  );

  registry.set(projectionAtom, clearQueue);
  await expect.element(page.getByText("sooner text")).not.toBeInTheDocument();
});

it("edits a message that waits in the floating bot's composer, and then shows the draft again", async () => {
  await using stack = new AsyncDisposableStack();
  const { sooner, save } = mockBotQueue(stack);
  const drafts = useComposerDraftStore.getState();
  drafts.clearComposerContent(BOT_THREAD_REF);
  drafts.setPrompt(BOT_THREAD_REF, "my own draft");
  stack.defer(() => useComposerDraftStore.getState().clearComposerContent(BOT_THREAD_REF));
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <FloatingBotQueuedMessages
        threadRef={BOT_THREAD_REF}
        keybindings={[]}
        queueRef={null}
        onExpandImage={() => {}}
        onFocusComposer={() => {}}
        onError={() => {}}
      />
      <FloatingBotComposerHarness threadRef={BOT_THREAD_REF} onError={() => {}} />
    </AppAtomRegistryProvider>,
    { router: "/" },
  );

  const editor = page.getByRole("textbox", { name: "Message Bot" });
  await expect.element(editor).toHaveTextContent("my own draft");
  await page.getByRole("button", { name: "Edit queued message" }).first().click();
  await expect.element(editor).toHaveTextContent("sooner text");
  await editor.click();
  await userEvent.keyboard("{End}, changed{Enter}");
  await vi.waitFor(() =>
    expect(save.mock.calls.at(-1)?.[1].input).toMatchObject({
      runId: sooner.run.id,
      text: "sooner text, changed",
    }),
  );
  await expect.element(editor).toHaveTextContent("my own draft");
});
