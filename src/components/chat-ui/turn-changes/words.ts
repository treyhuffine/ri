/** Everything a turn's changes and a restore say, in one place, so it can be read and tested as text. */

import { harnessDefinition } from '@/lib/harness/registry';
import type { BlockerView, RestorePreview, RestoreView, TurnChangesView, TurnFolderView } from '@/lib/turn-changes/view';
import type { ConflictReason, PlannedFile, RootProblem } from '@/lib/turn-snapshots/restore-types';
import type { SnapshotProblem, UncoveredReason } from '@/lib/turn-snapshots/types';

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const filesText = (n: number) => count(n, 'file');

/** "2:14 PM" today, "Dec 3, 2:14 PM" before that. */
export function momentText(at: string, now = new Date()): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === now.toDateString() ? time : `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

// ─── A turn's changes ─────────────────────────────────────────

export const MISSING: Record<SnapshotProblem, string> = {
  timed_out: 'Looking at the folder took too long.',
  folder_missing: 'The folder was missing.',
  folder_changed: 'Another folder took its place during the turn.',
  folder_too_broad: 'The folder is too broad to record, like a whole home folder.',
  too_many_files: 'The folder has too many files to record.',
  too_large: 'The folder is too large to record.',
  low_disk: 'The computer was low on space.',
  no_permission: "Ri isn't allowed to read part of the folder.",
  git_failed: "Git couldn't read the folder.",
  no_git: "Git isn't installed on the computer this chat runs on, and Ri needs it to record changes.",
  started_by_itself: 'The agent started this turn by itself, before Ri could look at the folder.',
  interrupted: 'Ri stopped before the turn ended.',
  no_start: 'Ri has no record of the folder from before the turn.',
};

const LEFT_OUT: Record<Exclude<UncoveredReason, 'ignored'>, (n: number) => string> = {
  secret: (n) => `${filesText(n)} that may hold secrets`,
  too_large: (n) => count(n, 'very large file'),
  nested_repository: (n) => count(n, 'repository inside this one', 'repositories inside this one'),
  unreadable: (n) => `${filesText(n)} Ri can't read`,
  unsupported_name: (n) => `${filesText(n)} with a name Ri can't record`,
  special: (n) => count(n, 'special file'),
  changing: (n) => `${filesText(n)} being written the whole time`,
};

/** What a turn's list doesn't include, or null when it includes everything. */
export function leftOutText(uncovered: TurnFolderView['uncovered']): string | null {
  const parts = [
    ...(uncovered.ignored ? ['files Git ignores'] : []),
    ...(Object.keys(LEFT_OUT) as (keyof typeof LEFT_OUT)[]).flatMap((reason) => (uncovered[reason] ? [LEFT_OUT[reason](uncovered[reason])] : [])),
  ];
  if (parts.length === 0) return null;
  return `Not included: ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`}.`;
}

/** What to know before trusting a turn's list. */
export function turnNotes(turn: TurnChangesView): string[] {
  return [
    ...(turn.messages.length > 1 ? [`The agent was still working when ${turn.messages.length === 2 ? 'the later message' : 'later messages'} came, so this covers ${count(turn.messages.length, 'message')}. Restoring goes back to before the first.`] : []),
    ...(turn.shared ? ['Another chat was working in the same folder during this turn, so some of these changes may be from that chat.'] : []),
    ...(turn.backgroundTasks > 0 ? [`${count(turn.backgroundTasks, 'background task was', 'background tasks were')} still running when the turn ended. Later changes from ${turn.backgroundTasks === 1 ? 'it' : 'them'} aren't in this list.`] : []),
    ...(turn.folders.some((folder) => folder.startedLate) ? ["The agent started this turn by itself, so its first moments may be missing and it can't be restored to before. Restore to before an earlier turn instead."] : []),
  ];
}

export const NOT_COVERED = {
  not_covered_before: "Ri wasn't looking at this file before the turn, so it may not be new.",
  not_covered_after: "Ri stopped looking at this file during the turn, so it may still be there.",
} as const;

// ─── Before a restore ─────────────────────────────────────────

export const ACTION: Record<PlannedFile['action'], string> = { write: 'Put back', create: 'Bring back', delete: 'Remove' };

export const CONFLICT: Record<ConflictReason, string> = {
  changed_since: "Changed since the chat's last turn",
  changed_between: "Also changed by something else between this chat's turns",
  other_chat: 'Another chat was working here at the same time, so this may be its change',
  not_covered_before: "Ri didn't record it before the turn",
  not_covered_after: "Ri didn't record what the chat left in it",
  only_copy: "It holds what another file had before, and that one can't go back",
  in_the_way: 'Something else is in its place now',
  link_in_path: 'One of its folders is a link now',
  no_permission: "Ri isn't allowed to change it",
};

export const FOLDER_PROBLEM: Record<RootProblem, string> = {
  no_pictures: "Ri has no full record of this folder for these turns, so it can't restore it.",
  pictures_gone: 'What Ri recorded here has been cleaned up.',
  not_linked: "This agent can't change this folder any more. Link it again, and let agents change it, to restore its files.",
  folder_missing: 'The folder is missing.',
  folder_replaced: 'Another folder has taken its place since.',
  cannot_picture: "Ri can't read all of this folder right now, so it can't check that restoring is safe.",
  branch_changed: 'The folder is on a branch with different work now. Switch back to restore.',
  turn_switched_branch: "A turn switched to a branch with different work here, so files can't be put back one by one.",
  history_rewritten: "Commits were rewritten or removed here since the turn, so files can't be put back safely.",
  unfinished_operation: 'Git is in the middle of a merge, rebase or similar here. Finish it first.',
  too_many_files: 'Too many files changed here to restore safely.',
};

export function blockerText(blocker: BlockerView, sessionId: string): string {
  switch (blocker.kind) {
    case 'chat': {
      const who = blocker.chatSessionId === sessionId ? 'This chat' : blocker.chatName ? `The chat "${blocker.chatName}"` : 'Another chat';
      return { working: `${who} is still working.`, waiting: `${who} is waiting for an answer.`, background_tasks: `${who} still has background tasks running.` }[blocker.doing];
    }
    case 'terminal': return `A terminal is running ${blocker.command}.`;
    case 'restore': return blocker.stuck ? "An earlier restore in this folder didn't finish. Settle it in its chat first." : 'Another restore is running in this folder.';
    case 'operation': return `Ri is busy here: ${blocker.what}.`;
  }
}

/** What the person can do about them. */
export function blockersTitle(blockers: readonly BlockerView[]): string {
  const these = blockers.length === 1 ? 'this' : 'these';
  return blockers.some((blocker) => blocker.kind === 'chat' || blocker.kind === 'terminal') ? `Stop ${these} first, or wait` : `Wait for ${these} to finish`;
}

/** "a, b and 3 more", for names worth naming. */
function listed(names: readonly string[], total: number): string {
  const more = total - names.length;
  const all = more > 0 ? [...names, `${more.toLocaleString()} more`] : [...names];
  return all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
}

export interface PlanTotals { files: number; conflicts: number; staged: boolean; commits: boolean; branches: string[]; kept: number; lost: { count: number; examples: string[] } }
export function planTotals({ plan }: RestorePreview): PlanTotals {
  const sum = (of: (root: RestorePreview['plan']['roots'][number]) => number) => plan.roots.reduce((n, root) => n + of(root), 0);
  return {
    files: sum((root) => root.fileCount), conflicts: sum((root) => root.conflictCount), kept: sum((root) => root.kept.count),
    lost: { count: sum((root) => root.lost.count), examples: plan.roots.flatMap((root) => root.lost.examples).slice(0, 5) },
    staged: plan.roots.some((root) => root.files.some((file) => file.staged)), commits: plan.roots.some((root) => root.commitsStay),
    branches: [...new Set(plan.roots.flatMap((root) => (root.branch ? [root.branch] : [])))],
  };
}

/** What a restore takes along, what it leaves alone and what happens after it. `messages` is how many the chosen turn covers, and 0 for an undo. */
export function planNotes(preview: RestorePreview, messages = 1): string[] {
  const totals = planTotals(preview);
  return [
    ...(messages > 0 && totals.files > 0 ? ['Ri sees what changed, not who changed it. Edits you made to these files while the agent was working go back too.'] : []),
    ...(messages > 1 ? [`This turn covers ${count(messages, 'message')}, because the agent was still working when ${messages === 2 ? 'the later one' : 'later ones'} came. Files go back to before the first.`] : []),
    ...(totals.kept > 0 ? [`${count(totals.kept, 'other change', 'other changes')} made since then ${totals.kept === 1 ? 'stays' : 'stay'} as ${totals.kept === 1 ? 'it is' : 'they are'}.`] : []),
    ...(totals.lost.count > 0 ? [`${count(totals.lost.count, 'thing')} Ri doesn't record ${totals.lost.count === 1 ? 'is' : 'are'} gone since then and can't come back this way: ${listed(totals.lost.examples, totals.lost.count)}.`] : []),
    ...(totals.branches.length > 0 ? [`${totals.branches.length === 1 ? 'The branch' : 'The branches'} ${listed(totals.branches, totals.branches.length)} ${totals.branches.length === 1 ? 'stays' : 'stay'} checked out.`] : []),
    ...(totals.commits ? ['Commits stay. Restored files show up as uncommitted changes.'] : []),
    ...(totals.staged ? ['Staged changes stay staged.'] : []),
    ...(preview.plan.unknownTurns > 0 ? [`Ri has no full record of ${count(preview.plan.unknownTurns, 'later turn')}, so changes from ${preview.plan.unknownTurns === 1 ? 'it' : 'them'} stay.`] : []),
    ...(preview.queued > 0 ? [`${count(preview.queued, 'queued message')} will still be sent.`] : []),
  ];
}

/** Why only files go back, and how the agent finds out. */
export function conversationText(preview: RestorePreview, undoing: boolean): string {
  const { conversation } = preview;
  const told = 'Your next message tells the agent that files were restored.';
  if (conversation.supported || undoing) return `The conversation stays as it is. ${told}`;
  const name = harnessDefinition(preview.harness).name;
  const why = {
    harness: `because Ri can't take a conversation back in ${name}`,
    not_running: `because ${name} isn't running in this chat now`,
    no_boundary: `because ${name} has no marker for this turn`,
    other_conversation: `because this turn was in an earlier ${name} conversation`,
  }[conversation.reason];
  return `The conversation stays as it is, ${why}. ${told}`;
}

// ─── After it ─────────────────────────────────────────────────

/** The chat's one line for a restore. */
export function restoreLine(restore: RestoreView, turnStartedAt: string | null): string {
  const files = filesText(restore.fileCount);
  if (restore.state === null || restore.state === 'applying') return 'Restoring files…';
  if (restore.state === 'put_back') return restore.undoes ? "The undo didn't finish. No files changed." : "The restore didn't finish. Every file is as it was.";
  if (restore.fileCount === 0) return restore.conversation?.status === 'rewound' ? 'Took the conversation back. Files stayed as they are.' : 'No files needed restoring.';
  if (restore.state === 'needs_attention') return restore.undoes ? "The undo didn't finish" : "The restore didn't finish";
  const partly = restore.state === 'kept' ? 'Partly restored' : restore.undoes ? 'Undid a restore of' : 'Restored';
  return restore.undoes || !turnStartedAt ? `${partly} ${files}` : `${partly} ${files} to before ${momentText(turnStartedAt)}`;
}

/** How the conversation fared, when that was asked for too. */
export function conversationLine(restore: Pick<RestoreView, 'conversation' | 'fileCount'>): string | null {
  const { conversation, fileCount } = restore;
  if (!conversation) return null;
  if (conversation.status === 'rewound') return fileCount > 0 ? 'The conversation went back too.' : null;
  if (conversation.status === 'unsupported') return "The conversation stayed as it is, because it can't be taken back.";
  return conversation.uncertain ? `Ri couldn't confirm whether the conversation went back. ${conversation.message}` : `The conversation stayed as it is. ${conversation.message}`;
}

export const FILE_STATE: Record<RestoreView['files'][number]['state'], string> = {
  restored: 'Restored',
  put_back: 'Put back as it was',
  as_it_was: 'Not touched',
  changed_by_someone: 'Changed by something else meanwhile',
  failed: "Couldn't be put back",
};
