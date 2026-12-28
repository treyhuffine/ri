import { and, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { ChatEventRecord, PullRequestChatRecord, PullRequestRecord, WorkResultRecord } from '@/db/types';
import { getDb } from '@/lib/db';
import {
  chatEvents, chatSessions, executions, home, pullRequestChats as links, pullRequests as pulls,
  workResults, workspaces, workspaceSetups,
} from '@/lib/db/schema';
import { pullRequestRefs, type PrRef } from '@/lib/executions/pr-link';
import { githubPullUrl } from '../remote';
import type { OwnPull, PullDetails, PullOwner, PullSummary, Section } from './types';

type Key = Pick<PrRef, 'repo' | 'number'>;
function pullId(viewer: string, ref: Key) {
  return `${viewer}:${ref.repo.toLowerCase()}#${ref.number}`;
}

export function cachedInbox(viewer: string) {
  const rows = getDb().select({ summary: pulls.summary, section: pulls.section, at: pulls.fetchedAt })
    .from(pulls).where(and(eq(pulls.viewer, viewer), isNotNull(pulls.section))).all()
    .sort((a, b) => b.summary.updatedAt.localeCompare(a.summary.updatedAt));
  return {
    viewer,
    authored: rows.filter(r => r.section === 'authored').map(r => r.summary),
    requested: rows.filter(r => r.section === 'requested').map(r => r.summary),
    fetchedAt: rows.map(r => r.at).sort()[0] ?? null,
  };
}

export function cachedPull(viewer: string, ref: Key): PullRequestRecord | undefined {
  return getDb().select().from(pulls).where(eq(pulls.id, pullId(viewer, ref))).get();
}

// Replace membership only after both searches (and all pages) succeeded.
// A pasted PR needn't be in either search. Never pair an old detail with a
// changed commit or base, even while the next conditional GET is in flight.
export function saveInbox(viewer: string, inbox: Record<Section, PullSummary[]>, fetchedAt: string) {
  getDb().transaction(tx => {
    // Load only summary columns once. A large description or checks payload
    // should never be parsed just to refresh a list.
    const records = tx.select({ id: pulls.id, section: pulls.section, summary: pulls.summary, fetchedAt: pulls.fetchedAt })
      .from(pulls).where(eq(pulls.viewer, viewer)).all();
    const prior = new Map(records.map(row => [row.id, row]));
    for (const section of ['authored', 'requested'] as const) {
      for (const entry of inbox[section]) {
        const id = pullId(viewer, entry);
        const previous = prior.get(id);
        prior.delete(id);
        if (previous && previous.fetchedAt > fetchedAt) {
          if (previous.summary.state === 'OPEN' && previous.section !== section) {
            tx.update(pulls).set({ section }).where(eq(pulls.id, id)).run();
          }
          continue;
        }
        const sameHead = previous?.summary.headSha === entry.headSha;
        // Only a new commit or base makes saved details wrong. A comment,
        // label or review moves updatedAt too, and clearing details then
        // would refuse every file read and write until the next detail read.
        // The conditional GET already returns fresh details when the PR changed.
        const changed = previous && (!sameHead || previous.summary.baseSha !== entry.baseSha || previous.summary.base !== entry.base);
        const summary = sameHead && previous ? { ...entry, checks: entry.checks ?? previous.summary.checks } : entry;
        const row = { id, viewer, repo: summary.repo.toLowerCase(), number: summary.number, section, summary, fetchedAt };
        tx.insert(pulls).values(row).onConflictDoUpdate({ target: pulls.id,
          set: { section, summary, fetchedAt, ...(changed ? { details: null, etag: null } : {}) },
        }).run();
      }
    }
    const removed = [...prior.values()].filter(r => r.section).map(r => r.id);
    if (removed.length) tx.update(pulls).set({ section: null }).where(inArray(pulls.id, removed)).run();
    const expired = new Date(Date.now() - 30 * 86400000).toISOString();
    tx.delete(pulls).where(and(isNull(pulls.section), lt(pulls.fetchedAt, expired))).run();
  });
}

export function savePull(viewer: string, summary: PullSummary, details: PullDetails, etag: string | null) {
  const data = { summary, details, etag, fetchedAt: new Date().toISOString() };
  getDb().insert(pulls).values({ id: pullId(viewer, summary), viewer, repo: summary.repo.toLowerCase(), number: summary.number, ...data })
    .onConflictDoUpdate({ target: pulls.id, set: { ...data, ...(summary.state !== 'OPEN' ? { section: null } : {}) } }).run();
}

function link(ref: Key, sessionId: string, source: PullRequestChatRecord['source'], resultId: string | null) {
  const id = pullId(resultId ?? sessionId, ref);
  getDb().insert(links).values({ id, sessionId, repo: ref.repo.toLowerCase(), number: ref.number, source, resultId })
    .onConflictDoNothing().run();
}

export function recordCreatedPull(row: ChatEventRecord) {
  if (row.toolIsError || row.toolExitCode || !row.content?.includes('/pull/')) return;
  if (!row.content.includes('github.com/')) return;
  // Viewing a PR, fetching an inbox or reading a diff does not make this
  // chat its author. Use the indexed call id, never a transcript search.
  const call = row.externalToolCallId ? getDb().select({ toolName: chatEvents.toolName, toolInput: chatEvents.toolInput })
    .from(chatEvents).where(and(eq(chatEvents.externalToolCallId, row.externalToolCallId),
      sql`+${chatEvents.sessionId} = ${row.sessionId}`, eq(chatEvents.source, 'tool_call'))).get() : null;
  const tool = call?.toolName ?? row.toolName ?? '';
  const input = call?.toolInput ?? row.toolInput;
  const shell = input as { command?: unknown; cmd?: unknown } | null;
  const command = typeof input === 'string' ? input : shell?.command ?? shell?.cmd;
  if (!/(?:^|__)create_pull_request$/i.test(tool) && !(typeof command === 'string' && /\bgh\s+pr\s+create\b/.test(command))) return;
  for (const ref of pullRequestRefs(row.content)) link(ref, row.sessionId, 'created', null);
}

type Handoff = Pick<WorkResultRecord, 'id' | 'sourceChatSessionId' | 'links' | 'body' | 'walkthrough'>;
export function recordHandoffPulls(result: Handoff) {
  if (!result.sourceChatSessionId) return;
  for (const change of result.walkthrough?.changes ?? []) {
    if (change.number) link({ repo: change.repo, number: change.number }, result.sourceChatSessionId, 'handoff', result.id);
  }
  const text = [result.body, result.walkthrough?.details,
    ...[...result.links, ...result.walkthrough?.tryIt ?? []].map(l => l.kind === 'url' ? l.url : '')].join('\n');
  for (const ref of pullRequestRefs(text)) link(ref, result.sourceChatSessionId, 'handoff', result.id);
}

// Walk existing handoffs lazily in small indexed batches on first use.
// No chat history scan and no work on the startup or migration paths.
export function indexHandoffPage(before?: string) {
  const rows = getDb().select({ id: workResults.id, sourceChatSessionId: workResults.sourceChatSessionId,
    links: workResults.links, body: workResults.body, walkthrough: workResults.walkthrough })
    .from(workResults).where(before ? lt(workResults.id, before) : undefined)
    .orderBy(desc(workResults.id)).limit(50).all();
  getDb().transaction(() => { for (const row of rows) recordHandoffPulls(row); });
  return rows.length === 50 ? rows[49].id : undefined;
}

// Picker suggestions only. The handoff owns the pinned patch and revision.
// Both handoffs and created pulls already have indexed chat associations.
export function chatChanges(sessionId: string) {
  return getDb().select({ repo: links.repo, number: links.number })
    .from(links).where(eq(links.sessionId, sessionId))
    .orderBy(desc(links.createdAt), desc(links.id)).limit(50).all();
}

/** The pull requests a chat or an agent created or handed off, in no order. */
export function ownPulls(viewer: string, owner: PullOwner): OwnPull[] {
  const chat = 'sessionId' in owner ? getDb().select({ executionId: chatSessions.executionId })
    .from(chatSessions).where(eq(chatSessions.id, owner.sessionId)).get() : null;
  const within = 'workspaceId' in owner ? eq(chatSessions.workspaceId, owner.workspaceId)
    : chat?.executionId ? eq(chatSessions.executionId, chat.executionId) : eq(chatSessions.id, owner.sessionId);
  return getDb().selectDistinct({ repo: links.repo, number: links.number, summary: pulls.summary, section: pulls.section })
    .from(links).innerJoin(chatSessions, eq(chatSessions.id, links.sessionId))
    .leftJoin(pulls, eq(pulls.id, sql`${viewer} || ':' || ${links.repo} || '#' || ${links.number}`))
    .where(within).all().map(({ repo, number, summary, section }) => {
      if (!summary) return { repo, number, url: githubPullUrl(repo, number), state: 'UNKNOWN' };
      const { title, author, avatar, updatedAt, draft, state } = summary;
      return { repo: summary.repo, number, url: summary.url, title, author, avatar, updatedAt, draft,
        state: state === 'OPEN' && !section ? 'UNKNOWN' : state };
    });
}

export function reviewFolders() {
  return getDb().select({ workspaceId: workspaces.id, path: workspaceSetups.sourcePath })
    .from(workspaceSetups).innerJoin(home, eq(home.hostDeviceId, workspaceSetups.deviceId))
    .innerJoin(workspaces, eq(workspaces.id, workspaceSetups.workspaceId))
    .where(and(eq(workspaces.status, 'active'), eq(workspaces.isGit, true))).all();
}

export function pullChats(ref: Key, workspaceIds: string[]) {
  const fields = {
    sessionId: chatSessions.id, workspaceId: chatSessions.workspaceId, label: chatSessions.label,
    status: chatSessions.status, agent: workspaces.name, type: chatSessions.type,
  };
  const visible = or(isNull(chatSessions.surfaceKind), ne(chatSessions.surfaceKind, 'result_review'));
  const linked = getDb().select({ ...fields, source: links.source, resultId: links.resultId,
    resultTitle: workResults.title }).from(links)
    .innerJoin(chatSessions, eq(links.sessionId, chatSessions.id))
    .leftJoin(workspaces, eq(workspaces.id, chatSessions.workspaceId))
    .leftJoin(workResults, eq(workResults.id, links.resultId))
    .where(and(eq(links.repo, ref.repo.toLowerCase()), eq(links.number, ref.number), visible))
    .orderBy(desc(workResults.createdAt)).all();
  const started = workspaceIds.length ? getDb().select(fields).from(executions)
    .innerJoin(chatSessions, eq(chatSessions.executionId, executions.id))
    .innerJoin(workspaces, eq(workspaces.id, executions.workspaceId))
    .where(and(inArray(executions.workspaceId, workspaceIds), eq(executions.prNumber, ref.number), visible))
    .orderBy(desc(chatSessions.lastActivityAt)).all() : [];
  const ordered = [...linked.filter(c => c.source === 'created'), ...linked.filter(c => c.source === 'handoff'),
    ...started.map(c => ({ ...c, source: 'linked' as const, resultId: null, resultTitle: null }))];
  return ordered.filter((c, i) => ordered.findIndex(other => c.sessionId === other.sessionId) === i)
    .map(c => {
      const result = linked.find(r => r.sessionId === c.sessionId && r.resultId);
      return result ? { ...c, resultId: result.resultId, resultTitle: result.resultTitle } : c;
    });
}
