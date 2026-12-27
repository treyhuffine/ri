import { listBackgroundTaskChats } from '@/lib/db/queries';
import { listBackgroundTaskSessions, listRunningSessions } from '@/lib/runner/live-state';
import { listSessionsWithPending } from '@/lib/runner/pending';
import { reply } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';

/**
 * The chats an update waits for (docs/always-on-spec.md 7.1): the ones
 * `/__ri_activity` counts, by name. Personal Homes only, so a team's Settings
 * never names a chat its reader can't open.
 */
export async function GET() {
  const ids = [...new Set([...listRunningSessions(), ...listBackgroundTaskSessions(), ...listSessionsWithPending()])];
  return reply({
    chats: listBackgroundTaskChats(ids).map((chat) => ({
      id: chat.id, label: chat.label ?? chat.executionLabel ?? 'Main chat', agent: chat.workspaceName,
    })),
  }, { headers: { 'Cache-Control': 'no-store' } });
}

export const GETInput = rpcZ.object({}).strict().default({});
