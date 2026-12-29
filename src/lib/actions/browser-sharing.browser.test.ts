/** What stays the person's while agents work beside them, tab by tab, in a real Chromium. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startBrowserHome, TestScreen } from '@/test/fixtures/browser-home';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { setBrowserHandBack, tabControl } from '@/lib/browser/control';
import { getSession, openPages, tabOf } from '@/lib/browser/runtime';
import { findOnBrowserPage, runBrowserCommand } from '@/lib/browser/viewer-service';
import { createChatSession, createWorkspace } from '@/lib/db/queries';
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
    await run(screen, { kind: 'hand-back', request: null });
    await vi.waitFor(() => expect(told).toHaveBeenCalledWith(agent.chat, 'done', null));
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
    expect(ended).toContain('the person took the tab');
    // It was cut there, rather than running on to when it was stopped.
    expect(seconds).toBeLessThan(5);
    await run(screen, { kind: 'hand-back', request: null });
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
    await run(screen, { kind: 'hand-back', request: null });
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
    await vi.waitFor(() => expect(told).toHaveBeenCalledWith(agent.chat, 'done', expect.objectContaining({ reason: 'Approve it on your phone' })));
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
