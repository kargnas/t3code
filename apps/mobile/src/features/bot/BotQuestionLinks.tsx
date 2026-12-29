import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { splitTextLinks } from "@t3tools/shared/textLinks";
import * as Haptics from "expo-haptics";
import { useState } from "react";

import { AppText as Text } from "../../components/ui/AppText";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { VideoPreviewModal, type VideoPreviewSource } from "../../components/ui/VideoPreviewModal";
import { resolveMarkdownMediaPreview } from "../../lib/markdownMedia";
import { useNavigateToPullRequest } from "../../native/useOpenPullRequest";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentPreviewTunnelOff } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { loopbackUrlForDevice } from "../browser/browserTabs";
import { useOpenLocalPreview } from "../browser/useOpenLocalPreview";
import {
  resolveMessageThreadLink,
  useMessageThreadLinkLabels,
} from "../threads/messageThreadLinks";
import { useOpenThreadLink } from "../threads/useOpenThreadLink";

export function useBotQuestionLinks(botRef: ScopedThreadRef) {
  const { environmentId, threadId } = botRef;
  const openLocalPreview = useOpenLocalPreview();
  const previewTunnelOff = useEnvironmentPreviewTunnelOff(environmentId);
  const openThreadLink = useOpenThreadLink(environmentId);
  const navigateToPullRequest = useNavigateToPullRequest();
  const [file, setFile] = useState<FilePreviewSource | null>(null);
  const [video, setVideo] = useState<VideoPreviewSource | null>(null);

  const open = (url: string) => {
    const deviceUrl = previewTunnelOff ? null : loopbackUrlForDevice(url);
    if (deviceUrl) {
      openLocalPreview(
        { environmentId: String(environmentId), threadId: String(threadId) },
        deviceUrl,
      );
      return;
    }
    const thread = resolveMessageThreadLink(url, environmentId);
    if (thread) {
      openThreadLink(thread);
      return;
    }
    const media = resolveMarkdownMediaPreview(url, {
      environmentId,
      threadId,
      workspaceRoot: null,
    });
    if (media) {
      void Haptics.selectionAsync();
      if (media.kind === "video") setVideo(media.source);
      else setFile(media.source);
      return;
    }
    const projectId = appAtomRegistry.get(
      environmentThreadShells.threadShellAtom(botRef),
    )?.projectId;
    void navigateToPullRequest(
      new URL(url).toString(),
      projectId === undefined ? null : { environmentId, projectId },
    );
  };

  return {
    environmentId,
    open,
    preview: (
      <>
        <VideoPreviewModal source={video} onRequestClose={() => setVideo(null)} />
        <FilePreviewModal source={file} onRequestClose={() => setFile(null)} />
      </>
    ),
  };
}

export type BotQuestionLinks = ReturnType<typeof useBotQuestionLinks>;

export function useBotQuestionTextParts(text: string, environmentId: EnvironmentId) {
  return splitTextLinks(useMessageThreadLinkLabels(text, environmentId));
}

export const botQuestionPlainText = (parts: ReturnType<typeof splitTextLinks>) =>
  parts.map(({ source, link }) => link?.label ?? source).join("");

/** A nested text's own underline replaces the line through the text around it. */
const STRUCK_LINK_STYLE = { textDecorationLine: "underline line-through" } as const;

export function BotQuestionInlineText(props: {
  readonly text: string;
  readonly links: BotQuestionLinks;
  readonly struck?: boolean;
  readonly folded?: boolean;
}) {
  const { environmentId, open } = props.links;
  const parts = useBotQuestionTextParts(props.text, environmentId);
  if (props.folded) return botQuestionPlainText(parts).replace(/\s+/g, " ");
  return parts.map(({ source, link }, index) =>
    link === null ? (
      source
    ) : (
      <Text
        // oxlint-disable-next-line react/no-array-index-key -- parts never reorder and two may read alike
        key={index}
        accessibilityRole="link"
        className="text-md-link underline"
        style={props.struck ? STRUCK_LINK_STYLE : undefined}
        onPress={() => open(link.url)}
      >
        {link.label}
      </Text>
    ),
  );
}
