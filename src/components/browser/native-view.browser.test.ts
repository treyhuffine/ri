/**
 * The Browser view in the desktop app, where the page is a real one the app
 * puts over the space this keeps for it. The app itself is stood in for here.
 * Its own side is checked in Electron (desktop/browser-pane.electron.test.ts).
 */
import type { Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { DesktopBrowserAction, DesktopBrowserEvent, DesktopBrowserSharing, DesktopBrowserState } from '@/lib/client/desktop-browser';
import { clearBrowserHistory } from '@/lib/browser/history';
import { createProfile, deleteProfile } from '@/lib/browser/manage-profiles';
import { setLocalApps } from '@/lib/local-apps/list';
import { startTestSite } from '@/test/fixtures/browser-site';
import { BROWSER_SETUP_MS } from '@/test/fixtures/browser-timeouts';
import { startBrowserViewPage, type BrowserViewPage } from '@/test/fixtures/browser-view-page';
import { testChromiumPath } from '@/test/fixtures/test-chromium';

const chromium = testChromiumPath();
type Placed = Extract<DesktopBrowserAction, { type: 'place' }>;
interface Shell { log: DesktopBrowserAction[]; state: DesktopBrowserState; set: (change: Partial<DesktopBrowserState>) => void; tell: (event: DesktopBrowserEvent) => void }
declare global { interface Window { shell: Shell } }

/** The app's side, as far as this view can tell. */
const pretendApp = () => {
  const listeners = new Set<(event: DesktopBrowserEvent) => void>();
  const shell: Shell = {
    log: [],
    state: {
      tabs: [{ id: 'one', url: 'https://northwind.example/plans', title: 'Plans', icon: null, blank: false }, { id: 'two', url: 'https://docs.example/', title: 'Docs', icon: null, blank: false }],
      activeTabId: 'one', canGoBack: true, canGoForward: false, loading: false, page: 'ready', failure: null, ask: null, downloads: [], allowed: [], playing: false, muted: false, zoom: 1,
    },
    set(change) { shell.state = { ...shell.state, ...change }; shell.tell({ type: 'state', state: shell.state }); },
    tell(event) { for (const listener of listeners) listener(event); },
  };
  window.shell = shell;
  window.riDesktop = {
    platform: 'darwin',
    browser: {
      async act(action: DesktopBrowserAction) {
        shell.log.push(action);
        if (action.type === 'open') return shell.state;
        if (action.type === 'picture') {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 40;
          canvas.getContext('2d')!.fillRect(0, 0, 40, 40);
          return canvas.toDataURL('image/jpeg');
        }
        if (action.type === 'items') return { url: 'https://northwind.example/plans', title: 'Plans', width: 480, height: 300, items: [{ x: 40, y: 50, width: 100, height: 30, label: 'New plan button' }] };
        if (action.type === 'describe') return { kind: 'button', name: 'New plan', tag: 'button', selector: '#new', components: [], text: 'New plan' };
        return true;
      },
      onEvent(listener: (event: DesktopBrowserEvent) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    },
  } as unknown as typeof window.riDesktop;
};

describe.skipIf(!chromium)('the Browser view in the desktop app', () => {
  let view: BrowserViewPage;
  const pages: Page[] = [];
  beforeAll(async () => { view = await startBrowserViewPage(chromium!); }, BROWSER_SETUP_MS);
  afterEach(async () => {
    await Promise.all(pages.splice(0).map(page => page.context().close()));
    expect(view.complaints.splice(0)).toEqual([]);
  });
  afterAll(async () => { await view?.close(); }, 60_000);

  async function open(options: Parameters<BrowserViewPage['open']>[0] = {}): Promise<Page> {
    const page = await view.open({ ...options, before: async page => { await page.addInitScript(pretendApp); } });
    pages.push(page);
    await page.getByRole('tab', { name: 'Plans' }).waitFor();
    return page;
  }
  const placed = (page: Page) => page.evaluate(() => window.shell.log.filter(action => action.type === 'place').at(-1) as Placed);
  const log = (page: Page, type: DesktopBrowserAction['type']) => page.evaluate(type => window.shell.log.filter(action => action.type === type), type);
  const set = (page: Page, change: Partial<DesktopBrowserState>) => page.evaluate(change => window.shell.set(change), change);

  it('keeps a space for the page and says where it is', async () => {
    const page = await open();
    const box = await page.locator('.ri-browser-page').boundingBox();
    await expect.poll(() => placed(page)).toMatchObject({ rect: box, covered: false, engaged: false });
    await page.setViewportSize({ width: 800, height: 500 });
    await expect.poll(async () => (await placed(page)).rect).toEqual(await page.locator('.ri-browser-page').boundingBox());
    await page.getByRole('button', { name: 'Back' }).click();
    expect(await log(page, 'run')).toEqual([{ type: 'run', command: { kind: 'back' } }]);
    await expect.poll(async () => (await placed(page)).engaged).toBe(true);
  });

  it('puts a page as wide as a phone in the middle, and keeps it there as the panel is dragged', async () => {
    const page = await open({ viewport: { width: 1000, height: 1000 } });
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Phone size' }).click();
    await expect.poll(async () => (await placed(page)).rect).toMatchObject({ x: 305, width: 390, height: 844 });
    // Only the panel changes. The page is as wide as it was.
    await page.locator('main').evaluate(panel => { panel.style.width = '801px'; });
    await expect.poll(async () => (await placed(page)).rect).toMatchObject({ x: 205, width: 390 });
  });

  it('waits for the connection when Ri\'s page is up before it', async () => {
    const page = await view.open({ before: async page => {
      await page.addInitScript(pretendApp);
      await page.addInitScript(() => { const browser = window.riDesktop!.browser!; const { act } = browser; browser.act = async action => (action.type === 'open' ? null : act(action)); });
    } });
    pages.push(page);
    // Where the page goes is said at once, and only once.
    await expect.poll(async () => (await log(page, 'place')).length).toBeGreaterThan(0);
    await set(page, {});
    await page.getByRole('tab', { name: 'Plans' }).waitFor();
    expect((await placed(page)).covered).toBe(false);
  });

  it('opens what runs on a Home elsewhere in the browser there, since localhost is this computer', async () => {
    const [site, gone] = await Promise.all([startTestSite(), startTestSite()]);
    await gone.close();
    const port = Number(new URL(site.origin).port);
    setLocalApps({ computer: 'Studio Mac', apps: [{ url: `${site.origin}/`, port, name: 'Shop', runBy: null }] });
    try {
      for (const way of ['start', 'failed'] as const) {
        const page = await open({ away: true });
        if (way === 'start') {
          await set(page, { tabs: [{ id: 'one', url: '', title: '', icon: null, blank: true }] });
          await page.getByRole('region', { name: 'Running on Studio Mac' }).getByRole('button', { name: /^Shop/ }).click();
        } else {
          await set(page, { tabs: [{ id: 'one', url: `${gone.origin}/`, title: '', icon: null, blank: false }], failure: { title: 'It refused to connect', detail: 'Nothing answered.' } });
          await page.getByText('It refused to connect').waitFor();
          await page.waitForTimeout(500);
          expect(await page.getByRole('button', { name: 'Open it on Studio Mac' }).count()).toBe(0);
          await set(page, { tabs: [{ id: 'one', url: `http://localhost:${port}/login`, title: '', icon: null, blank: false }] });
          await page.getByRole('button', { name: 'Open it on Studio Mac' }).click();
        }
        await page.getByRole('img', { name: `The page: ${way === 'start' ? 'Northwind' : 'Sign in'}` }).waitFor({ timeout: 25_000 });
        await page.getByRole('button', { name: 'Browser: Main chat' }).waitFor();
        // Not here, where there's nothing at that address.
        expect(await log(page, 'run')).toEqual([]);
        await page.context().close();
      }
    } finally { setLocalApps({ computer: 'Studio Mac', apps: [] }); await view.closeBrowsers(); await site.close(); }
  }, 90_000);

  it('opens one in the profile they picked it from, not in their own', async () => {
    const site = await startTestSite();
    setLocalApps({ computer: 'Studio Mac', apps: [{ url: `${site.origin}/`, port: Number(new URL(site.origin).port), name: 'Shop', runBy: null }] });
    const work = createProfile('Work').profile;
    try {
      for (const [name, way] of [['Work', 'start'], ['Incognito', 'start'], ['Work', 'failed']] as const) {
        const page = await view.open({ away: true, before: async page => {
          await page.addInitScript(pretendApp);
          await page.addInitScript(({ way, url }) => {
            const browser = window.riDesktop!.browser!;
            const { act } = browser;
            browser.profiles = true;
            browser.act = async (action, profile = null) => {
              if (profile === null || action.type !== 'open') return act(action);
              const tab = { id: 'three', url: way === 'start' ? '' : url, title: '', icon: null, blank: way === 'start' };
              return { ...window.shell.state, tabs: [tab], activeTabId: 'three', failure: way === 'start' ? null : { title: 'It refused to connect', detail: 'Nothing answered.' } };
            };
          }, { way, url: `${site.origin}/` });
        } });
        pages.push(page);
        await page.getByRole('button', { name: 'Browser: Your browser' }).click();
        await page.getByRole('menuitem', { name, exact: true }).click();
        await page.getByRole('button', { name: way === 'start' ? /^Shop/ : 'Open it on Studio Mac' }).click();
        await page.getByRole('img', { name: 'The page: Northwind' }).waitFor({ timeout: 25_000 });
        // The switcher says where they are, and the way back is beside it.
        await page.getByRole('button', { name: `Browser: Chats in ${name}` }).click();
        await page.getByRole('menuitem', { name, exact: true }).click();
        // And the way there again, for as long as it's open.
        await page.getByRole('button', { name: `Browser: ${name}` }).click();
        await page.getByRole('menuitem', { name: `Chats in ${name}` }).click();
        await page.getByRole('img', { name: 'The page: Northwind' }).waitFor({ timeout: 25_000 });
        await page.context().close();
      }
    } finally { setLocalApps({ computer: 'Studio Mac', apps: [] }); await view.closeBrowsers(); await deleteProfile(work); await site.close(); }
  }, 120_000);

  it('swaps the page for a picture while a menu is over it', async () => {
    const page = await open();
    await expect.poll(async () => (await placed(page)).covered).toBe(false);
    await page.getByRole('button', { name: 'More' }).click();
    await expect.poll(async () => (await placed(page)).covered).toBe(true);
    await page.locator('.ri-browser-page img').waitFor();
    await page.getByRole('button', { name: 'Bigger' }).click();
    expect(await log(page, 'zoom')).toEqual([{ type: 'zoom', zoom: 1.1 }]);
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await placed(page)).covered).toBe(false);
    // The address bar's own list hangs over the page too.
    await page.getByRole('button', { name: /^Address:/ }).click();
    await page.getByRole('combobox').fill('north');
    await expect.poll(async () => (await placed(page)).covered).toBe(true);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await placed(page)).covered).toBe(false);
    expect((await log(page, 'run')).at(-1)).toEqual({ type: 'run', command: { kind: 'go', address: 'north' } });
  });

  it('comes back when what was over it goes just as the page steps aside', async () => {
    const page = await view.open({ before: async page => {
      await page.addInitScript(pretendApp);
      // A slow computer, where React shows a change and leaves its cleanup for later. The page's wait for its picture ends right in between.
      await page.addInitScript(() => {
        const waits = new Map<number, () => void>();
        const { setTimeout: wait, clearTimeout: stop } = window;
        window.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
          const id = wait(ms === 450 ? () => {} : run, ms, ...rest);
          if (ms === 450) waits.set(id, run);
          return id;
        }) as typeof window.setTimeout;
        window.clearTimeout = ((id?: number) => { if (id !== undefined) waits.delete(id); stop(id); }) as typeof window.clearTimeout;
        const now = performance.now.bind(performance);
        let slow = 0;
        performance.now = () => now() + (slow += 6);
        const test = Object.assign(window, { gone: false, ended: 0 });
        const commit = () => { if (test.gone && !document.getElementById('sheet')) queueMicrotask(() => { test.ended += waits.size; for (const run of waits.values()) run(); }); };
        Object.assign(window, { __REACT_DEVTOOLS_GLOBAL_HOOK__: { supportsFiber: true, inject: () => 1, onCommitFiberRoot: commit, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {} } });
      });
    } });
    pages.push(page);
    await page.getByRole('tab', { name: 'Plans' }).waitFor();
    await page.evaluate(() => {
      const sheet = Object.assign(document.createElement('div'), { id: 'sheet' });
      Object.assign(sheet.style, { position: 'fixed', inset: '0' });
      document.body.append(sheet);
    });
    await expect.poll(async () => (await placed(page)).covered).toBe(true);
    await page.evaluate(() => { Object.assign(window, { gone: true }); document.getElementById('sheet')!.remove(); });
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => (window as unknown as { ended: number }).ended)).toBeGreaterThan(0);
    expect((await placed(page)).covered).toBe(false);
  });

  it('keeps the page live under a button at its corner, and not under a sheet', async () => {
    const page = await open();
    // Drawn by the app itself, not at the end of the document, as the dashboard's own Reset layout button is.
    const draw = (id: string, left: number, top: number, width: number, height: number) => page.evaluate(([id, ...at]) => {
      const box = document.querySelector('.ri-browser-page')!.getBoundingClientRect();
      const [x, y, width, height] = at as number[];
      const element = Object.assign(document.createElement('div'), { id });
      Object.assign(element.style, { position: 'fixed', zIndex: '40', left: `${box.left + x * box.width}px`, top: `${box.top + y * box.height}px`, width: `${width}px`, height: `${height}px` });
      document.querySelector('.ri-browser')!.parentElement!.append(element);
      document.dispatchEvent(new Event('keyup'));
    }, [id, left, top, width, height] as const);
    await draw('corner', 0, 0.95, 28, 28);
    await page.waitForTimeout(500);
    expect((await placed(page)).covered).toBe(false);
    await draw('sheet', 0.5, 0, 2000, 2000);
    await expect.poll(async () => (await placed(page)).covered).toBe(true);
    await page.evaluate(() => document.getElementById('sheet')!.remove());
    // Ri's own cards stay in the corner until they're dismissed. The page makes room, and can still be used.
    const { height } = (await page.locator('.ri-browser-page').boundingBox())!;
    await page.evaluate(() => {
      const card = Object.assign(document.createElement('section'), { id: 'card' });
      card.setAttribute('data-corner-card', '');
      Object.assign(card.style, { position: 'fixed', right: '16px', bottom: '16px', width: '340px', height: '120px' });
      document.body.append(card);
    });
    await expect.poll(async () => { const { rect, covered } = await placed(page); return !covered && rect!.height < height - 100 && rect!.height > height - 200; }).toBe(true);
    await page.evaluate(() => document.getElementById('card')!.remove());
    await expect.poll(async () => (await placed(page)).rect!.height).toBe(height);
  });

  it('leaves the page be for a tooltip, and makes room for a passing message', async () => {
    const page = await open();
    const box = (await page.locator('.ri-browser-page').boundingBox())!;
    await page.getByRole('button', { name: 'Reload' }).hover();
    await page.locator('[data-slot="tooltip-content"]').waitFor();
    const tip = (await page.locator('[data-slot="tooltip-content"]').boundingBox())!;
    expect(tip.y + tip.height).toBeLessThanOrEqual(box.y);
    expect((await placed(page)).covered).toBe(false);
    const running = { id: 'd', name: 'report.pdf', site: 'northwind.example', state: 'running' as const, received: 10, total: 100, fileName: null, mimeType: 'application/pdf', mine: true };
    await set(page, { downloads: [running] });
    await set(page, { downloads: [{ ...running, state: 'done', received: 100 }] });
    await page.getByText('report.pdf downloaded').waitFor();
    await expect.poll(async () => { const { rect, covered } = await placed(page); return !covered && rect!.height < box.height - 40 && rect!.height > box.height - 160; }).toBe(true);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    expect(await log(page, 'download')).toEqual([{ type: 'download', id: 'd', show: false }]);
    await expect.poll(async () => (await placed(page)).rect!.height).toBe(box.height);
  });

  it('picks from a picture of the page, at any zoom, and puts the page back after', async () => {
    const page = await open({ beside: true });
    await set(page, { zoom: 2 });
    await page.getByRole('button', { name: 'Pick something for the chat' }).click();
    await expect.poll(async () => (await placed(page)).covered).toBe(true);
    const surface = page.locator('.ri-browser-page');
    await surface.hover({ position: { x: 180, y: 130 } });
    await expect.poll(() => page.locator('[data-outline="part"]').evaluate(({ style }) => [style.left, style.top, style.width, style.height])).toEqual(['80px', '100px', '200px', '60px']);
    await surface.click({ position: { x: 180, y: 130 } });
    await expect.poll(() => view.added(page)).toHaveLength(1);
    expect((await view.added(page))[0]).toEqual([{ type: 'snippet', title: 'New plan button', text: 'The button "New plan" on the page "Plans" (https://northwind.example/plans).\nSelector: #new', files: [expect.objectContaining({ mimeType: 'image/png' })] }]);
    await expect.poll(async () => (await placed(page)).covered).toBe(false);

    // Or draw around it. The page goes back to where it was after that too.
    const { rect } = await placed(page);
    await page.getByRole('button', { name: 'Pick something for the chat' }).click();
    await page.getByRole('button', { name: 'Draw' }).click();
    const { x, y } = (await surface.boundingBox())!;
    await page.locator('.ri-browser-ink').waitFor({ state: 'attached' });
    await page.mouse.move(x + 70, y + 90);
    await page.mouse.down();
    await page.mouse.move(x + 290, y + 170, { steps: 5 });
    await page.mouse.up();
    expect((await placed(page)).rect).toEqual(rect);
    await page.getByRole('button', { name: 'Add to chat' }).click();
    await expect.poll(() => view.added(page)).toHaveLength(2);
    expect((await view.added(page))[1][0]).toMatchObject({ title: 'Drawing on Plans', text: expect.stringContaining('Under them: New plan button') });
    await expect.poll(async () => (await placed(page)).covered).toBe(false);
  });

  it('records the real page, with the clicks the app tells it about', async () => {
    const page = await open({ beside: true });
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Record for the chat' }).click();
    const stop = page.getByRole('button', { name: 'Stop recording' });
    await stop.waitFor();
    await expect.poll(async () => (await log(page, 'follow-pointer')).at(-1)).toEqual({ type: 'follow-pointer', on: true });
    await expect.poll(async () => (await log(page, 'picture')).filter(action => 'width' in action).length).toBeGreaterThan(3);
    await page.evaluate(() => window.shell.tell({ type: 'pointer', x: 20, y: 20, click: true }));
    // The page stays where it is, live, once the menu over it is gone.
    await expect.poll(async () => (await placed(page)).covered).toBe(false);
    await page.waitForTimeout(700);
    await stop.click();
    await expect.poll(() => view.added(page), { timeout: 10_000 }).toHaveLength(1);
    const [words] = (await view.added(page))[0];
    expect(words).toMatchObject({ files: [{ originalName: expect.stringMatching(/^Plans recording\.(mp4|webm)$/) }, { originalName: 'Plans recording moments.jpg' }] });
    expect(words).toMatchObject({ text: expect.stringMatching(/1\. .*"Plans" \(https:\/\/northwind\.example\/plans\)\n2\. 0:0\d I clicked\n3\. /) });
    expect((await log(page, 'follow-pointer')).at(-1)).toEqual({ type: 'follow-pointer', on: false });
  });

  it('asks for the page, and tells it the answer', async () => {
    const page = await open();
    await set(page, { ask: { id: 'a', kind: 'permission', site: 'northwind.example', wants: 'camera and microphone' } });
    await page.getByText('northwind.example wants to use your camera and microphone').waitFor();
    await expect.poll(async () => (await placed(page)).covered).toBe(true);
    await page.getByRole('button', { name: 'Allow', exact: true }).click();
    expect(await log(page, 'answer')).toEqual([{ type: 'answer', ask: 'a', allow: true }]);
    await set(page, { ask: null, allowed: ['camera', 'microphone'] });
    await expect.poll(async () => (await placed(page)).covered).toBe(false);
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Stop allowing the camera and microphone' }).click();
    expect(await log(page, 'forget-site')).toHaveLength(1);
    await set(page, { ask: { id: 'b', kind: 'password', site: 'staff.example', realm: 'Staff' } });
    await page.getByLabel('Username').fill('sam');
    await page.getByLabel('Password', { exact: true }).fill('secret');
    await page.keyboard.press('Enter');
    expect((await log(page, 'answer')).at(-1)).toEqual({ type: 'answer', ask: 'b', allow: true, username: 'sam', password: 'secret' });
  });

  it('says why a page is missing, and shows a new tab in its place', async () => {
    const page = await open();
    await set(page, { failure: { title: 'northwind.example refused to connect', detail: 'It may be down, or not running.' } });
    await page.getByText('northwind.example refused to connect').waitFor();
    await expect.poll(async () => (await placed(page)).covered).toBe(true);
    expect(await log(page, 'picture')).toEqual([]);
    await page.getByRole('button', { name: 'Try again' }).click();
    expect((await log(page, 'run')).at(-1)).toEqual({ type: 'run', command: { kind: 'reload' } });
    // A page another one is writing, or that hasn't answered, isn't a new tab.
    await set(page, { failure: null, tabs: [{ id: 'one', url: '', title: '', icon: null, blank: false }] });
    await page.getByRole('tab', { name: 'Untitled' }).waitFor();
    await expect.poll(async () => (await placed(page)).covered).toBe(false);
    expect(await page.getByRole('heading', { name: 'Your browser' }).count()).toBe(0);
    await set(page, { failure: null, tabs: [{ id: 'one', url: '', title: '', icon: null, blank: true }] });
    await page.getByRole('heading', { name: 'Your browser' }).waitFor();
    await page.evaluate(() => window.shell.tell({ type: 'address' }));
    await page.getByRole('combobox', { name: 'Search or enter an address' }).waitFor();
  });

  it('has the main chat\'s browser beside theirs, still as a picture', async () => {
    const page = await open();
    await page.getByRole('button', { name: 'Browser: Your browser' }).click();
    await page.getByRole('menuitem', { name: 'Main chat' }).click();
    await expect.poll(async () => (await placed(page)).rect).toBe(null);
    await page.locator('[data-browser-page="ready"]').waitFor({ timeout: 25_000 });
    await page.getByRole('button', { name: 'Browser: Main chat' }).click();
    await page.getByRole('menuitem', { name: 'Your browser' }).click();
    await expect.poll(async () => (await placed(page)).rect).not.toBe(null);
  });

  it('has their profiles in the app too, each with its own tabs', async () => {
    const work = createProfile('Work').profile;
    const page = await view.open({ before: async page => {
      await page.addInitScript(pretendApp);
      await page.addInitScript(() => {
        const browser = window.riDesktop!.browser!;
        const { act } = browser;
        browser.profiles = true;
        // Each has pages of its own there. This one says which it was asked for.
        browser.act = async (action, profile = null) => {
          if (profile === null) return act(action);
          if (action.type !== 'open') return true;
          return { ...window.shell.state, tabs: [{ id: 'three', url: 'https://mail.example/', title: `Mail in ${profile}`, icon: null, blank: false }], activeTabId: 'three' };
        };
      });
    } });
    pages.push(page);
    await page.getByRole('tab', { name: 'Plans' }).waitFor();
    await page.getByRole('button', { name: 'Browser: Your browser' }).click();
    expect(await page.getByRole('menuitem').allTextContents()).toEqual(['Your browser', 'Work', 'Incognito', 'Main chat', 'New profile…', 'Manage profiles…']);
    await page.getByRole('menuitem', { name: 'Work' }).click();
    await page.getByRole('tab', { name: `Mail in ${work}` }).waitFor();
    await page.getByRole('button', { name: 'Browser: Work' }).waitFor();
    // Something in their own meanwhile isn't about this one.
    await set(page, { loading: true });
    expect(await page.getByRole('button', { name: 'Stop loading' }).count()).toBe(0);
    await deleteProfile(work);
    await page.evaluate(profile => window.shell.tell({ type: 'deleted', profile } as never), work);
    await page.getByRole('tab', { name: 'Plans' }).waitFor();
    await page.getByRole('button', { name: 'Browser: Your browser' }).waitFor();
  });

  /** An app with a Home on another computer. It answers the way desktop/browser-sharing.ts does. */
  async function openShared(sharing: DesktopBrowserSharing, options: Parameters<BrowserViewPage['open']>[0] = {}): Promise<Page> {
    // Someone who has never been anywhere here.
    await clearBrowserHistory('agent');
    const page = await view.open({ away: true, ...options, before: async page => {
      await page.addInitScript(pretendApp);
      await page.addInitScript(sharing => {
        const browser = window.riDesktop!.browser!;
        const { act } = browser;
        Object.assign(browser, { sharing: true, imports: true, profiles: true });
        browser.act = async (action, profile) => {
          const answer = await act(action, profile);
          if (action.type === 'share') sharing = { state: action.on ? 'on' : 'off' };
          if (action.type === 'import-sources') return [{ id: 'chrome', browser: 'Chrome', profile: null, locked: false, asks: null }];
          return action.type === 'share' || action.type === 'sharing' ? sharing : answer;
        };
        window.shell.state = { ...window.shell.state, tabs: [{ id: 'one', url: '', title: '', icon: null, blank: true }] };
      }, sharing);
    } });
    pages.push(page);
    return page;
  }

  it('asks once whether to share sign-ins with a Home elsewhere, before anything else', async () => {
    const page = await openShared({ state: 'ask' });
    const question = page.getByRole('region', { name: 'Sign in once for this Mac and your Home?' });
    await question.getByText('Your agents will be signed in too.').waitFor();
    await page.waitForTimeout(500);
    expect(await page.getByRole('button', { name: 'Import sign-ins from another browser' }).count()).toBe(0);
    await question.getByRole('button', { name: 'Share sign-ins' }).click();
    await question.waitFor({ state: 'detached' });
    expect(await log(page, 'share')).toEqual([{ type: 'share', on: true }]);
    await page.getByText('Sign in to a site once, and your agents are signed in too.').waitFor();
    await page.getByRole('button', { name: 'Import sign-ins from another browser' }).waitFor();
  });

  it('takes a no, and never says agents are signed in too', async () => {
    const page = await openShared({ state: 'ask' });
    await page.getByRole('button', { name: 'Keep separate' }).click();
    await page.getByText('Sites you sign in to here stay signed in.').waitFor();
    expect((await log(page, 'share')).at(-1)).toEqual({ type: 'share', on: false });
    expect(await page.getByText('Your agents will be signed in too.').count()).toBe(0);
  });

  it('asks again when the Home has another key, and says when that\'s normal', async () => {
    const page = await openShared({ state: 'on' });
    await page.getByText('Sign in to a site once, and your agents are signed in too.').waitFor();
    await page.evaluate(() => window.shell.tell({ type: 'sharing', sharing: { state: 'ask', newKey: true } }));
    await page.getByRole('region', { name: 'Share sign-ins with your Home again?' }).getByText('normal if you restored or moved it').waitFor();
  });

  it('doesn\'t ask in Incognito, on the Home\'s own computer, or with a Home that can\'t', async () => {
    for (const [sharing, options] of [[{ state: 'ask' }, { profile: '@here:incognito' }], [{ state: 'here' }, { away: false }], [{ state: 'unknown' }, {}]] as const) {
      const page = await openShared(sharing, options);
      await page.locator('[data-over-page] h2').waitFor();
      await page.waitForTimeout(500);
      expect(await page.getByRole('button', { name: 'Share sign-ins' }).count()).toBe(0);
    }
  });

  it('has the same choice in Settings, and only where there is one', async () => {
    const page = await openShared({ state: 'on' }, { settings: true });
    const choice = page.getByRole('switch', { name: 'Share sign-ins with your Home' });
    await choice.waitFor();
    expect(await choice.isChecked()).toBe(true);
    await choice.click();
    await expect.poll(() => choice.isChecked()).toBe(false);
    expect((await log(page, 'share')).at(-1)).toEqual({ type: 'share', on: false });
    const own = await openShared({ state: 'here' }, { settings: true, away: false });
    await own.getByText('Same sign-ins').waitFor({ state: 'detached' });
    await own.getByText('Profiles', { exact: true }).waitFor();
    expect(await own.getByRole('switch', { name: 'Share sign-ins with your Home' }).count()).toBe(0);
  });

  it('imports from the browsers on this computer, and says what macOS will ask', async () => {
    const page = await view.open({ before: async page => {
      await page.addInitScript(pretendApp);
      await page.addInitScript(() => {
        const browser = window.riDesktop!.browser!;
        const { act } = browser;
        let tries = 0;
        browser.imports = true;
        browser.act = async (action, profile) => {
          const answer = await act(action, profile);
          const chrome = { browser: 'Chrome', locked: false, asks: 'files-and-key' };
          if (action.type === 'import-sources') return [{ ...chrome, id: 'chrome', profile: null }, { id: 's', browser: 'Safari', profile: null, locked: false, asks: 'settings' }];
          if (action.type !== 'import') return answer;
          if (action.source === 's') return { needsAccess: true };
          // They say no the first time. Which profiles it has is only known once they've said yes.
          if (action.source === 'chrome') return tries++ ? { choose: [{ ...chrome, id: 'c1', profile: 'Robin' }, { ...chrome, id: 'c2', profile: 'Client work' }] } : { needsAccess: true };
          return tries++ > 2 ? { imported: 12 } : { error: 'Try again, and choose Allow when macOS asks.' };
        };
      });
    } });
    pages.push(page);
    await page.getByRole('tab', { name: 'Plans' }).waitFor();
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Import sign-ins…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import sign-ins' });
    await dialog.getByRole('radio', { name: 'Chrome' }).waitFor();
    expect(await dialog.getByRole('radio', { name: 'Chrome' }).isChecked()).toBe(true);
    await dialog.getByText('if Ri can use Chrome\'s data, and if “security” can use Chrome Safe Storage. Both are Ri.').waitFor();
    // The page is behind it meanwhile.
    await expect.poll(async () => (await placed(page)).covered).toBe(true);

    await dialog.getByRole('radio', { name: 'Safari' }).click();
    await dialog.getByText('Safari\'s sign-ins need Full Disk Access').waitFor();
    await dialog.getByRole('button', { name: 'Import' }).click();
    await dialog.getByText('Then open Ri again and come back here.').waitFor();
    expect(await dialog.getByRole('button', { name: /Import|Try again/ }).count()).toBe(0);
    await dialog.getByRole('button', { name: 'Open System Settings' }).click();
    await expect.poll(() => log(page, 'disk-access')).toHaveLength(1);

    await dialog.getByRole('radio', { name: 'Chrome' }).click();
    await dialog.getByRole('radio', { name: 'Only northwind.example' }).click();
    await dialog.getByRole('button', { name: 'Import' }).click();
    await dialog.getByText('macOS didn\'t let Ri use Chrome\'s data. Try again and choose Allow.').waitFor();
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await dialog.getByText('Chrome has more than one profile. Which one do you want?').waitFor();
    // Only those, by their own names.
    expect(await dialog.getByRole('radiogroup', { name: 'From' }).getByRole('radio').count()).toBe(2);
    // What they chose before is still chosen.
    expect(await dialog.getByRole('radio', { name: 'Only northwind.example' }).isChecked()).toBe(true);
    await dialog.getByRole('radio', { name: 'Client work' }).click();
    await dialog.getByRole('button', { name: 'Import' }).click();
    await dialog.getByText('Try again, and choose Allow when macOS asks.').waitFor();
    await dialog.getByRole('button', { name: 'Import' }).click();
    await dialog.waitFor({ state: 'detached' });
    expect(await log(page, 'import')).toEqual([{ type: 'import', source: 's' }, ...['chrome', 'chrome', 'c2', 'c2'].map(source => ({ type: 'import', source, site: 'northwind.example' }))]);
    await expect.poll(async () => (await log(page, 'run')).at(-1)).toEqual({ type: 'run', command: { kind: 'reload' } });
  });

  it('doesn\'t offer it in an app that\'s too old to', async () => {
    const page = await open();
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Find on page' }).waitFor();
    expect(await page.getByRole('menuitem', { name: 'Import sign-ins…' }).count()).toBe(0);
  });

  it('leaves an agent\'s browser on the Home', async () => {
    const page = await view.open({ agent: 'elsewhere', before: async page => { await page.addInitScript(pretendApp); } });
    pages.push(page);
    await page.locator('[data-browser-page="ready"]').waitFor({ timeout: 25_000 });
    expect(await log(page, 'open')).toEqual([]);
  });
});
