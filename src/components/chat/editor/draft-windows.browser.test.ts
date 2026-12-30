/** One chat open in two windows: two real message boxes in pages that share browser storage, as two windows of the desktop app do. */
import type { BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';

declare global { interface Window { composer: { closing(): void; send(): void; attach(name: string): void; speak(words: string | null): void } } }

let fixture: Awaited<ReturnType<typeof browserFixture>>;
let context: BrowserContext;
beforeAll(async () => {
  fixture = await browserFixture(`
    import { useEffect, useRef, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { ChatInputEditor } from './src/components/chat/editor/chat-input-editor';
    import { TipProvider } from './src/components/ui/tip';
    import { ArtifactPreviewProvider } from './src/components/chat-ui/artifacts/artifact-preview-provider';
    import { flushChatDrafts } from './src/lib/client/chat-drafts';
    const SENT = ['An earlier message'];
    function Page() {
      const editor = useRef(null);
      const [chat, setChat] = useState('one');
      useEffect(() => { window.composer = {
        closing: flushChatDrafts,
        send: () => editor.current.clear(),
        attach: (name) => void editor.current.uploadFile(new File(['x'], name, { type: 'text/plain' }), name),
        speak: (words) => words === null ? editor.current.dictation.finish('and the spoken words') : editor.current.dictation.show(words),
      }; }, []);
      return <><ChatInputEditor ref={editor} draftKey={'exec:' + chat} placeholder="Message" history={SENT} />
        <button onClick={() => setChat(chat === 'one' ? 'two' : 'one')}>Other chat</button></>;
    }
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}><TipProvider><ArtifactPreviewProvider><Page /></ArtifactPreviewProvider></TipProvider></QueryClientProvider>);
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
/** Type in the middle of a one-line draft. Arrow keys can be lost while the computer is busy. */
async function typeAt(page: Page, place: number, text: string) {
  await box(page).click();
  await box(page).evaluate((el, at) => getSelection()!.collapse(document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode(), at), place);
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

/** The Home's answer to an upload, held until the returned function is called. */
async function holdUpload(page: Page, name: string) {
  let arrive!: () => void;
  const ready = new Promise<void>(resolve => { arrive = resolve; });
  await page.route('**/api/attachments', async route => {
    await ready;
    await route.fulfill({ json: { fileName: `${name}.txt`, originalName: name, mimeType: 'text/plain', uploadedAt: '2026-12-29T00:00:00Z' } });
  });
  await page.evaluate(file => window.composer.attach(file), name);
  await page.locator('.ProseMirror').getByText(name).waitFor();
  return arrive;
}
const stored = (page: Page) => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.includes('exec:one')).map(([, draft]) => draft).join());

it('keeps what the other window typed while a file was on its way up', async () => {
  const main = await open();
  const second = await open(main);
  await type(main, 'Plan ');
  await expect.poll(() => box(second).innerText()).toContain('Plan');
  const arrive = await holdUpload(main, 'brief');
  await box(second).click();
  await second.keyboard.press('ControlOrMeta+ArrowRight');
  for (const line of ['First this', 'Then that']) { await second.keyboard.press('Shift+Enter'); await second.keyboard.type(line); }
  await expect.poll(() => box(main).innerText()).toContain('Then that');

  arrive();
  for (const page of [main, second]) await expect.poll(async () => {
    const text = await box(page).innerText();
    return ['Plan', 'brief', 'First this', 'Then that'].filter(part => text.includes(part));
  }).toEqual(['Plan', 'brief', 'First this', 'Then that']);
}, 30_000);

it("doesn't bring back a sent message when a file arrives after it", async () => {
  const main = await open();
  const second = await open(main);
  await type(main, 'Plan ');
  await expect.poll(() => box(second).innerText()).toContain('Plan');
  const arrive = await holdUpload(main, 'brief');
  await second.evaluate(() => window.composer.send());
  await expect.poll(() => box(main).innerText()).not.toContain('Plan');
  arrive();
  await expect.poll(() => stored(main)).toContain('brief');
  expect(await stored(main)).not.toContain('Plan');
}, 30_000);

it('puts spoken words beside what the other window typed meanwhile', async () => {
  const main = await open();
  const second = await open(main);
  await type(main, 'Plan');
  await expect.poll(() => box(second).innerText()).toBe('Plan');
  await main.evaluate(() => window.composer.speak('and the'));
  await typeAt(second, 0, 'Today: ');
  await expect.poll(() => stored(main)).toContain('Today: Plan');
  await main.evaluate(() => window.composer.speak(null));
  for (const page of [main, second]) await expect.poll(() => box(page).innerText()).toBe('Today: Plan and the spoken words');
}, 30_000);

it('takes back only what was typed in this window', async () => {
  const main = await open();
  const second = await open(main);
  await type(main, 'A long message');
  await expect.poll(() => box(second).innerText()).toBe('A long message');
  await box(second).click();
  await second.keyboard.press('ControlOrMeta+z');
  await second.keyboard.press('ControlOrMeta+z');
  expect(await box(second).innerText()).toBe('A long message');
  expect(await box(main).innerText()).toBe('A long message');

  await main.evaluate(() => window.composer.send());
  await expect.poll(() => box(second).innerText()).toMatch(/^\s*$/);
  await second.keyboard.press('ControlOrMeta+z');
  expect(await box(second).innerText()).toMatch(/^\s*$/);
  expect(await stored(main)).toBe('');
}, 30_000);

it('keeps what the other window wrote in the middle of a paste that is taken back here', async () => {
  const main = await open();
  const second = await open(main);
  await box(main).click();
  await main.keyboard.insertText('Buy milk');
  await expect.poll(() => box(second).innerText()).toBe('Buy milk');
  await typeAt(second, 'Buy '.length, 'oat ');
  await expect.poll(() => box(main).innerText()).toBe('Buy oat milk');

  await box(main).click();
  await main.keyboard.press('ControlOrMeta+z');
  expect(await box(main).innerText()).toBe('Buy oat milk');
  // What's typed from here on can be taken back as always.
  await main.keyboard.press('ControlOrMeta+ArrowRight');
  await main.keyboard.type(' today');
  await expect.poll(() => box(second).innerText()).toBe('Buy oat milk today');
  await main.keyboard.press('ControlOrMeta+z');
  for (const page of [main, second]) await expect.poll(() => box(page).innerText()).toBe('Buy oat milk');
}, 30_000);

it('keeps the message being written in the other window when an earlier one is sent again here', async () => {
  const main = await open();
  const second = await open(main);
  await box(main).click();
  await main.keyboard.press('ArrowUp');
  await expect.poll(() => box(main).innerText()).toBe('An earlier message');
  await type(second, 'Something new');
  await expect.poll(() => stored(main)).toContain('Something new');
  expect(await box(main).innerText()).toBe('An earlier message');

  await main.evaluate(() => window.composer.send());
  for (const page of [main, second]) await expect.poll(() => box(page).innerText()).toBe('Something new');
  await main.evaluate(() => window.composer.closing());
  expect(await stored(main)).toContain('Something new');
}, 30_000);

it.each(['before', 'during'])('keeps what the other window wrote %s a look at an earlier message when undo follows', async (when) => {
  const main = await open();
  const second = await open(main);
  if (when === 'before') {
    await type(second, 'Something new');
    await expect.poll(() => box(main).innerText()).toBe('Something new');
  }
  await box(main).click();
  await main.keyboard.press('ArrowUp');
  await expect.poll(() => box(main).innerText()).toBe('An earlier message');
  if (when === 'during') {
    await type(second, 'Something new');
    await expect.poll(() => stored(main)).toContain('Something new');
  }
  await box(main).click();
  await main.keyboard.press('ArrowDown');
  await expect.poll(() => box(main).innerText()).toBe('Something new');
  await main.keyboard.press('ControlOrMeta+z');
  for (const page of [main, second]) expect(await box(page).innerText()).toBe('Something new');
  expect(await stored(main)).toContain('Something new');
}, 30_000);

it('leaves the box empty after an earlier message is sent again with nothing written elsewhere', async () => {
  const main = await open();
  await box(main).click();
  await main.keyboard.press('ArrowUp');
  await expect.poll(() => box(main).innerText()).toBe('An earlier message');
  await main.evaluate(() => window.composer.send());
  await expect.poll(() => box(main).innerText()).toMatch(/^\s*$/);
  expect(await stored(main)).toBe('');
}, 30_000);
