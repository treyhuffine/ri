/**
 * Clearing a chat's goal from its strip (docs/goals.md). Setting, pausing and
 * resuming one go through the chat itself: a message, or Stop. Only a person
 * clears it here: an agent asks its own harness.
 */
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';
import { actorFromRequest } from '@/lib/auth/actor';
import { getChatSession } from '@/lib/db/queries';
import { clearGoal } from '@/lib/executor/adapter';
import { viewerProcedure, router } from '@/lib/trpc/init';

export const goalRouter = router({
  clear: viewerProcedure.input(z.object({ sessionId: z.string().min(8).max(100) }).strict()).mutation(async ({ input, ctx }) => {
    const actor = actorFromRequest(ctx.request.headers);
    if (actor.source === 'ai') throw new TRPCError({ code: 'FORBIDDEN', message: 'Only a person can clear a goal.' });
    const chat = getChatSession(input.sessionId);
    if (!chat) throw new TRPCError({ code: 'NOT_FOUND', message: 'This chat no longer exists.' });
    // A team's shared chat has no goal: `/goal` is a message there.
    if (chat.surfaceKind === 'team_chat') throw new TRPCError({ code: 'FORBIDDEN', message: 'A shared chat has no goal.' });
    await clearGoal(chat.id, actor);
    return { ok: true };
  }),
});
