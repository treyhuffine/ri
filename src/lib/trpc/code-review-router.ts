import { z } from 'zod/v4';
import { viewerProcedure as p, router } from './init';
import * as review from '@/lib/server/operations/code-review';
import { OUTSTANDING } from '@/lib/github/review/outstanding';
import { stopPullWatches, watchedPulls } from '@/lib/github/watch/service';

const address = z.object({
  repo: z.string().max(150).regex(/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/),
  number: z.number().int().positive(),
});
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const revision = address.extend({ viewer: z.string().min(1).max(100), headSha: sha, baseSha: sha });
const submission = revision.extend({
  base: z.string().min(1),
  action: z.enum(['COMMENT', 'APPROVE', 'REQUEST_CHANGES', 'DISCUSS', 'LINE', 'REPLY', 'READY', 'DRAFT', 'MERGE']),
  body: z.string().max(65536).optional(),
  replyTo: z.number().int().positive().optional(),
  anchor: z.object({
    path: z.string().min(1).max(4096), line: z.number().int().positive(), side: z.enum(['LEFT', 'RIGHT']),
  }).optional(),
  method: z.enum(['squash', 'merge', 'rebase']).optional(),
  seen: z.array(z.enum(OUTSTANDING)).optional(),
});

export const codeReviewRouter = router({
  attached: p.input(z.object({ sessionId: z.string().min(1).max(200) })).query(({ input }) => review.attached(input.sessionId)),
  watches: p.input(z.object({ sessionId: z.string().min(1).max(200) })).query(({ input }) => watchedPulls(input.sessionId)),
  stopWatching: p.input(address.extend({ sessionId: z.string().min(1).max(200) })).mutation(({ input }) => stopPullWatches(input.sessionId, input)),
  own: p.input(z.union([
    z.object({ sessionId: z.string().min(1).max(200) }), z.object({ workspaceId: z.string().min(1).max(200) }),
  ])).query(({ input }) => review.own(input)),
  inbox: p.input(z.object({ saved: z.boolean() })).query(({ input }) => review.inbox(input.saved)),
  pull: p.input(address.extend({ saved: z.boolean(), viewer: z.string().optional() })).query(({ input }) => review.pull(input, input.saved, input.viewer)),
  comments: p.input(revision).query(({ input }) => review.comments(input)),
  files: p.input(revision).query(({ input }) => review.files(input)),
  file: p.input(revision.extend({ path: z.string().min(1).max(4096) })).query(({ input }) => review.file(input)),
  submit: p.input(submission).mutation(({ input }) => review.review(input)),
  options: p.input(address.extend({ viewer: z.string().min(1).max(100) })).query(({ input }) => review.options(input)),
  edit: p.input(address.extend({ viewer: z.string().min(1).max(100) }).and(z.discriminatedUnion('kind', [
    // GitHub logins and team slugs are letters, digits and hyphens. Labels are free text up to 50 characters.
    z.object({ kind: z.literal('reviewer'), op: z.enum(['add', 'remove']), name: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/) }),
    z.object({ kind: z.literal('team'), op: z.enum(['add', 'remove']), name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/) }),
    z.object({ kind: z.literal('label'), op: z.enum(['add', 'remove']), name: z.string().min(1).max(100) }),
  ]))).mutation(({ input }) => review.edit(input)),
});
