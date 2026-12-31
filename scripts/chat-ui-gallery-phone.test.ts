/**
 * Every chat interface in the gallery, in every state it has there, fits the
 * narrowest phone (docs/sideways-scrolling.md). Once as drawn, and again with
 * its words made long, since a gallery example is short and what an agent or a
 * person writes isn't. Anything added to the gallery is checked without a line
 * here.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';
import { LONG_PATH, sticksOut } from '@/test/fixtures/sideways';
import { CHAT_UI_EXAMPLES } from '@/components/chat-ui/gallery/catalog';
import { galleryResource, isolatedGallery } from './build-chat-ui-gallery';

/** Cold pages share one browser CPU, alongside the other file workers. */
const PAGES = process.platform === 'darwin' ? 1 : 4;

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  // The gallery builds a document for each example. Here one bundle draws them
  // all, and the address says which.
  fixture = await browserFixture(`import './src/components/chat-ui/gallery/preview';`, [isolatedGallery], {
    css: true,
    define: { __GALLERY_MCP_RESOURCE__: JSON.stringify(galleryResource()), __GALLERY_EXAMPLE__: 'window.galleryExample' },
  });
}, BROWSER_SETUP_MS);
afterAll(async () => { await fixture?.close(); });

/**
 * Adds a long path to every run of words that looks written by someone, as
 * opposed to a label of Ri's own ("Request from"), which never grows. Text kept
 * on one line grows only where it ends in an ellipsis.
 */
const grow = (page: Page) => page.evaluate((path) => {
  const walker = document.createTreeWalker(document.getElementById('root')!, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    const words = text.data.trim();
    const style = getComputedStyle(text.parentElement!);
    if (words.length < 20 || !words.includes(' ')) continue;
    if (style.whiteSpace.includes('nowrap') && style.textOverflow !== 'ellipsis') continue;
    text.data = `${words} ${path} and then some more words`;
  }
}, LONG_PATH);

it('every chat interface fits a 320px phone, however long its text', async () => {
  const left = CHAT_UI_EXAMPLES.flatMap((example) => example.states.map((state) => ({ example: example.id, state: state.id })));
  const wide: Record<string, string[]> = {};
  await Promise.all(Array.from({ length: PAGES }, async () => {
    const page = testTimeouts(await fixture.browser.newPage({ viewport: { width: 320, height: 800 } }), 20_000);
    await page.addInitScript(() => {
      (window as unknown as { galleryExample: string | null }).galleryExample = new URLSearchParams(location.hash.slice(1)).get('example');
      // As the chat column these are drawn in.
      addEventListener('DOMContentLoaded', () => document.getElementById('root')!.classList.add('wrap-anywhere'));
    });
    for (let next = left.shift(); next; next = left.shift()) {
      const name = `${next.example}/${next.state}`;
      // A new address with only its hash changed wouldn't load again.
      await page.goto('about:blank');
      await page.goto(`${fixture.url}/#example=${next.example}&state=${next.state}`);
      await page.locator('[data-gallery-example]').waitFor();
      // Its picture comes a moment later, and has a width of its own.
      if (next.example === 'html') await page.locator('iframe[title^="Thumbnail:"]').or(page.getByText('Open to preview', { exact: true })).waitFor();
      await page.waitForTimeout(100);
      const drawn = await sticksOut(page, '#root');
      await grow(page);
      const grown = await sticksOut(page, '#root');
      if (drawn.length || grown.length) wide[name] = [...drawn, ...grown.map((found) => `Made long: ${found}`)];
    }
    await page.close();
  }));
  expect(wide).toEqual({});
}, 240_000);
