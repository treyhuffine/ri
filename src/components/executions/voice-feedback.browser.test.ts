/**
 * Voice from Stop until the words arrive, in a real browser, through the real
 * voice hook (fixture: src/test/fixtures/voice-capture.tsx). Parakeet and Groq
 * record with a recorder that flushes its last audio for 500 ms after Stop,
 * then wait on a transcription request the test holds as long as it likes.
 * Browser speech finishes recognition on its own time after Stop. Through all
 * of it the chat composer keeps the draft in reach and says Transcribing…
 * where the words will be, Quick Capture says it in its voice row, Cancel
 * stays where it was, auto-send waits for the whole transcript,
 * and a canceled one never reaches the draft or a send.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Locator, Page, Route } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`import './src/test/fixtures/voice-capture';`, [], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

const PARAKEET = 'local/parakeet-tdt-0.6b-v3';
const GROQ = 'groq/whisper-large-v3-turbo';
const BROWSER = 'web/speech-recognition';

interface Opened { page: Page; held: Route[]; close(): Promise<void> }

/** Open a surface on a phone-sized screen, holding every transcription request. */
async function open(query: { surface?: 'composer' | 'capture'; model: string; autoSend?: boolean; width?: number; working?: boolean }): Promise<Opened> {
  const width = query.width ?? 390;
  const context = await fixture.browser.newContext({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const held: Route[] = [];
  await page.route('**/api/transcribe', (route) => { held.push(route); });
  const search = new URLSearchParams({ surface: query.surface ?? 'composer', model: query.model, autoSend: query.autoSend === false ? '0' : '1', working: query.working ? '1' : '0' });
  await page.goto(`${fixture.url}/?${search}`);
  return { page, held, close: () => context.close() };
}

const answer = (route: Route, text: string) =>
  route.fulfill({ contentType: 'application/json', body: JSON.stringify({ text }) }).catch(() => { /* canceled: the request was aborted */ });
const sent = (page: Page) => page.evaluate(() => window.voiceFixture.sent);
const box = async (locator: Locator) => {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('not drawn');
  return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
};

describe('chat composer', () => {
  const transcribing = (page: Page) => page.locator('[data-voice-transcribing]');
  const place = (page: Page) => page.locator('[data-voice-words]');
  const cancel = (page: Page) => page.getByRole('button', { name: 'Cancel', exact: true });
  const editor = (page: Page) => page.locator('.ProseMirror');
  const draft = async (page: Page) => (await editor(page).innerText()).trim();

  it('says Transcribing… from Stop through the recorder flush and a slow Parakeet answer, then auto-sends the whole transcript', async () => {
    const { page, held, close } = await open({ model: PARAKEET });
    try {
      await page.getByRole('button', { name: 'Voice input', exact: true }).click();
      const stop = page.getByRole('button', { name: 'Stop recording', exact: true });
      await stop.waitFor();
      // The draft stays in reach the whole time.
      expect(await editor(page).isVisible()).toBe(true);
      const cancelWhileRecording = await box(cancel(page));

      await stop.click();
      // Straight away, inside the 500 ms flush: nothing reads as idle.
      await transcribing(page).waitFor({ timeout: 300 });
      // It says so where the words will be, and to a screen reader.
      expect(await place(page).innerText()).toBe('Transcribing…');
      expect(await transcribing(page).textContent()).toBe('Transcribing…');
      expect(await box(cancel(page))).toEqual(cancelWhileRecording);
      expect(await page.getByRole('button', { name: 'Send message' }).count()).toBe(0);
      expect(await page.getByRole('button', { name: 'Recording stopped' }).isDisabled()).toBe(true);
      expect(await place(page).evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(13);
      expect(await draft(page)).toBe('Transcribing…');
      expect(await page.evaluate(() => (document.querySelector('.ProseMirror') as HTMLElement & { editor?: { isEmpty: boolean } }).editor?.isEmpty)).toBe(true);

      // The flush ends and the request goes out. Still transcribing while it waits.
      await expect.poll(() => held.length).toBe(1);
      await page.waitForTimeout(400);
      expect(await transcribing(page).isVisible()).toBe(true);
      expect(await box(cancel(page))).toEqual(cancelWhileRecording);
      expect(await sent(page)).toEqual([]);

      await answer(held[0]!, 'call the dentist about Tuesday');
      await expect.poll(() => sent(page)).toEqual([{ text: 'call the dentist about Tuesday', viaVoice: true }]);
      await transcribing(page).waitFor({ state: 'detached' });
      expect(await cancel(page).count()).toBe(0);
      await page.getByRole('button', { name: 'Voice input', exact: true }).waitFor();
    } finally { await close(); }
  });

  it('puts a slow Groq transcript in at the cursor in manual mode, keeping the draft around it', async () => {
    const { page, held, close } = await open({ model: GROQ, autoSend: false });
    try {
      await editor(page).click();
      await page.keyboard.type('Remind me tomorrow');
      // Through the editor, not the arrow keys: on a busy runner it reads those late, or not at all.
      const caret = 'Remind me'.length + 1;
      await page.waitForFunction((at) => {
        const { editor } = document.querySelector('.ProseMirror') as HTMLElement & { editor?: { state: { doc: { textContent: string }; selection: { from: number } }; commands: { setTextSelection(at: number): boolean } } };
        if (editor?.state.doc.textContent !== 'Remind me tomorrow') return false;
        if (editor.state.selection.from !== at) { editor.commands.setTextSelection(at); return false; }
        return true;
      }, caret, { polling: 100 });

      await page.getByRole('button', { name: 'Voice input', exact: true }).click();
      await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
      await transcribing(page).waitFor({ timeout: 300 });
      await expect.poll(() => held.length).toBe(1);
      expect((held[0]!.request().postDataBuffer() ?? Buffer.alloc(0)).toString('latin1')).toContain(GROQ);

      await answer(held[0]!, 'to call Sam');
      await transcribing(page).waitFor({ state: 'detached' });
      await expect.poll(() => draft(page)).toBe('Remind me to call Sam tomorrow');
      expect(await sent(page)).toEqual([]);
    } finally { await close(); }
  });

  it('cancels during the recorder flush and while waiting, and a late answer reaches neither the draft nor a send', async () => {
    const { page, held, close } = await open({ model: PARAKEET });
    try {
      // Canceled inside the flush: no request goes out at all.
      await page.getByRole('button', { name: 'Voice input', exact: true }).click();
      await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
      await cancel(page).click();
      await transcribing(page).waitFor({ state: 'detached' });
      await page.waitForTimeout(700);
      expect(held.length).toBe(0);

      // Canceled while the answer is on its way.
      await page.getByRole('button', { name: 'Voice input', exact: true }).click();
      await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
      await expect.poll(() => held.length).toBe(1);
      await cancel(page).click();
      await transcribing(page).waitFor({ state: 'detached' });
      await page.getByRole('button', { name: 'Voice input', exact: true }).waitFor();
      await answer(held[0]!, 'never mind');
      await page.waitForTimeout(300);
      expect(await sent(page)).toEqual([]);
      expect(await draft(page)).toBe('');
    } finally { await close(); }
  });

  it('holds browser speech until recognition ends, so auto-send sends the whole transcript once', async () => {
    const { page, close } = await open({ model: BROWSER });
    try {
      await page.getByRole('button', { name: 'Voice input', exact: true }).click();
      const stop = page.getByRole('button', { name: 'Stop recording', exact: true });
      await stop.waitFor();
      await page.evaluate(() => window.voiceFixture.say(0, 'buy milk'));
      await page.waitForTimeout(100);
      expect(await sent(page)).toEqual([]);

      await stop.click();
      await transcribing(page).waitFor({ timeout: 300 });
      // The last words land after Stop, and a settled result can come again.
      await page.evaluate(() => { window.voiceFixture.say(0, 'buy milk', ' and eggs'); });
      await page.waitForTimeout(100);
      expect(await sent(page)).toEqual([]);
      expect(await transcribing(page).isVisible()).toBe(true);

      await page.evaluate(() => window.voiceFixture.end());
      await expect.poll(() => sent(page)).toEqual([{ text: 'buy milk and eggs', viaVoice: true }]);
      await transcribing(page).waitFor({ state: 'detached' });
    } finally { await close(); }
  });

  it('publishes nothing from browser speech canceled after Stop, and what it heard before an error', async () => {
    const { page, close } = await open({ model: BROWSER, autoSend: false });
    try {
      await page.getByRole('button', { name: 'Voice input', exact: true }).click();
      await page.evaluate(() => window.voiceFixture.say(0, 'secret words'));
      await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
      await transcribing(page).waitFor();
      await cancel(page).click();
      expect(await page.evaluate(() => window.voiceFixture.aborted)).toBe(1);
      await page.evaluate(() => { window.voiceFixture.say(1, 'late words'); window.voiceFixture.end(); });
      await page.waitForTimeout(200);
      expect(await draft(page)).toBe('');

      await page.getByRole('button', { name: 'Voice input', exact: true }).click();
      await page.evaluate(() => window.voiceFixture.say(0, 'half a'));
      await page.evaluate(() => window.voiceFixture.fail('network'));
      await page.getByText('Your browser couldn’t reach its speech service. What you said until then is here.').waitFor();
      expect(await draft(page)).toBe('half a');
      expect(await sent(page)).toEqual([]);
    } finally { await close(); }
  });

  it('puts in what was said when the browser stops listening by itself, says so, and leaves sending to the person', async () => {
    const { page, close } = await open({ model: BROWSER });
    try {
      await page.getByRole('button', { name: 'Voice input', exact: true }).click();
      await page.evaluate(() => { window.voiceFixture.say(0, 'so what I think is'); window.voiceFixture.end(); });
      await expect.poll(() => draft(page)).toBe('so what I think is');
      const reason = page.getByText('Your browser stopped listening.');
      await reason.waitFor();
      await page.waitForTimeout(300);
      expect(await reason.isVisible()).toBe(true);
      expect(await sent(page)).toEqual([]);
      // Once it's sent, there's nothing left to say about it.
      await page.getByRole('button', { name: 'Send message' }).click();
      await expect.poll(() => sent(page)).toHaveLength(1);
      await reason.waitFor({ state: 'detached' });
    } finally { await close(); }
  });

  it('keeps a recording that failed with its chat, and says so without still saying Transcribing…', async () => {
    const { page, held, close } = await open({ model: PARAKEET, autoSend: false });
    const failed = page.locator('[data-voice-failed]');
    try {
      await editor(page).click();
      await page.keyboard.type('Note:');
      await page.getByRole('button', { name: 'Voice input', exact: true }).click();
      await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
      await expect.poll(() => held.length).toBe(1);
      await held[0]!.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Speech recognition is busy."}' });
      await failed.waitFor();
      expect(await draft(page)).toBe('Note:');

      await page.evaluate(() => window.voiceFixture.chat('another'));
      await failed.waitFor({ state: 'detached' });
      expect(await draft(page)).toBe('');
      await page.evaluate(() => window.voiceFixture.chat('chat-voice'));
      await failed.getByRole('button', { name: 'Try again' }).click();
      await expect.poll(() => draft(page)).toBe('Note: Transcribing…');
      await expect.poll(() => held.length).toBe(2);
      await answer(held[1]!, 'water the ferns');
      await expect.poll(() => draft(page)).toBe('Note: water the ferns');
    } finally { await close(); }
  });

  it('auto-sends without taking the keyboard from another field, or raising a phone’s', async () => {
    const { page, held, close } = await open({ model: PARAKEET });
    const focused = () => page.evaluate(() => document.activeElement?.matches('.ProseMirror') ? 'the box' : document.activeElement?.getAttribute('aria-label') ?? '');
    const speak = async (after?: () => Promise<void>) => {
      const before = held.length;
      await page.getByRole('button', { name: 'Voice input', exact: true }).click();
      await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
      await expect.poll(() => held.length).toBe(before + 1);
      await after?.();
      await answer(held[before]!, 'all done');
      await expect.poll(() => sent(page)).toHaveLength(before + 1);
      await page.waitForTimeout(200);
    };
    try {
      await speak();
      expect(await focused()).not.toBe('the box');
      await speak(async () => { await page.getByLabel('Elsewhere').click(); await page.keyboard.type('half a'); });
      expect(await focused()).toBe('Elsewhere');
      await page.keyboard.type(' word');
      expect(await page.getByLabel('Elsewhere').inputValue()).toBe('half a word');
      // Someone writing in the box goes on writing in it.
      await speak(async () => { await editor(page).click(); });
      expect(await focused()).toBe('the box');
    } finally { await close(); }
  });

  /** Pastes a photo whose upload the test holds. */
  async function pastePhoto(page: Page) {
    const uploads: Route[] = [];
    await page.route('**/api/attachments', (route) => { uploads.push(route); });
    await editor(page).evaluate((box) => {
      const data = new DataTransfer();
      data.items.add(new File(['photo'], 'receipt.png', { type: 'image/png' }));
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect.poll(() => uploads.length).toBe(1);
    return uploads[0]!;
  }
  const refused = { status: 500, contentType: 'application/json', body: '{"error":"no"}' };
  /** Then says something that's sent when it stops. */
  async function speakOverUpload(page: Page, held: Route[]) {
    const upload = await pastePhoto(page);
    await page.getByRole('button', { name: 'Voice input', exact: true }).click();
    await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
    await expect.poll(() => held.length).toBe(1);
    await answer(held[0]!, 'file this receipt');
    await expect.poll(() => draft(page)).toContain('file this receipt');
    await page.waitForTimeout(300);
    expect(await sent(page)).toEqual([]);
    return upload;
  }
  const uploaded = (route: Route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ fileName: '0190.png', originalName: 'receipt.png', mimeType: 'image/png', size: 5, uploadedAt: '2026-01-01T00:00:00Z' }) });

  it('waits for a photo that’s still on its way up, then auto-sends both together, once', async () => {
    const { page, held, close } = await open({ model: PARAKEET });
    try {
      await uploaded(await speakOverUpload(page, held));
      await expect.poll(() => sent(page)).toEqual([{ text: expect.stringContaining('file this receipt'), viaVoice: true }]);
      expect((await sent(page))[0]!.text).toContain('[[file:0190.png]]');
      await page.waitForTimeout(300);
      expect(await sent(page)).toHaveLength(1);
    } finally { await close(); }
  });

  it('still has the words when the person changes chats before the photo is up', async () => {
    const { page, held, close } = await open({ model: PARAKEET });
    try {
      await speakOverUpload(page, held);
      await page.evaluate(() => window.voiceFixture.chat('another'));
      await expect.poll(() => draft(page)).toBe('');
      await page.evaluate(() => window.voiceFixture.chat('chat-voice'));
      await expect.poll(() => draft(page)).toBe('file this receipt');
      expect(await sent(page)).toEqual([]);
    } finally { await close(); }
  });

  it('leaves sending to the person when the photo fails, or when they go on writing', async () => {
    for (const goOn of [false, true]) {
      const { page, held, close } = await open({ model: PARAKEET });
      try {
        const upload = await speakOverUpload(page, held);
        if (goOn) { await editor(page).press('End'); await page.keyboard.type(' please'); await uploaded(upload); }
        else await upload.fulfill(refused);
        await page.waitForTimeout(700);
        expect(await sent(page)).toEqual([]);
        expect(await draft(page)).toContain('file this receipt');
      } finally { await close(); }
    }
  });

  /** Says something and stops. `during` happens while it's being said. */
  async function speak(page: Page, held: Route[], text: string, during?: () => Promise<void>) {
    const before = held.length;
    await page.getByRole('button', { name: 'Voice input', exact: true }).click();
    await page.getByRole('button', { name: 'Stop recording', exact: true }).waitFor();
    await during?.();
    await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
    await expect.poll(() => held.length).toBe(before + 1);
    await answer(held[before]!, text);
  }

  it('never sends a message that failed along with the next words', async () => {
    const { page, held, close } = await open({ model: PARAKEET });
    const refuse = async () => { await page.evaluate(() => { window.voiceFixture.hold = false; window.voiceFixture.refuse(); }); await page.waitForTimeout(200); };
    try {
      await page.evaluate(() => { window.voiceFixture.hold = true; });
      await speak(page, held, 'the first');
      await expect.poll(() => sent(page)).toHaveLength(1);
      await refuse();
      // It's back where drafts are saved, and what's said next joins it, for the person to send.
      expect(await draft(page)).toBe('the first');
      await speak(page, held, 'and more');
      await expect.poll(() => draft(page)).toBe('the first and more');
      await page.waitForTimeout(300);
      expect(await sent(page)).toHaveLength(1);
      await page.evaluate(() => { window.voiceFixture.hold = true; });
      await page.getByRole('button', { name: 'Send message' }).click();
      await expect.poll(() => sent(page)).toHaveLength(2);
      // It isn't put back under someone who's already speaking. The chat still has it.
      await speak(page, held, 'the third', refuse);
      await expect.poll(() => sent(page)).toHaveLength(3);
      expect((await sent(page)).map((message) => message.text)).toEqual(['the first', 'the first and more', 'the third']);
    } finally { await close(); }
  });

  it('has a message that failed after its chat was left, in that chat only', async () => {
    const { page, held, close } = await open({ model: PARAKEET });
    try {
      await page.evaluate(() => { window.voiceFixture.hold = true; });
      await speak(page, held, 'the first');
      await expect.poll(() => sent(page)).toHaveLength(1);
      await page.evaluate(() => window.voiceFixture.chat('another'));
      await page.evaluate(() => window.voiceFixture.refuse());
      await page.waitForTimeout(300);
      expect(await draft(page)).toBe('');
      await page.evaluate(() => window.voiceFixture.chat('chat-voice'));
      await expect.poll(() => draft(page)).toBe('the first');
    } finally { await close(); }
  });

  it('never queues a message that couldn’t be queued along with the next words', async () => {
    const { page, held, close } = await open({ model: PARAKEET, working: true });
    const queued: Route[] = [];
    await page.route('**/api/trpc/messageQueue.add**', (route) => { queued.push(route); });
    try {
      await speak(page, held, 'the first');
      await expect.poll(() => queued.length).toBe(1);
      await speak(page, held, 'and more', async () => {
        await queued[0]!.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'no', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } }) });
        await expect.poll(() => draft(page)).toContain('the first');
      });
      await expect.poll(() => draft(page)).toContain('and more');
      expect(await draft(page)).toContain('the first');
      await page.waitForTimeout(300);
      expect(queued).toHaveLength(1);
      // Asked for by name, it goes.
      await page.getByRole('button', { name: 'Queue message' }).click();
      await expect.poll(() => queued.length).toBe(2);
    } finally { await close(); }
  });

  it('keeps the draft someone is speaking into, instead of bringing back a sent message', async () => {
    const { page, held, close } = await open({ model: PARAKEET, autoSend: false });
    try {
      await page.route('**/api/trpc/messageRecall.list**', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: {
        authorMemberId: null, messages: [{ id: 'older', content: 'an earlier message', createdAt: '2026-11-29T00:00:00.000Z', role: 'user', source: 'user', senderSessionId: null, authorMemberId: null }],
      } } }) }));
      await page.reload();
      await editor(page).click();
      await page.keyboard.type('Remind me');
      await expect.poll(async () => { await page.keyboard.press('ArrowUp'); return draft(page); }).toBe('an earlier message');
      await page.keyboard.press('ArrowDown');
      expect(await draft(page)).toBe('Remind me');
      await page.getByRole('button', { name: 'Voice input', exact: true }).click();
      await page.getByRole('button', { name: 'Stop recording', exact: true }).waitFor();
      await editor(page).click();
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
      expect(await draft(page)).not.toContain('an earlier message');
      await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
      await expect.poll(() => held.length).toBe(1);
      await answer(held[0]!, 'to call Sam');
      await expect.poll(() => draft(page)).toBe('Remind me to call Sam');
    } finally { await close(); }
  });

  it('leaves sending to the person when the photo fails before the words are there', async () => {
    const { page, held, close } = await open({ model: PARAKEET });
    try {
      const upload = await pastePhoto(page);
      await page.getByRole('button', { name: 'Voice input', exact: true }).click();
      await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
      await expect.poll(() => held.length).toBe(1);
      await upload.fulfill(refused);
      await page.locator('.ProseMirror [data-file-chip]').waitFor({ state: 'detached' });
      await page.waitForTimeout(200);
      await answer(held[0]!, 'here is the receipt');
      await expect.poll(() => draft(page)).toBe('here is the receipt');
      await page.waitForTimeout(500);
      expect(await sent(page)).toEqual([]);
      // Only that once. The next one goes as usual.
      await page.getByRole('button', { name: 'Voice input', exact: true }).click();
      await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
      await expect.poll(() => held.length).toBe(2);
      await answer(held[1]!, 'I will send it later');
      await expect.poll(() => sent(page)).toEqual([{ text: 'here is the receipt I will send it later', viaVoice: true }]);
    } finally { await close(); }
  });

  for (const width of [360, 390]) {
    it(`keeps the voice controls on one row of 40px targets, recording and transcribing (${width}px)`, async () => {
      const { page, close } = await open({ model: BROWSER, width });
      try {
        const row = page.locator('[data-composer-controls]');
        const check = async () => {
          const boxes = await row.locator('button, [role="switch"]').evaluateAll(controls => controls.map(el => { const r = el.getBoundingClientRect(); return { tag: el.getAttribute('role') ?? el.tagName, y: r.y + r.height / 2, h: r.height, x: r.x, right: r.right }; }));
          const buttons = boxes.filter(b => b.tag === 'BUTTON');
          expect(buttons.length).toBeGreaterThanOrEqual(2);
          for (const b of buttons) expect(b.h).toBe(40);
          for (const b of boxes) { expect(Math.abs(b.y - boxes[0]!.y)).toBeLessThanOrEqual(1); expect(b.x).toBeGreaterThanOrEqual(0); expect(b.right).toBeLessThanOrEqual(width); }
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        };
        // The composer keeps its size from the mic to the transcript. Measured
        // against a one-line draft: the empty box's placeholder wraps at
        // phone widths, by how much depending on the fonts installed.
        const card = page.locator('[data-slot="chat-composer-card"]');
        await editor(page).click();
        await page.keyboard.type('Hi');
        const idle = await box(card);
        await page.getByRole('button', { name: 'Voice input', exact: true }).click();
        await page.getByRole('button', { name: 'Stop recording', exact: true }).waitFor();
        // Browser speech has no waveform to draw, so it says it's listening.
        await card.getByRole('status').filter({ hasText: 'Listening…' }).waitFor();
        await check();
        const listening = await box(card);
        expect(listening).toEqual(idle);
        // The composer sits on the screen's bottom edge in the app, so the
        // status line under it has to keep its height too.
        const block = card.locator('xpath=..');
        const blockWhileListening = await box(block);
        const recording = await box(cancel(page));
        await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
        await transcribing(page).waitFor();
        await check();
        expect(await box(card)).toEqual(listening);
        expect((await box(block)).height).toBe(blockWhileListening.height);
        expect(await box(cancel(page))).toEqual(recording);
        expect(await page.getByText('Auto-send', { exact: true }).isVisible()).toBe(true);
      } finally { await close(); }
    });
  }
});

describe('Quick Capture', () => {
  const panel = (page: Page) => page.locator('[data-voice-panel]');
  const text = (page: Page) => page.getByRole('textbox', { name: 'Quick capture' });
  const cancel = (page: Page) => panel(page).getByRole('button', { name: 'Cancel', exact: true });
  /** Cancel's place in the voice row, and the row's size: what can't move after Stop. */
  const cancelInRow = async (page: Page) => {
    const [row, button] = await Promise.all([box(panel(page)), box(cancel(page))]);
    return { x: button.x - row.x, y: button.y - row.y, width: button.width, rowWidth: row.width, rowHeight: row.height };
  };

  async function ready(page: Page) {
    await expect.poll(() => text(page).isEnabled(), { timeout: 10_000 }).toBe(true);
  }

  it('holds browser speech until recognition ends, then adds it after the typed draft', async () => {
    const { page, close } = await open({ surface: 'capture', model: BROWSER, width: 360 });
    try {
      await ready(page);
      await text(page).fill('Groceries:');
      await page.getByRole('button', { name: 'Voice capture' }).click();
      await panel(page).getByText('Listening…').waitFor();
      const cancelWhileListening = await cancelInRow(page);
      await page.evaluate(() => window.voiceFixture.say(0, 'milk'));
      await page.waitForTimeout(100);
      expect(await text(page).inputValue()).toBe('Groceries:');

      await panel(page).getByRole('button', { name: 'Stop', exact: true }).click();
      await panel(page).getByRole('status').filter({ hasText: 'Transcribing…' }).waitFor({ timeout: 300 });
      expect(await cancelInRow(page)).toEqual(cancelWhileListening);
      expect(await panel(page).getByRole('button', { name: 'Stop', exact: true }).isDisabled()).toBe(true);
      expect(await page.getByRole('button', { name: 'Capture', exact: true }).isDisabled()).toBe(true);
      await page.evaluate(() => window.voiceFixture.say(1, 'eggs'));
      expect(await text(page).inputValue()).toBe('Groceries:');

      await page.evaluate(() => window.voiceFixture.end());
      await expect.poll(() => text(page).inputValue()).toBe('Groceries: milk eggs');
      await panel(page).waitFor({ state: 'detached' });
      // The row fits a narrow phone: nothing past the dialog's edge.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
    } finally { await close(); }
  });

  it('keeps a canceled Parakeet transcript out of the draft, during the flush and while waiting', async () => {
    const { page, held, close } = await open({ surface: 'capture', model: PARAKEET, width: 360 });
    try {
      await ready(page);
      await text(page).fill('Note to self');
      await page.getByRole('button', { name: 'Voice capture' }).click();
      await panel(page).getByRole('button', { name: 'Stop', exact: true }).click();
      // Transcribing straight away, inside the recorder's flush.
      await panel(page).getByText('Transcribing…').waitFor({ timeout: 300 });
      const right = await box(cancel(page));
      expect(right.x + right.width).toBeLessThanOrEqual(360);
      await expect.poll(() => held.length).toBe(1);
      expect(await panel(page).getByText('Transcribing…').isVisible()).toBe(true);

      await cancel(page).click();
      await panel(page).waitFor({ state: 'detached' });
      await answer(held[0]!, 'should not appear');
      await page.waitForTimeout(300);
      expect(await text(page).inputValue()).toBe('Note to self');

      // The next one goes through, after what's typed.
      await page.getByRole('button', { name: 'Voice capture' }).click();
      await panel(page).getByRole('button', { name: 'Stop', exact: true }).click();
      await expect.poll(() => held.length).toBe(2);
      await answer(held[1]!, 'pick up the dry cleaning');
      await expect.poll(() => text(page).inputValue()).toBe('Note to self pick up the dry cleaning');
    } finally { await close(); }
  });

  it('still has a recording it said was kept after it’s closed and opened again', async () => {
    const { page, held, close } = await open({ surface: 'capture', model: PARAKEET });
    try {
      await ready(page);
      await page.getByRole('button', { name: 'Voice capture' }).click();
      await panel(page).getByRole('button', { name: 'Stop', exact: true }).click();
      await expect.poll(() => held.length).toBe(1);
      await held[0]!.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Speech recognition is busy."}' });
      const failed = page.locator('[data-voice-failed]');
      await failed.waitFor();
      await page.keyboard.press('Escape');
      await failed.waitFor({ state: 'detached' });
      await page.evaluate(() => window.voiceFixture.capture(true));
      await failed.getByRole('button', { name: 'Try again' }).click();
      await expect.poll(() => held.length).toBe(2);
      // Closed again while it's on its way: the words are there when it's next open.
      await page.keyboard.press('Escape');
      await text(page).waitFor({ state: 'detached' });
      await answer(held[1]!, 'the gate code is on the fridge');
      await page.waitForTimeout(200);
      await page.evaluate(() => window.voiceFixture.capture(true));
      await expect.poll(() => text(page).inputValue()).toBe('the gate code is on the fridge');
    } finally { await close(); }
  });

  it('turns the microphone off however it’s closed, and has the words when it’s next open', async () => {
    const { page, held, close } = await open({ surface: 'capture', model: PARAKEET });
    const microphones = () => page.evaluate(() => window.voiceFixture.microphones());
    try {
      await ready(page);
      let typed = '';
      for (const [at, shut] of [() => page.keyboard.press('Escape'), () => page.evaluate(() => window.voiceFixture.capture(false))].entries()) {
        await page.getByRole('button', { name: 'Voice capture' }).click();
        await expect.poll(microphones).toBe(1);
        await shut();
        await expect.poll(microphones).toBe(0);
        await expect.poll(() => held.length).toBe(at + 1);
        await answer(held[at]!, `thought ${at + 1}`);
        await page.evaluate(() => window.voiceFixture.capture(true));
        await ready(page);
        typed = `${typed} thought ${at + 1}`.trim();
        await expect.poll(() => text(page).inputValue()).toBe(typed);
        expect(await panel(page).count()).toBe(0);
      }
    } finally { await close(); }
  });
});
