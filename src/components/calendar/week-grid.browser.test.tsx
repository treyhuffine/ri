/**
 * The real week grid in a real browser, with a synthetic week shaped like a
 * busy person's: long focus blocks beside short meetings, a crowded morning,
 * deadlines, and a calendar shared with you. It checks what makes the week
 * readable at a glance: titles at the top edge, times on the cards, colors,
 * overlapping meetings spreading into free columns, and now in red.
 *
 * Set CALENDAR_SHOTS=<folder> to save a screenshot per theme.
 */
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  fixture = await browserFixture(
    `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {TipProvider} from '@/components/ui/tip';
    import {WeekGrid} from '@/components/calendar/week-grid';
    document.documentElement.classList.toggle('dark',new URLSearchParams(location.search).get('theme')==='dark');
    const COLORS={green:'#7cb342',pink:'#e67c73',bounce:'#b9a9ac',family:'#f6bf26'};
    let n=0;
    const ev=(date,start,end,title,color,extra={})=>({id:'e'+(++n),providerId:'google',connectionId:'c1',uid:null,
      calendar:{id:'cal-'+color,name:color==='family'?'Family':'Work',color:COLORS[color],primary:color!=='family',owned:color!=='family'},
      color:COLORS[color],alsoOn:[],title,start:date+'T'+start+':00',end:date+'T'+end+':00',allDay:false,location:null,joinUrl:null,
      sourceUrl:null,rsvp:'accepted',transparency:'busy',countsAsBusy:color!=='family',...extra});
    const dates=['2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11','2026-12-12','2026-12-13'];
    const events={
      '2026-12-07':[ev('2026-12-07','08:00','09:00','Bounce All-Hands','bounce'),ev('2026-12-07','08:00','09:00','Medium articles','green')],
      '2026-12-08':[ev('2026-12-08','05:30','08:00','Addy? Santa day','green'),ev('2026-12-08','08:00','15:30','No Meetings - Deep Work (will cancel)','bounce'),ev('2026-12-08','09:00','13:00','BLOG!','green')],
      '2026-12-09':[ev('2026-12-09','08:00','08:30','Eng Sync','bounce'),ev('2026-12-09','08:20','09:20','Medium Publishing','green'),ev('2026-12-09','09:00','09:15','Bounce x Insider','bounce'),
        ev('2026-12-09','09:00','12:00','Blocked','bounce'),ev('2026-12-09','10:00','11:15','InsiderFinance sync','pink'),ev('2026-12-09','11:15','12:15','Return work emails','green')],
      '2026-12-10':[ev('2026-12-10','07:00','17:30','No Meetings - Deep Work (will cancel)','bounce')],
      '2026-12-11':[ev('2026-12-11','08:00','08:30','Eng Sync','bounce'),ev('2026-12-11','08:15','08:45','Medium','green'),ev('2026-12-11','13:00','14:00','Declined review','pink',{rsvp:'declined'})],
      '2026-12-12':[ev('2026-12-12','10:30','12:00','Kid Strong (Aden 10:15 & Rilee 10:30)','family')],
      '2026-12-13':[],
    };
    const days=dates.map(date=>({date,allDay:date==='2026-12-12'?[{...ev(date,'00:00','00:00','Lowe\\'s workshop','family'),allDay:true,start:date,end:'2026-12-13'}]:[],
      events:events[date],gaps:[],freeMinutes:date==='2026-12-08'?150:540,largestGapMinutes:0,busyMinutes:0,eventsComplete:true,complete:true}));
    const deadlines=new Map([['2026-12-08',[{taskId:'t1',title:'Ri Push Day'},{taskId:'t2',title:'Post 6 (Dec 8): A shot at the moon'}]]]);
    createRoot(document.getElementById('root')).render(<TipProvider>
      <div className="bg-background text-foreground px-4 pt-3" style={{width:1440,height:860}}>
        <WeekGrid days={days} workday={{start:'09:00',end:'18:00'}} today="2026-12-08" deadlinesByDate={deadlines} onSelectDay={()=>{}} onOpenTask={()=>{}} />
      </div>
    </TipProvider>);
  `,
    [],
    { css: true },
  );
}, 120_000);

afterAll(async () => {
  await fixture?.close();
});

async function open(theme: 'light' | 'dark'): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width: 1440, height: 860 } });
  testTimeouts(page, 5000);
  // 8:51 on Tuesday morning, local time.
  await page.clock.install({ time: new Date(2026, 11, 8, 8, 51) });
  await page.goto(`${fixture.url}/?theme=${theme}`);
  await page.locator('[data-slot="calendar-event"]').first().waitFor();
  return page;
}

/** A card by its title, with where its title sits and what it says. */
async function card(page: Page, title: string, nth = 0) {
  const el = page.locator('button[data-slot="calendar-event"]', { hasText: title }).nth(nth);
  return el.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const first = node.firstElementChild!.getBoundingClientRect();
    const area = node.parentElement!.getBoundingClientRect();
    const s = getComputedStyle(node);
    const hit = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('[data-slot="calendar-event"]') === node;
    return {
      text: (node as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
      titleOffset: first.top - box.top,
      height: box.height,
      left: Math.round(box.left),
      width: box.width,
      widthShare: box.width / area.width,
      onTop: hit(box.left + box.width / 2, box.top + Math.min(box.height / 2, 20)),
      titleOnTop: hit(first.left + 4, first.top + 6),
      top: box.top,
      wordsBottom: node.lastElementChild!.getBoundingClientRect().bottom,
      radius: s.borderRadius,
      bar: `${s.borderLeftWidth} ${s.borderLeftColor}`,
      fill: s.backgroundColor,
      ink: s.color,
    };
  });
}

for (const theme of ['light', 'dark'] as const) {
  it(`reads like a calendar: titles on top, times, colors, now (${theme})`, async () => {
    const page = await open(theme);
    try {
      // A ten-hour block's title sits at its top edge, where it starts, not halfway down.
      const block = await card(page, 'No Meetings', 1);
      expect(block.height).toBeGreaterThan(300);
      expect(block.titleOffset).toBeLessThan(6);
      expect(block.text).toContain('No Meetings - Deep Work (will cancel)');
      expect(block.text).toContain('7 AM to 5:30 PM');

      // Long enough for two lines: title, then its time. Short: start time on the title's line.
      expect((await card(page, 'BLOG!')).text).toBe('BLOG! 9 AM to 1 PM');
      expect((await card(page, 'Medium articles')).text).toBe('Medium articles 8 to 9 AM');
      expect((await card(page, 'Eng Sync')).text).toBe('Eng Sync 8 AM');

      // A tint of its color with a straight 3px bar in it, small corners.
      const blog = await card(page, 'BLOG!');
      expect(blog.radius).toBe('4px');
      expect(blog.bar).toBe('3px rgb(124, 179, 66)');
      expect(blog.fill).not.toBe('rgba(0, 0, 0, 0)');

      // The crowded morning: Blocked shares its start with two meetings, so
      // it stays a third wide. The meetings that start inside it are drawn
      // over it, a step in, across the whole day, and on top.
      const blocked = await card(page, 'Blocked');
      expect(blocked.widthShare).toBeLessThan(0.34);
      for (const title of ['InsiderFinance sync', 'Return work emails']) {
        const inside = await card(page, title);
        expect(inside.widthShare).toBeGreaterThan(0.9);
        expect(inside.left - blocked.left).toBe(10);
        expect(inside.onTop).toBe(true);
      }
      // A block's title stays in view above what's drawn over it.
      expect(blocked.titleOnTop).toBe(true);
      const tuesday = await card(page, 'No Meetings', 0);
      expect(tuesday.titleOnTop).toBe(true);
      expect(blog.left - tuesday.left).toBe(10);
      // Its words keep to the hour above BLOG!: one title line and the whole time line.
      expect(tuesday.wordsBottom).toBeLessThanOrEqual(blog.top);
      // Meetings that start together stay side by side.
      const all = await card(page, 'Bounce All-Hands');
      const articles = await card(page, 'Medium articles');
      expect(articles.left).toBeGreaterThan(all.left + all.width - 1);

      // A calendar that isn't yours is faint, not see-through: its words stay readable.
      const family = page.locator('button[data-slot="calendar-event"][data-counted="false"]');
      expect(await family.evaluate((n) => getComputedStyle(n).opacity)).toBe('1');

      // Today's date in a red badge, and now in the gutter in the same red.
      const badge = page.locator('[data-today]');
      expect(await badge.innerText()).toBe('8');
      const nowTime = page.getByText('8:51', { exact: true });
      expect(await nowTime.evaluate((n) => getComputedStyle(n).backgroundColor)).toBe(
        await badge.evaluate((n) => getComputedStyle(n).backgroundColor),
      );

      // Deadlines are chips as small as the rest of the header, not buttons.
      const due = page.getByRole('button', { name: 'Ri Push Day' });
      expect((await due.boundingBox())!.height).toBeLessThanOrEqual(20);

      if (process.env.CALENDAR_SHOTS) {
        await page.screenshot({ path: path.join(process.env.CALENDAR_SHOTS, `week-${theme}.png`) });
      }
    } finally {
      await page.close();
    }
  });
}
