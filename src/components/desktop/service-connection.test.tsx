import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { closeSettings, useSettingsStore } from '@/components/settings/settings-store';
import { ServiceConnection } from './service-connection';

const mocks = vi.hoisted(() => ({ version: vi.fn(), status: vi.fn(), holding: vi.fn(), update: vi.fn(), touch: vi.fn(), save: vi.fn(), retain: vi.fn(), reload: vi.fn(), toast: vi.fn(), personal: true }));
vi.mock('@/lib/api/client', () => ({ api: { get: mocks.version }, apiErrorText: (error: Error) => error.message }));
vi.mock('sonner', () => ({ toast: { error: mocks.toast } }));
vi.mock('@/lib/trpc/client', () => ({ trpcClient: { service: {
  list: { query: mocks.status }, holdingGet: { query: mocks.holding }, updatePost: { mutate: mocks.update }, touchPost: { mutate: mocks.touch },
} } }));
vi.mock('@/components/home/use-personal-services', () => ({ usePersonalServices: () => mocks.personal }));
vi.mock('@/lib/client/document-saves', () => ({ documentSaves: { flushAll: mocks.save, retainAll: mocks.retain } }));
vi.mock('@/lib/client/version-reload', () => ({ reloadVersion: mocks.reload }));

let root: Root;
let container: HTMLElement;
let client: QueryClient;
const waiting = () => ({ phase: 'running', canUseUpdates: true, update: {
  phase: 'waiting', approved: true, automatic: true, release: { version: '0.2.0', runtime: { id: 'a'.repeat(64) }, notes: 'Faster chats and clearer updates.' },
} });
/** What the Home says once it has taken an answer in. */
const answered = (change: Record<string, unknown>) => ({ ...waiting(), update: { ...waiting().update, ...change } });
const asked = (reason: string, change: Record<string, unknown> = {}) => answered({ automatic: false, now: true, reason, ...change });
const idle = () => asked('a quiet moment', { now: false });

beforeEach(() => {
  vi.clearAllMocks();
  closeSettings();
  mocks.personal = true;
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>');
  vi.stubGlobal('window', window); vi.stubGlobal('document', document); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('Event', window.Event);
  mocks.version.mockResolvedValue({ release: { build: 'old-build' }, apiProtocols: [1, 2] });
  mocks.status.mockResolvedValue(waiting());
  mocks.holding.mockResolvedValue({ work: [], chats: [] });
  // The Home takes an answer in, and says so from then on.
  mocks.update.mockImplementation(async ({ body: { action } }: { body: { action: string } }) => {
    const status = action === 'when-idle' ? idle() : asked('Getting ready to update');
    mocks.status.mockResolvedValue(status);
    return { update: status.update };
  });
  mocks.touch.mockResolvedValue({}); mocks.save.mockResolvedValue(undefined);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => { await act(async () => root.unmount()); client.clear(); vi.unstubAllGlobals(); });

function Fixture() {
  const settings = useSettingsStore();
  return createElement('main', null, createElement(ServiceConnection), createElement('output', null, settings.open ? settings.section : 'closed'));
}
async function mount() {
  await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Fixture))));
  await settle();
}
/** The check each window makes every 5 seconds, now. */
const check = async () => { await act(async () => { window.dispatchEvent(new Event('online')); }); await settle(); };
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const until = (so: () => unknown) => vi.waitFor(async () => { await settle(); if (!so()) throw new Error('Not yet'); }, { timeout: 5000 });
const card = () => container.querySelector('[role="status"]')?.textContent ?? null;
const press = async (text: string) => { await act(async () => button(text).click()); await settle(); };
function button(text: string) { return [...container.querySelectorAll('button')].find(element => element.textContent === text)!; }

it('shows the version, notes and actions as soon as a downloaded update is waiting', async () => {
  await mount();
  expect(container.textContent).toContain('Ri 0.2.0 is ready to update');
  expect(container.textContent).toContain('Faster chats and clearer updates.');
  expect(container.textContent).toContain('by itself when things are quiet');
  expect(container.textContent).not.toContain('will update in');
  expect([...container.querySelectorAll('[role="status"] button')].map(element => element.textContent)).toEqual(['What’s new', 'Update when idle', 'Update now']);
});

it('shows a build from a checkout, which has no notes, by its commit', async () => {
  // The record `offer` writes for `ri update` from a checkout. Its missing notes blanked the whole app.
  mocks.status.mockResolvedValue({ ...waiting(), update: { phase: 'waiting', automatic: true,
    release: { version: '0.1.0', runtime: { id: 'a'.repeat(64) } }, local: { commit: 'fc418c0a4d2e9b7f', checkout: '/src/ri' } } });
  await mount();
  expect(container.textContent).toContain('Ri main fc418c0a is ready to update');
  expect(container.querySelectorAll('[role="status"] p')).toHaveLength(2);
  expect(button('Update now')).toBeDefined();
  expect(button('View update')).toBeDefined();
});

it('opens update details and keeps the ready card out of the way while reading them', async () => {
  await mount();
  await act(async () => button('What’s new').click());
  expect(container.querySelector('output')?.textContent).toBe('updates');
  expect(container.querySelector('[role="status"]')).toBeNull();
});

it('goes away on Update when idle, without waiting for the Home', async () => {
  await mount();
  let take!: () => void;
  mocks.update.mockImplementation(() => new Promise(resolve => { take = () => resolve({ update: idle().update }); }));
  await press('Update when idle');
  await until(() => mocks.update.mock.calls.length);
  // No window sent, so one set in Settings stays.
  expect(mocks.update).toHaveBeenCalledWith({ body: { action: 'when-idle' } });
  expect(card()).toBeNull();
  // The Home still says what it said before the click, until it has heard.
  await check();
  expect(card()).toBeNull();
  mocks.status.mockResolvedValue(idle());
  await act(async () => { take(); });
  await check();
  expect(card()).toBeNull();
});

it('comes back after Update when idle only to say the update failed', async () => {
  await mount();
  await press('Update when idle');
  mocks.status.mockResolvedValue(asked('', { phase: 'failed', approved: false, automatic: undefined, error: 'A file changed on disk' }));
  await check();
  expect(card()).toContain("Ri 0.2.0 didn't install");
});

it('ignores a status asked for before an answer that arrives after it', async () => {
  await mount();
  let late!: () => void;
  mocks.status.mockImplementationOnce(() => new Promise(resolve => { late = () => resolve(waiting()); }));
  await check();
  await press('Update when idle');
  await until(() => !client.isMutating());
  await act(async () => { late(); });
  await settle();
  expect(card()).toBeNull();
});

it('brings the card back with the reason when the Home refuses an answer', async () => {
  await mount();
  mocks.update.mockRejectedValue(new Error('The update has already started'));
  await press('Update when idle');
  await until(() => mocks.toast.mock.calls.length);
  expect(mocks.toast).toHaveBeenCalledWith('The update has already started');
  expect(card()).toContain('is ready to update');
  await press('Update now');
  await until(() => mocks.toast.mock.calls.length === 2);
  expect(card()).toContain('is ready to update');
});

it('says what Update now would end on the click, and ends it only on a press of its own', async () => {
  mocks.holding.mockResolvedValue({ work: ['2 chats', '3 background tasks'], chats: [] });
  await mount();
  await press('Update now');
  expect(card()).toContain('This ends 2 chats and 3 background tasks. Chats pick up where they left off after the update.');
  expect(mocks.update).not.toHaveBeenCalled();
  // The last button is where Update now was, so a double press only goes back.
  expect([...container.querySelectorAll('[role="status"] button')].at(-1)?.textContent).toBe('Cancel');
  await press('Cancel');
  expect(card()).toContain('is ready to update');
  await press('Update now');
  await press('End them and update');
  await until(() => mocks.update.mock.calls.length);
  expect(mocks.update).toHaveBeenCalledWith({ body: { action: 'apply-now' } });
  expect(card()).toContain('Updating to Ri 0.2.0');
});

it('asks about a team from what its update waits for, and never for its chats', async () => {
  mocks.personal = false;
  mocks.status.mockResolvedValue(answered({ reason: '2 chats' }));
  await mount();
  await press('Update now');
  expect(card()).toContain('This ends 2 chats. Ended chats wait for the next message.');
  expect(mocks.holding).not.toHaveBeenCalled();
});

it('says Update now was heard on the click, then what it waits for', async () => {
  await mount();
  let saved!: () => void;
  mocks.save.mockImplementation(() => new Promise<void>(resolve => { saved = resolve; }));
  await press('Update now');
  // Drafts are still saving, and the card has already changed.
  expect(mocks.update).not.toHaveBeenCalled();
  expect(card()).toContain('Updating to Ri 0.2.0');
  expect(button('Update now')).toBeUndefined();
  await act(async () => { saved(); });
  await until(() => mocks.update.mock.calls.length);
  // Without forcing running chats to end.
  expect(mocks.update).toHaveBeenCalledWith({ body: { action: 'apply' } });
  mocks.status.mockResolvedValue(asked('2 chats, 3 background tasks'));
  await check();
  expect(card()).toContain('Waiting for 2 chats, 3 background tasks to finish. Ri updates by itself after that.');
});

it('finds out what it waits for within a second or so, not at the next check', async () => {
  await mount();
  await press('Update now');
  await until(() => !client.isMutating());
  mocks.status.mockResolvedValue(asked('1 chat'));
  await until(() => card()?.includes('Waiting for 1 chat to finish'));
});

it('offers to end work that started after Update now', async () => {
  await mount();
  await press('Update now');
  mocks.status.mockResolvedValue(asked('1 chat'));
  await check();
  // The last button is where Update now was, so a double press can only hide this.
  expect([...container.querySelectorAll('[role="status"] button')].at(-1)?.textContent).toBe('Hide');
  await press('End them and update');
  expect(mocks.update).toHaveBeenLastCalledWith({ body: { action: 'apply-now' } });
  expect(card()).toContain('Updating to Ri 0.2.0');
  expect(button('End them and update')).toBeUndefined();
});

it('stays hidden while the update waits, and comes back only to say it failed', async () => {
  await mount();
  await press('Update now');
  mocks.status.mockResolvedValue(asked('1 chat'));
  await check();
  await press('Hide');
  await check();
  expect(card()).toBeNull();
  mocks.status.mockResolvedValue(asked('', { phase: 'failed', approved: false, automatic: undefined, error: 'A file changed on disk' }));
  await check();
  expect(card()).toContain("Ri 0.2.0 didn't install");
  expect(card()).toContain('A file changed on disk');
  await press('Hide');
  expect(card()).toBeNull();
});

it('says nothing about an update asked for somewhere else', async () => {
  mocks.status.mockResolvedValue(asked('1 chat'));
  await mount();
  expect(card()).toBeNull();
});

it('updates even when a draft cannot be saved, and keeps the draft', async () => {
  mocks.save.mockRejectedValue(new Error('Some edits could not be saved.'));
  await mount();
  await press('Update now');
  await until(() => mocks.update.mock.calls.length);
  expect(mocks.retain).toHaveBeenCalledOnce();
  expect(mocks.update).toHaveBeenCalledWith({ body: { action: 'apply' } });
  expect(mocks.toast).not.toHaveBeenCalled();
});

it('says the update is starting and saves what is open', async () => {
  await mount();
  mocks.status.mockResolvedValue(asked('', { phase: 'draining' }));
  await check();
  expect(card()).toContain('Preparing an update. Saving your changes.');
  expect(mocks.save).toHaveBeenCalled();
});

it('hides the card during a hold and for people who cannot manage updates', async () => {
  mocks.status.mockResolvedValue({ ...waiting(), canUseUpdates: false });
  await mount();
  expect(container.querySelector('[role="status"]')).toBeNull();
  mocks.status.mockResolvedValue({ ...waiting(), update: { ...waiting().update, heldUntil: new Date(Date.now() + 60_000).toISOString() } });
  await act(async () => window.dispatchEvent(new Event('online')));
  expect(container.querySelector('[role="status"]')).toBeNull();
});

it('offers a safe refresh and update details after the serving build changes', async () => {
  await mount();
  mocks.version.mockResolvedValue({ release: { build: 'new-build' }, apiProtocols: [1, 2] });
  await act(async () => window.dispatchEvent(new Event('online')));
  expect(container.textContent).toContain('Ri was updated');
  expect(container.textContent).toContain('Your drafts will be saved before reloading');
  expect(button('What’s new')).toBeDefined();
  await act(async () => button('Refresh').click());
  expect(mocks.reload).toHaveBeenCalledWith(expect.any(Function), true);
});
