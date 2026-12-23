/**
 * What a device answers about its own snapshots, and starting and tidying
 * them there. The home calls it directly for its own folders and through the
 * worker for another device's, so both go through the same code and a
 * snapshot is never looked for on the wrong disk.
 */

import { z } from 'zod/v4';
import { perfScope } from '@/lib/perf/recorder';
import { processState } from '@/lib/process-state';
import { rewindConversation, rewindSupport, type ConversationOutcome, type RewindSupport } from '@/lib/harness/conversation-rewind';
import { runnerState } from '@/lib/runner/live-state';
import { SnapshotGoneError } from './errors';
import { FolderReservedError } from './reservations';
import { activeRestores, applyRestore, planRestore, recoverRestores, restoreStatus, settleRestore } from './restore';
import { restoreRequestSchema, type RestoreAnswer, type RestorePlan, type RestoreResult } from './restore-types';
import { cleanUpSnapshots } from './retention';
import { describeChanges, diffBlobs, filesIn, type FileDiff } from './store';
import { snapshotId, type ChangedFile } from './types';
import { recoverWindows } from './windows';

const store = z.string().regex(/^[0-9a-f]{16}$/);
const file = z.string().min(1).max(4096);
const chat = z.string().min(1).max(200);
const native = z.string().max(200).nullable();
const boundary = z.object({ nativeSessionId: native, nativeTurnId: native, nativeMessageId: native });

export const snapshotOpSchema = z.discriminatedUnion('op', [
  /** Every file that differs between two pictures. */
  z.object({ op: z.literal('files'), store, before: snapshotId, after: snapshotId }),
  /** One of them, line by line. */
  z.object({ op: z.literal('file'), store, before: snapshotId, after: snapshotId, path: file, oldPath: file.optional() }),
  /** Two contents, for a file a restore can't put back. */
  z.object({ op: z.literal('contents'), store, before: snapshotId.nullable(), after: snapshotId.nullable() }),
  z.object({ op: z.literal('plan'), request: restoreRequestSchema }),
  z.object({ op: z.literal('apply'), request: restoreRequestSchema, planHash: z.string().length(64), acceptPartial: z.boolean() }),
  z.object({ op: z.literal('status'), id: z.uuidv7() }),
  z.object({ op: z.literal('settle'), id: z.uuidv7(), choice: z.enum(['put_back', 'keep']) }),
  /** Whether the chat's harness, as it runs now, can take its conversation back too. */
  z.object({ op: z.literal('can_rewind'), chatSessionId: chat, boundary }),
  z.object({ op: z.literal('rewind'), chatSessionId: chat, boundary }),
]);
export type SnapshotOp = z.infer<typeof snapshotOpSchema>;

/** Files listed for one turn. A turn past this is a build or an install, and its count still shows. */
export const LISTED_FILES = 2_000;

export interface SnapshotAnswers {
  files: { files: ChangedFile[]; total: number; uncounted: boolean };
  file: FileDiff;
  contents: FileDiff;
  plan: RestorePlan;
  apply: RestoreAnswer;
  status: RestoreResult | null;
  settle: RestoreResult | null;
  can_rewind: RewindSupport;
  rewind: ConversationOutcome;
}
export type SnapshotAnswer<K extends keyof SnapshotAnswers = keyof SnapshotAnswers> =
  | { ok: true; value: SnapshotAnswers[K] }
  /** `gone`: the pictures were removed, or never on this device. */
  | { ok: false; error: 'gone' | 'invalid' | 'reserved' | 'failed'; message: string };

async function run(op: SnapshotOp): Promise<SnapshotAnswers[keyof SnapshotAnswers]> {
  switch (op.op) {
    case 'files': {
      const { files, uncounted } = await describeChanges(op.store, op.before, op.after);
      return { files: files.slice(0, LISTED_FILES), total: files.length, uncounted };
    }
    case 'file': {
      const old = op.oldPath ?? op.path;
      const [before, after] = await Promise.all([filesIn(op.store, op.before, [old]), filesIn(op.store, op.after, [op.path])]);
      return diffBlobs(op.store, before.get(old)?.id ?? null, after.get(op.path)?.id ?? null);
    }
    case 'contents': return diffBlobs(op.store, op.before, op.after);
    case 'plan': return planRestore(op.request);
    case 'apply': return applyRestore(op.request, op.planHash, op.acceptPartial);
    case 'status': return restoreStatus(op.id);
    case 'settle': return settleRestore(op.id, op.choice);
    case 'can_rewind': return rewindSupport(runnerState.harnessSessions.get(op.chatSessionId), op.boundary);
    case 'rewind': return rewindConversation(runnerState.harnessSessions.get(op.chatSessionId), op.boundary);
  }
}

export async function answerSnapshotOp(payload: unknown): Promise<SnapshotAnswer> {
  const parsed = snapshotOpSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: 'invalid', message: 'This device runs a different version of Ri. Update both.' };
  try {
    return { ok: true, value: await run(parsed.data) };
  } catch (error) {
    if (error instanceof SnapshotGoneError) return { ok: false, error: 'gone', message: error.message };
    if (error instanceof FolderReservedError) return { ok: false, error: 'reserved', message: error.message };
    console.error(`[turn-snapshots] ${parsed.data.op} failed:`, error);
    return { ok: false, error: 'failed', message: error instanceof Error ? error.message.slice(0, 400) : 'Something went wrong.' };
  }
}

// ─── Starting and tidying ─────────────────────────────────────

const CLEAN_EVERY_MS = 6 * 60 * 60 * 1000;
const FIRST_CLEAN_MS = 10 * 60 * 1000;
const timers = processState('turn-snapshots.timers', () => ({ next: null as ReturnType<typeof setTimeout> | null }));

/** Finish what a crash cut off. Before anything can run in the folders, and never a reason not to start. */
export async function recoverSnapshots(): Promise<void> {
  await recoverRestores();
  recoverWindows();
}

/** Clear out old pictures now and then. Returns how to stop. */
export function startSnapshotCleanup(): () => void {
  const stop = () => {
    if (timers.next) clearTimeout(timers.next);
    timers.next = null;
  };
  const later = (ms: number) => {
    timers.next = setTimeout(() => {
      void perfScope('timer:turn-snapshots', () => cleanUpSnapshots({ active: activeRestores() }))
        .catch((error) => console.warn('[turn-snapshots] cleanup failed:', error))
        .finally(() => { if (timers.next) later(CLEAN_EVERY_MS); });
    }, ms);
    timers.next.unref?.();
  };
  stop();
  later(FIRST_CLEAN_MS);
  return stop;
}
