/** What screens get: a chat's turns and restores, without anything only a device can use. Safe for the browser. */

import type { ConversationOutcome, RewindSupport } from '@/lib/harness/conversation-rewind';
import type { HarnessId } from '@/lib/harness/registry';
import type { RestoreBlocker, RestorePlan, RestoreResult } from '@/lib/turn-snapshots/restore-types';
import type { ChangedFile, SnapshotProblem, UncoveredReason } from '@/lib/turn-snapshots/types';

export interface TurnFolderView {
  unit: string;
  /** Null for the chat's own folder, else the linked folder's name. */
  label: string | null;
  /** Why there's nothing to show, when a picture is missing. */
  missing: SnapshotProblem | null;
  /** The first picture was taken just after the turn began, so its first moments may be missing and there's no restoring to before it. */
  startedLate: boolean;
  /** What wasn't looked at, by why, on either side of the turn. */
  uncovered: Partial<Record<UncoveredReason, number>>;
  changes: { files: number; additions: number; deletions: number; uncounted: boolean; first: ChangedFile[] } | null;
}

export interface TurnChangesView {
  id: string;
  /** The event it shows after. */
  anchorEventId: string | null;
  state: 'open' | 'closing' | 'closed';
  end: 'finished' | 'stopped' | 'failed' | 'closed' | 'interrupted' | null;
  startedAt: string;
  endedAt: string | null;
  /** The messages it covers, by event. More than one when some came while the agent was still working. */
  messages: string[];
  /** Nobody sent a message: the harness started it. */
  byItself: boolean;
  backgroundTasks: number;
  /** Other chats were working in these folders too, so some changes may be theirs. */
  shared: boolean;
  folders: TurnFolderView[];
}

export interface RestoreView {
  id: string;
  at: string;
  /** The turn restored to before, or null for an undo. */
  turnId: string | null;
  undoes: string | null;
  /** Null while the device hasn't said. */
  state: RestoreResult['state'] | null;
  problem: string | null;
  fileCount: number;
  files: RestoreResult['files'];
  /** Whether it can be undone: it changed files, and nothing undid it yet. */
  canUndo: boolean;
  conversation: ConversationOutcome | null;
}

export interface TurnChangesList {
  /** Newest first. */
  turns: TurnChangesView[];
  restores: RestoreView[];
  /** There are older ones than asked for. */
  more: boolean;
  /** The person looking may change the chat's files. */
  canRestore: boolean;
}

/** A chat, or anything else, that has to stop first. Named for the person where the home knows a name. */
export type BlockerView = RestoreBlocker & { chatName?: string | null };

export interface RestorePreview {
  requestId: string;
  plan: Omit<RestorePlan, 'blockers'>;
  blockers: BlockerView[];
  /** What the chat runs on, for saying what it can't do. */
  harness: HarnessId;
  conversation: RewindSupport;
  /** Messages waiting to be sent to this chat, which will go ahead after. */
  queued: number;
}

/** The chat's transcript row for a restore. Its `raw` names the restore. */
export const FILES_RESTORED_EVENT = 'files_restored';
