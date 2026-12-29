/** An agent's browser tools while a person uses the same page, in a real Chromium. */
import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DESKTOP_SIZE, startBrowserHome, TestScreen } from '@/test/fixtures/browser-home';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { setBrowserHandBack, TAKE_OVER_MS, tabControl } from '@/lib/browser/control';
import { frontPage, getSession, tabOf } from '@/lib/browser/runtime';
import { isBrowserOpen } from '@/lib/browser/session';
import { openBrowserRequest, runBrowserCommand } from '@/lib/browser/viewer-service';
import { getAttachmentsDir } from '@/lib/config/paths';
import type { Attachment } from '@/db/types';
import { createChatSession, createWorkspace, insertChatEvent, listRecentChatEvents } from '@/lib/db/queries';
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
    setBrowserHandBack((chat, how, request) => told(chat, how, request));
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
    const screen = new TestScreen({ profile, chat });
    screens.push(screen);
    await screen.until('the browser', view => view.state?.activeTabId != null, 25_000);
    await runBrowserCommand(screen.id, screen.key, { kind: 'go', address: site.origin + path });
    await screen.until(path, view => view.tab?.url === site.origin + path && !view.state!.loading && !!view.tab?.title);
    return screen;
  }
  const controlNow = async () => tabControl(tabOf(await frontPage(await getSession({ profile }))));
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
    await screen.click(100, 44);
    screen.type('sam');
    await screen.click(100, 100);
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
    expect(await screen.click(100, 44)).toBe(false);
    const asked = performance.now();
    await runBrowserCommand(screen.id, screen.key, { kind: 'take-over' });
    const envelope = await batch;
    expect(performance.now() - asked).toBeLessThan(3_000);
    expect(envelope).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(envelope.error!.message).toMatch(/A person took over this tab\. 1 of 3 steps ran first\./);
    await screen.until('control', view => view.state!.control.state === 'person');
    expect(await screen.click(100, 44)).toBe(true);
    // Nothing is read over their shoulder either.
    await expect(result('browser_read')).rejects.toThrow('A person is using this tab');
    await runBrowserCommand(screen.id, screen.key, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: screen.state!.control.requestId });
    expect(told).toHaveBeenCalledExactlyOnceWith(chat, 'done', null);
    expect((await result<{ title: string }>('browser_read')).title).toBe('one');
  });

  it('asks the person in with a card, and carries on after they hand it back', async () => {
    const screen = await open('/login');
    later(11_000);
    const opened = await result('browser_open', { reason: 'Sign in to Northwind' });
    expect(opened).toMatchObject({ asked: true, url: `${site.origin}/login`, next: expect.stringContaining('End your turn') });
    const card = listRecentChatEvents(chat)[0];
    expect(browserRequestView(card.raw)).toEqual({ profile, workspaceId: profile.slice(3), reason: 'Sign in to Northwind', site: new URL(site.origin).host, tabId: screen.state!.activeTabId, everywhere: true });
    await screen.until('the request', view => view.state!.control.state === 'asked');
    expect(screen.state!.control).toMatchObject({ name: 'Planning', reason: 'Sign in to Northwind' });
    expect(await screen.click(100, 44)).toBe(true);
    await expect(result('browser_read')).rejects.toThrow('A person is using this tab');
    await runBrowserCommand(screen.id, screen.key, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: screen.state!.control.requestId });
    expect(told).toHaveBeenCalledExactlyOnceWith(chat, 'done', expect.objectContaining({ id: card.id }));
    expect((await controlNow()).state).not.toBe('asked');
  });

  it('leaves nothing of its step behind on the page once the person has it', async () => {
    const screen = await open('/document');
    later(11_000);
    const { content } = await result<{ content: string }>('browser_read');
    const typing = call('browser_act', { kind: 'type', ref: /"Body" .*\[ref=(\w+)\]/.exec(content)![1], text: 'lorem ipsum '.repeat(75), typing: 'keys' });
    await screen.until('the agent', view => view.state!.control.state === 'agent');
    await runBrowserCommand(screen.id, screen.key, { kind: 'take-over' });
    expect(await typing).toMatchObject({ ok: false, error: { message: expect.stringContaining('A step was still running') } });
    await screen.until('control', view => view.state!.control.state === 'person');
    const search = await (await frontPage(await getSession({ profile }))).locator('#search').boundingBox();
    await screen.click(Math.round(search!.x + 20), Math.round(search!.y + 20));
    screen.type('mine');
    await new Promise(resolve => setTimeout(resolve, 2_000));
    expect(await (await frontPage(await getSession({ profile }))).locator('#search').inputValue()).toBe('mine');
    await runBrowserCommand(screen.id, screen.key, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: screen.state!.control.requestId });
  }, 60_000);

  it('doesn\'t click late on a page that was stuck when the person took over', async () => {
    const screen = await open('/freeze?ms=16000');
    later(11_000);
    const { content } = await result<{ content: string }>('browser_read');
    later(60_000);
    await screen.click(100, 44);
    await screen.until('it working', view => view.tab?.title === 'Working');
    await new Promise(resolve => setTimeout(resolve, 200));
    later(60_000);
    const click = call('browser_act', { kind: 'click', ref: /"Work" .*?\[ref=(\w+)\]/.exec(content)![1] });
    await screen.until('the agent', view => view.state!.control.state === 'agent');
    await runBrowserCommand(screen.id, screen.key, { kind: 'take-over' });
    expect(await click).toMatchObject({ ok: false });
    await screen.until('the page back', view => view.tab?.title === 'Back', 15_000);
    // A click now would start it all again.
    await new Promise(resolve => setTimeout(resolve, 1_500));
    expect(screen.tab?.title).toBe('Back');
    await runBrowserCommand(screen.id, screen.key, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: screen.state!.control.requestId });
  }, 60_000);

  it('doesn\'t click a mark late either, on a page that got stuck under the pointer', async () => {
    const screen = await open('/heavy');
    later(11_000);
    const { marks } = await result<{ marks: Array<{ mark: string; name: string }> }>('browser_read', { mode: 'screenshot' });
    later(60_000);
    const click = call('browser_act', { kind: 'click', ref: marks.find(mark => mark.name === 'Pay')!.mark });
    await screen.until('the agent', view => view.state!.control.state === 'agent');
    await new Promise(resolve => setTimeout(resolve, 500));
    await runBrowserCommand(screen.id, screen.key, { kind: 'take-over' });
    expect(await click).toMatchObject({ ok: false, error: { message: expect.stringContaining('A step was still running') } });
    await screen.until('the page back', view => ['Ready', 'Paid'].includes(view.tab?.title ?? ''), 15_000);
    expect(screen.tab?.title).toBe('Ready');
    await runBrowserCommand(screen.id, screen.key, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: screen.state!.control.requestId });
  }, 60_000);

  it('gives the page up when the chat that wanted it is stopped', async () => {
    await open('/still');
    later(11_000);
    const stopped = new AbortController();
    const waiting = runAction('browser_act', { kind: 'evaluate', fn: 'new Promise(() => {})' }, { remote: false, signal: stopped.signal, actor: { sessionId: chat } });
    await expect.poll(async () => (await controlNow()).state).toBe('agent');
    await new Promise(resolve => setTimeout(resolve, 300));
    const next = call('browser_act', { kind: 'evaluate', fn: '"mine"' });
    stopped.abort();
    expect(await waiting).toMatchObject({ ok: false, error: { message: 'The call was cancelled.' } });
    expect(await next).toMatchObject({ ok: true });
  });

  it('gives the page over once the agent\'s script is done, not while it still clicks', async () => {
    const screen = await open('/clicks');
    later(11_000);
    const waiting = call('browser_act', { kind: 'evaluate', fn: '(async () => { for (let i = 0; i < 5; i++) { await new Promise(resolve => setTimeout(resolve, 200)); document.querySelector("#more").click(); } })()' });
    await screen.until('its first click', view => Number(view.tab?.title) > 0);
    await runBrowserCommand(screen.id, screen.key, { kind: 'take-over' });
    expect((await controlNow()).state).toBe('taking');
    expect(await screen.click(100, 44)).toBe(false);
    expect(await waiting).toMatchObject({ ok: false, error: { message: expect.stringContaining('A person took over this tab. The evaluate went through first') } });
    await screen.until('control', view => view.state!.control.state === 'person' && view.tab?.title === '5');
    await runBrowserCommand(screen.id, screen.key, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: null });
  });

  it('takes the page from a script that never ends', async () => {
    const screen = await open('/still');
    later(11_000);
    const waiting = call('browser_act', { kind: 'evaluate', fn: 'window.never = new Promise(() => {})' });
    await screen.until('the agent', view => view.state!.control.state === 'agent');
    const asked = performance.now();
    await runBrowserCommand(screen.id, screen.key, { kind: 'take-over' });
    expect(await waiting).toMatchObject({ ok: false, error: { message: expect.stringContaining('A person took over this tab. A step was still running') } });
    expect(performance.now() - asked).toBeLessThan(TAKE_OVER_MS + 2_000);
    await screen.until('control', view => view.state!.control.state === 'person');
    await runBrowserCommand(screen.id, screen.key, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: screen.state!.control.requestId });
  });

  it('carries on in its own tab after the person looked at another', async () => {
    const screen = await open('/still');
    later(11_000);
    await result('browser_read');
    const mine = screen.state!.activeTabId!;
    later(60_000);
    await runBrowserCommand(screen.id, screen.key, { kind: 'new-tab', address: `${site.origin}/login` });
    await screen.until('their tab', view => view.tab?.title === 'Sign in');
    // At once, however recently they used theirs. They stay where they are, and see where it's working.
    await result('browser_act', { kind: 'evaluate', fn: 'document.title = "Planning was here"' });
    await screen.until('it working', view => view.state!.tabs.some(tab => tab.id === mine && tab.agent === 'agent' && tab.title === 'Planning was here'));
    expect([screen.tab?.title, screen.state!.control.state]).toEqual(['Sign in', 'free']);
    // Back on its tab, they go along when it goes on in another.
    await runBrowserCommand(screen.id, screen.key, { kind: 'select-tab', tabId: mine });
    later(60_000);
    await result('browser_tabs', { action: 'new' });
    await screen.until('its new tab', view => view.state!.tabs.length === 3 && view.tab!.blank);
    await result('browser_tabs', { action: 'select', index: screen.state!.tabs.findIndex(tab => tab.id === mine) });
    await screen.until('its first tab', view => view.state!.activeTabId === mine);
    // With that one gone, its refs name nothing. It looks again first.
    later(60_000);
    await runBrowserCommand(screen.id, screen.key, { kind: 'close-tab', tabId: mine });
    later(60_000);
    await expect(result('browser_act', { kind: 'evaluate', fn: 'document.title = "Wrong page"' })).rejects.toThrow('The tab you were using was closed');
    const seen = await result<{ title: string }>('browser_read');
    await result('browser_act', { kind: 'evaluate', fn: 'document.title = "Seen"' });
    expect(seen.title).not.toBe('Wrong page');
  });

  it('lets two chats of an agent work at once, and the person take over just one of them', async () => {
    await open('/still');
    later(60_000);
    const other = createChatSession({ harness: 'claude', type: 'execution', userId: 'local', workspaceId: profile.slice(3) }).id;
    const beside = new TestScreen({ profile, chat: other });
    screens.push(beside);
    const [screen] = screens;
    await beside.until('the browser', view => view.state?.activeTabId != null);
    const callAs = (sessionId: string, input: object) => runAction('browser_act', { profile, kind: 'evaluate', ...input }, { remote: true, actor: { sessionId } } as never);
    // Each finishes only once the other has begun.
    const started = 'document.title = "Mine"; for (let i = 0; i < 100 && !document.cookie.includes("both"); i++) await new Promise(resolve => setTimeout(resolve, 50)); return document.title';
    const first = callAs(chat, { fn: `(async () => { ${started} })()` });
    await screen.until('the first at work', view => view.state!.control.state === 'agent' && view.tab?.title === 'Mine');
    await runAction('browser_tabs', { profile, action: 'new' }, { remote: true, actor: { sessionId: other } } as never);
    await beside.until('its own tab', view => view.state!.activeTabId !== screen.state!.activeTabId && !!view.tab?.blank);
    const second = callAs(other, { fn: '(async () => { document.title = "Theirs"; await new Promise(resolve => setTimeout(resolve, 1500)); return document.title; })()' });
    // A new tab says no title, whatever a script gives it.
    await expect.poll(async () => (await getSession({ profile })).works.get(other)!.page.title()).toBe('Theirs');
    await beside.until('the second at work', view => view.state!.control.state === 'agent');
    expect(screen.state!.control.state).toBe('agent');
    expect(screen.state!.tabs.filter(tab => tab.agent === 'agent')).toHaveLength(2);
    // Only theirs stops.
    await runBrowserCommand(beside.id, beside.key, { kind: 'take-over' });
    expect(await second).toMatchObject({ ok: false, error: { message: expect.stringContaining('A person took over this tab') } });
    await beside.until('control', view => view.state!.control.state === 'person');
    expect(screen.state!.control.state).toBe('agent');
    await (await getSession({ profile })).works.get(chat)!.page.evaluate(() => { document.cookie = 'both=1'; });
    expect(await first).toMatchObject({ ok: true, result: { evalResult: 'Mine' } });
    // It can't take the tab, or close it, and goes on in its own.
    const at = screen.state!.tabs.findIndex(tab => tab.id === beside.state!.activeTabId);
    await expect(result('browser_tabs', { action: 'select', index: at })).rejects.toThrow('A person is using this tab');
    expect(await callAs(chat, { fn: 'document.title' })).toMatchObject({ ok: true });
    await runBrowserCommand(beside.id, beside.key, { kind: 'hand-back', tabId: beside.state!.activeTabId!, request: null });
    // And so is the one that was told it's in use.
    expect(told.mock.calls).toEqual([[other, 'done', null], [chat, 'done', null]]);
    await expect(result('browser_tabs', { action: 'close', index: at })).rejects.toThrow('Another chat is using that tab');
    await beside.leave();
    await runAction('browser_tabs', { profile, action: 'close', index: at }, { remote: true, actor: { sessionId: other } } as never);
  });

  it('leaves a tab opened from one the person has to them too, and gives both back together', async () => {
    const screen = await open('/popup');
    await result('browser_read');
    await runBrowserCommand(screen.id, screen.key, { kind: 'take-over' });
    const from = screen.state!.activeTabId!;
    await screen.click(100, 44);
    await screen.until('the popup', view => view.state!.activeTabId !== from && view.tab?.title === 'Still');
    expect(screen.state!.control.state).toBe('person');
    await expect(result('browser_read')).rejects.toThrow('A person is using this tab');
    const popup = screen.state!.tabs.findIndex(tab => tab.id === screen.state!.activeTabId);
    await expect(result('browser_tabs', { action: 'select', index: popup })).rejects.toThrow('A person is using this tab');
    await runBrowserCommand(screen.id, screen.key, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: null });
    expect((await result<{ title: string }>('browser_read')).title).toBe('Popup');
    await result('browser_tabs', { action: 'close', index: popup });
  });

  it('opens a request on the page it was about, wherever the browser is by then', async () => {
    const screen = await open('/login');
    later(11_000);
    await result('browser_open', { reason: 'Sign in to Northwind' });
    const card = listRecentChatEvents(chat)[0];
    const asked = screen.state!.activeTabId;
    await runBrowserCommand(screen.id, screen.key, { kind: 'new-tab', address: `${site.origin}/still` });
    await screen.until('another page', view => view.tab?.title === 'Still');
    expect(await openBrowserRequest(card.id, 'screen')).toMatchObject({ profile, name: 'Planning' });
    await screen.until('the page it asked about', view => view.state!.activeTabId === asked && view.state!.control.name === 'Planning');
    // Another page is theirs meanwhile, and its tab says where they're needed.
    await runBrowserCommand(screen.id, screen.key, { kind: 'select-tab', tabId: screen.state!.tabs.find(tab => tab.title === 'Still')!.id });
    await screen.until('asked on the other tab', view => view.tab?.title === 'Still' && view.state!.control.state === 'free' && view.state!.tabs.find(tab => tab.id === asked)?.agent === 'asked');
    await runBrowserCommand(screen.id, screen.key, { kind: 'select-tab', tabId: asked! });
    await runBrowserCommand(screen.id, screen.key, { kind: 'take-over' });
    await screen.until('the page it asked about again', view => view.state!.activeTabId === asked && view.state!.control.state === 'person');
    await runBrowserCommand(screen.id, screen.key, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: screen.state!.control.requestId });
    // Closed since, or in a browser it never was in: its site is the way in.
    later(60_000);
    for (const { id } of screen.state!.tabs) await runBrowserCommand(screen.id, screen.key, { kind: 'close-tab', tabId: id });
    await screen.until('nothing open', view => view.state!.tabs.length === 1 && view.state!.tabs[0].blank);
    await openBrowserRequest(card.id, 'screen');
    await screen.until('its site', view => view.tab?.url === `${site.origin}/`);
    expect(screen.state!.tabs).toHaveLength(1);
    await runBrowserCommand(screen.id, screen.key, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: screen.state!.control.requestId });
    await expect(openBrowserRequest('gone', 'screen')).rejects.toThrow('That request is gone.');
  });

  it('asks about the page it was on, not the one the person looked at since', async () => {
    const screen = await open('/login');
    later(11_000);
    await result('browser_read');
    const mine = screen.state!.activeTabId;
    later(60_000);
    await runBrowserCommand(screen.id, screen.key, { kind: 'new-tab', address: `${site.origin}/still` });
    await screen.until('their tab', view => view.tab?.title === 'Still');
    expect(await result('browser_open', { reason: 'Sign in to Northwind' })).toMatchObject({ asked: true, url: `${site.origin}/login` });
    expect(browserRequestView(listRecentChatEvents(chat)[0].raw)?.tabId).toBe(mine);
    await screen.until('the request', view => view.state!.tabs.find(tab => tab.id === mine)?.agent === 'asked');
    await runBrowserCommand(screen.id, screen.key, { kind: 'select-tab', tabId: mine! });
    await screen.until('what it asked', view => view.state!.control.requestId !== null);
    await runBrowserCommand(screen.id, screen.key, { kind: 'dismiss-request', request: screen.state!.control.requestId! });
  });

  it('keeps what a person downloads, without telling the agent it did it', async () => {
    const screen = await open('/files');
    await screen.click(60, 44);
    const saved = () => fs.existsSync(getAttachmentsDir()) ? fs.readdirSync(getAttachmentsDir()).filter(name => name.endsWith('.txt')) : [];
    await expect.poll(saved).toHaveLength(1);
    later(60_000);
    expect(await result('browser_act', { kind: 'evaluate', fn: 'document.title' })).toMatchObject({ downloads: [] });
    // However long the site takes to send it.
    later(60_000);
    await runBrowserCommand(screen.id, screen.key, { kind: 'go', address: `${site.origin}/report` });
    await screen.until('the report\'s page', view => view.tab?.title === 'Report' && !view.state!.loading);
    // The agent had it at another size. They click what they see once it's back at theirs.
    await screen.until('a picture at their size', view => view.frames.at(-1)?.width === DESKTOP_SIZE.width);
    await screen.click(60, 44);
    await new Promise(resolve => setTimeout(resolve, 300));
    later(30_000);
    // Again each time, since the click may not have got there yet.
    await expect.poll(() => { site.release(); return saved(); }).toHaveLength(2);
    later(60_000);
    expect(await result('browser_act', { kind: 'evaluate', fn: 'document.title' })).toMatchObject({ downloads: [] });
    later(60_000);
    await runBrowserCommand(screen.id, screen.key, { kind: 'go', address: `${site.origin}/files` });
    await screen.until('the files', view => view.tab?.title === 'Files' && !view.state!.loading);
    later(60_000);
    // Its own are its to report.
    await expect(result('browser_act', { kind: 'evaluate', fn: 'document.querySelector("a").click()' })).resolves.toMatchObject({ downloads: [{ originalName: 'plan.txt' }] });
  });

  it('answers a box nobody did, rather than hanging on it', async () => {
    const screen = await open('/confirm');
    await screen.click(100, 44);
    await screen.until('the box', view => view.state?.dialog != null);
    later(11_000);
    expect((await result<{ title: string }>('browser_read')).title).toBe('Kept');
    await screen.until('the box to go', view => view.state?.dialog == null);
  });

  it('closes a stuck browser at once, and its tabs come back', async () => {
    await open('/still');
    later(11_000);
    const stuck = call('browser_act', { kind: 'evaluate', fn: 'new Promise(() => {})' });
    await expect.poll(async () => (await controlNow()).state).toBe('agent');
    const closed = await runAction('browser_close', { profile }, { remote: false });
    expect(closed).toMatchObject({ ok: true, result: { closed: true } });
    expect(await stuck).toMatchObject({ ok: false });
    expect(await isBrowserOpen(profile)).toBe(false);
    await getSession({ profile, headless: true });
    const { tabs } = await result<{ tabs: Array<{ url: string }> }>('browser_tabs');
    expect(tabs.map(tab => tab.url)).toContain(`${site.origin}/still`);
  });

  it('reads the tab they went to when they write to the chat after', async () => {
    const screen = await open('/login');
    later(11_000);
    await result('browser_read');
    const mine = screen.state!.activeTabId!;
    later(1_000);
    await runBrowserCommand(screen.id, screen.key, { kind: 'new-tab', address: `${site.origin}/still` });
    await screen.until('their tab', view => view.tab?.title === 'Still');
    // They only looked, so it's on its own.
    expect((await result<{ title: string }>('browser_read')).title).toBe('Sign in');
    await runBrowserCommand(screen.id, screen.key, { kind: 'select-tab', tabId: mine });
    const theirs = screen.state!.tabs.find(tab => tab.title === 'Still')!.id;
    later(1_000);
    await runBrowserCommand(screen.id, screen.key, { kind: 'select-tab', tabId: theirs });
    later(20_000);
    insertChatEvent({ sessionId: chat, role: 'user', source: 'user', content: 'What does this page say?', createdAt: new Date(Date.now()).toISOString() });
    later(1_000);
    expect((await result<{ title: string }>('browser_read')).title).toBe('Still');
    await result('browser_act', { kind: 'evaluate', fn: 'document.title = "Read"' });
    await screen.until('it working there', view => view.state!.control.state === 'agent' && view.state!.activeTabId === theirs && view.tab!.title === 'Read');
  });

  it('shows an agent its page as a phone does, and the person theirs at their own size', async () => {
    const LOOK = '[innerWidth, matchMedia("(prefers-color-scheme: dark)").matches, matchMedia("(pointer: coarse)").matches].join(" ")';
    const seen = async () => (await result<{ evalResult: string }>('browser_act', { kind: 'evaluate', fn: LOOK })).evalResult;
    const asPhone = { device: 'phone', appearance: 'dark' };

    const screen = await open('/still');
    later(60_000);
    expect(await seen()).toMatch(/ false false$/);
    const act = await result<{ emulating: unknown }>('browser_act', { kind: 'emulate', device: 'phone', appearance: 'dark' });
    expect(act.emulating).toEqual(asPhone);
    expect(await seen()).toBe('390 true true');
    await screen.until('the phone\'s size', view => view.frames.at(-1)?.width === 390 && view.frames.at(-1)?.height === 844);
    // It stays that way from page to page, and the agent is told each time.
    expect((await result<{ emulating: unknown }>('browser_read', { url: `${site.origin}/still` })).emulating).toEqual(asPhone);
    expect(await seen()).toBe('390 true true');

    await runBrowserCommand(screen.id, screen.key, { kind: 'take-over' });
    await screen.until('their own size', view => view.frames.at(-1)?.width === DESKTOP_SIZE.width);
    const page = frontPage(await getSession({ profile }));
    await vi.waitFor(async () => expect(await (await page).evaluate(LOOK)).toBe(`${DESKTOP_SIZE.width} false false`));
    await runBrowserCommand(screen.id, screen.key, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: null });
    expect(await seen()).toBe('390 true true');

    const back = await result<{ emulating?: unknown }>('browser_act', { kind: 'emulate', device: 'computer', appearance: 'light' });
    expect(back.emulating).toBeUndefined();
    expect(await seen()).toMatch(/ false false$/);
    await screen.until('a computer\'s size', view => (view.frames.at(-1)?.width ?? 0) >= 1_000);
    await expect(result('browser_act', { kind: 'emulate' })).rejects.toThrow('needs a device');
  });

  it('opens an app running on this computer, and never Ri itself', async () => {
    expect((await result<{ title: string }>('browser_read', { url: site.origin })).title).toBe('Northwind');
    // The app's own page calls its own server, as it does in any browser.
    expect((await result<{ evalResult: boolean }>('browser_act', { kind: 'evaluate', fn: `fetch('/still').then(answer => answer.ok)` })).evalResult).toBe(true);
    vi.stubEnv('RI_PUBLIC_BASE_URL', site.origin);
    for (const [action, input] of [['browser_read', {}], ['browser_tabs', { action: 'new' }], ['browser_open', { reason: 'Look' }]] as const) {
      await expect(result(action, { ...input, url: site.origin })).rejects.toThrow('Ri itself');
    }
    vi.unstubAllEnvs();
  });

  it('says when a site wants a name and password, and keeps the one an agent gives out of the address', async () => {
    const inside = `${site.origin}/members`;
    const asked = await result<{ blocked?: { kind: string; message: string } }>('browser_read', { url: inside });
    expect(asked.blocked).toMatchObject({ kind: 'login', message: expect.stringContaining('name and password') });
    const read = await result<{ title: string; url: string; blocked?: object }>('browser_read', { url: inside.replace('://', '://sam:plan@') });
    expect(read).toMatchObject({ title: 'Members', url: inside });
    expect(read.blocked).toBeUndefined();
    expect((await frontPage(await getSession({ profile }))).url()).toBe(inside);
  });

  it('records what an agent does, as a video it can hand over', async () => {
    await result('browser_read', { url: `${site.origin}/clicks` });
    expect(await result('browser_record', { action: 'start' })).toEqual({ recording: true });
    const { content } = await result<{ content: string }>('browser_read');
    await result('browser_act', { kind: 'click', ref: /button "More" \[ref=(\w+)\]/.exec(content)![1] });
    const { attachment, seconds } = await result<{ attachment: Attachment; seconds: number }>('browser_record', { action: 'stop' });
    expect(attachment).toMatchObject({ originalName: expect.stringMatching(/ recording\.(mp4|webm)$/), mimeType: expect.stringMatching(/^video\//) });
    expect(fs.statSync(`${getAttachmentsDir()}/${attachment.fileName}`).size).toBeGreaterThan(1_000);
    expect(seconds).toBeGreaterThan(0);
    await expect(result('browser_record', { action: 'stop' })).rejects.toThrow('Nothing is being recorded');
  });
});
