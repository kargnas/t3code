import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import {
  CLI_RELEASE_REPOSITORY,
  cliReleaseChannelOf,
  cliReleaseIndexPageUrl,
  cliReleasesPageUrl,
} from "@t3tools/shared/cliRelease";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { m } from "../../i18n/messages.ts";
import { newerRelease, Release, releasesFromFeed } from "./environmentUpdate.logic.ts";

export class ReleaseNotFoundError extends Schema.TaggedError<ReleaseNotFoundError>()(
  "ReleaseNotFoundError",
  { channel: Schema.String },
) {
  override get message() {
    return m(msg`No ${{ channel: this.channel }} release was found.`);
  }
}

const get = (url: string, accept: string) =>
  HttpClient.get(url, { headers: { Accept: accept } }).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
  );

const releasesFromPages = Effect.fn("NitroSettings.releasesFromPages")(function* (stable: boolean) {
  const pageUrl = cliReleasesPageUrl(CLI_RELEASE_REPOSITORY);
  return stable
    ? [
        yield* get(`${pageUrl}/latest`, "application/json").pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Release)),
        ),
      ]
    : releasesFromFeed(
        yield* get(`${pageUrl}.atom`, "application/atom+xml").pipe(
          Effect.flatMap((response) => response.text),
        ),
      );
});

type UpdatableServer = Pick<ExecutionEnvironmentDescriptor, "serverVersion" | "capabilities">;

/**
 * The RN app's release lookup: public release pages first, which avoid the anonymous API quota
 * shared by devices on one network, then the API index when the feed holds no release on the channel.
 * For a server that names its repository, the API alone: a release there can be listed before its
 * CLI is attached, and only the API tells which assets a release has.
 */
const findEnvironmentUpdate = Effect.fn("NitroSettings.findEnvironmentUpdate")(function* ({
  serverVersion: currentVersion,
  capabilities,
}: UpdatableServer) {
  const { cliReleaseRepository: repository } = capabilities;
  const first =
    repository === undefined
      ? yield* releasesFromPages(cliReleaseChannelOf(currentVersion) === "stable")
      : [];
  let result = newerRelease(currentVersion, first);
  for (let page = 1; result === undefined; page++) {
    const releases = yield* get(
      cliReleaseIndexPageUrl(repository ?? CLI_RELEASE_REPOSITORY, page),
      "application/vnd.github+json",
    ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Release))));
    result = newerRelease(currentVersion, releases);
    if (releases.length < 100) break;
  }
  if (result === undefined) {
    return yield* new ReleaseNotFoundError({ channel: cliReleaseChannelOf(currentVersion) });
  }
  return result;
});

export const checkEnvironmentUpdate = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:settings:check-environment-update",
  concurrency: {
    mode: "singleFlight",
    key: ({ serverVersion, capabilities }: UpdatableServer) =>
      `${capabilities.cliReleaseRepository ?? CLI_RELEASE_REPOSITORY} ${serverVersion}`,
  },
  execute: (server: UpdatableServer) =>
    findEnvironmentUpdate(server).pipe(Effect.timeout("20 seconds")),
});
