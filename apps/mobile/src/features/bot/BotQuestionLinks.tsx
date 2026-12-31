import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { splitTextLinks } from "@t3tools/shared/textLinks";
import * as Haptics from "expo-haptics";
import { useState, type ComponentProps, type ReactNode } from "react";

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
import { resolveMessageThreadLink } from "../threads/messageThreadLinks";
import { useLiveThreadLinkLabels } from "../threads/useLiveThreadLinkLabels";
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
  const parts = splitTextLinks(text);
  // Apart from the text around them, where a link in backticks counts as code and gets no title.
  const titled = useLiveThreadLinkLabels(
    parts.map(({ source, link }) => (link === null ? "" : source)).join("\n\n"),
    environmentId,
  ).split("\n\n");
  return parts.flatMap((part, index) => {
    const source = titled[index]!;
    return part.link === null || source === part.source ? part : splitTextLinks(source);
  });
}

export const botQuestionPlainText = (parts: ReturnType<typeof splitTextLinks>) =>
  parts.map(({ source, link }) => link?.label ?? source).join("");

/** A nested text's own underline replaces the line through the text around it. */
const STRUCK_LINK_STYLE = { textDecorationLine: "underline line-through" } as const;

interface BotQuestionTextStyle {
  readonly struck?: boolean;
  readonly folded?: boolean;
}

export function botQuestionInlineText(
  parts: ReturnType<typeof splitTextLinks>,
  { open }: BotQuestionLinks,
  { struck, folded }: BotQuestionTextStyle = {},
) {
  const shown = (text: string) => (folded ? text.replace(/\s+/g, " ") : text);
  return parts.map(({ source, link }, index) =>
    link === null ? (
      shown(source)
    ) : (
      <Text
        // oxlint-disable-next-line react/no-array-index-key -- parts never reorder and two may read alike
        key={index}
        accessibilityRole="link"
        className="text-md-link underline"
        style={struck ? STRUCK_LINK_STYLE : undefined}
        onPress={() => open(link.url)}
      >
        {shown(link.label)}
      </Text>
    ),
  );
}

export function BotQuestionText({
  text,
  links,
  struck,
  folded,
  prefix,
  ...props
}: Omit<ComponentProps<typeof Text>, "children"> &
  BotQuestionTextStyle & {
    readonly text: string;
    readonly links: BotQuestionLinks;
    readonly prefix?: ReactNode;
  }) {
  const parts = useBotQuestionTextParts(text, links.environmentId);
  return (
    <Text
      // Android loses the lines under and through a text that changes in place, as when a link gets its title.
      key={botQuestionPlainText(parts)}
      numberOfLines={folded ? 1 : undefined}
      {...props}
    >
      {prefix}
      {botQuestionInlineText(parts, links, { struck, folded })}
    </Text>
  );
}
