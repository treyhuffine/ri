'use client';

import { useState, type ReactNode } from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowUpToLine,
  CheckCircle2,
  ChevronRight,
  Eye,
  GitBranch,
  GitCommitHorizontal,
  GitCompareArrows,
  GitPullRequest,
} from 'lucide-react';
import { StatusShelfPill, type StatusPillTone } from '@/components/chat-ui/mobile-status-shelf';
import { MenuAction } from '@/components/system/menu-action';
import { Sheet, SheetContent, SheetTitle } from '@/components/system/sheet';
import type { WorkspaceRecord } from '@/db/types';
import { useExecutionActions, type ActionState, type OpenablePr, type PrOpenSignal } from '@/hooks/use-execution-actions';
import { usePullWatches } from '@/hooks/use-code-review';
import type { ChatSessionWithExecution } from '@/lib/api/dto/records';
import { ExecutionActionBar, prSignalLabel } from './action-bar/execution-action-bar';

/** The chip's colors for GitHub's status (PR_SIGNAL_UI): approved green, changes requested amber. */
const PR_SIGNAL_TONE: Record<PrOpenSignal, StatusPillTone> = {
  draft: 'neutral',
  changesRequested: 'warning',
  needsReview: 'neutral',
  approved: 'success',
  open: 'neutral',
};

interface GitPillSummary {
  label: string;
  tone: StatusPillTone;
  icon: ReactNode;
}

export function summarizeGitPill(state: ActionState, openablePr: OpenablePr | null): GitPillSummary | null {
  switch (state.kind) {
    case 'noWorktree':
    case 'archived':
    case 'cleanNoBranch':
    case 'moving':
      return openablePr
        ? {
            label: `PR #${openablePr.number}`,
            tone: openablePr.closed ? 'danger' : 'neutral',
            icon: <GitPullRequest size={12} aria-hidden />,
          }
        : null;
    case 'setupFailed':
      return { label: 'Setup failed', tone: 'danger', icon: <AlertCircle size={12} aria-hidden /> };
    case 'dirty': {
      const count = state.staged + state.unstaged + state.untracked;
      return { label: `${count} uncommitted`, tone: 'warning', icon: <GitCommitHorizontal size={12} aria-hidden /> };
    }
    case 'behindBase':
      return { label: `${state.behind} behind`, tone: 'neutral', icon: <ArrowDownToLine size={12} aria-hidden /> };
    case 'behindRemote':
      return { label: `${state.behind} new`, tone: 'warning', icon: <ArrowDownToLine size={12} aria-hidden /> };
    case 'aheadNoPr':
      return { label: `${state.ahead} ahead`, tone: 'working', icon: <ArrowUpToLine size={12} aria-hidden /> };
    case 'branchNoPr':
      return {
        label: state.files === 1 ? '1 changed' : `${state.files} changed`,
        tone: 'neutral',
        icon: <GitBranch size={12} aria-hidden />,
      };
    case 'prOpenInSync':
      // GitHub's status, as the chip says it. Never a bare "Merge": pushed with
      // no conflicts isn't a go-ahead.
      return {
        label: `PR #${state.prNumber} · ${prSignalLabel(state.signal)}`,
        tone: PR_SIGNAL_TONE[state.signal],
        icon: <GitPullRequest size={12} aria-hidden />,
      };
    case 'prOpenAhead':
      return {
        label: `PR #${state.prNumber} · ${state.ahead} unpushed`,
        tone: 'working',
        icon: <ArrowUpToLine size={12} aria-hidden />,
      };
    case 'prOpenBehindBase':
      return {
        label: state.behind > 0 ? `PR #${state.prNumber} · ${state.behind} behind` : `PR #${state.prNumber} · behind`,
        tone: 'warning',
        icon: <ArrowDownToLine size={12} aria-hidden />,
      };
    case 'prConflictingWithBase':
      return { label: 'Conflicts', tone: 'danger', icon: <AlertCircle size={12} aria-hidden /> };
    case 'localDiverged':
      return { label: 'Diverged', tone: 'danger', icon: <AlertCircle size={12} aria-hidden /> };
    case 'prMerged':
      return { label: 'Merged', tone: 'success', icon: <CheckCircle2 size={12} aria-hidden /> };
    case 'prClosed':
      return { label: 'PR closed', tone: 'neutral', icon: <GitPullRequest size={12} aria-hidden /> };
    default:
      return null;
  }
}

/**
 * Compact git status pill for the phone status shelf. Tapping opens a bottom
 * sheet with the real ExecutionActionBar (Commit & push, Pull, Open PR, Merge,
 * Resolve conflicts, PR links, CI/review badges) and a shortcut to Changes.
 */
export function MobileGitPill({
  session,
  workspace,
  onOpenChanges,
}: {
  session: ChatSessionWithExecution;
  workspace: WorkspaceRecord | undefined | null;
  onOpenChanges?: () => void;
}) {
  const { state, openablePr } = useExecutionActions(session, workspace?.isGit ?? false);
  const [open, setOpen] = useState(false);
  const watched = usePullWatches(session.id).data?.[0];

  const own = summarizeGitPill(state, openablePr);
  // A chat can watch a pull request that isn't its own, with no branch to show.
  const summary: GitPillSummary | null = own ?? (watched ? { label: `Watching #${watched.number}`, tone: 'neutral', icon: <Eye size={12} aria-hidden /> } : null);
  if (!summary) return null;

  return (
    <>
      <StatusShelfPill
        tone={summary.tone}
        onClick={() => setOpen(true)}
        aria-label={`Git status: ${summary.label}${own && watched ? ', watching' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        {summary.icon}
        <span>{summary.label}</span>
        {own && watched && <Eye size={12} aria-hidden />}
      </StatusShelfPill>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" showCloseButton={false} padding="md" safeArea className="space-y-4">
          <SheetTitle className="sr-only">Git and pull request</SheetTitle>
          <div aria-hidden className="mx-auto h-1 w-9 rounded-full bg-muted-foreground/30" />

          <div className="space-y-1">
            <div className="text-[15px] font-semibold text-foreground">Git &amp; PR</div>
            {session.branchName && (
              <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
                <GitBranch size={12} className="flex-shrink-0" aria-hidden />
                <span className="truncate font-mono">{session.branchName}</span>
                {workspace?.baseBranch && (
                  <span className="flex-shrink-0 text-muted-foreground/70">→ {workspace.baseBranch}</span>
                )}
              </div>
            )}
          </div>

          <div className="pt-0.5">
            <ExecutionActionBar session={session} workspace={workspace} />
          </div>

          {onOpenChanges && (
            <MenuAction
              type="button"
              size="touch"
              onClick={() => {
                setOpen(false);
                onOpenChanges();
              }}
              className="flex w-full items-center gap-2.5 text-left"
            >
              <GitCompareArrows size={15} className="flex-shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex-1">Review changed files</span>
              <ChevronRight size={15} className="text-muted-foreground/70" aria-hidden />
            </MenuAction>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
