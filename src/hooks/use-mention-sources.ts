'use client';

import { useCallback, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useChatCapabilities } from '@/components/chat-ui/chat-capabilities';
import type { IssueMentionItem, PrMentionItem } from '@/components/chat/editor/github-refs/types';
import { chatPullMentions } from '@/components/chat/editor/github-refs/chat-pulls';
import { ENTITY_PREVIEW_LIMIT } from '@/components/chat/editor/mention-menu/ranking';
import type { FileMentionItem, ReferenceFolderMentionItem, SearchMentionEntities } from '@/components/chat/editor/mention-menu/types';
import { useHomeStorageScope } from '@/components/home/home-context';
import { useAttachedChanges } from '@/hooks/use-code-review';
import { useConversationAudience } from '@/hooks/use-conversation-audience';
import { pickerQueryOptions, usePicker, useSession, useSessionEvents, useSessionTree } from '@/hooks/use-execution';
import { useOpenablePr } from '@/hooks/use-execution-actions';
import { useIssueList } from '@/hooks/use-issues';
import { usePrList } from '@/hooks/use-prs';
import { useLoadReferenceTree, useSessionReferenceFolders } from '@/hooks/use-reference-folders';
import { useWorkstreamScratchpadText } from '@/hooks/use-scratchpad';
import { useMentionAgents } from '@/hooks/use-workspaces';
import { recentPrCandidates } from '@/lib/executions/pr-candidates';

/**
 * What `@` offers in a chat, as `ChatInputEditor`'s own props: its message box
 * and a message edited in place. The reads go through the query cache, so the
 * second editor on a page asks for nothing again.
 */
export function useMentionSources(sessionId: string) {
  const { data: externalConversation } = useConversationAudience(sessionId || null);
  const storageScope = useHomeStorageScope();
  const chatCapabilities = useChatCapabilities();
  const queryClient = useQueryClient();

  // Worktree files/folders → @-mention items. Same data the file tree
  // shows, transformed into the lighter shape the popup needs.
  const treeQuery = useSessionTree(sessionId);
  const mentionFiles = useMemo<FileMentionItem[]>(
    () =>
      (treeQuery.data?.entries ?? []).map((e) => ({
        path: e.path,
        name: e.name,
        kind: e.kind,
      })),
    [treeQuery.data?.entries],
  );

  // Tasks + notes for the @-picker: a server search over the whole home
  // per query, this chat's and this agent's first. Searches go through the
  // query cache, and the bare `@` list stays warm so the picker opens
  // without a round trip.
  usePicker(sessionId, { q: '', limit: ENTITY_PREVIEW_LIMIT });
  const searchMentionEntities = useCallback<SearchMentionEntities>(
    async (search) => {
      if (!sessionId) return { tasks: [], notes: [], totals: { tasks: 0, notes: 0 } };
      const data = await queryClient.fetchQuery(pickerQueryOptions(sessionId, search));
      return {
        tasks: data.tasks.map((t) => ({ kind: 'task', id: t.id, title: t.title, status: t.status })),
        notes: data.notes.map((n) => ({ kind: 'note', id: n.id, title: n.title })),
        totals: data.totals,
      };
    },
    [sessionId, queryClient],
  );

  // Reference folders → `@`-picker items (docs/reference-folders-spec.md).
  // Linked folders outside the worktree the agent already knows about;
  // picking one drills the picker into it rather than inserting a chip.
  const referenceFoldersQuery = useSessionReferenceFolders(sessionId);
  const mentionReferenceFolders = useMemo<ReferenceFolderMentionItem[]>(
    () =>
      (referenceFoldersQuery.data?.referenceFolders ?? []).map((r) => ({
        kind: 'reference',
        id: r.id,
        alias: r.alias,
        absolutePath: r.absolutePath,
        exists: r.exists,
        browsable: r.browsable,
      })),
    [referenceFoldersQuery.data?.referenceFolders],
  );
  const loadReferenceTree = useLoadReferenceTree();

  // Agents → `@`-picker items, from the rail's own list. Offered only where
  // chats can reach each other: a team chat has no coordination.
  const mentionAgents = useMentionAgents(chatCapabilities.coordination !== false);
  // `@scratchpad` names the workstream's pad, so only a chat in one offers it.
  const session = useSession(sessionId || null).data;
  const executionId = session?.executionId ?? null;
  const attached = useAttachedChanges(!storageScope && !externalConversation ? sessionId : null);
  const linked = useOpenablePr(!storageScope && !externalConversation && session?.prNumber ? session : undefined);
  const mentionScratchpad = !!executionId;
  // The pad `@scratchpad` shares is taken from what this window has loaded,
  // so the message box loads it wherever it is (a chat beside its agent shows
  // no pad, so nothing else would).
  useWorkstreamScratchpadText(executionId);

  // Reuse the GitHub list already loaded for @#. Other repositories and
  // offline handoffs can still be referenced by their canonical URL.
  const { data: sessionEvents } = useSessionEvents(sessionId || null);
  const recent = useMemo(() => {
    if (storageScope || externalConversation) return [];
    // Only explicit GitHub links identify a repository. A bare # could be an issue.
    return recentPrCandidates(sessionEvents ?? [], { links: true }).flatMap(({ repo, number }) =>
      repo ? [{ repo, number }] : []);
  }, [sessionEvents, storageScope, externalConversation]);
  const prListQuery = usePrList(sessionId);
  const prs = useMemo<PrMentionItem[]>(
    () => chatPullMentions(prListQuery.data?.prs ?? [], [...recent, ...(attached.data ?? [])], linked?.url),
    [prListQuery.data?.prs, attached.data, recent, linked?.url],
  );
  const issueListQuery = useIssueList(sessionId);
  const issues = useMemo<IssueMentionItem[]>(
    () =>
      (issueListQuery.data?.issues ?? []).map((i) => ({
        number: i.number,
        title: i.title,
        state: i.state,
        url: i.url,
        updatedAt: i.updatedAt,
      })),
    [issueListQuery.data?.issues],
  );

  return { mentionFiles, searchMentionEntities, mentionReferenceFolders, loadReferenceTree, mentionAgents, mentionScratchpad, prs, issues };
}
