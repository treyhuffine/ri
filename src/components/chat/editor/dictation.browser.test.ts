/** Words coming into the message box while someone works in it: a real editor and keyboard, with the words given by hand. */
import type { BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';

declare global { interface Window { plain: { start(): void; words(text: string): void; finish(text: string): void }; speech: { start(): void; words(text: string, ago?: number): void; finish(text: string): void; discard(): void; end(): string; note(text: string): void; attach(name: string): void } } }

let fixture: Awaited<ReturnType<typeof browserFixture>>;
let context: BrowserContext;
let page: Page;
beforeAll(async () => {
  fixture = await browserFixture(`
    import { useEffect, useRef, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { ChatInputEditor } from './src/components/chat/editor/chat-input-editor';
    import { TipProvider } from './src/components/ui/tip';
    import { ArtifactPreviewProvider } from './src/components/chat-ui/artifacts/artifact-preview-provider';
    import { useSpokenText } from './src/hooks/use-spoken-text';
    /** Quick Capture's box, without the rest of it. */
    function Plain() {
      const area = useRef(null);
      const [text, setText] = useState('');
      const spoken = useSpokenText({ area, text, limit: 5_000, onText: setText });
      useEffect(() => { window.plain = { start: spoken.start, words: (text) => spoken.show(text, Date.now()), finish: (text) => spoken.finish(text, Date.now()) }; });
      return <textarea ref={area} {...spoken.keyboard} value={text} onChange={(event) => setText(event.target.value)} rows={4} style={{ display: 'block', width: 360 }} />;
    }
    const FILES = ['docs/plan.md', 'docs/planets.md'].map(path => ({ path, name: path.slice(5), kind: 'file' }));
    function Page() {
      const editor = useRef(null);
      useEffect(() => {
        const { dictation } = editor.current;
        window.speech = {
          start: () => editor.current.dictation.start(),
          // Said this many milliseconds ago, at the earliest. Just now unless it's given.
          words: (text, ago = 0) => editor.current.dictation.show(text, Date.now() - ago),
          finish: (text) => editor.current.dictation.finish(text, Date.now()),
          discard: () => editor.current.dictation.discard(),
          end: () => editor.current.dictation.end(),
          note: (text) => editor.current.dictation.note(text),
          attach: (name) => void editor.current.uploadFile(new File(['x'], name, { type: 'text/plain' }), name),
        };
      }, []);
      return <div style={{ width: 360, paddingTop: 300 }}><ChatInputEditor ref={editor} placeholder="Message" mentionFiles={FILES} /><Plain /></div>;
    }
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}><TipProvider><ArtifactPreviewProvider><Page /></ArtifactPreviewProvider></TipProvider></QueryClientProvider>);
  `, [], { css: true });
}, BROWSER_SETUP_MS);
afterAll(async () => { await context?.close(); await fixture?.close(); });
beforeEach(async () => {
  await context?.close();
  context = await fixture.browser.newContext();
  page = await context.newPage();
  testTimeouts(page, 6_000);
  await page.goto(fixture.url);
  await box().waitFor();
  await box().click();
});

const box = () => page.locator('.ProseMirror[contenteditable="true"]');
const text = async () => (await box().innerText()).trim();
const words = (said: string, ago?: number) => page.evaluate(([said, ago]) => window.speech.words(said as string, ago as number | undefined), [said, ago] as const);
const say = (how: 'start' | 'discard' | 'end') => page.evaluate((how) => { window.speech[how](); }, how);
const finish = (said: string) => page.evaluate((said) => window.speech.finish(said), said);
/** Selects some of the draft with the browser's own selection, as a double click does. `caret`: only a caret, after it. Until the editor knows. */
async function pick(what: string, caret = false) {
  await expect.poll(() => box().evaluate((el, { what, caret }) => {
    const { state } = (el as HTMLElement & { editor: { state: { doc: { textBetween(from: number, to: number): string }; selection: { from: number; to: number } } } }).editor;
    const { from, to } = state.selection;
    if ((!caret || from === to) && state.doc.textBetween(caret ? Math.max(0, to - what.length) : from, to) === what) return true;
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const at = node.textContent!.indexOf(what);
      if (at !== -1) getSelection()!.setBaseAndExtent(node, caret ? at + what.length : at, node, at + what.length);
    }
    return false;
  }, { what, caret })).toBe(true);
}
/** Long enough that someone isn't typing any more. */
const rest = () => page.waitForTimeout(1_100);

it('lets someone type anywhere, with every letter in one piece', async () => {
  await say('start');
  await words('meet with Jon at the');
  await pick('with', true);
  const said = ['cafe', 'on', 'Friday', 'and', 'bring', 'the', 'plans'];
  let heard = 'meet with Jon at the';
  for (const [n, key] of [...' old friend'].entries()) {
    await page.keyboard.type(key);
    if (said[n]) await words(heard += ` ${said[n]}`);
  }
  expect(await text()).toBe('meet with old friend Jon at the cafe on Friday and bring the plans');
});

it('never splits what’s being typed at the end, and goes on after it once they stop', async () => {
  await say('start');
  await words('ask');
  await page.keyboard.type(' Xylo');
  // Someone else talks, or they think aloud.
  await words('ask and then');
  await page.keyboard.type('phone');
  expect(await text()).toBe('ask Xylophone and then');
  await pick('then', true);
  await rest();
  await words('ask and then we');
  // The caret went along to the end again.
  await page.keyboard.type('!');
  expect(await text()).toBe('ask Xylophone and then we!');
});

it('puts words that come late before what was typed since', async () => {
  await say('start');
  await words('let’s meet');
  await page.waitForTimeout(50);
  await page.keyboard.type(' Xylophone Inc');
  await words('let’s meet with', 3_000);
  expect(await text()).toBe('let’s meet with Xylophone Inc');
  await words('let’s meet with and ask');
  expect(await text()).toBe('let’s meet with Xylophone Inc and ask');
});

it('never adds words to a selection, so typing over it takes only what was selected', async () => {
  await say('start');
  await words('see you on Monday');
  await pick('Monday');
  await words('see you on Monday at noon');
  expect(await page.evaluate(() => getSelection()!.toString())).toBe('Monday');
  // Nor when they come in the same moment, before the editor has heard of it.
  await box().evaluate((el) => {
    const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
    getSelection()!.setBaseAndExtent(node, 0, node, 3);
    window.speech.words('see you on Monday at noon sharp');
  });
  expect(await page.evaluate(() => getSelection()!.toString())).toBe('see');
  await pick('Monday');
  await page.keyboard.type('Tuesday');
  expect(await text()).toBe('see you on Tuesday at noon sharp');
});

it('keeps an open @ menu open, and goes on after what was picked', async () => {
  await say('start');
  await words('read');
  await page.keyboard.type(' @plan');
  const option = page.getByText('plan.md').first();
  await option.waitFor();
  // They read the list, longer than a pause in typing.
  await rest();
  await words('read before we');
  expect(await option.isVisible()).toBe(true);
  await page.keyboard.press('Enter');
  await words('read before we meet');
  expect(await text()).toMatch(/^read\s+plan\.md\s+before we meet$/);
});

it('leaves a word a phone’s keyboard is still composing alone', async () => {
  await say('start');
  await words('meet with');
  const keyboard = await context.newCDPSession(page);
  const compose = (text: string) => keyboard.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await page.keyboard.type(' ');
  let heard = 'meet with';
  for (const [n, letters] of ['J', 'Jo', 'Joh', 'John'].entries()) {
    await compose(letters);
    await words(heard += ` ${['at', 'the', 'old', 'cafe'][n]}`);
  }
  await keyboard.send('Input.insertText', { text: 'Johnny' });
  expect(await text()).toBe('meet with Johnny at the old cafe');
  // In the middle, too.
  await pick('old');
  await compose('n');
  await words(heard += ' on');
  await compose('new');
  await words(heard += ' Friday');
  await keyboard.send('Input.insertText', { text: 'new' });
  expect(await text()).toBe('meet with Johnny at the new cafe on Friday');
  // The finished text can come at that moment as well, and change words around it.
  await pick('Friday', true);
  await page.keyboard.type(' ');
  await compose('at');
  await compose('at no');
  await finish('Meet with at the old café on Friday.');
  await keyboard.send('Input.insertText', { text: 'at noon' });
  expect(await text()).toBe('Meet with Johnny at the new café on Friday at noon.');
});

it('leaves a word a phone’s keyboard is still composing alone in a plain text box', async () => {
  const area = page.locator('textarea');
  const words = (text: string) => page.evaluate((text) => window.plain.words(text), text);
  await area.click();
  await page.evaluate(() => window.plain.start());
  await words('meet with');
  const keyboard = await context.newCDPSession(page);
  const compose = (text: string) => keyboard.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await page.keyboard.type(' ');
  let heard = 'meet with';
  for (const [n, letters] of ['J', 'Jo', 'Joh', 'John'].entries()) {
    await compose(letters);
    await words(heard += ` ${['at', 'the', 'old', 'cafe'][n]}`);
  }
  await keyboard.send('Input.insertText', { text: 'Johnny' });
  await expect.poll(() => area.inputValue()).toBe('meet with Johnny at the old cafe');
  // Some keyboards go on putting the last word together until something else is typed. New words don't wait for that.
  await page.keyboard.type(' ');
  await compose('now');
  await words(heard += ' on Friday');
  expect(await area.inputValue()).toBe('meet with Johnny now at the old cafe');
  await expect.poll(() => area.inputValue()).toBe('meet with Johnny now at the old cafe on Friday');
});

it('keeps a word that arrives as a key is pressed in a plain text box', async () => {
  const area = page.locator('textarea');
  await area.click();
  await page.evaluate(() => window.plain.start());
  // Both in one moment, before the page is drawn again.
  const said = 'one two three four five six seven eight'.split(' ');
  for (let n = 1; n <= said.length; n++) {
    await page.evaluate(([text, letter]) => { window.plain.words(text); document.execCommand('insertText', false, letter); }, [said.slice(0, n).join(' '), n === 1 ? ' x' : 'x']);
  }
  await page.evaluate((text) => window.plain.finish(text), said.join(' '));
  expect((await area.inputValue()).replace(' xxxxxxxx', '')).toBe(said.join(' '));
});

it('keeps the caret’s place when words come as the keyboard goes back to the box', async () => {
  await page.keyboard.type('Please');
  await say('start');
  await words('call');
  let heard = 'call';
  // The browser puts the caret at the start, and the editor puts it back a moment later.
  for (const [n, gap] of [0, 5, 15, 25].entries()) {
    await page.evaluate(async ([text, gap]) => {
      const box = document.querySelector<HTMLElement>('.ProseMirror')!;
      box.blur();
      getSelection()!.removeAllRanges();
      // Long enough that they aren't typing any more, so the caret goes along with the words.
      await new Promise((done) => setTimeout(done, 1_100));
      box.focus();
      if (gap) await new Promise((done) => setTimeout(done, gap as number));
      window.speech.words(text as string);
    }, [heard += ` said${n}`, gap] as const);
    await page.waitForTimeout(100);
    await page.keyboard.type(`${n}`);
  }
  expect(await text()).toBe('Please call said00 said11 said22 said33');
});

it('undoes only their own changes while they speak, and all that was said once they’re done', async () => {
  await page.keyboard.type('Note:');
  await rest();
  await say('start');
  await words('call Jon');
  await pick('Jon');
  await page.keyboard.type('John');
  await words('call Jon today');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await text()).toBe('Note: call Jon today');
  await pick('Jon');
  await page.keyboard.type('John');
  await finish('Call Jon today.');
  expect(await text()).toBe('Note: Call John today.');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await text()).toBe('Note:');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  expect(await text()).toBe('Note: Call John today.');
});

it('keeps a file put between the words, whether they’re discarded or undone', async () => {
  await page.route('**/api/attachments', (route) => route.fulfill({ json: { fileName: 'brief.txt', originalName: 'brief', mimeType: 'text/plain', uploadedAt: '2026-12-30T00:00:00Z' } }));
  for (const how of ['discard', 'undo'] as const) {
    await say('start');
    await words('look at');
    await page.evaluate(() => window.speech.attach('brief'));
    await box().getByText('brief').waitFor();
    await rest();
    await words('look at and answer');
    expect(await text()).toMatch(/^look at\s*brief\s*and answer$/);
    if (how === 'discard') await say('discard');
    else { await finish('look at and answer'); await page.keyboard.press('ControlOrMeta+z'); }
    expect(await text()).toBe('brief');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
  }
});

it('follows the words past the bottom, unless someone scrolled up or is busy further up', async () => {
  await say('start');
  const long = Array.from({ length: 120 }, (_, n) => `word${n}`);
  const bottom = () => box().evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
  const top = () => box().evaluate((el) => Math.round(el.scrollTop));
  let n = 0;
  const more = async (count: number) => { n += count; await words(long.slice(0, n).join(' ')); };
  while (n < 80) await more(5);
  expect(await bottom()).toBeLessThanOrEqual(12);
  // Correcting a word near the top of what shows: it doesn't scroll away under them.
  await pick(`word${n - 30}`);
  const place = await top();
  // Enough to push all the words below it down a line.
  await page.keyboard.insertText('x'.repeat(50));
  for (let i = 0; i < 4; i++) { await page.keyboard.type('x'); await more(3); }
  expect(await top()).toBe(place);
  // Then they talk on, and the words come back into view.
  await page.waitForTimeout(3_100);
  await more(3);
  expect(await bottom()).toBeLessThanOrEqual(12);
  // Reading further up.
  await box().evaluate((el) => { el.scrollTop = 0; });
  await more(5);
  expect(await top()).toBe(0);
}, 30_000);

it('follows the words in a plain text box too', async () => {
  const area = page.locator('textarea');
  await area.click();
  await page.evaluate(() => window.plain.start());
  const long = Array.from({ length: 120 }, (_, n) => `word${n}`);
  const bottom = () => area.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
  const top = () => area.evaluate((el) => Math.round(el.scrollTop));
  let n = 0;
  const more = (count: number) => page.evaluate((text) => window.plain.words(text), long.slice(0, n += count).join(' '));
  while (n < 80) await more(5);
  await expect.poll(bottom).toBeLessThanOrEqual(4);
  await area.evaluate((el: HTMLTextAreaElement) => { const at = el.value.indexOf('word70'); el.setSelectionRange(at, at + 6); });
  await page.keyboard.insertText('x'.repeat(50));
  const place = await top();
  for (let i = 0; i < 4; i++) { await page.keyboard.type('x'); await more(3); }
  expect(await top()).toBe(place);
  await page.waitForTimeout(3_100);
  await more(3);
  await expect.poll(bottom).toBeLessThanOrEqual(4);
  await area.evaluate((el) => { el.scrollTop = 0; });
  await more(5);
  await page.waitForTimeout(100);
  expect(await top()).toBe(0);
}, 30_000);

it('leaves what was said as it is when it ends, and knows what that was', async () => {
  await say('start');
  await words('one two');
  await pick('one');
  await page.keyboard.type('1');
  expect(await page.evaluate(() => window.speech.end())).toBe('one two');
  expect(await text()).toBe('1 two');
  // Nothing more comes.
  expect(await page.evaluate(() => window.speech.end())).toBe('');
});

it('says words are coming without putting that in the draft, before what’s typed meanwhile', async () => {
  await page.keyboard.type('Please');
  await say('start');
  await page.keyboard.type(', thanks');
  await page.evaluate(() => window.speech.note('Transcribing…'));
  expect(await text()).toBe('Please Transcribing…, thanks');
  await page.evaluate(() => window.speech.note(''));
  await page.evaluate(() => window.speech.words('call Sam', 60_000));
  expect(await text()).toBe('Please call Sam, thanks');
});
