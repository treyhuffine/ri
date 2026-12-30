/** One chat open in two windows: two real message boxes in pages that share browser storage, as two windows of the desktop app do. */
import type { BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';

declare global { interface Window { composer: { closing(): void; send(): void } } }

let fixture: Awaited<ReturnType<typeof browserFixture>>;
let context: BrowserContext;
beforeAll(async () => {
  fixture = await browserFixture(`
    import { useEffect, useRef, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { ChatInputEditor } from './src/components/chat/editor/chat-input-editor';
    import { TipProvider } from './src/components/ui/tip';
    import { flushChatDrafts } from './src/lib/client/chat-drafts';
    function Page() {
      const editor = useRef(null);
      const [chat, setChat] = useState('one');
      useEffect(() => { window.composer = {
        closing: flushChatDrafts,
        send: () => editor.current.clear(),
      }; }, []);
      return <><ChatInputEditor ref={editor} draftKey={'exec:' + chat} placeholder="Message" />
        <button onClick={() => setChat(chat === 'one' ? 'two' : 'one')}>Other chat</button></>;
    }
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}><TipProvider><Page /></TipProvider></QueryClientProvider>);
  `);
}, BROWSER_SETUP_MS);
afterAll(async () => { await context?.close(); await fixture?.close(); });
beforeEach(async () => { await context?.close(); context = await fixture.browser.newContext(); });

const box = (page: Page) => page.locator('.ProseMirror[contenteditable="true"]');
async function open(beside?: Page) {
  // A window of its own, so both stay on screen. A second tab would put the first in the background.
  const page = beside
    ? (await Promise.all([context.waitForEvent('page'), beside.evaluate((url) => { window.open(url, '_blank', 'popup,width=700,height=600'); }, fixture.url)]))[0]
    : await context.newPage();
  testTimeouts(page, 6_000);
  if (!beside) await page.goto(fixture.url);
  await box(page).waitFor();
  return page;
}
async function type(page: Page, text: string) {
  await box(page).click();
  await page.keyboard.type(text);
}

it('keeps an unsent message when the other window closes or changes chat with nothing typed', async () => {
  const main = await open();
  const second = await open(main);
  // The other window hears nothing, as when it's asleep.
  await second.evaluate(() => window.addEventListener('storage', event => event.stopImmediatePropagation(), true));
  await type(main, 'A long message nobody has sent');

  await main.evaluate(() => window.composer.closing());
  await second.evaluate(() => window.composer.closing());
  await second.getByRole('button', { name: 'Other chat' }).click();
  await main.close();
  await second.close();

  const again = await open();
  await expect.poll(() => box(again).innerText()).toBe('A long message nobody has sent');
}, 30_000);

it('shows the unsent message in both windows, and clears it in both once it is sent', async () => {
  const main = await open();
  const second = await open(main);
  await type(main, 'Start with');
  await expect.poll(() => box(second).innerText()).toBe('Start with');
  await type(second, ' the plan');
  await expect.poll(() => box(main).innerText()).toBe('Start with the plan');

  await main.evaluate(() => window.composer.send());
  await expect.poll(() => box(second).innerText()).toMatch(/^\s*$/);
  await second.evaluate(() => window.composer.closing());
  expect(await main.evaluate(() => Object.keys(localStorage).filter(key => key.includes('exec:one')))).toEqual([]);
}, 30_000);
