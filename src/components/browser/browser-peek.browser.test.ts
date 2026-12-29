/** The live preview under a chat's tools, in one real browser showing another. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Page } from 'playwright-core';
import { getSession, inStep, moveTo, newTab } from '@/lib/browser/runtime';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { startBrowserViewPage, type BrowserViewPage } from '@/test/fixtures/browser-view-page';
import { testChromiumPath } from '@/test/fixtures/test-chromium';

const chromium = testChromiumPath();

describe.skipIf(!chromium)('the preview of what a chat is browsing', () => {
  let view: BrowserViewPage;
  let site: TestSite;
  const pages: Page[] = [];
  beforeAll(async () => { [view, site] = await Promise.all([startBrowserViewPage(chromium!), startTestSite()]); }, 60_000);
  afterEach(async () => { await Promise.all(pages.splice(0).map(page => page.context().close())); await view.closeBrowsers(); });
  afterAll(async () => { await view.close(); await site.close(); }, 60_000);

  const open = async (chat: string, viewport = { width: 1440, height: 900 }) => {
    const page = await view.open({ chat, viewport });
    pages.push(page);
    return page;
  };
  const browse = async (chat: string, address: string) => {
    const session = await getSession({ profile: 'agent', headless: true });
    const work = moveTo(session, chat, await newTab(session));
    await inStep(work, () => work.page.goto(site.origin + address));
    return work;
  };
  const preview = (page: Page) => page.getByRole('group', { name: 'What the agent is browsing' });

  it('appears when the agent browses, keeps up with it, and opens Browser', async () => {
    const page = await open('one');
    await page.getByRole('group', { name: 'Tools' }).first().waitFor();
    await page.waitForTimeout(300);
    expect(await preview(page).count()).toBe(0);

    const work = await browse('one', '/plan');
    await preview(page).waitFor();
    const picture = preview(page).locator('img');
    const first = await picture.getAttribute('src');
    await work.page.evaluate(() => { document.title = 'Moved on'; document.body.style.background = 'rgb(200, 30, 30)'; });
    await vi.waitFor(async () => {
      expect(await picture.getAttribute('src')).not.toBe(first);
      expect(await preview(page).textContent()).toContain('Moved on');
    }, { timeout: 5_000 });
    // Under the tools, not over them.
    const [tools, box] = await Promise.all([page.getByRole('group', { name: 'Tools' }).first().boundingBox(), preview(page).boundingBox()]);
    expect(box!.y).toBeGreaterThanOrEqual(tools!.y + tools!.height);
    expect(box!.width).toBe(tools!.width);

    await page.getByRole('button', { name: 'Open Browser: Moved on' }).click();
    expect(await page.evaluate(() => (window as unknown as { opened: number }).opened)).toBe(1);

    await view.closeBrowsers();
    await vi.waitFor(async () => expect(await preview(page).count()).toBe(0), { timeout: 5_000 });
    expect(view.complaints).toEqual([]);
  }, 60_000);

  it('stays away once closed, and where there\'s no room', async () => {
    await browse('two', '/plan');
    const page = await open('two');
    await preview(page).waitFor();
    // Making the window small folds the tools, and it goes with them.
    await page.setViewportSize({ width: 1000, height: 900 });
    await vi.waitFor(async () => expect(await preview(page).count()).toBe(0));
    await page.setViewportSize({ width: 1440, height: 700 });
    await page.waitForTimeout(500);
    expect(await preview(page).count()).toBe(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await preview(page).waitFor();

    await page.getByRole('button', { name: 'Hide this preview' }).click();
    await vi.waitFor(async () => expect(await preview(page).count()).toBe(0));
    await browse('two', '/login');
    await page.waitForTimeout(700);
    expect(await preview(page).count()).toBe(0);
  }, 60_000);
});
