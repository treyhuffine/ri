import { apiErrorText } from '@/lib/api/client';
import { trpc, trpcClient } from '@/lib/trpc/client';
import type { RouterInputs, RouterOutputs } from '@/lib/trpc/router';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useStartWithDraft, type ReplacementChat } from '@/hooks/use-replacement-chat';
import { mainChatKey } from '@/lib/query/session-keys';
export { mainChatKey } from '@/lib/query/session-keys';

/**
 * Main chats (docs/agents-view-spec.md §4): the app's main chat (scope
 * `null`, served by `/api/coordinator-chat`) and each agent's main chat
 * (scope = its workspace id, served by `/api/workspaces/:id/chat`). One
 * current chat per scope. GET has ensure semantics, so `data.session` is
 * always present once loaded.
 */
export type MainChatScope = string | null;

export type MainChatHistoryEntry = RouterOutputs['coordinatorChat']['historyGet']['sessions'][number];

/** Optional provider/model for a fresh chat: the composer's "switch provider". */
export type NewMainChatOptions = NonNullable<RouterInputs['coordinatorChat']['create']['body']>;

export const mainChatHistoryKey = (scope: MainChatScope) =>
  scope === null ? (['coordinator-chat', 'history'] as const) : (['agent-chat', scope, 'history'] as const);

/** The scope's current chat, created on first load. */
export function useMainChat(scope: MainChatScope, enabled = true) {
  return useQuery({
    queryKey: mainChatKey(scope),
    queryFn: () => scope === null ? trpcClient.coordinatorChat.list.query({}) : trpcClient.workspaces.chatGet.query({ params: { id: scope } }),
    enabled,
    staleTime: 30_000,
  });
}

/**
 * Start a fresh chat in the scope: the current one is archived (its harness
 * process closed) and a new one created. Used by "New chat", the composer's
 * provider switch, and mode switches.
 */
export function useNewMainChat(scope: MainChatScope) {
  const qc = useQueryClient();
  const withDraft = useStartWithDraft();
  return useMutation({
    mutationFn: (opts: NewMainChatOptions & ReplacementChat | void) => {
      const { draft, ...choice } = opts ?? {};
      return withDraft(createMainChat(scope, choice), draft);
    },
    onError: (error, opts) => {
      toast.error('Could not start a new chat', { description: apiErrorText(error) });
      refreshMainChatRecovery(qc, scope, opts?.sourceChatId);
    },
    onSuccess: (data) => switchToMainChat(qc, scope, data),
  });
}

/** Archive the scope's current chat and create a fresh one, without switching to it yet. */
export function createMainChat(scope: MainChatScope, opts: NewMainChatOptions) {
  return scope === null
    ? trpcClient.coordinatorChat.create.mutate({ body: opts })
    : trpcClient.workspaces.chatNewPost.mutate({ params: { id: scope }, body: opts });
}

/**
 * Show a chat `createMainChat` made as the scope's current one. A read of the
 * current chat already in flight (a refetch after the home was briefly
 * unreachable, a window refocus) started before the old chat was archived,
 * and would land after this and bring it back, so it's cancelled first.
 */
export async function switchToMainChat(
  qc: QueryClient,
  scope: MainChatScope,
  data: Awaited<ReturnType<typeof createMainChat>>,
): Promise<void> {
  await qc.cancelQueries({ queryKey: mainChatKey(scope), exact: true });
  qc.setQueryData(mainChatKey(scope), data);
  void qc.invalidateQueries({ queryKey: mainChatHistoryKey(scope) });
}

/** Past and current chats in the scope, newest activity first. */
export function useMainChatHistory(scope: MainChatScope, enabled: boolean) {
  return useQuery({
    queryKey: mainChatHistoryKey(scope),
    queryFn: () => scope === null ? trpcClient.coordinatorChat.historyGet.query({}) : trpcClient.workspaces.chatHistoryGet.query({ params: { id: scope } }),
    enabled,
  });
}

/**
 * Resume a past chat: it becomes the current one (the previous current one
 * is archived). The harness picks the conversation back up on the next send.
 */
export function useResumeMainChat(scope: MainChatScope) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) =>
      scope === null ? trpcClient.coordinatorChat.resumePost.mutate({ body: { sessionId } }) : trpcClient.workspaces.chatResumePost.mutate({ params: { id: scope }, body: { sessionId } }),
    onError: error => {
      toast.error('Could not resume this chat', { description: apiErrorText(error) });
      refreshMainChatRecovery(qc, scope);
    },
    onSuccess: async (data) => {
      await switchToMainChat(qc, scope, data);
      // The resumed chat's row changed (status flip), so refresh its query
      // and the transcript view picks it up immediately.
      void qc.invalidateQueries({ queryKey: ['session', data.session.id] });
    },
  });
}

/** Controls can live in separate hook instances or show a pinned past chat. */
function refreshMainChatRecovery(qc: QueryClient, scope: MainChatScope, sourceChatId?: string) {
  const current = qc.getQueryData<Awaited<ReturnType<typeof createMainChat>>>(mainChatKey(scope))?.session;
  for (const id of new Set([current?.id, sourceChatId])) {
    if (id) void qc.invalidateQueries({ queryKey: trpc.sessions.runtimeStatusGet.queryKey({ params: { id } }) });
  }
}
