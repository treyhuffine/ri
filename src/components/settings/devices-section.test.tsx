import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

await vi.hoisted(async () => {
  const { parseHTML } = await import('linkedom');
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>');
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
});

const mocks = vi.hoisted(() => ({ devices: [] as unknown[], mutate: vi.fn(), agents: [] as unknown[] }));
vi.mock('@/hooks/use-devices', () => ({ useDevices: () => ({ data: mocks.devices, isLoading: false }) }));
vi.mock('@/lib/api/settings', () => ({ settingsApi: { getBaseUrls: vi.fn().mockResolvedValue({}) } }));
vi.mock('@/lib/api/devices', () => ({ devicesApi: { list: vi.fn(), pair: vi.fn(), update: vi.fn(), remove: vi.fn(), addKey: vi.fn(), revokeKey: vi.fn() } }));
vi.mock('@/components/system/confirm-dialog', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/components/settings/qr-code', () => ({ QrCode: () => null }));
vi.mock('@/hooks/use-user-state', () => ({ useUpdateUserState: () => ({ mutate: mocks.mutate }) }));
vi.mock('@/hooks/use-workspaces', () => ({ useWorkspaces: () => ({ data: mocks.agents }) }));
import { devicesApi, type PairDeviceResponse } from '@/lib/api/devices';
import { DevicesSection, PairingPanel } from './devices-section';

const NOW = new Date('2026-12-08T12:00:00.000Z');
let root: Root;
let qc: QueryClient;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  const { window, document } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'CustomEvent', 'Event', 'MutationObserver']) {
    vi.stubGlobal(name, name === 'window' ? window : name === 'document' ? document : window[name as keyof typeof window]);
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const media = () => ({ matches: false, media: '', onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false });
  Object.assign(window, { matchMedia: media });
  vi.stubGlobal('matchMedia', media);
  // Query updates land in a microtask inside act, not in a timer that can fire
  // after this test's window is gone (React reads window.event on every update).
  notifyManager.setScheduler(queueMicrotask);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  root = createRoot(document.getElementById('root')!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  qc.clear();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();
function key(id: string, name: string, role: string, lastUsedAt: string | null = null) {
  return { id, name, prefix: 'ri_live', suffix: id.slice(-4), env: 'live', createdAt: hoursAgo(100), lastUsedAt, expiresAt: null, revokedAt: null, role, current: false };
}
function device(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id, name, kind: 'computer', platform: 'darwin', hostname: null, status: 'active', isHome: false, isThisDevice: false, runsAgents: true, lastSeenAt: null,
    worker: { enrolled: true, connected: false, protocol: 1, version: '0.1.2', reportedState: null },
    keys: [key(`${id}-worker`, `${name} worker`, 'worker')],
    holdings: { agents: 0, chats: 0, openChats: 0, waiting: 0, unconfirmed: 0 },
    ...overrides,
  };
}

async function render() {
  await act(async () => root.render(createElement(QueryClientProvider, { client: qc }, createElement(DevicesSection))));
}
function list(title: string) {
  const section = document.querySelector<HTMLElement>(`section[aria-label="${title}"]`);
  return [...(section?.querySelectorAll<HTMLElement>('li[data-device]') ?? [])].map((row) => ({
    name: row.querySelector('.font-medium')?.textContent,
    line: row.querySelector('[data-device-line]')?.textContent,
    dot: row.querySelector<HTMLElement>('[data-availability-dot]')?.dataset.availabilityDot ?? null,
  }));
}

it('lists computers with a dot, the Home first, and every other device with when it was last active', async () => {
  mocks.devices = [
    device('macbook', 'MacBook', { isThisDevice: true, worker: { enrolled: true, connected: true, protocol: 1, version: '0.1.2', reportedState: 'awake' } }),
    device('phone', 'iPhone', { kind: 'phone', runsAgents: false, worker: null, keys: [key('phone-key', 'iPhone', 'sign_in', hoursAgo(2))] }),
    device('mini', 'Mac Mini', { isHome: true, worker: null, keys: [key('home-key', 'Home key', 'home')] }),
    device('air', 'MacBook Air', { worker: { enrolled: true, connected: false, protocol: 1, version: '0.1.2', reportedState: 'asleep' } }),
  ];
  await render();
  expect(list('Computers')).toEqual([
    { name: 'Mac Mini', line: 'Home', dot: 'online' },
    { name: 'MacBook', line: 'Online · This computer', dot: 'online' },
    { name: 'MacBook Air', line: 'Asleep', dot: 'asleep' },
  ]);
  // A phone is a window: no dot, just when it was last active.
  expect(list('Other devices')).toEqual([{ name: 'iPhone', line: 'Phone · Last active 2h ago', dot: null }]);
  // The old role badges are gone: the line says it.
  expect(document.body.textContent).not.toMatch(/Runs Ri and agents|Runs agents/);
});

it('folds keys and build facts under Details, one device at a time', async () => {
  mocks.devices = [
    device('mini', 'Mac Mini', { isHome: true, worker: null, keys: [key('home-key', 'Home key', 'home')], release: { version: '0.1.2', build: 'abcdef0123456789', source: 'published' } }),
    device('macbook', 'MacBook'),
  ];
  await render();
  expect(document.body.textContent).not.toContain('Home key');
  expect(document.body.textContent).not.toContain('Ri 0.1.2');
  const toggle = document.querySelector<HTMLButtonElement>('[aria-label="Show keys and details for Mac Mini"]')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  await act(async () => toggle.click());
  const details = document.querySelector<HTMLElement>('li[data-device="mini"] [data-device-details]')!;
  expect(details.textContent).toContain('Home key');
  expect(details.textContent).toContain('Ri 0.1.2');
  expect(document.querySelector('[aria-label="Hide keys and details for Mac Mini"]')?.getAttribute('aria-expanded')).toBe('true');
  // The other device stays folded.
  expect(document.querySelector('li[data-device="macbook"] [data-device-details]')).toBeNull();
});

it('keeps what is still on its way on the row, without opening Details', async () => {
  mocks.devices = [
    device('mini', 'Mac Mini', { isHome: true, worker: null }),
    device('macbook', 'MacBook', {
      lastSeenAt: hoursAgo(3),
      worker: { enrolled: true, connected: false, protocol: 1, version: '0.1.2', reportedState: null, compatibility: { state: 'compatible', capabilities: [], pendingEvents: 2, pendingCommands: 1, openTurns: 1 } },
    }),
  ];
  await render();
  const row = document.querySelector<HTMLElement>('li[data-device="macbook"]')!;
  expect(row.querySelector('[data-device-line]')?.textContent).toBe('Offline, last seen 3h ago');
  expect(row.textContent).toContain('3 results waiting to reach your Ri.');
  expect(row.textContent).toContain('Waiting for 1 execution to finish before updating.');
  expect(row.querySelector('[data-device-details]')).toBeNull();
});

it('marks a laptop Home, whose schedules run only while it is awake', async () => {
  mocks.devices = [device('mbp', 'MacBook Pro', { isHome: true, portable: true, worker: null })];
  await render();
  expect(list('Computers')).toEqual([{ name: 'MacBook Pro', line: 'Home', dot: 'online' }]);
  expect(document.body.textContent).toContain("A laptop, so schedules run while it's awake.");
  expect(document.querySelector('section[aria-label="Other devices"]')).toBeNull();
});

it('offers to fold an entry nothing signs in with that still holds agents into a computer that runs them', async () => {
  const imported = device('imported', 'Old laptop', {
    runsAgents: false, worker: null, keys: [],
    holdings: { agents: 14, chats: 213, openChats: 10, waiting: 134, unconfirmed: 0 },
  });
  mocks.devices = [device('mini', 'Mac Mini', { isHome: true, worker: null }), device('laptop', 'Laptop'), imported];
  await render();
  expect(list('Other devices')).toEqual([{ name: 'Old laptop', line: 'Computer · No longer signs in · 14 agents and 213 chats, 10 of them open', dot: null }]);
  expect(document.querySelector('li[data-device="imported"]')?.textContent).toContain('Same computer as…');
  // A phone that signs in, or an entry holding nothing, isn't offered it.
  expect(document.querySelector('li[data-device="laptop"]')?.textContent).not.toContain('Same computer as…');
});

it('offers no fold when no other computer runs agents', async () => {
  mocks.devices = [
    device('mini', 'Mac Mini', { isHome: true, worker: null }),
    device('imported', 'Old laptop', { runsAgents: false, worker: null, keys: [], holdings: { agents: 2, chats: 0, openChats: 0, waiting: 0, unconfirmed: 0 } }),
  ];
  await render();
  expect(document.body.textContent).not.toContain('Same computer as…');
});

it('picks the computer new chats start on, and marks it', async () => {
  mocks.mutate.mockClear();
  mocks.devices = [device('mini', 'Mac Mini', { isHome: true, worker: null }), device('laptop', 'Laptop', { newChatsDefault: true, worker: { enrolled: true, connected: true, protocol: 1, version: '0.1.2', reportedState: 'awake' } })];
  await render();
  expect(list('Computers')[1]).toEqual({ name: 'Laptop', line: 'Online · Default for new chats', dot: 'online' });
  const select = document.querySelector<HTMLSelectElement>('section[aria-label="Computers"] select')!;
  expect(select.value).toBe('laptop');
  // Back to the computer running Ri: the preference clears.
  // The test DOM's select has no value setter: give it the one the person picked.
  Object.defineProperty(select, 'value', { configurable: true, get: () => 'mini' });
  await act(async () => select.dispatchEvent(new window.Event('change', { bubbles: true })));
  expect(mocks.mutate).toHaveBeenCalledWith({ defaultDeviceId: null }, expect.anything());
});

it('offers no choice with one computer', async () => {
  mocks.devices = [device('mini', 'Mac Mini', { isHome: true, worker: null })];
  await render();
  expect(document.querySelector('section[aria-label="Computers"] select')).toBeNull();
});

it('says how many agents are set up on each other computer, and offers to set up the rest', async () => {
  mocks.agents = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }];
  mocks.devices = [
    device('mini', 'Mac Mini', { isHome: true, worker: null, holdings: { agents: 5, chats: 0, openChats: 0, waiting: 0, unconfirmed: 0 } }),
    device('laptop', 'Laptop', { holdings: { agents: 3, chats: 0, openChats: 0, waiting: 0, unconfirmed: 0 } }),
    device('studio', 'Studio', { holdings: { agents: 5, chats: 0, openChats: 0, waiting: 0, unconfirmed: 0 } }),
  ];
  await render();
  const laptop = document.querySelector<HTMLElement>('li[data-device="laptop"]')!;
  expect(laptop.querySelector('[data-device-agents]')?.textContent).toBe('3 of 5 agents set up here');
  expect(laptop.textContent).toContain('Set up agents');
  // All set up: no button. The computer running Ri has no count.
  expect(document.querySelector('li[data-device="studio"]')?.textContent).not.toContain('Set up agents');
  expect(document.querySelector('li[data-device="mini"] [data-device-agents]')).toBeNull();
  mocks.agents = [];
});

describe('what pairing a device shows', () => {
  const link = (overrides: Partial<Extract<PairDeviceResponse, { type: 'link' }>> = {}): PairDeviceResponse => ({
    type: 'link', id: 'link-1', code: 'rg_code', expiresAt: new Date(NOW.getTime() + 600_000).toISOString(),
    device: { id: null, name: 'My phone', kind: 'phone' }, ...overrides,
  });
  const onReplace = vi.fn();
  const onDone = vi.fn();
  const show = (pairing: PairDeviceResponse) => act(async () => root.render(
    createElement(QueryClientProvider, { client: qc }, createElement(PairingPanel, { pairing, baseUrls: { tunnel: 'https://ri.example/' }, onReplace, onDone })),
  ));
  const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  const values = () => [...document.querySelectorAll('input')].map((input) => input.getAttribute('value'));

  beforeEach(() => {
    Object.assign(window, { location: { origin: 'https://ri.example' } });
    vi.stubGlobal('getComputedStyle', () => ({ animationName: 'none' }));
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    mocks.devices = [];
    onReplace.mockClear();
    vi.mocked(devicesApi.pair).mockReset();
    vi.mocked(devicesApi.addKey).mockReset();
  });

  it('shows a link while it waits, then says the device is paired and takes it away', async () => {
    await show(link());
    expect(document.body.textContent).toContain('Pairing link for My phone');
    expect(document.body.textContent).toContain('It works once, until');
    expect(document.body.textContent).toContain('Waiting for My phone to sign in');
    // The whole link, and nothing to copy that only some places would take.
    expect(values()).toEqual(['https://ri.example/pair#pair=rg_code']);

    // The key the link made has the link's id.
    mocks.devices = [device('phone', 'My phone', { kind: 'phone', worker: null, keys: [key('link-1', 'My phone', 'sign_in')] })];
    await show(link());
    expect(document.body.textContent).toContain('My phone is paired');
    expect(document.body.textContent).not.toContain('Waiting for');
    expect(values()).toEqual([]);

    // The next link is for the same device, never a second entry.
    const next = link({ id: 'link-2', device: { id: 'phone', name: 'My phone', kind: 'phone' } });
    vi.mocked(devicesApi.addKey).mockResolvedValue(next);
    await act(async () => button('Make another link')!.click());
    expect(devicesApi.addKey).toHaveBeenCalledWith('phone');
    expect(devicesApi.pair).not.toHaveBeenCalled();
    expect(onReplace.mock.calls[0]![0]).toEqual(next);
  });

  it('says when a link has run out, and makes a new one for the same name', async () => {
    await show(link({ expiresAt: NOW.toISOString() }));
    expect(document.body.textContent).toContain('The link for My phone has expired');
    expect(values()).toEqual([]);
    vi.mocked(devicesApi.pair).mockResolvedValue(link({ id: 'link-2' }));
    await act(async () => button('Make a new link')!.click());
    expect(devicesApi.pair).toHaveBeenCalledWith({ name: 'My phone', kind: 'phone' });
    expect(onReplace).toHaveBeenCalledTimes(1);
  });

  it("shows a script's key, with no link to open", async () => {
    await show({ type: 'key', key: 'ri_live_script', device: { id: 'script', name: 'Voice memo', kind: 'service' } });
    expect(document.body.textContent).toContain('Key for Voice memo');
    expect(document.body.textContent).toContain('Anyone who has it can use your Ri');
    expect(values()).toEqual(['ri_live_script']);
  });
});
