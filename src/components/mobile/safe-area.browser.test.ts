/**
 * What meets a screen edge keeps clear of the iPhone's home indicator and
 * camera cutout (docs/safe-areas.md): the tab bar, side and bottom sheets,
 * dialogs, the board and calendar window, toasts, and the whole page on a phone on its side.
 * Real components and CSS, with the insets an iPhone reports.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';
import { IPHONE_SIDEWAYS, IPHONE_UPRIGHT, setSafeArea } from '@/test/fixtures/safe-area';

let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {MessageSquare,Plus} from 'lucide-react';
    import {toast} from 'sonner';
    import {TipProvider} from './src/components/ui/tip';
    import {HomeShell} from './src/components/home/home-shell';
    import {HomePhoneBar} from './src/components/mobile/mobile-tab-bar';
    import {ChatComposer} from './src/components/chat-ui/chat-composer';
    import {Sheet,SheetContent,SheetTitle} from './src/components/system/sheet';
    import {Dialog,DialogContent,DialogPortal,DialogPrimitive,DialogTitle} from './src/components/system/dialog';
    import {Toaster} from './src/components/system/toast';
    const open=new URLSearchParams(location.search).get('open');
    window.notify=()=>toast('Saved',{duration:Infinity});
    const fill={flex:1,minHeight:0};
    createRoot(document.getElementById('root')).render(<TipProvider>
      <HomeShell>
        <div data-testid="page" style={fill}/>
        <ChatComposer><input aria-label="Message" style={{height:80}}/></ChatComposer>
        <div className="md:hidden"><HomePhoneBar tabs={[
          {id:'chat',label:'Chat',icon:MessageSquare,active:true,onClick(){}},
          {id:'create',label:'',icon:Plus,onClick(){}},
        ]}/></div>
      </HomeShell>
      <Sheet open={open==='right'||open==='left'||open==='bottom'}>
        <SheetContent side={open==='right'||open==='left'?open:'bottom'} showCloseButton={false} aria-describedby={undefined}>
          <SheetTitle>Sheet</SheetTitle><div style={fill}/><button>Last</button>
        </SheetContent>
      </Sheet>
      <Dialog open={open==='window'}><DialogPortal><DialogPrimitive.Content placement="custom" padding="none" aria-describedby={undefined} className="ri-dialog-window">
        <DialogTitle>Board</DialogTitle>
      </DialogPrimitive.Content></DialogPortal></Dialog>
      <Dialog open={open==='dialog'}><DialogContent size="wide" aria-describedby={undefined}>
        <DialogTitle>Schedules</DialogTitle><div style={{height:2000,flexShrink:0}}/>
      </DialogContent></Dialog>
      <Toaster position="bottom-left"/>
    </TipProvider>);
  `, [], { css: true });
}, 120_000);

afterAll(async () => { await fixture?.close(); });

const UPRIGHT = { width: 402, height: 812 };
const SIDEWAYS = { width: 874, height: 402 };

async function phone(size: typeof UPRIGHT, insets: typeof IPHONE_UPRIGHT | null, open = ''): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: size, hasTouch: true, isMobile: true });
  testTimeouts(page, 5_000);
  if (insets) await setSafeArea(page, insets);
  // Sheets slide in, and a box measured on the way is not where it lands.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${fixture.url}/?open=${open}`);
  await page.locator('[data-slot="home-shell"]').waitFor();
  return page;
}

/** Distances from each edge of the screen. */
async function edges(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((el) => {
    const box = el.getBoundingClientRect();
    return { left: box.left, right: innerWidth - box.right, bottom: innerHeight - box.bottom };
  });
}

it('keeps the tab bar and the message box above the home indicator', async () => {
  const page = await phone(UPRIGHT, IPHONE_UPRIGHT);
  try {
    // The bar itself still reaches the edge. Its buttons stop above the indicator.
    expect((await edges(page, 'nav[aria-label="Home"]')).bottom).toBe(0);
    expect((await edges(page, 'nav button:has-text("Chat")')).bottom).toBeGreaterThanOrEqual(34);
    expect((await edges(page, 'button[aria-label="Create"]')).bottom).toBeGreaterThanOrEqual(34);
    const gap = await page.evaluate(() => document.querySelector('nav[aria-label="Home"]')!.getBoundingClientRect().top
      - document.querySelector('[data-slot="chat-composer-card"]')!.getBoundingClientRect().bottom);
    expect(gap).toBe(8);
  } finally { await page.close(); }
});

it('leaves a phone with no home indicator as it was', async () => {
  const page = await phone(UPRIGHT, null);
  try {
    expect((await edges(page, 'nav button:has-text("Chat")')).bottom).toBeLessThan(12);
    expect(await edges(page, '[data-slot="home-shell"]')).toEqual({ left: 0, right: 0, bottom: 0 });
  } finally { await page.close(); }
});

it.each(['right', 'left', 'bottom'])('ends a %s sheet’s content above the home indicator', async (side) => {
  const page = await phone(UPRIGHT, IPHONE_UPRIGHT, side);
  try {
    await expect.poll(async () => (await edges(page, '[data-slot="sheet-content"]')).bottom).toBe(0);
    expect((await edges(page, 'button:has-text("Last")')).bottom).toBeGreaterThanOrEqual(34);
  } finally { await page.close(); }
});

it('keeps the board and calendar window and toasts clear of it', async () => {
  const page = await phone(UPRIGHT, IPHONE_UPRIGHT, 'window');
  try {
    expect(await edges(page, '.ri-dialog-window')).toEqual({ left: 8, right: 8, bottom: 34 });
    await page.evaluate(() => (window as unknown as { notify: () => void }).notify());
    await page.locator('[data-sonner-toast]').waitFor();
    await expect.poll(async () => (await edges(page, '[data-sonner-toaster]')).bottom).toBe(50);
  } finally { await page.close(); }
});

it('grows a dialog’s margins to clear the home indicator and the camera', async () => {
  const upright = await phone(UPRIGHT, IPHONE_UPRIGHT, 'dialog');
  try {
    expect(await edges(upright, '[data-slot="dialog-content"]')).toEqual({ left: 16, right: 16, bottom: 34 });
  } finally { await upright.close(); }
  const sideways = await phone(SIDEWAYS, IPHONE_SIDEWAYS, 'dialog');
  try {
    expect(await edges(sideways, '[data-slot="dialog-content"]')).toEqual({ left: 62, right: 62, bottom: 21 });
  } finally { await sideways.close(); }
  const plain = await phone(UPRIGHT, null, 'dialog');
  try {
    expect(await edges(plain, '[data-slot="dialog-content"]')).toEqual({ left: 16, right: 16, bottom: 16 });
  } finally { await plain.close(); }
});

it('keeps the page and what opens over it out from under the camera when the phone is on its side', async () => {
  const page = await phone(SIDEWAYS, IPHONE_SIDEWAYS);
  try {
    const home = await edges(page, '[data-slot="home-shell"]');
    expect(home).toEqual({ left: 62, right: 62, bottom: 0 });
    expect((await edges(page, '[data-slot="chat-composer-card"]')).bottom).toBeGreaterThanOrEqual(21);

    await page.goto(`${fixture.url}/?open=right`);
    await page.locator('button:has-text("Last")').waitFor();
    await expect.poll(async () => (await edges(page, 'button:has-text("Last")')).right).toBeGreaterThanOrEqual(62);
    // An open dialog locks scrolling by rewriting body's padding. The page behind it stays put.
    expect(await page.evaluate(() => document.body.hasAttribute('data-scroll-locked'))).toBe(true);
    expect(await edges(page, '[data-slot="home-shell"]')).toEqual(home);

    await page.goto(`${fixture.url}/?open=window`);
    expect(await edges(page, '.ri-dialog-window')).toEqual({ left: 62, right: 62, bottom: 21 });
  } finally { await page.close(); }
});
