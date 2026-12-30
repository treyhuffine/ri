import { NextRequest, NextResponse } from 'next/server';
import { isDesktopRequest } from '@/lib/integrations/desktop-oauth';
import { isInstallationOwner } from '@/lib/service/owner-auth';
import { listRunningSessions, listSessionsWithPending } from '@/lib/executor/status-snapshot';
import { bucketChats } from '@/lib/sessions/chat-rollup';
import { listContinuingSessions } from '@/lib/sessions/continuing';
import { listRailChats } from '@/lib/sessions/rail-chats';
import { reviewedChats, reviewShowsWorking } from '@/lib/sessions/under-review';
import {
  DESKTOP_ACTIVITY_TARGET_LIMIT, desktopActivityLabel,
  type DesktopActivityData, type DesktopActivityKind, type DesktopActivityTarget,
} from '@/lib/sessions/desktop-activity-contract';

const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: { 'Cache-Control': 'no-store' } });

/** One row per chat, summed over its tabs exactly like the rail and Agents
 * view (sessions/chat-rollup.ts), opening the tab that needs you. A blocked
 * turn counts once as needsInput, never as both running and input. Provider
 * background tasks alone are not running turns, except a subagent the agent
 * will report back on (sessions/continuing.ts), as in the rail. A review of a
 * chat's work counts on that chat (sessions/under-review.ts). */
export function GET(request: NextRequest) {
  if (!isDesktopRequest(request) || !isInstallationOwner(request)) return json({ error: 'Use the local owner desktop to view activity.' }, 403);
  try {
    const pending = new Set(listSessionsWithPending());
    const running = new Set(listRunningSessions());
    for (const id of listContinuingSessions(running)) running.add(id);
    const chats = listRailChats(null, () => true, false).chats;
    const reviewed = reviewedChats(pending);
    for (const id of reviewed.asking.keys()) pending.add(id);
    const tabs = new Map(chats.flatMap(chat => [chat, ...(chat.otherTabs ?? [])]).map(tab => [tab.id, tab]));
    for (const id of reviewed.underReview) if (reviewShowsWorking(tabs.get(id), reviewed.deciding.has(id))) running.add(id);
    const counts = { needsInput: 0, unread: 0, running: 0 };
    const targets: Record<DesktopActivityKind, DesktopActivityTarget[]> = { needsInput: [], unread: [], running: [] };
    // With where each came from, so a started chat whose answer went back
    // counts as it does in the rail (docs/started-chats.md).
    const buckets = bucketChats(chats, pending, running);
    const kinds: [DesktopActivityKind, keyof typeof buckets][] = [['needsInput', 'needsApproval'], ['unread', 'unread'], ['running', 'working']];
    for (const [state, bucket] of kinds) {
      counts[state] = buckets[bucket].length;
      targets[state] = buckets[bucket].slice(0, DESKTOP_ACTIVITY_TARGET_LIMIT).map(({ session, openTabId }) => ({
        sessionId: openTabId, state,
        // A title only. Its first message stands in for one on Ri's own screens, never in a system menu.
        label: desktopActivityLabel(session.execution?.label ?? session.label),
      }));
    }
    const activity: DesktopActivityData = { ...counts, attention: counts.needsInput + counts.unread,
      targets: [...targets.needsInput, ...targets.unread, ...targets.running].slice(0, DESKTOP_ACTIVITY_TARGET_LIMIT) };
    return json(activity);
  } catch {
    return json({ error: 'Desktop activity is temporarily unavailable.' }, 503);
  }
}
