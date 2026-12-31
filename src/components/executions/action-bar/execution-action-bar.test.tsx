import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { TipProvider } from '@/components/ui/tip';
import { AnswerPlaceProvider } from '@/contexts/answered-context';
import type { WorkspaceRecord } from '@/db/types';
import type { ChatSessionWithExecution } from '@/lib/api/dto/records';
import { ExecutionActionBar } from './execution-action-bar';

const archiveHook = vi.hoisted(() => vi.fn((says: boolean) => ({ archive: vi.fn(), isPending: false, says })));
vi.mock('@/hooks/use-archive-execution', () => ({ useArchiveWithUndo: archiveHook }));
const action = vi.hoisted(() => ({ isPending: false, mutate: () => {} }));
vi.mock('@/hooks/use-execution-actions', () => ({
  useExecutionActions: () => ({
    state: { kind: 'prMerged', prNumber: 12, prUrl: 'https://example.com/pull/12' }, base: null, openablePr: null,
    push: action, pullBase: action, pullUpstream: action, retrySetup: action, resolveConflicts: action,
  }),
  useHelpWithError: () => vi.fn(),
  useSessionPr: () => ({ data: undefined }),
}));
vi.mock('./pull-watch-chip', () => ({ PullWatchChip: () => null }));
vi.mock('../error-modal', () => ({ ErrorModal: () => null }));

beforeEach(() => archiveHook.mockClear());

const bar = (
  <QueryClientProvider client={new QueryClient()}>
    <TipProvider>
      <ExecutionActionBar session={{ id: 'chat' } as ChatSessionWithExecution} workspace={{ isGit: true } as WorkspaceRecord} fit />
    </TipProvider>
  </QueryClientProvider>
);

it('offers a way back from Archive over Board, where the next chat takes its place, and nowhere else', () => {
  expect(renderToStaticMarkup(bar)).toContain('Archive');
  expect(archiveHook).toHaveBeenLastCalledWith(false);
  expect(renderToStaticMarkup(<AnswerPlaceProvider value={{ sentFrom: 'board_chat', onAnswered: () => {} }}>{bar}</AnswerPlaceProvider>)).toContain('Archive');
  expect(archiveHook).toHaveBeenLastCalledWith(true);
});
