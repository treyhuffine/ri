import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { findWords, type FindStep, type FoundWords } from './page-find';

const executablePath = testChromiumPath();
const PAGE = `<!doctype html><style>p{margin:0 0 600px}b{font-weight:600}</style>
<title>Orders</title>
<p>The harbor order ships on Monday.</p>
<p>Ask the <b>har</b>bor office, or the Harbor
   office on <a href="#">Oak Street</a>.</p>
<p hidden>A hidden harbor.</p><script>const harbor = 1;</script><textarea>harbor</textarea>
<div>har</div><div>bor</div>
<section id="shadow"></section>
<p>Straße 5 (a+b) costs $3.50?</p>
<script>document.getElementById('shadow').attachShadow({ mode: 'open' }).innerHTML = '<p>Harbor in a part of its own.</p>'</script>`;

describe.skipIf(!executablePath)('find on a page', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: executablePath!, args: ['--use-mock-keychain'] });
    page = await browser.newPage({ viewport: { width: 800, height: 500 } });
    await page.setContent(PAGE);
  });
  afterAll(async () => { await browser.close(); });

  const find = (words: string, step: FindStep = 'here') => page.evaluate(findWords(words, step)) as Promise<FoundWords>;
  /** The words that are marked, and whether they're on the screen. */
  const marked = () => page.evaluate(() => {
    const [range] = [...(CSS.highlights.get('ri-find-at') ?? [])] as Range[];
    if (!range) return null;
    const box = range.getBoundingClientRect();
    return { text: range.toString(), seen: box.top >= 0 && box.bottom <= innerHeight };
  });

  it('counts what can be seen, through bold text and into parts of their own', async () => {
    expect(await find('harbor')).toEqual({ at: 1, of: 4 });
    expect(await page.evaluate(() => [...CSS.highlights.get('ri-find')!].map(String))).toEqual(['harbor', 'harbor', 'Harbor', 'Harbor']);
  });

  it('goes from one to the next and around, bringing each into view', async () => {
    const seen: number[] = [];
    for (let step = 0; step < 4; step++) { seen.push((await find('harbor', 'next')).at); expect((await marked())!.seen).toBe(true); }
    expect(seen).toEqual([2, 3, 4, 1]);
    expect((await find('harbor', 'previous')).at).toBe(4);
    // Typing one more letter stays where they are.
    expect(await find('harbor i')).toEqual({ at: 1, of: 1 });
    expect((await marked())!.text).toBe('Harbor i');
  });

  it('takes a line break for a space, and signs for themselves', async () => {
    expect(await find('harbor office')).toMatchObject({ of: 2 });
    expect(await find('  office   on ')).toMatchObject({ of: 1 });
    expect(await find('(a+b) costs $3.50?')).toMatchObject({ of: 1 });
    expect(await find('straße')).toMatchObject({ of: 1 });
    expect(await find('3x50')).toEqual({ at: 0, of: 0 });
  });

  it('leaves nothing behind, and never changes the page', async () => {
    const before = await page.evaluate(() => document.body.innerHTML);
    await find('harbor');
    expect(await find('')).toEqual({ at: 0, of: 0 });
    expect(await page.evaluate(() => CSS.highlights.size)).toBe(0);
    expect(await page.evaluate(() => document.body.innerHTML)).toBe(before);
  });

  it('finds visible descendants and reads visibility again after the page changes', async () => {
    await page.setContent('<div style="display:contents"><span data-hide>harbor</span></div><div style="visibility:hidden"><span style="visibility:visible">harbor</span></div><div hidden><span>harbor</span></div>');
    expect(await find('harbor')).toEqual({ at: 1, of: 2 });
    await page.locator('[data-hide]').evaluate(element => { (element as HTMLElement).style.display = 'none'; });
    expect(await find('harbor')).toEqual({ at: 1, of: 1 });
    await page.locator('[data-hide]').evaluate(element => { (element as HTMLElement).style.display = ''; });
    expect(await find('harbor')).toEqual({ at: 2, of: 2 });
  });

  it('is quick on a long page', async () => {
    await page.setContent(`<table>${Array.from({ length: 20_000 }, (_, row) => `<tr><td>Order ${row}</td><td>Harbor <i>Cafe</i></td></tr>`).join('')}</table>`);
    await page.evaluate(() => scrollTo(0, 0));
    const from = Date.now();
    expect(await find('harbor cafe')).toEqual({ at: 1, of: 20_000 });
    expect(Date.now() - from).toBeLessThan(3_000);
  });
});
