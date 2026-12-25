import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { hasThreadLinks, parseThreadLinkHref, threadLinkRefs } from "@t3tools/shared/threadLinks";
import * as Option from "effect/Option";

import { appAtomRegistry } from "../../state/atom-registry";
import { resolveThreadLink, useLiveThreadLinkLabels } from "../../state/entities";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { environmentSession } from "../../state/session";

const linkedThreadEnvironmentIds = (markdown: string, environmentId: EnvironmentId) =>
  hasThreadLinks(markdown)
    ? threadLinkRefs(markdown, environmentId).map((ref) => ref.environmentId)
    : [];

export function useMessageThreadLinkLabels(markdown: string, environmentId: EnvironmentId): string {
  return useLiveThreadLinkLabels(
    markdown,
    environmentId,
    useLinkedEnvironments(
      hasThreadLinks(markdown) ? environmentId : null,
      linkedThreadEnvironmentIds(markdown, environmentId),
    ),
  );
}

export function resolveMessageThreadLink(
  href: string,
  environmentId: EnvironmentId,
): ScopedThreadRef | null {
  const connection = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  // The message's own server serves T3 Code, so its thread routes open here too.
  const link = parseThreadLinkHref(
    href,
    Option.isSome(connection) ? [connection.value.httpBaseUrl] : [],
  );
  if (!link) return null;
  const resolved = resolveThreadLink((atom) => appAtomRegistry.get(atom), link, environmentId);
  if (resolved !== null || link.environmentId !== null) return resolved;
  // A v1 link names no environment, so it falls back to this message's.
  return scopeThreadRef(environmentId, link.threadId);
}
