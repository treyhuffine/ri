/** A browser that's wanted while it's being closed, in a real Chromium. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startBrowserHome, TestScreen } from '@/test/fixtures/browser-home';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { getSession, openPages, stopBrowser } from './runtime';
import { isBrowserOpen } from './session';

const chromium = testChromiumPath();

describe.skipIf(!chromium)('a browser that is closing', () => {
  let home: ReturnType<typeof startBrowserHome>;
  let site: TestSite;
  let profile: string;
  beforeAll(async () => { home = startBrowserHome(chromium!); site = await startTestSite(); });
  afterEach(async () => { await stopBrowser(profile); });
  afterAll(async () => { await home.stop(); await site.close(); });

  const start = () => getSession({ profile, headless: true });

  it('comes back with its tabs for someone who wants it meanwhile', async () => {
    profile = 'wanted';
    await (await start()).activePage.goto(`${site.origin}/still`);
    const closed = stopBrowser(profile);
    const [first, second] = await Promise.all([start(), start()]);
    expect(await closed).toEqual({ closed: true });
    expect(second).toBe(first);
    expect(openPages(first).map(page => page.url())).toContain(`${site.origin}/still`);
    expect(await first.activePage.evaluate(() => 1 + 1)).toBe(2);
    expect(await isBrowserOpen(profile)).toBe(true);
  });

  it('stays closed for whoever was still opening it', async () => {
    profile = 'opening';
    const opening = start().then(() => 'opened', (error: Error) => error.message);
    expect(await stopBrowser(profile)).toBeTruthy();
    expect(await opening).toBe('The browser was closed.');
    expect(await isBrowserOpen(profile)).toBe(false);

    // A moment later its browser has started, but isn't ready.
    const later = start().then(() => 'opened', (error: Error) => error.message);
    await new Promise(resolve => setTimeout(resolve, 150));
    await stopBrowser(profile);
    expect(await later).toBe('The browser was closed.');
    expect(await isBrowserOpen(profile)).toBe(false);
  });

  it('shows as closed to someone looking at it, and stays that way', async () => {
    profile = 'watched';
    const screen = new TestScreen({ profile });
    await screen.until('the browser', view => view.state?.activeTabId != null, 25_000);
    await stopBrowser(profile);
    await screen.done;
    expect(screen.ended).toBe('closed');
    expect(await isBrowserOpen(profile)).toBe(false);
  });
});
