import { conversationViews } from '@/lib/sessions/view-state';
import { currentPrivateMainChat, listAgentMainChats, listBackgroundTaskChats, listRailSessions, listRailSiblingTabs, listWorkResultReviewAttentionSessions, runningTeamChatIds, isTeamError } from '@/lib/db/queries';
import { listContinuingSessions } from '@/lib/sessions/continuing';
import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';
// Read running/pending state via a leaf snapshot module (globalThis-backed)
// rather than the executor modules directly. Importing adapter.ts /
// pending-input.ts drags in the full executor + @agentex/agent graph, which
// Turbopack dev is extremely slow to compile — it made this route hang on
// cold compile. The snapshot reads the same live state with no heavy imports.
import { toRailSessionDTOs } from '@/lib/api/dto/rail-session';
import { withStartedChats } from '@/lib/sessions/started-chats';
import { sortSessionsHotnessDesc } from '@/lib/utils/session-sort';
import { listBackgroundTaskIds, listForSession } from '@/lib/executor/live-state';
import {
  listBackgroundTaskSessions,
  listRunningSessions,
  listSessionsWithPending,
} from '@/lib/executor/status-snapshot';
import { pendingSummary } from '@/lib/runner/pending-summary';
import type { RailMainChat } from '@/lib/sessions/contracts';
import { getRequestKey, type RequestKey } from '@/lib/auth/request-key';
import { executionCatalogAuthority, sessionAuthority, executionOperationFailure, sharedSiblingFilter } from '@/lib/workspaces/access';

/** Keep a single row per execution. Project read receipts and returned
 * delegations for all its visible tabs together, before grouping them. */
function railRows(key: RequestKey | null, visible: (id: string) => boolean, sharedOnly: boolean) {
  const primary = toRailSessionDTOs(listRailSessions({ sharedOnly }).filter(row => visible(row.id)));
  const tabs = listRailSiblingTabs(primary);
  const siblings = sharedOnly ? tabs.filter(sharedSiblingFilter(primary)) : tabs;
  type Row = typeof primary[number] | typeof siblings[number];
  const chats = withStartedChats<Row>(conversationViews<Row>(key, [...primary, ...siblings]));
  type Tab = Exclude<typeof chats[number], { execution: unknown }>;
  const byExecution = new Map<string, Tab[]>();
  const rows = chats.filter(chat => 'execution' in chat);
  for (const chat of chats) {
    if ('execution' in chat || !chat.executionId) continue;
    const list = byExecution.get(chat.executionId) ?? [];
    list.push(chat);
    byExecution.set(chat.executionId, list);
  }
  return { rows, byExecution, ids: chats.map(chat => chat.id) };
}

/**
 * One-shot fetch for the left rail's "by status" view. Returns all active
 * sessions joined with workspace metadata, plus a snapshot of which
 * sessions currently have a pending input request or are streaming live.
 *
 * The client classifies each row into a bucket (Needs Approval / Working
 * / Unread / Waiting Response) from these signals. `continuingSessionIds`
 * count as Working: no turn runs, but a subagent does, and the agent will
 * report back when it ends. The bucketizer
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
    // Redacted to what the rail draws. See lib/api/dto/rail-session.ts.
    const { rows, byExecution, ids: chatIds } = railRows(key, visible, !!authority);
    const mainRows = conversationViews(key, listAgentMainChats().filter(chat => visible(chat.id)));
    const ids = new Set([...chatIds, ...mainRows.map(chat => chat.id)]);
    const pendingSessionIds = listSessionsWithPending().filter(id => !authority || ids.has(id));
    const teamRunning = authority ? runningTeamChatIds().filter(id => ids.has(id)) : [];
    const runningSessionIds = [...new Set([...listRunningSessions().filter(visible), ...teamRunning])];
    const backgroundSessionIds = listBackgroundTaskSessions().filter(visible);
    // Working with no turn running: a subagent is still going and the agent
    // didn't say it needs you, so it reports back by itself (sessions/continuing.ts).
    const continuingSessionIds = listContinuingSessions(new Set(runningSessionIds), backgroundSessionIds);
    const backgroundChats = listBackgroundTaskChats(backgroundSessionIds).map(chat => ({
      ...chat,
      taskCount: listBackgroundTaskIds(chat.id).length,
    }));
    const pending = new Set(pendingSessionIds);
    // Board context uses live requests after the owning Home's visibility checks.
    const sessions = rows.map(session => {
      const request = pending.has(session.id) ? listForSession(session.id)[0] : undefined;
      const otherTabs = session.executionId ? byExecution.get(session.executionId) : undefined;
      return { ...session, ...(otherTabs && { otherTabs: sortSessionsHotnessDesc(otherTabs) }), ...(request ? { waitingOn: pendingSummary(request) } : {}) };
    });
    const mainChats: RailMainChat[] = mainRows.map((chat) => {
      const request = pending.has(chat.id) ? listForSession(chat.id)[0] : undefined;
      return { ...chat, waitingOn: request ? pendingSummary(request) : null };
    });
    const resultReviewAttention = listWorkResultReviewAttentionSessions().filter((review) => visible(review.sessionId) && (
      pendingSessionIds.includes(review.sessionId) || review.status === 'queued' || review.status === 'running'
      || (review.status === 'failed' && (review.lastOutcomeEventAt ?? '') > (review.lastViewedAt ?? ''))));
    const home = authority ? null : currentPrivateMainChat();
    const homeChat = home && { id: home.id, lastOutcomeEventAt: home.lastOutcomeEventAt, unreadMarkerAt: home.unreadMarkerAt, lastViewedAt: home.lastViewedAt };
    return reply({ sessions, pendingSessionIds, runningSessionIds, continuingSessionIds, backgroundSessionIds, backgroundChats, mainChats, homeChat, resultReviewAttention });
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    console.error('[GET /api/sessions/rail]', err);
    return reply({ error: String(err) }, { status: 500 });
  }
}

export const GETInput = rpcZ.object({}).strict().default({});
