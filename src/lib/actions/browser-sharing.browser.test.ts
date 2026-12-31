/** What stays the person's while agents work beside them, tab by tab, in a real Chromium. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startBrowserHome, TestScreen } from '@/test/fixtures/browser-home';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { setBrowserHandBack, tabControl } from '@/lib/browser/control';
import { getSession, openPages, tabOf } from '@/lib/browser/runtime';
import { findOnBrowserPage, openBrowserRequest, runBrowserCommand } from '@/lib/browser/viewer-service';
import { createChatSession, createWorkspace, insertChatEvent, listRecentChatEvents } from '@/lib/db/queries';
import { runAction } from './dispatch';

const chromium = testChromiumPath();
interface Read { title: string; content: string }
interface Acted { evalResult?: unknown; pageState: { title: string; url: string } }

describe.skipIf(!chromium)('agents beside a person, tab by tab', () => {
  let home: ReturnType<typeof startBrowserHome>;
  let site: TestSite;
  let workspaceId: string;
  let profile: string;
  const told = vi.fn();
  const screens: TestScreen[] = [];
  const servers: http.Server[] = [];
  const realNow = Date.now;
  let ahead = 0;

  beforeAll(async () => {
    Date.now = () => realNow() + ahead;
    home = startBrowserHome(chromium!);
    site = await startTestSite();
    setBrowserHandBack(told);
    workspaceId = createWorkspace({ name: 'Planning', cwd: home.root, isGit: false }).id;
    profile = `ws-${workspaceId}`;
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(screens.splice(0).map(screen => screen.leave()));
    for (const server of servers.splice(0)) { server.closeAllConnections(); server.close(); }
    told.mockClear();
    later(60 * 60_000);
  });
  afterAll(async () => { Date.now = realNow; await home.stop(profile); await site.close(); });

  const later = (ms: number) => { ahead += ms; };
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const newChat = () => createChatSession({ harness: 'claude', type: 'execution', userId: 'local', workspaceId }).id;
  /** One chat's calls. */
  const chatThat = (chat = newChat()) => {
    const call = (name: string, input: object = {}) => runAction(name, { profile, ...input }, { remote: true, actor: { sessionId: chat } } as never);
    const get = async <T>(name: string, input?: object) => {
      const envelope = await call(name, input);
      if (!envelope.ok) throw new Error(envelope.error?.message);
      return envelope.result as T;
    };
    return { chat, get, opens: (path: string) => get('browser_tabs', { action: 'new', url: path.startsWith('http') ? path : site.origin + path }) };
  };
  async function beside(chat: string, title: string): Promise<TestScreen> {
    const screen = new TestScreen({ profile, chat });
    screens.push(screen);
    await screen.until(title, view => view.tab?.title === title, 25_000);
    return screen;
  }
  const run = (screen: TestScreen, command: Parameters<typeof runBrowserCommand>[2]) => runBrowserCommand(screen.id, screen.key, command);
  const pageOn = async (screen: TestScreen, id = screen.state!.activeTabId) => openPages(await getSession({ profile })).find(page => tabOf(page).id === id)!;
  const writes = (chat: string, content: string) => insertChatEvent({ sessionId: chat, role: 'user', source: 'user', content, createdAt: new Date(Date.now()).toISOString() });
  const refOf = (content: string, name: string) => new RegExp(`"${name}".*?\\[ref=(\\w+)\\]`).exec(content)![1];
  async function serve(answer: http.RequestListener): Promise<string> {
    const server = http.createServer(answer);
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const html = (body: string) => `<!doctype html>${body}`;

  it('does nothing in another tab when its own is closed while it waits', async () => {
    const [mine, other] = [chatThat(), chatThat()];
    await mine.opens('/clicks');
    await mine.get('browser_read');
    await other.opens('/login');
    later(60_000);
    const theirs = await beside(other.chat, 'Sign in');
    await run(theirs, { kind: 'take-over' });
    await theirs.click(100, 44);
    theirs.type('private');
    const screen = await beside(mine.chat, '0');
    await screen.click(300, 300);
    // It waits for them to pause, and they close the tab it waits for.
    const act = mine.get<Acted>('browser_act', { kind: 'evaluate', fn: 'document.title = "Wrong tab"' });
    const refused = expect(act).rejects.toThrow('The tab you were using was closed');
    await wait(500);
    await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await refused;
    expect(await (await pageOn(theirs)).title()).toBe('Sign in');
  });

  it('has a window its click opened too, so the person can take over there', async () => {
    const at = await serve((request, response) => {
      response.setHeader('content-type', 'text/html');
      if (request.url !== '/form') return void response.end(html('<title>Opener</title><button onclick="window.open(\'/form\')">Sign in</button>'));
      // There to type in at once, and long in finishing.
      response.write(html(`<title>Northwind</title><input id="email" aria-label="Email" style="display:block;width:300px;height:40px;margin:24px"><p>${' '.repeat(4096)}`));
      setTimeout(() => response.end('</p>'), 4_000);
    });
    const agent = chatThat();
    await agent.opens(at);
    const { content } = await agent.get<Read>('browser_read');
    const screen = await beside(agent.chat, 'Opener');
    const first = screen.state!.activeTabId;
    const click = agent.get<Acted>('browser_act', { kind: 'click', ref: refOf(content, 'Sign in') });
    const stopped = expect(click).rejects.toThrow('A person took over this tab');
    await screen.until('the window, with the agent in it', view => view.state!.activeTabId !== first && view.state!.control.state === 'agent');
    await run(screen, { kind: 'take-over' });
    await screen.until('having it', view => view.state!.control.state === 'person');
    await screen.click(100, 44);
    screen.type('private');
    await stopped;
    await vi.waitFor(async () => expect(await (await pageOn(screen)).locator('#email').inputValue()).toBe('private'));
    // It's told once they hand back the one they took.
    expect(told).not.toHaveBeenCalled();
    await run(screen, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: null });
    await vi.waitFor(() => expect(told).toHaveBeenCalledWith(agent.chat, 'done', null, expect.anything()));
  });

  it('still has that window while it thinks, and goes back when it closes by itself', async () => {
    const at = await serve((request, response) => {
      response.setHeader('content-type', 'text/html');
      response.end(html(request.url === '/form' ? '<title>Northwind</title><button onclick="window.close()">Approve</button>' : '<title>Opener</title><button onclick="window.open(\'/form\')">Sign in</button>'));
    });
    const agent = chatThat();
    await agent.opens(at);
    const { content } = await agent.get<Read>('browser_read');
    const screen = await beside(agent.chat, 'Opener');
    const form = await agent.get<Acted & { pageState: { content: string } }>('browser_act', { kind: 'click', ref: refOf(content, 'Sign in') });
    expect(form.pageState.title).toBe('Northwind');
    await screen.until('the agent in it', view => view.tab?.title === 'Northwind' && view.state!.control.state === 'agent');
    const read = await agent.get<Read>('browser_read');
    expect((await agent.get<Acted>('browser_act', { kind: 'click', ref: refOf(read.content, 'Approve') })).pageState.title).toBe('Opener');
  });

  it('has done it when what it pressed closed the window before the click was over', async () => {
    const at = await serve((request, response) => {
      response.setHeader('content-type', 'text/html');
      response.end(html(request.url === '/form' ? '<title>Northwind</title><button onpointerdown="window.close()">Approve</button>' : '<title>Opener</title><button onclick="window.open(\'/form\')">Sign in</button>'));
    });
    const agent = chatThat();
    await agent.opens(at);
    for (const mode of ['snapshot', 'screenshot']) {
      const { content } = await agent.get<Read>('browser_read');
      await agent.get('browser_act', { kind: 'click', ref: refOf(content, 'Sign in') });
      const form = await agent.get<Read & { marks?: Array<{ mark: string }> }>('browser_read', { mode });
      const ref = mode === 'snapshot' ? refOf(form.content, 'Approve') : 'm1';
      expect((await agent.get<Acted>('browser_act', { kind: 'click', ref })).pageState.title).toBe('Opener');
    }
  });

  it('says when the window closed under what it was typing, since it may not all have gone in', async () => {
    const at = await serve((request, response) => {
      response.setHeader('content-type', 'text/html');
      response.end(html(request.url === '/form' ? '<title>Northwind</title><input aria-label="Code" oninput="if (this.value.length > 2) window.close()">' : '<title>Opener</title><button onclick="window.open(\'/form\')">Sign in</button>'));
    });
    const agent = chatThat();
    await agent.opens(at);
    for (const batch of [false, true]) {
      const { content } = await agent.get<Read>('browser_read');
      await agent.get('browser_act', { kind: 'click', ref: refOf(content, 'Sign in') });
      const step = { kind: 'type', ref: refOf((await agent.get<Read>('browser_read')).content, 'Code'), text: '123456' };
      const typed = await agent.get<Acted & { closed?: string }>(batch ? 'browser_batch' : 'browser_act', batch ? { steps: [step] } : step);
      expect(typed.pageState.title).toBe('Opener');
      expect(typed.closed).toContain('may not have');
    }
    expect(await agent.get('browser_act', { kind: 'wait', ms: 1 })).not.toHaveProperty('closed');
  });

  it('records nothing the person does in a tab they took', async () => {
    const agent = chatThat();
    await agent.opens('/login');
    await agent.get('browser_record', { action: 'start' });
    await agent.get('browser_act', { kind: 'wait', ms: 1_000 });
    const screen = await beside(agent.chat, 'Sign in');
    await run(screen, { kind: 'take-over' });
    await screen.click(100, 44);
    screen.type('private');
    await wait(2_000);
    const { seconds, ended } = await agent.get<{ seconds: number; ended: string }>('browser_record', { action: 'stop' });
    expect(ended).toContain('the person started using the tab');
    // It was cut there, rather than running on to when it was stopped.
    expect(seconds).toBeLessThan(5);
    await run(screen, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: null });
  });

  it('never closes the browser on someone to show it in a window', async () => {
    const [agent, other] = [chatThat(), chatThat()];
    await other.opens('/login');
    await agent.opens('/still');
    later(60_000);
    const screen = await beside(other.chat, 'Sign in');
    await run(screen, { kind: 'take-over' });
    await screen.click(100, 44);
    screen.type('private');
    await expect(agent.get('browser_open', { headless: false })).rejects.toThrow('A person is using this tab');
    await vi.waitFor(async () => expect(await (await pageOn(screen)).locator('#email').inputValue()).toBe('private'));
    await run(screen, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: null });
  });

  it('tells a chat when the window it asked about closed by itself', async () => {
    const agent = chatThat();
    await agent.opens('/popup');
    const { content } = await agent.get<Read>('browser_read');
    await agent.get('browser_act', { kind: 'click', ref: refOf(content, 'Open') });
    await agent.get('browser_open', { reason: 'Approve it on your phone' });
    const screen = await beside(agent.chat, 'Still');
    expect(screen.state!.control.state).toBe('asked');
    await (await pageOn(screen)).evaluate(() => { setTimeout(() => window.close(), 50); });
    await vi.waitFor(() => expect(told).toHaveBeenCalledWith(agent.chat, 'done', expect.objectContaining({ reason: 'Approve it on your phone' }), expect.anything()));
  });

  it('goes back to its own tab when a window closes later, never to another chat\'s', async () => {
    const at = await serve((request, response) => {
      response.setHeader('content-type', 'text/html');
      // It closes a while after it's approved, as sign-in windows do.
      response.end(html(request.url === '/form' ? '<title>Northwind</title><button onclick="setTimeout(() => window.close(), 2500)">Approve</button>' : '<title>Opener</title><button onclick="window.open(\'/form\')">Sign in</button>'));
    });
    const [agent, other] = [chatThat(), chatThat()];
    await agent.opens(at);
    await other.opens('/clicks');
    const press = async (name: string) => agent.get<Acted>('browser_act', { kind: 'click', ref: refOf((await agent.get<Read>('browser_read')).content, name) });
    expect((await press('Sign in')).pageState.title).toBe('Northwind');
    const form = openPages(await getSession({ profile })).at(-1)!;
    expect((await press('Approve')).pageState.title).toBe('Northwind');
    await other.get('browser_act', { kind: 'evaluate', fn: '1' });
    await vi.waitFor(() => expect(form.isClosed()).toBe(true), 10_000);
    // What it was about to do there isn't done anywhere else, however often it tries.
    for (let count = 0; count < 2; count++) await expect(agent.get('browser_act', { kind: 'evaluate', fn: 'document.title = "Wrong tab"' })).rejects.toThrow('The tab you were using was closed');
    expect((await agent.get<Read>('browser_read')).title).toBe('Opener');
    expect((await other.get<Read>('browser_read')).title).toBe('0');
  });

  it('starts over in a tab of its own when it closed the one it had', async () => {
    const [agent, other] = [chatThat(), chatThat()];
    const closeOwn = async () => {
      const { tabs } = await agent.get<{ tabs: Array<{ index: number; active: boolean }> }>('browser_tabs');
      await agent.get('browser_tabs', { action: 'close', index: tabs.find(({ active }) => active)!.index });
    };
    await agent.opens('/still');
    await other.opens('/clicks');
    await closeOwn();
    expect((await agent.get<Read>('browser_read')).title).toBe('');
    expect((await other.get<Read>('browser_read')).title).toBe('0');

    // A screen beside it comes along, whether it saw that tab close or was opened since.
    for (const early of [true, false]) {
      await agent.opens('/still');
      later(60_000);
      const watching = early ? await beside(agent.chat, 'Still') : null;
      await closeOwn();
      await other.get('browser_act', { kind: 'evaluate', fn: '1' });
      later(60_000);
      await watching?.until('another tab', view => view.tab?.title !== 'Still');
      const screen = watching ?? new TestScreen({ profile, chat: agent.chat });
      if (!watching) { screens.push(screen); await screen.until('a tab', view => !!view.tab); }
      await agent.get('browser_read', { url: `${site.origin}/keys` });
      await screen.until('where it went', view => view.tab?.title === 'Keys');
      await screen.leave();
    }
  });

  it('never loads anything over a page the person opened, though it was looking at it', async () => {
    const agent = chatThat();
    await agent.opens('/still');
    const screen = await beside(agent.chat, 'Still');
    const its = screen.state!.activeTabId!;
    await run(screen, { kind: 'new-tab', address: `${site.origin}/login` });
    await screen.until('their own', view => view.tab?.title === 'Sign in');
    const theirs = await pageOn(screen);
    await screen.click(100, 44);
    screen.type('private');
    await vi.waitFor(async () => expect(await theirs.locator('#email').inputValue()).toBe('private'));
    later(60_000);
    await run(screen, { kind: 'close-tab', tabId: its });
    later(15_000);
    await expect(agent.get('browser_act', { kind: 'evaluate', fn: '1' })).rejects.toThrow('The tab you were using was closed');
    expect((await agent.get<Read>('browser_read')).title).toBe('Sign in');
    expect((await agent.get<Read>('browser_read', { url: `${site.origin}/keys` })).title).toBe('Keys');
    expect(await theirs.locator('#email').inputValue()).toBe('private');
    // Its own from here on.
    const open = openPages(await getSession({ profile })).length;
    expect((await agent.get<Read>('browser_read', { url: `${site.origin}/still` })).title).toBe('Still');
    expect(openPages(await getSession({ profile }))).toHaveLength(open);
  });

  it('never closes a page the person opened or was the last to use, however many come after', async () => {
    const session = await getSession({ profile });
    const [reader, worker] = [chatThat(), chatThat()];
    const screen = new TestScreen({ profile, chat: reader.chat });
    screens.push(screen);
    await screen.until('a tab', view => !!view.tab, 25_000);
    await run(screen, { kind: 'new-tab', address: `${site.origin}/login` });
    await screen.until('their own', view => view.tab?.title === 'Sign in');
    const theirs = await pageOn(screen);
    await screen.click(100, 44);
    screen.type('private');
    await vi.waitFor(async () => expect(await theirs.locator('#email').inputValue()).toBe('private'));
    later(60_000);
    expect((await reader.get<Read>('browser_read')).title).toBe('Sign in');
    // And one a chat opened, that they went on in.
    await worker.opens('/keys');
    later(60_000);
    const other = await beside(worker.chat, 'Keys');
    const used = await pageOn(other);
    await other.click(100, 45);
    other.type('Plan');
    await vi.waitFor(async () => expect(await used.locator('#box').inputValue()).toBe('Plan'));
    await Promise.all([screen, other].map(each => each.leave()));
    later(11 * 60_000);
    for (let count = 0; count < 12; count++) { await chatThat().get('browser_read', { url: `${site.origin}/still` }); later(11 * 60_000); }
    expect([theirs, used].map(page => page.isClosed())).toEqual([false, false]);
    expect(openPages(session).length).toBeLessThan(14);
  }, 90_000);

  it('leaves a page of theirs where it is, though it chose that tab itself', async () => {
    const agent = chatThat();
    await agent.opens('/still');
    const screen = await beside(agent.chat, 'Still');
    await run(screen, { kind: 'new-tab', address: `${site.origin}/login` });
    await screen.until('their own', view => view.tab?.title === 'Sign in');
    const theirs = await pageOn(screen);
    await screen.leave();
    later(60_000);
    const index = openPages(await getSession({ profile })).indexOf(theirs);
    await agent.get('browser_tabs', { action: 'select', index });
    expect((await agent.get<Read>('browser_read')).title).toBe('Sign in');
    expect((await agent.get<Read>('browser_read', { url: `${site.origin}/keys` })).title).toBe('Keys');
    expect(await theirs.title()).toBe('Sign in');
  });

  it('stays in its tab while it works there, though it reads the one they picked at the same time', async () => {
    const agent = chatThat();
    await agent.opens('/still');
    const screen = await beside(agent.chat, 'Still');
    await run(screen, { kind: 'new-tab', address: `${site.origin}/keys` });
    await screen.until('the one they picked', view => view.tab?.title === 'Keys');
    later(15_000);
    writes(agent.chat, 'What does this page say?');
    later(15_000);
    const working = agent.get<Acted>('browser_act', { kind: 'wait', ms: 1_500 });
    await wait(700);
    expect((await agent.get<Read>('browser_read')).title).toBe('Still');
    expect((await working).pageState.title).toBe('Still');
  });

  it('never loads anything over what the person typed in a tab of its own', async () => {
    const agent = chatThat();
    const count = async () => openPages(await getSession({ profile })).length;
    for (const picked of [true, false]) {
      await agent.opens('/login');
      const session = await getSession({ profile });
      const theirs = session.works.get(agent.chat)!.page;
      if (picked) await agent.opens('/still');
      later(60_000);
      const screen = await beside(agent.chat, picked ? 'Still' : 'Sign in');
      if (picked) { await run(screen, { kind: 'select-tab', tabId: tabOf(theirs).id }); await screen.until('the form', view => view.tab?.title === 'Sign in'); }
      await screen.click(100, 44);
      screen.type('draft');
      const typed = () => theirs.locator('#email').inputValue();
      await vi.waitFor(async () => expect(await typed()).toBe('draft'));
      later(15_000);
      writes(agent.chat, 'Look at this, and compare it with the other one.');
      later(15_000);
      expect((await agent.get<Read>('browser_read')).title).toBe('Sign in');
      expect((await agent.get<Read>('browser_read', { url: `${site.origin}/keys` })).title).toBe('Keys');
      expect(await theirs.title()).toBe('Sign in');
      expect(await typed()).toBe('draft');
      // One tab for that, and not another for each page after it.
      const open = await count();
      await agent.get('browser_read', { url: `${site.origin}/still` });
      expect(await count()).toBe(open);
      await screen.leave();
    }
  });

  it('nor over what they type while it waits for them to pause', async () => {
    const agent = chatThat();
    await agent.opens('/login');
    const { page } = (await getSession({ profile })).works.get(agent.chat)!;
    later(60_000);
    const screen = await beside(agent.chat, 'Sign in');
    await screen.click(100, 44);
    const visit = agent.get<Read>('browser_read', { url: `${site.origin}/keys` });
    await wait(500);
    screen.type('draft');
    await vi.waitFor(async () => expect(await page.locator('#email').inputValue()).toBe('draft'));
    later(15_000);
    expect((await visit).title).toBe('Keys');
    expect(await page.locator('#email').inputValue()).toBe('draft');
    await screen.until('where it went', view => view.tab?.title === 'Keys');
  });

  it('goes on in its tab once they handed it back, or only clicked there', async () => {
    const agent = chatThat();
    await agent.opens('/login');
    const { page } = (await getSession({ profile })).works.get(agent.chat)!;
    const screen = await beside(agent.chat, 'Sign in');
    await run(screen, { kind: 'take-over' });
    await screen.until('having it', view => view.state!.control.state === 'person');
    await screen.click(100, 44);
    screen.type('private');
    await vi.waitFor(async () => expect(await page.locator('#email').inputValue()).toBe('private'));
    await run(screen, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: null });
    await agent.get('browser_read', { url: `${site.origin}/still` });
    expect(await page.title()).toBe('Still');
    later(60_000);
    await screen.until('the page', view => view.tab?.title === 'Still');
    await screen.click(300, 300);
    later(15_000);
    await agent.get('browser_read', { url: `${site.origin}/keys` });
    expect(await page.title()).toBe('Keys');
  });

  it('does what it was about to do where it was, though it looks at a tab they have meanwhile', async () => {
    const [agent, other] = [chatThat(), chatThat()];
    await agent.opens('/still');
    const its = (await getSession({ profile })).works.get(agent.chat)!.page;
    const screen = await beside(agent.chat, 'Still');
    await run(screen, { kind: 'new-tab', address: `${site.origin}/login` });
    await screen.until('their own', view => view.tab?.title === 'Sign in');
    later(15_000);
    writes(agent.chat, 'What does this page say?');
    later(15_000);
    await run(screen, { kind: 'take-over' });
    await other.get('browser_tabs', { action: 'select', index: openPages(await getSession({ profile })).indexOf(its) });
    const busy = other.get('browser_act', { kind: 'wait', ms: 2_500 });
    await wait(300);
    const act = agent.get<Acted>('browser_act', { kind: 'wait', ms: 1 });
    await wait(300);
    const look = agent.get<Read>('browser_read');
    await busy;
    expect((await act).pageState.title).toBe('Still');
    // It has gone on where it was since they picked theirs.
    expect((await look).title).toBe('Still');

    // The same when it looks first: it's refused, and still where it was.
    await run(screen, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: null });
    const theirs = screen.state!.activeTabId!;
    await run(screen, { kind: 'select-tab', tabId: tabOf(its).id });
    await run(screen, { kind: 'select-tab', tabId: theirs });
    later(15_000);
    writes(agent.chat, 'And now?');
    later(15_000);
    await run(screen, { kind: 'take-over' });
    await expect(agent.get('browser_read')).rejects.toThrow('A person is using this tab');
    expect((await agent.get<Acted>('browser_act', { kind: 'wait', ms: 1 })).pageState.title).toBe('Still');
    await run(screen, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: null });
  });

  it('gives a link they open behind to the agent whose page they were on, with another\'s open beside it', async () => {
    const also = `ws-${createWorkspace({ name: 'Research', cwd: home.root, isGit: false }).id}`;
    const agent = chatThat();
    await agent.opens('/keys');
    later(60_000);
    const first = await beside(agent.chat, 'Keys');
    const second = new TestScreen({ profile: also });
    screens.push(second);
    await second.until('a tab', view => !!view.tab, 25_000);
    await run(second, { kind: 'go', address: site.origin });
    await second.until('the page', view => view.tab?.title === 'Northwind' && view.frames.at(-1)?.tabId === view.state!.activeTabId);
    await run(second, { kind: 'take-over' });
    const page = openPages(await getSession({ profile: also })).find(each => tabOf(each).id === second.state!.activeTabId)!;
    const link = (await page.locator('a').boundingBox())!;
    const count = async (of: string) => openPages(await getSession({ profile: of })).length;
    const [mine, theirs] = [await count(profile), await count(also)];
    await first.click(100, 45);
    await wait(300);
    const mouse = { kind: 'mouse' as const, ...second.at(Math.round(link.x + 10), Math.round(link.y + 10)), button: 'left' as const, clicks: 1, modifiers: process.platform === 'darwin' ? 4 : 2 };
    second.send({ ...mouse, action: 'down' }, { ...mouse, action: 'up' });
    await vi.waitFor(async () => expect(await count(profile) + await count(also)).toBe(mine + theirs + 1), 10_000);
    expect(await count(also)).toBe(theirs + 1);
    await run(second, { kind: 'hand-back', tabId: second.state!.activeTabId!, request: null });
  });

  it('ends a recording when the person uses the tab, though nobody had it', async () => {
    const agent = chatThat();
    await agent.opens('/login');
    const screen = await beside(agent.chat, 'Sign in');
    await agent.get('browser_record', { action: 'start' });
    await agent.get('browser_act', { kind: 'wait', ms: 1_000 });
    later(60_000);
    await screen.click(100, 44);
    screen.type('private');
    await wait(2_500);
    const { seconds, ended } = await agent.get<{ seconds: number; ended?: string }>('browser_record', { action: 'stop' });
    expect(ended).toContain('the person started using the tab');
    expect(seconds).toBeLessThan(4);
  });

  it('keeps a link they open behind the tab they took as private as that one', async () => {
    const [agent, other] = [chatThat(), chatThat()];
    await agent.opens('/');
    const screen = await beside(agent.chat, 'Northwind');
    await run(screen, { kind: 'take-over' });
    const link = (await (await pageOn(screen)).locator('a').boundingBox())!;
    await screen.until('a picture', view => view.frames.length > 0);
    const mouse = { kind: 'mouse' as const, ...screen.at(Math.round(link.x + 10), Math.round(link.y + 10)), button: 'left' as const, clicks: 1, modifiers: process.platform === 'darwin' ? 4 : 2 };
    const before = screen.state!.tabs.length;
    screen.send({ ...mouse, action: 'down' }, { ...mouse, action: 'up' });
    await screen.until('the tab behind', view => view.state!.tabs.length > before && view.state!.tabs.at(-1)!.title === 'Sign in');
    const listed = async () => (await other.get<{ tabs: Array<{ title: string; url: string; in_use?: string }> }>('browser_tabs')).tabs.at(-1)!;
    expect(await listed()).toMatchObject({ title: '', url: '', in_use: 'a person' });
    await run(screen, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: null });
    expect(await listed()).toMatchObject({ title: 'Sign in' });
  });

  it('hands back the tab they pressed it for, though the screen just went to another', async () => {
    const [one, two] = [chatThat(), chatThat()];
    const tabs: string[] = [];
    const screen = new TestScreen({ profile });
    screens.push(screen);
    for (const [chat, path, title] of [[one, '/keys', 'Keys'], [two, '/still', 'Still']] as const) {
      await chat.opens(path);
      const id = tabOf((await getSession({ profile })).works.get(chat.chat)!.page).id;
      await screen.until('it', view => !!view.state?.tabs.some(tab => tab.id === id && tab.title === title), 25_000);
      await run(screen, { kind: 'select-tab', tabId: id });
      await run(screen, { kind: 'take-over' });
      tabs.push(id);
    }
    await run(screen, { kind: 'hand-back', tabId: tabs[0], request: null });
    expect(tabs.map(id => tabControl({ profile, id }).state === 'person')).toEqual([false, true]);
    await run(screen, { kind: 'hand-back', tabId: 'gone', request: null });
    await run(screen, { kind: 'hand-back', tabId: tabs[1], request: null });
    expect(tabControl({ profile, id: tabs[1] }).state).not.toBe('person');
  });

  it('tells a chat which tab it has back, once it went on in another', async () => {
    const { handBackNote } = await import('@/lib/browser/hand-back');
    const agent = chatThat();
    await agent.opens('/keys');
    const screen = await beside(agent.chat, 'Keys');
    const theirs = await pageOn(screen);
    await run(screen, { kind: 'take-over' });
    await expect(agent.get('browser_read')).rejects.toThrow('A person is using this tab');
    await agent.opens('/still');
    await run(screen, { kind: 'select-tab', tabId: tabOf(theirs).id });
    await run(screen, { kind: 'hand-back', tabId: screen.state!.activeTabId!, request: null });
    await vi.waitFor(() => expect(told).toHaveBeenCalledExactlyOnceWith(agent.chat, 'done', null, tabOf(theirs)));
    // By its address. Its number is another tab's once one before it closes.
    expect(handBackNote(agent.chat, 'done', null, tabOf(theirs))).toContain(`It's the one at ${site.origin}/keys. If you've gone on in another tab since, select it in browser_tabs first.`);
    expect(handBackNote(agent.chat, 'done', null, { profile, id: 'gone' })).not.toContain('browser_tabs');
  });

  it('opens what a chat asked for without moving a screen beside another chat, or on another device', async () => {
    const [agent, other] = [chatThat(), chatThat()];
    await agent.opens('/login');
    await agent.get('browser_open', { reason: 'Sign in to Northwind' });
    const card = listRecentChatEvents(agent.chat)[0];
    await other.opens('/keys');
    later(60_000);
    const [busy, free, elsewhere] = [await beside(other.chat, 'Keys'), new TestScreen({ profile }), new TestScreen({ profile }, 'another device')];
    screens.push(free, elsewhere);
    for (const each of [free, elsewhere]) await each.until('a tab', view => !!view.tab, 25_000);
    const writing = busy.state!.activeTabId;
    await busy.click(100, 45);
    // It moves, whatever they did there a moment ago: that's where they press the button.
    for (const each of [free, elsewhere]) await each.until('the same page', view => view.state!.activeTabId === writing);
    await openBrowserRequest(card.id, 'screen');
    await free.until('what it asked for', view => view.tab?.title === 'Sign in');
    await wait(500);
    expect([busy, elsewhere].map(each => each.state!.activeTabId)).toEqual([writing, writing]);
    await run(free, { kind: 'dismiss-request', request: card.id });
  });

  it('leaves the person where they went on reading after they closed its tab', async () => {
    const [agent, other] = [chatThat(), chatThat()];
    await other.opens('/clicks');
    await agent.opens('/still');
    later(60_000);
    // Browser on its own, beside no chat.
    const screen = new TestScreen({ profile });
    screens.push(screen);
    await screen.until('its tab', view => view.tab?.title === 'Still', 25_000);
    await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await screen.until('the next one', view => !!view.tab && view.tab.title !== 'Still');
    const reading = screen.state!.activeTabId;
    later(5 * 60_000);
    await agent.get('browser_read', { url: `${site.origin}/keys` });
    await wait(1_000);
    expect(screen.state!.activeTabId).toBe(reading);
  });

  it('works in a window it opens, though a step before was left behind on a stuck page', async () => {
    const at = await serve((request, response) => {
      response.setHeader('content-type', 'text/html');
      response.end(html(request.url === '/form' ? '<title>Northwind</title>' : '<title>Opener</title><button onclick="window.open(\'/form\')">Sign in</button>'));
    });
    const agent = chatThat();
    const cancelled = async (input: object, ms: number) => {
      const stop = new AbortController();
      const step = runAction('browser_act', { profile, ...input }, { remote: true, actor: { sessionId: agent.chat }, signal: stop.signal } as never);
      await wait(ms);
      stop.abort();
      expect((await step).ok).toBe(false);
    };
    await agent.opens('/freeze?ms=30000');
    const { content } = await agent.get<Read>('browser_read');
    await cancelled({ kind: 'click', ref: refOf(content, 'Work') }, 2_000);
    // The page answers nothing now, so this one can't even stop.
    await cancelled({ kind: 'press', key: 'Enter' }, 1_000);
    await agent.opens(at);
    const { content: next } = await agent.get<Read>('browser_read');
    expect((await agent.get<Acted>('browser_act', { kind: 'click', ref: refOf(next, 'Sign in') })).pageState.title).toBe('Northwind');
    const form = openPages(await getSession({ profile })).at(-1)!;
    expect(tabControl(tabOf(form)).state).toBe('agent');
  }, 60_000);

  it('leaves a tab open that the person was asked about by another chat', async () => {
    const [agent, other] = [chatThat(), chatThat()];
    await agent.opens('/login');
    await agent.get('browser_open', { reason: 'Sign in to Northwind' });
    later(60_000);
    const { tabs } = await other.get<{ tabs: Array<{ index: number; title: string; in_use?: string }> }>('browser_tabs');
    const asked = tabs.findLast(({ title }) => title === 'Sign in')!;
    expect(asked.in_use).toBe('another chat');
    await expect(other.get('browser_tabs', { action: 'close', index: asked.index })).rejects.toThrow('Another chat is using that tab.');
    expect(told).not.toHaveBeenCalled();
    // The one that asked can.
    await agent.get('browser_tabs', { action: 'close', index: asked.index });
  });

  it('keeps a tab the person was asked about, however many come after', async () => {
    const agent = chatThat();
    await agent.opens('/keys');
    await agent.get('browser_open', { reason: 'Enter the code' });
    for (let count = 0; count < 9; count++) await chatThat().opens('/still');
    later(11 * 60_000);
    for (let count = 0; count < 3; count++) await chatThat().get('browser_read', { url: `${site.origin}/plan` });
    const asked = openPages(await getSession({ profile })).filter(page => tabControl(tabOf(page)).state === 'asked');
    expect(await Promise.all(asked.map(page => page.title()))).toEqual(['Keys']);
  }, 90_000);

  it('doesn\'t read Ri when a link or a redirect leads there', async () => {
    const at = await serve((request, response) => {
      if (request.url === '/go') return void response.writeHead(302, { location: `${site.origin}/still` }).end();
      response.setHeader('content-type', 'text/html');
      response.end(html(`<title>Public page</title><a href="${site.origin}/still">Next</a>`));
    });
    vi.stubEnv('RI_PUBLIC_BASE_URL', site.origin);
    const agent = chatThat();
    await expect(agent.get('browser_read', { url: `${at}/go` })).rejects.toThrow('This page is Ri itself');
    const { content } = await agent.get<Read>('browser_read', { url: at });
    await expect(agent.get('browser_act', { kind: 'click', ref: refOf(content, 'Next') })).rejects.toThrow('This page is Ri itself');
    await expect(agent.get('browser_act', { kind: 'evaluate', fn: 'document.title' })).rejects.toThrow('This page is Ri itself');
    expect((await agent.get<Read>('browser_read', { url: at })).title).toBe('Public page');
  });

  it('does what each chat asks, when two of them call it the same', async () => {
    const press = { kind: 'evaluate', fn: '(document.querySelector("#more").click(), document.title)', idempotency_key: 'submit-1' };
    for (const agent of [chatThat(), chatThat()]) {
      await agent.opens('/clicks');
      expect((await agent.get<Acted>('browser_act', press)).evalResult).toBe('1');
      // Sent again, it isn't done again.
      expect((await agent.get<Acted>('browser_act', press)).evalResult).toBe('1');
      expect((await agent.get<Acted>('browser_act', { kind: 'evaluate', fn: 'window.n' })).evalResult).toBe(1);
    }
  });

  it('keeps its phone after someone looked at the page and left', async () => {
    const agent = chatThat();
    await agent.opens('/still');
    const seen = async () => (await agent.get<Acted>('browser_act', { kind: 'evaluate', fn: '[innerWidth, devicePixelRatio, matchMedia("(pointer: coarse)").matches].join(" ")' })).evalResult;
    await agent.get('browser_act', { kind: 'emulate', device: 'phone' });
    expect(await seen()).toBe('390 2 true');
    for (const ms of [0, 60_000]) {
      later(ms);
      const screen = await beside(agent.chat, 'Still');
      await screen.until('a picture', view => view.frames.length > 0);
      await screen.leave();
      expect(await seen()).toBe('390 2 true');
    }
  });

  it('leaves no marks where the person looked for words', async () => {
    const agent = chatThat();
    await agent.opens('/still');
    later(60_000);
    const screen = await beside(agent.chat, 'Still');
    const id = screen.state!.activeTabId!;
    const page = await pageOn(screen);
    const marks = () => page.evaluate(() => CSS.highlights.size);
    const find = () => findOnBrowserPage(screen.id, screen.key, id, 'moves', 'here');
    expect(await find()).toEqual({ at: 1, of: 1 });
    expect(await marks()).toBe(2);
    later(11_000);
    await agent.get('browser_act', { kind: 'wait', ms: 1 });
    expect(await marks()).toBe(0);

    later(60_000);
    await find();
    expect(await marks()).toBe(2);
    await run(screen, { kind: 'new-tab', address: `${site.origin}/keys` });
    await vi.waitFor(async () => expect(await marks()).toBe(0));
  });
});
