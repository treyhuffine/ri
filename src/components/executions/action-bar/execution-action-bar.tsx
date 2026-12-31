'use client';
import { StatusBadge } from '@/components/system/status-badge';

import { Button } from '@/components/system/button';
import type { WorkspaceRecord } from '@/db/types';
import { useAnswerPlace } from '@/contexts/answered-context';
import { useArchiveWithUndo } from '@/hooks/use-archive-execution';
import { useExecutionActions, useHelpWithError, useSessionPr, type ActionState, type BaseInfo, type OpenablePr, type PrOpenSignal } from '@/hooks/use-execution-actions';
import { apiErrorBody, apiErrorStatus, apiErrorText } from '@/lib/api/client';
import type { ChatSessionWithExecution } from '@/lib/api/dto/records';
import type { PrChecks, PrReviewDecision } from '@/lib/github/pr-status-types';

import { AlertCircle, Archive, ArrowDownToLine, ArrowUpRight, ArrowUpToLine, CheckCircle2, Clock, GitMerge, RotateCw, XCircle } from 'lucide-react';
import { useState } from 'react';
import { ErrorModal } from '../error-modal';
import { ActionButton } from './action-button';
import { CommitButton } from './commit-button';
import { MergeButton } from './merge-button';
import { narrativePr } from './narrative-pr';
import { OpenPrButton } from './open-pr-button';
import { checksSummary } from './pr-checks';
import { PullWatchChip } from './pull-watch-chip';
import { Tip } from '@/components/ui/tip';

interface ExecutionActionBarProps {
  session: ChatSessionWithExecution;
  workspace: WorkspaceRecord | undefined | null;
  /**
   * Size the chip to its content instead of stretching to the row. The
   * desktop header sets this, since the chip sits at its far right next to
   * the layout toggles. The phone gives it a full-width row.
   */
  fit?: boolean;
}

/**
 * The git chip: one sentence describing where the branch stands, tinted by
 * state, with the one next step. Nothing renders for non-git workspaces and
 * not-yet-provisioned worktrees, apart from a linked PR's reference.
 */
export function ExecutionActionBar({ session, workspace, fit = false }: ExecutionActionBarProps) {
  const { state, base, openablePr, push, pullBase, pullUpstream, retrySetup, resolveConflicts } = useExecutionActions(
    session,
    workspace?.isGit ?? false,
  );
  const { archive, isPending: archivePending } = useArchiveWithUndo(!!useAnswerPlace());
  const helpWithError = useHelpWithError(session.id);

  /**
   * Lifted error-modal state — set by any handler whose mutation failed
   * with a non-actionable error. The modal renders below the bar and
   * exposes a "Solve with agent" CTA that forwards the failure into the
   * chat as a prompt. The optional `action` field labels what the user
   * was trying to do, used both in the prompt and in modal copy.
   */
  const [actionError, setActionError] = useState<{
    title: string;
    /** Short verb-phrase of what the user clicked — "Pull base", "Push", etc. */
    action: string;
    message: string;
    context?: ReadonlyArray<{ label: string; value: string }>;
  } | null>(null);

  /** Pulls the most useful free-text out of either an ApiError body or a generic Error. */
  const errorText = (err: unknown): string => {
    if (apiErrorStatus(err) !== undefined) {
      const body = apiErrorBody(err) as { message?: string; error?: string } | null;
      const msg = body?.message ?? body?.error;
      return msg ?? `HTTP ${apiErrorStatus(err)}`;
    }
    if (err instanceof Error) return apiErrorText(err);
    return String(err);
  };

  const baseContext = (): { label: string; value: string }[] => {
    const entries: { label: string; value: string }[] = [];
    if (session.branchName) entries.push({ label: 'Branch', value: session.branchName });
    if (workspace?.baseBranch) entries.push({ label: 'Base', value: workspace.baseBranch });
    return entries;
  };

  const handleArchive = () => {
    void archive({
      id: session.id,
      executionId: session.executionId,
      workspaceId: session.workspaceId,
      label: session.execution?.label ?? session.label,
    });
  };

  // No ship actions for non-git, no-worktree, or archived sessions.
  // `setupFailed` is rendered so the user can retry the fetch.
  // `moving` is shown as the move's progress above the composer (see
  // TransferProgress). The ship actions wait until it arrives. A linked PR
  // still gets its link.
  if (
    state.kind === 'noWorktree' ||
    state.kind === 'archived' ||
    state.kind === 'cleanNoBranch' ||
    state.kind === 'moving'
  ) {
    return <>
      {openablePr && <PrChip sessionId={session.id} prNumber={openablePr.number} prUrl={openablePr.url} closed={openablePr.closed} />}
      <PullWatchChip sessionId={session.id} />
    </>;
  }

  const handlePush = () => {
    push.mutate(undefined, {
      onError: (err) => {
        // 409 + `non_fast_forward` is the divergence case — the state
        // machine reads `push.error` directly and flips to
        // `localDiverged`. No modal needed; the user gets a Resolve
        // Conflicts button on the bar itself.
        if (apiErrorStatus(err) !== undefined && apiErrorStatus(err) === 409) {
          const body = apiErrorBody(err) as { code?: string } | null;
          if (body?.code === 'non_fast_forward') return;
        }
        setActionError({
          title: 'Push failed',
          action: 'Push',
          message: errorText(err),
          context: baseContext(),
        });
      },
    });
  };

  const handlePull = () => {
    pullBase.mutate(undefined, {
      onError: (err) => {
        // 409 + `merge_conflict` is the expected conflict path —
        // auto-dispatch resolve-conflicts and skip the modal.
        if (apiErrorStatus(err) !== undefined && apiErrorStatus(err) === 409) {
          const body = apiErrorBody(err) as { code?: string } | null;
          if (body?.code === 'merge_conflict') {
            resolveConflicts.mutate('pr_vs_base');
            return;
          }
        }
        setActionError({
          title: 'Pull failed',
          action: 'Pull base',
          message: errorText(err),
          context: baseContext(),
        });
      },
    });
  };

  /** Bring in what was pushed to the branch elsewhere. A conflict goes to the agent. */
  const handlePullUpstream = () => {
    pullUpstream.mutate(undefined, {
      // The branch now has what its remote had, so a refused push is settled.
      onSuccess: () => push.reset(),
      onError: (err) => {
        if (apiErrorStatus(err) !== undefined && apiErrorStatus(err) === 409) {
          const body = apiErrorBody(err) as { code?: string } | null;
          if (body?.code === 'merge_conflict') {
            handleResolveConflicts('local_vs_remote');
            return;
          }
        }
        setActionError({
          title: 'Pull failed',
          action: 'Pull the branch',
          message: errorText(err),
          context: baseContext(),
        });
      },
    });
  };

  const handleResolveConflicts = (scenario: 'pr_vs_base' | 'local_vs_remote') => {
    resolveConflicts.mutate(scenario, {
      onSuccess: () => {
        // Clear the push-rejected error so the state machine drops out
        // of `localDiverged` once the agent's turn lands the resolution.
        if (scenario === 'local_vs_remote') push.reset();
      },
      onError: (err) => {
        setActionError({
          title: "Couldn't start conflict resolution",
          action: 'Resolve conflicts',
          message: errorText(err),
          context: baseContext(),
        });
      },
    });
  };

  const handleRetrySetup = () => {
    retrySetup.mutate(undefined, {
      onError: (err) => {
        // The server also persists this to setupError, but surface
        // the immediate message too so the user sees something change.
        setActionError({
          title: 'Retry setup failed',
          action: 'Retry worktree setup',
          message: errorText(err),
          context: baseContext(),
        });
      },
    });
  };

  /**
   * "Solve with agent" — forwards the captured error into the chat as a
   * prompt. The agent investigates and either fixes it or explains what
   * the user needs to do. Modal closes immediately so the user can
   * watch the turn stream in.
   */
  const handleSolveWithAgent = () => {
    if (!actionError) return;
    helpWithError.mutate(
      {
        action: actionError.action,
        error: actionError.message,
        context: actionError.context,
      },
      {
        onSuccess: () => setActionError(null),
      },
    );
  };

  const resolveAction = {
    pending: resolveConflicts.isPending,
    onClick: handleResolveConflicts,
  };

  const errorModal = (
    <ErrorModal
      open={actionError != null}
      onClose={() => setActionError(null)}
      title={actionError?.title ?? 'Error'}
      message={actionError?.message ?? ''}
      action={{
        label: 'Solve with agent',
        onClick: handleSolveWithAgent,
        pending: helpWithError.isPending,
        hint: 'Forwards the error to the chat. The agent will investigate and fix or explain.',
      }}
    />
  );

  return (
    <>
      <Narrative
        state={state}
        base={base}
        openablePr={openablePr}
        fit={fit}
        sessionId={session.id}
        push={{ pending: push.isPending, onClick: handlePush }}
        pullBase={{ pending: pullBase.isPending, onClick: handlePull }}
        pullUpstream={{ pending: pullUpstream.isPending, onClick: handlePullUpstream }}
        retrySetup={{ pending: retrySetup.isPending, onClick: handleRetrySetup }}
        archive={{ pending: archivePending, onClick: handleArchive }}
        resolveConflicts={resolveAction}
      />
      {errorModal}
    </>
  );
}

interface ResolveAction {
  pending: boolean;
  onClick: (scenario: 'pr_vs_base' | 'local_vs_remote') => void;
}

interface PrChipProps {
  sessionId: string;
  prNumber: number;
  prUrl: string;
  closed?: boolean;
}

function PrChip({ sessionId, prNumber, prUrl, closed }: PrChipProps) {
  return (
    <span className="inline-flex items-center gap-1.5 min-w-0">
      <PrRef sessionId={sessionId} pr={{ number: prNumber, url: prUrl, closed: !!closed }} />
      {!closed && <PrReviewBadge sessionId={sessionId} />}
    </span>
  );
}

function CheckStatusIcon({ checks }: { checks: PrChecks }) {
  switch (checks.state) {
    case 'passing':
      return <CheckCircle2 size={12} data-pr-checks="passing" aria-hidden />;
    case 'failing':
      return <XCircle size={12} data-pr-checks="failing" aria-hidden />;
    case 'pending':
      return <Clock size={12} data-pr-checks="pending" aria-hidden />;
  }
}

/**
 * The PR as a reference, not a button: `#402 ↗` that opens it on GitHub,
 * leading with the CI check icon when the open PR has checks so clicking a
 * failing check jumps straight to GitHub.
 */
function PrRef({ sessionId, pr }: { sessionId: string; pr: OpenablePr }) {
  const { data } = useSessionPr(sessionId);
  const livePr = data?.pr;
  const checks = !pr.closed && livePr?.state === 'OPEN' ? livePr.checks : null;
  const summary = checks ? checksSummary(checks) : null;
  const tipLabel = pr.closed
    ? `Closed PR #${pr.number}. Open on GitHub`
    : summary
      ? `${summary}. Open PR #${pr.number} on GitHub`
      : `Open PR #${pr.number} on GitHub`;
  const ariaLabel = pr.closed
    ? `Closed pull request #${pr.number} on GitHub`
    : summary
      ? `Pull request #${pr.number}, ${summary}, on GitHub`
      : `Pull request #${pr.number} on GitHub`;

  return (
    <Tip label={tipLabel}>
      <Button asChild variant="secondary" size="sm" tone={pr.closed ? "danger" : "neutral"}><a href={pr.url}
        target="_blank"
        rel="noreferrer"
        aria-label={ariaLabel}>
        {checks && <CheckStatusIcon checks={checks} />}
        #{pr.number}
        <ArrowUpRight size={12} data-pr-arrow className="opacity-60" />
      </a></Button>
    </Tip>
  );
}

/** Review badge for an open PR when the chip's own label doesn't already state it. */
function PrReviewBadge({ sessionId }: { sessionId: string }) {
  const { data } = useSessionPr(sessionId);
  const pr = data?.pr;
  if (!pr || pr.state !== 'OPEN' || !pr.reviewDecision) return null;
  return (
    <span className="inline-flex items-center empty:hidden @max-[1120px]/exec:hidden">
      <ReviewBadge decision={pr.reviewDecision} />
    </span>
  );
}

function ReviewBadge({ decision }: { decision: PrReviewDecision }) {
  const cfg = {
    approved: {
      tone: 'success' as const,
      label: 'Approved',
    },
    changes_requested: {
      tone: 'warning' as const,
      label: 'Changes requested',
    },
    review_required: {
      tone: 'neutral' as const,
      label: 'Needs review',
    },
  }[decision];
  return (
    <StatusBadge tone={cfg.tone}
    >
      {cfg.label}
    </StatusBadge>
  );
}

interface NarrativeProps {
  state: ActionState;
  /** The base's name and how far behind it the branch is, when known. */
  base: BaseInfo | null;
  /** The PR to link to. States that don't carry one render it from here. */
  openablePr: OpenablePr | null;
  fit?: boolean;
  sessionId: string;
  push: { pending: boolean; onClick: () => void };
  pullBase: { pending: boolean; onClick: () => void };
  pullUpstream: { pending: boolean; onClick: () => void };
  retrySetup: { pending: boolean; onClick: () => void };
  archive: { pending: boolean; onClick: () => void };
  resolveConflicts: ResolveAction;
}

/**
 * Per-state theme: the status text's color, so the user can recognize
 * "where am I in git" without reading it. The strip itself is the same
 * hairline box in every state (`execution-action-bar.css`).
 */
type ChipTheme = {
  /** Status text color (the "Approved", "unpushed", etc. middle). */
  text: string;
};

const NEUTRAL_THEME: ChipTheme = { text: 'text-muted-foreground' };
const ROSE_THEME: ChipTheme = { text: 'text-rose-700 dark:text-rose-300' };
const AMBER_THEME: ChipTheme = { text: 'text-amber-700 dark:text-amber-300' };
const ORANGE_THEME: ChipTheme = { text: 'text-orange-700 dark:text-orange-300' };
const BLUE_THEME: ChipTheme = { text: 'text-blue-700 dark:text-blue-300' };
const EMERALD_THEME: ChipTheme = { text: 'text-emerald-700 dark:text-emerald-300' };

const PR_SIGNAL_UI: Record<PrOpenSignal, { label: string; theme: ChipTheme; canMerge: boolean }> = {
  draft: {
    label: 'Draft',
    theme: NEUTRAL_THEME,
    canMerge: false,
  },
  changesRequested: {
    label: 'Changes requested',
    theme: AMBER_THEME,
    canMerge: true,
  },
  needsReview: {
    label: 'Needs review',
    theme: NEUTRAL_THEME,
    canMerge: true,
  },
  approved: {
    label: 'Approved',
    theme: EMERALD_THEME,
    canMerge: true,
  },
  open: {
    label: 'Open',
    theme: NEUTRAL_THEME,
    canMerge: true,
  },
};

/** What GitHub reports for an open, in-sync PR, in the chip's words (the phone's git pill says the same). */
export function prSignalLabel(signal: PrOpenSignal): string {
  return PR_SIGNAL_UI[signal].label;
}

const THEME_BY_STATE: Record<Exclude<ActionState['kind'], 'prOpenInSync'>, ChipTheme | null> = {
  noWorktree: null,
  cleanNoBranch: null,
  archived: null,
  // The bar short-circuits before reaching this map while it moves (the
  // move's progress replaces it), but exhaustiveness still needs the entry.
  moving: null,
  setupFailed: ROSE_THEME,
  dirty: AMBER_THEME,
  // Nothing of its own yet, and being behind never blocks: worth knowing, not a warning.
  behindBase: NEUTRAL_THEME,
  behindRemote: ORANGE_THEME,
  aheadNoPr: BLUE_THEME,
  branchNoPr: BLUE_THEME,
  prOpenAhead: AMBER_THEME,
  prOpenBehindBase: ORANGE_THEME,
  prConflictingWithBase: ROSE_THEME,
  localDiverged: ROSE_THEME,
  prMerged: NEUTRAL_THEME,
  prClosed: ROSE_THEME,
};

function chipTheme(state: ActionState): ChipTheme | null {
  if (state.kind === 'prOpenInSync') return PR_SIGNAL_UI[state.signal].theme;
  return THEME_BY_STATE[state.kind];
}

/**
 * Sentence-form expression of the git action state. The PR it concerns sits
 * outside on the left as a plain reference, the chip holds the status with
 * the one next action floated right (via `justify-between`), and the status
 * text is colored by state so the user can recognize the situation at a glance.
 */
function Narrative({ state, base, openablePr, fit, sessionId, push, pullBase, pullUpstream, retrySetup, archive, resolveConflicts }: NarrativeProps) {
  const theme = chipTheme(state);
  if (!theme) return null;
  const pr = narrativePr(state, openablePr);
  // In `prOpenInSync`, the chip's own label states the review/lifecycle status.
  const reviewBadge = pr && !pr.closed && state.kind !== 'prOpenInSync'
    ? <PrReviewBadge sessionId={sessionId} />
    : null;

  return (
    <div className={`inline-flex ${fit ? 'w-auto' : 'w-full'} max-w-full min-w-0 items-center gap-2`}>
      {pr && <PrRef sessionId={sessionId} pr={pr} />}
      <PullWatchChip sessionId={sessionId} />
      <div
        data-slot="status-strip"
        className={`inline-flex ${fit ? '' : 'flex-1'} min-w-0 items-center justify-between gap-3 rounded-lg border pl-1 pr-1 py-1 text-[11px] overflow-hidden`}
      >
        <NarrativeBody
          state={state}
          base={base}
          hasPr={pr != null}
          badges={reviewBadge}
          theme={theme}
          sessionId={sessionId}
          push={push}
          pullBase={pullBase}
          pullUpstream={pullUpstream}
          retrySetup={retrySetup}
          archive={archive}
          resolveConflicts={resolveConflicts}
        />
      </div>
    </div>
  );
}

interface NarrativeBodyProps extends Omit<NarrativeProps, 'openablePr' | 'fit'> {
  theme: ChipTheme;
  /** A PR is named beside the chip (see `narrativePr`). */
  hasPr: boolean;
  /** The PR's CI + review badges, leading the status text. */
  badges: React.ReactNode;
}

function NarrativeBody({ state, base, hasPr, badges, theme, sessionId, push, pullBase, pullUpstream, retrySetup, archive, resolveConflicts }: NarrativeBodyProps) {
  const baseName = base?.name ?? 'base';
  // How far behind the base, beside a step it doesn't block.
  const behindNote = <BehindBaseNote base={base} />;
  switch (state.kind) {
    case 'setupFailed':
      return (
        <>
          <NarrativeLeft>
            {badges}
            <span className={`inline-flex items-center gap-1 font-medium px-1 ${theme.text}`}>
              <AlertCircle size={11} />
              {state.prNumber != null
                ? hasPr ? "Couldn't fetch its branch" : `Couldn't fetch PR #${state.prNumber}`
                : "Couldn't create worktree"}
            </span>
          </NarrativeLeft>
          <ActionButton
            icon={<RotateCw size={11} />}
            label="Try again"
            onClick={retrySetup.onClick}
            pending={retrySetup.pending}
            variant="secondary"
            title={`${state.error}\nClick to fetch and retry.`}
          />
        </>
      );

    case 'dirty':
      return (
        <>
          <NarrativeLeft>
            {badges}
            <NarrativeText themed={theme.text}>
              <span className="font-semibold tabular-nums">
                {state.staged + state.unstaged + state.untracked}
              </span>{' '}
              uncommitted
            </NarrativeText>
          </NarrativeLeft>
          <CommitButton sessionId={sessionId} variant="secondary" andPush />
        </>
      );

    case 'behindBase':
      return (
        <>
          <NarrativeLeft>
            {badges}
            <NarrativeText themed={theme.text}>
              <span className="font-semibold tabular-nums">{state.behind}</span> behind {baseName}
            </NarrativeText>
          </NarrativeLeft>
          <ActionButton
            icon={<ArrowDownToLine size={11} />}
            label="Pull"
            onClick={pullBase.onClick}
            pending={pullBase.pending}
            variant="secondary"
            title={`Bring in ${baseName}'s new commits`}
          />
        </>
      );

    case 'behindRemote':
      return (
        <>
          <NarrativeLeft>
            {badges}
            <NarrativeText themed={theme.text}>
              <span className="font-semibold tabular-nums">{state.behind}</span> new on {state.remote}
            </NarrativeText>
          </NarrativeLeft>
          <ActionButton
            icon={<ArrowDownToLine size={11} />}
            label="Pull"
            onClick={pullUpstream.onClick}
            pending={pullUpstream.pending}
            variant="secondary"
            title={`Bring in ${state.behind === 1 ? 'a commit' : 'commits'} pushed to this branch from elsewhere`}
          />
        </>
      );

    case 'aheadNoPr':
      return (
        <>
          <NarrativeLeft>
            {badges}
            <NarrativeText themed={theme.text}>
              <span className="font-semibold tabular-nums">{state.ahead}</span>{' '}
              {state.ahead === 1 ? 'commit ahead' : 'commits ahead'}
            </NarrativeText>
            {behindNote}
          </NarrativeLeft>
          {/* One step at a time: once pushed, the chip moves to
              `branchNoPr` and offers Open PR. */}
          <ActionButton
            icon={<ArrowUpToLine size={11} />}
            label="Push"
            onClick={push.onClick}
            pending={push.pending}
            variant="secondary"
          />
        </>
      );

    case 'branchNoPr':
      return (
        <>
          <NarrativeLeft>
            {badges}
            <NarrativeText themed={theme.text}>
              <span className="font-semibold tabular-nums">{state.files}</span>{' '}
              {state.files === 1 ? 'file changed' : 'files changed'}
            </NarrativeText>
            {behindNote}
          </NarrativeLeft>
          {/* A PR is already linked (GitHub just didn't confirm it), so
              don't offer to open a second one. */}
          {!hasPr && <OpenPrButton sessionId={sessionId} />}
        </>
      );

    case 'prOpenInSync': {
      const ui = PR_SIGNAL_UI[state.signal];
      return (
        <>
          <NarrativeLeft className={ui.canMerge ? undefined : 'pr-1'}>
            {badges}
            <NarrativeText themed={theme.text}>{ui.label}</NarrativeText>
            {behindNote}
          </NarrativeLeft>
          {ui.canMerge && (
            <MergeButton
              sessionId={sessionId}
              prNumber={state.prNumber}
              prUrl={state.prUrl}
              enabled={true}
              variant="secondary"
            />
          )}
        </>
      );
    }

    case 'prOpenAhead':
      return (
        <>
          <NarrativeLeft>
            {badges}
            <NarrativeText themed={theme.text}>
              <span className="font-semibold tabular-nums">{state.ahead}</span> unpushed
            </NarrativeText>
            {behindNote}
          </NarrativeLeft>
          <ActionButton
            icon={<ArrowUpToLine size={11} />}
            label="Push"
            onClick={push.onClick}
            pending={push.pending}
            variant="secondary"
            title="Push new commits to update the PR"
          />
        </>
      );

    case 'prOpenBehindBase':
      return (
        <>
          <NarrativeLeft>
            {badges}
            <NarrativeText themed={theme.text}>
              {state.behind > 0 ? (
                <><span className="font-semibold tabular-nums">{state.behind}</span> behind {baseName}</>
              ) : (
                <>Behind {baseName}</>
              )}
            </NarrativeText>
          </NarrativeLeft>
          <ActionButton
            icon={<ArrowDownToLine size={11} />}
            label="Pull"
            onClick={pullBase.onClick}
            pending={pullBase.pending}
            variant="secondary"
            title={`GitHub won't merge it until it has ${baseName}'s latest commits. Bring them in, then push.`}
          />
        </>
      );

    case 'prConflictingWithBase':
      return (
        <>
          <NarrativeLeft>
            {badges}
            <span className={`inline-flex items-center gap-1 font-medium px-1 ${theme.text}`}>
              <AlertCircle size={11} />
              Conflicts with base
            </span>
          </NarrativeLeft>
          <ActionButton
            icon={<GitMerge size={11} />}
            label="Resolve conflicts"
            onClick={() => resolveConflicts.onClick('pr_vs_base')}
            pending={resolveConflicts.pending}
            variant="secondary"
            title="Ask the agent to pull base, resolve, and push"
          />
        </>
      );

    case 'localDiverged':
      return (
        <>
          <NarrativeLeft>
            {badges}
            <span className={`inline-flex items-center gap-1 font-medium px-1 ${theme.text}`}>
              <AlertCircle size={11} />
              Diverged from origin
            </span>
          </NarrativeLeft>
          {/* The push was refused because the remote has commits this side
              lacks. Pull merges them, and only a conflict goes to the agent. */}
          <ActionButton
            icon={<ArrowDownToLine size={11} />}
            label="Pull"
            onClick={pullUpstream.onClick}
            pending={pullUpstream.pending || resolveConflicts.pending}
            variant="secondary"
            title="Bring in what was pushed to this branch elsewhere, then push. A conflict goes to the agent."
          />
        </>
      );

    case 'prMerged':
      return (
        <>
          <NarrativeLeft>
            {badges}
            <span className={`inline-flex items-center gap-1 font-medium px-1 ${theme.text}`}>
              <CheckCircle2 size={11} />
              Merged
            </span>
          </NarrativeLeft>
          <ActionButton
            icon={<Archive size={11} />}
            label="Archive"
            onClick={archive.onClick}
            pending={archive.pending}
            variant="secondary"
            />
        </>
      );

    case 'prClosed':
      return (
        <NarrativeLeft className="pr-1">
          <NarrativeText themed={theme.text}>Closed</NarrativeText>
        </NarrativeLeft>
      );

    default:
      return null;
  }
}

/**
 * How far behind its base the branch is, muted, beside a step it doesn't
 * block: GitHub merges a branch that's behind unless the base requires it up
 * to date (then the state is `prOpenBehindBase`). Folds away when the header
 * runs out of room.
 */
function BehindBaseNote({ base }: { base: BaseInfo | null }) {
  if (!base || base.behind <= 0) return null;
  return (
    <Tip label={`${base.name} has ${base.behind} ${base.behind === 1 ? 'commit' : 'commits'} this branch doesn't. It can still merge.`}>
      <span
        className="whitespace-nowrap text-muted-foreground @max-[1120px]/exec:hidden"
      >
        · {base.behind} behind {base.name}
      </span>
    </Tip>
  );
}

function NarrativeLeft({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`inline-flex items-center gap-2 min-w-0 overflow-hidden pl-1${className ? ` ${className}` : ''}`}>
      {children}
    </div>
  );
}

function NarrativeText({ children, themed }: { children: React.ReactNode; themed: string }) {
  return (
    <span className={`whitespace-nowrap font-medium ${themed}`}>
      {children}
    </span>
  );
}
