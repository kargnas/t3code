import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { BellIcon, BellOffIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { useSetCompletionNotifications } from "../hooks/useSetCompletionNotifications";
import { cn } from "../lib/utils";
import { useEnvironmentScope } from "../state/session";
import { Button } from "./ui/button";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

export function CompletionMuteIndicator(props: {
  readonly threadRef: ScopedThreadRef;
  readonly inHeader?: boolean;
  readonly disabled?: boolean | undefined;
}) {
  const { threadRef, inHeader, disabled } = props;
  const gt = useGT();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const setCompletionNotifications = useSetCompletionNotifications();
  if (disabled || !canOperate) {
    return (
      <BellOffIcon
        role="img"
        aria-label={gt`Completion notifications muted`}
        className={
          inHeader
            ? "mx-1.5 size-4 shrink-0 text-(--contrast-muted-foreground)"
            : "size-3 shrink-0 text-muted-foreground/65"
        }
      />
    );
  }
  const label = gt`Unmute completion notifications`;
  const unmute = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    void setCompletionNotifications(threadRef, false);
  };
  const iconSizeClassName = inHeader ? "size-4" : "size-3";
  return (
    <SharedTooltipTrigger
      label={label}
      side={inHeader ? "bottom" : "top"}
      render={
        inHeader ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            onClick={unmute}
            className="group/unmute"
          />
        ) : (
          <button
            type="button"
            aria-label={label}
            onClick={unmute}
            className="group/unmute inline-flex cursor-pointer items-center rounded-sm text-muted-foreground/65 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        )
      }
    >
      <BellOffIcon
        aria-hidden
        className={cn(
          "shrink-0 group-hover/unmute:hidden group-focus-visible/unmute:hidden",
          iconSizeClassName,
        )}
      />
      <BellIcon
        aria-hidden
        className={cn(
          "hidden shrink-0 group-hover/unmute:block group-focus-visible/unmute:block",
          iconSizeClassName,
        )}
      />
    </SharedTooltipTrigger>
  );
}
