import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  countThreadsAwaitingUser,
  filterVisibleThreadListThreads,
  threadListTabProjectKeys,
  type ThreadListTab,
} from "@t3tools/client-runtime/state/thread-list";

import type { LegendListRef } from "@legendapp/list/react-native";

import { type RefObject, useEffect, useMemo, useState } from "react";

import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import type { Preferences } from "../../persistence/mobile-preferences";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { workspaceThreadReopening } from "../layout/workspace/workspace-selection-store";
import type { ThreadListRowItem } from "../threads/threadList";
import type { HomeProjectScope } from "./homeThreadList";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";

const SHOWS_AGENT_THREADS_PREFERENCE = {
  projects: "showAgentStartedProjectThreads",
  "no-project": "showAgentStartedThreads",
} as const satisfies Record<ThreadListTab, keyof Preferences>;

/** Whether each tab lists the threads an agent started, such as ones a bot opened. */
function showsAgentThreads(saved: Preferences | undefined): Record<ThreadListTab, boolean> {
  return {
    projects: saved?.showAgentStartedProjectThreads !== false,
    "no-project": saved?.showAgentStartedThreads === true,
  };
}

/** The thread last opened in each tab. A screen that shows it again, such as after a tab switch, does not open it. */
const lastOpenedThreadKeys = new Map<ThreadListTab, string>();

/**
 * Opening a thread its tab hides, from a link or a notification, shows that tab's agent-started
 * threads again, as on the web sidebar. A chat the app reopened by itself changes nothing.
 */
export function useShowOpenedAgentThread(
  thread: EnvironmentThreadShell | null,
  project: EnvironmentProject | null,
) {
  const environmentId = thread?.environmentId;
  const threadId = thread?.id;
  const tab: ThreadListTab | null =
    project === null
      ? null
      : threadListTabProjectKeys([project], "no-project").size > 0
        ? "no-project"
        : "projects";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- links, notifications and other pages all open threads, and only the thread's own page sees every one of them
  useEffect(() => {
    if (!environmentId || !threadId || tab === null) return;
    const threadKey = scopedThreadKey(environmentId, threadId);
    if (lastOpenedThreadKeys.get(tab) === threadKey) return;
    lastOpenedThreadKeys.set(tab, threadKey);
    const shell = appAtomRegistry.get(
      environmentThreadShells.threadShellAtom({ environmentId, threadId }),
    );
    const saved = appAtomRegistry.get(mobilePreferencesAtom);
    if (
      shell?.source.createdBy !== "agent" ||
      workspaceThreadReopening(environmentId, threadId) !== null ||
      !AsyncResult.isSuccess(saved) ||
      showsAgentThreads(saved.value)[tab]
    ) {
      return;
    }
    const delegatedUnderParent = appAtomRegistry.get(
      environmentThreadShells.delegatedUnderParentAtom,
    );
    if (filterVisibleThreadListThreads([shell], { delegatedUnderParent }).length === 0) return;
    void runAtomCommand(appAtomRegistry, saveMobilePreferences, {
      [SHOWS_AGENT_THREADS_PREFERENCE[tab]]: true,
    });
  }, [environmentId, threadId, tab]);
}

/**
 * The thread list's tab, saved per device, and the scope it lists: the Projects tab's project
 * filter or every project of the tab, and whether agent-started threads stay out.
 */
export function useThreadListTab(input: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentId: EnvironmentId | null;
  /** The project filter, which applies in the Projects tab only. */
  readonly filterScope: HomeProjectScope | null;
}) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const saved = AsyncResult.isSuccess(preferences) ? preferences.value : undefined;
  const tab: ThreadListTab = saved?.threadListTab ?? "projects";
  const agentThreadsShown = showsAgentThreads(saved);
  const showsProjectAgentThreads = agentThreadsShown.projects;
  const showsNoProjectAgentThreads = agentThreadsShown["no-project"];
  const { projects, threads, environmentId } = input;
  const tabProjectKeys = useMemo(
    () => ({
      projects: threadListTabProjectKeys(projects, "projects"),
      "no-project": threadListTabProjectKeys(projects, "no-project"),
    }),
    [projects],
  );
  const tabProjectRefs = useMemo(
    () =>
      projects.flatMap((project) =>
        tabProjectKeys[tab].has(scopedProjectKey(project.environmentId, project.id))
          ? [{ environmentId: project.environmentId, projectId: project.id }]
          : [],
      ),
    [projects, tabProjectKeys, tab],
  );
  const awaitingUser = useMemo(
    () => ({
      projects: countThreadsAwaitingUser(threads, {
        environmentId,
        excludedProjectKeys: tabProjectKeys["no-project"],
        excludeAgentCreated: !showsProjectAgentThreads,
      }),
      "no-project": countThreadsAwaitingUser(threads, {
        environmentId,
        scopedProjectKeys: tabProjectKeys["no-project"],
        excludeAgentCreated: !showsNoProjectAgentThreads,
      }),
    }),
    [threads, environmentId, tabProjectKeys, showsProjectAgentThreads, showsNoProjectAgentThreads],
  );
  const filterScope = tab === "projects" ? input.filterScope : null;
  return {
    tab,
    showsAgentThreads: agentThreadsShown[tab],
    excludeAgentCreated: !agentThreadsShown[tab],
    filterScope,
    // Projects lists everything but scratch, so threads of projects not loaded yet stay listed.
    projectRefs: filterScope?.projectRefs ?? (tab === "no-project" ? tabProjectRefs : null),
    excludedProjectKeys: tab === "no-project" ? undefined : tabProjectKeys["no-project"],
    settledProjectRefs: filterScope?.projectRefs ?? tabProjectRefs,
    awaitingUser,
    setTab: (next: ThreadListTab) => void savePreferences({ threadListTab: next }),
    setShowsAgentThreads: (shown: boolean) =>
      void savePreferences({ [SHOWS_AGENT_THREADS_PREFERENCE[tab]]: shown }),
  };
}

export type ThreadListTabState = ReturnType<typeof useThreadListTab>;

interface ThreadListTabAnchor {
  readonly key: string;
  /** How far the row's top sat above the viewport's start. */
  readonly offset: number;
}

type ThreadListTabAnchors = Map<ThreadListTab, ThreadListTabAnchor | null>;

function rememberTabAnchor(
  anchors: ThreadListTabAnchors,
  tab: ThreadListTab,
  anchor: ThreadListTabAnchor | null,
) {
  anchors.set(tab, anchor);
}

/**
 * Where each tab of one thread list was left. Key the list by its tab: each tab gets a list of its
 * own, so no row animates across a switch, and it starts on the row it was left on.
 */
export function useThreadListTabPositions(listRef: RefObject<LegendListRef | null>) {
  const [anchors] = useState<ThreadListTabAnchors>(() => new Map());
  return {
    /** Records the row at the top as the list switches away from `tab`. */
    leave: (tab: ThreadListTab) =>
      rememberTabAnchor(
        anchors,
        tab,
        listRef.current?.anchorVisibleContent({ hold: false }) ?? null,
      ),
    /**
     * Call before the agent-started threads hide. When they fill the screen, no row in sight can
     * keep the reader's place, so the nearest one that stays does, until the reader scrolls.
     */
    holdBeforeAgentThreadsHide: () => {
      const list = listRef.current;
      if (!list) return;
      const { data, start, end, scroll } = list.getState();
      const rows: ReadonlyArray<ThreadListRowItem> = data;
      const stays = (row: ThreadListRowItem) =>
        row.type === "list-thread" && row.item.thread.source.createdBy !== "agent";
      if (scroll <= 0 || rows.slice(start, end + 1).some(stays)) return;
      const nearest = rows.slice(end + 1).find(stays) ?? rows.slice(0, start).reverse().find(stays);
      if (nearest) list.anchorVisibleContent({ key: nearest.key });
    },
    /**
     * Where the tab's list starts: on its row, or at the top for a tab a switch shows first.
     * Undefined until the first switch, so a list keeps its own startup position.
     */
    start: (
      tab: ThreadListTab,
      rows: ReadonlyArray<{ readonly key: string }>,
    ): { readonly index: number; readonly viewOffset: number } | "top" | undefined => {
      if (anchors.size === 0) return undefined;
      const anchor = anchors.get(tab);
      const index = anchor ? rows.findIndex((row) => row.key === anchor.key) : -1;
      return anchor && index >= 0 ? { index, viewOffset: -anchor.offset } : "top";
    },
  };
}
