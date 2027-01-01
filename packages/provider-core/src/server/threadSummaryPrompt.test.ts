import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadSummaryMessage } from "./textGeneration.ts";
import { buildThreadSummaryPrompt } from "./threadSummaryPrompt.ts";

const promptFor = (messages: ReadonlyArray<ThreadSummaryMessage>) =>
  buildThreadSummaryPrompt({
    cwd: "/repo",
    title: "Login",
    latestTurn: "completed",
    messages,
    language: null,
    linkedPullRequests: [],
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-test" },
  }).prompt;

describe("buildThreadSummaryPrompt", () => {
  it("sends a short thread whole", () => {
    const prompt = promptFor([
      { speaker: "user", text: "Fix the login" },
      { speaker: "agent", text: "Fixed in PR 12." },
    ]);
    expect(prompt).toContain("User: Fix the login\n\nAgent: Fixed in PR 12.");
    expect(prompt).not.toContain("left out");
  });

  it("bounds a thread of any length and still covers what was asked from start to end", () => {
    const messages = Array.from({ length: 4_000 }, (_, index): ThreadSummaryMessage => ({
      speaker: index % 2 === 0 ? "user" : "agent",
      text: `#${index} ${"말".repeat(2_000)} end-${index}`,
    }));
    const prompt = promptFor(messages);
    expect(prompt.length).toBeLessThan(20_000);
    expect(prompt).toContain("User: #0 ");
    expect(prompt).toContain("Agent: #3999 ");
    expect(prompt).toContain("end-3999");
    const covered = Array.from(prompt.matchAll(/User: #(\d+) /gu), (match) => Number(match[1]));
    const gaps = covered.map((index, position) => index - (covered[position - 1] ?? 0));
    expect(Math.max(...gaps)).toBeLessThan(200);
  });
});
