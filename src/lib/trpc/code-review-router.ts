import { z } from 'zod/v4';
import { viewerProcedure as p, router } from './init';
import * as review from '@/lib/server/operations/code-review';

const address = z.object({
  repo: z.string().max(150).regex(/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/),
  number: z.number().int().positive(),
});
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const revision = address.extend({ viewer: z.string().min(1).max(100), headSha: sha, baseSha: sha });
const submission = revision.extend({
  base: z.string().min(1),
  action: z.enum(['COMMENT', 'APPROVE', 'REQUEST_CHANGES', 'DISCUSS', 'LINE', 'REPLY', 'READY', 'MERGE']),
  body: z.string().max(65536).optional(),
  replyTo: z.number().int().positive().optional(),
  anchor: z.object({
    path: z.string().min(1).max(4096), line: z.number().int().positive(), side: z.enum(['LEFT', 'RIGHT']),
  }).optional(),
  method: z.enum(['squash', 'merge', 'rebase']).optional(),
});

export const codeReviewRouter = router({
  attached: p.input(z.object({ sessionId: z.string().min(1).max(200) })).query(({ input }) => review.attached(input.sessionId)),
  inbox: p.input(z.object({ saved: z.boolean() })).query(({ input }) => review.inbox(input.saved)),
  pull: p.input(address.extend({ saved: z.boolean(), viewer: z.string().optional() })).query(({ input }) => review.pull(input, input.saved, input.viewer)),
  comments: p.input(revision).query(({ input }) => review.comments(input)),
  files: p.input(revision).query(({ input }) => review.files(input)),
  file: p.input(revision.extend({ path: z.string().min(1).max(4096) })).query(({ input }) => review.file(input)),
  submit: p.input(submission).mutation(({ input }) => review.review(input)),
});
