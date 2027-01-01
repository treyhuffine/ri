/** Progress and live tasks in the same layout used by main and work chats. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {TipProvider} from './src/components/ui/tip';
    import {trpc} from './src/lib/trpc/client';
    import {ExecutionTranscript} from './src/components/executions/execution-transcript';
    const params=new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark',params.get('theme')==='dark');
    const ago=(m)=>new Date(Date.now()-m*60000).toISOString();
    const titles=['Find why late events land on the next day','Group events by your local day','Run the calendar tests and open the PR','Review the fix','Fold in what the reviews find','Hand PR #412 to you'];
    if(params.has('many')) titles.push(...Array.from({length:35},(_,i)=>'Check deployment '+i));
    const plan=(id,m,under)=>({id,createdAt:ago(m),source:'system',content:'plan',raw:{steps:titles.map((title,i)=>({id:String(i+1),title,activeTitle:null,status:i<under?'completed':i===under?'in_progress':'pending'})),explanation:null}});
    const task=(id,m,fields)=>({id:id+'-'+m,createdAt:ago(m),source:'system',content:'background_task',raw:{type:'background_task',providerType:'claude',status:'running',parentTaskId:null,backgrounded:true,...fields}});
    const state=params.get('state');
    const events=state==='empty'?[]:state==='stopped'?[plan('p3',4,params.has('many')?35:3)]:[
      plan('p1',9,0),plan('p2',7,2),
      task('preview',5,{phase:'started',taskId:'preview',taskType:'process',description:params.has('wait')?'Wait for CI':'Preview server'}),
      plan('p3',4,3),
      task('bugs',4,{phase:'started',taskId:'bugs',taskType:'subagent',description:'Review the diff for bugs'}),
      task('spec',4,{phase:'started',taskId:'spec',taskType:'subagent',description:params.has('long')?'Check every date, time zone and daylight saving rule in the week view against the spec we agreed on':'Check the date math against the spec'}),
      task('helper',3,{phase:'started',taskId:'helper',taskType:'subagent',description:'A helper of the reviewer',parentTaskId:'bugs'}),
      task('foreground',3,{phase:'started',taskId:'fg',taskType:'process',description:'pnpm test',backgrounded:false}),
      task('bugs',2,{phase:'progress',taskId:'bugs',description:'Reading week-view.tsx'}),
    ];
    const live=state==='empty'||state==='stopped'?[]:['preview','bugs','spec','helper','fg'];
    if(params.has('history')) events.unshift(...Array.from({length:24},(_,i)=>({sessionId:'chat-a',id:'q'+i,createdAt:ago(50-i),role:'user',source:'user',content:'Earlier question '+i,attachments:[]})));
    const client=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});
    client.setQueryData(['session','chat-a','events'],events);
    // What the server says Progress shows (sessions.planGet).
    const shown=(row)=>({plan:row?{at:row.createdAt,steps:row.raw.steps,explanation:null}:null});
    client.setQueryData(['session','chat-a','plan'],shown(events.filter(e=>e.content==='plan').at(-1)));
    const turnStatus=params.has('silent')?null:{needsYou:params.has('needs'),line:params.has('needs')?'Pick one':'Waiting on the reviews, nothing needed',at:ago(1)};
    client.setQueryData(['session','chat-a'],{id:'chat-a',harness:'claude',turnStatus});
    client.setQueryData(['session','chat-a','pending-input'],params.has('approval')?[{kind:'permission',requestId:'r',sessionId:'chat-a',toolUseId:'t',toolName:'Bash',input:{},createdAt:ago(0)}]:[]);
    const runtimeKey=trpc.sessions.runtimeStatusGet.queryKey({params:{id:'chat-a'}});
    client.setQueryData(runtimeKey,{running:params.has('running'),needsYou:!!turnStatus?.needsYou,backgroundTasks:live.length>0,backgroundTaskIds:live,canStop:true,activeTurnId:null});
    window.advance=()=>{
      const next=plan('p4',1,4);
      client.setQueryData(['session','chat-a','events'],[...events,next]);
      client.setQueryData(['session','chat-a','plan'],shown(next));
    };
    // The agent's next message. A person's own message scrolls to the end by itself.
    window.landReply=()=>client.setQueryData(['session','chat-a','events'],prev=>[...prev,{sessionId:'chat-a',id:'reply',createdAt:ago(0),role:'assistant',source:'agent',content:'Done. '.repeat(400),attachments:[]}]);
    // The work finished, and the home closed its checklist.
    window.closePlan=()=>client.setQueryData(['session','chat-a','plan'],shown(null));
    const root=createRoot(document.getElementById('root'));
    let running=params.has('running');
    window.setRuntime=(active,needsYou)=>{
      running=active;
      client.setQueryData(runtimeKey,prev=>({...prev,running,needsYou}));
      draw('chat-a');
    };
    window.refreshStatus=()=>client.setQueryData(['session','chat-a'],prev=>({...prev,turnStatus:{needsYou:true,at:ago(0)}}));
    const draw=(id)=>root.render(
      <QueryClientProvider client={client}><TipProvider>
        <main className="flex h-dvh flex-col bg-background text-foreground" style={{maxWidth:720}}>
          <ExecutionTranscript session={{id,harness:'claude',startedAt:ago(10)}} isRunning={running}/>
          <textarea data-testid="composer" className="h-20 shrink-0" placeholder="Message box" />
        </main>
      </TipProvider></QueryClientProvider>);
    draw('chat-a');
    window.switchChat=()=>{
      for(const key of [['session','chat-a'],['session','chat-a','events'],['session','chat-a','plan'],['session','chat-a','pending-input']]){
        client.setQueryData([key[0],'chat-b',...key.slice(2)],client.getQueryData(key));
      }
      draw('chat-b');
    };
  `, [{ name: 'next-framework', setup(build) {
    build.onResolve({ filter: /^@\/lib\/navigation(\/link)?$/ }, args => ({ path: args.path, namespace: 'navigation' }));
    build.onLoad({ filter: /.*/, namespace: 'navigation' }, args => ({
      resolveDir: process.cwd(),
      contents: args.path === '@/lib/navigation/link'
        ? 'import {createElement} from "react";export default function Link({prefetch,replace,scroll,...props}){return createElement("a",props)}'
        : 'export const useRouter=()=>({push(){},replace(){},refresh(){}});export const useSearchParams=()=>new URLSearchParams();export const usePathname=()=>"/";',
    }));
  }}], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

async function open(query = ''): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 700 } });
  await page.goto(`${fixture.url}/?${query}`);
  await page.getByTestId('composer').waitFor();
  return page;
}

const box = '[data-slot="plan-box"]';

const toggle = (page: Page) => page.getByRole('button', { name: /^Progress/ });

it('follows the loader, scrolls away with the conversation and returns with Scroll to latest', async () => {
  const page = await open('running&history&state=stopped');
  try {
    const panel = page.getByRole('log').locator(box);
    const progress = toggle(page);
    expect(await progress.getAttribute('aria-expanded')).toBe('true');
    expect(await progress.innerText()).toContain('3 of 6 steps done');
    expect(await panel.evaluate(el => !!el.previousElementSibling?.querySelector('.animate-bounce'))).toBe(true);
    const log = page.locator('[role=log] > div').first();
    const composer = await page.getByTestId('composer').boundingBox();
    const inView = () => panel.evaluate(el => el.getBoundingClientRect().top < el.closest('[role=log]')!.getBoundingClientRect().bottom);
    expect(await inView()).toBe(true);
    // Scrolling over the checklist itself must also reach earlier messages.
    await panel.locator('[aria-current="step"]').hover();
    await page.mouse.wheel(0, -500);
    await expect.poll(inView).toBe(false);
    const latest = page.getByRole('button', { name: 'Scroll to latest' });
    await latest.waitFor();
    const top = await log.evaluate(el => el.scrollTop);
    await page.evaluate('window.advance()');
    await expect.poll(() => panel.locator('[aria-current="step"]').innerText()).toContain('Fold in what the reviews find');
    expect(await log.evaluate(el => el.scrollTop)).toBe(top);
    expect(await page.getByTestId('composer').boundingBox()).toEqual(composer);
    await latest.click();
    await expect.poll(() => log.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
    expect(await inView()).toBe(true);
    expect(await page.locator(box).count()).toBe(1);
  } finally { await page.close(); }
});

/** Longer than the transcript holds its end in place after a chat opens (`OPEN_SETTLE_MS`). */
const SETTLED_MS = 2_300;
const scroller = (page: Page) => page.locator('[role=log] > div').first();
const fromEnd = (page: Page) => scroller(page).evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
/** Scrolls up until the end is this far below the view, and lets the scroll settle. */
async function readFromAbove(page: Page, distance: number) {
  await page.waitForTimeout(SETTLED_MS);
  await scroller(page).evaluate((el, d) => { el.scrollTop = el.scrollHeight - el.clientHeight - d; }, distance);
  await page.waitForTimeout(200);
  return scroller(page).evaluate(el => el.scrollTop);
}
async function setKeyboard(page: Page, open: boolean) {
  await page.evaluate((open) => {
    Object.defineProperty(visualViewport, 'height', { configurable: true, value: innerHeight - (open ? 330 : 0) });
    visualViewport!.dispatchEvent(new Event('resize'));
  }, open);
}

// Each of these shortens the conversation so its end lands just below the
// reader, which the scroll library takes for the reader coming back down.
it('leaves a reader who scrolled up in place when Progress clears or folds and a reply lands', async () => {
  for (const change of ['clears', 'folds'] as const) {
    const page = await open('running&history&state=stopped');
    try {
      const shrinksBy = await page.locator(change === 'clears' ? box : `${box} ol`).evaluate(el => (el as HTMLElement).offsetHeight);
      const top = await readFromAbove(page, shrinksBy + 30);
      if (change === 'clears') {
        await page.evaluate('window.closePlan()');
        await page.locator(box).waitFor({ state: 'detached' });
      } else {
        // By its name: Scroll to latest floats over the middle of the row, and
        // Playwright would scroll the chat itself to reach a covered spot.
        await toggle(page).click({ position: { x: 30, y: 8 } });
        await page.locator(`${box} ol`).waitFor({ state: 'detached' });
        expect(await scroller(page).evaluate(el => el.scrollTop), 'the click itself').toBe(top);
      }
      expect(await fromEnd(page), change).toBeLessThan(70);
      await page.waitForTimeout(200);
      await page.evaluate('window.landReply()');
      // Not following: the reply is below, a click away.
      await page.getByRole('button', { name: 'Scroll to latest' }).waitFor({ timeout: 5_000 });
      await page.waitForTimeout(800);
      expect(await scroller(page).evaluate(el => el.scrollTop), change).toBe(top);
    } finally { await page.close(); }
  }
}, 30_000);

it('leaves a reader who scrolled up in place when the phone keyboard opens and closes', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await page.goto(`${fixture.url}/?running&history&state=stopped`);
    const height = await page.locator(box).evaluate(el => (el as HTMLElement).offsetHeight);
    const top = await readFromAbove(page, height + 30);
    await page.getByTestId('composer').focus();
    await setKeyboard(page, true);
    await page.locator(box).waitFor({ state: 'hidden' });
    await page.waitForTimeout(200);
    await setKeyboard(page, false);
    await page.locator(box).waitFor();
    await page.waitForTimeout(800);
    expect(await scroller(page).evaluate(el => el.scrollTop)).toBe(top);
  } finally { await page.close(); }
});

it('keeps following replies for a reader at the end as Progress folds and clears', async () => {
  const page = await open('running&history&state=stopped');
  try {
    // Scrolled up and came back: being away once doesn't stick.
    await readFromAbove(page, 300);
    await page.getByRole('button', { name: 'Scroll to latest' }).click();
    await expect.poll(() => fromEnd(page)).toBeLessThanOrEqual(1);
    await page.waitForTimeout(200);
    await toggle(page).click();
    await page.locator(`${box} ol`).waitFor({ state: 'detached' });
    await page.evaluate('window.closePlan()');
    await page.locator(box).waitFor({ state: 'detached' });
    await page.waitForTimeout(200);
    await page.evaluate('window.landReply()');
    await page.locator('[data-event-id="reply"]').waitFor();
    await expect.poll(() => fromEnd(page), { timeout: 5_000 }).toBeLessThanOrEqual(1);
  } finally { await page.close(); }
});

it('shows steps, live tasks and Stop together on a phone held sideways', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  try {
    await page.goto(`${fixture.url}/?running&history`);
    await page.locator(box).waitFor();
    const shown = await page.locator(box).evaluate(panel => {
      const onScreen = (el: Element) => {
        const { left, top, width, height } = el.getBoundingClientRect();
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        return !!hit && (el.contains(hit) || hit.contains(el) && !hit.contains(panel));
      };
      return {
        current: onScreen(panel.querySelector('[aria-current="step"]')!),
        steps: [...panel.querySelectorAll('ol li')].filter(onScreen).length,
        stop: onScreen([...panel.querySelectorAll('button')].find(button => button.textContent === 'Stop')!),
      };
    });
    expect(shown).toMatchObject({ current: true, stop: true });
    expect(shown.steps).toBeGreaterThanOrEqual(3);
  } finally { await page.close(); }
});

it('keeps the ticking timers out of what a screen reader announces', async () => {
  const page = await open('running');
  try {
    const ticks = await page.getByRole('log').evaluate((log) => new Promise<{ all: number; announced: number }>((resolve) => {
      const texts: Element[] = [];
      const seen = new MutationObserver(changes => texts.push(...changes.map(change => change.target instanceof Element ? change.target : change.target.parentElement!)));
      seen.observe(log, { subtree: true, childList: true, characterData: true });
      setTimeout(() => {
        seen.disconnect();
        resolve({ all: texts.length, announced: texts.filter(el => el.closest('[aria-live], [role=log]')?.getAttribute('aria-live') !== 'off').length });
      }, 2_500);
    }));
    expect(ticks.all).toBeGreaterThan(0);
    expect(ticks.announced).toBe(0);
  } finally { await page.close(); }
});

it('preserves the fold through step updates and starts a new chat expanded', async () => {
  const page = await open('running&history&state=stopped');
  try {
    const progress = toggle(page);
    await progress.click();
    expect(await progress.getAttribute('aria-expanded')).toBe('false');
    expect(await page.locator(box).getByRole('list').count()).toBe(0);
    expect(await progress.innerText()).toContain('Review the fix');
    await page.evaluate('window.advance()');
    await expect.poll(() => progress.innerText()).toContain('Fold in what the reviews find');
    expect(await progress.getAttribute('aria-expanded')).toBe('false');
    await progress.press('Enter');
    await page.locator('[aria-current="step"]').waitFor();
    await progress.click();
    await page.evaluate('window.switchChat()');
    await expect.poll(() => toggle(page).getAttribute('aria-expanded')).toBe('true');
  } finally { await page.close(); }
});

it('keeps task details and Stop available when the checklist is collapsed', async () => {
  const page = await open();
  try {
    const panel = page.locator(box);
    const text = await panel.innerText();
    const order = ['Progress', 'Find why late events land on the next day', 'Review the fix', 'Hand PR #412 to you', 'Review the diff for bugs', 'Reading week-view.tsx', 'Check the date math against the spec', 'Preview server'];
    const at = order.map(part => text.indexOf(part));
    expect(Math.min(...at), text).toBe(0);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(text).not.toContain('pnpm test');
    expect(text).not.toContain('A helper of the reviewer');
    await toggle(page).click();
    expect(await panel.getByRole('region', { name: 'Subagents' }).getByRole('button').count()).toBe(2);
    expect(await panel.getByRole('region', { name: 'Background commands' }).getByRole('button', { name: 'Stop' }).isVisible()).toBe(true);
  } finally { await page.close(); }
});

it('uses a steady marker in every state and makes no promise based on a command name', async () => {
  for (const query of ['running', 'needs', 'running&approval', 'wait&theme=dark']) {
    const page = await open(query);
    try {
      const panel = page.locator(box);
      const current = panel.locator('[aria-current="step"]');
      expect(await current.innerText()).toContain('Review the fix');
      expect(await current.locator('svg').evaluate(el => getComputedStyle(el).animationName)).toBe('none');
      expect(await panel.locator('.animate-spin').count()).toBe(0);
      const colors = await panel.getByRole('listitem').evaluateAll(rows => rows.map(row => getComputedStyle(row).color));
      expect(colors[0]).toBe(colors[5]);
      expect(colors[3]).not.toBe(colors[0]);
      if (query.includes('wait')) {
        expect(await panel.innerText()).toContain('Wait for CI');
        expect(await panel.innerText()).not.toMatch(/continues|resume|reply needed/i);
      }
    } finally { await page.close(); }
  }
});

it('keeps a late step visible in a long plan without pushing the composer off a small screen', async () => {
  const page = await open('running&state=stopped&many');
  try {
    const measure = () => page.locator(box).evaluate(panel => {
      const list = panel.querySelector('ol')!.getBoundingClientRect();
      const step = panel.querySelector('[aria-current="step"]')!.getBoundingClientRect();
      return { visible: step.top >= list.top && step.bottom <= list.bottom, bounded: panel.clientHeight < innerHeight / 3, pageFits: document.documentElement.scrollHeight <= innerHeight };
    });
    expect(await measure()).toEqual({ visible: true, bounded: true, pageFits: true });
    await page.setViewportSize({ width: 340, height: 480 });
    await toggle(page).click();
    await toggle(page).click();
    expect(await measure()).toEqual({ visible: true, bounded: true, pageFits: true });
  } finally { await page.close(); }
});

it('goes away once nothing runs and the agent needs nothing, even with a step it forgot to check off', async () => {
  const page = await open('state=stopped');
  try {
    expect(await page.locator(box).count()).toBe(0);
  } finally { await page.close(); }
  // Main chats and chats with status lines switched off go quiet too.
  const silent = await open('state=stopped&silent');
  try {
    expect(await silent.locator(box).count()).toBe(0);
  } finally { await silent.close(); }
});

it('keeps the checklist through a question and its answer, and clears it once the work finishes', async () => {
  const page = await open('state=stopped&running&silent');
  try {
    await toggle(page).waitFor();
    await page.evaluate('window.setRuntime(false,true)');
    expect(await toggle(page).isVisible()).toBe(true);
    await page.evaluate('window.setRuntime(true,false)');
    expect(await toggle(page).isVisible()).toBe(true);
    await page.evaluate('window.closePlan()');
    await page.evaluate('window.setRuntime(false,false)');
    await page.locator(box).waitFor({ state: 'detached' });
    // New work starts clean: the closed checklist doesn't come back with it.
    await page.evaluate('window.setRuntime(true,false)');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await page.locator(box).count()).toBe(0);
  } finally { await page.close(); }
});

it('keeps the collapsed checklist when a turn asks for input before session metadata refreshes', async () => {
  const page = await open('state=stopped&running&silent');
  try {
    const progress = toggle(page);
    await progress.click();
    const original = await progress.elementHandle();
    await page.evaluate('window.setRuntime(false,true)');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await original!.evaluate(el => el.isConnected)).toBe(true);
    expect(await progress.getAttribute('aria-expanded')).toBe('false');
    await page.evaluate('window.refreshStatus()');
    await page.evaluate('window.setRuntime(true,false)');
    await page.evaluate('window.advance()');
    await expect.poll(() => progress.innerText()).toContain('Fold in what the reviews find');
    expect(await progress.getAttribute('aria-expanded')).toBe('false');
    await page.evaluate('window.setRuntime(false,false)');
    await page.locator(box).waitFor({ state: 'detached' });
  } finally { await page.close(); }
});

it('shows nothing when no work is in flight', async () => {
  const page = await open('state=empty');
  try {
    expect(await page.locator(box).count()).toBe(0);
  } finally { await page.close(); }
});

it('opens a subagent beside the chat, leaving the chat readable', async () => {
  const page = await open();
  try {
    await page.locator(box).getByText('Review the diff for bugs', { exact: true }).click();
    const sheet = page.locator('[data-slot="sheet-content"]');
    await sheet.waitFor();
    expect(await sheet.innerText()).toContain('Review the diff for bugs');
    expect(await page.locator('[data-slot="sheet-overlay"]').count()).toBe(0);
    // A click in the chat leaves it open.
    await page.getByTestId('composer').click();
    await page.waitForTimeout(200);
    expect(await sheet.isVisible()).toBe(true);
  } finally { await page.close(); }
});

it('steps aside for the phone keyboard and restores the chosen expansion', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await page.goto(`${fixture.url}/?running&state=stopped&many`);
    for (const expanded of [true, false]) {
      if (!expanded) await toggle(page).tap();
      await page.getByTestId('composer').focus();
      await setKeyboard(page, true);
      await page.locator(box).waitFor({ state: 'hidden', timeout: 2000 });
      await setKeyboard(page, false);
      await page.locator(box).waitFor();
      expect(await toggle(page).getAttribute('aria-expanded')).toBe(String(expanded));
    }
  } finally { await page.close(); }
});

it('fits a phone: rows a finger can hit, and a long name that never pushes past the box', async () => {
  const context = await fixture.browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await page.goto(`${fixture.url}/?long`);
    await page.locator(box).waitFor();
    expect(await toggle(page).getAttribute('aria-expanded')).toBe('true');
    expect((await toggle(page).boundingBox())?.height).toBeGreaterThanOrEqual(40);
    const rows = await page.locator(box).locator('button').filter({ hasText: /Review the diff|Check every date|Preview server/ }).evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
    expect(rows).toHaveLength(3);
    for (const height of rows) expect(height).toBeGreaterThanOrEqual(38);
    const fits = await page.locator(box).evaluate((el) => {
      const right = el.getBoundingClientRect().right;
      return { inside: [...el.querySelectorAll('*')].every((child) => child.getBoundingClientRect().right <= right), page: document.documentElement.scrollWidth };
    });
    expect(fits).toEqual({ inside: true, page: 390 });
    // What it's doing would be cut to a letter here, so the name gets the room.
    expect(await page.locator(box).getByText('Reading week-view.tsx').isVisible()).toBe(false);
    await toggle(page).tap();
    expect(await toggle(page).innerText()).not.toContain('Review the fix');
    expect(await toggle(page).innerText()).toContain('3 of 6 steps done');
  } finally { await context.close(); }
});
