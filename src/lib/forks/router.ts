/** The messages a forked chat starts with (docs/forking-chats.md). Making one is `sessions.newChatPost`, like any other new chat. */

import { z } from 'zod/v4';
import { CHAT_PAGE_SIZE } from '@/constants/chat';
import { sharedProcedure, router } from '@/lib/trpc/init';
import { sessionAuthority } from '@/lib/workspaces/access';
import { forkHistory } from './service';

const id = z.string().min(1).max(200);

export const forksRouter = router({
  history: sharedProcedure.input(z.object({ sessionId: id, before: id.optional(), limit: z.number().int().min(1).max(1000).default(CHAT_PAGE_SIZE) }))
    .query(({ input, ctx }) => forkHistory(input.sessionId, input, (sessionId) => { sessionAuthority(ctx.key, sessionId, 'read'); })),
});
