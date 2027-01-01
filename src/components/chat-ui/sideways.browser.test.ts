/**
 * Chats and note and task bodies scroll down, never sideways
 * (docs/sideways-scrolling.md). Every kind of transcript row, folded and open,
 * and a note and a task with everything the editor can hold, at phone widths in
 * both browser engines. Each is written once in a long sentence and once in a
 * long path with nowhere to wrap, the two texts that break a layout.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { webkit, type Browser, type Page } from 'playwright-core';
import type { Plugin } from 'esbuild';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';
import { sticksOut } from '@/test/fixtures/sideways';

/** Outside Next, as in the gallery: no router behind the transcript's links. */
const nextFramework: Plugin = {
  name: 'next-framework',
  setup(build) {
    build.onResolve({ filter: /^@\/lib\/navigation(\/link)?$/ }, (args) => ({ path: args.path, namespace: 'navigation' }));
    build.onLoad({ filter: /.*/, namespace: 'navigation' }, (args) => ({
      loader: 'js',
      resolveDir: process.cwd(),
      contents: args.path === '@/lib/navigation/link'
        ? 'import {createElement} from "react";export default function Link({prefetch,replace,scroll,...props}){return createElement("a",props)}'
        : 'export const useRouter=()=>({push(){},replace(){},refresh(){}});export const useSearchParams=()=>new URLSearchParams();export const usePathname=()=>"/";',
    }));
  },
};

let fixture: Awaited<ReturnType<typeof browserFixture>>;
let safari: Browser;
beforeAll(async () => {
  [fixture, safari] = await Promise.all([
    browserFixture(`import './src/test/fixtures/sideways-page';`, [nextFramework], { css: true }),
    webkit.launch(),
  ]);
}, BROWSER_SETUP_MS);
afterAll(async () => { await Promise.all([fixture?.close(), safari?.close()]); });

/** The box that scrolls the chat, inside the column `use-stick-to-bottom` draws. */
const TRANSCRIPT = '[role=log] > :first-child';

/** Each row that sticks out, by the kind of event it draws. */
async function wideRows(page: Page) {
  const wide: Record<string, string[]> = {};
  const ids = await page.locator('[data-event-id]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-event-id')!));
  for (const id of ids) {
    const found = await sticksOut(page, `[data-event-id="${id}"]`);
    if (found.length) wide[id] = found;
  }
  return wide;
}

/** Rows open into rows of their own, so until nothing is left folded. */
async function openEveryRow(page: Page) {
  const folded = page.locator('[data-event-id] button:has(svg.lucide-chevron-right:not(.rotate-90))');
  await expect.poll(async () => {
    await folded.evaluateAll((buttons) => buttons.forEach((button) => (button as HTMLElement).click()));
    return folded.count();
  }).toBe(0);
}

/** Whether a swipe could move it, were something in it ever too wide. */
const slides = (page: Page, box: string) => page.locator(box).evaluate((element) => {
  const wide = document.createElement('div');
  wide.style.cssText = 'width: 3000px; height: 1px; flex-shrink: 0';
  element.firstElementChild!.append(wide);
  const past = element.scrollWidth - element.clientWidth;
  wide.remove();
  return past > 0 && getComputedStyle(element).overflowX !== 'hidden';
});

for (const engine of ['chromium', 'webkit'] as const) for (const width of [320, 390]) for (const text of ['words', 'path']) {
  it(`a chat, a note and a task in long ${text} fit a ${width}px phone in ${engine}`, async () => {
    const page = testTimeouts(await (engine === 'webkit' ? safari : fixture.browser).newPage({ viewport: { width, height: 844 } }), 10_000);
    const crashes: string[] = [];
    page.on('pageerror', (error) => crashes.push(error.message));
    try {
      await page.goto(`${fixture.url}/?text=${text}`);
      await page.locator('[data-event-id]').first().waitFor();
      await page.locator('[data-body=task] .rich-editor-body pre').waitFor();
      for (const name of ['Task results', 'Effort']) await page.locator(`[data-body=task] [aria-label="${name}"]`).waitFor();
      await page.locator('[data-body=task]').getByText('Linked references').waitFor();
      expect(await wideRows(page)).toEqual({});
      await openEveryRow(page);
      expect(await wideRows(page)).toEqual({});
      // The whole column too: what sits between and around the rows.
      for (const box of [TRANSCRIPT, '[data-body=note]', '[data-body=task]', '[data-body=brief]', '[data-body=handoff]']) {
        expect(await sticksOut(page, box), box).toEqual([]);
        expect(await slides(page, box), box).toBe(false);
      }
      expect(crashes).toEqual([]);
    } finally { await page.close(); }
  }, 60_000);
}
