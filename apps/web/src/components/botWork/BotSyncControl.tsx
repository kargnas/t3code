import { useAtomValue } from "@effect/atom-react";
import {
  BOT_SYNC_INELIGIBLE_NO_BOT,
  BOT_SYNC_INELIGIBLE_PAIRED_ELSEWHERE,
  BOT_SYNC_INELIGIBLE_UNSUPPORTED_VERSION,
  botModelSubstitutionMessage,
  botSyncAgeSeconds,
  botSyncSkippedFileMessage,
  deriveBotSyncPresentation,
  resolveBotSyncCandidates,
  type BotSyncPresentation,
} from "@t3tools/client-runtime/state/bot-sync";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import { useNavigate } from "@tanstack/react-router";
import { part, plural, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowRightLeftIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  Link2Icon,
  RefreshCwIcon,
  SettingsIcon,
  ShieldAlertIcon,
  UnlinkIcon,
  WifiOffIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { botSync } from "../../state/botSync";
import { useEnvironmentIdentities, useEnvironments } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Separator } from "../ui/separator";
import { Spinner } from "../ui/spinner";
import { AuthAccessWriteScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { BotSyncCandidate, BotSyncStatus } from "@t3tools/contracts/botSync";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

function formatAgeLabel(
  gt: ReturnType<typeof useGT>,
  iso: string | null,
  serverNowMs: number,
): string {
  const seconds = botSyncAgeSeconds(iso, serverNowMs);
  if (seconds === null) return gt`Never`;
  if (seconds < 60) return gt`${{ seconds }}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return gt`${{ minutes }}m ago`;
  const hours = Math.floor(minutes / 60);
  return gt`${{ hours }}h ago`;
}

function formatIneligibleReason(gt: ReturnType<typeof useGT>, reason: string | null): string {
  switch (reason) {
    case "Requires full-access peer link":
      return gt`Needs full-access link`;
    case "Peer link expired":
      return gt`Link expired`;
    case "Peer is currently unreachable":
      return gt`Offline right now`;
    case BOT_SYNC_INELIGIBLE_UNSUPPORTED_VERSION:
      return gt`Needs T3 Code update`;
    case BOT_SYNC_INELIGIBLE_NO_BOT:
      return gt`Bot not set up`;
    case BOT_SYNC_INELIGIBLE_PAIRED_ELSEWHERE:
      return gt`Paired with another machine`;
    default:
      return reason ?? gt`Not available`;
  }
}

function errorMessageFromUnknown(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim().length > 0
  ) {
    return error.message;
  }
  return fallback;
}

function badgeVariantFor(
  presentation: BotSyncPresentation,
  switching: boolean,
): "success" | "info" | "warning" | "error" {
  if (switching) return "info";
  return presentation.tone;
}

function BadgeIcon({
  kind,
  switching,
}: {
  readonly kind: BotSyncPresentation["kind"];
  readonly switching: boolean;
}) {
  if (switching) return <Spinner />;
  switch (kind) {
    case "off":
    case "no-main-machine":
    case "different-model":
    case "stale":
    case "error":
      return <AlertTriangleIcon aria-hidden />;
    case "peer-offline":
      return <WifiOffIcon aria-hidden />;
    case "failover-active":
      return <ArrowRightLeftIcon aria-hidden />;
    case "healthy-primary":
      return <CheckCircle2Icon aria-hidden />;
    case "healthy-standby":
      return <RefreshCwIcon aria-hidden />;
  }
}

export function BotSyncControl({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const identities = useEnvironmentIdentities();
  const { presentationById } = useEnvironments();
  const status = useAtomValue(botSync.statusValueAtom(environmentId));
  const canConfigurePair = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const runRefresh = useAtomCommand(botSync.refreshStatus, {
    label: "refresh bot sync status",
    reportFailure: false,
  });
  const runLoadCandidates = useAtomCommand(botSync.loadCandidates, {
    label: "load bot sync candidates",
    reportFailure: false,
  });
  const runPair = useAtomCommand(botSync.pair, {
    label: "pair bot sync",
    reportFailure: false,
  });
  const runUnpair = useAtomCommand(botSync.unpair, {
    label: "unpair bot sync",
    reportFailure: false,
  });
  const runFailover = useAtomCommand(botSync.failover, {
    label: "switch bot primary",
    reportFailure: false,
  });
  const runSyncNow = useAtomCommand(botSync.syncNow, {
    label: "sync bot now",
    reportFailure: false,
  });

  const [open, setOpen] = useState(false);
  const [candidates, setCandidates] = useState<ReadonlyArray<BotSyncCandidate> | null>(null);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [selectedPeerId, setSelectedPeerId] = useState<EnvironmentId | null>(null);
  const [preferredPrimaryChoice, setPreferredPrimaryChoice] = useState<"local" | "peer">("local");
  const [gitAutoPush, setGitAutoPush] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmUnpair, setConfirmUnpair] = useState(false);
  const [confirmForceTakeover, setConfirmForceTakeover] = useState(false);

  const presentation = deriveBotSyncPresentation(status);
  if (status === null || presentation === null) return null;

  const labelOf = (id: EnvironmentId | null, fallbackLabel?: string | null) => {
    if (id === null) return gt`Unknown`;
    return (
      identities.find((identity) => identity.environmentId === id)?.label ?? fallbackLabel ?? id
    );
  };

  const switching = busyAction === "failover";
  const serverNowMs = Date.parse(status.serverTime);
  const syncAge = formatAgeLabel(gt, status.lastSyncAt, serverNowMs);
  const heartbeatAge = formatAgeLabel(gt, status.lastHeartbeatAt, serverNowMs);
  const gitPushAge = formatAgeLabel(gt, status.lastGitPushAt, serverNowMs);
  const localLabel = labelOf(environmentId);
  const peerName = labelOf(status.peerEnvironmentId, status.peerLabel);
  const primaryName = labelOf(status.primaryEnvironmentId, status.peerLabel);
  const preferredPrimaryName = labelOf(status.preferredPrimaryId, status.peerLabel);

  const triggerLabel = (() => {
    if (switching) return gt`Moving bot…`;
    switch (presentation.kind) {
      case "off":
        return gt`Sync off`;
      case "no-main-machine":
        return gt`No main machine`;
      case "different-model":
        return gt`Different model`;
      case "peer-offline":
        return status.role === "standby" ? gt`Bot machine offline` : gt`Backup offline`;
      case "error":
        return gt`Sync error`;
      case "stale":
        return status.lastSyncAt === null ? gt`First sync pending` : gt`Sync delayed`;
      case "failover-active":
        return gt`Running as backup`;
      case "healthy-primary":
        return gt`Running bot`;
      case "healthy-standby":
        return gt`Backup ready`;
    }
  })();

  const resolvedCandidates = resolveBotSyncCandidates({
    candidates: candidates ?? [],
    currentPeerId: status.peerEnvironmentId,
    hasBotOf: (candidateId) => {
      const serverConfig = presentationById.get(candidateId)?.serverConfig ?? null;
      return serverConfig === null ? null : serverConfig.bot !== undefined;
    },
  });
  const eligibleCandidates = resolvedCandidates.eligible;
  const ineligibleCandidates = resolvedCandidates.ineligible;
  const effectivePeerId =
    selectedPeerId !== null && eligibleCandidates.some((c) => c.environmentId === selectedPeerId)
      ? selectedPeerId
      : resolvedCandidates.defaultPeerId;

  const needsSetup = !status.enabled || status.role === null;
  const loadPairingData = () => {
    setActionError(null);
    void runRefresh(environmentId);
    if (needsSetup && canConfigurePair) {
      setLoadingCandidates(true);
      void runLoadCandidates(environmentId).then((result) => {
        setLoadingCandidates(false);
        if (result._tag === "Success") {
          setCandidates(result.value.candidates);
        } else if (!isAtomCommandInterrupted(result)) {
          setActionError(
            errorMessageFromUnknown(
              squashAtomCommandFailure(result),
              gt`Could not load linked machines. Try again in a moment.`,
            ),
          );
        }
      });
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      setConfirmUnpair(false);
      setConfirmForceTakeover(false);
      loadPairingData();
    }
  };

  const handlePair = () => {
    if (effectivePeerId === null) return;
    setBusyAction("pair");
    setActionError(null);
    void runPair({
      environmentId,
      request: {
        peerEnvironmentId: effectivePeerId,
        preferredPrimaryId: preferredPrimaryChoice === "local" ? environmentId : effectivePeerId,
        gitAutoPush,
      },
    }).then((result) => {
      setBusyAction(null);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setActionError(
          errorMessageFromUnknown(
            squashAtomCommandFailure(result),
            gt`Could not turn on bot sync. Try again in a moment.`,
          ),
        );
      }
    });
  };

  const handleSyncNow = () => {
    setBusyAction("sync");
    setActionError(null);
    void runSyncNow(environmentId).then((result) => {
      setBusyAction(null);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setActionError(
          errorMessageFromUnknown(
            squashAtomCommandFailure(result),
            gt`Could not sync right now. Try again in a moment.`,
          ),
        );
      }
    });
  };

  const handleFailover = (action: "promote-local" | "handover-to-peer", force?: boolean) => {
    setBusyAction("failover");
    setActionError(null);
    setConfirmForceTakeover(false);
    void runFailover({
      environmentId,
      request: { action, ...(force ? { force: true } : {}) },
    }).then((result) => {
      setBusyAction(null);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setActionError(
          errorMessageFromUnknown(
            squashAtomCommandFailure(result),
            gt`Could not move the bot to the other machine. Try again in a moment.`,
          ),
        );
      }
    });
  };

  const handleUnpair = () => {
    setBusyAction("unpair");
    setActionError(null);
    setConfirmUnpair(false);
    void runUnpair(environmentId).then((result) => {
      setBusyAction(null);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setActionError(
          errorMessageFromUnknown(
            squashAtomCommandFailure(result),
            gt`Could not disconnect bot sync. Try again in a moment.`,
          ),
        );
      }
    });
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Badge
            render={<button type="button" />}
            size="control"
            variant={badgeVariantFor(presentation, switching)}
            aria-label={gt`Bot sync status: ${{ label: triggerLabel }}`}
          />
        }
      >
        <BadgeIcon kind={presentation.kind} switching={switching} />
        <span className="truncate">{triggerLabel}</span>
        {!switching && status.enabled && !presentation.prominent && status.lastSyncAt !== null ? (
          <span className="opacity-75 tabular-nums @max-md:hidden">· {syncAge}</span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="start" width="lg">
        <div className="flex flex-col gap-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 truncate font-medium text-foreground text-sm">
              {gt`Bot sync`}
            </div>
            <Badge size="sm" variant={badgeVariantFor(presentation, switching)}>
              {triggerLabel}
            </Badge>
          </div>

          {status.modelSubstitution ? (
            <div className="rounded-lg border border-warning/25 bg-warning/8 p-3 text-warning-foreground">
              <p className="font-medium">{gt`Bot runs on a different model`}</p>
              <p className="mt-1">{m(botModelSubstitutionMessage(status.modelSubstitution))}</p>
            </div>
          ) : null}

          {status.skippedFiles?.length ? (
            <div className="rounded-lg border border-warning/25 bg-warning/8 p-3 text-warning-foreground">
              <p className="font-medium">{gt`Files skipped on this machine`}</p>
              <ul className="mt-1 space-y-1 wrap-anywhere">
                {status.skippedFiles.map((file) => (
                  <li key={file.path}>{m(botSyncSkippedFileMessage(file))}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {needsSetup ? (
            <BotSyncSetupPanel
              status={status}
              canConfigurePair={canConfigurePair}
              loadingCandidates={loadingCandidates}
              eligibleCandidates={eligibleCandidates}
              ineligibleCandidates={ineligibleCandidates}
              effectivePeerId={effectivePeerId}
              localLabel={localLabel}
              existingPeerName={status.peerEnvironmentId !== null ? peerName : null}
              preferredPrimaryChoice={preferredPrimaryChoice}
              gitAutoPush={gitAutoPush}
              busyAction={busyAction}
              onSelectPeer={setSelectedPeerId}
              onSelectPreferred={setPreferredPrimaryChoice}
              onToggleGitAutoPush={setGitAutoPush}
              onPair={handlePair}
              onOpenConnections={() => {
                setOpen(false);
                void navigate({ to: "/settings/connections", hash: "remote-environments" });
              }}
            />
          ) : (
            <BotSyncActivePanel
              status={status}
              presentation={presentation}
              environmentId={environmentId}
              localLabel={localLabel}
              peerName={peerName}
              primaryName={primaryName}
              preferredPrimaryName={preferredPrimaryName}
              syncAge={syncAge}
              heartbeatAge={heartbeatAge}
              gitPushAge={gitPushAge}
              canConfigurePair={canConfigurePair}
              canOperate={canOperate}
              busyAction={busyAction}
              confirmUnpair={confirmUnpair}
              confirmForceTakeover={confirmForceTakeover}
              onSyncNow={handleSyncNow}
              onFailover={handleFailover}
              onAskForceTakeover={() => setConfirmForceTakeover(true)}
              onCancelForceTakeover={() => setConfirmForceTakeover(false)}
              onAskUnpair={() => setConfirmUnpair(true)}
              onCancelUnpair={() => setConfirmUnpair(false)}
              onUnpair={handleUnpair}
            />
          )}

          {actionError !== null ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-destructive-foreground"
            >
              {actionError}
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function BotSyncSetupPanel(props: {
  readonly status: BotSyncStatus;
  readonly canConfigurePair: boolean;
  readonly loadingCandidates: boolean;
  readonly eligibleCandidates: ReadonlyArray<BotSyncCandidate>;
  readonly ineligibleCandidates: ReadonlyArray<BotSyncCandidate>;
  readonly effectivePeerId: EnvironmentId | null;
  readonly localLabel: string;
  readonly existingPeerName: string | null;
  readonly preferredPrimaryChoice: "local" | "peer";
  readonly gitAutoPush: boolean;
  readonly busyAction: string | null;
  readonly onSelectPeer: (id: EnvironmentId) => void;
  readonly onSelectPreferred: (choice: "local" | "peer") => void;
  readonly onToggleGitAutoPush: (next: boolean) => void;
  readonly onPair: () => void;
  readonly onOpenConnections: () => void;
}) {
  const gt = useGT();
  const [unavailableOpen, setUnavailableOpen] = useState(false);
  const selectedCandidate = props.eligibleCandidates.find(
    (candidate) => candidate.environmentId === props.effectivePeerId,
  );
  const peerLabel = selectedCandidate?.label ?? gt`Second machine`;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-col gap-0.5 rounded-lg border border-warning/25 bg-warning/8 px-3 py-2.5 text-warning-foreground">
        <div className="font-medium text-xs">{gt`Right now`}</div>
        {props.status.enabled ? (
          <p className="leading-snug">
            {props.existingPeerName !== null
              ? gt`Chats and files already sync with ${{ peer: props.existingPeerName }}, but no main machine is set.`
              : gt`File sync is on, but no main machine is set.`}
          </p>
        ) : (
          <p className="leading-snug">
            {gt`Only this machine runs the bot. Connect a second machine to keep a synced copy you can switch to.`}
          </p>
        )}
      </div>

      {!props.canConfigurePair ? (
        <p className="text-muted-foreground leading-relaxed">
          {gt`You need access-management permission on this machine to turn on bot sync.`}
        </p>
      ) : props.loadingCandidates ? (
        <div className="flex items-center gap-2 py-2 text-muted-foreground">
          <Spinner />
          <span>{gt`Checking linked machines…`}</span>
        </div>
      ) : props.eligibleCandidates.length === 0 ? (
        <div className="flex flex-col gap-2.5">
          <p className="text-muted-foreground leading-relaxed">
            {gt`No other machine is ready to connect yet. Link another updated machine with full access in Connections settings.`}
          </p>
          {props.ineligibleCandidates.length > 0 ? (
            <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 p-3">
              {props.ineligibleCandidates.map((candidate) => (
                <div
                  key={candidate.environmentId}
                  className="flex items-center justify-between gap-2 text-muted-foreground"
                >
                  <span className="min-w-0 truncate font-medium text-foreground">
                    {candidate.label}
                  </span>
                  <span className="shrink-0">
                    {formatIneligibleReason(gt, candidate.ineligibleReason)}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          <Button size="sm" variant="outline" onClick={props.onOpenConnections}>
            <SettingsIcon aria-hidden />
            {gt`Open Connections settings`}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          <Separator />

          <div className="flex flex-col gap-0.5">
            <div className="font-medium text-foreground">
              {props.status.enabled ? gt`Choose the main machine` : gt`Set up bot sync`}
            </div>
            <p className="text-muted-foreground">
              {gt`Nothing changes until you press the button below.`}
            </p>
          </div>

          <div className="flex flex-col gap-1">
            <div className="font-medium text-muted-foreground">{gt`Second machine`}</div>
            <RadioGroup
              value={props.effectivePeerId ?? ""}
              onValueChange={(value) => {
                if (typeof value === "string" && value.length > 0) {
                  props.onSelectPeer(value as EnvironmentId);
                }
              }}
            >
              <div className="flex flex-col gap-1.5">
                {props.eligibleCandidates.map((candidate) => {
                  const selected = candidate.environmentId === props.effectivePeerId;
                  const isAlreadySyncing =
                    candidate.environmentId === props.status.peerEnvironmentId;
                  return (
                    <label
                      key={candidate.environmentId}
                      className={cn(
                        "flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 transition-colors",
                        selected
                          ? "border-primary/40 bg-primary/8"
                          : "border-border/70 hover:bg-accent/50",
                      )}
                    >
                      <Radio value={candidate.environmentId} />
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {candidate.label}
                      </span>
                      {isAlreadySyncing ? (
                        <Badge size="sm" variant="info">
                          {gt`Syncing files`}
                        </Badge>
                      ) : null}
                    </label>
                  );
                })}
              </div>
            </RadioGroup>

            {props.ineligibleCandidates.length > 0 ? (
              <Collapsible open={unavailableOpen} onOpenChange={setUnavailableOpen}>
                <CollapsibleTrigger className="flex w-full items-center gap-1.5 py-1 text-muted-foreground transition-colors hover:text-foreground">
                  <ChevronRightIcon
                    aria-hidden
                    className={cn(
                      "size-3.5 shrink-0 transition-transform",
                      unavailableOpen && "rotate-90",
                    )}
                  />
                  <span>
                    {gt`${plural(
                      { count: props.ineligibleCandidates.length },
                      {
                        one: part`${{ count: props.ineligibleCandidates.length }} unavailable machine`,
                        other: part`${{ count: props.ineligibleCandidates.length }} unavailable machines`,
                      },
                    )}`}
                  </span>
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <div className="mt-1 flex flex-col gap-1.5 rounded-lg border border-border/60 bg-muted/30 p-2.5">
                    {props.ineligibleCandidates.map((candidate) => (
                      <div
                        key={candidate.environmentId}
                        className="flex items-center justify-between gap-2 text-muted-foreground"
                      >
                        <span className="min-w-0 truncate text-foreground">{candidate.label}</span>
                        <span className="shrink-0">
                          {formatIneligibleReason(gt, candidate.ineligibleReason)}
                        </span>
                      </div>
                    ))}
                  </div>
                </CollapsiblePanel>
              </Collapsible>
            ) : null}
          </div>

          <div className="flex flex-col gap-1">
            <div className="font-medium text-muted-foreground">
              {gt`Which machine runs the bot normally?`}
            </div>
            <RadioGroup
              value={props.preferredPrimaryChoice}
              onValueChange={(value) => {
                if (value === "local" || value === "peer") {
                  props.onSelectPreferred(value);
                }
              }}
            >
              <div className="flex flex-col gap-1.5">
                <label
                  className={cn(
                    "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-1.5 transition-colors",
                    props.preferredPrimaryChoice === "local"
                      ? "border-primary/40 bg-primary/8"
                      : "border-border/70 hover:bg-accent/50",
                  )}
                >
                  <Radio value="local" className="mt-0.5" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-foreground">
                        {props.localLabel}
                      </span>
                      <Badge size="sm" variant="secondary">
                        {gt`This machine`}
                      </Badge>
                    </span>
                    <span className="text-muted-foreground">
                      {props.preferredPrimaryChoice === "local"
                        ? gt`Runs the bot normally`
                        : gt`Backup you can move the bot to`}
                    </span>
                  </span>
                </label>

                <label
                  className={cn(
                    "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-1.5 transition-colors",
                    props.preferredPrimaryChoice === "peer"
                      ? "border-primary/40 bg-primary/8"
                      : "border-border/70 hover:bg-accent/50",
                  )}
                >
                  <Radio value="peer" className="mt-0.5" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate font-medium text-foreground">{peerLabel}</span>
                    <span className="text-muted-foreground">
                      {props.preferredPrimaryChoice === "peer"
                        ? gt`Runs the bot normally`
                        : gt`Backup you can move the bot to`}
                    </span>
                  </span>
                </label>
              </div>
            </RadioGroup>
          </div>

          <div className="flex flex-col gap-1">
            <div className="font-medium text-muted-foreground">{gt`Behavior when turned on`}</div>
            <div className="flex flex-col gap-0.5">
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1 transition-colors hover:bg-accent/50">
                <Checkbox
                  checked={props.gitAutoPush}
                  onCheckedChange={props.onToggleGitAutoPush}
                  className="mt-0.5"
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-medium text-foreground">
                    {gt`Back up bot folder to Git regularly`}
                  </span>
                  <span className="text-muted-foreground leading-snug">
                    {gt`Uploads new commits in the bot folder to its remote repository automatically.`}
                  </span>
                </span>
              </label>
            </div>
          </div>

          <Button
            size="sm"
            disabled={props.effectivePeerId === null || props.busyAction !== null}
            onClick={props.onPair}
          >
            {props.busyAction === "pair" ? <Spinner /> : <Link2Icon aria-hidden />}
            {props.busyAction === "pair"
              ? gt`Turning on…`
              : props.status.enabled
                ? gt`Set the main machine`
                : gt`Turn on bot sync`}
          </Button>
        </div>
      )}
    </div>
  );
}

function BotSyncActivePanel(props: {
  readonly status: BotSyncStatus;
  readonly presentation: BotSyncPresentation;
  readonly environmentId: EnvironmentId;
  readonly localLabel: string;
  readonly peerName: string;
  readonly primaryName: string;
  readonly preferredPrimaryName: string;
  readonly syncAge: string;
  readonly heartbeatAge: string;
  readonly gitPushAge: string;
  readonly canConfigurePair: boolean;
  readonly canOperate: boolean;
  readonly busyAction: string | null;
  readonly confirmUnpair: boolean;
  readonly confirmForceTakeover: boolean;
  readonly onSyncNow: () => void;
  readonly onFailover: (action: "promote-local" | "handover-to-peer", force?: boolean) => void;
  readonly onAskForceTakeover: () => void;
  readonly onCancelForceTakeover: () => void;
  readonly onAskUnpair: () => void;
  readonly onCancelUnpair: () => void;
  readonly onUnpair: () => void;
}) {
  const gt = useGT();
  const { status, presentation } = props;
  const switching = props.busyAction === "failover";
  const primaryIsLocal = status.role === "primary";
  const standbyIsLocal = !primaryIsLocal;
  const standbyName = primaryIsLocal ? props.peerName : props.localLabel;
  const isFailoverActive =
    status.role === "primary" &&
    status.preferredPrimaryId !== null &&
    status.preferredPrimaryId !== status.environmentId;
  const peerOffline = status.peerConnection === "unreachable";

  const statusNotice: {
    readonly tone: "info" | "warning" | "error";
    readonly text: string;
  } | null = (() => {
    if (switching) {
      return {
        tone: "info",
        text: gt`Moving the bot to the other machine. Wait a moment while chats and schedules sync.`,
      };
    }
    if (peerOffline) {
      if (primaryIsLocal) {
        return {
          tone: "error",
          text: gt`Cannot reach ${{ peer: props.peerName }}. This machine keeps running the bot, and changes will sync once it reconnects.`,
        };
      }
      return {
        tone: "error",
        text: gt`Cannot reach ${{ peer: props.peerName }}. Use the button below if you want this machine to take over.`,
      };
    }
    if (status.lastSyncError !== null) {
      return {
        tone: "error",
        text: gt`Sync failed: ${{ error: status.lastSyncError }}`,
      };
    }
    if (isFailoverActive) {
      return {
        tone: "warning",
        text: gt`This machine is running the bot in place of ${{ preferred: props.preferredPrimaryName }}. Move the bot back below when ${{ preferred: props.preferredPrimaryName }} is ready.`,
      };
    }
    if (status.diverged) {
      return {
        tone: "warning",
        text: gt`Both machines changed while disconnected. The next sync merges them and keeps a backup copy.`,
      };
    }
    if (presentation.kind === "stale") {
      return {
        tone: "warning",
        text:
          status.lastSyncAt === null
            ? gt`Waiting for the first sync with ${{ peer: props.peerName }} to finish.`
            : gt`Sync is taking longer than usual. Try syncing now.`,
      };
    }
    return null;
  })();

  const primaryRoleDetail = (() => {
    if (switching) return gt`Handing off to the other machine…`;
    if (primaryIsLocal && isFailoverActive) {
      return gt`Running your bot in place of the main machine.`;
    }
    if (primaryIsLocal) return gt`This machine is running your bot right now.`;
    if (peerOffline) return gt`Cannot reach this machine right now.`;
    return gt`Running your bot right now · Connected.`;
  })();

  const standbyRoleDetail = (() => {
    if (switching) return gt`Getting ready to run the bot…`;
    if (standbyIsLocal) return gt`Synced and waiting.`;
    if (peerOffline) return gt`Offline right now. Cannot take over until it reconnects.`;
    if (isFailoverActive) return gt`Reconnected · Ready to take the bot back.`;
    return gt`Synced and waiting · Connected.`;
  })();

  const primaryDotClass =
    !primaryIsLocal && peerOffline
      ? "bg-destructive"
      : isFailoverActive
        ? "bg-warning"
        : "bg-success";

  const standbyDotClass =
    !standbyIsLocal && peerOffline ? "bg-destructive" : "bg-muted-foreground/60";

  return (
    <div className="flex flex-col gap-3">
      {statusNotice !== null ? (
        <div
          aria-live="polite"
          className={cn(
            "flex items-start gap-2 rounded-lg border p-3 leading-relaxed",
            statusNotice.tone === "error"
              ? "border-destructive/30 bg-destructive/10 text-destructive-foreground"
              : statusNotice.tone === "warning"
                ? "border-warning/25 bg-warning/8 text-warning-foreground"
                : "border-info/25 bg-info/8 text-info-foreground",
          )}
        >
          {switching ? <Spinner className="mt-0.5 shrink-0" /> : null}
          <span className="min-w-0 flex-1">{statusNotice.text}</span>
        </div>
      ) : null}

      <div className="flex flex-col rounded-lg border border-border/70">
        <div className="flex items-start gap-2.5 p-3">
          <span aria-hidden className={cn("mt-1 size-2 shrink-0 rounded-full", primaryDotClass)} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-medium text-foreground">{props.primaryName}</span>
                {primaryIsLocal ? (
                  <Badge size="sm" variant="secondary">
                    {gt`This machine`}
                  </Badge>
                ) : null}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {isFailoverActive ? gt`Running as backup` : gt`Running bot now`}
              </span>
            </div>
            <p className="text-muted-foreground leading-snug">{primaryRoleDetail}</p>
          </div>
        </div>

        <Separator />

        <div className="flex items-start gap-2.5 p-3">
          <span aria-hidden className={cn("mt-1 size-2 shrink-0 rounded-full", standbyDotClass)} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-medium text-foreground">{standbyName}</span>
                {standbyIsLocal ? (
                  <Badge size="sm" variant="secondary">
                    {gt`This machine`}
                  </Badge>
                ) : null}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {isFailoverActive ? gt`Main machine` : gt`Backup machine`}
              </span>
            </div>
            <p className="text-muted-foreground leading-snug">{standbyRoleDetail}</p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-muted-foreground">
        <span>{gt`Last sync`}</span>
        <span className="text-right font-medium text-foreground tabular-nums">{props.syncAge}</span>
        <span>{gt`Last check`}</span>
        <span className="text-right font-medium text-foreground tabular-nums">
          {props.heartbeatAge}
        </span>
        <span>{gt`Scheduled tasks`}</span>
        <span className="text-right font-medium text-foreground tabular-nums">
          {status.pendingRunCount > 0
            ? gt`${{ schedules: status.scheduledTaskCount }} tasks · ${{ queued: status.pendingRunCount }} queued`
            : gt`${plural(
                { count: status.scheduledTaskCount },
                {
                  one: part`${{ count: status.scheduledTaskCount }} task`,
                  other: part`${{ count: status.scheduledTaskCount }} tasks`,
                },
              )}`}
        </span>
        {status.gitAutoPush ? (
          <>
            <span>{gt`Git backup`}</span>
            <span className="truncate text-right font-medium text-foreground tabular-nums">
              {status.lastGitPushError !== null
                ? status.lastGitPushError
                : status.lastGitPushAt !== null
                  ? props.gitPushAge
                  : gt`Up to date`}
            </span>
          </>
        ) : null}
      </div>

      <Separator />

      {props.canOperate ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              className="min-w-0 flex-1"
              disabled={props.busyAction !== null}
              onClick={props.onSyncNow}
            >
              {props.busyAction === "sync" ? <Spinner /> : <RefreshCwIcon aria-hidden />}
              {props.busyAction === "sync" ? gt`Syncing…` : gt`Sync now`}
            </Button>

            {status.role === "primary" ? (
              <Button
                size="sm"
                variant="outline"
                className="min-w-0 flex-1"
                disabled={props.busyAction !== null || status.peerConnection !== "connected"}
                onClick={() => props.onFailover("handover-to-peer")}
              >
                {switching ? <Spinner /> : <ArrowRightLeftIcon aria-hidden />}
                {switching
                  ? gt`Moving…`
                  : isFailoverActive
                    ? gt`Return to main`
                    : gt`Move to backup`}
              </Button>
            ) : status.peerConnection === "connected" ? (
              <Button
                size="sm"
                variant="outline"
                className="min-w-0 flex-1"
                disabled={props.busyAction !== null}
                onClick={() => props.onFailover("promote-local")}
              >
                {switching ? <Spinner /> : <ArrowRightLeftIcon aria-hidden />}
                {switching ? gt`Moving…` : gt`Run bot here`}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="destructive-outline"
                className="min-w-0 flex-1"
                disabled={props.busyAction !== null}
                onClick={props.onAskForceTakeover}
              >
                <ShieldAlertIcon aria-hidden />
                {gt`Take over now`}
              </Button>
            )}
          </div>

          {props.confirmForceTakeover ? (
            <div className="flex flex-col gap-2 rounded-lg border border-destructive/35 bg-destructive/8 p-3">
              <span className="text-destructive-foreground leading-relaxed">
                {gt`Cannot reach ${{ peer: props.peerName }}. Start running the bot on this machine right now?`}
              </span>
              <div className="flex justify-end gap-1.5">
                <Button size="xs" variant="secondary" onClick={props.onCancelForceTakeover}>
                  {gt`Cancel`}
                </Button>
                <Button
                  size="xs"
                  variant="destructive"
                  disabled={props.busyAction !== null}
                  onClick={() => props.onFailover("promote-local", true)}
                >
                  {gt`Yes, take over`}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {props.canConfigurePair ? (
        props.confirmUnpair ? (
          <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
            <span className="text-muted-foreground leading-relaxed">
              {gt`Stop syncing these two machines? Bot chats and files stay saved on both machines.`}
            </span>
            <div className="flex justify-end gap-1.5">
              <Button size="xs" variant="secondary" onClick={props.onCancelUnpair}>
                {gt`Cancel`}
              </Button>
              <Button
                size="xs"
                variant="destructive"
                disabled={props.busyAction !== null}
                onClick={props.onUnpair}
              >
                {gt`Yes, disconnect`}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            size="xs"
            variant="ghost"
            disabled={props.busyAction !== null}
            onClick={props.onAskUnpair}
          >
            <UnlinkIcon aria-hidden />
            {gt`Disconnect sync`}
          </Button>
        )
      ) : null}
    </div>
  );
}
