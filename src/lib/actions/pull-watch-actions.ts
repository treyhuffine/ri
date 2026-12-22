import { z } from 'zod';
import { callerChat, inCoordinationServer, verifiedCoordinationRun } from '@/lib/coordination/service';
import { extractPullRequestUrl } from '@/lib/executions/pr-link';
import { GithubError } from '@/lib/github/review/github';
import { describe, startPullWatch, stopPullWatches } from '@/lib/github/watch/service';
import { chatPullWatches } from '@/lib/db/queries';
import { ActionError, defineAction } from './types';

const url = z.string().max(2048).describe('GitHub pull request URL');

function pullRef(link: string) {
  const ref = extractPullRequestUrl(link);
  if (!ref) throw new ActionError('invalid_params', 'Use a github.com pull request link.');
  return { repo: ref.repo, number: ref.number };
}

/** A chat watching a pull request for the person (docs/pull-request-watch.md). */
export const pullWatchActions = [
  defineAction({
    name: 'watch_pull_request',
    strictParams: true,
    description: 'Watch a GitHub pull request for the person until what they asked for is true, then end your turn. Use it when they ask you to watch a pull request, tell them when it is ready, or merge it once it is green, instead of polling or a schedule. Ri tells the person itself when it is ready, merged, or needs someone. It messages this chat only when there is work the person asked for: failures to fix, or a merge. It survives restarts and new pushes. Asking again for the same thing is safe. The answer says where it stands now. Act on that in this turn if the person asked you to, and tell them if nothing is being watched.',
    params: {
      url,
      until: z.enum(['ready', 'merged']).describe('ready: they want to hear when it can merge. merged: they asked you to merge it.'),
      fix: z.boolean().describe('True only when the person asked you to fix what fails.'),
      message_id: z.string().optional().describe('The person\'s message that asks for this, when it is not their newest one. Ri quotes it back to you.'),
    },
    mutating: true,
    handler: (ctx, input) => inCoordinationServer(ctx, 'watch_pull_request', input, async () => {
      const chat = callerChat(ctx);
      if (chat.status !== 'active') throw new ActionError('conflict', 'An archived chat cannot watch a pull request.');
      const ref = pullRef(input.url);
      // Which work this is decides whose words count, so an unclear answer is a retry, never a guess.
      const runId = await verifiedCoordinationRun(chat);
      try {
        return await startPullWatch(chat.id, { ref, goal: input.until, fix: input.fix, messageId: input.message_id, runId });
      } catch (error) {
        // The rest pass on their own, so they're worth another try.
        if (error instanceof GithubError) throw new ActionError(error.kind === 'missing' ? 'not_found' : error.kind === 'signed_out' ? 'unsupported' : 'conflict', error.message);
        throw error;
      }
    }),
  }),
  defineAction({
    name: 'stop_watching_pull_request',
    strictParams: true,
    description: 'Stop this chat\'s watch on a pull request, or all of its watches without a URL. A message still on its way is taken back. Safe to repeat.',
    params: { url: url.optional() },
    mutating: true,
    handler: (ctx, input) => inCoordinationServer(ctx, 'stop_watching_pull_request', input, () =>
      ({ stopped: stopPullWatches(callerChat(ctx).id, input.url ? pullRef(input.url) : undefined) })),
  }),
  defineAction({
    name: 'list_pull_request_watches',
    strictParams: true,
    description: 'List the pull requests this chat is watching, where each stands and when it was last checked, and how its latest ones ended. Read from what Ri saved, without asking GitHub.',
    params: {},
    handler: ctx => inCoordinationServer(ctx, 'list_pull_request_watches', {}, () =>
      ({ watches: chatPullWatches(callerChat(ctx).id, { ended: true }).map(describe) })),
  }),
];
