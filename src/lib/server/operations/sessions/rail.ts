import { conversationViews } from '@/lib/sessions/view-state';
import { currentPrivateMainChat, listAgentMainChats, listBackgroundTaskChats, runningTeamChatIds, isTeamError } from '@/lib/db/queries';
import { continuesOnItsOwn } from '@/lib/sessions/continuing';
import { listRailChats } from '@/lib/sessions/rail-chats';
import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';
// Read running/pending state via a leaf snapshot module (globalThis-backed)
// rather than the executor modules directly. Importing adapter.ts /
// pending-input.ts drags in the full executor + @agentex/agent graph, which
// Turbopack dev is extremely slow to compile — it made this route hang on
// cold compile. The snapshot reads the same live state with no heavy imports.
import { listForSession } from '@/lib/executor/live-state';
import { backgroundWork } from '@/lib/sessions/background-work';
import {
  listBackgroundTaskSessions,
  listRunningSessions,
  listSessionsWithPending,
} from '@/lib/executor/status-snapshot';
import { pendingSummary } from '@/lib/runner/pending-summary';
import { reviewedChats, reviewShowsWorking } from '@/lib/sessions/under-review';
import type { RailMainChat } from '@/lib/sessions/contracts';
import { getRequestKey } from '@/lib/auth/request-key';
import { executionCatalogAuthority, sessionAuthority, executionOperationFailure } from '@/lib/workspaces/access';

/**
 * One-shot fetch for the left rail's "by status" view. Returns all active
 * sessions joined with workspace metadata, plus a snapshot of which
 * sessions currently have a pending input request or are streaming live.
 *
 * The client classifies each row into a bucket (Needs Approval / Working
 * / Unread / Waiting Response) from these signals. `continuingSessionIds`
 * count as Working: no turn runs, but a subagent does, and the agent will
 * report back when it ends, or another agent is reviewing the chat's work.
 * A reviewer never shows as a chat, so what it asks shows on the chat whose
 * work it reads. The bucketizer
 * lives client-side so re-buckets are reactive to the in-memory
 * pending/streaming sets without a server round trip.
 *
 * `homeChat` is the app's own main chat, for the mark on the main agent's row
 * when it has told you something. `mainChats` carries each agent's current main chat, so an agent's row can
 * say what it last told you, that it replied, and (through the same
 * pending/running sets) that it is thinking or waiting on you, with
 * `waitingOn` saying what for. Riding the rail's refresh keeps it as fresh
 * as the execution rows.
 */
// Compressed: the rail is polled every 15s and carries full session rows,
// so it is one of the largest repeat payloads in the app. The `request`
// argument is unused by the handler but required to read Accept-Encoding.
// See lib/api/compression.ts.

export async function GET(_rpcInput: rpcZ.infer<typeof GETInput>, request: OperationContext) {
  try {
    const key = getRequestKey(request.headers);
    const authority = executionCatalogAuthority(key);
    const visible = (chatId: string) => {
      if (!authority) return true;
      try { sessionAuthority(key, chatId, 'read'); return true; }
      catch (error) { if (!isTeamError(error)) throw error; return false; }
    };
    // One row per chat with its other open tabs, redacted to what the rail
    // draws. See lib/sessions/rail-chats.ts and lib/api/dto/rail-session.ts.
    const { chats, ids: chatIds } = listRailChats(key, visible, !!authority);
    const mainRows = conversationViews(key, listAgentMainChats().filter(chat => visible(chat.id)));
    const ids = new Set([...chatIds, ...mainRows.map(chat => chat.id)]);
    const asking = new Set(listSessionsWithPending());
    const reviewed = reviewedChats(asking);
    const pendingSessionIds = [...new Set([...asking, ...reviewed.asking.keys()])].filter(id => !authority || ids.has(id));
    // What a chat waits on: its own question first, then its reviewer's.
    const requestOf = (id: string) => listForSession(id)[0] ?? listForSession(reviewed.asking.get(id) ?? '')[0];
    const teamRunning = authority ? runningTeamChatIds().filter(id => ids.has(id)) : [];
    const runningSessionIds = [...new Set([...listRunningSessions().filter(visible), ...teamRunning])];
    const backgroundSessionIds = listBackgroundTaskSessions().filter(visible);
    // The counts and Working list share one read, including for remote tasks.
    const running = new Set(runningSessionIds);
    const continuingSessionIds: string[] = [];
    const backgroundChats = listBackgroundTaskChats(backgroundSessionIds).map(({ turnStatus, ...chat }) => {
      const work = backgroundWork(chat.id);
      if (!running.has(chat.id) && continuesOnItsOwn({ id: chat.id, turnStatus }, work.subagents > 0)) {
        continuingSessionIds.push(chat.id);
      }
      return { ...chat, ...work, taskCount: work.subagents + work.commands };
    }).filter(chat => chat.taskCount > 0);
    const pending = new Set(pendingSessionIds);
    const tabs = new Map(chats.flatMap(chat => [chat, ...(chat.otherTabs ?? [])]).map(tab => [tab.id, tab]));
    for (const id of reviewed.underReview) {
      if (ids.has(id) && !running.has(id) && !continuingSessionIds.includes(id) && reviewShowsWorking(tabs.get(id), reviewed.deciding.has(id))) continuingSessionIds.push(id);
    }
    // Board context uses live requests after the owning Home's visibility checks.
    // A question in any of the chat's tabs is what the chat waits on.
    const sessions = chats.map(session => {
      const blocked = [session, ...(session.otherTabs ?? [])].find(tab => pending.has(tab.id));
      const request = blocked ? requestOf(blocked.id) : undefined;
      return { ...session, ...(request ? { waitingOn: pendingSummary(request) } : {}) };
    });
    const mainChats: RailMainChat[] = mainRows.map((chat) => {
      const request = pending.has(chat.id) ? requestOf(chat.id) : undefined;
      return { ...chat, waitingOn: request ? pendingSummary(request) : null };
    });
    const home = authority ? null : currentPrivateMainChat();
    const homeChat = home && { id: home.id, lastOutcomeEventAt: home.lastOutcomeEventAt, unreadMarkerAt: home.unreadMarkerAt, lastViewedAt: home.lastViewedAt };
    return reply({ sessions, pendingSessionIds, runningSessionIds, continuingSessionIds, backgroundSessionIds, backgroundChats, mainChats, homeChat });
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    console.error('[GET /api/sessions/rail]', err);
    return reply({ error: String(err) }, { status: 500 });
  }
}

export const GETInput = rpcZ.object({}).strict().default({});
