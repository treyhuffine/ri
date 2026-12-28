'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { skipToken, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { trpc } from '@/lib/trpc/client';
import { documentSaves } from '@/lib/client/document-saves';
import { ScratchpadSaver, SCRATCHPAD_DRAFT_KEY, type ScratchpadSaveResult, type StoredScratchpad } from '@/lib/client/scratchpad-saver';
import { padCopyForSend, registerWorkstreamPad, type PadCopy } from '@/lib/client/workstream-pad-savers';
import { sessionKey } from '@/lib/query/session-keys';
import { useHomeStorageScope } from '@/components/home/home-context';
import { homeStorageIdentity } from '@/lib/home/document-scope';

/** Another device's writes show up within this long while the pad is open, and at once on coming back to the window. */
const REFRESH_MS = 30_000;

/**
 * The scratchpad's text and its saver for one open editor (docs/scratchpad.md).
 * The saver owns what the editor shows. The query only tells it what the
 * server holds now, so a refetch never replaces typing that isn't sent.
 */
export function useScratchpad() {
  const query = useQuery({
    ...trpc.scratchpad.get.queryOptions(),
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: REFRESH_MS,
  });
  // mutateAsync belongs to the mutation's observer, the same function on every render.
  const { mutateAsync } = useMutation(trpc.scratchpad.save.mutationOptions({ meta: { carriesInput: true } }));
  return usePadSaver(query, (input) => mutateAsync(input) as Promise<ScratchpadSaveResult>, SCRATCHPAD_DRAFT_KEY);
}

/**
 * A workstream's pad, shared by every chat tab in it (docs/scratchpad.md, "A
 * workstream's pad"), with the same saver as the personal pad: typing kept in
 * the browser until it's saved, retries, and a merge when another tab, device
 * or team member wrote in between. Unsent typing is kept per workstream, and
 * on a team's Home per member, so one person's unsent typing never comes back
 * under another's sign-in on the same browser.
 */
export function useWorkstreamScratchpad(executionId: string) {
  const qc = useQueryClient();
  const scope = useHomeStorageScope();
  const options = trpc.executions.scratchpadGet.queryOptions({ params: { id: executionId } });
  const query = useQuery({ ...options, staleTime: 0, refetchOnWindowFocus: true, refetchInterval: REFRESH_MS });
  const { mutateAsync } = useMutation(trpc.executions.scratchpadPut.mutationOptions({
    meta: { carriesInput: true },
    // What's stored now, for the readers of the same query (the panel's dot,
    // a transcript chip's preview). Not a refetch: the saver already has it.
    onSuccess: (result) => { qc.setQueryData(options.queryKey, result.record); },
  }));
  const pad = usePadSaver(
    query,
    ({ body, base }) => mutateAsync({ params: { id: executionId }, body: { body, base } }),
    workstreamPadDraftKey(executionId, scope),
  );
  const { saver } = pad;
  useEffect(() => registerWorkstreamPad(executionId, saver), [executionId, saver]);
  return pad;
}

/** The browser key a workstream pad keeps unsent typing under: per Home and member on a team's Home. */
function workstreamPadDraftKey(executionId: string, scope: { homeId: string; viewerId: string } | null): string {
  return homeStorageIdentity(`${SCRATCHPAD_DRAFT_KEY}:execution:${executionId}`, scope);
}

/**
 * Take what a message shares for `@scratchpad`, synchronously, when the
 * person presses Send or Queue (`padCopyForSend`). The returned function
 * reads the chat's workstream from the session cache.
 */
export function useScratchpadCopy(sessionId: string) {
  const qc = useQueryClient();
  const scope = useHomeStorageScope();
  return useCallback((content: string) => takePadCopy(qc, sessionId, scope, content), [qc, scope, sessionId]);
}

/**
 * `useScratchpadCopy`'s work, outside React. 'loading' until the chat and its
 * pad have loaded in this window, and it starts that load, so pressing Send a
 * moment later works wherever the message box is (a chat beside its agent
 * shows no pad, so nothing else loads it). A chat with no workstream has no
 * pad: its message shares none.
 */
export function takePadCopy(
  qc: QueryClient,
  sessionId: string,
  scope: { homeId: string; viewerId: string } | null,
  content: string,
): PadCopy | 'loading' | undefined {
  if (!content.includes('[[scratchpad]]')) return undefined;
  const session = qc.getQueryData<{ executionId?: string | null }>(sessionKey(sessionId));
  if (!session) return 'loading';
  const executionId = session.executionId ?? null;
  if (!executionId) return undefined;
  const options = trpc.executions.scratchpadGet.queryOptions({ params: { id: executionId } });
  const loaded = qc.getQueryData(options.queryKey);
  const copy = padCopyForSend(content, { executionId, draftKey: workstreamPadDraftKey(executionId, scope), loaded });
  if (copy === 'loading') void qc.prefetchQuery(options);
  return copy;
}

/** What a workstream's pad holds, for places that only read it. Null before anything was written. */
export function useWorkstreamScratchpadText(executionId: string | null): string | null {
  const { data } = useQuery({
    ...trpc.executions.scratchpadGet.queryOptions(executionId ? { params: { id: executionId } } : skipToken),
    staleTime: REFRESH_MS,
  });
  return data?.body ?? null;
}

function usePadSaver(
  query: { data: StoredScratchpad | null | undefined; error: unknown; refetch: () => Promise<unknown> },
  write: (input: { body: string; base: string }) => Promise<ScratchpadSaveResult>,
  draftKey: string,
) {
  const [saver] = useState(() => new ScratchpadSaver(write, () => window.localStorage, draftKey));
  const snapshot = useSyncExternalStore(saver.subscribe, saver.snapshot, saver.snapshot);

  useEffect(() => {
    if (query.data !== undefined) saver.observe(query.data);
  }, [saver, query.data]);

  // Coming back from another app leaves the page visible, so the query's own
  // refetch (on visibility) misses it. A pad you return to should be current.
  const { refetch } = query;
  useEffect(() => {
    const onFocus = () => { void refetch(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refetch]);

  // Leaving the page, a version reload or quitting the desktop app waits on
  // what's unsent here, like a note's body. Closing the pad sends it.
  useEffect(() => {
    const unregister = documentSaves.register(saver);
    const detach = saver.attach();
    return () => { unregister(); detach(); };
  }, [saver]);

  return { saver, snapshot, loadError: snapshot.ready ? null : query.error, retry: () => void refetch() };
}
