/** Speaking into the message box and Quick Capture, end to end (fixture: src/test/fixtures/voice-path.ts). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Page } from 'playwright-core';
import { fakeEngine, type FakeEngine } from '@/test/fixtures/speech-engine';
import { voiceHome, type VoiceHome } from '@/test/fixtures/voice-path';

const LIVE = 'local/parakeet-unified-en-0.6b';
const MANY = 'local/parakeet-tdt-0.6b-v3';
vi.mock('@/lib/stt/managed/model', async (original) => {
  const real = await original<typeof import('@/lib/stt/managed/model')>();
  return { ...real, SPEECH_MODELS: Object.fromEntries(Object.entries(real.SPEECH_MODELS).map(([id, model]) => [id, { ...model, file: { ...model.file, size: 5 } }])) };
});

let root: string;
let engine: FakeEngine;
let home: VoiceHome;
let sound: string;
beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-voice-path-files-'));
  engine = fakeEngine(path.join(root, 'engine'));
  engine.behave({ count: true });
  const model = path.join(root, 'model'); fs.writeFileSync(model, 'model');
  // A tone, a minute long, so the microphone always has something to say.
  sound = path.join(root, 'tone.wav');
  const rate = 48_000;
  const file = Buffer.alloc(44 + 60 * rate * 2);
  file.write('RIFF', 0); file.writeUInt32LE(file.length - 8, 4); file.write('WAVEfmt ', 8); file.writeUInt32LE(16, 16); file.writeUInt16LE(1, 20); file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24); file.writeUInt32LE(rate * 2, 28); file.writeUInt16LE(2, 32); file.writeUInt16LE(16, 34); file.write('data', 36); file.writeUInt32LE(file.length - 44, 40);
  for (let i = 0; i < 60 * rate; i++) file.writeInt16LE(Math.round(8_000 * Math.sin((2 * Math.PI * 300 * i) / rate)), 44 + i * 2);
  fs.writeFileSync(sound, file);
  home = await voiceHome({ engineFile: engine.file, stepTimeoutMs: 4_000, models: { [LIVE]: model, [MANY]: model } });
}, 120_000);
afterAll(async () => { await home?.close(); fs.rmSync(root, { recursive: true, force: true }); });
afterEach(() => { engine.behave({ crash: null, hang: null, refuse: null, loadMs: 0, pace: 0 }); home.restore(); });

const editor = (page: Page) => page.locator('.ProseMirror');
/** What's in the draft, without the words still being spoken beside it. */
const draft = (page: Page) => page.evaluate(() => (document.querySelector('.ProseMirror') as HTMLElement & { editor: { state: { doc: { textContent: string } } } }).editor.state.doc.textContent);
const words = (page: Page) => page.locator('[data-voice-words]');
const spoken = async (page: Page) => (await words(page).count()) ? (await words(page).innerText()).trim() : '';
const sent = (page: Page) => page.evaluate(() => window.voicePath.sent);
const mic = (page: Page) => page.getByRole('button', { name: 'Voice input', exact: true });
const stop = (page: Page) => page.getByRole('button', { name: 'Stop recording', exact: true });
const cancel = (page: Page) => page.getByRole('button', { name: 'Cancel', exact: true });
const slow = { timeout: 15_000 };

describe('the message box', () => {
  it('shows words as they’re spoken while the person types, then puts the finished text in its place, once', async () => {
    const { page, context } = await home.open({ model: LIVE, autoSend: false, sound });
    try {
      await editor(page).click();
      await page.keyboard.type('Please');
      await mic(page).click();
      await expect.poll(() => spoken(page), slow).toMatch(/^one two/);
      // Beside the draft, not in it: nothing tentative can be saved or sent.
      expect(await draft(page)).toBe('Please');
      expect(await editor(page).innerText()).toMatch(/^Please one two/);
      await editor(page).focus();
      await page.keyboard.type(', thanks');
      expect(await draft(page)).toBe('Please, thanks');
      await expect.poll(() => spoken(page), slow).toMatch(/^one two three/);
      expect(await editor(page).innerText()).toMatch(/^Please one two three.*, thanks$/);
      await stop(page).click();
      await mic(page).waitFor(slow);
      await expect.poll(() => draft(page)).toMatch(/^Please one two three( four)?( five)?, thanks$/);
      expect(await words(page).count()).toBe(0);
      expect(await sent(page)).toEqual([]);
      // One undo takes back what was said, and only that.
      await editor(page).focus();
      await page.keyboard.press('ControlOrMeta+z');
      expect(await draft(page)).toBe('Please, thanks');
    } finally { await context.close(); }
  }, 40_000);

  it('sends the whole box once when the person stops, with everything that was said', async () => {
    const { page, context } = await home.open({ model: LIVE, sound });
    try {
      await editor(page).click();
      await page.keyboard.type('Remember:');
      await mic(page).click();
      await expect.poll(() => spoken(page), slow).toMatch(/^one two/);
      expect(await sent(page)).toEqual([]);
      await stop(page).click();
      await expect.poll(() => sent(page), slow).toEqual([{ text: expect.stringMatching(/^Remember: one two( three)?( four)?$/), viaVoice: true }]);
      expect(await draft(page)).toBe('');
      await page.waitForTimeout(500);
      expect(await sent(page)).toHaveLength(1);
    } finally { await context.close(); }
  }, 40_000);

  it('ends and sends on Enter, even with auto-send off', async () => {
    const { page, context } = await home.open({ model: LIVE, autoSend: false, sound });
    try {
      await editor(page).click();
      await mic(page).click();
      await expect.poll(() => spoken(page), slow).toMatch(/^one/);
      await editor(page).press('Enter');
      await expect.poll(() => sent(page), slow).toEqual([{ text: expect.stringMatching(/^one( two)?( three)?$/), viaVoice: true }]);
    } finally { await context.close(); }
  }, 40_000);

  it('loses nothing said while the model loads, and nothing arrives when that’s canceled', async () => {
    const useOther = () => home.speech.transcribe(new Blob([fs.readFileSync(sound).subarray(0, 44 + 96_000)]), MANY);
    const loads = () => engine.log().filter((line) => line.startsWith('load')).length;
    // The other model was used last, so this one has to load first.
    await useOther();
    engine.behave({ loadMs: 2_500 });
    const before = loads();
    const { page, context } = await home.open({ model: LIVE, sound });
    try {
      await editor(page).click();
      await page.keyboard.type('Mine');
      await mic(page).click();
      await expect.poll(loads, slow).toBe(before + 1);
      await page.waitForTimeout(500);
      expect(await spoken(page)).toBe('');
      await cancel(page).click();
      await mic(page).waitFor();
      await page.waitForTimeout(3_000);
      expect(await draft(page)).toBe('Mine');
      expect(await sent(page)).toEqual([]);

      await useOther();
      await mic(page).click();
      await expect.poll(() => spoken(page), slow).toMatch(/^one two three/);
      await stop(page).click();
      await expect.poll(() => sent(page), slow).toEqual([{ text: expect.stringMatching(/^Mine one two three/), viaVoice: true }]);
    } finally { await context.close(); }
  }, 60_000);

  it('leaves the draft alone when it’s canceled while speaking or finishing', async () => {
    const { page, context } = await home.open({ model: LIVE, sound });
    try {
      await editor(page).click();
      await page.keyboard.type('Mine');
      // Speaking.
      await mic(page).click();
      await expect.poll(() => spoken(page), slow).toMatch(/^one/);
      await cancel(page).click();
      expect(await words(page).count()).toBe(0);
      // Finishing: the last pass is slow, and its answer comes too late.
      await mic(page).click();
      await expect.poll(() => spoken(page), slow).toMatch(/^one/);
      engine.behave({ pace: 800 });
      await stop(page).click();
      await page.locator('[data-voice-transcribing]').waitFor();
      await cancel(page).click();
      await page.waitForTimeout(2_500);
      expect(await draft(page)).toBe('Mine');
      expect(await sent(page)).toEqual([]);
    } finally { await context.close(); }
  }, 60_000);

  it('loses nothing when the speech helper crashes partway', async () => {
    const { page, context } = await home.open({ model: LIVE, autoSend: false, sound });
    try {
      await mic(page).click();
      await expect.poll(() => spoken(page), slow).toMatch(/^one two/);
      engine.behave({ crash: 'feed' });
      await page.waitForTimeout(1_500);
      engine.behave({ crash: null });
      await stop(page).click();
      await expect.poll(() => draft(page), slow).toMatch(/^one two three/);
    } finally { await context.close(); }
  }, 40_000);

  it('loses nothing when the speech helper gets stuck partway', async () => {
    const { page, context } = await home.open({ model: LIVE, autoSend: false, sound });
    try {
      await mic(page).click();
      await expect.poll(() => spoken(page), slow).toMatch(/^one two/);
      const before = engine.log().length;
      engine.behave({ hang: 'feed' });
      await expect.poll(() => engine.log().slice(before).some((line) => line.startsWith('feed')), slow).toBe(true);
      engine.behave({ hang: null });
      await page.waitForTimeout(1_500);
      await stop(page).click();
      // Four seconds until it's given up on, then a new one reads the whole recording.
      await expect.poll(() => draft(page), slow).toMatch(/^one two three/);
      expect(engine.log().slice(before).some((line) => line.startsWith('load'))).toBe(true);
    } finally { await context.close(); }
  }, 40_000);

  it('goes on recording when the connection drops, and sends the whole recording at the end', async () => {
    const { page, context } = await home.open({ model: LIVE, autoSend: false, sound });
    try {
      await mic(page).click();
      await expect.poll(() => spoken(page), slow).toMatch(/^one/);
      home.cut();
      // The words stop where they were, so it says why.
      await page.getByText('Still recording. The rest of your words come when you stop.').waitFor(slow);
      await page.waitForTimeout(2_000);
      expect(await stop(page).isVisible()).toBe(true);
      await stop(page).click();
      await expect.poll(() => draft(page), slow).toMatch(/^one two three/);
    } finally { await context.close(); }
  }, 40_000);

  it('keeps the recording when the Home can’t be reached, until the person tries again', async () => {
    const { page, context } = await home.open({ model: LIVE, sound });
    try {
      await mic(page).click();
      await expect.poll(() => spoken(page), slow).toMatch(/^one/);
      home.cut(true);
      await page.waitForTimeout(500);
      await stop(page).click();
      const failed = page.locator('[data-voice-failed]');
      await failed.waitFor(slow);
      expect(await failed.innerText()).toContain('Your recording is kept');
      expect(await mic(page).isDisabled()).toBe(true);
      expect(await draft(page)).toBe('');
      home.restore();
      await failed.getByRole('button', { name: 'Try again' }).click();
      await expect.poll(() => draft(page), slow).toMatch(/^one/);
      await failed.waitFor({ state: 'detached' });
      // It waited for them, so they read it before it goes.
      expect(await sent(page)).toEqual([]);
    } finally { await context.close(); }
  }, 40_000);

  it('hears two devices at once, and gives each its own words', async () => {
    const [first, other] = await Promise.all([home.open({ model: LIVE, autoSend: false, sound }), home.open({ model: LIVE, autoSend: false, sound, width: 390 })]);
    try {
      await mic(first.page).click();
      await expect.poll(() => spoken(first.page), slow).toMatch(/^one two three/);
      await mic(other.page).click();
      await other.page.waitForTimeout(1_500);
      // One is live at a time. The other says its words come at the end.
      expect(await spoken(other.page)).toBe('');
      expect(await editor(other.page).locator('p').first().getAttribute('data-placeholder')).toBe('Your words appear here when you stop');
      await stop(other.page).click();
      await stop(first.page).click();
      await expect.poll(() => draft(first.page), slow).toMatch(/^one two three four/);
      await expect.poll(() => draft(other.page), slow).toMatch(/^one( two)?( three)?$/);
    } finally { await first.context.close(); await other.context.close(); }
  }, 60_000);

  it('ends a recording when the box moves to another chat, and keeps the words in the first one', async () => {
    const { page, context } = await home.open({ model: LIVE, sound });
    try {
      await editor(page).click();
      await page.keyboard.type('Please');
      await mic(page).click();
      await expect.poll(() => spoken(page), slow).toMatch(/^one two/);
      await page.evaluate(() => window.voicePath.chat('chat-two'));
      // Nothing is listening any more, and nothing of it shows up here.
      await mic(page).waitFor();
      await page.waitForTimeout(2_000);
      expect(await draft(page)).toBe('');
      expect(await spoken(page)).toBe('');
      await page.evaluate(() => window.voicePath.chat('chat-one'));
      await expect.poll(() => draft(page), slow).toMatch(/^Please one two/);
      await page.waitForTimeout(500);
      expect((await draft(page)).match(/one/g)).toHaveLength(1);
      expect(await sent(page)).toEqual([]);
    } finally { await context.close(); }
  }, 40_000);

  it('puts the words in the draft of a chat left right after Stop', async () => {
    const { page, context } = await home.open({ model: LIVE, sound });
    try {
      await editor(page).click();
      await page.keyboard.type('Please');
      await mic(page).click();
      await expect.poll(() => spoken(page), slow).toMatch(/^one two/);
      await stop(page).click();
      await page.evaluate(() => window.voicePath.chat('chat-two'));
      await mic(page).waitFor();
      await editor(page).click();
      await page.keyboard.type('Elsewhere');
      await page.waitForTimeout(2_000);
      expect(await draft(page)).toBe('Elsewhere');
      await page.evaluate(() => window.voicePath.chat('chat-one'));
      await expect.poll(() => draft(page), slow).toMatch(/^Please one two/);
      await page.waitForTimeout(500);
      expect((await draft(page)).match(/one/g)).toHaveLength(1);
      // Auto-send is on, and still nothing goes that they haven't seen.
      expect(await sent(page)).toEqual([]);
    } finally { await context.close(); }
  }, 40_000);

  it('waits for the end with a model that can’t show words as they come', async () => {
    const { page, context } = await home.open({ model: MANY, autoSend: false, sound });
    try {
      await mic(page).click();
      // It says so from the start, or it would look like nothing is being heard.
      await page.getByText('Recording. Your words come when you stop.').waitFor(slow);
      await page.waitForTimeout(2_300);
      expect(await spoken(page)).toBe('');
      await stop(page).click();
      await expect.poll(() => draft(page), slow).toMatch(/^one two/);
    } finally { await context.close(); }
  }, 40_000);
});

describe('Quick Capture', () => {
  it('says when the words come only at the end', async () => {
    const { page, context } = await home.open({ surface: 'capture', model: MANY, sound });
    try {
      await expect.poll(() => page.getByRole('textbox', { name: 'Quick capture' }).isEnabled(), slow).toBe(true);
      await page.getByRole('button', { name: 'Voice capture' }).click();
      await page.getByText('Recording. Your words come when you stop.').waitFor(slow);
    } finally { await context.close(); }
  }, 40_000);

  it('shows words under the draft on a phone, then adds the finished text after it', async () => {
    const { page, context } = await home.open({ surface: 'capture', model: LIVE, sound, width: 390 });
    try {
      const text = page.getByRole('textbox', { name: 'Quick capture' });
      await expect.poll(() => text.isEnabled(), slow).toBe(true);
      await text.fill('Groceries:');
      await page.getByRole('button', { name: 'Voice capture' }).click();
      await expect.poll(() => spoken(page), slow).toMatch(/^one two/);
      expect(await text.inputValue()).toBe('Groceries:');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      await page.locator('[data-voice-panel]').getByRole('button', { name: 'Stop', exact: true }).click();
      await expect.poll(() => text.inputValue(), slow).toMatch(/^Groceries: one two/);
      expect(await words(page).count()).toBe(0);
    } finally { await context.close(); }
  }, 40_000);
});
