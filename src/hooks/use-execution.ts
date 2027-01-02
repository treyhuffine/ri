import { useAnswerPlace } from '@/contexts/answered-context';
import { invalidateWorkspaceViews } from '@/lib/query/work-view-invalidation';
import { usePersonalServices } from '@/components/home/use-personal-services';
import { compareTranscriptEvents } from '@/lib/api/dto/chat-event';
import { refreshCodeReview } from './use-code-review';
import { trpc } from '@/lib/trpc/client';
import { chatEventsKey, chatPaginationKey, mergeNewest, pendingEditQuery, withPendingEdit, type ChatPagination } from '@/lib/query/chat-edits';
import { flushConnectedContext, noteSkippedContext, type SkippedContext } from '@/lib/client/mcp-app-context';
import { CHAT_PAGE_SIZE } from '@/constants/chat';
import type { Attachment, EffortLevel, PermissionMode } from '@/db/types';
import { apiErrorStatus, apiErrorText } from '@/lib/api/client';
import { isNewerRevision, type ChatEventDTO } from '@/lib/api/dto/chat-event';
import {
	sessionsApi,
	type ExecutionChatHistoryEntry,
	type PendingInput,
	type ResolvePendingBody,
	type WipApplyResult,
} from '@/lib/api/sessions';
import { isLaunchPending } from '@/lib/executions/pending-launch';
import { resolveModelInfo, type ModelInfo } from '@/lib/executor/context-window';
import {
	hasRuntimeActivity,
	withRunningStatus,
	type SessionRuntimeStatus,
} from '@/lib/executor/runtime-status';
import { deliveryClock, mergeDeliverySnapshot, noteDeliveryUpdate, streamedSince } from '@/lib/query/delivery-fence';
import type { MessageDelivery } from '@/lib/workers/delivery';
import type { MentionEntitySearch } from '@/components/chat/editor/mention-menu/types';
import { keepPreviousData, queryOptions, useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { toast } from 'sonner';
import { uuidv7 } from 'uuidv7';

import { sessionKey as SESSION_KEY } from '@/lib/query/session-keys';
import { clearStandInTitle, keepStandInTitles, showStandInTitle } from '@/lib/query/stand-in-title';
import { forgetSentCopy, isScratchpadChangedRefusal, padCopyFields, rememberSentCopy, sentCopyFor, type PadCopy } from '@/lib/client/workstream-pad-savers';
import { useStartWithDraft, type ReplacementChat } from '@/hooks/use-replacement-chat';
import { useScratchpadCopy } from '@/hooks/use-scratchpad';
import type { ChatSessionWithExecution } from '@/lib/api/dto/records';

/**
 * Cache scope for anything derived from the worktree.
 *
 * The worktree hangs off the **execution**, not the chat. Every worktree
 * route (`tree`, `status`, `file`, `diff`, `terminals`) takes a session id
 * but immediately resolves it through `getChatSessionWithExecution` and
 * reads `execution.worktreePath` — so sibling chats on one execution
 * produce byte-identical results. Keying them by session id meant that
 * hopping between chats (or switching provider, which rolls a new chat
 * onto the same execution) cold-refetched an identical tree, diff, and
 * every open file. Keying by execution lets siblings share one cache
 * entry, so the hop is instant and only the transcript changes.
 *
 * Chats with no execution (coordinator / content sessions) keep session
 * scope — they have no worktree, but the hooks stay usable either way.
 *
 * Mirrors `usePreviewState`, which already keys on `['execution', id, …]`
 * for exactly this reason.
 */
export function worktreeScopeFor(
  executionId: string | null | undefined,
  sessionId: string,
): readonly [string, string] {
  return executionId ? ['execution', executionId] : ['session', sessionId];
}

function worktreeScope(
  session: { executionId?: string | null } | undefined,
  sessionId: string,
): readonly [string, string] {
  return worktreeScopeFor(session?.executionId, sessionId);
}

/**
 * Hook form of {@link worktreeScope}. Returns null while the session row
 * is still loading — callers stay disabled for that beat rather than
 * fetching under a provisional session-scoped key and throwing the result
 * away. Reads the same `['session', id]` entry the view already loads, so
 * this is a cache hit rather than an extra request.
 */
export function useWorktreeScope(sessionId: string | null): readonly [string, string] | null {
  const { data, isPending } = useSession(sessionId);
  if (!sessionId || isPending || data?.workspaceId === null) return null;
  return worktreeScope(data, sessionId);
}

/**
 * Build a worktree-derived query key, tolerating an unresolved scope.
 *
 * Callers gate fetching on `!!scope`, but the key still has to be *built*
 * on every render. Spreading a bare `?? []` would collapse the key to
 * something like `['tree']` — global, and shared by every session on
 * screen. Falling back to the session's own scope keeps each unresolved
 * key distinct, so a disabled query can never read another session's
 * cache entry if someone later loosens the `enabled` gate.
 */
function worktreeKey(
  scope: readonly [string, string] | null,
  sessionId: string | null,
  ...parts: readonly (string | null)[]
): readonly (string | null)[] {
  return [...(scope ?? worktreeScopeFor(null, sessionId ?? '__none__')), ...parts];
}

/**
 * Non-hook form for mutation `onSuccess` handlers, which know the session
 * id but can't call hooks. The session row is always in cache by the time
 * a mutation on it resolves.
 */
export function worktreeScopeFromCache(
  qc: ReturnType<typeof useQueryClient>,
  sessionId: string,
): readonly [string, string] {
  return worktreeScope(qc.getQueryData<{ executionId?: string | null }>(SESSION_KEY(sessionId)), sessionId);
}

/** Cache key for one file read, under whatever scope the session resolves to.
 *  Must match `useSessionFile`'s key or the post-save seed silently misses. */
export function worktreeFileKey(
  qc: ReturnType<typeof useQueryClient>,
  sessionId: string,
  path: string,
): readonly [string, string, string, string] {
  return [...worktreeScopeFromCache(qc, sessionId), 'file', path] as const;
}

/**
 * Canonical transcript ordering: `(createdAt ASC, id ASC)` — the same
 * order `listChatEvents` returns and `useSessionStream` inserts under.
 * Shared by the snapshot merge and the scroll-up prepend so every writer
 * keeps the cached list sorted identically.
 */
const byCreatedThenId = compareTranscriptEvents;

/**
 * The session row behind an execution view.
 *
 * The 404 handling is the interesting part. Normally a 404 here is terminal —
 * the session is gone, and retrying just delays an error the user needs to
 * see. But the launcher navigates *before* its create finishes (it picks the
 * session id itself), so for a few hundred milliseconds the view is mounted on
 * a row that legitimately doesn't exist yet. `isLaunchPending` distinguishes
 * the two: only ids with a create in flight get retried, and only while it's
 * in flight. Everything else keeps failing fast.
 */
export function useSession(id: string | null) {
  return useQuery({
    queryKey: SESSION_KEY(id),
    queryFn: async ({ signal, client }) => keepStandInTitles(client, [await sessionsApi.get(id!, { signal })])[0],
    enabled: !!id,
    retry: (failureCount, error) => {
      // `isLaunchPending` is the only stopping rule for this branch, on
      // purpose: it goes false when the create resolves *and* has its own
      // wall-clock ceiling, so a second failureCount limit could only ever
      // disagree with it — and would, since creates have been measured well
      // past what a small retry budget covers.
      if (apiErrorStatus(error) !== undefined && apiErrorStatus(error) === 404) {
        return isLaunchPending(id);
      }
      return failureCount < 3;
    },
    // Fixed short delay for the pending-launch poll: this is waiting on a row
    // we know is coming, so backing off would only delay the render. Anything
    // else keeps React Query's default exponential backoff, spelled out here
    // because supplying `retryDelay` at all replaces it.
    retryDelay: (attempt, error) =>
      apiErrorStatus(error) !== undefined && apiErrorStatus(error) === 404
        ? 300
        : Math.min(1000 * 2 ** attempt, 30_000),
  });
}

/** A chat's events, with a message the person just changed already in place (`withPendingEdit`). */
export function useSessionEvents(id: string | null) {
  const qc = useQueryClient();
  const edit = usePendingEdit(id);
  return useQuery({ ...sessionEventsQuery(qc, id), select: edit ? (events: ChatEventDTO[]) => withPendingEdit(events, edit) : undefined });
}

/** The changed message a chat is showing ahead of the home, if there is one. */
export const usePendingEdit = (id: string | null) => useQuery(pendingEditQuery(id)).data;

/**
 * The transcript's query: key, fetch and merge. Shared by every observer of
 * the transcript's cache, so whichever one a refetch runs through, it
 * merges the same way.
 */
function sessionEventsQuery(qc: ReturnType<typeof useQueryClient>, id: string | null) {
  const queryKey = chatEventsKey(id);
  return {
    queryKey,
    queryFn: async () => {
      // Snapshot fetches only the most-recent page; older history is
      // paged in lazily by `useLoadOlderEvents` as the user scrolls up.
      const fresh = await sessionsApi.events(id!, { limit: CHAT_PAGE_SIZE });
      // Merge with anything already in the cache the fresh tail doesn't
      // contain: (a) events `useSessionStream` pushed before this
      // snapshot resolved — the mount-time race that would otherwise
      // drop a row until the next refetch; (b) older pages a previous
      // scroll-up already loaded — re-fetching the tail must not discard
      // them. Same merge also covers focus-refetch overlap, and leaves out
      // what a changed message replaced while this window wasn't listening.
      // (c) a part the stream revised meanwhile keeps its newer revision
      // over the snapshot's older one (P3 re-check).
      const cached = qc.getQueryData<ChatEventDTO[]>(queryKey);
      if (!cached?.length) return fresh;
      const cachedById = new Map(cached.map((e) => [e.id, e]));
      const merged = fresh.map((e) => {
        const kept = cachedById.get(e.id);
        return kept && isNewerRevision(kept, e) ? kept : e;
      });
      const all = mergeNewest(merged, cached);
      // A page that isn't full has the chat's first event. One that's all there is loaded says nothing about what's before it.
      const whole = fresh.length < CHAT_PAGE_SIZE;
      if (whole || all[0] === merged[0]) qc.setQueryData<ChatPagination>(chatPaginationKey(id), { exhausted: whole });
      return all;
    },
    enabled: !!id,
    // No polling — `useSessionStream` pushes new rows into this same
    // cache as they're written. Snapshot still fires on mount + window
    // focus as a fallback if the stream is unavailable.
  };
}

/**
 * When the chat's latest turn ended, from the transcript on this page: its
 * newest `result` event. The session record learns the same thing a moment
 * later, so between two turns (a message queued while one ran) the header
 * would otherwise think the chat never had one and say "Not started" (P3.7).
 * Observes the transcript's own query, so it fetches nothing more, and
 * re-renders only when that time changes.
 */
export function useLastTurnEndedAt(id: string | null): string | null {
  const qc = useQueryClient();
  const { data } = useQuery({
    ...sessionEventsQuery(qc, id),
    select: (events: ChatEventDTO[]) => {
      let latest: string | null = null;
      for (const e of events) if (e.source === 'result' && (!latest || e.createdAt > latest)) latest = e.createdAt;
      return latest;
    },
  });
  return data ?? null;
}

/**
 * Backward (scroll-up) pagination for the transcript. Pages older
 * `chat_events` into the SAME `['session', id, 'events']` cache that
 * `useSessionEvents` / `useSessionStream` / optimistic sends write to —
 * the transcript stays a single flat, sorted list, so no consumer needs
 * to know paging exists.
 *
 * `hasOlder` gates the scroll-up trigger: false once we've paged to the
 * start (`exhausted`) or whenever the whole history already fits in the
 * first page (raw count < one page → nothing older can exist, unless a
 * changed message just took the rest of the page away: `more`). Counts
 * the RAW events (not the filtered/rendered subset) because filtering
 * drops result/init rows and would undercount against the page size.
 *
 * Returns the number of rows actually prepended so the caller can anchor
 * scroll position (and skip the no-op when a page came back empty). The
 * pagination meta query is co-observed with the events query by the same
 * component, so the two GC in tandem — `exhausted` can't go stale across
 * a remount.
 */
export function useLoadOlderEvents(
  sessionId: string | null,
  rawEvents: ChatEventDTO[] | undefined,
) {
  const qc = useQueryClient();
  const eventsKey = useMemo(() => chatEventsKey(sessionId), [sessionId]);
  const metaKey = useMemo(() => chatPaginationKey(sessionId), [sessionId]);

  const { data: meta } = useQuery({
    queryKey: metaKey,
    queryFn: () =>
      qc.getQueryData<ChatPagination>(metaKey) ?? { exhausted: false },
    enabled: !!sessionId,
    initialData: () =>
      qc.getQueryData<ChatPagination>(metaKey) ?? { exhausted: false },
    // Only mutated via `setQueryData` below — never auto-refetched.
    staleTime: Infinity,
  });

  const mutation = useMutation<number, Error, void>({
    mutationFn: async () => {
      if (!sessionId) return 0;
      // Read the live cache (not `rawEvents`) so the cursor is the true
      // current oldest even if a concurrent SSE/optimistic write landed.
      const list = qc.getQueryData<ChatEventDTO[]>(eventsKey) ?? [];
      const oldest = list[0];
      if (!oldest) return 0;
      const older = await sessionsApi.events(sessionId, {
        before: oldest.id,
        limit: CHAT_PAGE_SIZE,
      });
      // A short page means we've hit the start of history.
      qc.setQueryData<ChatPagination>(metaKey, {
        exhausted: older.length < CHAT_PAGE_SIZE,
      });
      if (older.length === 0) return 0;
      let added = 0;
      qc.setQueryData<ChatEventDTO[]>(eventsKey, (prev) => {
        const cur = prev ?? [];
        const seen = new Set(cur.map((e) => e.id));
        const incoming = older.filter((e) => !seen.has(e.id));
        added = incoming.length;
        if (incoming.length === 0) return cur;
        return [...incoming, ...cur].sort(byCreatedThenId);
      });
      return added;
    },
  });

  // What's loaded, which is more than what shows while a changed message is on its way.
  const rawCount = Math.max(rawEvents?.length ?? 0, qc.getQueryData<ChatEventDTO[]>(eventsKey)?.length ?? 0);
  const hasOlder = !(meta?.exhausted ?? false) && (meta?.more === true || rawCount >= CHAT_PAGE_SIZE);

  const loadOlder = mutation.mutateAsync;

  return { loadOlder, isLoadingOlder: mutation.isPending, hasOlder };
}

export function useSessionStatus(id: string | null) {
  const scope = useWorktreeScope(id);
  return useQuery({
    queryKey: worktreeKey(scope, id, 'status'),
    queryFn: () => sessionsApi.status(id!),
    enabled: !!id && !!scope,
    staleTime: 2_000,
    // Each read refreshes the base and the branch's remote copy in the
    // background (`readBranchSync`, at most every 90s), and the next read
    // shows it. So a commit pushed from GitHub, or the base moving on,
    // reaches the git chip within a couple of minutes while it's on screen.
    refetchInterval: 60_000,
  });
}

export function useSessionDiff(id: string | null, file?: string) {
  const scope = useWorktreeScope(id);
  return useQuery({
    queryKey: worktreeKey(scope, id, 'diff', file ?? null),
    queryFn: () => sessionsApi.diff(id!, file),
    enabled: !!id && !!scope,
    staleTime: 2_000,
  });
}

/**
 * The file tree shown in the execution workbench's Files view. Tier-2 of the
 * refresh strategy: a slow 30s poll catches edits the user made outside
 * the agent (e.g. via VS Code), and the cache is invalidated by the
 * `useSessionStream` consumer for mutating tool calls (Tier 1). Also
 * invalidated on running→idle by `ExecutionView`.
 */
export function useSessionTree(id: string | null) {
  const scope = useWorktreeScope(id);
  return useQuery({
    queryKey: worktreeKey(scope, id, 'tree'),
    queryFn: () => sessionsApi.tree(id!),
    enabled: !!id && !!scope,
    // This route is the most expensive read in the app: several sequential
    // git subprocesses, measured at ~1s regardless of repo size (the cost is
    // per-invocation, not per-file). At 30s it re-ran twice a minute for as
    // long as an execution stayed open, almost always producing an identical
    // answer.
    //
    // Nearly every real change already invalidates this cache without the
    // timer: agent file writes arrive over SSE (`mutation-detect`), and in-app
    // saves/creates/deletes/renames go through `invalidateWorktree`. The poll
    // exists only for changes nothing reports — you editing a file in the
    // terminal, or a build writing output — so it wants to be a safety net,
    // not the primary refresh path. Three minutes bounds how long the tree can
    // sit stale after an unobserved change while cutting the steady-state cost
    // by 6x.
    refetchInterval: 180_000,
    staleTime: 5_000,
  });
}

/**
 * Single-file read for the file viewer. No polling — the file viewer is
 * a snapshot. The tree query's invalidation (mutating tool_use + 30s
 * poll + running→idle) is what triggers re-reads of any selected file
 * the user is currently looking at; this hook just caches per-path.
 */
export function useSessionFile(id: string | null, path: string | null) {
  const { data: session, isPending } = useSession(id);
  // A chat without an agent folder can still share an explicit file path.
  // Keep that read in its chat cache. The server checks the shared reference.
  const scope = id && !isPending ? worktreeScope(session, id) : null;
  return useQuery({
    queryKey: worktreeKey(scope, id, 'file', path),
    queryFn: () => sessionsApi.file(id!, path!),
    enabled: !!id && !!path && !!scope,
    staleTime: 30_000,
  });
}

/**
 * Base-branch version of a file for the diff view's "old" side. Same
 * cache key shape as `useSessionFile` but with a `base` discriminator.
 */
export function useSessionBaseFile(id: string | null, path: string | null) {
  const scope = useWorktreeScope(id);
  return useQuery({
    queryKey: worktreeKey(scope, id, 'file', path, 'base'),
    queryFn: () => sessionsApi.file(id!, path!, { base: true }),
    enabled: !!id && !!path && !!scope,
    staleTime: 60_000,
  });
}

/**
 * Invalidate every read cache that depends on the worktree's filesystem
 * state — diff, status, files, shortstat — so the UI repaints after a
 * mutation that changes git state (commit, push, pull, etc.).
 *
 * One prefix invalidation over the worktree scope covers everything read
 * off the worktree — tree / status / file / diff / pr / wip / diff-stats.
 * That only works because those all now share the scope; `diff-stats` and
 * `prs` used to hang off a **plural** `['sessions', id, …]` key that no
 * invalidation here ever matched, which is why the rail's diff-stat badge
 * went stale after a commit.
 *
 * The session row is invalidated separately (and exactly) because git
 * state reaches it via the execution join — `prNumber`, `branchName`.
 */
export function invalidateWorktree(qc: ReturnType<typeof useQueryClient>, id: string) {
  qc.invalidateQueries({ queryKey: worktreeScopeFromCache(qc, id) });
  qc.invalidateQueries({ queryKey: SESSION_KEY(id), exact: true });
  invalidateWorkspaceViews(qc);
}

/**
 * "Commit" action — injects a prompt asking the agent to draft a focused
 * message from the diff and run `git commit` (and, when `andPush`, push
 * to origin). Mirrors `useOpenPr` — no message arg, no modal; the agent
 * writes the message itself. Invalidates worktree state on dispatch so
 * the action bar repaints once the agent's turn lands the commit.
 */
export function useCommit(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (opts?: { andPush?: boolean }) => sessionsApi.commit(id, opts),
    // `pr` and `status` live under the worktree scope, so invalidateWorktree
    // already covers them by prefix.
    onSuccess: () => invalidateWorktree(qc, id),
  });
}

export function usePush(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => sessionsApi.push(id),
    onSuccess: () => {
      invalidateWorktree(qc, id);
      refreshCodeReview(qc);
    },
  });
}

export function usePullBase(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (strategy?: 'merge' | 'rebase') => sessionsApi.pullBase(id, strategy ?? 'merge'),
    onSuccess: () => invalidateWorktree(qc, id),
  });
}

/** Pull the branch's own remote copy (see `pullUpstreamInto`). */
export function usePullUpstream(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (strategy?: 'merge' | 'rebase') => sessionsApi.pullUpstream(id, strategy ?? 'merge'),
    onSuccess: () => invalidateWorktree(qc, id),
  });
}

/**
 * Retry worktree provisioning after a setup failure. Used by the Pull
 * button on the SetupCard when the initial dispatch couldn't fetch the
 * PR head ref (auth, network, missing remote, etc.).
 */
export function useRetrySetup(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => sessionsApi.retrySetup(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: SESSION_KEY(id) });
      void qc.invalidateQueries({ queryKey: trpc.sessions.runtimeStatusGet.queryKey({ params: { id: id } }) });
      // Provisioning replaces the worktree the scope's reads are derived
      // from, and that scope no longer sits under the session prefix.
      qc.invalidateQueries({ queryKey: worktreeScopeFromCache(qc, id) });
      invalidateWorkspaceViews(qc);
      qc.invalidateQueries({ queryKey: ['sessions', 'rail'] });
    },
  });
}

/** Re-run the workspace setup script after a background-setup failure. */
export function useRetrySetupScript(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => sessionsApi.retrySetupScript(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: SESSION_KEY(id) });
      void qc.invalidateQueries({ queryKey: trpc.sessions.runtimeStatusGet.queryKey({ params: { id: id } }) });
      // The script installs deps / writes files into the worktree.
      qc.invalidateQueries({ queryKey: worktreeScopeFromCache(qc, id) });
    },
  });
}

/** A chat's resumes in flight: every place it shows can say it's reopening. */
export const continueSessionMutationKey = (id: string) => ['session', id, 'continue'] as const;

/**
 * Conductor-style "Continue" — unarchive an archived execution AND
 * re-provision a fresh worktree off the workspace base. Returns
 * immediately with `worktreePath:null`; the UI's existing setting-up
 * spinner runs until the background provisioner stamps the new
 * path/branch/baseSha. Fired automatically from `ExecutionView` on mount
 * when the session is archived — the user never sees an explicit button,
 * opening the view IS the resume signal.
 */
export function useContinueSession(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: continueSessionMutationKey(id),
    mutationFn: (opts?: { baseBranch?: string | null }) =>
      sessionsApi.continueWork(id, opts),
    onSuccess: (row) => continued(qc, id, row),
  });
}

/**
 * Undo on an Archive, for any chat by its ID: {@link useContinueSession}, from
 * a list. Archiving took its pin away, so `pinned` puts that back. The tabs it
 * had closed come back open with it, as they do from History.
 */
export function useUndoArchive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, pinned }: { id: string; pinned: boolean }) => {
      const row = await sessionsApi.continueWork(id);
      if (pinned) await sessionsApi.pin(id);
      return row;
    },
    onSuccess: (row, { id }) => continued(qc, id, row),
    onError: (error) => { toast.error("Couldn't bring the chat back", { description: apiErrorText(error) }); },
  });
}

function continued(qc: QueryClient, id: string, row: { worktreePath?: string | null } | null | undefined) {
  // Active again, as the server said, everywhere it shows (a returned
  // result's card), while the refetch brings the rest of the row. Its
  // folder too: one being rebuilt isn't there yet, and the old path would
  // read as ready (a terminal or the app would start in it).
  qc.setQueryData<ChatSessionWithExecution>(SESSION_KEY(id), (current) => current && { ...current, status: 'active', worktreePath: row?.worktreePath ?? null });
  qc.invalidateQueries({ queryKey: SESSION_KEY(id) });
  void qc.invalidateQueries({ queryKey: trpc.sessions.runtimeStatusGet.queryKey({ params: { id: id } }) });
  // Only a genuine re-provision — the worktree was torn down and is
  // being rebuilt — should blow away the execution's cached tree/diff/
  // files/terminal. `continueExecutionSession` signals that by
  // returning `worktreePath: null`. A sibling-chat resume of a live
  // execution (opening an archived chat from the tab strip or the
  // history menu) keeps the same worktree on disk, so those caches
  // must stay put — reloading them is exactly the "whole session
  // reloaded" flash the user sees when jumping between chats.
  if (!row?.worktreePath) {
    qc.invalidateQueries({ queryKey: worktreeScopeFromCache(qc, id) });
  }
  invalidateWorkspaceViews(qc);
  qc.invalidateQueries({ queryKey: ['sessions', 'rail'] });
}

/**
 * Start a fresh chat against the same execution (new conversation on the
 * existing worktree), optionally switching provider. Returns the new session;
 * the caller navigates to it (e.g. `setActiveView(session.id)`).
 */
export function useNewExecutionChat(id: string) {
  const qc = useQueryClient();
  const withDraft = useStartWithDraft();
  return useMutation({
    // `| void` keeps the no-arg "new chat" button working alongside the
    // composer's `{ providerId, model }` switch.
    // `fork` goes on from an earlier message (docs/forking-chats.md).
    mutationFn: (opts: ReplacementChat & { fork?: { eventId: string; edit: boolean } } | void) => {
      const { draft, ...choice } = opts ?? {};
      return withDraft(sessionsApi.newChat(id, opts ? choice : undefined), draft);
    },
    onError: (error, opts) => toast.error(opts?.fork ? "Couldn't fork this chat" : 'Could not start a new chat', { description: apiErrorText(error) }),
    onSuccess: (r) => {
      // Seed the new chat's row before the view repoints to it. Worktree
      // reads resolve their cache scope through this entry, so without the
      // seed every panel would sit disabled for a beat waiting on a fetch
      // of a row we were just handed — and the switch would flash empty
      // even though the tree/terminal are already cached under the
      // (unchanged) execution.
      qc.setQueryData(SESSION_KEY(r.session.id), r.session);
      qc.invalidateQueries({ queryKey: ['sessions', 'rail'] });
      qc.invalidateQueries({ queryKey: ['sessions', 'history'] });
      invalidateWorkspaceViews(qc);
      // Refresh the execution's chat-tab list (new sibling appears; an
      // accidental empty chat may have been deleted server-side). Keyed by
      // execution, so invalidate by shape.
      qc.invalidateQueries({
        predicate: (q) => q.queryKey[0] === 'execution' && q.queryKey[2] === 'chats',
      });
    },
  });
}

/** True for any chat tab strip's chat-list query, regardless of execution. */
const isExecutionChatsQuery = (q: { queryKey: readonly unknown[] }) =>
  q.queryKey[0] === 'execution' && q.queryKey[2] === 'chats';

type ChatHistoryData = { sessions: ExecutionChatHistoryEntry[] };

/**
 * The chats of an execution (chat tab strip), keyed by EXECUTION not by
 * the chat being viewed. One stable cache entry per execution shared
 * across all its chats — switching chats reuses it (no blank refetch, no
 * duplicate per-chat entries), and `isCurrent` is recomputed client-side
 * from whichever chat is on screen. `representativeSessionId` is any live
 * chat of the execution (the viewed one) used only to hit the endpoint;
 * every sibling returns the same list.
 */
export function useExecutionChats(
  executionId: string | null,
  representativeSessionId: string | null,
  opts?: { refetchInterval?: number },
) {
  return useQuery({
    queryKey: ['execution', executionId, 'chats'],
    queryFn: async ({ client }) => {
      const list = await sessionsApi.chatHistory(representativeSessionId!);
      return { ...list, sessions: keepStandInTitles(client, list.sessions) };
    },
    enabled: !!executionId && !!representativeSessionId,
    staleTime: 10_000,
    // Belt-and-suspenders poll for the executor's in-memory `running`
    // flag; the global session stream drives the common-case refresh.
    refetchInterval: opts?.refetchInterval,
  });
}

/**
 * Close (archive) a single chat of an execution — the tab strip's X.
 * Optimistic: the server tears the harness down in the background but the
 * tab must vanish on click, so we flip the chat to archived across every
 * execution chat-list cache immediately and roll back on error.
 */
export function useCloseExecutionChat() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (chatId: string) => sessionsApi.closeChat(chatId),
    onMutate: async (chatId) => {
      await qc.cancelQueries({ predicate: isExecutionChatsQuery });
      const prev = qc.getQueriesData<ChatHistoryData>({ predicate: isExecutionChatsQuery });
      qc.setQueriesData<ChatHistoryData>({ predicate: isExecutionChatsQuery }, (old) =>
        old
          ? {
              sessions: old.sessions.map((s) =>
                s.id === chatId ? { ...s, status: 'archived', running: false } : s,
              ),
            }
          : old,
      );
      return { prev };
    },
    onError: (_e, _chatId, ctx) => {
      ctx?.prev?.forEach(([key, data]) => qc.setQueryData(key, data));
    },
    onSettled: (_r, _e, chatId) => {
      qc.invalidateQueries({ queryKey: SESSION_KEY(chatId) });
      void qc.invalidateQueries({ queryKey: trpc.sessions.runtimeStatusGet.queryKey({ params: { id: chatId } }) });
      qc.invalidateQueries({ queryKey: ['sessions', 'rail'] });
      invalidateWorkspaceViews(qc);
      qc.invalidateQueries({ predicate: isExecutionChatsQuery });
    },
  });
}

export interface SendMessageInput {
  content: string;
  attachments?: Attachment[];
}

interface InternalSendInput extends SendMessageInput {
  /** Client-minted row id, shared between optimistic UI and the POST. */
  eventId: string;
  /** What `@scratchpad` shares, taken as Send was pressed (docs/scratchpad.md). */
  scratchpad?: string;
  /** The stored pad's version that copy came from, when it came from what the window last loaded. */
  scratchpadVersion?: string;
}

/**
 * Where each message this chat sent to a device elsewhere stands (P3.2),
 * by chat event id. Kept current by the session stream's `delivery` frames.
 */
export function useDeliveries(sessionId: string | null) {
  const qc = useQueryClient();
  const key = ['session', sessionId, 'deliveries'] as const;
  return useQuery({
    queryKey: key,
    // What the stream said while this was on its way wins over it (P3 review).
    queryFn: async ({ signal }) => {
      const since = deliveryClock();
      const snapshot = await sessionsApi.deliveries(sessionId!, { signal });
      return mergeDeliverySnapshot(sessionId!, snapshot ?? {}, qc.getQueryData<Record<string, MessageDelivery>>(key), since);
    },
    enabled: !!sessionId,
    staleTime: 60_000,
  });
}

/** Withdraw a message still waiting in its device's queue. */
export function useCancelDelivery(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (eventId: string) => sessionsApi.cancelDelivery(sessionId, eventId),
    onMutate: () => ({ since: deliveryClock() }),
    // Unless the stream said something newer about it meanwhile. Stamped
    // like a stream update, so a snapshot read before it can't put the
    // older state back (P3 re-check).
    onSuccess: (delivery, eventId, context) => {
      if (context && streamedSince(sessionId, eventId, context.since)) return;
      noteDeliveryUpdate(sessionId, eventId);
      qc.setQueryData<Record<string, MessageDelivery>>(['session', sessionId, 'deliveries'], (prev) => ({ ...(prev ?? {}), [eventId]: delivery }));
    },
    onError: (err) => toast.error("Couldn't withdraw that message", { description: apiErrorText(err) }),
  });
}

// ─── Continue here (P4.2) ─────────────────────────────────────

/** The execution's latest move between devices: fetched, then kept current by the session stream. */
export function useTransfer(sessionId: string | null) {
  const personalServices = usePersonalServices();
  return useQuery({
    queryKey: ['session', sessionId, 'transfer'],
    queryFn: async ({ signal }) => (await sessionsApi.transfer(sessionId!, { signal })).transfer,
    enabled: personalServices && !!sessionId,
    staleTime: 30_000,
  });
}

/** What a move would take, read where the execution runs, when the dialog opens. */
export function useWorkingState(sessionId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['session', sessionId, 'working-state'],
    queryFn: ({ signal }) => sessionsApi.workingState(sessionId!, { signal }),
    enabled: !!sessionId && enabled,
    staleTime: 0,
  });
}

export function useStartTransfer(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { toDeviceId: string; includeUntracked: string[] }) => sessionsApi.startTransfer(sessionId, body),
    onSuccess: ({ transfer }) => qc.setQueryData(['session', sessionId, 'transfer'], transfer),
  });
}

export function useResumeTransfer(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => sessionsApi.resumeTransfer(sessionId),
    onSuccess: ({ transfer }) => qc.setQueryData(['session', sessionId, 'transfer'], transfer),
    onError: (err) => toast.error("Couldn't resume it", { description: apiErrorText(err) }),
  });
}

export function useDeliverHeld(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => sessionsApi.deliverHeld(sessionId),
    onSuccess: ({ transfer }) => qc.setQueryData(['session', sessionId, 'transfer'], transfer),
    onError: (err) => toast.error("Couldn't send them", { description: apiErrorText(err) }),
  });
}

export function useFinishTransfer(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => sessionsApi.finishTransfer(sessionId),
    onSuccess: ({ transfer }) => qc.setQueryData(['session', sessionId, 'transfer'], transfer),
    onError: (err) => toast.error("Couldn't finish the move", { description: apiErrorText(err) }),
  });
}

/** Open code here (P4.1): this device's review checkout of the execution. */
export function useReview(sessionId: string | null) {
  const personalServices = usePersonalServices();
  return useQuery({
    queryKey: ['session', sessionId, 'review'],
    queryFn: ({ signal }) => sessionsApi.review(sessionId!, { signal }),
    enabled: personalServices && !!sessionId,
    staleTime: 15_000,
  });
}

/** The review checkout another device has of it, if any: Continue there says it stays apart. */
export function useReviewOn(sessionId: string | null, deviceId: string | null, enabled: boolean) {
  const personalServices = usePersonalServices();
  return useQuery({
    queryKey: ['session', sessionId, 'review', deviceId],
    queryFn: ({ signal }) => sessionsApi.review(sessionId!, { signal, deviceId: deviceId! }),
    enabled: personalServices && enabled && !!sessionId && !!deviceId,
    staleTime: 15_000,
  });
}

/** Make or refresh the review checkout here. */
export function useOpenCodeHere(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => sessionsApi.openCodeHere(sessionId),
    onSuccess: (state) => qc.setQueryData(['session', sessionId, 'review'], { viewer: state.viewer, review: state.review }),
  });
}

/** A message of the person's as it shows before the home has it, under the id it will have. */
export function sentMessage(sessionId: string, id: string, content: string, attachments: Attachment[] = []): ChatEventDTO {
  const now = new Date().toISOString();
  return {
    id, sessionId, content, attachments, role: 'user', source: 'user', createdAt: now, updatedAt: now,
    senderSessionId: null, authorMemberId: null, phase: null,
    toolName: null, toolInput: null, toolIsError: null, toolExitCode: null,
    externalEventId: null, externalMessageId: null, externalTurnId: null, externalToolCallId: null, externalParentToolCallId: null,
    sourcePartIndex: 0, partRevision: null,
    // Nothing from a provider to lift anything out of. The server's version arrives under the same id.
    raw: null, rawSubtype: null, rawModel: null, rawUsage: null,
  };
}

export function useSendMessage(id: string) {
  const qc = useQueryClient();
  const place = useAnswerPlace();
  const copyPad = useScratchpadCopy(id);
  const clientStatus = useClientEventStatus(id);
  const eventsKey = ['session', id, 'events'] as const;
  const runtimeKey = trpc.sessions.runtimeStatusGet.queryKey({ params: { id } });

  const mutation = useMutation<ChatEventDTO, Error, InternalSendInput>({
    // The composer clears on send and restores only on failure, so until the
    // home acknowledges it this request holds the only copy of the message.
    meta: { carriesInput: true },
    mutationFn: async (input) =>
      sessionsApi.sendMessage(id, input.content, {
        connectedAppContext: await flushConnectedContext(id),
        attachments: input.attachments,
        eventId: input.eventId,
        scratchpad: input.scratchpad,
        scratchpadVersion: input.scratchpadVersion,
        sentFrom: place?.sentFrom,
      }),
    onMutate: (input) => {
      // Optimistic insert. The user's message lands in the transcript
      // the instant they hit send, before the round-trip completes.
      // The button stays loading until the POST resolves, so the user
      // knows the network step is in flight — but the message itself
      // is already in the feed.
      //
      // The optimistic row and the persisted row share the same id
      // (`input.eventId`), so React's reconciler keeps the same DOM
      // node when the POST resolves — no unmount/remount flash.
      const placeholder = sentMessage(id, input.eventId, input.content, input.attachments);
      // Retry path: a previous failed bubble with the same id is
      // promoted back to in-flight rather than re-inserted, so the
      // user sees the spinner return on the bubble they clicked
      // rather than a phantom new row above it.
      qc.setQueryData<ChatEventDTO[]>(eventsKey, (prev) => {
        const list = prev ?? [];
        const existing = list.findIndex((e) => e.id === input.eventId);
        const next = existing >= 0 ? [...list] : [...list, placeholder];
        if (existing >= 0) next[existing] = placeholder;
        return next;
      });
      clearClientStatus(qc, eventsKey, input.eventId);
      // A new chat goes by its first message until its title arrives.
      showStandInTitle(qc, id, input, input.attachments);

      // The messages route acknowledges the persisted user row before its
      // fire-and-forget dispatch reaches the executor. Mark the turn as
      // starting immediately so the header/composer cannot flash idle in that
      // gap. The next authoritative runtime SSE frame replaces this value.
      qc.setQueryData<SessionRuntimeStatus>(runtimeKey, (prev) => withRunningStatus(prev, true));
    },
    onSuccess: (sent) => {
      // An app's context the home left off at send time (its account no longer
      // allowed here) is hidden in this chat and named, never dropped silently.
      const { connectedContextSkipped, ...realEvent } = sent as ChatEventDTO & { connectedContextSkipped?: SkippedContext[] };
      const left = noteSkippedContext(id, connectedContextSkipped);
      if (left) toast(left);
      // The persisted row carries the same id as the placeholder, so
      // the cache row is already at the right key. Replace in place so
      // any server-defaulted columns the client didn't synthesize are
      // stamped through. SSE delivering the same id is dedup'd by
      // `useSessionStream`.
      qc.setQueryData<ChatEventDTO[]>(eventsKey, (prev) => {
        if (!prev) return prev;
        return prev.map((e) => (e.id === realEvent.id ? realEvent : e));
      });
      clearClientStatus(qc, eventsKey, realEvent.id);
      forgetSentCopy(realEvent.id);
      // The transcript's scratchpad chip may have asked before the message was saved.
      qc.invalidateQueries({ queryKey: trpc.sessions.sharedScratchpadGet.queryKey({ params: { id }, query: { messageId: realEvent.id } }) });
      qc.invalidateQueries({ queryKey: ['session', id] });
      qc.invalidateQueries({ queryKey: trpc.sessions.runtimeStatusGet.queryKey({ params: { id: id! } }) });
      invalidateWorkspaceViews(qc);
      place?.onAnswered(id, 'message');
    },
    onError: (err, input) => {
      // Keep the optimistic bubble around but mark it failed so the
      // renderer can show a retry CTA. Silent rollback (the old
      // behavior) was the root cause of "I sent a message and it
      // disappeared" — the row never reached the DB and the
      // optimistic vanished, leaving the user with no signal that
      // their click failed.
      setClientStatus(qc, eventsKey, input.eventId, {
        status: 'failed',
        error: err instanceof Error ? err.message : String(err),
      });
      refusedPadCopy(qc, input.eventId, err);
      clearStandInTitle(qc, id, input, input.attachments);
      // The optimistic start may not have reached the executor. Refetch instead
      // of forcing false because another overlapping dispatch can still be live.
      qc.invalidateQueries({ queryKey: runtimeKey });
    },
  });

  // Public surface: callers pass `SendMessageInput | string` as before;
  // we mint the id here and inject it before handing off to the
  // underlying mutation. Callers never see the optimistic-id detail.
  // What `@scratchpad` shares is taken here, as Send is pressed, before
  // anything waits: typing in the pad after the press isn't part of it. A
  // Retry of this message sends the same copy.
  const normalize = (input: SendMessageInput | string): InternalSendInput => {
    const base: SendMessageInput =
      typeof input === 'string' ? { content: input } : input;
    const eventId = uuidv7();
    const copy = copyPad(base.content);
    rememberSentCopy(eventId, copy);
    return { ...base, eventId, ...padCopyFields(copy) };
  };

  return {
    ...mutation,
    // Retry has its own mutation observer. Its shared bubble state is the
    // authority for whether this send still failed, not this observer's old
    // error after a successful Retry.
    isError: mutation.isError && clientStatus[mutation.variables?.eventId ?? '']?.status === 'failed',
    error: mutation.isError && clientStatus[mutation.variables?.eventId ?? '']?.status === 'failed' ? mutation.error : null,
    mutate: (input: SendMessageInput | string) => mutation.mutate(normalize(input)),
    mutateAsync: (input: SendMessageInput | string) => mutation.mutateAsync(normalize(input)),
  };
}

/**
 * Retry a previously-failed send. Picks up the marker content and
 * attachments off the failed bubble in cache, re-fires the POST with
 * the *same* event id so the same DOM node transitions failed → sending
 * → sent without an unmount.
 */
export function useRetrySend(sessionId: string) {
  const qc = useQueryClient();
  const copyPad = useScratchpadCopy(sessionId);
  const eventsKey = ['session', sessionId, 'events'] as const;
  const mutation = useMutation<ChatEventDTO, Error, { eventId: string; copy?: PadCopy }>({
    meta: { carriesInput: true },
    mutationFn: async ({ eventId, copy }) => {
      const events = qc.getQueryData<ChatEventDTO[]>(eventsKey) ?? [];
      const target = events.find((e) => e.id === eventId);
      if (!target) {
        throw new Error('Original message no longer in cache');
      }
      return sessionsApi.sendMessage(sessionId, target.content ?? '', {
        attachments: (target.attachments ?? undefined) as Attachment[] | undefined,
        eventId: target.id,
        // The copy taken when it was first sent, or, if the Home refused that
        // one as out of date, the one taken as Retry was pressed.
        ...padCopyFields(copy),
      });
    },
    onMutate: ({ eventId }) => {
      // Flip the failed bubble back to a sending state. The send
      // mutation's onSuccess will replace the row with the persisted
      // version once the POST resolves; SSE-driven content from the
      // agent flows in via the chat-events cache as usual.
      setClientStatus(qc, eventsKey, eventId, { status: 'sending' });
      const target = qc.getQueryData<ChatEventDTO[]>(eventsKey)?.find((e) => e.id === eventId);
      if (target) showStandInTitle(qc, sessionId, target, target.attachments);
    },
    onSuccess: (realEvent) => {
      qc.setQueryData<ChatEventDTO[]>(eventsKey, (prev) => {
        if (!prev) return prev;
        return prev.map((e) => (e.id === realEvent.id ? realEvent : e));
      });
      clearClientStatus(qc, eventsKey, realEvent.id);
      forgetSentCopy(realEvent.id);
      qc.invalidateQueries({ queryKey: trpc.sessions.sharedScratchpadGet.queryKey({ params: { id: sessionId }, query: { messageId: realEvent.id } }) });
      qc.invalidateQueries({ queryKey: ['session', sessionId] });
      qc.invalidateQueries({ queryKey: trpc.sessions.runtimeStatusGet.queryKey({ params: { id: sessionId! } }) });
    },
    onError: (err, { eventId }) => {
      setClientStatus(qc, eventsKey, eventId, {
        status: 'failed',
        error: err instanceof Error ? err.message : String(err),
      });
      refusedPadCopy(qc, eventId, err);
      const target = qc.getQueryData<ChatEventDTO[]>(eventsKey)?.find((e) => e.id === eventId);
      if (target) clearStandInTitle(qc, sessionId, target, target.attachments);
    },
  });
  const { mutate: rawMutate } = mutation;
  // The copy is settled as Retry is pressed: the first send's, or a fresh one
  // when there is none (the pad hadn't loaded, or the Home refused it).
  const mutate = useCallback((input: { eventId: string }) => {
    const events = qc.getQueryData<ChatEventDTO[]>(eventsKey) ?? [];
    const content = events.find((e) => e.id === input.eventId)?.content ?? '';
    let copy = sentCopyFor(input.eventId);
    if (!copy) {
      const fresh = copyPad(content);
      if (fresh && fresh !== 'loading') { copy = fresh; rememberSentCopy(input.eventId, fresh); }
    }
    rawMutate({ eventId: input.eventId, ...(copy ? { copy } : {}) });
  }, [qc, eventsKey, copyPad, rawMutate]);
  return { ...mutation, mutate };
}

/**
 * The Home refused a message's scratchpad copy as out of date. The copy is
 * dropped so the next press takes a fresh one, and the pad reloads so that
 * one is current (docs/scratchpad.md).
 */
function refusedPadCopy(qc: ReturnType<typeof useQueryClient>, eventId: string, error: unknown): void {
  if (!isScratchpadChangedRefusal(error)) return;
  forgetSentCopy(eventId);
  void qc.invalidateQueries({ queryKey: trpc.executions.scratchpadGet.pathKey() });
}

/**
 * Client-only status table for chat events. The DB doesn't carry a
 * "failed to send" column — it's transient UI state for optimistic
 * placeholders that never persisted. Stored in its own query cache so
 * the read side can subscribe without churning the events list.
 *
 * Keyed by event id. Cleared once the persisted row arrives.
 */
export interface ClientEventStatus {
  status: 'sending' | 'failed';
  error?: string;
}

const clientStatusKey = (sessionId: string) =>
  ['session', sessionId, 'client-status'] as const;

function setClientStatus(
  qc: ReturnType<typeof useQueryClient>,
  eventsKey: readonly unknown[],
  eventId: string,
  status: ClientEventStatus,
): void {
  const sessionId = (eventsKey[1] as string);
  qc.setQueryData<Record<string, ClientEventStatus>>(clientStatusKey(sessionId), (prev) => ({
    ...(prev ?? {}),
    [eventId]: status,
  }));
}

function clearClientStatus(
  qc: ReturnType<typeof useQueryClient>,
  eventsKey: readonly unknown[],
  eventId: string,
): void {
  const sessionId = (eventsKey[1] as string);
  qc.setQueryData<Record<string, ClientEventStatus>>(clientStatusKey(sessionId), (prev) => {
    if (!prev || !prev[eventId]) return prev;
    const next = { ...prev };
    delete next[eventId];
    return next;
  });
}

/** Subscribe to client-only status for a session's events. */
export function useClientEventStatus(sessionId: string | null): Record<string, ClientEventStatus> {
  const qc = useQueryClient();
  const key = clientStatusKey(sessionId ?? '');
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => qc.getQueryData<Record<string, ClientEventStatus>>(key) ?? {},
    enabled: !!sessionId,
    initialData: () => qc.getQueryData<Record<string, ClientEventStatus>>(key) ?? {},
  });
  return data ?? {};
}

export function useUpdateSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: {
      id: string;
      label?: string | null;
      executionLabel?: string | null;
      permissionMode?: PermissionMode;
      model?: string;
      modelVariant?: string | null;
      effort?: EffortLevel | null;
      serviceTier?: string | null;
      ultracode?: boolean;
      prNumber?: number | null;
    }) => sessionsApi.update(id, input),
    onSuccess: (data, input) => {
      if (input.model) void qc.invalidateQueries({ queryKey: trpc.harness.recentModelsGet.queryKey({}) });
      // `exact` matters here. Without it this prefix-matches every
      // `['session', id, …]` key, so renaming a chat or nudging the model
      // refetched the transcript, the file tree, the diff, the terminal
      // list, and every open file. This endpoint only ever writes columns
      // on the session row itself, so the row is all that needs refreshing.
      qc.invalidateQueries({ queryKey: SESSION_KEY(data.id), exact: true });
      void qc.invalidateQueries({ queryKey: trpc.sessions.runtimeStatusGet.queryKey({ params: { id: data.id } }) });
      // `prNumber` is patchable here and the PR read is worktree-scoped.
      qc.invalidateQueries({ queryKey: [...worktreeScopeFromCache(qc, data.id), 'pr'] });
      invalidateWorkspaceViews(qc);
    },
  });
}

const PENDING_INPUT_KEY = (id: string | null) => ['session', id, 'pending-input'] as const;

/** Whether a chat has another request waiting, once one has been answered. */
export function stillWaiting(qc: QueryClient, id: string): boolean {
  return !!qc.getQueryData<PendingInput[]>(PENDING_INPUT_KEY(id))?.length;
}

/**
 * Permission/question requests waiting on the user. The list is pushed
 * via `useSessionStream` whenever the executor's pending-input store
 * mutates — register/resolve/reject all publish to the bus. Snapshot
 * fires on mount + focus as a fallback. Pending state lives in process
 * memory; on server restart this returns [] and the agent's awaiting
 * promise is gone with it.
 */
export function usePendingInput(id: string | null) {
  return useQuery({
    queryKey: PENDING_INPUT_KEY(id),
    queryFn: () => sessionsApi.pendingInput(id!),
    enabled: !!id,
  });
}

export function useResolvePendingInput(sessionId: string) {
  const qc = useQueryClient();
  const place = useAnswerPlace();
  return useMutation({
    mutationFn: ({ requestId, body }: { requestId: string; body: ResolvePendingBody }) =>
      sessionsApi.resolvePendingInput(sessionId, requestId, body),
    onSuccess: async (_data, { requestId, body }) => {
      if (body.enableAutoMode) void qc.invalidateQueries({ queryKey: SESSION_KEY(sessionId), exact: true });
      if (!place) return;
      // Whether it was the last one waiting. A Board card has no stream to say so, and one may have come in since.
      await qc.invalidateQueries({ queryKey: PENDING_INPUT_KEY(sessionId) });
      qc.setQueryData<PendingInput[]>(PENDING_INPUT_KEY(sessionId), (prev) => prev?.filter((one) => one.requestId !== requestId));
      place.onAnswered(sessionId, 'request');
    },
    // Both the overlay disappearance (pending_input publish from
    // resolveRequest) and the resulting transcript event (publishChatEvent
    // from the response-write path) come through the SSE stream where the
    // chat itself is open.
  });
}

export interface SessionMeta {
  model: ModelInfo | null;
  /** Tokens consumed by the most recent turn's input message. */
  lastInputTokens: number | null;
  /** Tokens consumed by the most recent turn's output. */
  lastOutputTokens: number | null;
  /** lastInputTokens / model.contextWindow as a 0..1 fraction. */
  contextUsedFraction: number | null;
}

/**
 * Derive composer-display metadata from chat_events. Reads the most
 * recent `system` event for the model id and the most recent `result`
 * event for token usage. Model id comes from agentex's StreamEvent
 * (`event.model`); usage comes from `event.usage` on the result.
 *
 * Fraction is computed off `input_tokens` because that's "how full is
 * the context window right now" (output tokens are billed but don't
 * count against context). When the model id resolves to a registered
 * cap (Opus 4.7 = 1M, Sonnet 4.6 = 1M, etc.), we surface the percentage;
 * unknown models hide it.
 */
export function useSessionMeta(sessionId: string | null): SessionMeta {
  const { data: events } = useSessionEvents(sessionId);
  return useMemo(() => deriveSessionMeta(events ?? []), [events]);
}

function deriveSessionMeta(events: ChatEventDTO[]): SessionMeta {
  let modelId: string | null = null;
  let lastInputTokens: number | null = null;
  let lastOutputTokens: number | null = null;

  // Walk newest-first; first hits win. Result events carry usage.
  // System events carry the active model id.
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    // `rawUsage` / `rawModel` are lifted out of `raw` server-side so the
    // provider payload never has to reach the browser just to read two
    // fields. See lib/api/dto/chat-event.ts.
    if (lastInputTokens == null && ev.source === 'result') {
      const usage = ev.rawUsage as
        | Record<string, { input_tokens?: number; output_tokens?: number } | number | undefined>
        | undefined;
      if (usage) {
        // Claude shape: usage.{ model_id }.input_tokens. Codex shape:
        // usage.input_tokens directly. Try both.
        let input = 0;
        let output = 0;
        for (const v of Object.values(usage)) {
          if (typeof v === 'object' && v) {
            input += v.input_tokens ?? 0;
            output += v.output_tokens ?? 0;
          }
        }
        if (input === 0 && typeof (usage as { input_tokens?: number }).input_tokens === 'number') {
          input = (usage as { input_tokens: number }).input_tokens;
          output = (usage as { output_tokens?: number }).output_tokens ?? 0;
        }
        if (input > 0) {
          lastInputTokens = input;
          lastOutputTokens = output;
        }
      }
    }
    if (modelId == null && ev.source === 'system') {
      if (ev.rawModel) modelId = ev.rawModel;
    }
    if (lastInputTokens != null && modelId != null) break;
  }

  const model = resolveModelInfo(modelId);
  const contextUsedFraction =
    model && model.contextWindow > 0 && lastInputTokens != null
      ? Math.min(1, lastInputTokens / model.contextWindow)
      : null;

  return { model, lastInputTokens, lastOutputTokens, contextUsedFraction };
}

/**
 * "Is this turn running" flag. Pushed by `useSessionStream` whenever
 * the executor flips `runningSessions` (dispatch start, dispatch end,
 * close). Snapshot fires on mount + focus as a fallback if the stream
 * is unavailable.
 *
 * Survives reloads: if a turn was running when the user closed the tab
 * and they reopen mid-stream, the SSE connect-time `runtime` frame
 * seeds the indicator immediately. While either runtime axis is active,
 * a low-frequency poll provides a fallback if SSE disconnects after an
 * optimistic send or before a terminal edge.
 *
 * Changing a message stops the turn it was in and starts another. It reads as
 * working all the way through, from Send on.
 */
export function useRuntimeStatus(id: string | null) {
  const edit = usePendingEdit(id);
  return useQuery({
    select: edit ? (status: SessionRuntimeStatus) => withRunningStatus({ ...status, running: false }, true) : undefined,
    queryKey: trpc.sessions.runtimeStatusGet.queryKey({ params: { id: id! } }),
    queryFn: ({ signal }) => sessionsApi.runtimeStatus(id!, { signal }),
    enabled: !!id,
    refetchInterval: (query) => hasRuntimeActivity(query.state.data) ? 5_000 : false,
  });
}

/**
 * Live WIP read against the source repo of a session's workspace. Fires
 * once when `enabled` flips true (after the worktree is provisioned and
 * the banner mounts). No interval — WIP is a snapshot for the prompt;
 * if the user dismisses the banner and reopens the session, a re-fetch
 * surfaces whatever's there now.
 */
export function useSessionWip(id: string | null, enabled: boolean) {
  const scope = useWorktreeScope(id);
  return useQuery({
    queryKey: worktreeKey(scope, id, 'wip'),
    queryFn: () => sessionsApi.wip(id!),
    enabled: !!id && !!scope && enabled,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
}

export function useApplyWip(id: string) {
  const qc = useQueryClient();
  return useMutation<WipApplyResult, Error, 'copy' | 'move'>({
    mutationFn: (action) => sessionsApi.applyWip(id, action),
    onSuccess: () => {
      // The worktree's working tree just changed — repaint diff/status.
      invalidateWorktree(qc, id);
    },
  });
}

/**
 * User-pressable Resync — the deterministic recovery fallback for when
 * the per-send / per-view / sweep auto-checks haven't healed a session
 * the user perceives as stuck. Force-closes the cached AgentSession,
 * force-reconciles, bypasses the orphan redispatch throttle.
 *
 * Invalidates events + runtime so any state the resync just changed
 * repaints immediately.
 */
export function useResyncSession(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => sessionsApi.resync(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['session', id, 'events'] });
      qc.invalidateQueries({ queryKey: trpc.sessions.runtimeStatusGet.queryKey({ params: { id: id! } }) });
      qc.invalidateQueries({ queryKey: ['session', id, 'pending-input'] });
      qc.invalidateQueries({ queryKey: ['sessions', 'rail'] });
    },
  });
}

/**
 * Flip an imported chat from read-only mirror to live. Invalidates the session
 * row so the composer unlocks the moment the server confirms, and the events
 * list so the reconcile that follows repaints.
 */
export function useTakeOverImport(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => sessionsApi.takeOverImport(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['session', id] });
      qc.invalidateQueries({ queryKey: trpc.sessions.runtimeStatusGet.queryKey({ params: { id: id! } }) });
      qc.invalidateQueries({ queryKey: ['session', id, 'events'] });
      qc.invalidateQueries({ queryKey: ['sessions', 'rail'] });
    },
  });
}

/**
 * User-pressable Restart — recycle the agent's CLI subprocess without
 * losing the conversation. Force-closes the cached process so the next
 * send spawns a fresh one that `--resume`s the transcript. Use to pick up
 * an in-place CLI upgrade or clear a process's working memory. Unlike
 * Resync it neither replays the transcript nor re-fires messages.
 *
 * Invalidate runtime-status so the "working" pill clears immediately (the
 * close flips the in-memory running flag off).
 */
export function useRestartSession(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => sessionsApi.restart(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: trpc.sessions.runtimeStatusGet.queryKey({ params: { id: id! } }) });
      qc.invalidateQueries({ queryKey: ['session', id, 'pending-input'] });
    },
  });
}

export function useInterruptSession(id: string) {
  return useMutation({
    mutationFn: () => sessionsApi.interrupt(id),
    // Stream pushes both: the aborted `result` event (publishChatEvent
    // from the executor's onEvent) and the runtime flip (publishRuntime
    // when `dispatch`'s finally block runs setRunning(false)).
  });
}

/**
 * Stop one background task (a backgrounded shell/server or async subagent).
 * The kill is async: the task's terminal `task_updated`/`task_notification`
 * arrives on the event stream, which re-derives the background-tasks list — so
 * no manual cache surgery here. `{ stopped: false }` is a normal outcome
 * (provider lacks per-task stop, or the task already ended).
 */
export function useStopBackgroundTask(id: string) {
  return useMutation({
    mutationFn: (taskId: string) => sessionsApi.stopTask(id, taskId),
  });
}

// ─── Picker / References / Scratchpad ─────────────────────────

/**
 * Resolved task + note lookups for transcript chip rendering. Cached
 * per-session; refetches when the events query invalidates (so new
 * mentions show up after a turn).
 */
export function useSessionEntities(id: string | null) {
  return useQuery({
    queryKey: ['session', id, 'entities'] as const,
    queryFn: () => sessionsApi.entities(id!),
    enabled: !!id,
    staleTime: 30_000,
  });
}

/**
 * One search of the composer's `@` picker (tasks and notes across the home).
 * The picker fetches through these with `fetchQuery`, so repeating a search
 * reads the cache and a search in flight is shared.
 */
export function pickerQueryOptions(id: string, search: MentionEntitySearch) {
  const q = search.q.trim();
  return queryOptions({
    queryKey: ['session', id, 'picker', q, search.kind ?? 'any', search.limit] as const,
    queryFn: ({ signal }) => sessionsApi.picker(id, { q, kind: search.kind, limit: search.limit, signal }),
    // Stale-but-cheap is fine. A new task shows up within seconds.
    staleTime: 15_000,
  });
}

/**
 * Keeps one picker search warm (the bare `@` list) while the composer is
 * mounted, so typing `@` opens without a round trip.
 */
export function usePicker(id: string | null, search: MentionEntitySearch) {
  return useQuery({ ...pickerQueryOptions(id ?? '', search), enabled: !!id });
}

/**
 * The execution's Notes & tasks view, a page at a time. The server orders
 * the three sections (in this chat, in this agent, everything else) and
 * runs the search over the whole home, so each search is its own list that
 * only ever appends pages. The rows on screen stay while a new search loads.
 * With no search this is also where the panel's "N linked" count comes
 * from (`pages[0].counts.inChat`), sharing the first page with the view.
 */
export function useSessionReferences(id: string | null, q = '') {
  const search = q.trim();
  return useInfiniteQuery({
    queryKey: ['session', id, 'references', search] as const,
    queryFn: ({ pageParam, signal }) => sessionsApi.references(id!, { q: search, cursor: pageParam, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: !!id,
    staleTime: 10_000,
    // Only across searches in the same chat. Another chat's rows would claim
    // to be "in this chat" until the fetch landed.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === id ? keepPreviousData(previous) : undefined,
  });
}

export function usePinSessionRef(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { entityType: 'task' | 'note' | 'area'; entityId: string }) =>
      sessionsApi.pinRef(id, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['session', id, 'references'] });
    },
  });
}

export function useUnpinSessionRef(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { entityType: 'task' | 'note' | 'area'; entityId: string }) =>
      sessionsApi.unpinRef(id, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['session', id, 'references'] });
    },
  });
}
