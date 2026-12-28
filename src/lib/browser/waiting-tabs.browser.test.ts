/** Getting everyone's tabs back when one of them won't cooperate, in a real Chromium. */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { writeAuthConfig } from '@/lib/auth/config-file';
import { startBrowserHome, TestScreen } from '@/test/fixtures/browser-home';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { forgetSession, getSession, openPages } from './runtime';
import { closeBrowser, connectWithTimeout, getRunningEndpoint } from './session';
import { runBrowserCommand } from './viewer-service';
import { holdWaitingTabs, openDevtools } from './waiting-tabs';

const chromium = testChromiumPath();

describe.skipIf(!chromium)('a browser with a tab that won\'t open', () => {
  let home: ReturnType<typeof startBrowserHome>;
  let site: TestSite;
  let profile: string;
  beforeAll(async () => { home = startBrowserHome(chromium!); site = await startTestSite(); });
  afterEach(async () => { await closeBrowser(profile); forgetSession(profile); });
  afterAll(async () => { await home.stop(); await site.close(); });

  const start = () => getSession({ profile, headless: true });
  const addresses = async () => openPages(await start()).map(page => page.url().replace(site.origin, ''));
  const quit = async () => {
    await closeBrowser(profile);
    forgetSession(profile);
  };

  it('opens with every tab while one site doesn\'t answer, and shows that one when it does', async () => {
    profile = 'waiting';
    const before = await start();
    await before.activePage.goto(`${site.origin}/still`);
    const opening = before.activePage.goto(`${site.origin}/slow`);
    await expect.poll(() => { site.release(); return before.activePage.url(); }).toBe(`${site.origin}/slow`);
    await opening;
    await before.activePage.goto(`${site.origin}/plan`);
    await before.activePage.goBack({ waitUntil: 'commit' }).catch(() => {});
    await expect.poll(() => { site.release(); return before.activePage.title(); }).toBe('Slow');
    await (await before.agent.context.newPage()).goto(`${site.origin}/login`);
    await quit();

    const began = performance.now();
    expect((await addresses()).sort()).toEqual(['/login', '/slow']);
    // It wasn't given up on and started again.
    expect(performance.now() - began).toBeLessThan(8_000);
    const waiting = openPages(await start()).find(page => page.url().endsWith('/slow'))!;
    const screen = new TestScreen({ profile });
    await screen.until('both tabs', view => view.state?.tabs.length === 2);
    const tab = screen.state!.tabs.find(({ url }) => url.endsWith('/slow'))!;
    expect(tab.blank).toBe(false);

    await expect.poll(() => { site.release(); return waiting.title(); }).toBe('Slow');
    // Back and Forward are where they were.
    await runBrowserCommand(screen.id, screen.key, { kind: 'select-tab', tabId: tab.id });
    await screen.until('its history', view => view.state?.activeTabId === tab.id && view.state.canGoBack && view.state.canGoForward);
    await runBrowserCommand(screen.id, screen.key, { kind: 'forward' });
    await expect.poll(() => waiting.title()).toBe('Plan');
    await screen.leave();
  }, 60_000);

  it('isn\'t held up by a tab that came just after it looked', async () => {
    profile = 'late';
    const { agent } = await start();
    await agent.browser.close();
    forgetSession(profile);
    const endpoint = (await getRunningEndpoint(profile))!;
    // As when a browser is still bringing last time's tabs back.
    const askAgain = await holdWaitingTabs(endpoint, true);
    const devtools = await openDevtools(endpoint);
    await devtools.send('Target.createTarget', { url: `${site.origin}/slow` });
    devtools.close();
    const browser = await connectWithTimeout(endpoint, 6_000);
    const late = browser.contexts()[0].pages().find(page => page.url().endsWith('/slow'))!;
    askAgain();
    await expect.poll(() => { site.release(); return late.title(); }).toBe('Slow');
    await browser.close();
  }, 60_000);

  it.skipIf(process.platform === 'win32')('opens no empty tab in a browser that answers before it has its own back', async () => {
    profile = 'early';
    // As on a slow disk, where Chromium is reached while it still reads last time's tabs.
    const slow = path.join(home.root, 'slow-chromium');
    fs.writeFileSync(slow, `#!/bin/sh\nexec "${chromium}" "$@" --no-startup-window\n`, { mode: 0o755 });
    const configure = (browserChromiumPath: string) => writeAuthConfig({ browserEnabled: true, browserHeadlessDefault: true, browserIdleCloseMs: 0, browserChromiumPath });
    configure(slow);
    try {
      const starting = addresses();
      await expect.poll(() => getRunningEndpoint(profile), { timeout: 20_000 }).toBeTruthy();
      const devtools = await openDevtools((await getRunningEndpoint(profile))!);
      await new Promise(resolve => setTimeout(resolve, 1_000));
      await devtools.send('Target.createTarget', { url: `${site.origin}/plan` });
      devtools.close();
      expect(await starting).toEqual(['/plan']);
    } finally { configure(chromium!); }
  }, 60_000);

  it('starts again with its tabs when a page in it is stuck for good', async () => {
    profile = 'stuck';
    const before = await start();
    await before.activePage.goto(`${site.origin}/still`);
    const other = await before.agent.context.newPage();
    await other.goto(`${site.origin}/stuck`, { waitUntil: 'commit' });
    await quit();

    const after = await start();
    await expect.poll(async () => (await addresses()).sort(), { timeout: 5_000 }).toEqual(['/still', '/stuck']);
    // Not on an empty page in front of them.
    expect(after.activePage.url()).toContain(site.origin);
  }, 60_000);
});
