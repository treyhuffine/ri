import { listBackgroundTaskChats } from '@/lib/db/queries';
import { listBackgroundTaskSessions, listRunningSessions } from '@/lib/runner/live-state';
import { listSessionsWithPending } from '@/lib/runner/pending';
import { runningWork } from '@/lib/runner/running-work';
import { reply } from '@/lib/server/operation';
import { describeWork } from '@/lib/service/running-work';
import { z as rpcZ } from 'zod/v4';

/**
 * What an update waits for, and Update now ends (docs/always-on-spec.md 7.1):
 * the work `/__ri_activity` counts, and its chats by name. Personal Homes only,
 * so a team's Settings never names a chat its reader can't open.
 */
export async function GET() {
  const ids = [...new Set([...listRunningSessions(), ...listBackgroundTaskSessions(), ...listSessionsWithPending()])];
  return reply({
    work: describeWork(runningWork()),
    chats: listBackgroundTaskChats(ids).map((chat) => ({
      id: chat.id, label: chat.label ?? chat.executionLabel ?? 'Main chat', agent: chat.workspaceName,
    })),
  }, { headers: { 'Cache-Control': 'no-store' } });
}

export const GETInput = rpcZ.object({}).strict().default({});
