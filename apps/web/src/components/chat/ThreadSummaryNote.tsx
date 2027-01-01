import { useAtomValue } from "@effect/atom-react";
import { createThreadSummaryAtoms } from "@t3tools/client-runtime/state/thread-summary";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { textDirection } from "@t3tools/shared/textDirection";

import { T, useLocale } from "gt-react";
import { CheckIcon, TextIcon, UserRoundIcon } from "lucide-react";
import { use, useId, useState, useSyncExternalStore } from "react";

import { isPageInView, subscribePageInView } from "../../lib/documentActivity";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { orchestrationEnvironment } from "../../state/orchestration";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { Spinner } from "../ui/spinner";
import { HiddenThreadContext } from "./backgroundThread";

const threadSummaryAtom = createThreadSummaryAtoms({
  summaryAtom: orchestrationEnvironment.v2.threadSummary,
  serverConfigAtom: serverEnvironment.configValueAtom,
  threadShellAtom: environmentThreadShells.threadShellAtom,
});

export function ThreadSummaryNote({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const headingId = useId();
  const language = useLocale();
  const hidden = use(HiddenThreadContext);
  const view = useOwnerWindow();
  const inView = useSyncExternalStore(
    (listener) => subscribePageInView(listener, view),
    () => isPageInView(view),
  );
  const inSight = inView && !hidden;
  const answer = useAtomValue(threadSummaryAtom(inSight ? threadRef : null, language));
  const [state, setState] = useState(answer);
  if (answer !== null && state !== answer) setState(answer);
  if (state === null || state.type === "none") return null;
  return (
    <div className="chat-content-lane py-3">
      <section
        aria-labelledby={headingId}
        className="flex flex-col gap-1.5 rounded-lg border border-border bg-foreground/8 px-3 py-2.5 text-sm leading-relaxed wrap-anywhere"
      >
        <h3
          id={headingId}
          className="flex items-center gap-1.5 text-xs font-medium text-foreground/75"
        >
          <TextIcon aria-hidden className="size-3.5 shrink-0" />
          <T context="heading of a short summary of the whole thread">Summary</T>
        </h3>
        {state.type === "writing" ? (
          <p className="flex items-center gap-2 text-foreground/75">
            <Spinner aria-hidden size="sm" className="shrink-0" />
            <T context="the thread summary is being written">Writing summary…</T>
          </p>
        ) : (
          <>
            <p dir={textDirection(state.summary.text)}>{state.summary.text}</p>
            {state.summary.userAction === null ? (
              <p className="flex items-center gap-2 text-foreground/75">
                <CheckIcon aria-hidden className="size-3.5 shrink-0" />
                <T context="thread summary: no step of the work waits on the user">
                  Nothing left for you
                </T>
              </p>
            ) : (
              <p className="flex gap-2">
                <UserRoundIcon aria-hidden className="mt-1 size-3.5 shrink-0" />
                <span className="min-w-0">
                  <strong className="me-1 font-semibold">
                    <T context="thread summary label, before what the user has to do next">
                      Your turn
                    </T>
                  </strong>{" "}
                  <bdi>{state.summary.userAction}</bdi>
                </span>
              </p>
            )}
          </>
        )}
      </section>
    </div>
  );
}
