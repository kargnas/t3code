import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ navigate: vi.fn(), openIssue: vi.fn() }));
const environmentId = EnvironmentId.make("env");

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => state.navigate }));
vi.mock("../components/issue/issueListPreferences", () => ({
  readIssueListPreferences: () => ({}),
}));
vi.mock("../rightPanelStore", () => ({
  ISSUES_PANEL_REF: { environmentId: "issues", threadId: "issues" },
  PULL_REQUESTS_PANEL_REF: { environmentId: "pulls", threadId: "pulls" },
  useRightPanelStore: { getState: () => ({ openIssue: state.openIssue }) },
}));
vi.mock("../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: () => new Map([[environmentId, { environment: { capabilities: { issues: true } } }]]),
  },
}));
vi.mock("../state/server", () => ({
  environmentServerConfigsAtom: {},
}));
vi.mock("../state/entities", () => ({
  readProjects: () => [
    {
      id: ProjectId.make("project"),
      environmentId,
      repositoryIdentity: {
        canonicalKey: "github.com/owner/repo",
        provider: SourceControlProviderKind.make("github"),
        displayName: "owner/repo",
        owner: "owner",
        name: "repo",
      },
    },
  ],
}));

const { useOpenIssueLink } = await import("./openIssueLink");
const { SideThreadPanelContext } = await import("../hooks/useSideThreadTrigger");

const url = "https://github.com/owner/repo/issues/1";
const threadRef = { environmentId, threadId: ThreadId.make("thread") };

function setup() {
  state.navigate.mockReset();
  state.openIssue.mockReset();
}

function click(modifiers: { altKey?: boolean; shiftKey?: boolean } = {}) {
  return {
    metaKey: false,
    ctrlKey: false,
    ...modifiers,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}

function openLink(event: ReturnType<typeof click>, hasPanel = true) {
  const opened: boolean[] = [];
  function Probe() {
    opened.push(useOpenIssueLink(threadRef)(event, url));
    return null;
  }
  renderToStaticMarkup(
    createElement(SideThreadPanelContext, { value: hasPanel }, createElement(Probe)),
  );
  return opened;
}

describe("useOpenIssueLink", () => {
  it("opens a plain click on a bound repository's issue beside the thread", () => {
    setup();
    const event = click();
    expect(openLink(event)).toEqual([true]);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(state.openIssue).toHaveBeenCalledWith(
      threadRef,
      expect.objectContaining({ tracker: "github", scope: "owner/repo", key: "1" }),
    );
  });

  it("opens the issue on the Issues page where no right panel shows", () => {
    setup();
    vi.stubGlobal("window", { location: { pathname: "/" } });
    expect(openLink(click(), false)).toEqual([true]);
    vi.unstubAllGlobals();
    expect(state.navigate).toHaveBeenCalledWith(expect.objectContaining({ to: "/issues" }));
    expect(state.openIssue).not.toHaveBeenCalledWith(threadRef, expect.anything());
  });
});
