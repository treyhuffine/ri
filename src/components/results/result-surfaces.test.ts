import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkResultRecord } from '@/db/types';

const state = vi.hoisted(() => ({ enabled: false, current: [] as WorkResultRecord[], history: [] as WorkResultRecord[], pages: [] as WorkResultRecord[][] }));
const lists = vi.hoisted(() => ({ query: vi.fn(), pages: vi.fn() }));
vi.mock('@/hooks/use-results', () => ({
  useResultCapabilities: () => ({ data: { handoffsEnabled: state.enabled } }),
  useResults: (input: { includeSuperseded?: boolean }) => { lists.query(input); return { data: input.includeSuperseded ? state.history : state.current }; },
  useInfiniteResults: (input: unknown) => { lists.pages(input); return { data: { pages: state.pages }, isPending: false, error: null }; },
}));
vi.mock('@/components/chat-ui/handoffs/result-renderer', () => ({ ResultRenderer: () => createElement('span', null, 'Shared handoff renderer') }));
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/contexts/dashboard-context', () => ({ useDashboard: () => ({ theme: 'light', themePreference: 'light', setThemePreference: vi.fn(), openAreasList: vi.fn() }) }));
vi.mock('@/components/tasks/task-list', () => ({ TaskList: () => null }));
vi.mock('@/components/notes/note-list', () => ({ NoteList: () => null }));
vi.mock('@/components/stream/stream-list', () => ({ StreamList: () => null }));
vi.mock('@/components/calendar/calendar-panel', () => ({ CalendarPanel: () => null }));
import { ResultList } from './result-list';
import { TaskResults } from './task-results';
import { MobileMoreView } from '@/components/mobile/mobile-more-view';
import { SAVED_RESULTS_COMMAND, PALETTE_COMMANDS } from '@/constants/commands';
import { resultListTitle, uniqueResultPages } from './result-list-presentation';

const result = { id: 'taskless-pruned', title: 'Retained research', body: 'Original durable body', createdAt: '2026-10-07', sourceChatSessionId: null, sourceExecutionId: null, supersedesId: null, attachments: [] } as unknown as WorkResultRecord;
beforeEach(() => { vi.clearAllMocks(); state.enabled = false; state.current = []; state.history = []; state.pages = []; });
afterEach(() => vi.unstubAllGlobals());

describe('saved result rediscovery', () => {
  it('reads taskless source-deleted work with gates off and defaults to current snapshots', () => {
    state.pages = [[result]];
    const html = renderToStaticMarkup(createElement(ResultList));
    expect(html).toContain('Retained research');
    expect(html).toContain('/results/taskless-pruned');
    expect(html).toContain('Filter results');
    expect(html).toContain('aria-pressed="false"');
    expect(lists.pages).toHaveBeenCalledWith(expect.objectContaining({ includeSuperseded: false }));
  });
  it('marks the versions a newer one replaced', () => {
    state.pages = [[{ ...result, id: 'newer', supersedesId: 'taskless-pruned' }, result]];
    const html = renderToStaticMarkup(createElement(ResultList, { initialHistory: true }));
    expect(html).toContain('/results/taskless-pruned');
    expect(html.split('Replaced by a newer one')).toHaveLength(2);
    expect(html).toContain('aria-pressed="true"');
    expect(lists.pages).toHaveBeenCalledWith(expect.objectContaining({ includeSuperseded: true }));
  });
  it('derives a readable title for verbatim untitled output and collapses overlapping offset pages', () => {
    expect(resultListTitle({ title: null, body: '# Budget log\n\n[[file:file.png]]' })).toBe('Budget log');
    expect(resultListTitle({ title: null, body: '[[file:file.png]]' })).toBe('Untitled handoff');
    expect(uniqueResultPages([[result], [result, { ...result, id: 'second' }]]).map((row) => row.id)).toEqual(['taskless-pruned', 'second']);
  });
  it('uses the same route from the palette definition and gated touch menu, beside Apps', () => {
    expect(PALETTE_COMMANDS).toContain(SAVED_RESULTS_COMMAND);
    expect(SAVED_RESULTS_COMMAND.href).toBe('/results');
    const disabledHtml = renderToStaticMarkup(createElement(MobileMoreView));
    expect(disabledHtml).not.toContain('Saved results');
    expect(disabledHtml.includes('>Apps<')).toBe(true);
    state.enabled = true;
    const enabledHtml = renderToStaticMarkup(createElement(MobileMoreView));
    expect(enabledHtml).toContain(SAVED_RESULTS_COMMAND.label);
    expect(enabledHtml.includes('>Apps<')).toBe(true);
  });
});

describe('linked result surfaces', () => {
  it('hides an empty task section', () => {
    expect(renderToStaticMarkup(createElement(TaskResults, { taskId: 'task-1' }))).toBe('');
  });
  it('keeps exact task snapshots outside any editable body without copied summary content', () => {
    state.current = [result]; state.history = [result];
    const html = renderToStaticMarkup(createElement(TaskResults, { taskId: 'task-1' }));
    expect(html).toContain('Task results');
    expect(html).toContain('/results/taskless-pruned');
    expect(html).toContain('/results?taskId=task-1');
    expect(html).toContain('Show result history');
    expect(html).not.toContain(result.body);
    expect(html).not.toContain('contenteditable');
  });
  it('retains historical-only task associations after disable', () => {
    state.history = [result];
    expect(renderToStaticMarkup(createElement(TaskResults, { taskId: 'task-1' }))).toContain('Earlier saved snapshots are available');
  });
});
