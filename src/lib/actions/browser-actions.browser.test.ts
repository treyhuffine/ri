/** An agent's browser tools while a person uses the same page, in a real Chromium. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startBrowserHome, TestScreen } from '@/test/fixtures/browser-home';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { browserControl, setBrowserHandBack } from '@/lib/browser/control';
import { getSession } from '@/lib/browser/runtime';
import { isBrowserOpen } from '@/lib/browser/session';
import { runBrowserCommand } from '@/lib/browser/viewer-service';
import { createChatSession, createWorkspace, listRecentChatEvents } from '@/lib/db/queries';
import { browserRequestView } from '@/lib/browser/request-events';
import { runAction } from './dispatch';

const chromium = testChromiumPath();

describe.skipIf(!chromium)('browser actions beside a person', () => {
  let home: ReturnType<typeof startBrowserHome>;
  let site: TestSite;
  let chat: string;
  let profile: string;
  const told = vi.fn();
  const screens: TestScreen[] = [];
  const realNow = Date.now;
  let ahead = 0;

  beforeAll(async () => {
    Date.now = () => realNow() + ahead;
    home = startBrowserHome(chromium!);
    site = await startTestSite();
    setBrowserHandBack(told);
    const workspace = createWorkspace({ name: 'Planning', cwd: home.root, isGit: false });
    chat = createChatSession({ harness: 'claude', type: 'execution', userId: 'local', workspaceId: workspace.id }).id;
    profile = `ws-${workspace.id}`;
  });
  afterEach(async () => {
    await Promise.all(screens.splice(0).map(screen => screen.leave()));
    told.mockClear();
  });
  afterAll(async () => { Date.now = realNow; await home.stop(profile, 'other'); await site.close(); });

  const call = (name: string, input: object = {}) => runAction(name, { profile, ...input }, { remote: true, actor: { sessionId: chat } } as never);
  const result = async <T = Record<string, unknown>>(name: string, input?: object) => {
    const envelope = await call(name, input);
    if (!envelope.ok) throw new Error(envelope.error?.message);
    return envelope.result as T;
  };
  async function open(path: string): Promise<TestScreen> {
    later(60_000);
    const screen = new TestScreen({ profile });
    screens.push(screen);
    await screen.until('the browser', view => view.state?.activeTabId != null, 25_000);
    await runBrowserCommand(screen.id, screen.key, { kind: 'go', address: site.origin + path });
    await screen.until(path, view => view.tab?.url === site.origin + path && !view.state!.loading && !!view.tab?.title);
    return screen;
  }
  /** Time goes by: past someone who just clicked, or past an agent's last step. */
  const later = (ms: number) => { ahead += ms; };

  it('opens the agent\'s own browser from its chat, by its name', async () => {
    const screen = new TestScreen({ workspaceId: profile.slice(3) });
    screens.push(screen);
    await screen.until('the browser', view => view.state?.activeTabId != null, 25_000);
    expect(screen.state).toMatchObject({ profile, name: 'Planning' });
  });

  it('never reads a password back', async () => {
    const screen = await open('/login');
    screen.click(100, 44);
    screen.type('sam');
    screen.click(100, 100);
    screen.type('hunter2');
    await expect.poll(async () => (await result<{ content: string }>('browser_read')).content).toContain('sam');
    const page = JSON.stringify(await result('browser_read', { efficient: false }));
    expect(page).not.toContain('hunter2');
    expect(page).toContain('[hidden]');
  });

  it('stops between steps when the person takes over, and says how far it got', async () => {
    const screen = await open('/login');
    later(11_000);
    const batch = call('browser_batch', { steps: [
      { kind: 'evaluate', fn: 'document.title = "one"' }, { kind: 'wait', ms: 20_000 }, { kind: 'evaluate', fn: 'document.title = "two"' },
    ] });
    await screen.until('the agent', view => view.state!.control.state === 'agent' && view.tab?.title === 'one');
    expect(screen.click(100, 44)).toBe(false);
    const asked = performance.now();
    await runBrowserCommand(screen.id, screen.key, { kind: 'take-over' });
    const envelope = await batch;
    expect(performance.now() - asked).toBeLessThan(3_000);
    expect(envelope).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(envelope.error!.message).toMatch(/A person took over the browser\. 1 of 3 steps ran first\./);
    await screen.until('control', view => view.state!.control.state === 'person');
    expect(screen.click(100, 44)).toBe(true);
    // Nothing is read over their shoulder either.
    await expect(result('browser_read')).rejects.toThrow('A person is using this browser');
    await runBrowserCommand(screen.id, screen.key, { kind: 'hand-back' });
    expect(told).toHaveBeenCalledExactlyOnceWith(chat, 'done', null);
    expect((await result<{ title: string }>('browser_read')).title).toBe('one');
  });

  it('asks the person in with a card, and carries on after they hand it back', async () => {
    const screen = await open('/login');
    later(11_000);
    const opened = await result('browser_open', { reason: 'Sign in to Northwind' });
    expect(opened).toMatchObject({ asked: true, url: `${site.origin}/login`, next: expect.stringContaining('End your turn') });
    const card = listRecentChatEvents(chat)[0];
    expect(browserRequestView(card.raw)).toEqual({ profile, workspaceId: profile.slice(3), reason: 'Sign in to Northwind', site: new URL(site.origin).host });
    await screen.until('the request', view => view.state!.control.state === 'asked');
    expect(screen.state!.control).toMatchObject({ name: 'Planning', reason: 'Sign in to Northwind' });
    expect(screen.click(100, 44)).toBe(true);
    await expect(result('browser_read')).rejects.toThrow('A person is using this browser');
    await runBrowserCommand(screen.id, screen.key, { kind: 'hand-back' });
    expect(told).toHaveBeenCalledExactlyOnceWith(chat, 'done', expect.objectContaining({ id: card.id }));
    expect(browserControl(profile).state).not.toBe('asked');
  });

  it('answers a box nobody did, rather than hanging on it', async () => {
    const screen = await open('/confirm');
    screen.click(100, 44);
    await screen.until('the box', view => view.state?.dialog != null);
    later(11_000);
    expect((await result<{ title: string }>('browser_read')).title).toBe('Kept');
    await screen.until('the box to go', view => view.state?.dialog == null);
  });

  it('closes a stuck browser at once, and its tabs come back', async () => {
    await open('/still');
    later(11_000);
    const stuck = call('browser_act', { kind: 'evaluate', fn: 'new Promise(() => {})' });
    await expect.poll(() => browserControl(profile).state).toBe('agent');
    const closed = await runAction('browser_close', { profile }, { remote: false });
    expect(closed).toMatchObject({ ok: true, result: { closed: true } });
    expect(await stuck).toMatchObject({ ok: false });
    expect(await isBrowserOpen(profile)).toBe(false);
    await getSession({ profile, headless: true });
    const { tabs } = await result<{ tabs: Array<{ url: string }> }>('browser_tabs');
    expect(tabs.map(tab => tab.url)).toContain(`${site.origin}/still`);
  });

  it('keeps an agent off this computer\'s own addresses', async () => {
    await expect(result('browser_read', { url: site.origin })).rejects.toThrow('private or loopback');
    await expect(result('browser_tabs', { action: 'new', url: site.origin })).rejects.toThrow('private or loopback');
    await expect(result('browser_open', { url: site.origin, reason: 'Look' })).rejects.toThrow('private or loopback');
  });
});
