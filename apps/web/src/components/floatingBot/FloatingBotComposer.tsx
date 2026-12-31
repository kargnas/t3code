import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { ComposerAttachmentInsertion } from "@t3tools/client-runtime/composer-editor/attachment-insertion";
import {
  type ComposerContextReference,
  collectInlineContextIds,
  inlineContextReferenceReplacement,
} from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { resolveProviderSkillsForCwd } from "@t3tools/client-runtime/providerSkills";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { withReplyReference } from "@t3tools/client-runtime/message-reply";
import {
  type BotComposerPendingMessage,
  resolveBotComposerSendState,
} from "@t3tools/client-runtime/state/bot";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { threadSupportsProviderHandoff } from "@t3tools/client-runtime/state/thread-workflows";

import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import {
  createModelSelection,
  formatModelSlugName,
  normalizeSelectionOptions,
} from "@t3tools/shared/model";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import * as Option from "effect/Option";
import { msg, useGT, useMessages } from "gt-react";
import { ArrowUpIcon, CheckIcon, ChevronDownIcon, PaperclipIcon, SquareIcon } from "lucide-react";
import {
  type DragEvent as ReactDragEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  type ComposerTrigger,
  collapseExpandedComposerCursor,
  detectComposerTrigger,
  extendReplacementRangeForTrailingSpace,
  replaceTextRange,
} from "../../composer-logic";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  composerFileNeedsReattach,
  composerTargetKey,
  useComposerDraftStore,
  useComposerThreadDraft,
} from "../../composerDraftStore";
import {
  getFloatingBotHeadroom,
  setFloatingBotComposerOnly,
  subscribeFloatingBotHeadroom,
} from "../../floatingBotStore";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useTheme } from "../../hooks/useTheme";
import {
  readAttachmentUpload,
  releaseAttachmentUpload,
  releaseDraftAttachment,
  releaseDraftAttachments,
  retryAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { buildMessageContext } from "../../lib/composerContextRecords";
import { FLOATING_BOT_DOCK_SELECTOR } from "../../lib/floatingBotSpring";
import { observeResize } from "../../lib/observeResize";
import { isElementOfAnyWindow } from "../../lib/ownerWindow";
import { filterTerminalContextsWithText } from "../../lib/terminalContext";
import { cn, newMessageId } from "../../lib/utils";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import { isProviderInstancePickerReady, providerInstanceEntriesFor } from "../../providerInstances";
import type { PendingUserInput } from "../../session-logic";
import { floatingBotOutbox } from "../../state/bot";
import { useProject, useQuietThreadProjection, useQuietThreadShell } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  startComposerTurn,
  threadEnvironment,
} from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { isVideoAttachment, type ChatFileAttachment } from "../../types";
import {
  boundAttachmentIds,
  optimisticMessageAttachments,
  snapshotComposerSend,
  withMessageContext,
} from "../ChatView.logic";
import {
  ComposerContextActionsContext,
  composerContextRecordsFromDraft,
} from "../composerContextPresentation";
import {
  type ComposerPromptEditorHandle,
  type ComposerPromptEditorProps,
  ComposerPromptEditorTiptap,
} from "../ComposerPromptEditorTiptap";
import { prepareTurnAttachments } from "../chat/chatViewSend";
import {
  clipboardHtmlImageContent,
  clipboardImageNotReady,
  composerOtherFilesForPresentation,
  environmentFileUploadLimit,
  fileAttachmentCapabilityBlockReason,
  fileAttachmentStagingLimit,
  imagesToAttachBesidePastedText,
  isPreviewableComposerVideo,
  shouldHandleComposerAttachmentPaste,
} from "../chat/composerAttachmentFiles";
import {
  ComposerAttachInput,
  ComposerAttachmentFileList,
  ComposerAttachmentMediaRow,
  ComposerFilePreviewDialog,
  ComposerQueuedAttachmentRow,
} from "../chat/ComposerAttachmentStrip";
import {
  reconcileAttachmentContextReferences,
  useRetainedContextPayloads,
} from "../chat/composerContextUndo";
import {
  ComposerCommandMenu,
  type ComposerCommandItem,
  composerSuggestionOptionId,
} from "../chat/ComposerCommandMenu";
import { DeferredComposerCommandMenuLayer } from "../chat/ComposerCommandMenuLayer";
import {
  createComposerMenuHighlight,
  resolveComposerMenuActiveItemId,
  useComposerMenuActiveItemId,
} from "../chat/composerMenuHighlight";
import {
  buildAttachmentVideoPreview,
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "../chat/ExpandedImagePreview";
import { BotReplyDraft } from "../chat/MessageReply";
import {
  countPreparingComposerImages,
  usePreparingComposerImages,
} from "../chat/preparingComposerImages";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { isQueuedFileAttachment, isQueuedImageAttachment } from "../chat/queuedMessageEdit";
import { useComposerAttachmentIntake } from "../chat/useComposerAttachmentIntake";
import { skillMenuItems } from "../chat/useComposerMenuItems";
import { useComposerTriggerState } from "../chat/useComposerTriggerState";
import { useDraftAttachmentSync } from "../chat/useDraftAttachmentSync";
import { useProviderWorkspaceSnapshotRefresh } from "../chat/useProviderWorkspaceSnapshotRefresh";
import { splitTransferredFiles } from "../chat/workspaceFileDrop";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { FLOATING_BOT_DOCK_DRAG_CLASS, type FloatingBotDockDragHandlers } from "./FloatingBotDock";
import { useFloatingBotQueuedEdit } from "./FloatingBotQueuedMessages";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerProviderSkill } from "@t3tools/contracts/server";

const EMPTY_PROVIDERS: ReadonlyArray<never> = [];
const NO_SKILLS: ReadonlyArray<ServerProviderSkill> = [];
const NO_SKILL_ITEMS: ComposerCommandItem[] = [];
const SKILL_MENU_KEYS = new Set(["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"]);
const NO_PENDING_USER_INPUTS: ReadonlyArray<PendingUserInput> = [];
const NO_IDS: ReadonlyArray<string> = [];
const NO_QUEUED_ATTACHMENTS: ReadonlyArray<never> = [];
const NO_SNAP_SHOT_ANIMATIONS: ReadonlyArray<never> = [];
const NOT_REVERTING_CHECKPOINT: RefObject<boolean> = { current: false };
const NO_PASTE_AS_TEXT_SHORTCUT = () => true;

function ignoreContextAction(): void {}

const subscribeToNothing = () => () => {};

/** The `$skill` word at the caret: the only suggestion list the dock offers. */
function skillTriggerAt(text: string, expandedCursor: number): ComposerTrigger | null {
  const trigger = detectComposerTrigger(text, expandedCursor);
  return trigger?.kind === "skill" && text[trigger.rangeStart] !== ":" ? trigger : null;
}

function skillSearchKey(trigger: ComposerTrigger): string {
  return trigger.query.trim().toLowerCase();
}

function modelSelectionKey(selection: ModelSelection): string {
  return `${selection.instanceId}::${selection.model}`;
}

export function FloatingBotComposer({
  threadRef,
  status,
  editorRef,
  draggable,
  dragHandlers,
  suggestionsHidden = false,
  suggestionsTop,
  menu,
  workToggle,
  closeButton,
  onExpandImage,
  onOpenFile,
  onError,
  onGeometryChange,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly status: ThreadListStatus | null;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly draggable: boolean;
  readonly dragHandlers: FloatingBotDockDragHandlers;
  /** The panel is closed, stashed or covered, so its suggestion list must not show. */
  readonly suggestionsHidden?: boolean;
  /** The y in the dock's window the suggestion list stays below: the box's top and its drag bar. */
  readonly suggestionsTop?: number;
  readonly menu: ReactNode;
  readonly workToggle?: ReactNode;
  readonly closeButton: ReactNode;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
  readonly onOpenFile: (file: ChatFileAttachment) => void;
  readonly onError: (message: string) => void;
  readonly onGeometryChange: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const { resolvedTheme } = useTheme();
  const environmentId = threadRef.environmentId;
  const threadKey = scopedThreadKey(threadRef);
  const optimisticMessages = useAtomValue(floatingBotOutbox.messagesAtom(threadKey));
  const queuedEdit = useFloatingBotQueuedEdit(threadRef, onError);
  const { draftTarget, isEditing: isEditingQueued } = queuedEdit;
  const draftTargetKey = composerTargetKey(draftTarget);
  const shell = useQuietThreadShell(threadRef);
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const providers = useEnvironmentProviders().get(environmentId) ?? EMPTY_PROVIDERS;
  const settings = useEnvironmentSettings(environmentId);
  const uploadsByImageId = useAttachmentUploadStore((store) => store.uploadsByImageId);

  // The draft the main window's composer shows for this thread: one text, one set of attachments.
  const draft = useComposerThreadDraft(draftTarget);
  const prompt = draft.prompt;
  const composerImages = draft.images;
  const composerFiles = draft.files;
  const setDraftPrompt = useComposerDraftStore((store) => store.setPrompt);
  const addDraftImages = useComposerDraftStore((store) => store.addImages);
  const removeDraftImage = useComposerDraftStore((store) => store.removeImage);
  const addDraftFiles = useComposerDraftStore((store) => store.addFiles);
  const removeDraftFile = useComposerDraftStore((store) => store.removeFile);
  const addDraftPreviewAnnotation = useComposerDraftStore((store) => store.addPreviewAnnotation);
  const removeDraftPreviewAnnotation = useComposerDraftStore(
    (store) => store.removePreviewAnnotation,
  );
  const clearDraftContent = useComposerDraftStore((store) => store.clearComposerContent);
  const setDraftReplyTo = useComposerDraftStore((store) => store.setReplyTo);
  const setDraftModelSelection = useComposerDraftStore((store) => store.setModelSelection);

  const startThreadTurn = useOrchestrationCommand(startComposerTurn, { reportFailure: false });
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const setModelSelection = useOrchestrationCommand(threadEnvironment.setModelSelection, {
    reportFailure: false,
  });

  const islandRef = useRef<HTMLDivElement>(null);
  const [island, setIsland] = useState<HTMLDivElement | null>(null);
  const attachIsland = useStableCallback((node: HTMLDivElement | null) => {
    islandRef.current = node;
    setIsland(node);
  });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modelTriggerRef = useRef<HTMLButtonElement>(null);
  const modelSwitchSeqRef = useRef(0);

  const promptRef = useRef(prompt);
  const composerImagesRef = useRef<ComposerImageAttachment[]>(composerImages);
  const composerFilesRef = useRef<ComposerFileAttachment[]>(composerFiles);
  const promptEnd = () => collapseExpandedComposerCursor(prompt, prompt.length);
  const [cursor, setCursor] = useState(promptEnd);
  // A queued message that opens for editing, or closes, puts another draft in the same editor.
  const [cursorDraftKey, setCursorDraftKey] = useState(draftTargetKey);
  if (cursorDraftKey !== draftTargetKey) {
    setCursorDraftKey(draftTargetKey);
    setCursor(promptEnd());
  }

  const [dragOver, setDragOver] = useState(false);
  const [pendingModel, setPendingModel] = useState<ModelSelection | null>(null);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the prompt ref in step with the committed draft for the attachment intake's async handlers
  useEffect(() => {
    promptRef.current = prompt;
  }, [prompt]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the images ref in step with committed draft images for the attachment intake's async handlers
  useEffect(() => {
    composerImagesRef.current = composerImages;
  }, [composerImages]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the files ref in step with committed draft files for the attachment intake's async handlers
  useEffect(() => {
    composerFilesRef.current = composerFiles;
  }, [composerFiles]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-measures the native glass behind the dock whenever its text or attachment rows change its size
  useEffect(
    () => (island === null ? undefined : observeResize(island, onGeometryChange)),
    [island, onGeometryChange],
  );

  const attachmentUploadsCapabilityKnown = serverConfig !== null;
  const supportsAttachmentUploads = serverConfig !== null;
  const { maxFileAttachmentBytes, indirectRoute } = environmentFileUploadLimit(
    serverConfig,
    Option.getOrNull(usePreparedConnection(environmentId)),
  );
  const fileStagingLimit = fileAttachmentStagingLimit({
    attachmentUploadsCapabilityKnown,
    supportsAttachmentUploads,
    maxFileAttachmentBytes,
  });
  useDraftAttachmentSync({
    attachmentUploadsCapabilityKnown,
    supportsAttachmentUploads,
    maxFileAttachmentBytes,
    canOperateThread: canOperate,
    environmentId,
    attachmentDraftTarget: draftTarget,
    composerImages,
    composerFiles,
  });

  const allPreparingImages = usePreparingComposerImages(draftTargetKey);
  const preparingImages = allPreparingImages.filter((image) => !image.hidden);
  const annotationImageIds = new Set(draft.previewAnnotations.map((annotation) => annotation.id));
  const standaloneImages = composerImages.filter((image) => !annotationImageIds.has(image.id));
  const inlineContextIds = new Set(collectInlineContextIds(prompt));
  const inlineFileIds = new Set(
    composerFiles
      .filter((file) => inlineContextIds.has(toKindScopedComposerContextId("file", file.id)))
      .map((file) => file.id),
  );
  const composerVideos = composerFiles.filter((file) =>
    isPreviewableComposerVideo(file, environmentId),
  );
  const composerOtherFiles = composerOtherFilesForPresentation(
    composerFiles,
    environmentId,
    inlineFileIds,
  );
  const previewFile = composerFiles.find((file) => file.id === previewFileId);
  const queuedAttachments = queuedEdit.editingAttachments ?? NO_QUEUED_ATTACHMENTS;
  // A voice message plays in its chip, so it gets no tile.
  const queuedTiles = queuedAttachments.filter(
    ({ attachment, contextIds }) =>
      contextIds.length === 0 ||
      !isQueuedFileAttachment(attachment) ||
      voiceMessageDuration(attachment) === null,
  );
  const contextRecords = composerContextRecordsFromDraft({
    terminalContexts: draft.terminalContexts,
    reviewComments: draft.reviewComments,
    previewAnnotations: draft.previewAnnotations,
    threadContexts: draft.threadContexts,
    environmentContexts: draft.environmentContexts,
    images: composerImages,
    files: composerFiles,
    existingAttachments: queuedAttachments,
    environmentId,
    uploadsByImageId,
  });
  const retainedContextPayloads = useRetainedContextPayloads(draftTargetKey);

  const activeModelSelection =
    (isEditingQueued
      ? draft.activeProvider && draft.modelSelectionByProvider[draft.activeProvider]
      : pendingModel) ??
    shell?.modelSelection ??
    null;
  const allInstanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    shell?.projectId ?? null,
  );
  const canSwitchProviderInstance = shell === null || threadSupportsProviderHandoff(projection);
  const visibleInstanceEntries = allInstanceEntries
    .filter((entry) => {
      if (!isProviderInstancePickerReady(entry)) return false;
      if (!canSwitchProviderInstance && shell !== null) {
        return entry.instanceId === shell.modelSelection.instanceId;
      }
      return true;
    })
    .map((entry) => ({
      ...entry,
      models: getAppModelOptionsForInstance(
        settings,
        entry,
        activeModelSelection?.instanceId === entry.instanceId ? activeModelSelection.model : null,
        { keepHiddenSelection: true },
      ),
    }))
    .filter((entry) => entry.models.length > 0);

  const activeInstanceEntry = allInstanceEntries.find(
    (entry) => entry.instanceId === activeModelSelection?.instanceId,
  );
  const activeModelMeta = activeInstanceEntry?.models.find(
    (model) => model.slug === activeModelSelection?.model,
  );
  const activeModelLabel =
    activeModelMeta !== undefined
      ? getTriggerDisplayModelName(activeModelMeta, activeInstanceEntry?.driverKind)
      : activeModelSelection !== null
        ? formatModelSlugName(activeModelSelection.model)
        : gt`Model`;

  // The bot's run reads its skills from the thread's folder, so the list is that folder's.
  const project = useProject(
    shell === null ? null : scopeProjectRef(environmentId, shell.projectId),
  );
  const skillCwd = shell?.worktreePath ?? project?.workspaceRoot ?? null;
  const skills =
    activeInstanceEntry === undefined
      ? NO_SKILLS
      : resolveProviderSkillsForCwd(activeInstanceEntry.snapshot, skillCwd);
  const { refresh: refreshSkills, scanning: skillsScanning } = useProviderWorkspaceSnapshotRefresh({
    environmentId,
    gitCwd: skillCwd,
    instanceId: activeInstanceEntry?.instanceId,
  });
  // Starts closed: a draft that ends in a skill name must not open the list as the panel mounts.
  const {
    trigger: skillTrigger,
    setTrigger: setSkillTrigger,
    followCaret: followSkillCaret,
    resolveTrigger: resolveSkillTrigger,
    dismissTrigger: dismissSkillTrigger,
  } = useComposerTriggerState(() => null);
  const [skillHighlight] = useState(createComposerMenuHighlight);
  const skillListId = `${useId()}-skills`;
  const skillItemsFor = (trigger: ComposerTrigger | null) =>
    trigger === null || activeInstanceEntry === undefined
      ? NO_SKILL_ITEMS
      : skillMenuItems(gt, activeInstanceEntry.driverKind, skills, trigger.query);
  const skillItems = skillItemsFor(skillTrigger);
  const skillMenuSearchKey = skillTrigger === null ? null : skillSearchKey(skillTrigger);
  const activeSkillItemId = useComposerMenuActiveItemId(
    skillHighlight,
    skillItems,
    skillMenuSearchKey,
  );
  // No match shows nothing: the empty text of the main composer points at a `/` list the dock lacks.
  // Nor does a trigger whose text went away with its draft.
  const skillMenuShown =
    !suggestionsHidden &&
    skillTrigger !== null &&
    prompt.startsWith(`$${skillTrigger.query}`, skillTrigger.rangeStart) &&
    (skillItems.length > 0 || skillsScanning);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a highlight ends with its list, so the next list opens on its first row
  useLayoutEffect(() => {
    if (!skillMenuShown) skillHighlight.clear();
  }, [skillHighlight, skillMenuShown]);

  // The window grows as the list opens, and its new headroom then moves the box that holds the
  // tooltip of the highlighted row, but not the list. A list mounted again places it anew.
  const skillListHeadroom = useSyncExternalStore(
    skillMenuShown ? subscribeFloatingBotHeadroom : subscribeToNothing,
    () => (skillMenuShown ? getFloatingBotHeadroom() : 0),
  );

  /** The open list as the editor has it now: a key can arrive before React commits the last edit. */
  const readSkillMenu = () => {
    const snapshot = suggestionsHidden ? undefined : editorRef.current?.readSnapshot();
    if (snapshot === undefined) return null;
    const trigger = resolveSkillTrigger(snapshot.value, snapshot.expandedCursor);
    if (trigger === null) return null;
    const items = skillItemsFor(trigger);
    return items.length > 0 || skillsScanning ? { snapshot, trigger, items } : null;
  };

  const selectSkill = useStableCallback((item: ComposerCommandItem) => {
    const open = readSkillMenu();
    if (item.type !== "skill" || open === null) return;
    const { snapshot, trigger } = open;
    const replacement = `$${item.skill.name} `;
    const next = replaceTextRange(
      snapshot.value,
      trigger.rangeStart,
      extendReplacementRangeForTrailingSpace(snapshot.value, trigger.rangeEnd, replacement),
      replacement,
    );
    promptRef.current = next.text;
    setDraftPrompt(draftTarget, next.text);
    setCursor(collapseExpandedComposerCursor(next.text, next.cursor));
    setSkillTrigger(skillTriggerAt(next.text, next.cursor));
    editorRef.current?.focus();
  });
  const dismissSkillMenu = useStableCallback(() => dismissSkillTrigger(skillTrigger));

  const sendState = resolveBotComposerSendState({
    shell,
    projection,
    pendingMessages: optimisticMessages,
  });
  const isWorking = sendState.running;
  const hasInterruptibleRun =
    sendState.running || status === "waiting" || sendState.activeRunId !== null;
  const hasPayload =
    prompt.trim().length > 0 ||
    composerImages.length > 0 ||
    composerFiles.length > 0 ||
    queuedAttachments.length > 0;
  const showStopButton =
    hasInterruptibleRun && !hasPayload && !isEditingQueued && allPreparingImages.length === 0;
  const sendBlockReason =
    fileAttachmentCapabilityBlockReason(
      {
        files: composerFiles,
        environmentId,
        attachmentUploadsCapabilityKnown,
        supportsAttachmentUploads,
        maxFileAttachmentBytes,
        indirectRoute,
      },
      m,
    ) ??
    (composerFiles.some(composerFileNeedsReattach)
      ? gt`Attach the interrupted file again or remove it`
      : null);

  const removeImageFromDraft = (imageId: string) => {
    releaseAttachmentUpload(imageId);
    removeDraftImage(draftTarget, imageId);
  };

  const removeFileFromDraft = (fileId: string) => {
    // Hydrated uploads use persisted attachment ids, not queue keys.
    const file = composerFilesRef.current.find((candidate) => candidate.id === fileId);
    if (file) {
      releaseDraftAttachment(file);
    } else {
      releaseAttachmentUpload(fileId);
    }
    removeDraftFile(draftTarget, fileId);
  };

  const insertAttachmentReferences = (
    references: ReadonlyArray<ComposerContextReference>,
    selection?: { start: number; end: number; keepsCaret?: boolean },
    pendingInsertion?: ComposerAttachmentInsertion,
    focus = true,
  ): boolean => {
    if (references.length === 0) return false;
    if (pendingInsertion?.insert(references)) return true;
    const current = promptRef.current;
    const live = editorRef.current?.readSelectionRange() ?? {
      start: current.length,
      end: current.length,
    };
    const edit = inlineContextReferenceReplacement(current, selection ?? live, references);
    const next = `${current.slice(0, edit.start)}${edit.text}${current.slice(edit.end)}`;
    const keptCaret =
      live.start < edit.end ? live.start : live.start + next.length - current.length;
    promptRef.current = next;
    setDraftPrompt(draftTarget, next);
    setCursor(
      collapseExpandedComposerCursor(
        next,
        selection?.keepsCaret ? keptCaret : edit.start + edit.text.length,
      ),
    );
    if (focus) editorRef.current?.focus();
    return true;
  };

  const countReservedAttachments = () => {
    const live = useComposerDraftStore.getState().getComposerDraft(draftTarget);
    return (
      (live?.images.length ?? 0) +
      (live?.files.length ?? 0) +
      queuedAttachments.length +
      countPreparingComposerImages(draftTargetKey)
    );
  };

  const { addComposerAttachments, removeComposerImage, foldPastedText } =
    useComposerAttachmentIntake({
      isPasteAsTextShortcutTaken: NO_PASTE_AS_TEXT_SHORTCUT,
      activeThreadId: threadRef.threadId,
      activePendingProgress: null,
      activePendingIsResponding: false,
      pendingUserInputs: NO_PENDING_USER_INPUTS,
      supportsQuestionAttachments: false,
      isLiteralPendingAnswer: false,
      projectSelectionRequired: false,
      questionAttachmentTarget: null,
      attachmentTargetKey: draftTargetKey,
      attachmentDraftTarget: draftTarget,
      fileStagingLimit,
      indirectUploadRoute: indirectRoute,
      existingAttachmentNames: queuedAttachments.map(({ attachment }) => attachment.name),
      promptRef,
      composerImagesRef,
      composerFilesRef,
      composerEditorRef: editorRef,
      isRevertingCheckpointRef: NOT_REVERTING_CHECKPOINT,
      setThreadError: (_threadId, error) => {
        if (error !== null) onError(error);
      },
      countReservedAttachments,
      addComposerImage: (image, addition) =>
        addDraftImages(draftTarget, [image], addition ? { addition } : undefined),
      addComposerImagesToDraft: (images, addition) =>
        addDraftImages(draftTarget, images, addition ? { addition } : undefined),
      addComposerFilesToDraft: (files, options) =>
        addDraftFiles(draftTarget, files, { ...options, appendReference: true }),
      removeComposerImageFromDraft: removeImageFromDraft,
      insertAttachmentReferences,
    });

  const handlePromptChange: ComposerPromptEditorProps["onChange"] = (
    nextPrompt,
    nextCursor,
    expandedCursor,
    cursorAdjacentToMention,
    contextIds,
    textChanged,
    fromHistory = false,
  ) => {
    refreshSkills();
    promptRef.current = nextPrompt;
    setDraftPrompt(draftTarget, nextPrompt);
    setCursor(nextCursor);
    if (textChanged) {
      setSkillTrigger(cursorAdjacentToMention ? null : skillTriggerAt(nextPrompt, expandedCursor));
    } else {
      followSkillCaret(nextPrompt, expandedCursor, cursorAdjacentToMention);
    }
    if (contextIds.length === 0 && contextRecords.size === 0) return;
    // A file lives in its chip: deleting the chip removes the file, and undo brings both back.
    const changes = reconcileAttachmentContextReferences({
      referencedContextIds: new Set(contextIds),
      files: composerFiles,
      queuedAttachments,
      removedQueuedAttachments: queuedEdit.removedEditingAttachments,
      fromHistory,
      images: composerImages,
      previewAnnotations: draft.previewAnnotations,
      retained: retainedContextPayloads,
    });
    for (const annotationId of changes.annotationIdsToRemove) {
      removeDraftPreviewAnnotation(draftTarget, annotationId);
    }
    for (const restored of changes.annotationsToRestore) {
      if (restored.image) addDraftImages(draftTarget, [restored.image]);
      addDraftPreviewAnnotation(draftTarget, restored.annotation, { appendReference: false });
    }
    for (const fileId of changes.filesToRemove) {
      removeDraftFile(draftTarget, fileId);
    }
    if (changes.filesToRestore.length > 0) {
      addDraftFiles(draftTarget, changes.filesToRestore, { allowDuplicates: true });
    }
    for (const attachmentId of changes.queuedAttachmentIdsToRemove) {
      queuedEdit.removeEditingAttachment(attachmentId);
    }
    for (const attachment of changes.queuedAttachmentsToRestore) {
      queuedEdit.restoreEditingAttachment(attachment);
    }
  };

  const handleSelectModel = async (instanceId: ProviderInstanceId, modelSlug: string) => {
    const targetEntry = allInstanceEntries.find((entry) => entry.instanceId === instanceId);
    const targetModel = targetEntry?.models.find((model) => model.slug === modelSlug);
    const preservedOptions =
      targetEntry?.driverKind === activeInstanceEntry?.driverKind
        ? activeModelSelection?.options
        : undefined;
    const nextSelection = normalizeSelectionOptions(
      createModelSelection(instanceId, modelSlug, preservedOptions),
      targetEntry?.driverKind,
      targetModel?.capabilities,
    );
    if (isEditingQueued) {
      setDraftModelSelection(draftTarget, nextSelection, { explicit: true, replaceOptions: true });
      return;
    }
    const seq = ++modelSwitchSeqRef.current;
    setPendingModel(nextSelection);
    if (shell !== null && shell.modelSelection.instanceId === instanceId) {
      const result = await setModelSelection({
        environmentId,
        input: { threadId: threadRef.threadId, modelSelection: nextSelection },
      });
      if (seq !== modelSwitchSeqRef.current) return;
      if (result._tag === "Success") {
        setPendingModel(null);
      } else if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setPendingModel(null);
        const detail = thrownErrorMessage(squashAtomCommandFailure(result), m);
        onError(detail ?? m(msg("Could not switch model")));
      }
    }
  };

  const handleInterrupt = async () => {
    if (!canOperate) return;
    const result = await interruptTurn({
      environmentId,
      input: { threadId: threadRef.threadId },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const detail = thrownErrorMessage(squashAtomCommandFailure(result), m);
      onError(detail ?? m(msg("Could not stop response")));
    }
  };

  const handleSend = () => {
    if (!canOperate || shell === null || allPreparingImages.length > 0) return;
    const live = useComposerDraftStore.getState().getComposerDraft(draftTarget) ?? draft;
    if (sendBlockReason !== null) {
      onError(sendBlockReason);
      return;
    }
    if (isEditingQueued) {
      void queuedEdit
        .saveEdit(
          {
            ...live,
            modelSelection: activeModelSelection ?? shell.modelSelection,
            prompt: withReplyReference(live.prompt, live.replyTo),
          },
          (_threadId, error) => {
            if (error !== null) onError(error);
          },
        )
        .then(() => {
          // The composer was inert while it saved, which can take the caret out of it.
          const document = islandRef.current?.ownerDocument;
          document?.defaultView?.requestAnimationFrame(() => {
            if (document.activeElement === document.body) editorRef.current?.focus();
          });
        });
      return;
    }
    const snapshot = snapshotComposerSend({
      prompt: withReplyReference(live.prompt, live.replyTo),
      images: live.images,
      files: live.files,
      terminalContexts: live.terminalContexts,
      sendableTerminalContexts: filterTerminalContextsWithText(live.terminalContexts),
      previewAnnotations: live.previewAnnotations,
      reviewComments: live.reviewComments,
      threadContexts: live.threadContexts,
      environmentContexts: live.environmentContexts,
      replyTo: live.replyTo,
    });
    if (snapshot.draftText.length === 0 && snapshot.attachments.length === 0) return;
    // Records bind attachments by the id each side knows: the local id for the optimistic bubble,
    // the upload id on the wire.
    const buildContext = (attachmentIds: ReadonlyArray<string>) =>
      buildMessageContext({
        terminalContexts: snapshot.terminalContexts,
        reviewComments: snapshot.reviewComments,
        previewAnnotations: snapshot.previewAnnotations,
        threadContexts: snapshot.threadContexts,
        environmentContexts: snapshot.environmentContexts,
        replyTo: snapshot.replyTo,
        attachments: snapshot.attachments.map((attachment, index) => ({
          attachment,
          attachmentId: attachmentIds[index] ?? attachment.id,
        })),
      });

    const messageId = newMessageId();
    const createdAt = new Date().toISOString();
    const optimisticContext = buildContext(snapshot.attachments.map((attachment) => attachment.id));
    const message = {
      id: messageId,
      text: snapshot.messageText,
      attachments: optimisticMessageAttachments(snapshot.attachments),
      ...(optimisticContext !== undefined ? { context: optimisticContext } : {}),
      createdAt,
    };
    const prepare = () => {
      if (supportsAttachmentUploads) {
        for (const attachment of snapshot.attachments) {
          const upload =
            readAttachmentUpload(attachment.id)?.status === "failed"
              ? retryAttachmentUpload
              : startAttachmentUpload;
          upload({ environmentId, image: attachment, draftTarget });
        }
      }
      return prepareTurnAttachments({
        environmentId,
        attachments: snapshot.attachments,
        usesAttachmentUploads: supportsAttachmentUploads,
        draftTarget,
      });
    };
    const modelSwitch = modelSwitchSeqRef.current;
    const deliver = async (earlier: ReadonlyArray<BotComposerPendingMessage>) => {
      const attachments = await prepare();
      const liveSendState = resolveBotComposerSendState({
        shell: registry.get(environmentThreadShells.threadShellAtom(threadRef)) ?? shell,
        projection:
          registry.get(environmentThreadDetails.quietThreadAtom(threadRef))?.projection ??
          projection,
        pendingMessages: earlier,
      });
      const result = await startThreadTurn({
        environmentId,
        input: {
          commandId: CommandId.make(messageId),
          createdAt,
          threadId: threadRef.threadId,
          message: {
            messageId,
            role: "user",
            attachments,
            ...withMessageContext({
              text: snapshot.messageText || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
              context: buildContext(boundAttachmentIds(attachments, snapshot.attachments)),
            }),
          },
          ...(activeModelSelection !== null ? { modelSelection: activeModelSelection } : {}),
          runtimeMode: shell.runtimeMode,
          interactionMode: shell.interactionMode,
          dispatchMode: liveSendState.dispatchMode,
        },
      });
      if (result._tag === "Success") return null;
      const detail =
        result._tag === "Failure" ? thrownErrorMessage(squashAtomCommandFailure(result), m) : null;
      return detail ?? m(msg("Could not send message"));
    };
    const sent = floatingBotOutbox.enqueue(registry, threadKey, message, (earlier) =>
      deliver(earlier).catch(
        (error: unknown) => thrownErrorMessage(error, m) ?? m(msg("Could not upload attachment")),
      ),
    );
    void sent.then(() => {
      if (modelSwitchSeqRef.current === modelSwitch) setPendingModel(null);
      if (supportsAttachmentUploads) releaseDraftAttachments(snapshot.attachments);
    });
    clearDraftContent(draftTarget, { keepSavedUntil: sent });
    promptRef.current = "";
    setCursor(0);
    setFloatingBotComposerOnly(false);
    editorRef.current?.focus();
  };

  const handleCommandKey = (key: string, event: KeyboardEvent) => {
    // A key that ends a composition must neither pick a skill nor send.
    if (event.isComposing || event.keyCode === 229) return false;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
    const open = SKILL_MENU_KEYS.has(key) ? readSkillMenu() : null;
    if (open !== null) {
      if (key === "Escape") {
        dismissSkillTrigger(open.trigger);
        return true;
      }
      const searchKey = skillSearchKey(open.trigger);
      const activeId = resolveComposerMenuActiveItemId({
        items: open.items,
        currentSearchKey: searchKey,
        ...skillHighlight.getState(),
      });
      const index = open.items.findIndex((item) => item.id === activeId);
      if (key === "ArrowDown" || key === "ArrowUp") {
        const count = open.items.length;
        const next = open.items[(index + (key === "ArrowUp" ? count - 1 : 1)) % count];
        if (next === undefined) return false;
        skillHighlight.setState({ highlightedItemId: next.id, highlightedSearchKey: searchKey });
        return true;
      }
      const item = open.items[index];
      if (item !== undefined) {
        selectSkill(item);
        return true;
      }
    }
    if (key !== "Enter") return false;
    handleSend();
    return true;
  };

  const handlePaste: ComposerPromptEditorProps["onPaste"] = (event, readClipboard) => {
    const clipboardData = event.clipboardData;
    const claim = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    const { files, folders, unreadyImages } = splitTransferredFiles(clipboardData);
    if (clipboardImageNotReady({ types: clipboardData.types, files, folders, unreadyImages })) {
      onError(m(msg("The pasted image has not finished copying. Paste again in a moment.")));
      claim();
      return;
    }
    const plainText = clipboardData.getData("text/plain");
    const paste = readClipboard(false);
    // A copied draft brings its pictures and files as records; the clipboard's copies would repeat them.
    const pastedContextHasFiles = Boolean(
      paste.context?.records.some((record) => record.kind === "image" || record.kind === "file"),
    );
    const htmlImageContent =
      !pastedContextHasFiles && files.length > 0 && plainText.length > 0
        ? clipboardHtmlImageContent(clipboardData.getData("text/html"))
        : "none";
    if (
      !pastedContextHasFiles &&
      files.length > 0 &&
      !paste.context?.records.length &&
      shouldHandleComposerAttachmentPaste({
        files,
        plainText,
        htmlIsOnlyImage: htmlImageContent === "only-image",
      })
    ) {
      claim();
      void addComposerAttachments(files);
      return;
    }
    if (!pastedContextHasFiles) {
      const imagesBesideText = imagesToAttachBesidePastedText({
        files,
        plainText,
        htmlHasImageAndText: htmlImageContent === "image-and-text",
      });
      if (imagesBesideText.length > 0) void addComposerAttachments(imagesBesideText);
    }
    if (paste.context?.records.length) return;
    if (foldPastedText(paste.text, false)) claim();
  };

  const handleDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!dragOver) setDragOver(true);
  };

  const handleDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    const related = isElementOfAnyWindow(event.relatedTarget) ? event.relatedTarget : null;
    if (related !== null && event.currentTarget.contains(related)) return;
    setDragOver(false);
  };

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    const { files } = splitTransferredFiles(event.dataTransfer);
    if (files.length > 0) void addComposerAttachments(files);
  };

  const findQueuedFile = (fileId: string) =>
    queuedAttachments
      .map(({ attachment }) => attachment)
      .filter(isQueuedFileAttachment)
      .find((file) => file.id === fileId);
  const expandDraftImage = useStableCallback((imageId: string) => {
    const queuedImages = queuedAttachments.flatMap(({ attachment, url }) =>
      isQueuedImageAttachment(attachment) && url ? [{ ...attachment, previewUrl: url }] : [],
    );
    const preview =
      buildExpandedImagePreview(composerImages, imageId) ??
      buildExpandedImagePreview(queuedImages, imageId);
    if (preview) onExpandImage(preview);
  });
  const expandDraftVideo = useStableCallback((fileId: string) => {
    const file = composerFiles.find((candidate) => candidate.id === fileId);
    const queuedFile = findQueuedFile(fileId);
    const preview =
      file && isVideoAttachment(file)
        ? buildExpandedImagePreview([file], file.id)
        : queuedFile && isVideoAttachment(queuedFile)
          ? buildAttachmentVideoPreview(environmentId, queuedFile)
          : null;
    if (preview) onExpandImage(preview);
  });
  const openDraftFile = useStableCallback((fileId: string) => {
    const queuedFile = findQueuedFile(fileId);
    if (queuedFile) onOpenFile(queuedFile);
    else setPreviewFileId(fileId);
  });
  const retryFileUpload = useStableCallback((fileId: string) => {
    const file = composerFiles.find((candidate) => candidate.id === fileId);
    if (file) retryAttachmentUpload({ environmentId, image: file, draftTarget });
  });
  const contextActions = {
    environmentId,
    expandImage: expandDraftImage,
    expandVideo: expandDraftVideo,
    openFile: openDraftFile,
    ...(canOperate ? { retryFileUpload } : {}),
    openPullRequest: ignoreContextAction,
  };

  const selectedModelValue =
    activeModelSelection !== null ? modelSelectionKey(activeModelSelection) : "";

  return (
    <ComposerContextActionsContext value={contextActions}>
      <div
        ref={attachIsland}
        data-slot="floating-bot-composer"
        data-floating-glass-rect="composer"
        data-floating-glass-radius="20"
        inert={queuedEdit.isSaving}
        aria-busy={queuedEdit.isSaving}
        {...dragHandlers}
        onDragOverCapture={handleDragOver}
        onDragLeave={handleDragLeave}
        onDropCapture={handleDrop}
        className={cn(
          // The dock may shrink: in a short panel its attachment strip scrolls, and the send row stays in view.
          "floating-bot-glass-island pointer-events-auto flex min-h-0 shrink flex-col gap-1 rounded-3xl px-2.5 py-2 transition-colors [--chat-composer-drawer-inset:1.5rem]",
          draggable && FLOATING_BOT_DOCK_DRAG_CLASS,
          dragOver && "ring-1 ring-primary",
        )}
      >
        <ComposerAttachInput
          ref={fileInputRef}
          onPickFiles={(files) => void addComposerAttachments(files)}
        />

        {draft.replyTo === null ? null : (
          <BotReplyDraft
            reply={draft.replyTo}
            environmentId={environmentId}
            onCancel={() => {
              setDraftReplyTo(draftTarget, null);
              editorRef.current?.focus();
            }}
          />
        )}
        {queuedTiles.length > 0 ? (
          <div className="-mb-2 max-h-38 min-h-0 shrink overflow-y-auto px-0.5 pt-0.5">
            <ComposerQueuedAttachmentRow
              attachments={queuedTiles}
              environmentId={environmentId}
              onOpen={onOpenFile}
              onRemove={queuedEdit.removeEditingAttachment}
            />
          </div>
        ) : null}
        {standaloneImages.length > 0 || preparingImages.length > 0 || composerVideos.length > 0 ? (
          // Two rows of tiles, then the strip scrolls: the feed above keeps its room.
          <div className="-mb-2 max-h-38 min-h-0 shrink overflow-y-auto px-0.5 pt-0.5">
            <ComposerAttachmentMediaRow
              images={composerImages}
              expandedImages={standaloneImages}
              preparingImages={preparingImages}
              videos={composerVideos}
              pendingSnapShotAnimations={NO_SNAP_SHOT_ANIMATIONS}
              pendingSnapShotIds={NO_IDS}
              uncommittedSnapShotIds={NO_IDS}
              nonPersistedImageIds={draft.nonPersistedImageIds}
              snapShotAnimations={false}
              supportsAttachmentUploads={supportsAttachmentUploads}
              maxFileAttachmentBytes={maxFileAttachmentBytes}
              environmentId={environmentId}
              attachmentDraftTarget={draftTarget}
              canOperateThread={canOperate}
              onExpandImage={onExpandImage}
              onFileOpen={onOpenFile}
              onRemoveImage={removeComposerImage}
              onRemoveFile={removeFileFromDraft}
            />
          </div>
        ) : null}
        {composerOtherFiles.length > 0 ? (
          <div className="-mb-2 shrink-0 px-1">
            <ComposerAttachmentFileList
              files={composerOtherFiles}
              resolvedTheme={resolvedTheme}
              supportsAttachmentUploads={supportsAttachmentUploads}
              maxFileAttachmentBytes={maxFileAttachmentBytes}
              fileStagingLimit={fileStagingLimit}
              environmentId={environmentId}
              attachmentDraftTarget={draftTarget}
              canOperateThread={canOperate}
              onPreviewFile={setPreviewFileId}
              onRemoveFile={removeFileFromDraft}
            />
          </div>
        ) : null}

        <DeferredComposerCommandMenuLayer
          open={skillMenuShown}
          anchor={island}
          {...(suggestionsTop === undefined ? {} : { top: suggestionsTop })}
        >
          {/* Opaque: the conversation behind is another window, which the surface's blur cannot reach. */}
          <div className="contents [--glass-opacity:100%]">
            <ComposerCommandMenu
              key={skillListHeadroom}
              listId={skillListId}
              composerFormRef={islandRef}
              items={skillItems}
              resolvedTheme={resolvedTheme}
              isLoading={skillsScanning}
              triggerKind="skill"
              dense
              highlight={skillHighlight}
              searchKey={skillMenuSearchKey}
              onSelect={selectSkill}
              onDismiss={dismissSkillMenu}
            />
          </div>
        </DeferredComposerCommandMenuLayer>

        {/* The key keeps the undo history of a queued message apart from the thread's draft, which has
            none here: the main window's composer keeps that draft's history under its key. */}
        <ComposerPromptEditorTiptap
          {...(isEditingQueued ? { draftKey: `floating:${draftTargetKey}` } : {})}
          editorRef={editorRef}
          value={prompt}
          cursor={cursor}
          contextRecords={contextRecords}
          skills={skills}
          suggestionListId={skillListId}
          activeSuggestionId={
            skillMenuShown && activeSkillItemId !== null
              ? composerSuggestionOptionId(skillListId, activeSkillItemId)
              : undefined
          }
          disabled={!canOperate || shell === null}
          ariaLabel={gt`Message Bot`}
          placeholder={isWorking ? gt`Steer or follow up…` : gt`Ask Bot anything…`}
          containerClassName="shrink-0 px-1.5 py-1.5 text-xs"
          className="max-h-27 min-h-6 cursor-auto leading-4"
          placeholderClassName="leading-4"
          onChange={handlePromptChange}
          onCommandKeyDown={handleCommandKey}
          onPaste={handlePaste}
        />

        <div className="flex h-7 shrink-0 items-center gap-1.5">
          {closeButton}
          <Button
            size="icon-xs"
            variant="ghost"
            type="button"
            disabled={!canOperate}
            aria-label={gt`Attach files`}
            onClick={() => fileInputRef.current?.click()}
          >
            <PaperclipIcon />
          </Button>
          {menu}
          {visibleInstanceEntries.length > 0 ? (
            <Menu>
              <MenuTrigger
                disabled={!canOperate}
                render={
                  <Button
                    ref={modelTriggerRef}
                    size="xs"
                    variant="ghost"
                    className="min-w-0 shrink"
                  />
                }
              >
                <span className="truncate text-2xs text-muted-foreground">{activeModelLabel}</span>
                <ChevronDownIcon aria-hidden className="size-2.5 shrink-0 text-muted-foreground" />
              </MenuTrigger>
              <MenuPopup
                side="top"
                align="start"
                anchor={() => modelTriggerRef.current?.closest(FLOATING_BOT_DOCK_SELECTOR) ?? null}
                className="max-h-72 max-w-[340px] overflow-y-auto"
              >
                <MenuRadioGroup
                  value={selectedModelValue}
                  onValueChange={(value: string) => {
                    const sep = value.indexOf("::");
                    if (sep <= 0) return;
                    const instanceId = value.slice(0, sep) as ProviderInstanceId;
                    const modelSlug = value.slice(sep + 2);
                    void handleSelectModel(instanceId, modelSlug);
                  }}
                >
                  {visibleInstanceEntries.map((entry, entryIndex) => (
                    <div key={entry.instanceId}>
                      {entryIndex > 0 ? <MenuSeparator /> : null}
                      <MenuGroup>
                        <MenuGroupLabel>{entry.displayName}</MenuGroupLabel>
                        {entry.models.map((model) => {
                          const value = `${entry.instanceId}::${model.slug}`;
                          return (
                            <MenuRadioItem key={value} value={value} closeOnClick>
                              <span className="flex min-w-0 flex-1 items-center gap-2">
                                <span className="flex-1 truncate text-xs">
                                  {getTriggerDisplayModelName(model, entry.driverKind)}
                                </span>
                                <MenuRadioItemIndicator />
                              </span>
                            </MenuRadioItem>
                          );
                        })}
                      </MenuGroup>
                    </div>
                  ))}
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>
          ) : null}
          <div className="min-w-4 flex-1" aria-hidden />
          {workToggle}
          {showStopButton ? (
            <button
              type="button"
              disabled={!canOperate}
              aria-label={gt`Stop response`}
              onClick={() => void handleInterrupt()}
              className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-foreground text-background transition-opacity hover:opacity-85 disabled:cursor-default disabled:opacity-30"
            >
              <SquareIcon aria-hidden className="size-2.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              disabled={
                !canOperate || !hasPayload || allPreparingImages.length > 0 || queuedEdit.isSaving
              }
              aria-label={isEditingQueued ? gt`Update queued message` : gt`Send message`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={handleSend}
              className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-foreground text-background transition-opacity hover:opacity-85 disabled:cursor-default disabled:opacity-30"
            >
              {isEditingQueued ? (
                <CheckIcon aria-hidden className="size-3.5 stroke-2" />
              ) : (
                <ArrowUpIcon aria-hidden className="size-3.5 stroke-2" />
              )}
            </button>
          )}
        </div>
        {previewFile ? (
          <ComposerFilePreviewDialog
            file={previewFile}
            onRemove={removeFileFromDraft}
            onPreviewFileIdChange={setPreviewFileId}
          />
        ) : null}
      </div>
    </ComposerContextActionsContext>
  );
}
