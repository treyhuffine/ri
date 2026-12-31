import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
const shots = process.env.RI_ARTIFACT_SCREENSHOTS ?? path.join(os.tmpdir(), 'ri-deck-tab');

beforeAll(async () => {
  await fs.mkdir(shots, { recursive: true });
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {ContentPanel} from '@/components/dashboard/content-panel';
    import {TipProvider} from '@/components/ui/tip';
    document.documentElement.classList.toggle('dark',location.search.includes('dark'));
    createRoot(document.getElementById('root')).render(<TipProvider><div style={{width:480,height:650}}><ContentPanel panelId="a"/></div></TipProvider>);
  `, [{ name: 'pane-deadlines', setup(build) {
    const stubs: Record<string, string> = {
      '@/contexts/dashboard-context': `
        import{useSyncExternalStore}from'react';let active='chat';const listeners=new Set();
        export const useDashboard=()=>({panelATab:useSyncExternalStore(fn=>{listeners.add(fn);return()=>listeners.delete(fn)},()=>active),panelBTab:'notes',theme:'light',filesInFront:{},expandedPanel:null,setPanelTab:(_,tab)=>{active=tab;listeners.forEach(fn=>fn())},setFocusedPanel:()=>{}});`,
      '@/components/code-review/review-tool': `export const ReviewTool=()=>null;`,
      '@/components/home/home-context': `export const useHomeContext=()=>({home:{kind:location.search.includes('team')?'team':'personal'},capabilities:{},viewer:{}});export const useOptionalHomeContext=useHomeContext;export const useHomeStorageScope=()=>null;export const useHomeDocumentScope=()=>null;`,
      '@/hooks/use-tasks': `
        import{useSyncExternalStore}from'react';let data=[{daysUntil:-1},{daysUntil:0},{daysUntil:1}];const listeners=new Set();
        window.setDeadlineDays=days=>{data=days.map(daysUntil=>({daysUntil}));listeners.forEach(fn=>fn())};
        window.setDeadlineRows=rows=>{data=rows;listeners.forEach(fn=>fn())};
        export const useDeadlines=(_,opts)=>{window.deadlineEnabled=opts.enabled;const rows=useSyncExternalStore(fn=>{listeners.add(fn);return()=>listeners.delete(fn)},()=>data);return{data:opts.enabled?rows:undefined}};`,
      '@/hooks/use-stream': `export const useNeedsYourCall=()=>false;`,
      '@/hooks/use-element-width': `export const useElementWidth=()=>[()=>{},480];`,
      '@/components/chat-ui/artifacts/artifact-preview-provider': `export const useArtifactPreview=()=>null;export const useBesidePreview=()=>null;export const useBesideRegion=()=>{};`,
      '@/components/chat-ui/artifacts/artifact-beside': `export const BesideFileTab=()=>null;export const BesideFileView=()=>null;`,
      '@/components/chat/main-chat-content': `import React from'react';export const PersonalMainChatContent=()=> <p>Main chat</p>;`,
      '@/components/deck/deck-container': `import React from'react';export const DeckContainer=()=> <p>Deck tasks</p>;`,
      '@/components/tasks/task-surface': `export const TaskSurface=()=>null;`,
      '@/components/notes/note-list': `export const NoteList=()=>null;`,
      '@/components/stream/stream-list': `export const StreamList=()=>null;`,
      '@/components/team/team-coordinator-chat': `export const TeamCoordinatorChat=()=>null;`,
      '@/components/team/team-board': `export const TeamBoard=()=>null;`,
      '@/components/team/team-notes': `export const TeamNotes=()=>null;`,
      '@/components/dashboard/home-terminal': `export const HomeTerminal=()=>null;`,
      '@/lib/client/task-board': `export const openTaskBoard=()=>{};`,
      '@/components/tasks/task-view': `export const TASK_VIEW_KEY='tasks';`,
    };
    for (const [name, contents] of Object.entries(stubs)) {
      const filter = new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
      build.onResolve({ filter }, () => ({ path: name, namespace: 'pane-deadlines' }));
      build.onLoad({ filter, namespace: 'pane-deadlines' }, () => ({ contents, loader: 'tsx', resolveDir: process.cwd() }));
    }
  } }], { css: true });
}, 60_000);
afterAll(async () => { await fixture?.close(); });

it.each(['light', 'dark'])('shows the due and overdue count on an inactive desktop Deck tab (%s)', async theme => {
  const page = await fixture.browser.newPage({ viewport: { width: 480, height: 650 } });
  testTimeouts(page, 5_000);
  try {
    await page.goto(`${fixture.url}/?${theme}`);
    const deck = page.getByRole('tab', { name: 'Deck, 2 tasks due today or overdue' });
    await deck.waitFor();
    expect(await deck.innerText()).toContain('2');
    expect(await deck.getAttribute('aria-selected')).toBe('false');
    await deck.hover();
    await page.getByRole('tooltip', { name: '2 tasks due today or overdue' }).waitFor();
    await page.screenshot({ path: path.join(shots, `deck-tab-${theme}.png`), animations: 'disabled', clip: { x: 0, y: 0, width: 480, height: 80 } });
    await deck.click();
    await page.getByText('Deck tasks', { exact: true }).waitFor();
    expect(await deck.getAttribute('aria-selected')).toBe('true');
    await page.getByRole('tab', { name: 'Chat', exact: true }).click();
    expect(await deck.getAttribute('aria-selected')).toBe('false');
    expect(await deck.innerText()).toContain('2');
  } finally { await page.close(); }
});

it('updates the tab count and removes it when only future deadlines remain', async () => {
  const page = await fixture.browser.newPage();
  testTimeouts(page, 5_000);
  try {
    await page.goto(fixture.url);
    await page.getByRole('tab', { name: /^Deck, 2/ }).waitFor();
    await page.evaluate('window.setDeadlineDays([0,1])');
    await page.getByRole('tab', { name: 'Deck, 1 task due today or overdue' }).waitFor();
    await page.evaluate('window.setDeadlineDays([1,2])');
    const deck = page.getByRole('tab', { name: 'Deck', exact: true });
    await deck.waitFor();
    expect(await deck.locator('.ri-segment-count').count()).toBe(0);
    expect(await page.getByRole('tab', { name: 'Chat', exact: true }).getAttribute('aria-selected')).toBe('true');
  } finally { await page.close(); }
});

it('counts what the Deck button counts: snoozed tasks and a hide on this device leave it out', async () => {
  const page = await fixture.browser.newPage();
  testTimeouts(page, 5_000);
  try {
    await page.goto(fixture.url);
    await page.getByRole('tab', { name: /^Deck, 2/ }).waitFor();
    await page.evaluate(`window.setDeadlineRows([{id:'late',daysUntil:-1,overdue:true},{id:'snoozed',daysUntil:0,dueToday:true,resurfaceAfter:'2999-01-01'}])`);
    await page.getByRole('tab', { name: 'Deck, 1 task due today or overdue' }).waitFor();
    await page.evaluate(`localStorage.setItem('ri.deck.deadlineBadgeHide', JSON.stringify({until:new Date(Date.now()+3600000).toISOString(),taskIds:['late']}));window.dispatchEvent(new Event('ri:deadline-badge-hide-changed'))`);
    await page.getByRole('tab', { name: 'Deck', exact: true }).waitFor();
    await page.evaluate(`window.setDeadlineRows([{id:'late',daysUntil:-1,overdue:true},{id:'new',daysUntil:0,dueToday:true}])`);
    await page.getByRole('tab', { name: 'Deck, 2 tasks due today or overdue' }).waitFor();
  } finally { await page.evaluate('localStorage.clear()'); await page.close(); }
});

it('does not query deadlines or add a Deck tab in a team', async () => {
  const page = await fixture.browser.newPage();
  testTimeouts(page, 5_000);
  try {
    await page.goto(`${fixture.url}/?team`);
    await page.getByRole('tab', { name: 'Chat', exact: true }).waitFor();
    expect(await page.getByRole('tab', { name: /^Deck/ }).count()).toBe(0);
    expect(await page.evaluate('window.deadlineEnabled')).toBe(false);
  } finally { await page.close(); }
});
