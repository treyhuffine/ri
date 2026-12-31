import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

// The Deck badge end to end (docs/deck-layout.md, "Deadlines badge"): the
// count on the top bar's Deck button and the phone's Deck tab, and handling
// deadlines from the deck's list (hide the badge, move a date, snooze).

let fixture: Awaited<ReturnType<typeof browserFixture>>;
const shots = process.env.RI_ARTIFACT_SCREENSHOTS ?? path.join(os.tmpdir(), 'ri-deadline-badge');

beforeAll(async () => {
  await fs.mkdir(shots, { recursive: true });
  fixture = await browserFixture(`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {TipProvider} from '@/components/ui/tip';
    import {TopHud} from '@/components/dashboard/top-hud';
    import {ScratchpadColumn} from '@/components/scratchpad/scratchpad-host';
    import {MobileLayout} from '@/components/mobile/mobile-layout';
    import {MobileTabBar} from '@/components/mobile/mobile-tab-bar';
    import {DeadlineBand} from '@/components/deck/deadline-band';
    const q=new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark',q.get('theme')==='dark');
    window.picked=[];window.updates=[];window.nav=[];
    const view=q.get('view');
    createRoot(document.getElementById('root')).render(<TipProvider>{view==='phone'
      ?<div className="flex h-dvh flex-col"><MobileLayout/><MobileTabBar/></div>
      :view==='phone-deck'?<div className="flex h-dvh flex-col"><div className="flex-1"><DeadlineBand/></div><MobileTabBar/></div>
      :view==='beside'?<div className="flex h-dvh flex-col"><TopHud/><div className="flex min-h-0 flex-1 justify-end"><ScratchpadColumn deck={<DeadlineBand/>}/></div></div>
      :<div className="flex h-dvh flex-col"><TopHud/><div className="flex min-h-0 flex-1"><div className="flex-1"/><div data-testid="deck" className="w-[340px] border-l border-border">{view==='team'?null:<DeadlineBand/>}</div></div></div>}</TipProvider>);
  `, [{ name: 'deadline-badge', setup(build) {
    const stubs: Record<string, string> = {
      '@/hooks/use-tasks': `
        import {useSyncExternalStore} from 'react';
        import {applyDeadlinePatch} from '@/lib/deck/deadline-badge';
        const day=n=>{const d=new Date();d.setDate(d.getDate()+n);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');};
        const row=(id,daysUntil,extra={})=>({id,title:id,daysUntil,overdue:daysUntil<0,dueToday:daysUntil===0,hardDeadline:day(daysUntil),status:'todo',areaId:null,parentId:null,blocked:false,blockedOn:null,resurfaceAfter:null,...extra});
        let data=[row('Pay the invoice',-3,{blocked:true,blockedOn:'blocker'}),row('Send the contract',-1,{status:'in_progress'}),row('File the return',0),row('Prepare next week',2)];
        const listeners=new Set();const emit=()=>listeners.forEach(fn=>fn());
        window.deadlineReads=0;window.day=day;
        window.setDeadlines=rows=>{data=rows;emit();};
        window.addDeadline=(id,daysUntil)=>{data=[...data,row(id,daysUntil)];emit();};
        export const useDeadlines=(_,opts={})=>{const on=opts.enabled!==false;if(on)window.deadlineReads++;const rows=useSyncExternalStore(fn=>{listeners.add(fn);return()=>listeners.delete(fn)},()=>data);return {data:on?rows:undefined};};
        export const useUpdateDeadlineTask=()=>async(task,patch)=>{window.updates.push({id:task.id,...patch});data=applyDeadlinePatch(data,task.id,patch);emit();};
      `,
      '@/contexts/dashboard-context': `export const useDashboard=()=>({activeView:{kind:'execution',id:'chat'},mobileTab:location.search.includes('phone-deck')?'deck':'agents',activeSessionId:'chat',goHome:()=>window.nav.push('home'),showPanelTab:tab=>window.nav.push(tab),openExecution:()=>{},openTask:id=>window.picked.push(id),setMobileTab:()=>{},setActiveView:()=>{},setMobileCreateOpen:()=>{}});`,
      '@/components/home/home-context': `const team=()=>new URLSearchParams(location.search).get('view')==='team';export const useOptionalHomeContext=()=>({home:{kind:team()?'team':'personal'},capabilities:{privatePlanning:!team()},viewer:{}});export const useHomeStorageScope=()=>null;`,
      '@/components/team/team-context': `export const useOptionalTeam=()=>null;export const useTeamNav=()=>({show:()=>{}});`,
      '@/hooks/use-agents-tab-work': `export const useAgentsTabWork=()=>({counts:{blocked:0,working:0,unread:0}});`,
      './space-selector': `export const useConnectedTeams=()=>({data:[]});`,
      '@/hooks/use-activity-buckets': `export const useActivityBuckets=()=>({});`,
      '@/components/dashboard/home-tabs': `export const HomeTabScreen=()=>null;`,
      '@/hooks/use-latest-execution': `export const useLatestExecutionId=()=>null;`,
      './rail-status-pills': `export const RailStatusPills=()=>null;`,
      './rate-limits-pill': `export const RateLimitsPill=()=>null;`,
      './harness-sign-in-pill': `export const HarnessSignInPill=()=>null;`,
      './budget-warning-pill': `export const BudgetWarningPill=()=>null;`,
      './create-menu': `import React from 'react';export const CreateMenu=()=> <button>Create</button>;`,
      '@/components/calendar/work/work-hud-pill': `export const WorkHudPill=()=>null;`,
      '@/components/calendar/hud-day-button': `export const HudDayButton=()=>null;`,
      '@/components/desktop/desktop-nav-buttons': `export const DesktopNavButtons=()=>null;`,
      './scratchpad-pad': `export const ScratchpadPad=()=>null;`,
      '@/components/dashboard/content-panel': `export const ContentPanel=()=>null;`,
      '@/components/executions/execution-view': `import React from 'react';export const ExecutionView=()=> <div>Active chat</div>;`,
      '@/components/agents/agent-view': `export const AgentView=()=>null;`,
      '@/components/apps/apps-shell': `export const AppsShell=()=>null;`,
      '@/components/skills/skill-view': `export const SkillView=()=>null;`,
      '@/components/documents/documents-page': `export const PhoneDocument=()=>null;`,
      './mobile-agents-view': `export const MobileAgentsView=()=>null;`,
      './mobile-more-view': `export const MobileMoreView=()=>null;`,
      './mobile-tab-bar': `export const MobileTabBar=()=>null;`,
      './mobile-top-bar': `import React from 'react';export const MobileTopBar=()=> <header>Phone search</header>;`,
      './mobile-create-sheet': `export const MobileCreateSheet=()=>null;`,
      '@/components/workspaces/chat-search-store': `export const openChatSearch=()=>{};`,
    };
    for (const [name, contents] of Object.entries(stubs)) {
      const filter = new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
      build.onResolve({ filter }, (args) => name === './mobile-tab-bar' && !args.importer.includes('mobile-layout') ? undefined : ({ path: name, namespace: 'deadline-badge' }));
      build.onLoad({ filter, namespace: 'deadline-badge' }, () => ({ contents, loader: 'tsx', resolveDir: process.cwd() }));
    }
  } }], { css: true });
}, 90_000);

afterAll(async () => { await fixture?.close(); });

async function open(view: string, theme = 'light', width = 1280): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width, height: 760 } });
  testTimeouts(page, 5_000);
  await page.goto(`${fixture.url}/?view=${view}&theme=${theme}`);
  return page;
}

const hideControl = (page: Page) => page.getByRole('button', { name: 'Hide Deck badge', exact: true });
const hiddenControl = (page: Page) => page.getByRole('button', { name: /^Until .*The Deck badge is hidden/ });
const picker = (page: Page) => page.getByRole('dialog', { name: 'Deck badge' });
const deckButton = (page: Page) => page.locator('[data-slot="top-hud"]').getByRole('button', { name: /^Deck/ });
const badgeButton = (page: Page) => page.locator('[data-slot="top-hud"]').getByRole('button', { name: /^Hide Deck badge,/ });
const ink = (page: Page, selector: string) => page.locator(selector).evaluate((el) => getComputedStyle(el).backgroundColor);
async function probe(page: Page, token: string) {
  return page.evaluate((value) => {
    const el = document.createElement('div');
    el.style.background = value;
    document.body.append(el);
    const color = getComputedStyle(el).backgroundColor;
    el.remove();
    return color;
  }, token);
}

it.each(['light', 'dark'])('puts the count on the Deck button, last in its group, with no deadlines chip (%s)', async (theme) => {
  const page = await open('hud', theme);
  try {
    const deck = deckButton(page);
    await deck.waitFor();
    expect(await deck.getAttribute('aria-label')).toBe('Deck, 2 overdue, 1 due today');
    const badge = badgeButton(page).locator('[data-slot="deadline-count"]');
    expect(await badge.innerText()).toBe('3');
    expect(await ink(page, '[data-slot="deadline-count"]')).toBe(await probe(page, 'var(--danger)'));
    expect(await page.getByRole('button', { name: /^Deadlines:/ }).count()).toBe(0);
    // A separate target for the count, within the original 40px toolbar space.
    const order = await page.locator('.ri-button-group button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
    expect(order.slice(-3)).toEqual(['Scratchpad', 'Deck, 2 overdue, 1 due today', 'Hide Deck badge, 2 overdue, 1 due today']);
    const button = (await deck.boundingBox())!;
    const icon = (await deck.locator('svg').boundingBox())!;
    const count = (await badge.boundingBox())!;
    const target = (await badgeButton(page).boundingBox())!;
    const create = (await page.getByRole('button', { name: 'Create', exact: true }).boundingBox())!;
    expect(target.x).toBeGreaterThanOrEqual(button.x + button.width);
    expect(target.x + target.width).toBeLessThanOrEqual(create.x);
    expect(target.width).toBeGreaterThanOrEqual(24);
    expect((await deck.locator('..').boundingBox())!.width).toBe(40);
    expect(count.x).toBeGreaterThanOrEqual(icon.x + icon.width - 1);
    const group = (await page.locator('.ri-button-group').boundingBox())!;
    await page.screenshot({ path: path.join(shots, `deck-badge-${theme}.png`), animations: 'disabled', clip: { x: group.x - 260, y: 0, width: group.width + 380, height: 44 } });
  } finally { await page.close(); }
});

it.each(['light', 'dark'])('reveals a hide action on the count without moving or opening Deck (%s)', async (theme) => {
  const page = await open('beside', theme);
  try {
    await page.clock.setFixedTime(new Date(2026, 11, 16, 13, 30));
    const deck = deckButton(page);
    const trigger = badgeButton(page);
    const count = trigger.locator('[data-slot="deadline-count"]');
    const number = count.locator('span');
    const eye = count.locator('svg');
    await number.waitFor();
    expect(await eye.isVisible()).toBe(false);
    const original = await count.boundingBox();
    await count.hover();
    await eye.waitFor();
    expect(await number.isVisible()).toBe(false);
    expect(await count.boundingBox()).toEqual(original);
    await page.getByRole('tooltip').filter({ hasText: 'Hide Deck badge' }).waitFor();
    await page.screenshot({ path: path.join(shots, `hide-hover-${theme}.png`), animations: 'disabled', clip: { x: 965, y: 0, width: 315, height: 120 } });
    await count.click();
    const panel = picker(page);
    await panel.getByText('On the Deck button in the top bar').waitFor();
    const hud = (await page.locator('[data-slot="top-hud"]').boundingBox())!;
    expect((await panel.boundingBox())!.y).toBeGreaterThanOrEqual(hud.y + hud.height);
    expect(await panel.locator('[data-slot="deadline-count"]').innerText()).toBe('3');
    expect(await deck.getAttribute('aria-pressed')).toBe('false');
    expect(await page.evaluate(() => localStorage.getItem('ri.deck.deadlineBadgeHide'))).toBeNull();
    await page.screenshot({ path: path.join(shots, `hide-from-top-${theme}.png`), animations: 'disabled', clip: { x: 840, y: 0, width: 440, height: 340 } });
    await panel.getByRole('button', { name: '1 hour' }).click();
    await panel.waitFor({ state: 'hidden' });
    expect(await trigger.count()).toBe(0);
    expect(await deck.getAttribute('aria-pressed')).toBe('false');
    expect(await deck.evaluate(el => el === document.activeElement)).toBe(true);
    expect(await page.evaluate('window.updates')).toEqual([]);
    await deck.click();
    await hiddenControl(page).click();
    await panel.getByRole('button', { name: 'Show now' }).click();
    await trigger.waitFor();
    expect(await deck.getAttribute('aria-pressed')).toBe('true');
  } finally { await page.close(); }
});

it('lets the keyboard reach the count and cancel the picker with the deck still open', async () => {
  const page = await open('beside');
  try {
    const deck = deckButton(page);
    const trigger = badgeButton(page);
    await deck.click();
    await hideControl(page).waitFor();
    await deck.press('Tab');
    await trigger.locator('svg').waitFor();
    expect(await trigger.evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    await picker(page).waitFor();
    await page.keyboard.press('Escape');
    await picker(page).waitFor({ state: 'hidden' });
    await expect.poll(() => trigger.evaluate(el => el === document.activeElement)).toBe(true);
    expect(await deck.getAttribute('aria-pressed')).toBe('true');
    expect(await page.evaluate(() => localStorage.getItem('ri.deck.deadlineBadgeHide'))).toBeNull();
    await deck.focus();
    await trigger.locator('[data-slot="deadline-count"] span').waitFor();
  } finally { await page.close(); }
});

it('turns amber when only due-today tasks count, and goes away with nothing due', async () => {
  const page = await open('hud');
  try {
    await deckButton(page).waitFor();
    await page.evaluate('window.setDeadlines([])');
    await page.evaluate(`window.addDeadline('Today only',0)`);
    await page.locator('[data-slot="deadline-count"]').waitFor();
    expect(await ink(page, '[data-slot="deadline-count"]')).toBe(await probe(page, 'var(--warning-ink)'));
    expect(await deckButton(page).getAttribute('aria-label')).toBe('Deck, 1 due today');
    await page.evaluate('window.setDeadlines([])');
    await page.getByRole('button', { name: 'Deck', exact: true }).waitFor();
    expect(await page.locator('[data-slot="deadline-count"]').count()).toBe(0);
    expect(await badgeButton(page).count()).toBe(0);
  } finally { await page.close(); }
});

it('keeps both totals and the badge action readable with wider text in the narrow column', async () => {
  const page = await open('hud');
  try {
    const summary = page.locator('[data-slot="deadline-head"] > span');
    await summary.waitFor();
    // Force the wide-font case even on systems where the whole row fits.
    await page.addStyleTag({ content: '[data-slot="deadline-head"] > span { letter-spacing: 2px }' });
    expect(await summary.innerText()).toBe('2 late · 1 today');
    expect(await summary.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const title = (await page.getByRole('heading', { name: 'Deadlines' }).boundingBox())!;
    const totals = (await summary.boundingBox())!;
    const control = (await hideControl(page).boundingBox())!;
    expect(totals.y).toBeGreaterThanOrEqual(title.y + title.height);
    expect(totals.x + totals.width).toBeLessThanOrEqual(control.x);
    await page.screenshot({ path: path.join(shots, 'wide-text.png'), animations: 'disabled', clip: { x: 916, y: 0, width: 364, height: 156 } });
  } finally { await page.close(); }
});

it('hides the badge on this device until a time, and brings it back when another task comes due', async () => {
  const page = await open('beside');
  try {
    await page.clock.setFixedTime(new Date(2026, 11, 16, 13, 30));
    await deckButton(page).hover();
    await page.getByRole('tooltip').filter({ hasText: 'Select the number to hide it' }).waitFor();
    await page.screenshot({ path: path.join(shots, 'deck-badge-hint.png'), animations: 'disabled', clip: { x: 840, y: 0, width: 440, height: 140 } });
    await deckButton(page).click();
    const summary = page.locator('[data-slot="deadline-head"] > span');
    await summary.waitFor();
    expect(await summary.innerText()).toBe('2 late · 1 today');
    expect(await summary.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await hideControl(page).click();
    const panel = picker(page);
    await panel.getByText('On the Deck button in the top bar').waitFor();
    expect(await panel.locator('[data-slot="deadline-count"]').innerText()).toBe('3');
    const box = (await panel.boundingBox())!;
    await page.screenshot({ path: path.join(shots, 'hide-picker.png'), animations: 'disabled', clip: { x: 880, y: 0, width: 400, height: box.y + box.height + 24 } });
    await panel.getByRole('button', { name: '1 hour' }).click();
    await panel.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Deck', exact: true }).waitFor();
    expect(await page.locator('[data-slot="deadline-count"]').count()).toBe(0);
    const hidden = hiddenControl(page);
    await hidden.waitFor();
    expect(await hidden.innerText()).toMatch(/^Until /);
    const stored = JSON.parse((await page.evaluate(`localStorage.getItem('ri.deck.deadlineBadgeHide')`)) as string);
    expect(stored.taskIds.sort()).toEqual(['File the return', 'Pay the invoice', 'Send the contract']);
    expect(stored.until).toBe(new Date(2026, 11, 16, 14, 30).toISOString());
    expect(await page.evaluate('window.updates')).toEqual([]);
    // The hidden state fits the narrow column beside the page.
    const column = (await page.getByRole('complementary', { name: 'Deck beside' }).boundingBox())!;
    const control = (await hidden.boundingBox())!;
    expect(control.x + control.width).toBeLessThanOrEqual(column.x + column.width - 16);
    await page.screenshot({ path: path.join(shots, 'badge-hidden.png'), animations: 'disabled', clip: { x: 880, y: 0, width: 400, height: 400 } });

    // A task that wasn't counted when it was hidden brings the badge back at once.
    await page.evaluate(`window.addDeadline('New today',0)`);
    await page.getByRole('button', { name: 'Deck, 2 overdue, 2 due today' }).waitFor();
    await hideControl(page).waitFor();

    // A typed time works too, and Show now undoes it.
    await hideControl(page).click();
    await panel.getByRole('button', { name: 'Type a time' }).click();
    const field = panel.getByRole('textbox', { name: 'Hide until' });
    await field.fill('soonish');
    await panel.getByText('Enter a future time').waitFor();
    await field.fill('tomorrow 9am');
    await panel.getByText('Until tomorrow at 9:00 AM').waitFor();
    await field.press('Enter');
    await page.getByRole('button', { name: 'Deck', exact: true }).waitFor();
    await hiddenControl(page).click();
    await page.getByRole('button', { name: 'Show now' }).click();
    await page.getByRole('button', { name: 'Deck, 2 overdue, 2 due today' }).waitFor();
    expect(await page.evaluate(`localStorage.getItem('ri.deck.deadlineBadgeHide')`)).toBeNull();
  } finally { await page.close(); }
});

it('previews and saves a custom duration from confirmation, and can change it while hidden', async () => {
  const page = await open('hud', 'dark');
  try {
    const now = new Date(2026, 11, 16, 13, 30);
    await page.clock.setFixedTime(now);
    await hideControl(page).click();
    const panel = picker(page);
    const amount = panel.getByRole('spinbutton', { name: 'Duration' });
    const unit = panel.getByRole('combobox', { name: 'Duration unit' });
    const apply = panel.getByRole('button', { name: 'Hide', exact: true });
    const savedUntil = () => page.evaluate(() => JSON.parse(localStorage.getItem('ri.deck.deadlineBadgeHide')!).until);
    for (const invalid of ['', '0', '-2', '1.5', '99999999999999']) {
      await amount.fill(invalid);
      expect(await apply.isDisabled()).toBe(true);
    }
    await amount.fill('45');
    await unit.selectOption('minutes');
    await panel.getByText('Until 2:15 PM today').waitFor();
    await page.screenshot({ path: path.join(shots, 'custom-duration.png'), animations: 'disabled', clip: { x: 880, y: 0, width: 400, height: 365 } });
    await page.clock.setFixedTime(new Date(2026, 11, 16, 13, 35));
    await amount.press('Enter');
    await panel.waitFor({ state: 'hidden' });
    await hiddenControl(page).waitFor();
    expect(await savedUntil()).toBe(new Date(2026, 11, 16, 14, 20).toISOString());
    await hiddenControl(page).click();
    await panel.getByText('Until 2:20 PM today').waitFor();
    await unit.selectOption('days');
    await amount.fill('2');
    await panel.getByText('Until Fri, Dec 18 at 1:35 PM').waitFor();
    await panel.getByRole('button', { name: 'Set', exact: true }).click();
    await panel.waitFor({ state: 'hidden' });
    expect(await savedUntil()).toBe(new Date(2026, 11, 18, 13, 35).toISOString());
    await hiddenControl(page).click();
    await panel.getByText('Until Fri, Dec 18 at 1:35 PM').waitFor();
    await page.screenshot({ path: path.join(shots, 'change-duration.png'), animations: 'disabled', clip: { x: 880, y: 0, width: 400, height: 392 } });
    await panel.getByRole('button', { name: 'Until tomorrow' }).click();
    await panel.waitFor({ state: 'hidden' });
    expect(await savedUntil()).toBe(new Date(2026, 11, 17).toISOString());
    expect(await page.evaluate('window.updates')).toEqual([]);
  } finally { await page.close(); }
});

it('restores the count when a 30 minute hide expires', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 1280, height: 760 } });
  testTimeouts(page, 5_000);
  try {
    await page.clock.install({ time: new Date(2026, 11, 16, 12) });
    await page.goto(`${fixture.url}/?view=hud`);
    await hideControl(page).click();
    await picker(page).getByRole('button', { name: '30 min' }).click();
    await hiddenControl(page).waitFor();
    await page.clock.fastForward('29:00');
    expect(await deckButton(page).getAttribute('aria-label')).toBe('Deck');
    await page.clock.fastForward('01:01');
    await hideControl(page).waitFor();
    expect(await deckButton(page).getAttribute('aria-label')).toBe('Deck, 2 overdue, 1 due today');
  } finally { await page.close(); }
});

it('names the Deck tab on a phone and hides its count without hiding the tasks', async () => {
  const width = 360;
  const page = await fixture.browser.newPage({ viewport: { width, height: 780 }, isMobile: true, hasTouch: true });
  testTimeouts(page, 5_000);
  try {
    await page.clock.setFixedTime(new Date(2026, 11, 16, 13, 30));
    await page.goto(`${fixture.url}/?view=phone-deck`);
    await hideControl(page).tap();
    const panel = picker(page);
    await panel.getByText('On the Deck tab').waitFor();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
    await page.screenshot({ path: path.join(shots, 'phone-hide-picker.png'), animations: 'disabled' });
    await panel.getByRole('spinbutton').fill('3');
    await panel.getByRole('button', { name: 'Hide', exact: true }).tap();
    await page.getByRole('navigation').getByRole('button', { name: 'Deck', exact: true }).waitFor();
    expect(await hiddenControl(page).innerText()).toBe('Until 4:30 PM');
    await page.getByText('File the return').waitFor();
    expect(await page.evaluate('window.updates')).toEqual([]);
    await hiddenControl(page).tap();
    await panel.getByRole('button', { name: 'Show now' }).tap();
    await page.getByRole('button', { name: 'Deck, 2 overdue, 1 due today' }).waitFor();
  } finally { await page.close(); }
});

it('snoozes a deadline from its row: off the badge, listed last and dimmed with its day', async () => {
  const page = await open('hud');
  try {
    const row = page.getByRole('listitem').filter({ hasText: 'File the return' });
    await row.hover();
    const snooze = row.getByRole('button', { name: 'Snooze' });
    const opacity = () => snooze.evaluate((el) => getComputedStyle(el).opacity);
    await expect.poll(opacity).toBe('1');
    await page.getByRole('listitem').filter({ hasText: 'Pay the invoice' }).hover();
    await expect.poll(opacity).toBe('0');
    await row.hover();
    await snooze.click();
    const picker = page.getByRole('dialog');
    await picker.getByRole('button', { name: /^Tomorrow/ }).waitFor();
    const box = (await picker.boundingBox())!;
    await page.screenshot({ path: path.join(shots, 'snooze-picker.png'), animations: 'disabled', clip: { x: 930, y: 40, width: 350, height: box.y + box.height - 20 } });
    await picker.getByRole('button', { name: /^Tomorrow/ }).click();
    await picker.waitFor({ state: 'hidden' });
    expect(await page.evaluate('window.updates')).toEqual([{ id: 'File the return', resurfaceAfter: await page.evaluate('window.day(1)') }]);
    await page.getByRole('button', { name: 'Deck, 2 overdue' }).waitFor();
    expect(await page.locator('[data-slot="deadline-head"] > span').innerText()).toBe('2 late');
    const rows = await page.locator('[data-testid="deck"] ul').first().locator('li').allInnerTexts();
    expect(rows.at(-1)).toContain('File the return');
    expect(rows.at(-1)).toMatch(/Snoozed until \w{3}, \w{3} \d+/);
    const snoozed = page.locator('li[data-snoozed]');
    expect(await snoozed.count()).toBe(1);
    expect(await snoozed.getByRole('button', { name: /^Snoozed until .*\. Change it$/ }).evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
    await page.screenshot({ path: path.join(shots, 'deadlines-snoozed.png'), animations: 'disabled', clip: { x: 930, y: 40, width: 350, height: 330 } });
  } finally { await page.close(); }
});

it('moves a deadline from its date, and the rest of the row still opens the task', async () => {
  const page = await open('hud');
  try {
    const row = page.getByRole('listitem').filter({ hasText: 'Pay the invoice' });
    // The row's own text sits under the open-the-task layer: a click there opens it.
    await row.getByText('Blocked').click({ force: true });
    await row.getByText('Pay the invoice').click();
    expect(await page.evaluate('window.picked')).toEqual(['Pay the invoice', 'Pay the invoice']);
    await row.getByRole('button', { name: /^Deadline .*\. Move it$/ }).click();
    const picker = page.getByRole('dialog');
    await picker.getByRole('button', { name: /^Next week/ }).waitFor();
    // A late date opens on this month, ready to pick what's ahead.
    const month = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    await picker.getByText(month).waitFor();
    await picker.getByRole('button', { name: /^Next week/ }).click();
    await picker.waitFor({ state: 'hidden' });
    const [update] = (await page.evaluate('window.updates')) as { id: string; hardDeadline: string }[];
    expect(update.id).toBe('Pay the invoice');
    expect(new Date(`${update.hardDeadline}T12:00`).getDay()).toBe(1);
    await page.getByRole('button', { name: 'Deck, 1 overdue, 1 due today' }).waitFor();
    expect(await page.getByRole('button', { name: 'Upcoming (2)' }).count()).toBe(1);
    expect(await page.evaluate('window.picked')).toEqual(['Pay the invoice', 'Pay the invoice']);
  } finally { await page.close(); }
});

it('lets a tablet tap the number to hide it or Deck to open Home', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 760 }, hasTouch: true });
  testTimeouts(page, 5_000);
  try {
    await page.goto(`${fixture.url}/?view=hud`);
    const deck = deckButton(page);
    await deck.waitFor();
    expect(await deck.getAttribute('aria-pressed')).toBeNull();
    await badgeButton(page).tap();
    await picker(page).getByRole('button', { name: '30 min' }).tap();
    await picker(page).waitFor({ state: 'hidden' });
    expect(await page.evaluate('window.nav')).toEqual([]);
    await deck.tap();
    expect(await page.evaluate('window.nav')).toEqual(['home', 'deck']);
  } finally { await page.close(); }
});

it.each([360, 390])('moves the phone count onto the Deck tab, with no row above the page (%ipx)', async (width) => {
  const page = await fixture.browser.newPage({ viewport: { width, height: 780 }, isMobile: true, hasTouch: true });
  testTimeouts(page, 5_000);
  try {
    await page.goto(`${fixture.url}/?view=phone`);
    await page.getByText('Active chat', { exact: true }).waitFor();
    const tab = page.getByRole('button', { name: 'Deck, 2 overdue, 1 due today' });
    await tab.waitFor();
    expect(await tab.innerText()).toContain('3');
    expect(await page.getByRole('button', { name: /^Deadlines:/ }).count()).toBe(0);
    const bar = (await page.getByRole('navigation', { name: 'Home' }).boundingBox())!;
    await page.screenshot({ path: path.join(shots, `phone-deck-tab-${width}.png`), animations: 'disabled', clip: { x: 0, y: bar.y - 8, width, height: bar.height + 8 } });
  } finally { await page.close(); }
});

it('keeps private deadline data out of a team', async () => {
  const page = await open('team');
  try {
    await page.locator('[data-slot="top-hud"]').waitFor();
    expect(await page.locator('[data-slot="deadline-count"]').count()).toBe(0);
    expect(await page.evaluate('window.deadlineReads')).toBe(0);
  } finally { await page.close(); }
});
