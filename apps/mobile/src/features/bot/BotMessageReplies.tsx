import { scopedThreadKey } from "@t3tools/client-runtime/environment";

import type { ReactNode } from "react";

import {
  getQueuedRunEdit,
  isQueuedRunEditSaving,
  queuedEditDraftKey,
} from "../../state/queued-run-edit";
import { requestComposerDraftFocus, setComposerDraftReply } from "../../state/use-composer-drafts";
import { StartReplyContext } from "../threads/MessageReply";
import type { ResponseContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

/** Lets the messages of the bot's conversation be replied to; other threads only show replies. */
export function BotMessageReplies(props: {
  readonly botRef: ScopedThreadRef;
  readonly children: ReactNode;
}) {
  const threadKey = scopedThreadKey(props.botRef);
  const startReply = (reply: ResponseContextRecord) => {
    // A save in flight clears its draft, so a reply picked meanwhile is for the next message.
    const edit = isQueuedRunEditSaving(threadKey) ? null : getQueuedRunEdit(threadKey);
    const draftKey = edit === null ? threadKey : queuedEditDraftKey(threadKey, edit.runId);
    setComposerDraftReply(draftKey, reply);
    requestComposerDraftFocus(draftKey);
  };
  return <StartReplyContext value={startReply}>{props.children}</StartReplyContext>;
}
