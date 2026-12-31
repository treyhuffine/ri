import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

/** The deck in one window while another window changes it (docs/multi-window.md). */
let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  const nothing = (...names: string[]) => names.map((name) => `export const ${name}=()=>null;`).join('');
  const stubs: Record<string, string> = {
    '@/contexts/dashboard-context': `export const useDashboard=()=>({enterFocusMode(){},activeDeckId:null,clearActiveDeckId(){}});`,
    '@/hooks/use-areas': `const areas=[];export const useAreas=()=>({data:areas});`,
    '@/hooks/use-task-lifecycle': `export const useTaskLifecycle=()=>({});`,
    '@/hooks/use-tasks': `
      import{useSyncExternalStore}from'react';let tasks=['One','Two'].map(title=>({id:title,title,status:'todo',areaId:'work'}));let changed;
      window.taskArrives=(title,areaId='work')=>{tasks=[...tasks,{id:title,title,status:'todo',areaId}];changed()};
      window.asked=[];
      export const useTasks=(filter)=>{window.asked.push(filter);return{data:useSyncExternalStore(fn=>{changed=fn;return()=>{}},()=>tasks)}};
      export const useCompleteTask=()=>({});`,
    '@/lib/trpc/client': `
      const deck={id:'d1',updatedAt:'1',createdAt:'2026-01-05 08:00:00',items:['One','Two'].map(taskId=>({taskId,rationale:''})),alternatives:[],changes:[]};
      window.saved=()=>deck.items.map(item=>item.taskId??'chat '+item.chatId);
      window.withChat=()=>{deck.items.splice(1,0,{chatId:'c',rationale:'It waits',askedAt:'monday',source:'ai'});deck.updatedAt=String(+deck.updatedAt+1);window.announce({entity:'deck',id:'d1'})};
      window.option=taskId=>{deck.alternatives=[{taskId,reason:'Room for it'}];deck.updatedAt=String(+deck.updatedAt+1);window.announce({entity:'deck',id:'d1'})};
      window.yours=()=>deck.items.filter(item=>item.source==='user').map(item=>item.taskId);
      window.asleep=ids=>{deck.items=ids.map(taskId=>({taskId,rationale:''}));deck.updatedAt=String(+deck.updatedAt+1)};
      window.elsewhere=ids=>{deck.items=ids.map(taskId=>({taskId,rationale:''}));deck.updatedAt=String(+deck.updatedAt+1);window.announce({entity:'deck',id:'d1'})};
      const read={query:async()=>structuredClone(deck)};
      export const trpcClient={deck:{current:read,get:read,versionsGet:{query:async()=>[]},update:{mutate:async({body})=>{Object.assign(deck,body,{updatedAt:String(+deck.updatedAt+1)});return structuredClone(deck)}}}};`,
    '@/lib/trpc/request-options': `export const rpcQuery=value=>value;`,
    '@/lib/realtime/page-stream': `const listeners=new Set();window.announce=(data,event='entity_updated')=>listeners.forEach(fn=>fn(event,data));
      export const pageStream=()=>({subscribeGlobal(fn){listeners.add(fn);return()=>listeners.delete(fn)}});`,
    './deck-today': `export const DeckToday=({items,onReorder,onNotToday})=>{const tasks=items.filter(item=>!item.chatId);return<><ol>{tasks.map(item=><li key={item.id}>{item.title}</li>)}</ol>
      <button onClick={()=>onReorder([...tasks].reverse())}>Reverse</button><button onClick={()=>onNotToday('chat:c')}>Chat not today</button></>};`,
    './check-in-intake': nothing('CheckInIntake'), './current-work-section': nothing('CurrentWorkSection'), './deadline-band': nothing('DeadlineBand'),
    './deck-add-bar': nothing('DeckAddBar'), './deck-conductor': `export const DeckConductor=({onAreaFilterChange})=><button onClick={()=>onAreaFilterChange('work')}>Only work</button>;`, './deck-day-bar': nothing('DeckDayBar'),
    './deck-interrupt-banner': nothing('DeckInterruptBanner'), './deck-more-options': `export const DeckMoreOptions=({alternatives,onPromote})=>alternatives.map(one=><button key={one.id} onClick={()=>onPromote(one.id,'alternative')}>Add {one.title}</button>);`, './deck-task-browser': nothing('DeckTaskBrowser'),
  };
  fixture = await browserFixture(`
    import {createRoot} from 'react-dom/client';
    import {DeckContainer} from '@/components/deck/deck-container';
    createRoot(document.getElementById('root')).render(<DeckContainer/>);
  `, [{ name: 'deck-stubs', setup(build) {
    for (const [name, contents] of Object.entries(stubs)) {
      const filter = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
      build.onResolve({ filter }, () => ({ path: name, namespace: 'deck-stubs' }));
      build.onLoad({ filter, namespace: 'deck-stubs' }, () => ({ contents, loader: 'tsx', resolveDir: process.cwd() }));
    }
  } }]);
}, 60_000);
afterAll(async () => { await fixture?.close(); });

async function deck(run: (page: Page) => Promise<void>) {
  const page = await fixture.browser.newPage();
  testTimeouts(page, 5_000);
  try {
    await page.goto(fixture.url);
    await page.getByRole('listitem').first().waitFor();
    await run(page);
  } finally { await page.close(); }
}
const shown = (page: Page) => page.getByRole('listitem').allInnerTexts();
const shows = (page: Page, titles: string[]) => expect.poll(() => shown(page), { timeout: 5_000 }).toEqual(titles);

it('follows an order another window made, and saves from there', () => deck(async (page) => {
  await page.evaluate(`window.elsewhere(['Two','One'])`);
  await shows(page, ['Two', 'One']);
  await page.getByRole('button', { name: 'Reverse' }).click();
  await shows(page, ['One', 'Two']);
  expect(await page.evaluate('window.saved()')).toEqual(['One', 'Two']);
}));

it('keeps a task another window just created, which the deck names before the task list has it', () => deck(async (page) => {
  await page.evaluate(`window.elsewhere(['New','Two','One'])`);
  await shows(page, ['Two', 'One']);
  await page.evaluate(`window.taskArrives('Unrelated')`);
  await page.evaluate(`window.taskArrives('New')`);
  await shows(page, ['New', 'Two', 'One']);
  await page.getByRole('button', { name: 'Reverse' }).click();
  await shows(page, ['One', 'Two', 'New']);
  expect(await page.evaluate('window.saved()')).toEqual(['One', 'Two', 'New']);
}));

it('asks for the deck again on reconnecting, before a reorder can save the older one', () => deck(async (page) => {
  await page.evaluate(`window.taskArrives('New')`);
  await page.evaluate(`window.asleep(['New','Two','One'])`);
  await page.evaluate(`window.announce({}, 'ready')`);
  await shows(page, ['New', 'Two', 'One']);
  await page.getByRole('button', { name: 'Reverse' }).click();
  await expect.poll(() => page.evaluate('window.saved()')).toEqual(['One', 'Two', 'New']);
}));

it('keeps the cards a filter hides where they are in a reorder', () => deck(async (page) => {
  await page.evaluate(`window.taskArrives('Hidden','home')`);
  await page.evaluate(`window.elsewhere(['One','Hidden','Two'])`);
  await shows(page, ['One', 'Hidden', 'Two']);
  await page.getByRole('button', { name: 'Only work' }).click();
  await shows(page, ['One', 'Two']);
  await page.getByRole('button', { name: 'Reverse' }).click();
  await shows(page, ['Two', 'One']);
  await expect.poll(() => page.evaluate('window.saved()')).toEqual(['Two', 'Hidden', 'One']);
}));

it('keeps a chat in its place in every save, shown or not, until you take it off', () => deck(async (page) => {
  const saved = (items: string[]) => expect.poll(() => page.evaluate('window.saved()')).toEqual(items);
  await page.evaluate('window.withChat()');
  await saved(['One', 'chat c', 'Two']);
  await page.waitForTimeout(200);
  // Without Three tabs only the tasks are drawn, and moved.
  await page.getByRole('button', { name: 'Reverse' }).click();
  await saved(['Two', 'chat c', 'One']);
  await page.evaluate(`window.elsewhere(['One','Two'])`);
  await shows(page, ['One', 'Two']);
  await page.evaluate('window.withChat()');
  await page.waitForTimeout(200);
  await page.getByRole('button', { name: 'Chat not today' }).click();
  await saved(['One', 'Two']);
}));

it('saves what you add from More options as yours, so it never rests', () => deck(async (page) => {
  await page.evaluate(`window.taskArrives('New')`);
  await page.evaluate(`window.option('New')`);
  await page.getByRole('button', { name: 'Add New' }).click();
  await shows(page, ['One', 'Two', 'New']);
  await expect.poll(() => page.evaluate('window.yours()')).toEqual(['New']);
}));

it('knows every active task, however many there are, so a save never drops a card it could not draw', () => deck(async (page) => {
  expect(await page.evaluate('window.asked[0]')).toEqual({ status: 'active' });
}));
