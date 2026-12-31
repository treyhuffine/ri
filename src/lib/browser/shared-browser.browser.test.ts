/** One browser for the person and their agents, each with their own tabs, in a real Chromium. */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { writeAuthConfig } from '@/lib/auth/config-file';
import { getBrowserProfileDir, getBrowserProfilesDir } from '@/lib/config/paths';
import { createNamedBrowserProfile, deleteNamedBrowserProfile, listNamedBrowserProfiles } from '@/lib/db/browser-profile-queries';
import { createWorkspace, getWorkspace, updateWorkspace } from '@/lib/db/queries';
import { processState } from '@/lib/process-state';
import { by, startBrowserHome, TestScreen } from '@/test/fixtures/browser-home';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { performAct } from './act';
import { takeTab, tabControl, withAgentTurn, type BrowserCaller } from './control';
import { listBrowserHistory } from './history';
import { createProfile, deleteProfile, renameProfile } from './manage-profiles';
import { browserFor, listBrowserIdentities, profileInReach } from './profiles';
import { filledIn, frontPage, getSession, isOpen, leaveOtherBrowser, listTabs, moveTo, newTab, openPages, openSessionOf, stopBrowser, tabOf, tendIncognito, touchSession, usedByOthers, workFor, type BrowserSession } from './runtime';
import { forgetClosedIncognito, getRunningEndpoint, isBrowserOpen, openOrConnect, withCookies } from './session';
import { captureSnapshot } from './snapshot';
import { readTabs } from './tab-owners';
import { runBrowserCommand } from './viewer-service';

const chromium = testChromiumPath();

describe.skipIf(!chromium)('one browser for the person and their agents', () => {
  let home: ReturnType<typeof startBrowserHome>;
  let server: http.Server;
  let origin: string;
  const requests: string[] = [];
  /** Pages whose sign-in ran out, and ones whose site is off. */
  const expired = new Set<string>(), off = new Set<string>();
  /** Ones that take a while to answer, and a while more to be all there. */
  const slow = new Set<string>();
  const screens: TestScreen[] = [];
  const names: string[] = [];

  beforeAll(async () => {
    home = startBrowserHome(chromium!);
    server = http.createServer(async (request, response) => {
      const url = new URL(request.url!, origin);
      requests.push(url.pathname);
      if (off.has(url.pathname)) return void request.socket.destroy();
      response.setHeader('cache-control', 'no-store');
      if (expired.has(url.pathname)) return void response.writeHead(302, { location: '/login' }).end();
      const who = url.searchParams.get('in');
      if (who !== null) response.setHeader('set-cookie', `who=${who}; Path=/; HttpOnly; Max-Age=${who ? 86400 : 0}`);
      if (url.pathname.endsWith('.txt')) return void response.setHeader('content-disposition', 'attachment').end(url.pathname);
      const now = who ?? /who=(\w+)/.exec(request.headers.cookie ?? '')?.[1];
      response.setHeader('content-type', 'text/html');
      if (slow.has(url.pathname)) {
        await new Promise(resolve => setTimeout(resolve, 600));
        response.write('<!doctype html>');
        await new Promise(resolve => setTimeout(resolve, 900));
      }
      response.end(`<!doctype html><title>${now || 'nobody'}</title><style>a,button{display:block;width:300px;height:40px}body{margin:0}</style>
        <a id="new" href="/opened" target="_blank" rel="noreferrer">New tab</a><a id="plain" href="/behind">Plain</a><a id="file" href="/${url.pathname.slice(1)}.txt">File</a><button id="ask" onclick="this.textContent=confirm('Sure?')?'Yes':'No'">Ask</button><p>${url.pathname}</p>`);
    }).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await Promise.all(screens.splice(0).map(screen => screen.leave()));
    await Promise.all([...names.splice(0), 'agent'].map(name => stopBrowser(name, { whole: true })));
    fs.rmSync(getBrowserProfilesDir(), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    for (const { id } of listNamedBrowserProfiles()) deleteNamedBrowserProfile(id);
    configure({ idle: 0 });
    expired.clear();
    off.clear();
    slow.clear();
  });
  afterAll(async () => { await home.stop(); server.closeAllConnections(); server.close(); });

  const configure = ({ idle }: { idle: number }) => writeAuthConfig({ browserEnabled: true, browserHeadlessDefault: true, browserIdleCloseMs: idle, browserChromiumPath: chromium! });
  const makeProfile = (name: string) => { const { id } = createNamedBrowserProfile({ name }); names.push(id); return id; };
  const makeAgent = (name: string, browserProfileId: string | null = null) => {
    const profile = `ws-${createWorkspace({ name, cwd: home.root, isGit: false, browserProfileId }).id}`;
    names.push(profile);
    return profile;
  };
  const start = (profile: string) => getSession({ profile, headless: true });
  const at = async (profile: string, address: string): Promise<Page> => {
    const page = await frontPage(await start(profile));
    await page.goto(origin + address);
    return page;
  };
  const openTab = async (session: BrowserSession) => moveTo(session, null, await newTab(session)).page;
  const inFront = async (profile: string) => tabOf(await frontPage(await start(profile)));
  const inTurn = <T,>(profile: string, caller: BrowserCaller, work: (turn: { signal: AbortSignal }) => Promise<T>) => withAgentTurn(profile, caller, async () => ({ tab: await inFront(profile) }), work);
  const paths = (session: BrowserSession) => openPages(session).map(page => page.url().replace(origin, ''));
  const watch = async (target: ConstructorParameters<typeof TestScreen>[0]) => {
    const screen = new TestScreen(target);
    screens.push(screen);
    await screen.until('the browser', view => view.state?.activeTabId != null, 25_000);
    return screen;
  };

  it('signs in once for everyone, in one browser where nobody sees another\'s tabs', async () => {
    const [planning, writing] = [makeAgent('Planning'), makeAgent('Writing')];
    await at('agent', '/person?in=Robin');
    // The very first page an agent opens is signed in.
    expect(await (await at(planning, '/plan')).title()).toBe('Robin');
    expect(await (await at(writing, '/write')).title()).toBe('Robin');
    const [person, one, two] = await Promise.all(['agent', planning, writing].map(start));
    expect(new Set([person, one, two].map(({ agent }) => agent)).size).toBe(1);
    expect([person, one, two].map(paths)).toEqual([['/person?in=Robin'], ['/plan'], ['/write']]);
    expect((await listTabs(one, null)).map(({ index, title, active }) => ({ index, title, active }))).toEqual([{ index: 0, title: 'Robin', active: true }]);
    // Signing out is everyone's too, and so is one an agent makes.
    await at(writing, '/write?in=');
    expect(await (await at('agent', '/person')).title()).toBe('nobody');
    await at(planning, '/plan?in=Sam');
    expect(await (await at('agent', '/person')).title()).toBe('Sam');
    // Each keeps a list of where it's been, and an agent that has browsed is one the person can look at.
    await vi.waitFor(() => expect(listBrowserIdentities().map(({ name }) => name)).toEqual(['Your browser', 'Incognito', 'Planning', 'Writing']), { timeout: 5_000 });
    // A name of an agent's own is someone else.
    names.push('tester');
    expect(await (await at('tester', '/test')).title()).toBe('nobody');
    expect((await start('tester')).agent).not.toBe(person.agent);
  }, 60_000);

  it('lets agents work side by side, and a person takes over only the one they\'re at', async () => {
    const agents = ['One', 'Two', 'Three'].map(name => makeAgent(name));
    for (const agent of agents) await at(agent, `/${agent}`);
    let taken!: () => void;
    const until = new Promise<void>(resolve => { taken = resolve; });
    const caller = (name: string) => ({ chat: null, name });
    const begun: string[] = [];
    const working = agents.map(agent => inTurn(agent, caller(agent), async turn => {
      const session = await start(agent);
      const work = await workFor(session, by(null), 'look');
      begun.push(agent);
      await until;
      await performAct(work, { kind: 'evaluate', fn: 'document.querySelector("p").textContent' });
      return { stopped: turn.signal.aborted, page: session.front.url() };
    }));
    await vi.waitFor(() => expect(begun).toHaveLength(3));
    const tabs = await Promise.all(agents.map(inFront));
    expect(tabs.map(tab => tabControl(tab).state)).toEqual(['agent', 'agent', 'agent']);
    takeTab(tabs[1]);
    taken();
    expect(await Promise.all(working)).toEqual(agents.map((agent, index) => ({ stopped: index === 1, page: `${origin}/${agent}` })));
    expect(tabControl(tabs[1]).state).toBe('person');
    await expect(inTurn(agents[1], caller('Two'), async () => 'ran')).rejects.toThrow('A person is using this tab');
    expect(await inTurn(agents[0], caller('One'), async () => 'ran')).toBe('ran');
  }, 60_000);

  it('gives tabs, downloads and boxes to whoever\'s page they came from', async () => {
    const [planning, writing] = [makeAgent('Planning'), makeAgent('Writing')];
    await at(planning, '/plan');
    await at(writing, '/write');
    const [one, two] = [await start(planning), await start(writing)];
    // Both open a tab from a link at once, and both are told about their own.
    const click = async (session: BrowserSession, link: string) => {
      const ref = new RegExp(`"${link}" \\[ref=(\\w+)\\]`).exec((await captureSnapshot((await workFor(session, by(null), 'look')).page)).text)![1];
      return performAct(await workFor(session, by(null), 'refs'), { kind: 'click', ref });
    };
    const [first, second] = await Promise.all([click(one, 'New tab'), click(two, 'New tab')]);
    expect([first.newTab, second.newTab].map(tab => tab?.index)).toEqual([1, 1]);
    expect([paths(one), paths(two)]).toEqual([['/plan', '/opened'], ['/write', '/opened']]);
    for (const session of [one, two]) moveTo(session, null, openPages(session)[0]);
    const [mine, theirs] = await Promise.all([click(one, 'File'), click(two, 'File')]);
    expect([mine, theirs].map(({ downloads }) => downloads.map(file => file.originalName))).toEqual([['plan.txt'], ['write.txt']]);
    expect([one, two].map(({ downloads }) => downloads.list.map(({ name, state }) => `${name} ${state}`))).toEqual([['plan.txt done'], ['write.txt done']]);
    // One says yes to its page's question while the other's is answered no.
    const ask = async (session: BrowserSession, acceptDialog: boolean) => performAct(await workFor(session, by(null), 'look'), { kind: 'evaluate', fn: `document.querySelector('#ask').click(); document.querySelector('#ask').textContent`, acceptDialog });
    expect((await Promise.all([ask(one, true), ask(two, false)])).map(({ evalResult }) => evalResult)).toEqual(['Yes', 'No']);
  }, 60_000);

  it('shows a person and an agent\'s page at once, and a tab opened behind stays with the page it\'s from', async () => {
    const planning = makeAgent('Planning');
    const [yours, theirs] = [await watch({}), await watch({ workspaceId: planning.slice(3) })];
    for (const [screen, address] of [[yours, '/person'], [theirs, '/plan']] as const) {
      await runBrowserCommand(screen.id, screen.key, { kind: 'go', address: origin + address });
      await screen.until(address, view => view.tab?.url === origin + address && !view.state!.loading);
    }
    expect([yours, theirs].map(({ state }) => state!.tabs.length)).toEqual([1, 1]);
    // ⌘-click, or Ctrl-click: Chromium doesn't say where such a tab came from.
    await theirs.until('its page', view => view.frames.at(-1)?.tabId === view.state!.activeTabId);
    const click = { kind: 'mouse' as const, ...theirs.at(20, 60), button: 'left' as const, clicks: 1, modifiers: process.platform === 'darwin' ? 4 : 2 };
    const other = openTab(await start('agent'));
    theirs.send({ ...click, action: 'down' }, { ...click, action: 'up' });
    await theirs.until('the tab behind', view => view.state!.tabs.some(tab => tab.url === `${origin}/behind`));
    await other;
    expect(theirs.tab?.url).toBe(`${origin}/plan`);
    await yours.until('its own new tab', view => view.state!.tabs.length === 2);
    expect(yours.state!.tabs.map(tab => tab.url)).toEqual([`${origin}/person`, '']);
    // A link that opens in front does that for the one who clicked.
    await theirs.click(20, 20);
    await theirs.until('the tab in front', view => view.tab?.url === `${origin}/opened`);
    expect(yours.state!.tabs).toHaveLength(2);
  }, 60_000);

  it('puts an idle agent\'s tabs away while others go on, brings them back, and goes with the last one', async () => {
    // Long enough that a busy computer doesn't take the one still at work for idle.
    configure({ idle: 3_000 });
    const [planning, writing] = [makeAgent('Planning'), makeAgent('Writing')];
    await at('agent', '/person');
    await at(planning, '/first');
    await openTab(await start(planning));
    await at(planning, '/second');
    await at(writing, '/write');
    const [person, one, two] = await Promise.all(['agent', planning, writing].map(start));
    const busy = setInterval(() => touchSession(two), 100);
    await vi.waitFor(() => expect(isOpen(one)).toBe(false), { timeout: 15_000 });
    await vi.waitFor(() => expect(person.agent.context.pages().map(page => page.url().replace(origin, '')).sort()).toEqual(['/person', '/write']), { timeout: 5_000 });
    // The person's own stay, since only Chromium can bring those back as they were.
    expect(isOpen(person)).toBe(true);

    const back = await start(planning);
    expect(paths(back)).toEqual(['/first', '/second']);
    expect(back.front.url()).toBe(`${origin}/second`);
    expect(await back.front.title()).toBe('nobody');
    clearInterval(busy);
    await vi.waitFor(async () => expect(await isBrowserOpen('agent')).toBe(false), { timeout: 15_000 });
    // Everyone's come back with the browser.
    configure({ idle: 0 });
    expect(paths(await start(writing))).toEqual(['/write']);
    expect(paths(await start(planning))).toEqual(['/first', '/second']);
    expect(paths(await start('agent'))).toContain('/person');
  }, 60_000);

  it('gives everyone their own tabs after the browser crashes, and after Ri starts again', async () => {
    const [planning, writing] = [makeAgent('Planning'), makeAgent('Writing')];
    await at('agent', '/same');
    await at(planning, '/same');
    await at(writing, '/write');
    await openTab(await start(writing));
    await at(writing, '/last');
    const before = await start(writing);
    const saved = () => vi.waitFor(() => expect(Object.fromEntries(Object.entries(readTabs('agent').tabs).map(([owner, tabs]) => [owner, tabs.map(({ url, front }) => url.replace(origin, '') + (front ? ' *' : ''))])))
      .toEqual({ agent: ['/same *'], [planning]: ['/same *'], [writing]: ['/write', '/last *'] }), { timeout: 5_000 });
    await saved();

    // Ri goes and comes back. The browser never stopped, so the pages are as they were.
    await before.front.evaluate(() => { document.title = 'Half written'; });
    startOver();
    const again = await start(writing);
    expect(again).not.toBe(before);
    expect(paths(again)).toEqual(['/write', '/last']);
    expect(await again.front.title()).toBe('Half written');
    expect(paths(await start('agent'))).toEqual(['/same']);
    expect(paths(await start(planning))).toEqual(['/same']);
    await saved();

    // Chromium notes the tabs it brings back every few seconds.
    await new Promise(resolve => setTimeout(resolve, 3_000));
    const pid = Number(fs.readFileSync(path.join(home.root, '.work', 'browser', 'agent.pid'), 'utf8'));
    process.kill(pid, 'SIGKILL');
    await vi.waitFor(() => expect(again.agent.browser.isConnected()).toBe(false));
    const [first, person, plan] = await Promise.all([writing, 'agent', planning].map(start));
    expect(first).toBe(again);
    expect(paths(first)).toEqual(['/write', '/last']);
    expect([paths(person), paths(plan)]).toEqual([['/same'], ['/same']]);
    expect(usedByOthers('agent', 'agent')).toBe(true);
  }, 60_000);

  it('restores saved personal tabs when Chromium lost its own session in a crash', async () => {
    await at('agent', '/first');
    await openTab(await start('agent'));
    await at('agent', '/last');
    await vi.waitFor(() => expect(readTabs('agent').tabs.agent?.map(({ url }) => url.replace(origin, '')))
      .toEqual(['/first', '/last']), { timeout: 5_000 });
    const before = await start('agent');
    const pid = Number(fs.readFileSync(path.join(home.root, '.work', 'browser', 'agent.pid'), 'utf8'));
    process.kill(pid, 'SIGKILL');
    await vi.waitFor(() => expect(before.agent.browser.isConnected()).toBe(false));
    fs.rmSync(path.join(getBrowserProfileDir('agent'), 'Default', 'Sessions'), { recursive: true, force: true });
    const back = await start('agent');
    await vi.waitFor(() => expect(paths(back)).toEqual(['/first', '/last']), { timeout: 5_000 });
    expect(back.front.url()).toBe(`${origin}/last`);
  }, 60_000);

  it('gives each chat of an agent its own tab, and the same one after a crash and after Ri starts again', async () => {
    const planning = makeAgent('Planning');
    const chats = ['chat-1', 'chat-2'];
    const session = await start(planning);
    for (const chat of chats) await (await workFor(session, by(chat), 'visit')).page.goto(`${origin}/${chat}`);
    expect(paths(session)).toEqual(['/chat-1', '/chat-2']);
    // One that only looks sees what's there, rather than an empty tab.
    expect((await workFor(session, by('chat-3'), 'look')).page.url()).toBe(`${origin}/chat-2`);
    expect((await listTabs(session, 'chat-1')).map(({ url, active }) => [url.replace(origin, ''), active])).toEqual([['/chat-1', true], ['/chat-2', false]]);
    const where = async () => { const now = await start(planning); return Promise.all(chats.map(async chat => (await workFor(now, by(chat), 'refs')).page.url().replace(origin, ''))); };
    await vi.waitFor(() => expect(readTabs('agent').tabs[planning]?.map(({ url, chats }) => [url.replace(origin, ''), chats])).toEqual([['/chat-1', ['chat-1']], ['/chat-2', ['chat-2', 'chat-3']]]), { timeout: 5_000 });
    startOver();
    expect(await where()).toEqual(['/chat-1', '/chat-2']);
    await stopBrowser('agent', { whole: true });
    // A chat whose tab isn't in front waits for its page too, rather than find it empty.
    slow.add('/chat-1');
    expect(await where()).toEqual(['/chat-1', '/chat-2']);
    // Shown another's tab, it gets its own as soon as it goes somewhere.
    const third = await workFor(await start(planning), by('chat-3'), 'visit');
    expect(third.page.url()).not.toContain('/chat-');
  }, 60_000);

  it('still leaves the person\'s page alone after Ri starts again, though a chat was looking at it', async () => {
    const planning = makeAgent('Planning');
    await at(planning, '/draft');
    expect((await workFor(await start(planning), by('chat-1'), 'look')).page.url()).toBe(`${origin}/draft`);
    await vi.waitFor(() => expect(readTabs('agent').tabs[planning]?.[0]).toMatchObject({ chats: ['chat-1'] }), { timeout: 5_000 });
    startOver();
    const session = await start(planning);
    expect((await workFor(session, by('chat-1'), 'look')).page.url()).toBe(`${origin}/draft`);
    expect((await workFor(session, by('chat-1'), 'visit')).page.url()).toBe('about:blank');
    expect(paths(session)).toContain('/draft');
  }, 60_000);

  it('still leaves what the person filled in alone after Ri starts again, in a tab the chat opened itself', async () => {
    const planning = makeAgent('Planning');
    const session = await start(planning);
    const { page } = await workFor(session, by('chat-1'), 'visit');
    await page.goto(`${origin}/draft`);
    filledIn(session, page);
    await vi.waitFor(() => expect(readTabs('agent').tabs[planning]?.[0]).toMatchObject({ chats: ['chat-1'], filled: true }), { timeout: 5_000 });
    startOver();
    const again = await start(planning);
    expect((await workFor(again, by('chat-1'), 'visit')).page.url()).toBe('about:blank');
    expect(paths(again)).toContain('/draft');
    // It isn't there any more once the browser itself started again, however long the page takes.
    await stopBrowser('agent', { whole: true });
    slow.add('/draft');
    await start(planning);
    await vi.waitFor(() => expect(readTabs('agent').tabs[planning]?.map(({ url, filled }) => [url, filled])).toContainEqual([`${origin}/draft`, undefined]), { timeout: 5_000 });
  }, 60_000);

  it('moves an agent to another profile and back, with the account it had there', async () => {
    const work = makeProfile('Work');
    const [billing, writing] = [makeAgent('Billing', work), makeAgent('Writing')];
    const choose = async (profile: string | null) => { updateWorkspace(billing.slice(3), { browserProfileId: profile }); await leaveOtherBrowser(billing); };
    await at('agent', '/person?in=Robin');
    await at(writing, '/write');
    expect(await (await at(billing, '/bill')).title()).toBe('nobody');
    await at(billing, '/bill?in=Billing');
    expect(await (await at('agent', '/person')).title()).toBe('Robin');
    const before = await start(billing);
    expect(before.browser.profile).toBe(work);

    await choose(null);
    // Nobody else was in it, so it's gone.
    await vi.waitFor(async () => expect(await isBrowserOpen(work)).toBe(false));
    expect(isOpen(before)).toBe(false);
    expect(await (await at(billing, '/bill')).title()).toBe('Robin');
    expect((await start(billing)).browser.profile).toBe('agent');

    // The person has it open when they change it back. Their view ends, and opens on the other one.
    const screen = await watch({ workspaceId: billing.slice(3) });
    await choose(work);
    await screen.done;
    expect(screen.ended).toBe('closed');
    expect(paths(await start('agent'))).toEqual(['/person']);
    expect((await start('agent')).agent.context.pages().some(page => page.url() === `${origin}/bill`)).toBe(false);
    expect(await (await at(billing, '/bill')).title()).toBe('Billing');
    expect(await (await at(writing, '/write')).title()).toBe('Robin');
  }, 60_000);

  it('shares a profile between the person and the agents they put on it, and nobody else', async () => {
    const work = makeProfile('Work');
    const [billing, invoices, writing] = [makeAgent('Billing', work), makeAgent('Invoices', work), makeAgent('Writing')];
    await at('agent', '/person?in=Robin');
    await at(work, '/mine?in=RobinAtWork');
    expect(await (await at(billing, '/bill')).title()).toBe('RobinAtWork');
    expect(await (await at(invoices, '/invoice')).title()).toBe('RobinAtWork');
    expect(await (await at(writing, '/write')).title()).toBe('Robin');
    const [mine, one, two] = await Promise.all([work, billing, invoices].map(start));
    expect(new Set([mine, one, two].map(({ agent }) => agent)).size).toBe(1);
    expect([mine, one, two].map(paths)).toEqual([['/mine?in=RobinAtWork'], ['/bill'], ['/invoice']]);
    await vi.waitFor(() => expect(listBrowserIdentities().map(({ name, kind, signedInAs }) => [name, kind, signedInAs])).toEqual([
      ['Your browser', 'default', null], ['Work', 'profile', null], ['Incognito', 'incognito', null], ['Billing', 'agent', 'Work'], ['Invoices', 'agent', 'Work'], ['Writing', 'agent', null],
    ]), { timeout: 5_000 });
    // Its tabs come back with it, as theirs do.
    await stopBrowser(work, { whole: true });
    await vi.waitFor(async () => expect(paths(await start(work))).toEqual(['/mine?in=RobinAtWork']), { timeout: 20_000 });
    expect(paths(await start(billing))).toEqual(['/bill']);
  }, 90_000);

  it('lets an agent use another of the person\'s profiles by name, and nothing else', () => {
    const work = makeProfile('Client work');
    const [billing, writing] = [makeAgent('Billing', work), makeAgent('Writing')];
    expect(profileInReach(writing, 'client WORK')).toBe(work);
    expect(profileInReach(billing, 'Your browser')).toBe('agent');
    expect(profileInReach(writing, 'incognito')).toBe('incognito');
    // It's signed in there already, so it stays in its own tabs.
    expect([profileInReach(writing, 'agent'), profileInReach(billing, 'Client work')]).toEqual([writing, billing]);
    expect([writing, '', ' ', undefined, 7].map(name => profileInReach(writing, name))).toEqual(Array(5).fill(writing));
    // Going on in its own would be going on in another account, so it's told which there are.
    for (const name of ['Clients', billing, '../agent']) expect(() => profileInReach(writing, name)).toThrow(`There is no browser profile called ${JSON.stringify(name)}. The person has "Your browser", "Client work", "Incognito".`);
    // One they call what Ri calls the shared browser among agents is still the one they meant.
    const agent = makeProfile('Agent');
    expect([profileInReach(writing, 'Agent'), profileInReach(billing, 'Your browser')]).toEqual([agent, 'agent']);
  });

  it('gives an agent the browser it named, with a profile called what Ri calls the person\'s own', async () => {
    const billing = makeAgent('Billing', makeProfile('Agent'));
    await at('agent', '/person?in=Robin');
    await at(billing, '/bill?in=Sam');
    const { POST } = await import('@/app/api/home/browser/[transport]/route');
    const read = async (own: string, profile?: string) => {
      const answer = await POST(new Request(`http://home.test/api/home/browser/mcp?profile=${own}`, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'browser_read', arguments: { url: `${origin}/account`, ...(profile ? { profile } : {}) } } }),
      })).then(response => response.text());
      return /Title: (\w+)|\\"title\\": \\"(\w+)/.exec(answer)?.slice(1).find(Boolean) ?? answer;
    };
    expect(await read(billing)).toBe('Sam');
    expect(await read(billing, 'Your browser')).toBe('Robin');
    expect(await read('agent', 'Agent')).toBe('Sam');
    // Ri's main chat, in the person's own.
    expect(await read('agent')).toBe('Robin');
  }, 60_000);

  it('deletes a profile with everything in it, and its agents use the person\'s own again', async () => {
    const { profile: work } = createProfile('  Client   work ');
    names.push(work);
    expect(() => createProfile('client work')).toThrow('You already have a profile called client work.');
    expect(() => createProfile('Incognito')).toThrow('already');
    expect(() => createProfile('your browser')).toThrow('already');
    expect(renameProfile(work, 'Client Work').name).toBe('Client Work');
    const billing = makeAgent('Billing', work);
    await at('agent', '/person?in=Robin');
    await at(billing, '/bill?in=Billing');
    const screen = await watch({ profile: work });
    expect(screen.state).toMatchObject({ name: 'Client Work', sharesSignIns: false });

    expect(await deleteProfile(work)).toEqual({ agents: [billing.slice(3)] });
    await screen.done;
    expect(screen.ended).toBe('closed');
    expect(await isBrowserOpen(work)).toBe(false);
    expect(fs.existsSync(getBrowserProfileDir(work))).toBe(false);
    expect(getWorkspace(billing.slice(3))!.browserProfileId).toBeNull();
    expect(listNamedBrowserProfiles().some(({ id }) => id === work)).toBe(false);
    expect(await (await at(billing, '/bill')).title()).toBe('Robin');
    // A device still on it is told, instead of making it again.
    expect(() => browserFor({ profile: work })).toThrow('That profile was deleted.');
    await expect(deleteProfile(work)).rejects.toThrow('That profile was deleted.');
    // So is an old request's card, and a chat that kept its id.
    await expect(getSession({ profile: work })).rejects.toThrow('That profile was deleted.');
    expect(fs.existsSync(getBrowserProfileDir(work))).toBe(false);
  }, 60_000);

  it('forgets everything in Incognito once its last tab closes', async () => {
    names.push('incognito');
    await at('agent', '/person?in=Robin');
    const screen = await watch({ profile: 'incognito' });
    expect(await (await at('incognito', '/secret')).title()).toBe('nobody');
    await at('incognito', '/secret?in=Robin');
    expect(await (await at('incognito', '/secret')).title()).toBe('Robin');
    await runBrowserCommand(screen.id, screen.key, { kind: 'new-tab' });
    await screen.until('two tabs', view => view.state?.tabs.length === 2);
    const close = async () => { const { tabs } = screen.state!; await runBrowserCommand(screen.id, screen.key, { kind: 'close-tab', tabId: tabs[0].id }); };
    await close();
    await screen.until('one tab', view => view.state?.tabs.length === 1);
    expect(await isBrowserOpen('incognito')).toBe(true);
    await close();
    await screen.done;
    expect(screen.ended).toBe('closed');
    expect(fs.existsSync(getBrowserProfileDir('incognito'))).toBe(false);
    expect(listBrowserHistory('incognito')).toEqual([]);
    const again = await at('incognito', '/secret');
    expect(await again.title()).toBe('nobody');
    expect(paths(await start('incognito'))).toEqual(['/secret']);
    expect(await (await at('agent', '/person')).title()).toBe('Robin');

    // Ri can stop while it's open. What it left is gone before anyone looks again.
    await at('incognito', '/secret?in=Robin');
    await forgetClosedIncognito();
    expect(await isBrowserOpen('incognito')).toBe(true);
    await stopBrowser('incognito', { whole: true });
    fs.mkdirSync(getBrowserProfileDir('incognito'), { recursive: true });
    fs.writeFileSync(path.join(getBrowserProfileDir('incognito'), 'Cookies'), 'left behind');
    await tendIncognito();
    expect(fs.existsSync(getBrowserProfileDir('incognito'))).toBe(false);
    // One that outlasted the Ri that opened it is this Ri's to close.
    const { browser } = await openOrConnect({ profile: 'incognito', headless: true });
    await browser.close();
    expect(openSessionOf('incognito')).toBeNull();
    await tendIncognito();
    expect(openSessionOf('incognito')).not.toBeNull();
  }, 90_000);

  it('closes an agent\'s tabs without the others\', and the browser when nobody else is in it', async () => {
    const [planning, writing] = [makeAgent('Planning'), makeAgent('Writing')];
    await at(planning, '/plan');
    await at(writing, '/write');
    const endpoint = await getRunningEndpoint('agent');
    expect(await stopBrowser(planning)).toEqual({ closed: true });
    expect(await getRunningEndpoint('agent')).toBe(endpoint);
    expect(paths(await start(writing))).toEqual(['/write']);
    // Someone still opening one is told, and whoever else wants the browser gets it.
    const [opening, other] = [start(planning).then(() => 'opened', (error: Error) => error.message), start(writing)];
    await stopBrowser(planning);
    expect(await opening).toBe('The browser was closed.');
    expect(paths(await other)).toEqual(['/write']);
    expect(await stopBrowser(writing)).toEqual({ closed: true });
    expect(await isBrowserOpen('agent')).toBe(false);
    // Both still have theirs when it's back.
    expect(paths(await start(planning))).toEqual(['/plan']);
    expect(paths(await start(writing))).toEqual(['/write']);
    // One asked for again before it's done closing opens once.
    await stopBrowser(planning);
    const stopped = start(planning).catch((error: Error) => error.message);
    const [, again] = [stopBrowser(planning), start(planning)];
    expect(await stopped).toBe('The browser was closed.');
    expect(await start(planning)).toBe(await again);
    expect((await again).agent.context.pages().map(page => page.url()).filter(url => url.startsWith(origin)).sort()).toEqual([`${origin}/plan`, `${origin}/write`]);
    // The person stops all of it.
    await stopBrowser('agent', { whole: true });
    expect(await isBrowserOpen('agent')).toBe(false);
  }, 60_000);

  it('closes the person\'s tabs without losing track of the agents\'', async () => {
    const planning = makeAgent('Planning');
    await at('agent', '/person');
    await at(planning, '/plan');
    const one = await start(planning);
    // The main chat closes its tabs, which are the person's.
    expect(await stopBrowser('agent')).toEqual({ closed: true });
    expect(isOpen(one)).toBe(true);
    expect(await start(planning)).toBe(one);
    expect(one.agent.context.pages()).toHaveLength(1);
    expect(await one.front.title()).toBe('nobody');
    const back = await start('agent');
    expect([back.agent === one.agent, paths(back), paths(one)]).toEqual([true, ['/person'], ['/plan']]);
  }, 60_000);

  it('connects again to a browser that stopped answering, with nothing left listening on the old connection', async () => {
    const planning = makeAgent('Planning');
    await at('agent', '/person');
    const old = (await at(planning, '/plan')).context();
    const one = await start(planning);
    vi.spyOn(old, 'cookies').mockReturnValue(new Promise(() => {}));
    expect(await start(planning)).toBe(one);
    expect(one.agent.context).not.toBe(old);
    expect(old.browser()!.isConnected()).toBe(false);
    const person = await start('agent');
    expect([paths(person), paths(one)]).toEqual([['/person'], ['/plan']]);
    // Each new tab is given out once, to whoever it's for.
    await openTab(one);
    expect([paths(person), paths(one)]).toEqual([['/person'], ['/plan', 'about:blank']]);
  }, 60_000);

  it('opens the rest of an agent\'s tabs next time when it couldn\'t open them all', async () => {
    const [planning, writing] = [makeAgent('Planning'), makeAgent('Writing')];
    await at(writing, '/write');
    await at(planning, '/first');
    await openTab(await start(planning));
    await at(planning, '/second');
    await stopBrowser(planning);
    const { cdp } = (await start(writing)).browser;
    const send = cdp.send.bind(cdp) as (method: string, params?: object) => Promise<never>;
    let asked = 0;
    const failing = vi.spyOn(cdp, 'send').mockImplementation(((method: string, params?: object) => (method === 'Target.createTarget' && ++asked === 2 ? Promise.reject(new Error('No room')) : send(method, params))) as never);
    await expect(start(planning)).rejects.toThrow('No room');
    failing.mockRestore();
    expect(paths(await start(planning)).sort()).toEqual(['/first', '/second']);
  }, 60_000);

  it('closes an agent\'s old browser that nobody uses, and moves one whose profile changed without it being told', async () => {
    const work = makeProfile('Work');
    const [billing, writing] = [makeAgent('Billing', work), makeAgent('Writing')];
    await at(billing, '/bill?in=Billing');
    // From before agents shared browsers, and Ri started again since.
    await openOrConnect({ profile: billing, headless: true });
    startOver();
    await at(writing, '/write?in=Robin');
    await vi.waitFor(async () => expect(await isBrowserOpen(billing)).toBe(false), { timeout: 10_000 });
    updateWorkspace(billing.slice(3), { browserProfileId: null });
    expect(await (await at(billing, '/bill')).title()).toBe('Robin');
    // Whoever changes it doesn't tell the browser first, and its next step finds out.
    updateWorkspace(billing.slice(3), { browserProfileId: work });
    expect(await (await at(billing, '/bill')).title()).toBe('Billing');
    expect(paths(await start(writing))).toEqual(['/write?in=Robin']);
  }, 60_000);

  it('signs everyone in with cookies from another browser, without a tab of its own', async () => {
    const planning = makeAgent('Planning');
    const before = await at(planning, '/plan');
    expect(await before.title()).toBe('nobody');
    const tabs = before.context().pages().length;
    await withCookies('agent', cookies => cookies.write([{ name: 'who', value: 'Robin', domain: '127.0.0.1', path: '/', httpOnly: true, secure: false }]));
    const page = await at(planning, '/plan');
    expect(await page.title()).toBe('Robin');
    expect(page.context().pages()).toHaveLength(tabs);
    // The browser needn't be open.
    await stopBrowser('agent', { whole: true });
    await withCookies('agent', cookies => cookies.write([{ name: 'who', value: 'Sam', domain: '127.0.0.1', path: '/', httpOnly: true, secure: false, expires: Math.floor(Date.now() / 1000) + 3600 }]));
    expect(await (await at(planning, '/plan')).title()).toBe('Sam');
    expect(paths(await start(planning))).toEqual(['/plan']);
  }, 60_000);

  it('gives the person back their own tab when its sign-in ran out while the browser was closed', async () => {
    const planning = makeAgent('Planning');
    await at('agent', '/person');
    await openTab(await start('agent'));
    await at('agent', '/dashboard');
    // The agent has the very page theirs comes back on.
    await at(planning, '/login');
    await stopBrowser('agent', { whole: true });
    expired.add('/dashboard');
    expect(paths(await start(planning))).toEqual(['/login']);
    const yours = await start('agent');
    expect(paths(yours).sort()).toEqual(['/login', '/person']);
  }, 60_000);

  it('gives everyone their own back when a crash was only noticed later, and opens tabs together where the person can see', async () => {
    const planning = makeAgent('Planning');
    await at('agent', '/person');
    await at(planning, '/plan');
    // Chromium notes the tabs it brings back every few seconds.
    await new Promise(resolve => setTimeout(resolve, 3_000));
    const { agent } = await start('agent');
    process.kill(Number(fs.readFileSync(path.join(home.root, '.work', 'browser', 'agent.pid'), 'utf8')), 'SIGKILL');
    await vi.waitFor(() => expect(agent.browser.isConnected()).toBe(false));
    // As when nobody used it for a while, or the person pressed Stop.
    await stopBrowser('agent', { whole: true });
    const yours = await start('agent');
    expect(paths(yours)).toEqual(['/person']);
    expect(paths(await start(planning))).toEqual(['/plan']);

    const windows = (session: BrowserSession) => Promise.all(openPages(session).map(async page => {
      const cdp = await page.context().newCDPSession(page);
      try { return (await cdp.send('Browser.getWindowForTarget')).windowId; } finally { await cdp.detach(); }
    }));
    await openTab(yours);
    expect(new Set(await windows(yours)).size).toBe(2);
    // In a real window a tab is a tab. This one only says it has one.
    yours.browser.hidden = false;
    await openTab(yours);
    expect(new Set(await windows(yours)).size).toBe(2);
  }, 60_000);

  it('goes on trying the page a tab was on while its site is off', async () => {
    const [planning, writing] = [makeAgent('Planning'), makeAgent('Writing')];
    await at(writing, '/write');
    await at(planning, '/plan');
    await stopBrowser(planning);
    off.add('/plan');
    expect(paths(await start(planning))).not.toEqual(['/plan']);
    await stopBrowser(planning);
    off.clear();
    const back = await start(planning);
    expect(paths(back)).toEqual(['/plan']);
    expect(await back.front.title()).toBe('nobody');
  }, 60_000);

  it('closes once nobody uses it, also after it crashed while the person was looking', async () => {
    const planning = makeAgent('Planning');
    configure({ idle: 1_500 });
    const screen = await watch({});
    await at(planning, '/plan');
    process.kill(Number(fs.readFileSync(path.join(home.root, '.work', 'browser', 'agent.pid'), 'utf8')), 'SIGKILL');
    await screen.done;
    await start(planning);
    expect(await isBrowserOpen('agent')).toBe(true);
    await vi.waitFor(async () => expect(await isBrowserOpen('agent')).toBe(false), { timeout: 15_000 });
  }, 60_000);

  it('never asks a site to sign out again when an agent\'s tabs come back', async () => {
    const [planning, writing] = [makeAgent('Planning'), makeAgent('Writing')];
    await at(writing, '/write');
    await at(planning, '/plan');
    await openTab(await start(planning));
    await at(planning, '/signout');
    await stopBrowser(planning);
    requests.length = 0;
    expect(paths(await start(planning))).toEqual(['/plan']);
    expect(requests).not.toContain('/signout');
    expect(fs.existsSync(path.join(getBrowserProfileDir('agent'), 'ri-tabs.json'))).toBe(true);
  }, 60_000);
});

/** A server that starts again knows nothing of what was open. The browser itself never stopped. */
function startOver(): void {
  processState('browser.open', () => new Map()).clear();
  processState('browser.sessions', () => new Map()).clear();
  processState('browser.control', () => new Map()).clear();
}
