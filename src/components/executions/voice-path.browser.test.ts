/** Speaking into the message box and Quick Capture, end to end (fixture: src/test/fixtures/voice-path.ts). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Page } from 'playwright-core';
import { fakeEngine, type FakeEngine } from '@/test/fixtures/speech-engine';
import { toneFile, voiceHome, type VoiceHome } from '@/test/fixtures/voice-path';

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
  sound = toneFile(path.join(root, 'tone.wav'));
  home = await voiceHome({ engineFile: engine.file, stepTimeoutMs: 4_000, models: { [LIVE]: model, [MANY]: model } });
}, 120_000);
afterAll(async () => { await home?.close(); fs.rmSync(root, { recursive: true, force: true }); });
afterEach(() => { engine.behave({ crash: null, hang: null, refuse: null, loadMs: 0, pace: 0, holds: false, says: null }); home.restore(); });

const editor = (page: Page) => page.locator('.ProseMirror');
/** What's in the draft, and so what would be saved or sent. */
const draft = (page: Page) => page.evaluate(() => (document.querySelector('.ProseMirror') as HTMLElement & { editor: { state: { doc: { textContent: string } } } }).editor.state.doc.textContent);
/** Selects some of the draft, as a double click or a drag does. */
const select = async (page: Page, text: string) => {
  await page.evaluate((text) => {
    const { editor } = document.querySelector('.ProseMirror') as HTMLElement & { editor: { state: { doc: { textContent: string } }; view: { focus(): void }; commands: { setTextSelection(range: { from: number; to: number }): void } } };
    const at = editor.state.doc.textContent.indexOf(text) + 1;
    editor.view.focus();
    editor.commands.setTextSelection({ from: at, to: at + text.length });
  }, text);
  await page.waitForFunction((text) => getSelection()?.toString() === text, text);
};
/** The keyboard goes to the box as its shortcut does it, with the caret where the box had it. The editor may put that back a moment later. */
const focus = async (page: Page) => {
  await page.evaluate(() => (document.querySelector('.ProseMirror') as HTMLElement & { editor: { view: { focus(): void } } }).editor.view.focus());
  await page.waitForTimeout(60);
  await page.waitForFunction(() => {
    const { view, state } = (document.querySelector('.ProseMirror') as HTMLElement & { editor: { view: { posAtDOM(node: Node, offset: number): number }; state: { selection: { head: number } } } }).editor;
    const { focusNode, focusOffset } = getSelection()!;
    return focusNode && view.posAtDOM(focusNode, focusOffset) === state.selection.head;
  });
};
const sent = (page: Page) => page.evaluate(() => window.voicePath.sent);
const mic = (page: Page) => page.getByRole('button', { name: 'Voice input', exact: true });
const stop = (page: Page) => page.getByRole('button', { name: 'Stop recording', exact: true });
const cancel = (page: Page) => page.getByRole('button', { name: 'Cancel', exact: true });
const slow = { timeout: 15_000 };
/** The last reading hears the start another way, and ends in a full stop as the first sentence does. */
const SENTENCES = { live: 'Okay, meet Jon. Hurry. Then. Home. Again. Bye.', whole: 'Okay meet Jon. Hurry. Then. Home. Again. Bye.' };

describe('the message box', () => {
  it('puts words in the draft as they’re spoken, around what the person types', async () => {
    const { page, context } = await home.open({ model: LIVE, autoSend: false, sound });
    try {
      await editor(page).click();
      await page.keyboard.type('Please');
      await mic(page).click();
      await expect.poll(() => draft(page), slow).toMatch(/^Please one two/);
      // The caret goes along, so typing goes on after them, and the next words after that.
      await focus(page);
      await page.keyboard.type(', thanks');
      await expect.poll(() => draft(page), slow).toMatch(/^Please one two( three)?, thanks( three)? four/);
      await stop(page).click();
      await mic(page).waitFor(slow);
      expect(await draft(page)).toMatch(/^Please one two( three)?, thanks( three)? four( five)?( six)?$/);
      expect(await sent(page)).toEqual([]);
      // One undo takes back what was said, and only that.
      await focus(page);
      await page.keyboard.press('ControlOrMeta+z');
      expect(await draft(page)).toBe('Please, thanks');
    } finally { await context.close(); }
  }, 40_000);

  it('keeps a word that’s corrected while more is being said, through the finished text', async () => {
    const { page, context } = await home.open({ model: LIVE, autoSend: false, sound });
    try {
      await mic(page).click();
      await expect.poll(() => draft(page), slow).toMatch(/^one two three/);
      await select(page, 'two');
      // Slowly, with words coming in between.
      await page.keyboard.type('twenty-two', { delay: 250 });
      await expect.poll(() => draft(page), slow).toMatch(/^one twenty-two three four five/);
      await stop(page).click();
      await mic(page).waitFor(slow);
      expect(await draft(page)).toMatch(/^one twenty-two three four five( six)?( seven)?( eight)?$/);
    } finally { await context.close(); }
  }, 40_000);

  it('keeps everything said after a corrected word when the connection drops', async () => {
    engine.behave({ says: SENTENCES });
    const { page, context } = await home.open({ model: LIVE, sound });
    try {
      await mic(page).click();
      await expect.poll(() => draft(page), slow).toBe('Okay, meet Jon.');
      home.cut();
      await page.getByText('Still recording. The rest of your words come when you stop.').waitFor(slow);
      await select(page, 'Jon');
      await page.keyboard.type('John');
      await page.waitForTimeout(2_000);
      await stop(page).click();
      await expect.poll(() => sent(page), slow).toEqual([{ text: expect.stringMatching(/^Okay meet John\. Hurry\./), viaVoice: true }]);
    } finally { await context.close(); }
  }, 40_000);

  it('leaves sending to someone who’s fixing a word after they stopped, until they press Enter', async () => {
    engine.behave({ says: SENTENCES });
    const { page, context } = await home.open({ model: LIVE, sound });
    try {
      for (const enter of ['before', 'after']) {
        await mic(page).click();
        await expect.poll(() => draft(page), slow).toMatch(/^Okay, meet Jon\./);
        engine.behave({ holds: true });
        await stop(page).click();
        await page.locator('[data-voice-transcribing]').waitFor();
        await editor(page).click();
        await select(page, 'Jon');
        await page.keyboard.type('Jona');
        // It's settled as they type, and doesn't go with half a name in it.
        if (enter === 'after') { engine.behave({ holds: false }); await mic(page).waitFor(slow); await page.waitForTimeout(300); expect(await sent(page)).toHaveLength(1); }
        await page.keyboard.type('than');
        await page.keyboard.press('Enter');
        engine.behave({ holds: false });
        await expect.poll(async () => (await sent(page)).length, slow).toBe(enter === 'before' ? 1 : 2);
        expect((await sent(page)).at(-1)).toMatchObject({ text: expect.stringMatching(/^Okay meet Jonathan\./) });
      }
    } finally { await context.close(); }
  }, 60_000);

  it('leaves sending to someone who goes back into the box after they stopped, by hand or by keyboard', async () => {
    engine.behave({ says: SENTENCES });
    const { page, context } = await home.open({ model: LIVE, sound });
    try {
      // Undo goes first, with nothing before it to take back.
      const keys = { undo: 'ControlOrMeta+z', tap: null, erase: 'Backspace', cut: 'ControlOrMeta+x', move: 'ArrowLeft', break: 'Shift+Enter' };
      for (const [how, key] of Object.entries(keys)) {
        await mic(page).click();
        await expect.poll(() => draft(page), slow).toMatch(/^Okay, meet Jon\./);
        if (how === 'erase' || how === 'cut') await select(page, 'Jon');
        engine.behave({ holds: true });
        await stop(page).click();
        await page.locator('[data-voice-transcribing]').waitFor();
        if (key) { await focus(page); await page.keyboard.press(key); } else await editor(page).click();
        engine.behave({ holds: false });
        await mic(page).waitFor(slow);
        await page.waitForTimeout(300);
        expect(await sent(page), how).toEqual([]);
        expect(await draft(page), how).toMatch(how === 'erase' || how === 'cut' ? /^Okay meet ?\./ : /^Okay meet Jon\./);
        await editor(page).click();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.press('Backspace');
      }
    } finally { await context.close(); }
  }, 90_000);

  it('sends the whole box once when the person stops, with everything that was said', async () => {
    const { page, context } = await home.open({ model: LIVE, sound });
    try {
      await editor(page).click();
      await page.keyboard.type('Remember:');
      await mic(page).click();
      await expect.poll(() => draft(page), slow).toMatch(/^Remember: one two/);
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
      await expect.poll(() => draft(page), slow).toMatch(/^one/);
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
      expect(await draft(page)).toBe('Mine');
      await cancel(page).click();
      await mic(page).waitFor();
      await page.waitForTimeout(3_000);
      expect(await draft(page)).toBe('Mine');
      expect(await sent(page)).toEqual([]);

      await useOther();
      await mic(page).click();
      await expect.poll(() => draft(page), slow).toMatch(/^Mine one two three/);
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
      await expect.poll(() => draft(page), slow).toMatch(/^Mine one/);
      await cancel(page).click();
      expect(await draft(page)).toBe('Mine');
      // Pressed by mistake, it can be taken back.
      await focus(page);
      await page.keyboard.press('ControlOrMeta+z');
      expect(await draft(page)).toMatch(/^Mine one/);
      await page.keyboard.press('ControlOrMeta+Shift+z');
      expect(await draft(page)).toBe('Mine');
      // Finishing: the last pass is slow, and its answer comes too late.
      await mic(page).click();
      await expect.poll(() => draft(page), slow).toMatch(/^Mine one/);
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
      await expect.poll(() => draft(page), slow).toMatch(/^one two/);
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
      await expect.poll(() => draft(page), slow).toMatch(/^one two/);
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
      await expect.poll(() => draft(page), slow).toMatch(/^one/);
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
      await expect.poll(() => draft(page), slow).toMatch(/^one/);
      home.cut(true);
      await page.waitForTimeout(1_200);
      await stop(page).click();
      const failed = page.locator('[data-voice-failed]');
      await failed.waitFor(slow);
      expect(await failed.innerText()).toContain('The rest of your recording is kept');
      expect(await mic(page).isDisabled()).toBe(true);
      expect(await draft(page)).toMatch(/^one/);
      home.restore();
      await failed.getByRole('button', { name: 'Try again' }).click();
      await failed.waitFor({ state: 'detached', ...slow });
      await expect.poll(() => draft(page), slow).toMatch(/^one two( three)?( four)?$/);
      // It waited for them, so they read it before it goes.
      expect(await sent(page)).toEqual([]);
    } finally { await context.close(); }
  }, 40_000);

  it('keeps the words that are there when the rest of a failed recording is let go', async () => {
    const { page, context } = await home.open({ model: LIVE, sound });
    try {
      await mic(page).click();
      await expect.poll(() => draft(page), slow).toMatch(/^one two/);
      home.cut(true);
      await page.waitForTimeout(500);
      await stop(page).click();
      await page.getByRole('button', { name: 'Discard the rest' }).click(slow);
      await expect.poll(() => mic(page).isEnabled()).toBe(true);
      expect(await draft(page)).toMatch(/^one two/);
      expect(await sent(page)).toEqual([]);
    } finally { await context.close(); }
  }, 40_000);

  it('hears two devices at once, and gives each its own words', async () => {
    const [first, other] = await Promise.all([home.open({ model: LIVE, autoSend: false, sound }), home.open({ model: LIVE, autoSend: false, sound, width: 390 })]);
    try {
      await mic(first.page).click();
      await expect.poll(() => draft(first.page), slow).toMatch(/^one two three/);
      await mic(other.page).click();
      await other.page.waitForTimeout(1_500);
      // One is live at a time. The other says its words come at the end.
      expect(await draft(other.page)).toBe('');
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
      await expect.poll(() => draft(page), slow).toMatch(/^Please one two/);
      // The words fall a little behind what's being said, as they do.
      engine.behave({ pace: 800 });
      await page.waitForTimeout(1_500);
      await page.evaluate(() => window.voicePath.chat('chat-two'));
      // Nothing is listening any more, and nothing of it shows up here.
      await mic(page).waitFor();
      await page.waitForTimeout(2_000);
      expect(await draft(page)).toBe('');
      await page.evaluate(() => window.voicePath.chat('chat-one'));
      // Once each, with the ones that weren't in the box yet when it moved on.
      await expect.poll(() => draft(page), slow).toMatch(/^Please one two three/);
      await page.waitForTimeout(500);
      expect(await draft(page)).toMatch(/^Please one two three( four)?( five)?$/);
      expect(await sent(page)).toEqual([]);
    } finally { await context.close(); }
  }, 40_000);

  it('adds all of the rest to a chat that was left, sentences later', async () => {
    engine.behave({ says: SENTENCES });
    const { page, context } = await home.open({ model: LIVE, sound });
    const rest = /^Okay, meet Jon\. Hurry\./;
    try {
      // The connection dropped, so most of it isn't in the box yet.
      await mic(page).click();
      await expect.poll(() => draft(page), slow).toBe('Okay, meet Jon.');
      home.cut();
      await page.waitForTimeout(2_500);
      await page.evaluate(() => window.voicePath.chat('chat-two'));
      await mic(page).waitFor();
      await page.waitForTimeout(1_000);
      await page.evaluate(() => window.voicePath.chat('chat-one'));
      await expect.poll(() => draft(page), slow).toMatch(rest);
      // It failed, and they went elsewhere before trying again.
      // Until it's empty, since right after the click the editor can still have its old selection.
      await expect.poll(async () => {
        await editor(page).click(); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('Backspace');
        return draft(page);
      }, slow).toBe('');
      home.restore();
      await mic(page).click();
      await expect.poll(() => draft(page), slow).toBe('Okay, meet Jon.');
      home.cut(true);
      await page.waitForTimeout(2_500);
      await stop(page).click();
      const failed = page.locator('[data-voice-failed]');
      await failed.waitFor(slow);
      await page.evaluate(() => window.voicePath.chat('chat-two'));
      await failed.waitFor({ state: 'detached' });
      await page.evaluate(() => window.voicePath.chat('chat-one'));
      home.restore();
      await failed.getByRole('button', { name: 'Try again' }).click(slow);
      await expect.poll(() => draft(page), slow).toMatch(rest);
      expect(await sent(page)).toEqual([]);
    } finally { await context.close(); }
  }, 60_000);

  it('puts the words in the draft of a chat left right after Stop', async () => {
    const { page, context } = await home.open({ model: LIVE, sound });
    try {
      await editor(page).click();
      await page.keyboard.type('Please');
      await mic(page).click();
      await expect.poll(() => draft(page), slow).toMatch(/^Please one two/);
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
      expect(await draft(page)).toMatch(/^Please one two( three)?( four)?$/);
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
      expect(await draft(page)).toBe('');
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

  const area = (page: Page) => page.getByRole('textbox', { name: 'Quick capture' });
  const panel = (page: Page) => page.locator('[data-voice-panel]');

  it('puts words in the draft as they’re spoken on a phone, to be corrected and typed after', async () => {
    const { page, context } = await home.open({ surface: 'capture', model: LIVE, sound, width: 390 });
    try {
      const text = area(page);
      await expect.poll(() => text.isEnabled(), slow).toBe(true);
      await text.fill('Groceries:');
      await page.getByRole('button', { name: 'Voice capture' }).click();
      await expect.poll(() => text.inputValue(), slow).toMatch(/^Groceries: one two/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      await text.evaluate((box: HTMLTextAreaElement) => { box.focus(); box.setSelectionRange(box.value.indexOf('one'), box.value.indexOf('one') + 3); });
      await page.keyboard.type('eleven', { delay: 250 });
      await expect.poll(() => text.inputValue(), slow).toMatch(/^Groceries: eleven two three four/);
      // Someone who goes to the end types on after what's there.
      await text.evaluate((box: HTMLTextAreaElement) => box.setSelectionRange(box.value.length, box.value.length));
      await page.keyboard.type(' (big)');
      await expect.poll(() => text.inputValue(), slow).toMatch(/ \(big\).* (six|seven)/);
      await panel(page).getByRole('button', { name: 'Stop', exact: true }).click();
      await panel(page).waitFor({ state: 'detached', ...slow });
      expect(await text.inputValue()).toMatch(/^Groceries: eleven two three four( five)?( six)? \(big\)( five)?( six)?( seven)?( eight)?$/);
    } finally { await context.close(); }
  }, 40_000);

  it('keeps everything said after a corrected word', async () => {
    engine.behave({ says: SENTENCES });
    const { page, context } = await home.open({ surface: 'capture', model: LIVE, sound });
    try {
      const text = area(page);
      await expect.poll(() => text.isEnabled(), slow).toBe(true);
      await page.getByRole('button', { name: 'Voice capture' }).click();
      await expect.poll(() => text.inputValue(), slow).toBe('Okay, meet Jon.');
      home.cut();
      await text.evaluate((box: HTMLTextAreaElement) => { box.focus(); box.setSelectionRange(box.value.indexOf('Jon'), box.value.indexOf('Jon') + 3); });
      await page.keyboard.type('John');
      await page.waitForTimeout(2_000);
      await panel(page).getByRole('button', { name: 'Stop', exact: true }).click();
      await panel(page).waitFor({ state: 'detached', ...slow });
      expect(await text.inputValue()).toMatch(/^Okay meet John\. Hurry\./);
    } finally { await context.close(); }
  }, 40_000);

  it('takes what was said out again on Cancel, and keeps it when it’s stopped', async () => {
    const { page, context } = await home.open({ surface: 'capture', model: LIVE, sound });
    try {
      const text = area(page);
      await expect.poll(() => text.isEnabled(), slow).toBe(true);
      await text.fill('Mine');
      await page.getByRole('button', { name: 'Voice capture' }).click();
      await expect.poll(() => text.inputValue(), slow).toMatch(/^Mine one/);
      await panel(page).getByRole('button', { name: 'Cancel' }).click();
      await panel(page).waitFor({ state: 'detached' });
      expect(await text.inputValue()).toBe('Mine');
      await page.getByRole('button', { name: 'Voice capture' }).click();
      await expect.poll(() => text.inputValue(), slow).toMatch(/^Mine one/);
      await panel(page).getByRole('button', { name: 'Stop', exact: true }).click();
      await panel(page).waitFor({ state: 'detached', ...slow });
      expect(await text.inputValue()).toMatch(/^Mine one( two)?( three)?$/);
    } finally { await context.close(); }
  }, 40_000);
});
