/** The small live look at a chat's page, in a real Chromium. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startBrowserHome, TestScreen } from '@/test/fixtures/browser-home';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { peekAtChat } from './peek';
import { getSession, inStep, moveTo, newTab, stopBrowser, type BrowserSession } from './runtime';
import { isBrowserOpen } from './session';
import type { BrowserPeek } from './viewer-contract';

const chromium = testChromiumPath();

describe.skipIf(!chromium)('a small look at what a chat is browsing', () => {
  let home: ReturnType<typeof startBrowserHome>;
  let server: http.Server;
  let origin: string;
  const looks: Look[] = [];
  const screens: TestScreen[] = [];

  class Look {
    seen: (BrowserPeek | null)[] = [];
    private readonly abort = new AbortController();
    readonly done: Promise<void>;
    constructor(chat: string) {
      this.done = (async () => { for await (const peek of peekAtChat({ chat }, () => {}, this.abort.signal)) this.seen.push(peek); })();
      looks.push(this);
    }
    get last() { return this.seen.at(-1); }
    async stop() { this.abort.abort(); await this.done; }
  }

  beforeAll(async () => {
    home = startBrowserHome(chromium!);
    server = http.createServer((request, response) => {
      const moving = request.url === '/moving';
      const late = Number(new URL(request.url!, 'http://localhost').searchParams.get('late'));
      setTimeout(() => response.setHeader('content-type', 'text/html').end(`<!doctype html><title>${request.url!.slice(1)}</title><body style="margin:0;background:${request.url === '/red' ? '#f00' : '#00f'}">
        ${moving ? '<p id="n" style="font-size:80px">0</p><script>let i=0;(function go(){n.textContent=i++;requestAnimationFrame(go)})()</script>' : ''}`), late);
    }).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await Promise.all([...looks.splice(0).map(look => look.stop()), ...screens.splice(0).map(screen => screen.leave())]);
    await stopBrowser('agent', { whole: true });
  });
  afterAll(async () => { await home.stop(); server.closeAllConnections(); server.close(); });

  const open = async (chat: string, address: string, session?: BrowserSession) => {
    const own = session ?? await getSession({ profile: 'agent', headless: true });
    const work = moveTo(own, chat, await newTab(own));
    await inStep(work, () => work.page.goto(origin + address));
    return work;
  };
  const colour = async ({ data }: BrowserPeek) => (await sharp(Buffer.from(data, 'base64')).stats()).channels.map(({ mean }) => Math.round(mean / 255));

  it('waits for the chat to browse, follows it to another tab, and goes when the browser does', async () => {
    const look = new Look('chat');
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(look.seen).toEqual([]);
    expect(await isBrowserOpen('agent')).toBe(false);

    const { session } = await open('chat', '/red');
    await vi.waitFor(() => expect(look.last).toMatchObject({ url: `${origin}/red`, title: 'red' }), { timeout: 5_000 });
    await vi.waitFor(async () => expect(await colour(look.last!)).toEqual([1, 0, 0]), { timeout: 5_000 });
    // Small enough to send all the time.
    const { width, height } = await sharp(Buffer.from(look.last!.data, 'base64')).metadata();
    expect(width).toBeLessThanOrEqual(576);
    expect(height).toBeLessThanOrEqual(400);

    // What another chat does is that chat's.
    await open('other', '/other', session);
    await open('chat', '/blue', session);
    await vi.waitFor(() => expect(look.last).toMatchObject({ title: 'blue' }), { timeout: 5_000 });
    await vi.waitFor(async () => expect(await colour(look.last!)).toEqual([0, 0, 1]), { timeout: 5_000 });
    expect(look.seen.map(peek => peek?.title)).not.toContain('other');

    await stopBrowser('agent', { whole: true });
    await vi.waitFor(() => expect(look.last).toBeNull(), { timeout: 5_000 });
  }, 60_000);

  it('shows a page whichever moment of its loading it starts at', async () => {
    const session = await getSession({ profile: 'agent', headless: true });
    for (let after = 30; after < 110; after += 3) {
      const chat = `chat-${after}`;
      const work = moveTo(session, chat, await newTab(session));
      const loading = inStep(work, () => work.page.goto(`${origin}/page?late=40`));
      await new Promise(resolve => setTimeout(resolve, after));
      const look = new Look(chat);
      await loading;
      await vi.waitFor(() => expect(look.last, `${after} ms in`).toMatchObject({ title: 'page?late=40' }), { timeout: 3_000 });
      await vi.waitFor(async () => expect(await colour(look.last!), `${after} ms in`).toEqual([0, 0, 1]), { timeout: 3_000 });
      await look.stop();
      await work.page.close();
    }
  }, 60_000);

  it('ends on how the page looks once it stands still', async () => {
    const { page } = await open('chat', '/red');
    const look = new Look('chat');
    await vi.waitFor(async () => expect(await colour(look.last!)).toEqual([1, 0, 0]), { timeout: 5_000 });
    for (const [end, seen] of [['#00f', [0, 0, 1]], ['#f00', [1, 0, 0]], ['#00f', [0, 0, 1]], ['#f00', [1, 0, 0]]] as const) {
      // Many more pictures than are sent, and then no more.
      await page.evaluate(end => new Promise<void>(done => {
        let left = 40;
        (function go() {
          document.body.style.background = left ? `rgb(0, ${left * 6}, 0)` : end;
          if (left--) requestAnimationFrame(go); else done();
        })();
      }), end);
      await vi.waitFor(async () => expect(await colour(look.last!)).toEqual(seen), { timeout: 5_000 });
    }
  }, 60_000);

  it('shows a page that has long stopped moving, but not one from hours ago', async () => {
    const work = await open('chat', '/red');
    const size = () => work.page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio, document.visibilityState]);
    const before = await size();
    await new Promise(resolve => setTimeout(resolve, 1_000));
    const look = new Look('chat');
    await vi.waitFor(() => expect(look.last).toMatchObject({ title: 'red' }), { timeout: 5_000 });
    expect(await size()).toEqual(before);
    // Looked at once more, and then left alone.
    await new Promise(resolve => setTimeout(resolve, 2_000));
    const { length } = look.seen;
    await new Promise(resolve => setTimeout(resolve, 4_000));
    expect(look.seen).toHaveLength(length);

    work.at = Date.now() - 60 * 60_000;
    const later = new Look('chat');
    await new Promise(resolve => setTimeout(resolve, 700));
    expect(later.seen).toEqual([]);
    // The one that was watching all along keeps its picture, and the next step brings it to the other.
    expect(look.last).toMatchObject({ title: 'red' });
    await inStep(work, async () => {});
    await vi.waitFor(() => expect(later.last).toMatchObject({ title: 'red' }), { timeout: 5_000 });
  }, 60_000);

  it('sends a few pictures a second and leaves the page as it was', async () => {
    const { page, session } = await open('chat', '/moving');
    const screen = new TestScreen({ profile: 'agent' });
    screens.push(screen);
    await screen.until('the page', view => view.tab?.title === 'moving' && view.frames.length > 5, 25_000);
    const large = screen.frames.length;
    const look = new Look('chat');
    await vi.waitFor(() => expect(look.seen.length).toBeGreaterThan(0), { timeout: 5_000 });
    const from = look.seen.length;
    await new Promise(resolve => setTimeout(resolve, 2_000));
    const count = look.seen.length - from;
    expect(count).toBeGreaterThan(3);
    expect(count).toBeLessThanOrEqual(9);
    // The Browser itself is as lively as before, at its own size.
    expect(screen.frames.length - large).toBeGreaterThan(count * 2);
    expect(screen.frames.at(-1)).toMatchObject({ width: 900, height: 640 });
    await screens.pop()!.leave();
    await look.stop();
    const { length } = look.seen;
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(look.seen).toHaveLength(length);
    expect(session.front).toBe(page);
  }, 60_000);
});
