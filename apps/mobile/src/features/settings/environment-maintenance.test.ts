import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { canMaintainEnvironment, findEnvironmentUpdate } from "./environment-maintenance";

afterEach(() => vi.unstubAllGlobals());

describe("environment maintenance access", () => {
  it("requires a connected authenticated session with operate permission", () => {
    const session = {
      authenticated: true,
      auth: {
        policy: "remote-reachable" as const,
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "session",
      },
      scopes: [AuthOrchestrationOperateScope],
    };
    expect(canMaintainEnvironment(session, true)).toBe(true);
    expect(canMaintainEnvironment(session, false)).toBe(false);
    expect(canMaintainEnvironment({ ...session, authenticated: false }, true)).toBe(false);
    expect(canMaintainEnvironment({ ...session, scopes: [] }, true)).toBe(false);
    const { scopes: _, ...legacy } = session;
    expect(canMaintainEnvironment(legacy, true)).toBe(false);
    expect(canMaintainEnvironment(null, true)).toBe(false);
  });

  it.each([
    { permissions: ["environment:maintain"], expected: true },
    { permissions: ["providers:manage"], expected: false },
  ] as const)(
    "honors exact permissions over legacy scopes: $permissions",
    ({ permissions, expected }) => {
      expect(
        canMaintainEnvironment(
          {
            authenticated: true,
            auth: {
              policy: "remote-reachable",
              bootstrapMethods: [],
              sessionMethods: [],
              sessionCookieName: "session",
              serverUpdateScope: "environment:maintain",
            },
            scopes: ["orchestration:operate"],
            permissions,
          },
          true,
        ),
      ).toBe(expected);
    },
  );
});

describe("environment release checks", () => {
  const signal = new AbortController().signal;
  const feed = (...tags: ReadonlyArray<string>) =>
    new Response(
      `<feed><id>tag:github.com,2008:https://github.com/pingdotgg/t3code/releases</id>${tags
        .map((tag) => `<entry><id>tag:github.com,2008:Repository/1/${tag}</id></entry>`)
        .join("")}</feed>`,
    );

  const server = (serverVersion: string, cliReleaseRepository?: string) => ({
    serverVersion,
    capabilities: {
      repositoryIdentity: true,
      ...(cliReleaseRepository === undefined ? {} : { cliReleaseRepository }),
    },
  });

  it("keeps nightly and preview hosts on their channel without using the anonymous API quota", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "https://github.com/pingdotgg/t3code/releases.atom"
          ? feed(
              "desktop-preview",
              "v1.0.0-preview.20260924.3",
              "v1.0.0-nightly.20260924.2",
              "v1.0.0",
              "v1.0.0-nightly.20260923.1",
            )
          : new Response(null, { status: 403 }),
      ),
    );
    expect(await findEnvironmentUpdate(server("1.0.0-nightly.20260923.1"), signal)).toBe(
      "1.0.0-nightly.20260924.2",
    );
    expect(await findEnvironmentUpdate(server("1.0.0-nightly.20260924.2"), signal)).toBeNull();
    expect(await findEnvironmentUpdate(server("1.0.0-preview.20260923.1"), signal)).toBe(
      "1.0.0-preview.20260924.3",
    );
    expect(await findEnvironmentUpdate(server("1.0.0-preview.20260925.1"), signal)).toBeNull();
  });

  it.each([
    {
      names: "no repository",
      repository: undefined,
      requests: [
        "https://github.com/pingdotgg/t3code/releases.atom",
        "https://api.github.com/repos/pingdotgg/t3code/releases?per_page=100&page=1",
      ],
    },
    {
      names: "kargnas/t3code",
      repository: "kargnas/t3code",
      requests: ["https://api.github.com/repos/kargnas/t3code/releases?per_page=100&page=1"],
    },
  ])(
    "finds the newest release with a CLI for a server that names $names",
    async ({ repository, requests }) => {
      const requested: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          requested.push(url);
          return url.endsWith(".atom")
            ? feed("v1.0.0")
            : Response.json([
                { tag_name: "v1.0.0-nightly.20260924.3", assets: [{ name: "nightly-mac.yml" }] },
                { tag_name: "v1.0.0-nightly.20260924.2", assets: [{ name: "SHA256SUMS" }] },
              ]);
        }),
      );
      expect(
        await findEnvironmentUpdate(server("1.0.0-nightly.20260923.1", repository), signal),
      ).toBe("1.0.0-nightly.20260924.2");
      expect(requested).toEqual(requests);
    },
  );
});
