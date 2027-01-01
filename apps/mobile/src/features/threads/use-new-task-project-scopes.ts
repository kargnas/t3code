import { isBotThreadId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react-native";

import { useProjects, useThreadShells } from "../../state/entities";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { buildHomeProjectScopes, sortHomeProjectScopes } from "../home/homeThreadList";

/** The projects a new task can start in, the last used first. */
export function useNewTaskProjectScopes() {
  const projects = useProjects();
  const threads = useThreadShells();
  const messages = useMessages();
  const { sidebarProjectGroupingMode } = useMobileProjectGroupingSettings();
  return sortHomeProjectScopes({
    scopes: buildHomeProjectScopes(
      { projects, environmentId: null, projectGroupingMode: sidebarProjectGroupingMode },
      messages,
    ),
    threads: threads.filter((thread) => !isBotThreadId(thread.id)),
    pendingTasks: [],
    projectSortOrder: "updated_at",
  });
}
