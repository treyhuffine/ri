/** Procedures for a chat's turn changes and restores (docs/turn-changes-and-restore.md). Looking follows access to the chat's files. Only a person restores. */

import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';
import { ActionError } from '@/lib/actions/types';
import { actorFromRequest } from '@/lib/auth/actor';
import { sharedProcedure, router } from '@/lib/trpc/init';
import { snapshotId } from '@/lib/turn-snapshots/types';
import { listTurnChanges, previewRestore, restore, restoreFile, settleRestore, turnFile, turnFiles } from './service';

const id = z.string().min(1).max(200);
const unit = z.string().regex(/^[0-9a-f]{16}$/);
const path = z.string().min(1).max(4096);
const aim = z.union([z.object({ turnId: id }), z.object({ undoes: id })]);

const CODES = { not_found: 'NOT_FOUND', invalid_params: 'BAD_REQUEST', conflict: 'CONFLICT', unsupported: 'PRECONDITION_FAILED' } as const;

const p = sharedProcedure.use(async ({ next }) => {
  const result = await next();
  if (!result.ok && result.error.cause instanceof ActionError) throw new TRPCError({ code: CODES[result.error.cause.code], message: result.error.cause.message, cause: result.error.cause });
  return result;
});
const person = p.use(({ ctx, next }) => {
  if (actorFromRequest(ctx.request.headers).source === 'ai') throw new TRPCError({ code: 'FORBIDDEN', message: 'Only a person can restore files.' });
  return next();
});

export const turnChangesRouter = router({
  list: p.input(z.object({ sessionId: id, limit: z.number().int().min(1).max(1000) })).query(({ input }) => listTurnChanges(input.sessionId, input.limit)),
  files: p.input(z.object({ sessionId: id, turnId: id, unit })).query(({ input }) => turnFiles(input.sessionId, input.turnId, input.unit)),
  file: p.input(z.object({ sessionId: id, turnId: id, unit, path, oldPath: path.optional() }))
    .query(({ input: { sessionId, turnId, unit, ...file } }) => turnFile(sessionId, turnId, unit, file)),
  /** Reads the folder as it is now, so it's asked for and never cached. */
  preview: person.input(z.object({ sessionId: id, aim })).mutation(({ input }) => previewRestore(input.sessionId, input.aim)),
  previewFile: p.input(z.object({ sessionId: id, turnId: id, unit, now: snapshotId.nullable(), to: snapshotId.nullable() }))
    .query(({ input: { sessionId, turnId, unit, ...contents } }) => restoreFile(sessionId, unit, turnId, contents)),
  restore: person.input(z.object({
    sessionId: id, requestId: z.uuidv7(), aim, planHash: z.string().length(64), acceptPartial: z.boolean(), files: z.boolean(), conversation: z.boolean(),
  }).refine((input) => input.files || input.conversation)).mutation(({ input }) => restore(input)),
  settle: person.input(z.object({ sessionId: id, id, choice: z.enum(['put_back', 'keep']) })).mutation(({ input }) => settleRestore(input.sessionId, input.id, input.choice)),
});
