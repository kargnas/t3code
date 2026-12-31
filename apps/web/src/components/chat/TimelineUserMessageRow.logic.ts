import {
  type ChatFileAttachment,
  type ChatImageAttachment,
  type ChatAttachment,
  isFileAttachment,
  isImageAttachment,
  isVideoAttachment,
} from "../../types";
import type {
  ComposerContextRecord,
  KnownComposerContextRecord,
  OrchestrationMessageContext,
} from "@t3tools/contracts/composerContext";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-react";
import { getLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";
import type { MessageResolver } from "~/i18n/messages";
import { asKnownContextRecord, resolveUserMessageContext } from "~/lib/composerContextRecords";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import { voiceMessageDuration } from "@t3tools/shared/speech";

export function userMessageFileLabel(
  file: Pick<ChatFileAttachment, "name" | "source">,
  resolve: MessageResolver = mSource,
) {
  return file.source?._tag === "pasted-text" ? resolve(msg("Pasted text")) : file.name;
}

/** How a user message's files show: as videos, as audio players, or as plain files. */
export function partitionUserMessageFiles(attachments: ReadonlyArray<ChatAttachment> | undefined) {
  const userFiles = (attachments ?? []).filter(isFileAttachment);
  const userVideos = userFiles.filter(isVideoAttachment);
  const userAudio = userFiles.filter(
    (file) =>
      voiceMessageDuration(file) !== null ||
      (file.downloadable !== false && filePreviewKind(file) === "audio"),
  );
  const otherUserFiles = userFiles.filter(
    (file) => !isVideoAttachment(file) && !userAudio.includes(file),
  );
  const unknownAttachments = (attachments ?? []).filter(
    (attachment) => !isImageAttachment(attachment) && !isFileAttachment(attachment),
  );
  return { userVideos, userAudio, otherUserFiles, unknownAttachments };
}

const LONE_IMAGE_MAX_HEIGHT_PX = 192;
/** Keeps a sliver of an image tappable; past it the whole image still shows, letterboxed. */
export const LONE_IMAGE_MIN_SIDE_PX = 24;

/** A lone image's frame in a wide column: its own shape, at most 192px tall and never upscaled. */
export function loneImageFrameSize(natural: { width: number; height: number }) {
  const height = Math.min(natural.height, LONE_IMAGE_MAX_HEIGHT_PX);
  const width = Math.max(
    (height * natural.width) / natural.height,
    Math.min(LONE_IMAGE_MIN_SIDE_PX, natural.width),
  );
  return { width, height };
}

/** The minimum matches the 32px play button so thin clips keep an unclipped tap target. */
export const LONE_VIDEO_LIMITS = { maxWidth: 320, maxHeight: 240, minSide: 32 };

const VIDEO_SIZES_STORAGE_KEY = "t3code.messageVideoSizes";
const MAX_STORED_VIDEO_SIZES = 200;
const VideoSide = Schema.Finite.check(Schema.isGreaterThan(0));
const StoredVideoSizes = Schema.Array(
  Schema.Struct({ id: Schema.String, width: VideoSide, height: VideoSide }),
);

function readStoredVideoSizes() {
  try {
    return getLocalStorageItem(VIDEO_SIZES_STORAGE_KEY, StoredVideoSizes) ?? [];
  } catch (error) {
    console.error(error);
    return [];
  }
}

/** Attachments carry no dimensions; a size measured earlier keeps the row from jumping when it loads again. */
export function readVideoSize(id: string) {
  return readStoredVideoSizes().find((entry) => entry.id === id) ?? null;
}

export function writeVideoSize(id: string, { width, height }: { width: number; height: number }) {
  const stored = readStoredVideoSizes();
  const known = stored.find((entry) => entry.id === id);
  if (known?.width === width && known.height === height) return;
  const others = stored.filter((entry) => entry !== known);
  try {
    setLocalStorageItem(
      VIDEO_SIZES_STORAGE_KEY,
      [{ id, width, height }, ...others].slice(0, MAX_STORED_VIDEO_SIZES),
      StoredVideoSizes,
    );
  } catch (error) {
    console.error(error);
  }
}

/** An annotation owns only the screenshot its record names; messages from before structured context matched by file name. */
function resolvePreviewAnnotationImage(input: {
  record: Extract<KnownComposerContextRecord, { kind: "preview-annotation" }>;
  recordsById: ReadonlyMap<string, ComposerContextRecord>;
  userImages: ReadonlyArray<ChatImageAttachment>;
  legacy: boolean;
}): ChatImageAttachment | null {
  if (input.record.screenshotContextId) {
    const screenshotRecord = asKnownContextRecord(
      input.recordsById.get(input.record.screenshotContextId),
    );
    return screenshotRecord?.kind === "image"
      ? (input.userImages.find((image) => image.id === screenshotRecord.attachmentId) ?? null)
      : null;
  }
  if (!input.legacy) return null;
  return (
    input.userImages.find(
      (image) => image.name === `preview-annotation-${input.record.annotationId}.png`,
    ) ?? null
  );
}

/**
 * What a user message's text and context say about its attachments: the screenshot each preview
 * annotation owns, the attachments its text names, and what is left to show on its own.
 */
export function resolveUserMessageAttachments(input: {
  readonly text: string;
  readonly context: OrchestrationMessageContext | undefined;
  /** The message's images with their preview URLs. */
  readonly userImages: ReadonlyArray<ChatImageAttachment>;
  readonly otherUserFiles: ReadonlyArray<ChatFileAttachment>;
}) {
  const resolvedContext = resolveUserMessageContext({ text: input.text, context: input.context });
  const annotationImages = new Map(
    resolvedContext.records.flatMap((candidate) => {
      const record = asKnownContextRecord(candidate);
      if (record?.kind !== "preview-annotation") return [];
      const image = resolvePreviewAnnotationImage({
        record,
        recordsById: resolvedContext.recordsById,
        userImages: input.userImages,
        legacy: input.context === undefined,
      });
      return image ? [[record.contextId, image] as const] : [];
    }),
  );
  const annotationScreenshotIds = new Set(
    Array.from(annotationImages.values(), (image) => image.id),
  );
  const attachmentReferences = collectComposerContextReferences(resolvedContext.text).flatMap(
    (occurrence) => {
      const record = asKnownContextRecord(resolvedContext.recordsById.get(occurrence.contextId));
      return record?.kind === "file" || record?.kind === "image"
        ? [
            {
              attachmentId: record.attachmentId,
              contextId: occurrence.contextId,
              source: occurrence.source,
            },
          ]
        : [];
    },
  );
  const chippedAttachmentIds = new Set(
    attachmentReferences.map((reference) => reference.attachmentId),
  );
  return {
    resolvedContext,
    annotationImages,
    attachmentReferences,
    regularImages: input.userImages.filter((image) => !annotationScreenshotIds.has(image.id)),
    unchippedFiles: input.otherUserFiles.filter((file) => !chippedAttachmentIds.has(file.id)),
  };
}
