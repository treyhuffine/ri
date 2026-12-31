import { afterAll, beforeAll, expect, it } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import {captureHtmlThumbnail} from './src/lib/sessions/html-thumbnail';
    window.delayedThumbnail = async () => {
      const append = document.body.append.bind(document.body);
      let pending;
      document.body.append = (...nodes) => {
        if (!nodes.some(node => node.tagName === 'IFRAME')) return append(...nodes);
        pending = setTimeout(() => append(...nodes), 3000);
      };
      try { return await captureHtmlThumbnail('<h1>Friday review</h1>', 'light', new AbortController().signal); }
      finally { clearTimeout(pending); document.body.append = append; }
    };
    window.abortThumbnail = async () => {
      const controller = new AbortController();
      const result = captureHtmlThumbnail('<h1>Friday review</h1>', 'light', controller.signal);
      controller.abort();
      try { await result; return 'resolved'; } catch(error) { return error.name; }
    };
  `);
}, 60_000);
afterAll(async () => { await fixture?.close(); });

it('bounds a slow renderer and removes it so the card can fall back to opening the preview', async () => {
  const page = await fixture.browser.newPage();
  try {
    await page.goto(fixture.url);
    await expect(page.evaluate('window.delayedThumbnail()')).rejects.toThrow('Thumbnail timed out');
    expect(await page.locator('iframe').count()).toBe(0);
  } finally { await page.close(); }
});

it('still cancels a capture immediately and removes its renderer', async () => {
  const page = await fixture.browser.newPage();
  try {
    await page.goto(fixture.url);
    expect(await page.evaluate('window.abortThumbnail()')).toBe('AbortError');
    expect(await page.locator('iframe').count()).toBe(0);
  } finally { await page.close(); }
});
