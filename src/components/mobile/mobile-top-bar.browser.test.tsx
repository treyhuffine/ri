/**
 * The real phone top bar: the space's mark, Search, plan usage and the
 * scratchpad (Settings in a team), every control at touch height, the row
 * inside the screen, the space button filled with its color, and usage as
 * one ring shared by the plans past a threshold, each with its arc and icon.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

const shots = process.env.RI_ARTIFACT_SCREENSHOTS ?? path.join(os.tmpdir(), 'ri-phone-top-bar');

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fs.mkdirSync(shots, { recursive: true });
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {TipProvider} from '@/components/ui/tip';
    import {MobileTopBar} from '@/components/mobile/mobile-top-bar';
    const q=new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark',q.get('theme')==='dark');
    if(q.get('shape'))document.documentElement.dataset.controlShape=q.get('shape');
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><TipProvider><MobileTopBar/></TipProvider></QueryClientProvider>);
  `, [{ name: 'phone-row-state', setup(build) {
    const stubs: Record<string, string> = {
      // Where this page is, and who it belongs to.
      '@/components/home/home-context': `
        const q=new URLSearchParams(location.search);const team=!!q.get('here');
        const context={home:{id:team?q.get('here'):'my-ri',kind:team?'team':'personal',name:team?'Acme':'Trey',...(q.has('own')?{color:q.get('own')||null}:{})},viewer:{id:'local',name:'Trey',role:'personal'},capabilities:{privatePlanning:!team}};
        export const useOptionalHomeContext=()=>context;export const useHomeContext=()=>context;export const useHomeStorageScope=()=>null;`,
      '@/lib/spaces/document': `
        export const currentSpaceId=()=>new URLSearchParams(location.search).get('here')||null;
        export const spacePath=id=>'/space/'+id;export const spaceApiBase=id=>'/space/'+id+'/api';export const spacePlaceKey=id=>'place:'+id;`,
      '@/lib/home/navigation': 'export const restoredHomeNavigation=()=>null;',
      // My Ri's teams, and My Ri's own color read from a team's space.
      '@/lib/spaces/my-ri-client': `
        const q=new URLSearchParams(location.search);
        const teams=q.get('teams')==='1'?[{id:'team-1',name:'Acme',url:'https://acme.example',memberId:'m',memberName:'Trey',role:'member',status:'active',connectedAt:'',lastSyncedAt:null,lastError:null,lastErrorAt:null,teamColor:q.get('theirs')||null,colorOverride:q.get('override')||null}]:[];
        export const myRiClient={spaces:{list:{query:async()=>teams},identity:{query:async()=>({logoFileName:null})},personalContext:{query:async()=>({home:{id:'my-ri',kind:'personal',name:'Trey',color:q.get('mine')||null}})}}};`,
      '@/lib/spaces/client-cache': `export const teamConnectionsKey=()=>['teams'];export const teamIdentityKey=id=>['identity',id];export const myRiContextKey=()=>['my-ri'];`,
      '@/hooks/use-user-state': 'export const useCoordinatorIdentity=()=>({imageUrl:null});export const useUserState=()=>({data:{},isSuccess:true});',
      // Claude at 84% of its week with a warning, 12% without. Codex and Antigravity at their own percentages.
      '@/hooks/use-harness-rate-limits': `
        const q=new URLSearchParams(location.search);const used=q.get('warn')==='1'?84:12;const now=new Date().toISOString();
        const week=(id,used)=>({id,durationMs:604800000,owner:{kind:'account'},applicability:{kind:'all_models'},observedAt:now,usedPercent:used,resetAt:new Date(Date.now()+86400000).toISOString()});
        const other=(harness,name)=>q.get(harness)?[{harness,name,observedAt:now,buckets:[week('secondary',Number(q.get(harness)))]}]:[];
        const data={harnesses:[{harness:'claude',name:'Claude Code',observedAt:now,buckets:[week('seven_day',used)]},...other('codex','Codex'),...other('antigravity','Antigravity')]};
        export const useHarnessRateLimits=()=>({data,isPending:false,isError:false,updating:false});`,
      '@/components/settings/usage-warnings-setting': 'export const UsageWarningsSetting=()=>null;',
      '@/components/dashboard/harness-sign-in-pill': 'export const HarnessSignInPill=()=>null;',
      '@/components/settings/settings-destination': 'export const useSettingsLink=()=>()=>{};',
    };
    const filter = new RegExp(`^(?:${Object.keys(stubs).map(key => key.replace(/[/@-]/g, '\\$&')).join('|')})$`);
    build.onResolve({ filter }, args => ({ path: args.path, namespace: 'phone-row-state' }));
    build.onLoad({ filter: /.*/, namespace: 'phone-row-state' }, args => ({ loader: 'js', contents: stubs[args.path] }));
    build.onResolve({ filter: /^\.\/scratchpad-pad$/ }, () => ({ path: 'pad-content', namespace: 'phone-pad-content' }));
    build.onLoad({ filter: /.*/, namespace: 'phone-pad-content' }, () => ({ loader: 'js', contents: 'export const ScratchpadPad=()=>null;' }));
  } }], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

async function open(params: Record<string, string>, width = 390, theme = 'light'): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
  testTimeouts(page, 3000);
  page.on('pageerror', error => { throw error; });
  await page.goto(`${fixture.url}/?${new URLSearchParams({ theme, ...params })}`);
  await page.getByRole('button', { name: /^Search/ }).waitFor();
  return page;
}

/** Each control in the bar, left to right, by its accessible name. */
async function row(page: Page) {
  return page.locator('header button').evaluateAll(els => els.map(el => {
    const box = el.getBoundingClientRect();
    return { name: el.getAttribute('aria-label') ?? '', x: box.x, width: box.width, height: box.height, right: box.right };
  }));
}

const STATES: { title: string; params: Record<string, string>; names: RegExp[] }[] = [
  { title: 'without teams', params: {}, names: [/^Search tasks/, /^Usage$/, /^Scratchpad$/] },
  { title: 'with a team', params: { teams: '1' }, names: [/^Space: My Ri/, /^Search tasks/, /^Usage$/, /^Scratchpad$/] },
  { title: 'past a usage threshold', params: { teams: '1', warn: '1' }, names: [/^Space: My Ri/, /^Search tasks/, /^Usage\. Claude Code/, /^Scratchpad$/] },
  { title: "in a team's space", params: { teams: '1', here: 'team-1' }, names: [/^Space: Acme/, /^Search tasks/, /^Settings$/] },
];

for (const theme of ['light', 'dark']) for (const width of [360, 390]) for (const state of STATES) {
  it(`keeps every control at touch height inside the screen ${state.title} (${width}px, ${theme})`, async () => {
    const page = await open(state.params, width, theme);
    try {
      if (state.params.teams) await page.getByRole('button', { name: /^Space: / }).waitFor();
      const controls = await row(page);
      expect(controls).toHaveLength(state.names.length);
      controls.forEach((control, i) => expect(control.name).toMatch(state.names[i]!));
      for (const control of controls) expect(control.height, control.name).toBe(40);
      const [first] = controls;
      const search = controls.find(c => c.name.startsWith('Search'))!;
      // The space is its mark alone, round like the buttons beside it.
      if (first!.name.startsWith('Space')) expect(first!.width).toBe(40);
      // Search keeps the room: usage stays one button, past a threshold too.
      expect(search.width).toBeGreaterThan(width / 3);
      expect(controls.at(-1)!.right).toBeLessThanOrEqual(width - 12);
      const usage = controls.find(c => c.name.startsWith('Usage'));
      if (usage) expect(usage.width).toBe(40);
      // The fill matches the field's, as the scratchpad's does. A team's mark
      // (its initial on the theme's solid here) is its own fill.
      const fills = await page.locator('header button').evaluateAll(els => els.map(el => ({ name: el.getAttribute('aria-label') ?? '', fill: getComputedStyle(el).backgroundColor })));
      const [space, ...rest] = fills;
      expect(new Set((state.params.here ? rest : fills).map(f => f.fill)).size).toBe(1);
      if (state.params.here) expect(space!.fill).not.toBe(rest[0]!.fill);
      await page.screenshot({ path: path.join(shots, `bar-${state.title.replace(/\W+/g, '-')}-${width}-${theme}.png`), clip: { x: 0, y: 0, width, height: 64 } });
    } finally { await page.close(); }
  });
}

/**
 * The space button's fill, and anything inside it drawn on a fill of its own.
 * The fill eases between colors (a personal pick can land after the team's),
 * so assertions on it poll until it settles.
 */
async function spaceButton(page: Page) {
  // By its name in the markup: an open menu hides the rest of the page from roles.
  return page.locator('header button[aria-label^="Space: "]').evaluate(el => ({
    color: el.getAttribute('data-space-color'),
    fill: getComputedStyle(el).backgroundColor,
    radius: getComputedStyle(el).borderRadius,
    glyph: el.textContent,
    tiles: [...el.querySelectorAll('*')].filter(child => getComputedStyle(child).backgroundColor !== 'rgba(0, 0, 0, 0)').length,
  }));
}

async function markColor(page: Page, scope = page.locator('header')) {
  const mark = scope.locator('[data-space-color]').first();
  await mark.waitFor();
  return { attr: await mark.getAttribute('data-space-color'), fill: await mark.evaluate(el => getComputedStyle(el).backgroundColor) };
}

it("draws the team's color on its mark, and this person's own pick over it", async () => {
  // The team's space reads its own color live, before My Ri's last copy.
  let page = await open({ teams: '1', here: 'team-1', own: '#2fb67c', theirs: '#e8664f' });
  try {
    await expect.poll(() => markColor(page)).toEqual({ attr: '#2fb67c', fill: 'rgb(47, 182, 124)' });
    // The button is the mark: the color fills it, with no tile drawn inside.
    await expect.poll(() => spaceButton(page)).toMatchObject({ color: '#2fb67c', fill: 'rgb(47, 182, 124)', glyph: 'A', tiles: 0 });
  } finally { await page.close(); }
  page = await open({ teams: '1', here: 'team-1', own: '#2fb67c', theirs: '#e8664f', override: '#4F7CF0' });
  try {
    await expect.poll(() => markColor(page)).toEqual({ attr: '#4f7cf0', fill: 'rgb(79, 124, 240)' });
  } finally { await page.close(); }
  // An older team says nothing of its color: My Ri's copy stands in.
  page = await open({ teams: '1', here: 'team-1', theirs: '#e8664f' });
  try {
    await expect.poll(async () => (await markColor(page)).attr).toBe('#e8664f');
  } finally { await page.close(); }
  // A team that picked none keeps the plain mark.
  page = await open({ teams: '1', here: 'team-1', own: '' });
  try {
    await page.getByRole('button', { name: /^Space: Acme/ }).waitFor();
    expect(await page.locator('header [data-space-color]').count()).toBe(0);
    await expect.poll(() => spaceButton(page)).toMatchObject({ glyph: 'A', tiles: 0 });
  } finally { await page.close(); }
  // Rounded-square controls make a rounded-square mark.
  page = await open({ teams: '1', here: 'team-1', own: '#2fb67c', shape: 'rect' });
  try {
    await expect.poll(() => spaceButton(page)).toMatchObject({ fill: 'rgb(47, 182, 124)', radius: '8px', tiles: 0 });
    await page.screenshot({ path: path.join(shots, 'bar-team-rect-390.png'), clip: { x: 0, y: 0, width: 390, height: 64 } });
  } finally { await page.close(); }
});

it("shows My Ri's color on its mark and in the menu beside each team's", async () => {
  const page = await open({ teams: '1', own: '#8b6cf0', theirs: '#e8664f', override: '#f2a93b' });
  try {
    await expect.poll(async () => (await markColor(page)).attr).toBe('#8b6cf0');
    await expect.poll(() => spaceButton(page)).toMatchObject({ fill: 'rgb(139, 108, 240)', tiles: 0 });
    await page.screenshot({ path: path.join(shots, 'bar-my-ri-color-390.png'), clip: { x: 0, y: 0, width: 390, height: 64 } });
    await page.getByRole('button', { name: /^Space: My Ri/ }).tap();
    const menu = page.getByRole('menu');
    await menu.waitFor();
    const rows = await menu.getByRole('menuitem').evaluateAll(els => els.map(el => {
      const words = el.cloneNode(true) as HTMLElement;
      words.querySelectorAll('[aria-hidden]').forEach(hidden => hidden.remove());
      return { text: words.textContent, color: el.querySelector('[data-space-color]')?.getAttribute('data-space-color') ?? null };
    }));
    expect(rows.slice(0, 2)).toEqual([{ text: 'My Ri', color: '#8b6cf0' }, { text: 'Acme', color: '#f2a93b' }]);
    expect(rows.map(r => r.text?.trim())).toEqual(['My Ri', 'Acme', 'Colors', 'Join a team', 'Create a team']);
    const box = (await menu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    // While open, the button keeps its color a shade deeper.
    const open = await spaceButton(page);
    expect(open.fill).not.toBe('rgb(139, 108, 240)');
    expect(open.fill).not.toBe('rgba(0, 0, 0, 0)');
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shots, 'menu-390-light.png') });
  } finally { await page.close(); }
});

it('opens the usage card from the phone bar inside the screen', async () => {
  for (const width of [360, 390]) {
    const page = await open({ teams: '1', warn: '1' }, width);
    try {
      const usage = page.getByRole('button', { name: /^Usage\. Claude Code/ });
      // Past 80%, Claude's icon in a ring filled to 84, in the warning's color. The percentages are in the card.
      expect(await rings(page)).toEqual({ width: 40, text: '', arcs: [{ harness: 'claude', used: '84', ink: 'var(--warning-ink)' }], icons: [{ harness: 'claude', size: 16, distance: 0, angle: null }], clear: true });
      await usage.tap();
      const card = page.getByRole('dialog', { name: 'Subscription usage' });
      await card.waitFor();
      await expect(card.textContent()).resolves.toContain('Claude Code');
      const box = (await card.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(shots, `usage-card-${width}.png`) });
      // A second tap closes it.
      await usage.tap();
      await card.waitFor({ state: 'hidden' });
    } finally { await page.close(); }
  }
});

/**
 * The usage button's ring, arc by arc in order: whose plan, how full, and the
 * theme color it is drawn in. Then each icon: its size, how far from the
 * middle and at what angle (clockwise from the top), and whether every icon
 * clears the ring and the others.
 */
async function rings(page: Page) {
  return page.getByRole('button', { name: /^Usage/ }).evaluate(el => {
    const tone = (color: string) => {
      const probe = document.createElement('i');
      document.body.append(probe);
      const resolved = ['var(--warning-ink)', 'var(--danger)'].find(token => { probe.style.color = token; return getComputedStyle(probe).color === color; });
      probe.remove();
      return resolved ?? 'plain';
    };
    const button = el.getBoundingClientRect();
    const middle = { x: button.x + button.width / 2, y: button.y + button.height / 2 };
    const icons = [...el.querySelectorAll('[data-usage-icon]')].map(icon => {
      const box = icon.querySelector('svg')!.getBoundingClientRect();
      const dx = box.x + box.width / 2 - middle.x, dy = box.y + box.height / 2 - middle.y;
      const distance = Math.round(Math.hypot(dx, dy));
      // A centered icon has no direction.
      const angle = distance ? (Math.round(Math.atan2(dx, -dy) * 180 / Math.PI) + 360) % 360 : null;
      return { harness: icon.getAttribute('data-usage-icon'), size: box.width, distance, angle, dx, dy };
    });
    // Inside the ring's inner edge (radius 17), and never on top of each other.
    const clear = icons.every(a => a.distance + a.size * 0.71 <= 17.5 && icons.every(b => a === b || Math.hypot(a.dx - b.dx, a.dy - b.dy) >= a.size));
    return {
      width: button.width,
      text: el.textContent,
      arcs: [...el.querySelectorAll('[data-usage-harness]')].map(arc => {
        const fill = arc.querySelector('[data-usage-ring]')!;
        return { harness: arc.getAttribute('data-usage-harness'), used: fill.getAttribute('data-usage-ring'), ink: tone(getComputedStyle(fill).stroke) };
      }),
      icons: icons.map(({ harness, size, distance, angle }) => ({ harness, size, distance, angle })),
      clear,
    };
  });
}

it('shares one ring among the plans past a threshold, each with its own arc and icon', async () => {
  const claudeAlone = { width: 40, text: '', arcs: [{ harness: 'claude', used: '84', ink: 'var(--warning-ink)' }], icons: [{ harness: 'claude', size: 16, distance: 0, angle: null }], clear: true };
  for (const theme of ['light', 'dark']) {
    // Both running out: Codex at 93 takes the right half in red, Claude at 84 the left in amber, in one button.
    let page = await open({ teams: '1', warn: '1', codex: '93' }, 360, theme);
    try {
      expect(await rings(page)).toEqual({
        width: 40, text: '',
        arcs: [{ harness: 'codex', used: '93', ink: 'var(--danger)' }, { harness: 'claude', used: '84', ink: 'var(--warning-ink)' }],
        icons: [{ harness: 'codex', size: 13, distance: 7, angle: 90 }, { harness: 'claude', size: 13, distance: 7, angle: 270 }],
        clear: true,
      });
      const name = await page.getByRole('button', { name: /^Usage/ }).getAttribute('aria-label');
      expect(name).toMatch(/Claude Code.*84 percent.*Codex.*93 percent/);
      await page.screenshot({ path: path.join(shots, `usage-ring-two-plans-${theme}.png`), clip: { x: 0, y: 0, width: 360, height: 64 } });
    } finally { await page.close(); }
    // Codex below every threshold stays out of it.
    page = await open({ teams: '1', warn: '1', codex: '20' }, 360, theme);
    try {
      expect(await rings(page)).toEqual(claudeAlone);
      await page.screenshot({ path: path.join(shots, `usage-ring-claude-${theme}.png`), clip: { x: 0, y: 0, width: 360, height: 64 } });
    } finally { await page.close(); }
  }
  // Three plans: thirds, closest to running out first, and still one button.
  let page = await open({ teams: '1', warn: '1', codex: '93', antigravity: '61' }, 360);
  try {
    const three = await rings(page);
    expect(three.width).toBe(40);
    expect(three.arcs).toEqual([{ harness: 'codex', used: '93', ink: 'var(--danger)' }, { harness: 'claude', used: '84', ink: 'var(--warning-ink)' }, { harness: 'antigravity', used: '61', ink: 'plain' }]);
    expect(three.icons).toEqual([{ harness: 'codex', size: 11, distance: 8, angle: 60 }, { harness: 'claude', size: 11, distance: 8, angle: 180 }, { harness: 'antigravity', size: 11, distance: 8, angle: 300 }]);
    expect(three.clear).toBe(true);
    const controls = await row(page);
    expect(controls.find(c => c.name.startsWith('Search'))!.width).toBeGreaterThan(360 / 3);
    await page.getByRole('button', { name: /^Usage/ }).tap();
    const box = (await page.getByRole('dialog', { name: 'Subscription usage' }).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(360);
    await page.screenshot({ path: path.join(shots, 'usage-ring-three-plans.png'), clip: { x: 0, y: 0, width: 360, height: 64 } });
  } finally { await page.close(); }
  // Below every threshold, the gauge alone.
  page = await open({ teams: '1', codex: '20' });
  try {
    expect(await rings(page)).toEqual({ width: 40, text: '', arcs: [], icons: [], clear: true });
    expect(await page.getByRole('button', { name: /^Usage/ }).locator('svg.lucide').count()).toBe(1);
  } finally { await page.close(); }
  // Rounded-square controls get a rounded-square ring on the button's edge.
  page = await open({ teams: '1', warn: '1', codex: '93', shape: 'rect' });
  try {
    expect(await page.locator('[data-usage-ring]').first().evaluate(el => getComputedStyle(el).getPropertyValue('rx'))).toBe('6.5px');
    await page.screenshot({ path: path.join(shots, 'usage-ring-rect.png'), clip: { x: 0, y: 0, width: 390, height: 64 } });
  } finally { await page.close(); }
});

it('keeps keyboard focus visible on every control', async () => {
  const page = await open({ teams: '1' });
  try {
    for (const name of [/^Space: My Ri/, /^Search tasks/, /^Usage$/, /^Scratchpad$/]) {
      const control = page.getByRole('button', { name });
      await page.keyboard.press('Tab');
      await control.focus();
      expect(await control.evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px');
    }
  } finally { await page.close(); }
});
