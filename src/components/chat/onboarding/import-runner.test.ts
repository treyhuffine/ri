/** Bringing projects in from setup: what's asked for, and what's said when the answer is lost, late or never comes. */
import { QueryClient } from '@tanstack/react-query';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const home = vi.hoisted(() => ({
  discover: vi.fn(),
  bringIn: vi.fn(),
  progress: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/lib/trpc/client', () => ({
  trpcClient: { imports: { agentsGet: { query: home.discover }, agentsPost: { mutate: home.bringIn }, progress: { query: home.progress } } },
}));
vi.mock('@/lib/query/work-view-invalidation', () => ({ invalidateWorkspaceViews: vi.fn(async () => {}) }));
vi.mock('@/components/settings/sections/imports-section', () => ({ DISCOVERY_KEY: ['imports', 'external-agents'] }));
vi.mock('sonner', () => ({ toast: home.toast }));

type Runner = typeof import('./import-runner');
type Store = typeof import('./setup-store');
let runner: Runner;
let store: Store;
let qc: QueryClient;
let stored: Map<string, string>;

const chat = (key: string, minutesAgo: number) => ({ key, source: 'claude', updatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), imported: false, importable: true });
const project = (name: string) => ({ id: name, name, cwd: `/code/${name}`, pathExists: true, isProject: true, sessions: [chat(`${name}-1`, 1), chat(`${name}-2`, 2), chat(`${name}-3`, 3)] });
const brought = (importedSessions: number, failed = 0) => ({ importedSessions, syncedSessions: 0, failures: Array.from({ length: failed }) });
/** What a component reading the run would see. */
const current = () => runner.currentImportRun();

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.resetModules();
  stored = new Map();
  const { window } = parseHTML('<!doctype html><html><body></body></html>');
  Object.assign(window, { sessionStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) } });
  vi.stubGlobal('window', window);
  home.discover.mockResolvedValue({ projects: [project('shop'), project('site')] });
  home.progress.mockResolvedValue({ running: { done: 0, total: 6 }, last: null });
  runner = await import('./import-runner');
  store = await import('./setup-store');
  qc = new QueryClient();
});
afterEach(() => {
  qc.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('bringing projects in', () => {
  it('sends every chat of the chosen ones, the newest of each first, and keeps count', async () => {
    let answer!: (value: unknown) => void;
    home.bringIn.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const all = runner.bringInProjects(qc, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(home.bringIn.mock.calls[0]![0]).toEqual({ body: { sessionKeys: ['shop-1', 'site-1', 'shop-2', 'shop-3', 'site-2', 'site-3'] } });
    expect(current()).toMatchObject({ status: 'running', projects: [{ name: 'shop' }, { name: 'site' }] });

    home.progress.mockResolvedValue({ running: { done: 4, total: 6 }, last: null });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(current()?.progress).toEqual({ done: 4, total: 6 });

    answer(brought(6));
    await all;
    expect(current()?.status).toBe('done');
    expect(home.toast.success).toHaveBeenCalledWith('Brought in 6 chats', { description: 'From shop and site' });
    // Nothing keeps asking once it's over.
    await vi.advanceTimersByTimeAsync(3_000);
    const asked = home.progress.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(home.progress.mock.calls.length).toBe(asked);
  });

  it('brings in nothing when they ticked nothing', async () => {
    await runner.bringInProjects(qc, []);
    expect(home.discover).not.toHaveBeenCalled();
    expect(home.bringIn).not.toHaveBeenCalled();
    expect(current()).toBeNull();
  });

  it('never runs twice at once', async () => {
    home.bringIn.mockReturnValue(new Promise(() => {}));
    void runner.bringInProjects(qc, null);
    void runner.bringInProjects(qc, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(home.bringIn).toHaveBeenCalledTimes(1);
  });

  it('says so when the search for them fails, and Try again looks again', async () => {
    home.discover.mockRejectedValueOnce(new Error('Too slow'));
    home.bringIn.mockResolvedValue(brought(6));
    await runner.bringInProjects(qc, null);
    expect(current()).toMatchObject({ status: 'failed', projects: [], error: 'Too slow' });
    await runner.retryImport(qc);
    expect(current()?.status).toBe('done');
  });

  it('says how many chats couldn’t come in, and Try again asks for just those', async () => {
    home.bringIn.mockResolvedValueOnce(brought(5, 1));
    await runner.bringInProjects(qc, null);
    expect(current()).toMatchObject({ status: 'done', missed: 1 });
    const [, options] = home.toast.success.mock.calls[0]!;
    expect(options.description).toBe('From shop and site. 1 chat couldn’t come in.');

    home.discover.mockResolvedValue({ projects: [{ ...project('site'), sessions: [chat('site-3', 3)] }] });
    home.bringIn.mockResolvedValueOnce(brought(1));
    options.action.onClick();
    await vi.advanceTimersByTimeAsync(0);
    expect(home.bringIn.mock.calls[1]![0]).toEqual({ body: { sessionKeys: ['site-3'] } });
    // Still about everything they brought in.
    expect(current()).toMatchObject({ status: 'done', missed: 0, projects: [{ name: 'shop' }, { name: 'site' }] });
    expect(runner.canRetryImport(current())).toBe(false);
  });

  it('is done when Try again finds nothing left to bring in', async () => {
    home.bringIn.mockResolvedValueOnce(brought(5, 1));
    await runner.bringInProjects(qc, null);
    home.discover.mockResolvedValue({ projects: [] });
    await runner.retryImport(qc);
    expect(current()).toMatchObject({ status: 'done', projects: [{ name: 'shop' }, { name: 'site' }] });
    expect(runner.canRetryImport(current())).toBe(false);
    expect(store.getSetup().importing).toBeNull();
  });
});

describe('when the page loses touch with the home', () => {
  it('waits for the home to finish, since the work carries on without this page', async () => {
    home.bringIn.mockRejectedValue(new Error('Failed to fetch'));
    home.progress.mockResolvedValue({ running: { done: 2, total: 6 }, last: null });
    const all = runner.bringInProjects(qc, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(current()?.status).toBe('running');
    // Out of reach for a moment too.
    home.progress.mockRejectedValueOnce(new Error('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(current()?.status).toBe('running');
    home.progress.mockResolvedValue({ running: null, last: { imported: 6, missed: 0 } });
    await vi.advanceTimersByTimeAsync(3_000);
    await all;
    expect(current()?.status).toBe('done');
    expect(home.toast.error).not.toHaveBeenCalled();
  });

  it('says it stopped when the home restarted halfway, and Try again brings in the rest', async () => {
    home.bringIn.mockRejectedValueOnce(new Error('Failed to fetch'));
    home.progress.mockResolvedValue({ running: null, last: null });
    await runner.bringInProjects(qc, null);
    expect(current()).toMatchObject({ status: 'failed', error: 'It stopped before all of them were in.' });

    // shop made it, so only site is left to find.
    home.discover.mockResolvedValue({ projects: [project('site')] });
    home.bringIn.mockResolvedValue(brought(3));
    await runner.retryImport(qc);
    expect(home.bringIn.mock.calls[1]![0]).toEqual({ body: { sessionKeys: ['site-1', 'site-2', 'site-3'] } });
    expect(current()?.status).toBe('done');
  });

  it('picks up what’s going on after a reload', async () => {
    home.bringIn.mockReturnValue(new Promise(() => {}));
    void runner.bringInProjects(qc, null);
    await vi.advanceTimersByTimeAsync(0);
    // The page is opened again: nothing in memory, only what the tab kept.
    runner.resetImportRun();
    store.resetSetup({ keep: true });
    home.progress.mockResolvedValue({ running: { done: 5, total: 6 }, last: null });
    runner.resumeImport(qc);
    await vi.advanceTimersByTimeAsync(0);
    expect(current()).toMatchObject({ status: 'running', projects: [{ name: 'shop' }, { name: 'site' }], progress: { done: 5, total: 6 } });
    home.progress.mockResolvedValue({ running: null, last: { imported: 6, missed: 0 } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(current()?.status).toBe('done');
    expect(store.getSetup().importing).toBeNull();
  });

  it('looks again when it was reloaded before the search was over, for the same projects', async () => {
    home.discover.mockReturnValueOnce(new Promise(() => {}));
    store.setSetup({ projects: ['/code/site'] });
    void runner.bringInProjects(qc, store.getSetup().projects);
    await vi.advanceTimersByTimeAsync(0);
    expect(home.bringIn).not.toHaveBeenCalled();

    runner.resetImportRun();
    store.resetSetup({ keep: true });
    home.bringIn.mockResolvedValue(brought(3));
    runner.resumeImport(new QueryClient());
    await vi.advanceTimersByTimeAsync(0);
    expect(home.bringIn.mock.calls.map(([call]) => call)).toEqual([{ body: { sessionKeys: ['site-1', 'site-2', 'site-3'] } }]);
    expect(current()?.status).toBe('done');
    expect(store.getSetup().importing).toBeNull();
  });

  it('has nothing to pick up when none were coming in', () => {
    runner.resumeImport(qc);
    expect(current()).toBeNull();
    expect(home.progress).not.toHaveBeenCalled();
  });
});
