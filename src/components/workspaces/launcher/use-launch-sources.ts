'use client';

import {
	useWorkspaceBranches,
	useWorkspaceIssues,
	useWorkspacePRs,
	useWorkspaceSessions,
} from '@/hooks/use-workspaces';
import { sessionsApi } from '@/lib/api/sessions';
import type { LaunchSourceItem, LaunchSourceKind } from '@/lib/executions/launch-draft';
import { stripHighlight } from '@/lib/search/highlight';
import { trpc, trpcClient } from '@/lib/trpc/client';
import { rpcOptions, rpcQuery } from '@/lib/trpc/request-options';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { integrationProviderScopes, integrationTaskGroups } from './launch-integration-sources';
import { BASE_FETCH_LIMIT } from './launch-paging';
import { chatTitle } from '@/lib/sessions/chat-title';

/** Shared with the settings Imports panel so the two never double-scan. */
const DISCOVERY_KEY = ['imports', 'external-agents'] as const;

/**
 * The two or three ambient chips on the launcher's "Start from" row.
 *
 * Deliberately NOT `useLaunchSources` with an empty query: that hook pulls
 * in provider discovery, which walks every agent's history directory and can
 * take tens of seconds. Modal-open must stay instant, so the resting state
 * only reads caches that are already warm (open PRs) plus one small task
 * query. The expensive scan waits until the user actually opens browse.
 */
export function useLaunchSuggestions({
  workspaceId,
  isGit,
  enabled,
}: {
  workspaceId: string | null;
  isGit: boolean;
  enabled: boolean;
}): LaunchSourceItem[] {
  const prs = useWorkspacePRs(enabled && isGit ? workspaceId : null);
  const tasks = useQuery({
    ...trpc.tasks.list.queryOptions({ status: 'active', workspaceId: workspaceId ?? undefined, limit: 2 }),
    enabled,
    staleTime: 30_000,
  });

  return useMemo(() => {
    const items: LaunchSourceItem[] = [];
    for (const p of (prs.data ?? []).slice(0, 2)) {
      items.push({
        kind: 'pr',
        key: String(p.number),
        number: p.number,
        title: p.title,
        ref: p.headRefName,
      });
    }
    for (const t of tasks.data ?? []) {
      items.push({
        kind: 'task',
        key: t.id,
        title: t.title,
        body: t.bodyExcerpt ?? t.description ?? null,
      });
    }
    return items.slice(0, 3);
  }, [prs.data, tasks.data]);
}

export interface LaunchSourceGroup {
  /** Unique per group. Distinct from `kind` because every connected integration
   *  gets its OWN group (`integration:todoist`) rather than sharing one. */
  id: string;
  kind: LaunchSourceKind;
  label: string;
  /** Set on integration groups — drives the per-provider scope filter + logo. */
  toolkitId?: string;
  items: LaunchSourceItem[];
  isLoading: boolean;
  /**
   * A refetch is in flight while previous rows are still on screen — which is
   * exactly what "show more" looks like for a server-backed source. Distinct
   * from `isLoading`, which is only true when there's nothing to render yet.
   */
  isFetching: boolean;
  /**
   * The source capped the list, so `items.length` is a floor on what exists
   * rather than the total. Only server-backed groups set this; PRs, issues,
   * branches and transcripts arrive as whole lists and are counted exactly.
   *
   * Detected with the `+ 1` sentinel in `fetchLimit` — a source that returns
   * everything we asked for has more we didn't ask for.
   */
  truncated?: boolean;
  /** Non-fatal: `gh` missing, repo has no remote, provider dirs absent. */
  error: string | null;
  /** Rendered instead of the rows when the group resolves to nothing. */
  emptyHint?: string;
  /**
   * Survive the empty-group filter so `emptyHint` can actually be seen.
   * Without this a group that resolved to "nothing, and here's why" is
   * indistinguishable from a group that was never asked — the exact failure
   * that made a fully-imported workspace look broken.
   */
  keepWhenEmpty?: boolean;
}

export interface LaunchSourcesResult {
  groups: LaunchSourceGroup[];
  /** Connected task providers, for the Tasks scope row. Stable across queries. */
  integrationSources: { toolkitId: string; providerLabel: string }[];
  /** Every task provider we support, for the "connect more" CTA. */
  supportedSources: { toolkitId: string; providerLabel: string }[];
}

function matches(query: string, ...fields: (string | number | null | undefined)[]): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return fields.some((f) => f != null && String(f).toLowerCase().includes(q));
}

function errorMessage(err: unknown): string | null {
  if (!err) return null;
  return err instanceof Error ? err.message : String(err);
}

/**
 * Every launch source, normalized into one shape and filtered by one query.
 *
 * Two fetch strategies live side by side on purpose:
 *
 *   - **List-then-filter** (PRs, issues, branches): already-cached whole
 *     lists behind the existing hooks, filtered client-side. Typing costs
 *     nothing and results are instant.
 *   - **Query-the-server** (tasks, chats): unbounded corpora, so the query
 *     goes down the wire. Chat search is FTS-backed and needs a term, so
 *     that group simply doesn't exist until the user types.
 *
 * The external-agent group reuses the settings panel's discovery cache key
 * verbatim. That scan is slow (it walks every provider's history directory),
 * so it is `enabled`-gated to when the browse panel is actually open, and
 * whichever surface asks first warms it for the other.
 *
 * Nothing is sliced here. Every group returns everything it has and the panel
 * decides what fits (see `launch-paging.ts`) — source-level slicing is what
 * made "+N more" always read zero and left the tail of every list unreachable.
 * The server-backed sources instead grow their *fetch limit* as the user pages,
 * so a resting panel still costs one small query per source.
 */
export function useLaunchSources({
  workspaceId,
  workspaceCwd,
  query,
  enabled,
  isGit,
  includeArchivedChats = false,
  limits,
}: {
  workspaceId: string | null;
  workspaceCwd: string | null;
  query: string;
  /** False while the browse panel is collapsed — keeps the scans from firing. */
  enabled: boolean;
  isGit: boolean;
  /**
   * Widen the no-query chat list to finished work. Only affects browsing:
   * search already spans both states, because someone typing the name of an
   * old chat wants to find it, not to be told to flip a switch first.
   */
  includeArchivedChats?: boolean;
  /**
   * How many rows to ask each server-backed source for. Grows one page at a
   * time as the user reveals more; see `fetchLimit`. Refetching at a bigger
   * limit rather than stitching offset pages keeps a growing list consistent
   * with itself — an offset page fetched after a task was completed would
   * skip a row.
   */
  limits?: { task?: number; chat?: number; integration?: number };
}): LaunchSourcesResult {
  const trimmed = query.trim();
  const gitEnabled = enabled && isGit;
  const taskLimit = limits?.task ?? BASE_FETCH_LIMIT;
  const chatLimit = limits?.chat ?? BASE_FETCH_LIMIT;
  const integrationLimit = limits?.integration ?? BASE_FETCH_LIMIT;
  const prs = useWorkspacePRs(gitEnabled ? workspaceId : null);
  const issues = useWorkspaceIssues(gitEnabled ? workspaceId : null);
  const branches = useWorkspaceBranches(gitEnabled ? workspaceId : null);

  const tasks = useQuery({
    ...trpc.tasks.list.queryOptions({
      status: 'active',
      q: trimmed || undefined,
      limit: taskLimit,
      // Explicit: the user's drag order is the ordering here.
      orderBy: 'sortKey',
    }),
    enabled,
    staleTime: 15_000,
    // The limit is part of the key, so revealing another page is a cache miss.
    // Without this the list blanks and the panel jumps every time it grows —
    // and every keystroke, since the query is in the key too.
    placeholderData: keepPreviousData,
  });

  const chats = useQuery({
    queryKey: ['launcher', 'chats', workspaceId, trimmed, chatLimit],
    queryFn: () =>
      sessionsApi.search(trimmed, { workspaceId: workspaceId ?? undefined, limit: chatLimit }),
    // FTS needs a term. Below two characters the index returns noise.
    enabled: enabled && trimmed.length >= 2,
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  });

  // With no search term there is nothing to full-text match, but "the chat I
  // was just in" is the most likely thing you want. This is the workspace's
  // executions by recency — the same list the rail renders, so it's already
  // cached — and it keeps the Chats group from looking broken until you guess
  // a keyword. Only user and agent messages are indexed for FTS, so search
  // reaches far less than this list implies.
  const recentChats = useWorkspaceSessions(enabled ? workspaceId : null, {
    includeArchived: includeArchivedChats,
  });

  const discovery = useQuery({
    queryKey: DISCOVERY_KEY,
    queryFn: () => trpcClient.imports.agentsGet.query({}, rpcOptions({ timeoutMs: 120_000 })),
    enabled,
    // The scan walks every provider's history directory — ~4s in production,
    // but 50s+ against a loaded dev server. A 30s stale window meant refetching
    // an expensive scan almost every time the panel opened, and racing the
    // client timeout. Five minutes is well inside "the transcripts on disk
    // haven't meaningfully changed".
    staleTime: 5 * 60_000,
    retry: 1,
  });

  // Live reads from connected task providers. Hits the network per query, so
  // it's debounced by the same trimmed-query key the other server-side sources
  // use. Returns an empty payload (not an error) when nothing is connected.
  const integrationTasks = useQuery({
    queryKey: ['launcher', 'integration-tasks', trimmed, integrationLimit],
    queryFn: () =>
      trpcClient.integrations.tasksGet.query({query: rpcQuery({ ...(trimmed ? { q: trimmed } : {}), limit: String(integrationLimit) })}, rpcOptions({ timeoutMs: 20_000 })),
    enabled,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

  return useMemo(() => {
    const groups: LaunchSourceGroup[] = [];

    if (isGit) {
      groups.push({
        id: 'pr',
        kind: 'pr',
        label: 'Pull requests',
        isLoading: prs.isLoading,
        isFetching: prs.isFetching,
        error: errorMessage(prs.error),
        emptyHint: 'Needs gh installed and authenticated.',
        items: (prs.data ?? [])
          .filter((p) => matches(trimmed, p.title, p.number, p.headRefName, p.author.login))
          .map((p) => ({
            kind: 'pr' as const,
            key: String(p.number),
            number: p.number,
            title: p.title,
            subtitle: `${p.headRefName} → ${p.baseRefName} · @${p.author.login}${p.isDraft ? ' · draft' : ''}`,
            ref: p.headRefName,
          })),
      });

      groups.push({
        id: 'issue',
        kind: 'issue',
        label: 'Issues',
        isLoading: issues.isLoading,
        isFetching: issues.isFetching,
        error: errorMessage(issues.error),
        emptyHint: 'Needs gh installed and authenticated.',
        items: (issues.data ?? [])
          .filter((i) => matches(trimmed, i.title, i.number, i.author.login))
          .map((i) => ({
            kind: 'issue' as const,
            key: String(i.number),
            number: i.number,
            title: i.title,
            subtitle: `@${i.author.login}${i.labels.length ? ` · ${i.labels.slice(0, 2).map((l) => l.name).join(', ')}` : ''}`,
          })),
      });

      groups.push({
        id: 'branch',
        kind: 'branch',
        label: 'Branches',
        isLoading: branches.isLoading,
        isFetching: branches.isFetching,
        error: errorMessage(branches.error),
        // Ordered most-recently-committed first by the server, so the first
        // page of a 400-branch repo is the handful anyone is actually looking
        // for rather than whatever sorts alphabetically first.
        items: (branches.data ?? [])
          .filter((b) => matches(trimmed, b))
          .map((b) => ({
            kind: 'branch' as const,
            key: b,
            title: b,
            ref: b,
          })),
      });
    }

    groups.push({
      id: 'task',
      kind: 'task',
      label: 'Your tasks',
      isLoading: tasks.isLoading,
      isFetching: tasks.isFetching,
      truncated: (tasks.data?.length ?? 0) >= taskLimit,
      error: errorMessage(tasks.error),
      // NOT re-ranked. `sortKey` is a fractional index the user sets by
      // dragging tasks into priority buckets, so it is an *explicit* statement
      // of what matters — which beats the due-date heuristic the integrations
      // get ranked by. Those providers give us no comparable signal, so they
      // get inferred urgency; here we'd be overriding the user with a guess.
      // The due badge still renders, so an overdue item is visible without
      // being silently promoted past something deliberately placed above it.
      items: (tasks.data ?? []).map((t) => ({
        kind: 'task' as const,
        key: t.id,
        title: t.title,
        subtitle: t.effort ? `${t.effort} effort` : null,
        body: t.bodyExcerpt ?? t.description ?? null,
        due: t.hardDeadline ?? null,
      })),
    });

    groups.push(...integrationTaskGroups(integrationTasks.data, {
      isLoading: integrationTasks.isLoading,
      isFetching: integrationTasks.isFetching,
      error: errorMessage(integrationTasks.error),
    }));

    {
      const searching = trimmed.length >= 2;
      const chatItems: LaunchSourceItem[] = searching
        ? (chats.data ?? []).map((c) => ({
            kind: 'chat' as const,
            key: c.id,
            sessionId: c.id,
            archived: c.status === 'archived',
            title: chatTitle(c, { own: true, untitled: 'Untitled chat' }).text,
            // A title match has no passage unless its messages match too.
            subtitle: c.snippet === null ? c.branchName ?? null : stripHighlight(c.snippet),
          }))
        : (recentChats.data ?? []).map((c) => ({
            kind: 'chat' as const,
            key: c.id,
            sessionId: c.id,
            archived: c.status === 'archived',
            title: chatTitle(c, { untitled: 'Untitled chat' }).text,
            subtitle: c.branchName ?? null,
          }));
      groups.push({
        id: 'chat',
        kind: 'chat',
        label: searching ? 'Chats' : includeArchivedChats ? 'Recent chats, including archived' : 'Recent chats',
        isLoading: searching ? chats.isLoading : recentChats.isLoading,
        isFetching: searching ? chats.isFetching : recentChats.isFetching,
        // Only search is capped. The recent list is the workspace's whole
        // session list, already cached for the rail.
        truncated: searching && (chats.data?.length ?? 0) >= chatLimit,
        error: errorMessage(searching ? chats.error : recentChats.error),
        keepWhenEmpty: true,
        emptyHint: searching
          ? 'No chat matched. Search covers chat titles and what you and the agent said, not tool output.'
          : includeArchivedChats
            ? 'No chats in this agent, archived or otherwise.'
            : 'No active chats. Turn on Show archived to include finished work.',
        items: chatItems,
      });
    }

    // Provider sessions that ran in THIS checkout and aren't in Ri yet.
    // Scoped by cwd because "resume the Claude session I just ran in this
    // repo" is the case worth surfacing here; the cross-machine bulk
    // migration stays in Settings → Imports where it belongs.
    const externalItems: LaunchSourceItem[] = [];
    if (workspaceCwd) {
      for (const project of discovery.data?.projects ?? []) {
        // KNOWN GAP (deliberate, 2026-07-29): exact-path match only, so this
        // offers transcripts recorded at the repo root and nothing else.
        // Sessions an agent ran inside a *worktree* — this app's own
        // `.work/worktrees/<slug>/…`, or a third-party tool's like Conductor's
        // `conductor/workspaces/<repo>/<name>` — are never listed here even
        // though discovery returns them.
        //
        // Not fixed because the obvious approaches don't survive contact:
        // worktree directories are deleted when their execution is archived,
        // so git can't resolve them after the fact; and `prRepository` (the one
        // durable repo id in a Claude transcript) appears in ~4% of files.
        // The workable shape is "rank, don't filter" — surface everything with
        // paths we can attribute first, rest below with their path shown —
        // which also needs `ensureImportWorkspace` widened, since it uses this
        // same equality to decide where an import lands and would otherwise
        // mint a new workspace named after the worktree.
        if (project.cwd !== workspaceCwd) continue;
        for (const session of project.sessions) {
          if (session.imported) continue;
          if (!matches(trimmed, session.label, session.branchName)) continue;
          externalItems.push({
            kind: 'external',
            key: session.key,
            externalKey: session.key,
            externalSource: session.source,
            title: session.label,
            subtitle: `${session.source} · not yet imported`,
          });
        }
      }
    }
    // Always pushed. An empty result has three very different meanings —
    // still scanning, the scan failed, or everything here is already imported
    // — and collapsing them into "the group isn't there" is what makes a slow
    // or failed scan read as "you have nothing to import".
    {
      const scanned = !discovery.isLoading && !discovery.error;
      const sawAnyForWorkspace = (discovery.data?.projects ?? []).some(
        (p) => p.cwd === workspaceCwd && p.sessions.length > 0,
      );
      groups.push({
        id: 'external',
        kind: 'external',
        label: 'Not in Ri yet',
        isLoading: discovery.isLoading,
        isFetching: discovery.isFetching,
        error: errorMessage(discovery.error),
        keepWhenEmpty: true,
        emptyHint: !scanned
          ? undefined
          : sawAnyForWorkspace
            // Says where they went, not just that they went somewhere. "All
            // imported" was true and still left the reader stuck, because
            // imports used to land archived and archived work is absent from
            // every list in this panel. They land active now, so the answer to
            // "then where are they" is one tab over.
            ? 'Every transcript for this folder is already imported. Find them under Chats.'
            : 'No agent transcripts recorded for this folder yet.',
        // NOT sliced here — nor is any other group. The panel's row budget
        // caps what's rendered and emits a reachable affordance for the rest;
        // slicing at the source hid 42 of 47 available transcripts with no
        // indication they existed, which reads as "there's nothing here" — the
        // exact failure this group exists to avoid.
        items: externalItems,
      });
    }

    // Sort into the same order the tabs are in. Groups are pushed in whatever
    // sequence is convenient (git first, because those queries are declared
    // first), which left Branches on top of the All list while the tab bar
    // said Tasks came first — two different answers to "what matters most".
    const order: LaunchSourceKind[] = [
      'task',
      'integration',
      'pr',
      'issue',
      'branch',
      'note',
      'chat',
      'external',
    ];
    const rank = (k: LaunchSourceKind) => {
      const i = order.indexOf(k);
      return i === -1 ? order.length : i;
    };

    return {
      groups: groups
        .filter((g) => g.isLoading || g.error || g.items.length > 0 || g.keepWhenEmpty)
        // Stable, so integrations keep their discovered order within their rank.
        .sort((a, b) => rank(a.kind) - rank(b.kind)),
      integrationSources: integrationProviderScopes(integrationTasks.data),
      supportedSources: integrationTasks.data?.supported ?? [],
    };
  }, [
    isGit,
    trimmed,
    workspaceCwd,
    includeArchivedChats,
    taskLimit, chatLimit,
    prs.data, prs.isLoading, prs.isFetching, prs.error,
    issues.data, issues.isLoading, issues.isFetching, issues.error,
    branches.data, branches.isLoading, branches.isFetching, branches.error,
    tasks.data, tasks.isLoading, tasks.isFetching, tasks.error,
    chats.data, chats.isLoading, chats.isFetching, chats.error,
    recentChats.data, recentChats.isLoading, recentChats.isFetching, recentChats.error,
    discovery.data, discovery.isLoading, discovery.isFetching, discovery.error,
    integrationTasks.data, integrationTasks.isLoading, integrationTasks.isFetching, integrationTasks.error,
  ]);
}
