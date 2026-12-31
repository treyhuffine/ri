import { invalidateWorkspaceViews } from '@/lib/query/work-view-invalidation';
import { invalidateChatRows, sessionKey } from '@/lib/query/session-keys';
import type { CreateWorkspaceInput, UpdateWorkspaceInput, WorkspaceStatus } from '@/db/types';
import { worktreeScopeFor } from '@/hooks/use-execution';
import { apiErrorBody, apiErrorStatus, apiErrorText } from '@/lib/api/client';
import { workspaceFolderScope } from '@/lib/folders/source';
import type { ChatSessionRecord, ChatSessionWithExecution } from '@/lib/api/dto/records';
import { sessionsApi, type ExecutionChatHistoryEntry, type HistoryResponse, type RailResponse } from '@/lib/api/sessions';
import { workspacesApi, type StackSuggestion } from '@/lib/api/workspaces';
import type { DirtyWorktreeBody, UncommittedFile } from '@/lib/workspaces/uncommitted-files';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AgentMentionItem } from '@/components/chat/editor/mention-menu/types';
import { resolveAgentPicture } from '@/components/agents/agent-icon';
import { useAreas } from '@/hooks/use-areas';
import { invalidateReferenceCatalogs } from '@/hooks/use-reference-folders';
import { toast } from 'sonner';
import { optimisticPatch } from '@/lib/query/optimistic-entity';
import { mapHistoryRows, type HistoryFeed } from '@/lib/query/history-feed';
import { keepStandInTitles } from '@/lib/query/stand-in-title';
import type { WorkResultDetailResponse } from '@/lib/api/results';
import { useExecutionRuntimeScope } from '@/components/home/execution-runtime-context';
import { isSessionUnread, latestActivityAt } from '@/lib/utils/session-sort';
import { trpc } from '@/lib/trpc/client';
import type { ChatTurnStatus } from '@/lib/sessions/turn-status';
import type { StartedOutcomeLike } from '@/lib/sessions/started-archive-copy';

export const WORKSPACES_KEY = ['workspaces'] as const;
const UPDATE_WORKSPACE_KEY = ['workspaces', 'update'] as const;
const workspaceFieldWrites = new WeakMap<QueryClient, Map<string, Map<string, object>>>();
const resultsAwaitingWorkspaceRefresh = new WeakSet<QueryClient>();

/** Detected setup/start command suggestions for a checkout (placeholders only). */
export function useStackDetection(cwd: string | null) {
  const { canConfigureAgents } = useExecutionRuntimeScope();
  return useQuery<StackSuggestion>({
    queryKey: ['stack-detect', cwd],
    queryFn: () => workspacesApi.detectStack(cwd!),
    enabled: canConfigureAgents && !!cwd && cwd.trim().length > 0,
    staleTime: 60_000,
  });
}

const NEEDS_REVIEW_KEY = ['sessions', 'needs-review'] as const;
export const RAIL_KEY = ['sessions', 'rail'] as const;
export const HISTORY_KEY = ['sessions', 'history'] as const;

/**
 * Chats with an archive request out, by how many. The server keeps an
 * execution active until its worktree is removed, which can take a while (a
 * big `node_modules`), so a refetch meanwhile (the view the person just
 * went to mounting, the rail's poll, a live event) would list it again right
 * after archiving took it away. The lists archiving takes it from (rail,
 * needs review, an agent's sessions) leave these out until the request
 * settles: archived, it stays gone, and refused or failed, it comes back.
 * Recent's feed keeps archived work, so there they read as archived instead.
 * One per page, like the cache it guards.
 */
const archiving = new Map<string, number>();

/** Keep `ids` out of the active lists until the returned release is called. */
function holdArchiving(ids: readonly string[]): () => void {
  for (const id of ids) archiving.set(id, (archiving.get(id) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const id of ids) {
      const left = (archiving.get(id) ?? 1) - 1;
      if (left > 0) archiving.set(id, left);
      else archiving.delete(id);
    }
  };
}

function withoutArchiving<T extends { id: string }>(sessions: T[]): T[] {
  return archiving.size ? sessions.filter((s) => !archiving.has(s.id)) : sessions;
}

type HistorySession = HistoryResponse['sessions'][number];

/** `sessions` with the chats `isArchived` picks read as archived, as Recent shows them once archived. */
function asArchived(sessions: HistorySession[], isArchived: (s: HistorySession) => boolean): HistorySession[] {
  return sessions.map((s) => (isArchived(s) ? { ...s, status: 'archived' as const } : s));
}

export function useWorkspaces(filter?: { status?: WorkspaceStatus }) {
  return useQuery({
    queryKey: [...WORKSPACES_KEY, filter],
    // The signal aborts a request a newer refetch superseded, rather than
    // leaving it queued behind the page's streams (gate B finding).
    queryFn: ({ signal }) => workspacesApi.list(filter, { signal }),
  });
}

/**
 * Active agents as `@`-picker items, in the rail's order and from the rail's
 * own list, so the picker never waits on a request of its own. Empty when
 * `enabled` is false (a chat that can't reach other agents).
 */
export function useMentionAgents(enabled = true): AgentMentionItem[] {
  const { data } = useWorkspaces({ status: 'active' });
  const { data: areas } = useAreas();
  return useMemo(
    () =>
      enabled
        ? (data ?? []).map((w) => ({
            kind: 'agent' as const,
            id: w.id,
            name: w.name,
            slug: w.slug,
            picture: resolveAgentPicture(w, areas),
            purpose: w.purpose,
          }))
        : [],
    [data, areas, enabled],
  );
}

export function useWorkspace(id: string | null) {
  return useQuery({
    queryKey: [...WORKSPACES_KEY, id],
    queryFn: () => workspacesApi.get(id!),
    enabled: !!id,
  });
}

/**
 * One row per execution in a workspace.
 *
 * `includeArchived` is a distinct cache entry rather than a filter over one
 * list, because the archived-inclusive query returns strictly more rows and
 * sharing a key would let whichever hook mounted last decide what the rail
 * sees. The rail's invalidation still hits both — they share the key prefix.
 */
export function useWorkspaceSessions(
  id: string | null,
  opts: { includeArchived?: boolean } = {},
) {
  const includeArchived = !!opts.includeArchived;
  return useQuery({
    queryKey: [...WORKSPACES_KEY, id, 'sessions', ...(includeArchived ? ['with-archived'] : [])],
    queryFn: async () => {
      const sessions = await workspacesApi.sessions(id!, { includeArchived });
      return includeArchived ? sessions : withoutArchiving(sessions);
    },
    enabled: !!id,
  });
}

/** Where the agent's new executions can run, and the default (P3.1). */
export function useRunOn(workspaceId: string | null) {
  return useQuery({
    queryKey: [...WORKSPACES_KEY, workspaceId, 'run-on'],
    queryFn: () => workspacesApi.runOn(workspaceId!),
    enabled: !!workspaceId,
    staleTime: 15_000,
  });
}

/** The agent's folders on each of the person's devices (docs/homes-spec.md §4.1). */
export function useAgentFolders(workspaceId: string | null) {
  return useQuery({
    queryKey: [...WORKSPACES_KEY, workspaceId, 'folders'],
    queryFn: ({ signal }) => workspacesApi.folders(workspaceId!, { signal }),
    enabled: !!workspaceId,
    staleTime: 10_000,
  });
}

/** Changing where an agent's folders are: the view comes back with the answer, and where it can run follows. */
export function useChangeAgentFolders(workspaceId: string) {
  const qc = useQueryClient();
  const settle = (data: Awaited<ReturnType<typeof workspacesApi.folders>>) => {
    qc.setQueryData([...WORKSPACES_KEY, workspaceId, 'folders'], data);
    void qc.invalidateQueries({ queryKey: [...WORKSPACES_KEY, workspaceId, 'run-on'] });
    void invalidateReferenceCatalogs(qc);
  };
  return {
    project: useMutation({
      mutationFn: (v: { deviceId: string; folder: string }) => workspacesApi.setProjectFolder(workspaceId, v.deviceId, v.folder),
      // The agent's record has a new folder and git state, and any list on
      // screen (or still being read) is the old folder's.
      onSuccess: (data) => {
        settle(data);
        void qc.invalidateQueries({ queryKey: WORKSPACES_KEY });
        void qc.invalidateQueries({ queryKey: workspaceFolderScope(workspaceId) });
      },
    }),
    linked: useMutation({
      mutationFn: (v: { deviceId: string; referenceFolderId: string; folder: string | null }) =>
        workspacesApi.setLinkedFolder(workspaceId, v.deviceId, v.referenceFolderId, v.folder),
      onSuccess: settle,
    }),
    add: useMutation({
      mutationFn: (v: Parameters<typeof workspacesApi.addLinkedFolder>[1]) => workspacesApi.addLinkedFolder(workspaceId, v),
      onSuccess: settle,
    }),
    addFolder: useMutation({
      mutationFn: (v: { deviceId: string; folder: string }) => workspacesApi.addFolder(workspaceId, v),
      onSuccess: settle,
    }),
    // The agent's record has a new folder and git state, like changing its folder.
    primary: useMutation({
      mutationFn: (referenceFolderId: string) => workspacesApi.makePrimary(workspaceId, referenceFolderId),
      onSuccess: (data) => {
        settle(data);
        void qc.invalidateQueries({ queryKey: WORKSPACES_KEY });
        void qc.invalidateQueries({ queryKey: workspaceFolderScope(workspaceId) });
      },
    }),
    remove: useMutation({
      mutationFn: (deviceId: string) => workspacesApi.removeFromDevice(workspaceId, deviceId),
      onSuccess: settle,
    }),
  };
}

/** Where Ri would make the folder for a new agent with this name, while none is chosen. */
export function useNewAgentFolder(name: string, enabled: boolean) {
  return useQuery({
    queryKey: [...WORKSPACES_KEY, 'new-folder', name],
    queryFn: ({ signal }) => workspacesApi.newFolder(name, { signal }),
    enabled,
    staleTime: 5_000,
    placeholderData: (previous) => previous,
  });
}

/** A folder's folders on a device, for choosing one. */
export function useDeviceFolders(deviceId: string | null, at: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['devices', deviceId, 'folders', at],
    queryFn: ({ signal }) => workspacesApi.deviceFolders(deviceId!, at, { signal }),
    enabled: enabled && !!deviceId,
    staleTime: 5_000,
    retry: false,
  });
}

/** What setting the agent up on that device would do, asked of that device when the dialog opens. */
export function useSetupPlan(workspaceId: string | null, deviceId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: [...WORKSPACES_KEY, workspaceId, 'setup-plan', deviceId],
    queryFn: ({ signal }) => workspacesApi.setupPlan(workspaceId!, deviceId!, { signal }),
    enabled: enabled && !!workspaceId && !!deviceId,
    staleTime: 0,
    retry: false,
  });
}

/** Set the agent up on a device from the app. Where it can run follows at once. */
export function useSetUpAgent(workspaceId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Parameters<typeof workspacesApi.setUp>[1]) => workspacesApi.setUp(workspaceId!, body),
    onSuccess: (outcome) => {
      if (outcome.runOn) qc.setQueryData([...WORKSPACES_KEY, workspaceId, 'run-on'], outcome.runOn);
      void qc.invalidateQueries({ queryKey: [...WORKSPACES_KEY, workspaceId] });
    },
  });
}

/** "Make this the default" for an agent's new executions (P3.1). */
export function useSetDefaultDevice(workspaceId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (deviceId: string | null) => workspacesApi.setDefaultDevice(workspaceId!, deviceId),
    onSuccess: (runOn) => qc.setQueryData([...WORKSPACES_KEY, workspaceId, 'run-on'], runOn),
  });
}

export function useNeedsReviewSessions() {
  return useQuery({
    queryKey: NEEDS_REVIEW_KEY,
    queryFn: async ({ signal }) => withoutArchiving(await sessionsApi.needsReview({ signal })),
    refetchInterval: 5_000,
  });
}

/**
 * Shortstat badge for a session's worktree.
 *
 * Takes `executionId` explicitly rather than resolving it through the
 * session cache: this runs once per rail row, and looking each one up
 * would fire a session fetch per row. Rail rows already carry the field.
 *
 * Scoped to the execution because the diff belongs to the worktree — that
 * also puts it under the same prefix `invalidateWorktree` sweeps, which is
 * what makes the badge repaint after a commit. It previously sat under a
 * `['sessions', …]` (plural) key that no invalidation ever matched.
 */
export function useDiffStats(sessionId: string | null, executionId: string | null) {
  const scope = sessionId ? worktreeScopeFor(executionId, sessionId) : null;
  return useQuery({
    queryKey: [...(scope ?? ['session', '__none__']), 'diff-stats'],
    queryFn: () => sessionsApi.diffStats(sessionId!),
    enabled: !!sessionId,
    staleTime: 5_000,
  });
}

export function useCreateWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: Partial<CreateWorkspaceInput> & { name: string; cwd?: string | null; folders?: string[] }) =>
      workspacesApi.create(input),
    onSuccess: () => invalidateWorkspaceViews(qc),
  });
}

export function useUpdateWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: UPDATE_WORKSPACE_KEY,
    meta: { carriesInput: true },
    mutationFn: ({ id, ...input }: UpdateWorkspaceInput & { id: string }) =>
      workspacesApi.update(id, input),
    onMutate: async ({ id, ...input }) => {
      const workspaceSnapshot = await optimisticPatch(qc, 'workspaces', id, input);
      const preferences = 'reviewBeforeHandoff' in input || 'reviewDefaults' in input;
      if (preferences) await qc.cancelQueries({ queryKey: ['results'] });
      const resultsSnapshot = preferences ? qc.getQueriesData({ queryKey: ['results'] }) : [];
      const token = {};
      const byWorkspace = workspaceFieldWrites.get(qc) ?? new Map<string, Map<string, object>>();
      const writes = byWorkspace.get(id) ?? new Map<string, object>();
      workspaceFieldWrites.set(qc, byWorkspace);
      byWorkspace.set(id, writes);
      for (const field of Object.keys(input)) writes.set(field, token);
      if (preferences) {
        resultsAwaitingWorkspaceRefresh.add(qc);
        qc.setQueriesData<WorkResultDetailResponse>({ queryKey: ['results'] }, (data) => {
          if (!data?.associatedWorkspace || data.associatedWorkspace.id !== id) return data;
          return { ...data, associatedWorkspace: { ...data.associatedWorkspace,
            ...('reviewBeforeHandoff' in input ? { reviewBeforeHandoff: input.reviewBeforeHandoff ?? null } : {}),
            ...('reviewDefaults' in input ? { reviewDefaults: input.reviewDefaults ?? null } : {}),
          } };
        });
      }
      return { workspaceSnapshot, resultsSnapshot, token };
    },
    onError: (error, { id, ...input }, context) => {
      // A failed save owns only the fields it wrote. Other settings editors
      // may have written unrelated fields, or chosen the same value later.
      const restore = (current: Record<string, unknown>, previous: Record<string, unknown>, patch: Record<string, unknown>) => {
        const restored = { ...current };
        for (const field of Object.keys(patch)) {
          if (workspaceFieldWrites.get(qc)?.get(id)?.get(field) === context?.token && Object.is(current[field], patch[field])) {
            restored[field] = previous[field];
          }
        }
        return restored;
      };
      for (const [key, previous] of context?.workspaceSnapshot ?? []) {
        qc.setQueryData(key, (current: unknown) => {
          if (Array.isArray(current) && Array.isArray(previous)) {
            const before = previous.find((row) => row?.id === id);
            return before ? current.map((row) => row?.id === id ? restore(row, before, input) : row) : current;
          }
          if (current && previous && (current as { id?: string }).id === id) {
            return restore(current as Record<string, unknown>, previous as Record<string, unknown>, input);
          }
          return current;
        });
      }
      for (const [key, previous] of context?.resultsSnapshot ?? []) {
        const before = (previous as WorkResultDetailResponse | undefined)?.associatedWorkspace;
        qc.setQueryData<WorkResultDetailResponse>(key, (current) => {
          if (!before || before.id !== id || current?.associatedWorkspace?.id !== id) return current;
          const patch = {
            ...('reviewBeforeHandoff' in input ? { reviewBeforeHandoff: input.reviewBeforeHandoff ?? null } : {}),
            ...('reviewDefaults' in input ? { reviewDefaults: input.reviewDefaults ?? null } : {}),
          };
          return { ...current, associatedWorkspace: restore(current.associatedWorkspace, before, patch) as typeof before };
        });
      }
      toast.error(apiErrorText(error));
    },
    // Rail rows carry a join-cached copy of workspace icon/emoji/attachments
    // (see listRailSessions), so a workspace edit has to bust both caches
    // — otherwise the rail keeps the old glyph until the next 15s poll.
    onSettled: () => {
      // Refresh only after the last overlapping save, and let the Save
      // acknowledgment finish while these background reads are pending.
      if (qc.isMutating({ mutationKey: UPDATE_WORKSPACE_KEY }) !== 1) return;
      void invalidateWorkspaceViews(qc);
      void qc.invalidateQueries({ queryKey: RAIL_KEY });
      if (resultsAwaitingWorkspaceRefresh.delete(qc)) void qc.invalidateQueries({ queryKey: ['results'] });
    },
  });
}

export function useArchiveWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => workspacesApi.archive(id),
    onSuccess: () => invalidateWorkspaceViews(qc),
  });
}

export function useReorderWorkspaces() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => workspacesApi.reorder(ids),
    onSuccess: () => invalidateWorkspaceViews(qc),
  });
}

export function useWorkspacePRs(id: string | null) {
  return useQuery({
    queryKey: [...WORKSPACES_KEY, id, 'github', 'prs'],
    queryFn: () => workspacesApi.listPRs(id!),
    enabled: !!id,
    staleTime: 30_000,
  });
}

export function useWorkspaceIssues(id: string | null) {
  return useQuery({
    queryKey: [...WORKSPACES_KEY, id, 'github', 'issues'],
    queryFn: () => workspacesApi.listIssues(id!),
    enabled: !!id,
    staleTime: 30_000,
  });
}

export function useWorkspaceBranches(id: string | null) {
  return useQuery({
    queryKey: [...WORKSPACES_KEY, id, 'branches'],
    queryFn: () => workspacesApi.listBranches(id!),
    enabled: !!id,
    staleTime: 30_000,
  });
}

/** Update just the addressed chat, even when another tab owns the rail row. */
function patchRailReadState(qc: QueryClient, id: string, patch: { lastViewedAt?: string; unreadMarkerAt: string | null }) {
  let executionId = qc.getQueryData<ChatSessionWithExecution>(sessionKey(id))?.executionId;
  qc.setQueryData<RailResponse>(RAIL_KEY, prev => prev && {
    ...prev,
    sessions: prev.sessions.map(row => {
      if (row.id !== id && !row.otherTabs?.some(tab => tab.id === id)) return row;
      executionId = row.executionId;
      if (row.id === id) return { ...row, ...patch };
      return { ...row, otherTabs: row.otherTabs?.map(tab => tab.id === id ? { ...tab, ...patch } : tab) };
    }),
    mainChats: prev.mainChats?.map(c => c.id === id ? { ...c, ...patch } : c),
    homeChat: prev.homeChat?.id === id ? { ...prev.homeChat, ...patch } : prev.homeChat,
  });
  // The tab strip keeps its own copy. Update just this execution's cache.
  if (executionId) {
    qc.setQueryData<{ sessions: ExecutionChatHistoryEntry[] }>(['execution', executionId, 'chats'], prev =>
      prev && { ...prev, sessions: prev.sessions.map(tab => tab.id === id ? { ...tab, ...patch } : tab) });
  }
  return executionId;
}

export function useMarkSessionRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => sessionsApi.markRead(id),
    // Optimistic update: flip the read state in every rail-feeding
    // cache before the server round-trip. Otherwise the user can
    // navigate away from a chat and still see the unread pip on the
    // row for the brief window between mutation send and refetch
    // settle — which feels broken because the click-out gesture
    // didn't seem to "do" anything.
    onMutate: async (id) => {
      const now = new Date().toISOString();
      const executionId = patchRailReadState(qc, id, { lastViewedAt: now, unreadMarkerAt: null });
      qc.setQueryData<ChatSessionRecord[]>(NEEDS_REVIEW_KEY, (prev) =>
        prev ? prev.filter((s) => s.id !== id) : prev,
      );
      // Every workspace's sessions cache that contains this row gets
      // the same field bump — there are many such caches (one per
      // workspace), so we match by predicate and update in place.
      qc.setQueriesData<ChatSessionRecord[]>(
        { predicate: (q) =>
          q.queryKey[0] === 'workspaces'
          && q.queryKey[2] === 'sessions' },
        (prev) => prev?.map((s) =>
          s.id === id
            ? { ...s, lastViewedAt: now, unreadMarkerAt: null }
            : s,
        ),
      );
      // Patch the open execution's own detail cache (`['session', id]`,
      // fed by useSession) so the in-view header's read affordance flips
      // instantly — that cache isn't rail-derived, so the maps above miss it.
      qc.setQueryData<ChatSessionWithExecution>(['session', id], (prev) =>
        prev ? { ...prev, lastViewedAt: now, unreadMarkerAt: null } : prev,
      );
      return executionId;
    },
    onError: (_error, _id, executionId) => {
      if (executionId) void qc.invalidateQueries({ queryKey: ['execution', executionId, 'chats'] });
    },
    onSettled: () => {
      // Invalidate after the server confirms so the cache converges
      // to the server's canonical timestamps (the optimistic `now`
      // is close but not identical to the server's).
      qc.invalidateQueries({ queryKey: NEEDS_REVIEW_KEY });
      invalidateWorkspaceViews(qc);
      qc.invalidateQueries({ queryKey: RAIL_KEY });
    },
  });
}

/**
 * Take a chat's ask off your plate without a reply, or put it back (`settled:
 * false`): it's done already, or it no longer matters. The chat isn't told.
 * `at` is the ask on screen, so one written since stays (docs/chat-status-lines.md).
 */
export function useSettleAsk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, at, settled }: { id: string; at: string; settled: boolean }) => sessionsApi.settleAsk(id, at, settled),
    onMutate: async ({ id, at, settled }) => {
      // A rail read already on its way would put the ask back for a moment.
      await qc.cancelQueries({ queryKey: RAIL_KEY });
      const patch = <T extends { id: string; turnStatus: ChatTurnStatus | null }>(tab: T): T =>
        tab.id === id && tab.turnStatus?.at === at ? { ...tab, turnStatus: { ...tab.turnStatus, needsYou: !settled } } : tab;
      qc.setQueryData<RailResponse>(RAIL_KEY, (prev) => prev && {
        ...prev,
        sessions: prev.sessions.map((row) => ({ ...patch(row), ...(row.otherTabs && { otherTabs: row.otherTabs.map(patch) }) })),
      });
    },
    onError: (error) => { toast.error("Couldn't update the chat", { description: apiErrorText(error) }); },
    onSettled: (_result, _error, { id }) => {
      void qc.invalidateQueries({ queryKey: RAIL_KEY });
      void qc.invalidateQueries({ queryKey: sessionKey(id), exact: true });
      invalidateWorkspaceViews(qc);
    },
  });
}

/**
 * Use the same read receipt as the rail for each tab and main chat.
 */
function cachedReadState(qc: QueryClient, chatId: string) {
  const rail = qc.getQueryData<RailResponse>(RAIL_KEY);
  for (const row of rail?.sessions ?? []) {
    if (row.id === chatId) return row;
    const tab = row.otherTabs?.find(t => t.id === chatId);
    if (tab) return tab;
  }
  return rail?.mainChats?.find((c) => c.id === chatId)
    ?? (rail?.homeChat?.id === chatId ? rail.homeChat : undefined)
    ?? qc.getQueryData<ChatSessionWithExecution>(['session', chatId]);
}

/** Never read: everything in the chat is new. */
const NEVER_READ = '1970-01-01T00:00:00.000Z';

/** When the chat was last read, if it's unread now. */
function unreadSince(state: Parameters<typeof isSessionUnread>[0]): string | null {
  return isSessionUnread(state) ? state.lastViewedAt ?? NEVER_READ : null;
}

/**
 * Where the transcript's New line starts: when the person last read the
 * chat, as it stood when they came in, or null when it was read by then.
 * Taken from the same state the chat's Unread mark comes from, so the line
 * shows exactly what that mark counted. Held for the visit: reading the chat
 * (typing, sending, a main chat reading as it opens) leaves the line where it
 * is, and output landing while you watch never adds one. A new chat in the
 * same view takes a fresh look.
 *
 * Taken while rendering, so a read the view sends from an effect as it
 * opens comes after it.
 */
export function useNewMessagesSince(chat: Parameters<typeof isSessionUnread>[0] & { id: string }): string | null {
  const qc = useQueryClient();
  const look = () => ({ id: chat.id, since: unreadSince(cachedReadState(qc, chat.id) ?? chat) });
  const [entry, setEntry] = useState(look);
  if (entry.id === chat.id) return entry.since;
  const next = look();
  setEntry(next);
  return next.since;
}

/**
 * Entering an unread chat leaves it unread while it's open. Leaving without
 * engaging reads it, as long as what was unread when you came is still what's
 * unread: output that landed while you were here stays unread. A tab nobody is
 * looking at reads nothing, whatever unmounts it.
 */
export function useReadOnLeave(chatId: string) {
  const qc = useQueryClient();
  const { mutate } = useMarkSessionRead();
  useEffect(() => {
    if (!chatId) return;
    const entry = cachedReadState(qc, chatId);
    const unreadAtEntry = entry && isSessionUnread(entry) ? latestActivityAt(entry) : null;
    return () => {
      if (!unreadAtEntry || document.visibilityState === 'hidden') return;
      const now = cachedReadState(qc, chatId);
      if (now && isSessionUnread(now) && latestActivityAt(now) === unreadAtEntry) mutate(chatId);
    };
  }, [chatId, qc, mutate]);
}

/**
 * Reads the chat when a person engages with it, not when the composer merely
 * takes focus: it focuses itself on arrival and whenever you come back to the
 * window. Fires on every keystroke, so it sends only while the chat is unread.
 */
export function useReadOnEngage(chatId: string | null | undefined) {
  const qc = useQueryClient();
  const { mutate } = useMarkSessionRead();
  return useCallback(() => {
    if (!chatId) return;
    const state = cachedReadState(qc, chatId);
    if (state && isSessionUnread(state)) mutate(chatId);
  }, [chatId, qc, mutate]);
}

export function useMarkSessionUnread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => sessionsApi.markUnread(id),
    // Mirror: flip back to unread locally so the kebab → Mark unread
    // affordance feels instant.
    onMutate: async (id) => {
      const now = new Date().toISOString();
      const executionId = patchRailReadState(qc, id, { unreadMarkerAt: now });
      qc.setQueriesData<ChatSessionRecord[]>(
        { predicate: (q) =>
          q.queryKey[0] === 'workspaces'
          && q.queryKey[2] === 'sessions' },
        (prev) => prev?.map((s) =>
          s.id === id ? { ...s, unreadMarkerAt: now } : s,
        ),
      );
      // Mirror the open execution's detail cache so an in-view "Mark unread"
      // flips the header affordance without waiting on a refetch.
      qc.setQueryData<ChatSessionWithExecution>(['session', id], (prev) =>
        prev ? { ...prev, unreadMarkerAt: now } : prev,
      );
      return executionId;
    },
    onError: (_error, _id, executionId) => {
      if (executionId) void qc.invalidateQueries({ queryKey: ['execution', executionId, 'chats'] });
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: NEEDS_REVIEW_KEY });
      invalidateWorkspaceViews(qc);
      qc.invalidateQueries({ queryKey: RAIL_KEY });
    },
  });
}

/**
 * Patch a session's `execution.pinnedAt` in every rail-feeding cache so a
 * pin/unpin lands instantly, before the server round-trip. Pinning stamps
 * the current time (which also floats the row to the top of the Pinned
 * group, ordered by pinnedAt desc); unpinning clears it. The pin lives on
 * the nested `execution` record — the same object the Pinned group and the
 * row's pin marker both read — so we spread a fresh execution rather than
 * mutating in place.
 */
function patchSessionPinnedInCaches(
  qc: ReturnType<typeof useQueryClient>,
  id: string,
  pinnedAt: string | null,
) {
  const bump = <T extends ChatSessionWithExecution>(s: T): T =>
    s.id === id && s.execution
      ? { ...s, execution: { ...s.execution, pinnedAt } }
      : s;

  qc.setQueryData<RailResponse>(RAIL_KEY, (prev) =>
    prev ? { ...prev, sessions: prev.sessions.map(bump) } : prev,
  );
  qc.setQueriesData<HistoryFeed<HistoryResponse>>({ queryKey: HISTORY_KEY }, (prev) =>
    prev && mapHistoryRows(prev, (rows: HistorySession[]) => rows.map(bump)),
  );
  qc.setQueriesData<ChatSessionWithExecution[]>(
    { predicate: (q) => q.queryKey[0] === 'workspaces' && q.queryKey[2] === 'sessions' },
    (prev) => prev?.map(bump),
  );
  qc.setQueryData<ChatSessionWithExecution>(['session', id], (prev) =>
    prev && prev.execution ? { ...prev, execution: { ...prev.execution, pinnedAt } } : prev,
  );
}

/**
 * Pin an execution to the rail's "Pinned" group (transient working-set
 * marker, not a priority). Optimistic so the row jumps into the group on
 * click; `onSettled` reconciles with the server's canonical timestamp.
 */
export function usePinSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => sessionsApi.pin(id),
    onMutate: (id) => patchSessionPinnedInCaches(qc, id, new Date().toISOString()),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: RAIL_KEY });
      qc.invalidateQueries({ queryKey: HISTORY_KEY });
      invalidateWorkspaceViews(qc);
    },
  });
}

/** Unpin an execution (clears `execution.pinnedAt`). Inverse of usePinSession. */
export function useUnpinSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => sessionsApi.unpin(id),
    onMutate: (id) => patchSessionPinnedInCaches(qc, id, null),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: RAIL_KEY });
      qc.invalidateQueries({ queryKey: HISTORY_KEY });
      invalidateWorkspaceViews(qc);
    },
  });
}

/**
 * Rail data: all active sessions joined with workspace metadata, plus
 * snapshots of pending-input and running session IDs. The global SSE
 * stream (`useGlobalSessionStream`) invalidates this query on
 * `session_updated` frames, so client-side polling is just a safety net.
 */
export function useRailSessions() {
  return useQuery({
    queryKey: RAIL_KEY,
    queryFn: async ({ signal, client }) => {
      const rail = await sessionsApi.rail({ signal });
      return { ...rail, sessions: keepStandInTitles(client, withoutArchiving(rail.sessions)) };
    },
    refetchInterval: 15_000,
  });
}

/** A rail row as the cache has it now, for a handler that needs it once without re-rendering on every rail update. */
export function cachedRailSession(qc: QueryClient, id: string, executionId?: string | null) {
  return qc.getQueryData<RailResponse>(RAIL_KEY)?.sessions.find((s) => s.id === id || (!!executionId && s.executionId === executionId));
}

/**
 * Every execution chat, archived included, newest first, a page at a time:
 * the rail's Recent and chat search's recent list. Refetches once a minute as
 * a safety net; SSE-driven invalidation of the rail and per-session status
 * updates handles the fresh-data needs.
 *
 * `data` is the chats loaded so far. `fetchNextPage` adds the 200 before
 * them, and `hasNextPage` says whether there are any. A refetch reads every
 * loaded page again, in order, so a chat that moved can't fall between two.
 *
 * `workspaceIds` narrows the feed to those agents on the server. It's its own
 * entry under `HISTORY_KEY`, so every history invalidation and patch reaches it.
 */
export function useHistorySessions({ enabled = true, workspaceIds = [] }: { enabled?: boolean; workspaceIds?: readonly string[] } = {}) {
  const scope = [...workspaceIds].sort();
  return useInfiniteQuery({
    queryKey: [...HISTORY_KEY, ...scope],
    queryFn: async ({ client, pageParam }) => {
      const page = await sessionsApi.history({ workspaceIds: scope, before: pageParam });
      const sessions = keepStandInTitles(client, page.sessions);
      return { ...page, sessions: archiving.size ? asArchived(sessions, (s) => archiving.has(s.id)) : sessions };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    select: historyRows,
    enabled,
    refetchInterval: 60_000,
  });
}

// One function for every render, so the list is only rebuilt when the feed changes.
const historyRows = (feed: HistoryFeed<HistoryResponse>): HistorySession[] => feed.pages.flatMap((page) => page.sessions);

/** Snapshot of a cache entry we mutated optimistically, for rollback. */
type CacheSnapshot = [QueryKey, unknown];

/**
 * Drop a session id from every rail-facing cache (workspace trees,
 * needs-review, the rail GET) and return the prior values so a failed
 * mutation can restore them. History keeps it: archived executions still
 * belong there, so it reads as archived, with its execution's other chats,
 * which archiving takes too.
 */
function dropSessionFromCaches(
  qc: ReturnType<typeof useQueryClient>,
  id: string,
): CacheSnapshot[] {
  const snapshots: CacheSnapshot[] = [];
  const rail = qc.getQueryData<RailResponse>(RAIL_KEY);

  for (const [key, data] of qc.getQueriesData<HistoryFeed<HistoryResponse>>({ queryKey: HISTORY_KEY })) {
    if (!data) continue;
    const executionId = rail?.sessions.find((s) => s.id === id)?.executionId
      ?? historyRows(data).find((s) => s.id === id)?.executionId;
    snapshots.push([key, data]);
    qc.setQueryData<HistoryFeed<HistoryResponse>>(key, mapHistoryRows(data, (rows: HistorySession[]) =>
      asArchived(rows, (s) => s.id === id || (!!executionId && s.executionId === executionId))));
  }

  // Per-workspace session lists live at ['workspaces', <id>, 'sessions'].
  for (const [key, data] of qc.getQueriesData<ChatSessionWithExecution[]>({
    queryKey: WORKSPACES_KEY,
  })) {
    if (key.length === 3 && key[2] === 'sessions' && Array.isArray(data)) {
      snapshots.push([key, data]);
      qc.setQueryData(
        key,
        data.filter((s) => s.id !== id),
      );
    }
  }

  const needsReview = qc.getQueryData<ChatSessionWithExecution[]>(NEEDS_REVIEW_KEY);
  if (needsReview) {
    snapshots.push([NEEDS_REVIEW_KEY, needsReview]);
    qc.setQueryData(
      NEEDS_REVIEW_KEY,
      needsReview.filter((s) => s.id !== id),
    );
  }

  if (rail) {
    snapshots.push([RAIL_KEY, rail]);
    qc.setQueryData<RailResponse>(RAIL_KEY, {
      ...rail,
      sessions: rail.sessions.filter((s) => s.id !== id),
    });
  }

  return snapshots;
}

/** Archives in flight, by chat id in their variables: every place a chat shows can say it's archiving. */
export const ARCHIVE_SESSION_MUTATION_KEY = ['session', 'archive'] as const;

/**
 * Archive a single execution. The row vanishes from the rail immediately
 * (optimistic remove across all session caches) and stays gone while the
 * request runs ({@link holdArchiving}); a failed request rolls the
 * snapshots back so the row reappears exactly where it was. The
 * dirty-worktree 409 is an expected "failure" here — the caller catches
 * it, the optimistic remove rolls back, and the row is gone again if
 * the person archives anyway after seeing the files.
 */
export function useArchiveSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ARCHIVE_SESSION_MUTATION_KEY,
    mutationFn: ({ id, force }: { id: string; force?: boolean }) =>
      sessionsApi.archive(id, { force }),
    onMutate: async ({ id }) => {
      // First, so a refetch already on its way can't list it again either.
      const release = holdArchiving([id]);
      // Halt in-flight refetches so they can't clobber the optimistic
      // edit with stale (pre-archive) data mid-request.
      await Promise.all([
        qc.cancelQueries({ queryKey: WORKSPACES_KEY }),
        qc.cancelQueries({ queryKey: NEEDS_REVIEW_KEY }),
        qc.cancelQueries({ queryKey: RAIL_KEY }),
        qc.cancelQueries({ queryKey: HISTORY_KEY }),
      ]);
      return { snapshots: dropSessionFromCaches(qc, id), release };
    },
    onError: (_err, _vars, context) => {
      for (const [key, data] of context?.snapshots ?? []) {
        qc.setQueryData(key, data);
      }
    },
    // Archived, as the server said: every card showing this chat says so at
    // once, before the refetch below confirms the rest of its row.
    onSuccess: (_row, { id }) => {
      qc.setQueryData<ChatSessionWithExecution>(sessionKey(id), (row) => row && { ...row, status: 'archived' });
    },
    onSettled: (_data, _err, { id }, context) => {
      context?.release();
      // Reconcile with the server on both success and (post-rollback)
      // failure so the caches match the truth.
      invalidateWorkspaceViews(qc);
      qc.invalidateQueries({ queryKey: NEEDS_REVIEW_KEY });
      qc.invalidateQueries({ queryKey: RAIL_KEY });
      qc.invalidateQueries({ queryKey: HISTORY_KEY });
      // A starter's Started chats list shows this one, or the ones it took.
      qc.invalidateQueries({ queryKey: trpc.startedChats.list.pathKey() });
      // What the chat itself says, wherever its state shows (a returned
      // result's card). The chat on screen was left on the click.
      invalidateChatRows(qc, id, qc.getQueryData<ChatSessionWithExecution>(sessionKey(id))?.executionId);
    },
  });
}

/**
 * The archive route's 409 for a worktree with work that isn't committed,
 * or null for any other error. Carries the files that would be lost.
 */
export function dirtyWorktreeOf(err: unknown): DirtyWorktreeBody | null {
  if (!(apiErrorStatus(err) !== undefined) || apiErrorStatus(err) !== 409) return null;
  const body = apiErrorBody(err) as Partial<DirtyWorktreeBody> | null;
  if (body?.code !== 'dirty_worktree') return null;
  return {
    error: 'DirtyWorktreeError',
    code: 'dirty_worktree',
    message: typeof body.message === 'string' ? body.message : '',
    label: typeof body.label === 'string' ? body.label : null,
    files: Array.isArray(body.files) ? body.files : null,
    omitted: typeof body.omitted === 'number' ? body.omitted : 0,
  };
}

/** An execution the archive refused, with what archiving it anyway would delete. */
export interface DirtyArchive {
  id: string;
  label: string | null;
  /** Null when its device couldn't list them. */
  files: UncommittedFile[] | null;
  /** Files past the listed cap, counted but not named. */
  omitted: number;
}

/**
 * Outcome of a bulk archive pass, partitioned so the caller can decide
 * what to do next:
 *   - `succeeded` — cleanly archived.
 *   - `dirty` — refused with 409 `dirty_worktree`; archivable only by a
 *     second force pass (which deletes the files listed), so it's surfaced
 *     for an explicit decision rather than forced silently.
 *   - `failed` — any other error, with a message for the user.
 */
export interface BulkArchiveResult {
  succeeded: string[];
  dirty: DirtyArchive[];
  failed: { id: string; message: string }[];
  /** The finished chats they started, archived with them, and the ones that stayed (docs/started-chats.md). */
  started: StartedOutcomeLike;
}

/**
 * Archive many executions in one pass. Runs the per-session archive
 * calls concurrently (`allSettled` so one failure never aborts the
 * batch) and buckets the results. Dirty-worktree conflicts are NOT
 * forced here — the caller re-invokes with `force: true` on just the
 * `dirty` ids after confirming the data loss.
 *
 * Optimistic like `useArchiveSession`: the rows vanish at once and stay gone
 * while the requests run. Settling refetches, which brings back the ones
 * that were refused or failed. Mirrors its cache invalidation so both the
 * single and bulk paths refresh the same surfaces.
 */
export function useBulkArchiveSessions() {
  const qc = useQueryClient();
  return useMutation<BulkArchiveResult, Error, { ids: string[]; force?: boolean }, { release: () => void }>({
    mutationFn: async ({ ids, force }) => {
      const settled = await Promise.allSettled(
        ids.map((id) => sessionsApi.archive(id, { force, alsoArchiving: ids.filter((other) => other !== id) })),
      );
      const result: BulkArchiveResult = { succeeded: [], dirty: [], failed: [], started: { archived: [], kept: [] } };
      const picked = new Set(ids);
      settled.forEach((outcome, i) => {
        const id = ids[i]!;
        if (outcome.status === 'fulfilled') {
          result.succeeded.push(id);
          // A chat ticked itself is counted as ticked, not as one its starter took.
          const started = outcome.value.startedChats;
          if (started) {
            result.started = {
              archived: [...result.started.archived, ...started.archived.filter((c) => !picked.has(c.id))],
              kept: [...result.started.kept, ...started.kept.filter((c) => !picked.has(c.id))],
            };
          }
          return;
        }
        const err = outcome.reason;
        const dirty = dirtyWorktreeOf(err);
        if (dirty) {
          result.dirty.push({ id, label: dirty.label, files: dirty.files, omitted: dirty.omitted });
        } else {
          result.failed.push({
            id,
            message: err instanceof Error ? apiErrorText(err) : String(err),
          });
        }
      });
      return result;
    },
    onMutate: async ({ ids }) => {
      const release = holdArchiving(ids);
      await Promise.all([
        qc.cancelQueries({ queryKey: WORKSPACES_KEY }),
        qc.cancelQueries({ queryKey: NEEDS_REVIEW_KEY }),
        qc.cancelQueries({ queryKey: RAIL_KEY }),
        qc.cancelQueries({ queryKey: HISTORY_KEY }),
      ]);
      for (const id of ids) dropSessionFromCaches(qc, id);
      return { release };
    },
    onSettled: (_data, _err, { ids }, context) => {
      context?.release();
      invalidateWorkspaceViews(qc);
      qc.invalidateQueries({ queryKey: NEEDS_REVIEW_KEY });
      qc.invalidateQueries({ queryKey: RAIL_KEY });
      qc.invalidateQueries({ queryKey: HISTORY_KEY });
      qc.invalidateQueries({ queryKey: trpc.startedChats.list.pathKey() });
      for (const id of ids) invalidateChatRows(qc, id, qc.getQueryData<ChatSessionWithExecution>(sessionKey(id))?.executionId);
    },
  });
}
