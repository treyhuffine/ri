/** Holding ⌘ shows the keys: the rail's rows in line, every other control with a chord in its tooltip as a badge. Real components in Chromium. */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';
import { HINT_HOLD_MS } from '@/lib/client/place-keys';

let server: http.Server;
let browser: Browser;
let base: string;

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const css = await postcss([require('@tailwindcss/postcss')()]).process(fs.readFileSync('src/app/globals.css', 'utf8'), { from: path.resolve('src/app/globals.css') });
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React, {useEffect} from 'react';
      import {createRoot} from 'react-dom/client';
      import {TooltipProvider} from '@/components/ui/tooltip';
      import {RailRows} from '@/components/home/home-navigation';
      import {IconButton} from '@/components/system/icon-button';
      import {ShortcutBadges} from '@/components/shared/shortcut-badges';
      import {installShortcutHints} from '@/lib/client/place-keys';
      const places=[
        {id:'board',label:'Board',title:'Board',onClick(){},active:false,shortcuts:['⌘⇧A','⌘⇧B']},
        {id:'schedules',label:'Schedules',title:'Schedules',onClick(){},active:false},
      ];
      function Fixture(){
        useEffect(()=>installShortcutHints(),[]);
        return <div className="flex gap-8 p-4">
          <aside className="w-[256px]"><RailRows places={places} label="Places"/></aside>
          <div className="flex gap-2">
            <IconButton label="Search" tooltip="Search" shortcut="⌘K" data-testid="search">S</IconButton>
            <IconButton label="Close" tooltip="Close" shortcut="Esc" data-testid="close">X</IconButton>
          </div>
          <div data-shortcut-side="right" className="w-[44px]"><RailRows places={places} label="Strip" expanded={false}/></div>
          <ShortcutBadges/>
        </div>;
      }
      createRoot(document.getElementById('root')).render(<TooltipProvider><Fixture/></TooltipProvider>);
    ` },
    bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}' },
    plugins: [{ name: 'isolated-rail', setup(api) {
      api.onResolve({ filter: /^@\/lib\/navigation$/ }, () => ({ path: 'next-nav', namespace: 'fixture' }));
      api.onResolve({ filter: /^@\/contexts\/dashboard-context$/ }, () => ({ path: 'dashboard', namespace: 'fixture' }));
      api.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ resolveDir: process.cwd(), loader: 'js', contents: `
        export const usePathname=()=>'/';export const useSearchParams=()=>new URLSearchParams();export const useRouter=()=>({push(){},replace(){}});
        export const useDashboard=()=>({activeView:{kind:'home'},setActiveView(){}});export const useOptionalDashboard=useDashboard;
      ` }));
    } }],
  });
  server = http.createServer((req, res) => {
    if (req.url === '/fixture.js') { res.setHeader('content-type', 'text/javascript'); res.end(bundle.outputFiles[0].text); return; }
    if (req.url === '/fixture.css') { res.setHeader('content-type', 'text/css'); res.end(css.css); return; }
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const executablePath = testChromiumPath();
  if (!executablePath) throw new Error('Chromium is required for shortcut badges');
  browser = await chromium.launch({ executablePath, headless: true });
}, BROWSER_SETUP_MS);

afterAll(async () => {
  await browser?.close(); server?.closeAllConnections();
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
});

async function open(): Promise<{ page: Page; modifier: 'Meta' | 'Control' }> {
  const page = await browser.newPage({ viewport: { width: 900, height: 400 } });
  testTimeouts(page, 5_000);
  await page.goto(base);
  await page.getByRole('navigation', { name: 'Places' }).waitFor();
  // ⌘ on a Mac, Ctrl elsewhere, as the page itself decides.
  const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
  return { page, modifier: mac ? 'Meta' : 'Control' };
}
const rowKeys = (page: Page) => page.locator('[data-slot="rail-row-keys"]:visible');
const badges = (page: Page) => page.locator('[data-slot="shortcut-badges"] [data-slot="kbd"]');

it('shows every key while the modifier is held, and none at rest, on hover or after release', async () => {
  const { page, modifier } = await open();
  await page.getByRole('navigation', { name: 'Places' }).getByRole('button', { name: /Board/ }).hover();
  await expect.poll(() => rowKeys(page).count()).toBe(0);
  expect(await badges(page).count()).toBe(0);

  await page.keyboard.down(modifier);
  await page.waitForTimeout(HINT_HOLD_MS + 200);
  expect(await rowKeys(page).allInnerTexts()).toEqual(['⌘⇧A\n⌘⇧B']);
  // Search's chord and the strip's Board, never a lone Esc.
  expect((await badges(page).allInnerTexts()).sort()).toEqual(['⌘K', '⌘⇧A ⌘⇧B']);

  // Under a control by default, beside it in a strip that asks.
  const search = (await page.getByTestId('search').boundingBox())!;
  const searchBadge = (await badges(page).filter({ hasText: '⌘K' }).boundingBox())!;
  expect(searchBadge.y).toBeGreaterThan(search.y + search.height / 2);
  const stripBoard = (await page.getByRole('navigation', { name: 'Strip' }).getByRole('button', { name: 'Board' }).boundingBox())!;
  const stripBadge = (await badges(page).filter({ hasText: '⌘⇧B' }).boundingBox())!;
  expect(stripBadge.x).toBeGreaterThanOrEqual(stripBoard.x + stripBoard.width);

  await page.keyboard.up(modifier);
  await expect.poll(() => rowKeys(page).count()).toBe(0);
  expect(await badges(page).count()).toBe(0);
  await page.close();
});

it('never flashes on a quick shortcut', async () => {
  const { page, modifier } = await open();
  await page.keyboard.down(modifier);
  await page.keyboard.press('c');
  await page.waitForTimeout(HINT_HOLD_MS + 200);
  expect(await rowKeys(page).count()).toBe(0);
  expect(await badges(page).count()).toBe(0);
  await page.keyboard.up(modifier);
  await page.close();
});
