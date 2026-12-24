/**
 * The shapes a device reports about its turn snapshots
 * (docs/turn-changes-and-restore.md). Plain JSON, checked by the home when
 * another device sends it. No Node imports: the browser reads these types too.
 */

import { z } from 'zod/v4';

/** The name a device advertises when it can take, compare and restore snapshots. */
export const TURN_SNAPSHOTS_CAPABILITY = 'turn-snapshots.v1';

const short = z.string().max(200);
const id = z.string().min(1).max(128);
const pathText = z.string().max(4096);
export const snapshotId = z.string().regex(/^[0-9a-f]{40}$/);
const count = z.number().int().nonnegative();

/** Why a path in a covered folder isn't in its snapshot, or can't be relied on there (`changing`: written throughout the capture). */
export const UNCOVERED_REASONS = ['ignored', 'secret', 'too_large', 'nested_repository', 'unreadable', 'unsupported_name', 'special', 'changing'] as const;
export type UncoveredReason = (typeof UNCOVERED_REASONS)[number];

/** Why there is no snapshot at all. */
export const SNAPSHOT_PROBLEMS = [
  'timed_out',
  'folder_missing',
  'folder_changed',
  'folder_too_broad',
  'too_many_files',
  'too_large',
  'low_disk',
  'no_permission',
  'git_failed',
  'no_git',
  'started_by_itself',
  'interrupted',
  'no_start',
] as const;
export type SnapshotProblem = (typeof SNAPSHOT_PROBLEMS)[number];

export const gitPositionSchema = z.object({ head: z.string().max(64).nullable(), branch: short.nullable() });
export type GitPosition = z.infer<typeof gitPositionSchema>;

export const uncoveredSummarySchema = z.object({
  counts: z.partialRecord(z.enum(UNCOVERED_REASONS), count),
  /** A few that aren't simply ignored, by name. */
  examples: z.array(z.object({ path: pathText, reason: z.enum(UNCOVERED_REASONS) })).max(12),
});
export type UncoveredSummary = z.infer<typeof uncoveredSummarySchema>;

export const snapshotStateSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('taken'),
    /** The hash of everything in it, in the owning device's private store. */
    id: snapshotId,
    /** `after_start`: the harness began this turn by itself, so the picture is from just after. */
    when: z.enum(['before_turn', 'after_start', 'after_turn']),
    /** When it was finished. */
    at: z.string().max(40),
    git: gitPositionSchema.nullable(),
    uncovered: uncoveredSummarySchema,
  }),
  z.object({ status: z.literal('unavailable'), reason: z.enum(SNAPSHOT_PROBLEMS) }),
]);
export type SnapshotState = z.infer<typeof snapshotStateSchema>;
export type TakenSnapshot = Extract<SnapshotState, { status: 'taken' }>;

export const CHANGE_STATUSES = ['added', 'modified', 'deleted', 'renamed'] as const;
export const changedFileSchema = z.object({
  path: pathText,
  oldPath: pathText.optional(),
  status: z.enum(CHANGE_STATUSES),
  additions: count,
  deletions: count,
  binary: z.boolean(),
  /** Not a real add or delete: the file was outside coverage in one of the two pictures. */
  coverage: z.enum(['not_covered_before', 'not_covered_after']).optional(),
});
export type ChangedFile = z.infer<typeof changedFileSchema>;

/** How many names travel with a window. The rest are read on request. */
export const REPORTED_FILES = 40;

export const changeSummarySchema = z.object({
  files: count,
  additions: count,
  deletions: count,
  /** Line counts were left out because there are too many files. */
  uncounted: z.boolean(),
  first: z.array(changedFileSchema).max(REPORTED_FILES),
});
export type ChangeSummary = z.infer<typeof changeSummarySchema>;

export const turnRootSchema = z.object({
  /** Names the folder in the device's store: its canonical place, never a path another device could reuse. */
  unit: z.string().regex(/^[0-9a-f]{16}$/),
  store: z.string().regex(/^[0-9a-f]{16}$/),
  path: pathText,
  /** The linked folder's name, or null for the chat's own folder. */
  label: short.nullable(),
  kind: z.enum(['git', 'folder']),
  before: snapshotStateSchema,
  after: snapshotStateSchema.nullable(),
  changes: changeSummarySchema.nullable(),
});
export type TurnRoot = z.infer<typeof turnRootSchema>;

export const turnWindowSchema = z.object({
  v: z.literal(1),
  id,
  /** Goes up with every report of the same window, so an older one arriving late changes nothing. */
  revision: z.number().int().positive(),
  state: z.enum(['open', 'closing', 'closed']),
  /** `harness`: it started the turn itself, after a background task. */
  openedBy: z.enum(['message', 'harness']),
  harness: short,
  nativeSessionId: short.nullable(),
  /** The messages answered in this window, in order. A message sent mid-turn joins the turn running. */
  turns: z.array(z.object({
    turnId: id,
    sourceEventId: id.nullable(),
    runId: id.nullable(),
    nativeMessageId: short.nullable(),
    outcome: z.enum(['completed', 'stopped', 'failed']).nullable(),
  })).max(200),
  nativeTurnIds: z.array(short).max(200),
  startedAt: z.string().max(40),
  endedAt: z.string().max(40).nullable(),
  /** `closed`: the harness was closed mid-turn. `interrupted`: the process running it went away. */
  end: z.enum(['finished', 'stopped', 'failed', 'closed', 'interrupted']).nullable(),
  /** Background tasks still running when it ended. */
  backgroundTasks: count,
  /** Other chats that were working in one of these folders during it. */
  sharedWith: z.array(id).max(20),
  roots: z.array(turnRootSchema).max(32),
});
export type TurnWindowReport = z.infer<typeof turnWindowSchema>;
