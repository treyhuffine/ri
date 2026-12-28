import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

// RI_USAGE_BROWSER_TEST=1 pnpm exec vitest run src/components/dashboard/rate-limits-pill.browser.test.ts
const enabled = process.env.RI_USAGE_BROWSER_TEST === '1';
const output = process.env.RI_ARTIFACT_SCREENSHOTS ?? path.join(os.tmpdir(), 'ri-usage-browser');
vi.setConfig({ testTimeout: 20_000 });
let browser: Browser;
let server: http.Server;
let address: string;

beforeAll(async () => {
  if (!enabled) return;
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
      import {RateLimitsPill} from './src/components/dashboard/rate-limits-pill';
      document.documentElement.className = location.search.includes('dark') ? 'dark' : '';
      createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}})}><div style={{padding:16,display:'flex',height:56,borderBottom:'1px solid var(--border)'}}><RateLimitsPill/></div></QueryClientProvider>);
      `,
    },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env': '{"NODE_ENV":"production"}' },
    plugins: [{ name: 'usage-api-fixture', setup(builder) {
      builder.onResolve({ filter: /^@\/lib\/(trpc\/client|realtime\/page-stream)$/ }, args => ({ path: args.path, namespace: 'usage-fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'usage-fixture' }, () => ({ loader: 'js', contents: `
        const f = window.usageFixture ??= {
          get:0, read:0, lastRead:0, listeners:new Set(), unavailable:new Set(),
          preference:JSON.parse(localStorage.getItem('usage-preference') ?? '{}'),
          harnesses:['claude','codex'].map((harness,index)=>({harness,name:index?'Codex':'Claude Code',observedAt:new Date().toISOString(),buckets:[{id:index?'primary':'seven_day',durationMs:index?18000000:604800000,owner:{kind:'account'},applicability:{kind:'all_models'},observedAt:new Date().toISOString(),usedPercent:index?94:84,resetAt:new Date(Date.now()+3600000).toISOString()}]}))
        };
        const key = ['usage-fixture'];
        const snapshot = () => structuredClone({harnesses:f.harnesses,stale:Date.now()-f.lastRead>=120000});
        export const trpc = {userState:{list:{queryKey:()=>['usage-user-state']},update:{mutationKey:()=>['usage-user-state','update']}},harness:{rateLimitsGet:{queryKey:()=>key,queryOptions:()=>({queryKey:key,queryFn:async()=>{f.get++;return snapshot();}})},rateLimitsPost:{mutationOptions:options=>({mutationFn:async()=>{f.read++;f.lastRead=Date.now();for(const entry of f.harnesses){if(f.unavailable.has(entry.harness))continue;entry.observedAt=new Date().toISOString();for(const bucket of entry.buckets)bucket.observedAt=entry.observedAt;}return {...snapshot(),stale:false};},...options})}}};
        export const trpcClient = {userState:{list:{query:async()=>structuredClone(f.preference)},update:{mutate:async({body})=>{f.preference={...f.preference,...body};localStorage.setItem('usage-preference',JSON.stringify(f.preference));return structuredClone(f.preference);}}}};
        export const pageStream = () => ({subscribeGlobal(listener){f.listeners.add(listener);return ()=>f.listeners.delete(listener);}});
      ` }));
    } }],
  });
  const gallery = await fs.readFile(path.resolve('public/chat-ui-gallery/model-menu.html'), 'utf8');
  const css = gallery.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
  server = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<style>${css}body{margin:0;background:var(--background);color:var(--foreground)}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  address = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch({ executablePath: process.env.RI_REVIEW_CHROMIUM, headless: true });
}, 90_000);

afterAll(async () => {
  await browser?.close();
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
});

async function openPage(dark = false, width = 736) {
  const page = await browser.newPage({ viewport: { width, height: 460 } });
  await page.clock.install();
  testTimeouts(page, 5000);
  page.on('pageerror', error => console.error('Usage fixture failed:', error.message));
  await page.goto(address + (dark ? '/?dark' : '/'));
  await page.waitForFunction('window.usageFixture?.read === 1');
  await page.getByRole('button', { name: /^Usage\./ }).waitFor();
  return page;
}

/** One of the card's connected usage buttons. */
function threshold(page: Page, percent: number) {
  return page.getByRole('group', { name: 'Show at' }).getByRole('button', { name: percent === 0 ? 'Above 0%' : `${percent}%`, exact: true });
}

async function counts(page: Page) {
  return page.evaluate('({get:usageFixture.get,read:usageFixture.read})') as Promise<{ get: number; read: number }>;
}

it.skipIf(!enabled)('renders compact stacked marks in both themes, with keyboard and pinned hover access', async () => {
  await fs.mkdir(output, { recursive: true });
  for (const dark of [false, true]) {
    const page = await openPage(dark, 390);
    const button = page.getByRole('button', { name: /^Usage\./ });
    const logo = button.locator('svg[aria-label="Codex"]');
    expect(await logo.getAttribute('width')).toBe('12');
    const channels = await logo.evaluate(node => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d')!;
      context.fillStyle = getComputedStyle(node).fill;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
    });
    // Browser color-space conversion can round an OKLCH channel by one.
    for (const [index, value] of [122, 157, 255].entries()) expect(Math.abs(channels[index] - value)).toBeLessThanOrEqual(1);
    // The compact ChipButton owns the readable label size, including stacked counts.
    expect(await button.locator('.font-mono').first().evaluate(node => getComputedStyle(node).fontSize)).toBe('12px');
    await page.screenshot({ path: path.join(output, `usage-implemented-${dark ? 'dark' : 'light'}.png`) });
    await button.focus();
    await page.keyboard.press('Enter');
    // The keyboard lands on the first option, which starts off.
    const toggle = threshold(page, 0);
    await toggle.waitFor();
    await expect.poll(() => toggle.evaluate(node => node === document.activeElement)).toBe(true);
    expect(await toggle.getAttribute('aria-pressed')).toBe('false');
    for (const percent of [50, 80, 90]) expect(await threshold(page, percent).getAttribute('aria-pressed')).toBe('true');
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await expect.poll(() => button.evaluate(node => node === document.activeElement)).toBe(true);
    await button.hover();
    await page.getByRole('dialog').waitFor();
    await button.click();
    await page.mouse.move(350, 430);
    await page.waitForTimeout(200);
    expect(await page.getByRole('dialog').count()).toBe(1);
    await page.screenshot({ path: path.join(output, `usage-implemented-card-${dark ? 'dark' : 'light'}.png`) });
    await page.close();
  }
});

it.skipIf(!enabled)('polls every two minutes while visible, resumes immediately, and receives live usage', async () => {
  const page = await openPage();
  const initial = await counts(page);
  await page.clock.fastForward(119_000);
  expect((await counts(page)).read).toBe(initial.read);
  await page.clock.fastForward(1_100);
  await page.waitForFunction('usageFixture.read === 2');
  await page.evaluate("Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange',{bubbles:true}))");
  const hidden = await counts(page);
  await page.clock.fastForward(240_000);
  expect(await counts(page)).toEqual(hidden);
  await page.evaluate("Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange',{bubbles:true}))");
  await page.clock.runFor(50);
  await page.waitForFunction('usageFixture.read === 3');
  await page.evaluate("usageFixture.harnesses[1].buckets[0].usedPercent=97;for(const listener of usageFixture.listeners)listener('rate_limits_updated',{});");
  await page.clock.runFor(200);
  await page.getByRole('button', { name: /Codex, 5-hour, 97 percent/ }).waitFor();
  expect((await counts(page)).read).toBe(3);
  await page.close();
});

it.skipIf(!enabled)('persists each threshold while keeping usage accessible and pausing closed-card polling once all are off', async () => {
  const page = await openPage();
  await page.getByRole('button', { name: /^Usage\./ }).click();
  await threshold(page, 50).click();
  await threshold(page, 80).click();
  // Claude Code at 84 drops out. Codex at 94 still reaches 90.
  const remaining = page.getByRole('button', { name: /^Usage\. Codex, 5-hour, 94 percent/ });
  await remaining.waitFor();
  await threshold(page, 90).click();
  await page.getByRole('button', { name: 'Usage', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  const disabled = await counts(page);
  await page.clock.fastForward(240_000);
  expect(await counts(page)).toEqual(disabled);
  await page.reload();
  await page.getByRole('button', { name: 'Usage', exact: true }).waitFor();
  expect((await counts(page)).get).toBe(0);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  await page.getByRole('dialog').waitFor();
  for (const percent of [50, 80, 90]) expect(await threshold(page, percent).getAttribute('aria-pressed')).toBe('false');
  await page.close();
});

it.skipIf(!enabled)('remembers above-zero usage on its own and displays fractional use until it reaches zero', async () => {
  const page = await openPage();
  await page.getByRole('button', { name: /^Usage\./ }).click();
  for (const percent of [50, 80, 90]) await threshold(page, percent).click();
  await threshold(page, 0).click();
  await page.reload();
  const usage = page.getByRole('button', { name: /^Usage(?:\.|$)/ });
  await page.getByRole('button', { name: /^Usage\./ }).waitFor();

  await page.evaluate(`
    usageFixture.harnesses[0].buckets[0].usedPercent=0.1;
    usageFixture.harnesses[1].buckets[0].usedPercent=0;
    for(const listener of usageFixture.listeners)listener('rate_limits_updated',{});
  `);
  await page.clock.runFor(200);
  await page.getByRole('button', { name: /^Usage\. Claude Code, Weekly, less than 1 percent/ }).waitFor();
  expect(await usage.locator('.font-mono').allTextContents()).toEqual(['<1%']);
  await usage.click();
  expect(await threshold(page, 0).getAttribute('aria-pressed')).toBe('true');
  for (const percent of [50, 80, 90]) expect(await threshold(page, percent).getAttribute('aria-pressed')).toBe('false');
  await page.keyboard.press('Escape');

  await page.evaluate("usageFixture.harnesses[0].buckets[0].usedPercent=0;for(const listener of usageFixture.listeners)listener('rate_limits_updated',{});");
  await page.clock.runFor(200);
  await page.getByRole('button', { name: 'Usage', exact: true }).waitFor();
  await page.clock.fastForward(120_000);
  await page.waitForFunction('usageFixture.read >= 2');
  await page.close();
});

it.skipIf(!enabled)('shows a quiet badge from 50%, and changes color only at the thresholds that are on', async () => {
  await fs.mkdir(output, { recursive: true });
  const page = await openPage();
  const setClaude = async (usedPercent: number) => {
    await page.evaluate(`usageFixture.harnesses[0].buckets[0].usedPercent=${usedPercent};usageFixture.harnesses[1].buckets[0].usedPercent=10;for(const listener of usageFixture.listeners)listener('rate_limits_updated',{});`);
    await page.clock.runFor(200);
  };
  const badge = (usedPercent: number) => page.getByRole('button', { name: new RegExp(`^Usage\\. Claude Code, Weekly, ${usedPercent} percent`) });
  // The color the percentage really renders in, as a theme tone. A class can be
  // present and still lose to the button's own label color.
  const percentInk = (usedPercent: number) => badge(usedPercent).locator('.font-mono').evaluate(el => {
    const tone = (value: string) => { const probe = document.createElement('span'); probe.style.color = value; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; };
    const color = getComputedStyle(el).color;
    return color === tone('var(--warning-ink)') ? 'warn' : color === tone('var(--danger)') ? 'critical' : 'plain';
  });

  await setClaude(60);
  await badge(60).waitFor();
  expect(await percentInk(60)).toBe('plain');
  await badge(60).click();
  await threshold(page, 50).click();
  await page.getByRole('button', { name: 'Usage', exact: true }).waitFor();
  expect(await threshold(page, 50).getAttribute('aria-pressed')).toBe('false');
  await threshold(page, 50).click();
  await badge(60).waitFor();
  expect(await page.getByRole('button', { name: /undefined/ }).count()).toBe(0);
  await page.screenshot({ path: path.join(output, 'usage-thresholds-card.png'), animations: 'disabled' });

  await setClaude(85);
  await badge(85).waitFor();
  expect(await percentInk(85)).toBe('warn');
  await threshold(page, 80).click();
  await expect.poll(() => percentInk(85)).toBe('plain');

  await setClaude(95);
  await badge(95).waitFor();
  expect(await percentInk(95)).toBe('critical');
  await page.close();
});

it.skipIf(!enabled)('shows an Antigravity badge and separate model-pool limits in the card', async () => {
  const page = await openPage(false, 390);
  await page.evaluate(`
    const observedAt = new Date().toISOString();
    const resetAt = new Date(Date.now() + 3600000).toISOString();
    const pools = [['Gemini Models', 'gemini', 87], ['Claude and GPT models', '3p', 13]];
    const buckets = pools.map(([label, id, usedPercent]) => ({
      id, label, usedPercent, resetAt, observedAt, durationMs: 604800000,
      owner: {kind:'account'}, applicability: {kind:'provider_pool', pool:id},
    }));
    usageFixture.harnesses.push({harness:'antigravity', name:'Antigravity', observedAt, buckets});
    for (const listener of usageFixture.listeners) listener('rate_limits_updated', {});
  `);
  await page.clock.runFor(200);
  await page.getByRole('button', { name: /Antigravity, Gemini Models Weekly, 87 percent, Near limit/ }).click();
  const card = page.getByRole('dialog', { name: 'Subscription usage' });
  await card.getByText('Gemini Models Weekly', { exact: true }).waitFor();
  await card.getByText('Claude and GPT models Weekly', { exact: true }).waitFor();
  expect(await card.getByText('13%', { exact: true }).count()).toBe(1);
  await page.close();
});

it.skipIf(!enabled)('clears a badge at its reset time between provider polls', async () => {
  const page = await openPage();
  await page.evaluate("for(const entry of usageFixture.harnesses)for(const bucket of entry.buckets)bucket.resetAt=new Date(Date.now()+1000).toISOString();for(const listener of usageFixture.listeners)listener('rate_limits_updated',{});");
  await page.clock.runFor(200);
  await page.clock.runFor(1000);
  await page.getByRole('button', { name: 'Usage', exact: true }).waitFor();
  expect((await counts(page)).read).toBe(1);
  await page.close();
});

it.skipIf(!enabled)('keeps the last Claude weekly warning through unavailable reads until its reset', async () => {
  await fs.mkdir(output, { recursive: true });
  const page = await openPage(true, 390);
  await page.evaluate(`
    usageFixture.unavailable.add('claude');
    const claude = usageFixture.harnesses[0];
    claude.observedAt = new Date(Date.now() - 3600000).toISOString();
    Object.assign(claude.buckets[0], {usedPercent:97, observedAt:claude.observedAt, resetAt:new Date(Date.now() + 180000).toISOString()});
    usageFixture.harnesses[1].buckets[0].usedPercent = 64;
    for (const listener of usageFixture.listeners) listener('rate_limits_updated', {});
  `);
  await page.clock.runFor(200);
  const usage = page.getByRole('button', { name: /^Usage\. Claude Code, Weekly, 97 percent/ });
  await usage.click();
  const card = page.getByRole('dialog', { name: 'Subscription usage' });
  await card.getByText('1 hr ago', { exact: true }).waitFor();
  await card.getByText('97%', { exact: true }).waitFor();
  expect(await usage.locator('.font-mono').allTextContents()).toEqual(['97%', '64%']);
  await page.screenshot({ path: path.join(output, 'usage-claude-retained-warning.png'), animations: 'disabled', clip: { x: 0, y: 0, width: 320, height: 312 } });
  await page.keyboard.press('Escape');

  await page.clock.runFor(120000);
  await page.waitForFunction('usageFixture.read === 2');
  await usage.waitFor();
  await page.clock.runFor(60000);
  await page.getByRole('button', { name: /^Usage\. Codex, 5-hour, 64 percent/ }).waitFor();
  expect((await counts(page)).read).toBe(2);
  await page.close();
});

it.skipIf(!enabled)('never hides usage because of age when its reset time is unknown', async () => {
  await fs.mkdir(output, { recursive: true });
  const page = await openPage(true, 390);
  await page.evaluate(`
    usageFixture.unavailable.add('claude');
    const claude = usageFixture.harnesses[0];
    claude.observedAt = new Date(Date.now() - 3600000).toISOString();
    Object.assign(claude.buckets[0], {usedPercent:97, observedAt:claude.observedAt});
    delete claude.buckets[0].resetAt;
    for (const listener of usageFixture.listeners) listener('rate_limits_updated', {});
  `);
  await page.clock.runFor(200);
  const usage = page.getByRole('button', { name: /^Usage\. Claude Code, Weekly, 97 percent/ });
  await usage.waitFor();
  await page.clock.fastForward(24 * 3600000);
  await page.waitForFunction('usageFixture.read >= 2');
  await usage.click();
  await page.getByRole('dialog').getByText('97%', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, 'usage-claude-no-age-cutoff.png'), animations: 'disabled', clip: { x: 0, y: 0, width: 320, height: 312 } });
  await page.keyboard.press('Escape');

  // A newer reading can clear the warning. Its age alone cannot.
  await page.evaluate("usageFixture.harnesses[0].buckets[0].usedPercent=0;for(const listener of usageFixture.listeners)listener('rate_limits_updated',{});");
  await page.clock.runFor(200);
  await page.getByRole('button', { name: 'Usage', exact: true }).waitFor();
  await page.close();
});

it.skipIf(!enabled)('shows individual ages for mixed observations and omits invalid reset labels', async () => {
  const page = await openPage(true, 390);
  await page.evaluate(`
    const claude=usageFixture.harnesses[0];
    claude.observedAt=new Date().toISOString();
    Object.assign(claude.buckets[0],{usedPercent:97,observedAt:new Date(Date.now()-4*86400000).toISOString(),resetAt:'invalid'});
    claude.buckets.push({id:'five_hour',observedAt:claude.observedAt,usedPercent:5,owner:{kind:'account'},applicability:{kind:'all_models'}});
    for(const listener of usageFixture.listeners)listener('rate_limits_updated',{});
  `);
  await page.clock.runFor(200);
  const usage=page.getByRole('button',{name:/^Usage\./});
  expect(await usage.getAttribute('aria-label')).not.toContain('Invalid Date');
  await usage.click();
  const card=page.getByRole('dialog');
  expect(await card.locator('[data-usage-window="seven_day"]').innerText()).toContain('Reported 4 days ago');
  expect(await card.locator('[data-usage-window="seven_day"]').innerText()).toContain('97%');
  expect(await card.locator('[data-usage-window="five_hour"]').innerText()).toContain('Reported just now');
  expect(await card.innerText()).not.toContain('Invalid Date');
  await page.screenshot({path:path.join(output,'usage-individual-ages.png'),animations:'disabled',clip:{x:0,y:0,width:320,height:380}});
  await page.close();
});
