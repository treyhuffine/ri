import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UpdatesSection } from './updates-section';

const mocks = vi.hoisted(() => ({ status: vi.fn(), holding: vi.fn(), update: vi.fn(), policy: vi.fn(), open: vi.fn(), personal: true }));
vi.mock('@/lib/trpc/client', () => ({ trpcClient: { service: { list: { query: mocks.status }, holdingGet: { query: mocks.holding }, updatePost: { mutate: mocks.update }, updatePolicyPatch: { mutate: mocks.policy } } } }));
vi.mock('@/lib/client/document-saves', () => ({ documentSaves: { flushAll: async () => {} } }));
vi.mock('@/contexts/dashboard-context', () => ({ useDashboard: () => ({ setActiveView: mocks.open }) }));
vi.mock('@/components/home/use-personal-services', () => ({ usePersonalServices: () => mocks.personal }));
vi.mock('@/components/desktop/runtime-setup', () => ({ RuntimeSetup: () => null }));

let root: Root;
let container: HTMLElement;
let client: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.personal = true;
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>');
  Object.defineProperty(window.HTMLInputElement.prototype, 'checked', {
    configurable: true, get() { return this.hasAttribute('checked'); },
    set(value: boolean) { if (value) this.setAttribute('checked', ''); else this.removeAttribute('checked'); },
  });
  window.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as never;
  vi.stubGlobal('window', window); vi.stubGlobal('document', document); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('Event', window.Event);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.holding.mockResolvedValue({ chats: [{ id: 'chat-1', label: 'Plan the beds', agent: 'Garden' }] });
});
afterEach(async () => { await act(async () => root.unmount()); client.clear(); vi.unstubAllGlobals(); });

async function show(update: Record<string, unknown>) {
  mocks.status.mockResolvedValue({ phase: 'running', version: '0.2.0', canManage: true, canUseUpdates: true, platform: 'darwin', update: {
    format: 1, changedAt: '', configured: true, busy: false, waitingLong: false, origin: { source: 'published' },
    policy: { auto: true, channel: 'stable', metered: false }, release: { version: '0.3.0', runtime: { id: 'a'.repeat(64) } }, ...update,
  } });
  await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(UpdatesSection))));
  await until(() => buttons().length > 0);
}
/** Let React work until this is so. A slow computer takes more than one turn. */
const until = (so: () => unknown) => vi.waitFor(async () => {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  if (!so()) throw new Error('Not yet');
}, { timeout: 5000 });
const buttons = () => [...container.querySelectorAll('button')].map(button => button.textContent);
const press = (text: string) => act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === text)!.click());

it('names the chats an update waits for, and opens one', async () => {
  await show({ phase: 'waiting', reason: '1 chat' });
  expect(container.textContent).toContain('Waiting for 1 chat to finish');
  const list = () => container.querySelector('[aria-label="Chats this update waits for"]')?.textContent;
  await until(list);
  expect(list()).toBe('Plan the bedsGarden');
  await press('Plan the beds');
  expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ kind: 'execution' }));
});

it('names none in a team, or while it waits for anything else', async () => {
  mocks.personal = false;
  await show({ phase: 'waiting', reason: '1 chat' });
  expect(container.textContent).not.toContain('Plan the beds');
  mocks.personal = true;
  client.clear();
  await show({ phase: 'waiting', reason: 'the backup to finish' });
  expect(mocks.holding).not.toHaveBeenCalled();
});

const status = () => container.querySelector('[role="status"]')?.textContent;

it('shows an answer on the click, without waiting for the Home', async () => {
  mocks.update.mockImplementation(() => new Promise(() => {}));
  await show({ phase: 'waiting', approved: true, automatic: true, reason: '1 chat' });
  await press('Update now and end them');
  await until(() => status() === 'Getting ready to update');
  expect(buttons()).not.toContain('Update now and end them');
  expect(buttons()).not.toContain('Update now');
});

it('postpones on the click', async () => {
  mocks.update.mockImplementation(() => new Promise(() => {}));
  await show({ phase: 'waiting', approved: true, automatic: true, reason: 'a quiet moment' });
  await press('Not now');
  await until(() => status()?.startsWith('You asked to update later'));
  expect(buttons()).not.toContain('Not now');
});

it('still takes an answer while the release is being checked', async () => {
  await show({ phase: 'waiting', approved: true, automatic: true, reason: 'a quiet moment', busy: true });
  for (const text of ['Update now', 'Not now']) expect([...container.querySelectorAll('button')].find(button => button.textContent === text)!.hasAttribute('disabled')).toBe(false);
});

it('flips the automatic updates switch on the click, and back if the Home refuses', async () => {
  let refuse!: () => void;
  mocks.policy.mockImplementation(() => new Promise((_resolve, reject) => { refuse = () => reject(new Error('Busy')); }));
  await show({ phase: 'idle' });
  const automatic = () => container.querySelector('[role="switch"]')!;
  const on = () => automatic().getAttribute('aria-checked');
  expect(on()).toBe('true');
  await act(async () => { (automatic() as HTMLElement).click(); });
  await until(() => on() === 'false');
  expect(mocks.policy).toHaveBeenCalledWith({ body: { auto: false } });
  await act(async () => { refuse(); });
  await until(() => on() === 'true');
});

it('has one button to update, and another only to change a maintenance window', async () => {
  await show({ phase: 'ready' });
  expect(buttons().filter(text => /update/i.test(text ?? '') && !/check/i.test(text ?? ''))).toEqual(['Update now']);
  client.clear();
  await show({ phase: 'waiting', approved: 'a'.repeat(64), window: { hour: 3, durationHours: 2, timeZone: 'UTC' }, reason: 'the maintenance window (UTC)' });
  expect(buttons()).toContain('Schedule update');
});
