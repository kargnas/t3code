import { collectComposerModelMentions } from "@t3tools/client-runtime/composer-model-mentions";
import {
  providerSkillHasFile,
  type ProviderMentionSkill,
} from "@t3tools/client-runtime/providerSkills";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { T, useGT } from "gt-react";
import { MousePointerClickIcon } from "lucide-react";
import { Children, cloneElement, isValidElement, type ReactNode, useReducer } from "react";
import { matchInlineSkills } from "@t3tools/shared/inlineSkills";

import { useRightPanelStore } from "~/rightPanelStore";
import { SKILL_CHIP_ICON_SVG } from "../composerInlineChip";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import { ContextChipPopover } from "../contextChipParts";
import { Button } from "../ui/button";
import { PopoverClose } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ModelMentionChip } from "./ModelMentionChip";

function SkillInlineText(props: {
  text: string;
  skills: ReadonlyArray<ProviderMentionSkill>;
  threadRef: ScopedThreadRef | undefined;
  environmentId: EnvironmentId | null;
}) {
  const chips: Array<{ start: number; end: number; node: ReactNode }> = [];
  for (const { start, end, skill, rawText } of matchInlineSkills(props.text, props.skills)) {
    chips.push({
      start,
      end,
      node: (
        <SkillChipPopover
          key={`${start}:${skill.name}`}
          label={formatProviderSkillDisplayName(skill)}
          description={skillPopoverDescription(skill)}
          copyMarkdown={rawText}
          onViewInstructions={skillInstructionsOpener(props.threadRef, skill)}
        />
      ),
    });
  }
  for (const mention of collectComposerModelMentions(props.text)) {
    chips.push({
      start: mention.start,
      end: mention.end,
      node: (
        <ModelMentionChip
          key={`${mention.start}:model`}
          environmentId={props.environmentId}
          instanceId={mention.instanceId}
          model={mention.model}
          source={mention.source}
        />
      ),
    });
  }
  if (chips.length === 0) {
    return <>{props.text}</>;
  }

  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const chip of chips.toSorted((left, right) => left.start - right.start)) {
    if (chip.start < cursor) continue;
    if (chip.start > cursor) {
      nodes.push(props.text.slice(cursor, chip.start));
    }
    nodes.push(chip.node);
    cursor = chip.end;
  }
  if (cursor < props.text.length) {
    nodes.push(props.text.slice(cursor));
  }
  return <>{nodes}</>;
}

export function renderSkillInlineMarkdownChildren(
  children: ReactNode,
  skills: ReadonlyArray<ProviderMentionSkill>,
  threadRef: ScopedThreadRef | undefined,
  environmentId: EnvironmentId | null,
): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child === "string") {
      return (
        <SkillInlineText
          text={child}
          skills={skills}
          threadRef={threadRef}
          environmentId={environmentId}
        />
      );
    }
    if (!isValidElement<{ children?: ReactNode; node?: { tagName?: string } }>(child)) {
      return child;
    }
    // Custom markdown components replace intrinsic types; check their hast tags.
    const markdownTagName = typeof child.type === "string" ? child.type : child.props.node?.tagName;
    if (markdownTagName === "code" || markdownTagName === "a") {
      return child;
    }
    if (!("children" in child.props)) {
      return child;
    }
    return cloneElement(
      child,
      undefined,
      renderSkillInlineMarkdownChildren(child.props.children, skills, threadRef, environmentId),
    );
  });
}

export function skillPopoverDescription(
  skill: Pick<ProviderMentionSkill, "description" | "shortDescription">,
) {
  return skill.description?.trim() || skill.shortDescription?.trim() || null;
}

export function skillInstructionsOpener(
  threadRef: ScopedThreadRef | null | undefined,
  skill: Pick<ProviderMentionSkill, "path"> | undefined,
) {
  const path = skill?.path;
  if (!threadRef || !path || !providerSkillHasFile({ path })) return undefined;
  return () => useRightPanelStore.getState().openFile(threadRef, path);
}

export function SkillChipPopover(props: {
  label: string;
  description: string | null | undefined;
  copyMarkdown?: string | undefined;
  onViewInstructions: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <ContextChipPopover
      kind="skill"
      icon={<SkillChipIcon />}
      label={props.label}
      accessibleLabel={gt`Skill ${{ label: props.label }}`}
      copyMarkdown={props.copyMarkdown}
    >
      <div className="space-y-3 p-2 text-sm">
        <p className="font-medium">{props.label}</p>
        <p>{props.description || gt`No description is available for this skill.`}</p>
        {props.onViewInstructions ? (
          <PopoverClose
            render={<Button variant="outline" size="sm" />}
            onClick={props.onViewInstructions}
          >
            <T>View instructions</T>
          </PopoverClose>
        ) : null}
      </div>
    </ContextChipPopover>
  );
}

export function ComposerSkillChip(props: {
  label: string;
  description: string | null | undefined;
  onViewInstructions: (() => void) | undefined;
  onConvertToText: (() => void) | undefined;
}) {
  const gt = useGT();
  const [mountKey, remountToCloseTooltip] = useReducer((key: number) => key + 1, 0);
  const { label, description, onViewInstructions, onConvertToText } = props;
  return (
    <SharedTooltipTrigger
      key={mountKey}
      render={
        <ContextChip
          kind="skill"
          {...(onConvertToText
            ? {
                render: <button type="button" />,
                onClick: onConvertToText,
                "aria-label": gt`Skill ${{ label }}. Turn into plain text`,
              }
            : { tabIndex: 0, "aria-label": gt`Skill ${{ label }}` })}
          // Otherwise the press selects the chip in ProseMirror, and the editor loses its caret.
          onMouseDown={(event) => event.preventDefault()}
          // A button clicks when Enter goes down, and a held Enter would repeat into the editor.
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          onKeyUp={(event) => {
            if (event.key === "Enter") onConvertToText?.();
          }}
        >
          <SkillChipIcon />
          <ContextChipLabel>{label}</ContextChipLabel>
        </ContextChip>
      }
      className="w-80 max-w-[calc(100vw-2rem)] text-left *:flex-1"
      label={
        <div className="flex max-h-[calc(var(--available-height)-0.5rem-2px)] flex-col gap-2 py-1">
          <p className="font-medium">{label}</p>
          <p className="line-clamp-6 text-muted-foreground">
            {description || gt`No description is available for this skill.`}
          </p>
          {onConvertToText || onViewInstructions ? (
            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
              {onConvertToText ? (
                <span className="flex min-w-0 items-center gap-1.5">
                  <MousePointerClickIcon aria-hidden className="size-3.5 shrink-0" />
                  <T>Click to turn into plain text</T>
                </span>
              ) : null}
              {onViewInstructions ? (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    remountToCloseTooltip();
                    onViewInstructions();
                  }}
                >
                  <T>View instructions</T>
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      }
    />
  );
}

export function SkillChipIcon() {
  return (
    <span
      aria-hidden="true"
      className="contents"
      dangerouslySetInnerHTML={{ __html: SKILL_CHIP_ICON_SVG }}
    />
  );
}
