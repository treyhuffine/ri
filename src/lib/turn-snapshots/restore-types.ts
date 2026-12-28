/** The shapes a restore is asked for and answered in. Plain JSON, safe for the browser. */

import { z } from 'zod/v4';
import { gitPositionSchema, snapshotId, turnRootSchema } from './types';

const file = z.object({ id: snapshotId, mode: z.enum(['100644', '100755', '120000']) });
const place = turnRootSchema.pick({ unit: true, store: true, path: true, label: true, kind: true });

/** One stretch of the chat's own work in a folder: a turn, or an earlier restore. */
export const restoreStepSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(['turn', 'restore']),
  roots: z.array(place.extend({
    /** Null when there's no picture on that side. */
    before: snapshotId.nullable(),
    after: snapshotId.nullable(),
    gitBefore: gitPositionSchema.nullable(),
    gitAfter: gitPositionSchema.nullable(),
  })).max(32),
  /**
   * What other chats at work in the same folders meanwhile saw change, by
   * their own pictures. A file in both could be theirs. One with no picture
   * could have changed anything.
   */
  others: z.array(place.pick({ store: true, path: true }).extend({
    before: snapshotId.nullable(),
    after: snapshotId.nullable(),
    /** It may have been at work before this turn's first picture. */
    beganFirst: z.boolean(),
    /** Or after this turn's last one. */
    endedLast: z.boolean(),
  })).max(200).optional(),
});
export type RestoreStep = z.infer<typeof restoreStepSchema>;

export const restoreRequestSchema = z.object({
  /** Made by the home, and the same on a retry. Its time is what says how old its pictures are. */
  id: z.uuidv7(),
  chatSessionId: z.string().min(1).max(200),
  /** What to put back, oldest first: the chosen turn and everything the chat did after it. */
  steps: z.array(restoreStepSchema).min(1).max(1000),
  /** The linked folders the chat may change now. One it may not any more isn't written to. */
  linked: z.array(z.string().min(1).max(4096)).max(200),
});
export type RestoreRequest = z.infer<typeof restoreRequestSchema>;

export const CONFLICT_REASONS = [
  /** Its content now isn't what the chat left. */
  'changed_since',
  /** Somebody else changed it between two of the chat's turns. */
  'changed_between',
  /** Another chat was at work in the folder during the turn, and this changed while it was. */
  'other_chat',
  /** It wasn't in the picture before the turn, so Ri can't say it was absent. */
  'not_covered_before',
  /** It left the picture, so Ri can't say what the chat left. */
  'not_covered_after',
  /** It holds what another file had that can't go back, or that wasn't only the chat's, and nothing else may. */
  'only_copy',
  /** Something the pictures don't hold is where it would go. */
  'in_the_way',
  /** One of its folders is a link now. */
  'link_in_path',
  'no_permission',
] as const;
export type ConflictReason = (typeof CONFLICT_REASONS)[number];

export const ROOT_PROBLEMS = [
  'no_pictures', 'pictures_gone', 'not_linked', 'folder_missing', 'folder_replaced', 'cannot_picture', 'branch_changed', 'turn_switched_branch', 'history_rewritten', 'unfinished_operation', 'too_many_files',
] as const;
export type RootProblem = (typeof ROOT_PROBLEMS)[number];

export const plannedFileSchema = z.object({
  path: z.string(),
  action: z.enum(['create', 'write', 'delete']),
  /** What it holds now, and what it will hold. */
  from: file.nullable(),
  to: file.nullable(),
  /** Its staged content stays staged, and will differ from the file. */
  staged: z.boolean(),
});
export type PlannedFile = z.infer<typeof plannedFileSchema>;

export const conflictSchema = z.object({
  path: z.string(),
  reason: z.enum(CONFLICT_REASONS),
  now: file.nullable(),
  /** What restoring would have put there. */
  to: file.nullable(),
});
export type PlanConflict = z.infer<typeof conflictSchema>;

/** More than this and it isn't one turn's edits any more. Every one of them is in the plan, to be looked at first. */
export const MAX_RESTORE_FILES = 5_000;
/** Lists of files a restore doesn't write stop here. Their counts don't. */
export const SHOWN_FILES = 500;

export const planRootSchema = place.extend({
  problem: z.enum(ROOT_PROBLEMS).nullable(),
  fileCount: z.number().int(),
  files: z.array(plannedFileSchema).max(MAX_RESTORE_FILES),
  conflictCount: z.number().int(),
  conflicts: z.array(conflictSchema).max(SHOWN_FILES),
  /** Changes made since the turn that aren't this chat's, which stay. */
  kept: z.object({ count: z.number().int(), examples: z.array(z.string()).max(5) }),
  /** Files the pictures leave out that were there before the turn and aren't now. Nothing here can bring them back. */
  lost: z.object({ count: z.number().int(), examples: z.array(z.string()).max(5) }),
  /** Commits were made since. They stay, and restored files show as uncommitted. */
  commitsStay: z.boolean(),
  /** The branch it's on now, when that isn't the one it was on then. It stays there. */
  branch: z.string().max(200).nullable(),
});
export type PlanRoot = z.infer<typeof planRootSchema>;

export const blockerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('chat'), chatSessionId: z.string(), doing: z.enum(['working', 'waiting', 'background_tasks']) }),
  z.object({ kind: z.literal('terminal'), command: z.string().max(200), ownerId: z.string() }),
  z.object({ kind: z.literal('restore'), id: z.string(), stuck: z.boolean() }),
  z.object({ kind: z.literal('operation'), what: z.string().max(200) }),
]);
export type RestoreBlocker = z.infer<typeof blockerSchema>;

export const restorePlanSchema = z.object({
  /** Everything a person agreed to when they pressed Restore. */
  hash: z.string(),
  /**
   * `ready`: every file the chat changed goes back. `partial`: some can't, and
   * the rest can go back if the person says so. `blocked`: nothing can now.
   * `nothing`: it's already as it was.
   */
  status: z.enum(['ready', 'partial', 'blocked', 'nothing']),
  roots: z.array(planRootSchema).max(32),
  blockers: z.array(blockerSchema),
  /** Later turns of this chat whose changes aren't known, so they stay. */
  unknownTurns: z.number().int(),
});
export type RestorePlan = z.infer<typeof restorePlanSchema>;

export const RESTORE_FILE_STATES = ['restored', 'put_back', 'as_it_was', 'changed_by_someone', 'failed'] as const;
export const restoreResultSchema = z.object({
  /**
   * `done`: every planned file was restored and checked. `put_back`: it
   * failed, and every file is as it was before. `needs_attention`: some files
   * are restored and some aren't, and Ri couldn't settle it alone. `kept`: a
   * person chose to leave it like that.
   */
  state: z.enum(['applying', 'done', 'put_back', 'needs_attention', 'kept']),
  problem: z.string().max(500).nullable(),
  fileCount: z.number().int(),
  /** Every file, when it didn't end as planned. */
  files: z.array(z.object({ path: z.string(), label: z.string().nullable(), state: z.enum(RESTORE_FILE_STATES) })).max(SHOWN_FILES),
  /** The pictures on each side of it, which make it a step like a turn. */
  step: restoreStepSchema.nullable(),
});
export type RestoreResult = z.infer<typeof restoreResultSchema>;

export type RestoreAnswer =
  | { ok: true; result: RestoreResult }
  /** Nothing was written. `plan` is how things stand now. */
  | { ok: false; refused: 'stale' | 'blocked' | 'nothing' | 'needs_choice'; plan: RestorePlan };
