import { describe, expect, it } from 'vitest';
import { summarizeGitPill } from './mobile-git-pill';

describe('summarizeGitPill', () => {
  it('returns null when clean with no PR', () => {
    expect(summarizeGitPill({ kind: 'cleanNoBranch' }, null)).toBeNull();
    expect(summarizeGitPill({ kind: 'noWorktree' }, null)).toBeNull();
    expect(summarizeGitPill({ kind: 'archived' }, null)).toBeNull();
  });

  it('surfaces a linked PR even when clean or archived', () => {
    expect(summarizeGitPill({ kind: 'cleanNoBranch' }, { number: 402, url: 'https://github.com/o/r/pull/402', closed: false }))
      .toMatchObject({ label: 'PR #402', tone: 'neutral' });
    expect(summarizeGitPill({ kind: 'archived' }, { number: 402, url: 'https://github.com/o/r/pull/402', closed: true }))
      .toMatchObject({ label: 'PR #402', tone: 'danger' });
  });

  it('summarizes dirty, ahead, behind, PR and conflict states with semantic tones', () => {
    expect(summarizeGitPill({ kind: 'dirty', staged: 1, unstaged: 1, untracked: 0 }, null))
      .toMatchObject({ label: '2 uncommitted', tone: 'warning' });
    expect(summarizeGitPill({ kind: 'aheadNoPr', ahead: 3 }, null))
      .toMatchObject({ label: '3 ahead', tone: 'working' });
    expect(summarizeGitPill({ kind: 'behindBase', behind: 2 }, null))
      .toMatchObject({ label: '2 behind', tone: 'neutral' });
    // An in-sync PR says what GitHub reports, as the chip does, never a bare "Merge".
    expect(summarizeGitPill({ kind: 'prOpenInSync', prNumber: 88, prUrl: 'https://github.com/o/r/pull/88', signal: 'approved' }, null))
      .toMatchObject({ label: 'PR #88 · Approved', tone: 'success' });
    expect(summarizeGitPill({ kind: 'prOpenInSync', prNumber: 88, prUrl: 'https://github.com/o/r/pull/88', signal: 'draft' }, null))
      .toMatchObject({ label: 'PR #88 · Draft', tone: 'neutral' });
    expect(summarizeGitPill({ kind: 'prOpenInSync', prNumber: 88, prUrl: 'https://github.com/o/r/pull/88', signal: 'changesRequested' }, null))
      .toMatchObject({ label: 'PR #88 · Changes requested', tone: 'warning' });
    expect(summarizeGitPill({ kind: 'prConflictingWithBase', prNumber: 88, prUrl: 'https://github.com/o/r/pull/88', behind: 2 }, null))
      .toMatchObject({ label: 'Conflicts', tone: 'danger' });
    expect(summarizeGitPill({ kind: 'prMerged', prNumber: 88, prUrl: 'https://github.com/o/r/pull/88' }, null))
      .toMatchObject({ label: 'Merged', tone: 'success' });
  });
});
