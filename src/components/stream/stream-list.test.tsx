/** What a capture's row says and offers while Ri reads it, and after. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { StreamList } from './stream-list';

const mocks = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('@/hooks/use-stream', () => {
  const mutation = () => ({ mutate: () => {}, isPending: false });
  return {
    useStream: () => ({ data: mocks.items, isLoading: false, error: null }), useProposedDecisions: () => ({ data: [] }),
    useTriageDecide: mutation, useReopenStream: mutation, useRetryStream: mutation, useStartTriageSweep: mutation,
  };
});
vi.mock('@/contexts/dashboard-context', () => ({ useDashboard: () => ({ theme: 'light', openTask() {}, openNote() {} }) }));
vi.mock('./stream-triage', () => ({ StreamTriage: () => null }));
vi.mock('./stream-digest', () => ({ StreamDigest: () => null }));
vi.mock('./stream-toolbar', () => ({ StreamToolbar: () => null }));
vi.mock('./promote-actions', () => ({ TaskActions: () => 'Make it a task', NoteActions: () => 'Make it a note' }));

function row(rawText: string, minutesAgo = 0) {
  mocks.items = [{ id: 'photo', rawText, source: 'capture', media: 'image', status: 'pending', attachments: [], outcomes: [], createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString() }];
  const html = renderToStaticMarkup(createElement(StreamList));
  return { says: /Saved\. Reading it[^<]*/.exec(html)?.[0] ?? null, sorts: html.includes('Make it a task') && html.includes('Keep as a thought'), retries: html.includes('Try reading it again') };
}

it('waits for the words before it offers to sort a photo, and offers another try only when it needs one', () => {
  const pending = '[Images, extraction pending]\n\n![garden](/api/attachments/garden.png)';
  expect(row(pending)).toEqual({ says: 'Saved. Reading it now.', sorts: false, retries: false });
  expect(row(pending, 10)).toEqual({ says: 'Saved. Reading it needs another try.', sorts: false, retries: true });
  expect(row(pending.replace('pending', 'failed'))).toEqual({ says: 'Saved. Reading it needs another try.', sorts: false, retries: true });
  expect(row('A plan of six beds')).toEqual({ says: null, sorts: true, retries: false });
});
