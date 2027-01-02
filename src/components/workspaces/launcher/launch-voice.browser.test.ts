/**
 * Speaking the first message of a new chat. The real launcher, editor and
 * voice hook, with a played microphone (`fake-voice.ts`), synthetic agents and
 * a recorded start (`new-chat.ts`). The words follow the same rules as in a
 * chat (`use-spoken-draft.ts`, tested in voice-path and voice-feedback). Here:
 * that they start a chat once there's an agent for it, and are never lost.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page, Route } from 'playwright-core';
import type {} from '@/test/fixtures/fake-voice';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';
import { newChatFixture } from '@/test/fixtures/new-chat';

let fixture: Awaited<ReturnType<typeof newChatFixture>>;
beforeAll(async () => { fixture = await newChatFixture(`import './src/test/fixtures/fake-voice';`); }, 120_000);
afterAll(async () => { await fixture?.close(); });

const BROWSER = 'web/speech-recognition';
const GROQ = 'groq/whisper-large-v3-turbo';
type Seed = { workspaceId: string | null; pullRequest?: { url: string; repo: string; number: number } };
type Setup = { voice?: string; autoSend?: boolean; width?: number; agent?: string | null; local?: unknown; seed?: Seed; query?: string };

/** New chat, open on a phone or a computer. `agent: null` opens it with none picked, as the + does. */
async function open({ voice = BROWSER, autoSend = true, width = 390, agent = 'roast', local, seed = { workspaceId: agent }, query = '' }: Setup = {}) {
  const phone = width < 768;
  const context = await fixture.browser.newContext({ viewport: { width, height: 800 }, hasTouch: phone, isMobile: phone });
  const page = await context.newPage();
  testTimeouts(page, 6_000);
  const held: Route[] = [];
  const ready = { available: true, configured: true };
  await page.route('**/api/trpc/**', (route) => route.fulfill({ status: 404, json: {} }));
  await page.route('**/api/trpc/transcribe.status?*', (route) => route.fulfill({ json: { result: { data: { providers: { local: local ?? ready, groq: ready, web: ready } } } } }));
  await page.route('**/api/transcribe', (route) => { held.push(route); });
  await page.goto(`${fixture.url}/?voice=${voice}&autoSend=${autoSend ? 1 : 0}${query}`);
  await page.waitForFunction(() => 'openLauncher' in window);
  await launcher(page, seed);
  return { page, held, close: () => context.close() };
}
const launcher = async (page: Page, seed: Seed) => {
  await page.evaluate((seed) => (window as unknown as { openLauncher(seed: Seed): void }).openLauncher(seed), seed);
  await editor(page).waitFor();
};

const editor = (page: Page) => page.locator('.ri-launch-dialog .ProseMirror[contenteditable="true"]');
const button = (page: Page, name: string | RegExp) => page.locator('.ri-launch-dialog').getByRole('button', { name, exact: true });
const mic = (page: Page) => button(page, 'Voice input');
const stop = (page: Page) => button(page, 'Stop recording');
const started = (page: Page) => page.evaluate(() => {
  const input = (window as unknown as { started?: { workspaceId: string; message: { content: string } | null } }).started;
  return input ? { agent: input.workspaceId, text: input.message?.content } : null;
});
const starts = (page: Page) => page.evaluate(() => (window as unknown as { starts?: unknown[] }).starts?.length ?? 0);
/** The list of agents, opened from the one that's picked. */
const agents = async (page: Page, picked: string) => {
  await button(page, picked).click();
  await page.getByRole('option', { name: /Household/ }).waitFor();
};
const pick = (page: Page, name: RegExp) => page.getByRole('option', { name }).click();
/** Long enough for a start that shouldn't happen to have happened. */
const settle = (page: Page) => page.waitForTimeout(500);
/** The browser hears this, and finishes once the person has stopped. */
const hear = (page: Page, text: string) => page.evaluate((text) => window.voiceFixture.say(0, text), text);
const finish = (page: Page) => page.evaluate(() => window.voiceFixture.end());
const center = async (page: Page, name: string) => {
  const { x, y, width, height } = (await button(page, name).boundingBox())!;
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
};

describe('speaking in New chat', () => {
  it('starts the chat with what was said, and what was typed, once the person stops', async () => {
    const { page, close } = await open();
    try {
      await editor(page).tap();
      await page.keyboard.type('Today:');
      await mic(page).tap();
      await stop(page).waitFor();
      await hear(page, 'call the roaster');
      expect(await started(page)).toBeNull();
      await stop(page).tap();
      await finish(page);
      await expect.poll(() => started(page)).toEqual({ agent: 'roast', text: 'Today: call the roaster' });
      expect(await page.evaluate(() => (window as unknown as { opened?: string }).opened)).toBe('chat-1');
    } finally { await close(); }
  }, 30_000);

  it('asks for an agent when there’s none, with the words still in the box', async () => {
    const { page, close } = await open({ agent: null });
    try {
      await mic(page).tap();
      await stop(page).waitFor();
      await hear(page, 'plan the week');
      await stop(page).tap();
      await finish(page);
      await page.getByRole('option', { name: /Household/ }).tap();
      expect(await started(page)).toBeNull();
      expect(await editor(page).innerText()).toBe('plan the week');
      await button(page, /^Start/).tap();
      await expect.poll(() => started(page)).toEqual({ agent: 'home', text: 'plan the week' });
    } finally { await close(); }
  }, 30_000);

  it('leaves the words to be read with auto-send off, until Start', async () => {
    const { page, close } = await open({ autoSend: false });
    try {
      await mic(page).tap();
      await stop(page).waitFor();
      await hear(page, 'sweep the floor');
      await stop(page).tap();
      await finish(page);
      await expect.poll(() => editor(page).innerText()).toBe('sweep the floor');
      await mic(page).waitFor();
      expect(await started(page)).toBeNull();
      await button(page, /^Start/).tap();
      await expect.poll(() => started(page)).toEqual({ agent: 'roast', text: 'sweep the floor' });
    } finally { await close(); }
  }, 30_000);

  it.each([390, 1280])('ends the recording and starts from Start, waiting for the last words (%ipx)', async (width) => {
    const { page, close } = await open({ autoSend: false, width });
    try {
      await mic(page).click();
      await stop(page).waitFor();
      // Nothing to open on its own until the words are in.
      expect(await button(page, 'Open').isDisabled()).toBe(true);
      await button(page, /^Start/).click();
      await page.locator('.ri-launch-dialog [data-voice-transcribing]').waitFor();
      expect(await started(page)).toBeNull();
      await hear(page, 'order more filters');
      await finish(page);
      await expect.poll(() => started(page)).toEqual({ agent: 'roast', text: 'order more filters' });
    } finally { await close(); }
  }, 30_000);

  it.each([
    ['from the +', { workspaceId: null }, ''],
    ['from the + in a Home', { workspaceId: null }, '&home=home-1'],
    ['from a pull request in a Home', { workspaceId: 'roast', pullRequest: { url: 'https://github.com/example/roast/pull/7', repo: 'example/roast', number: 7 } }, '&home=home-1'],
  ] satisfies [string, Seed, string][])('turns the microphone off when it’s closed, and has the words when it opens again (%s)', async (_from, seed, query) => {
    const { page, held, close } = await open({ voice: GROQ, seed, query });
    try {
      await editor(page).tap();
      await page.keyboard.type('Idea:');
      await mic(page).tap();
      await stop(page).waitFor();
      expect(await page.evaluate(() => window.voiceFixture.microphones())).toBe(1);
      await button(page, 'Close').tap();
      await editor(page).waitFor({ state: 'detached' });
      await expect.poll(() => page.evaluate(() => window.voiceFixture.microphones())).toBe(0);
      await expect.poll(() => held.length).toBe(1);
      await held[0]!.fulfill({ json: { text: 'a tasting menu' } });
      await expect.poll(() => page.evaluate(() => Object.values(localStorage).some((value) => String(value).includes('a tasting menu')))).toBe(true);
      await launcher(page, seed);
      await expect.poll(() => editor(page).innerText()).toBe('Idea: a tasting menu');
      expect(await started(page)).toBeNull();
    } finally { await close(); }
  }, 30_000);

  describe('with the words still on their way', () => {
    /** Spoken and stopped, or sent with Start, and not text yet. */
    async function waiting(setup: Setup, end: 'Stop recording' | 'Start' = 'Stop recording') {
      const opened = await open({ voice: GROQ, ...setup });
      const { page, held } = opened;
      await mic(page).click();
      await stop(page).waitFor();
      await button(page, end === 'Start' ? /^Start/ : end).click();
      await expect.poll(() => held.length).toBe(1);
      return { ...opened, arrive: () => held[0]!.fulfill({ json: { text: 'order the beans' } }) };
    }
    /** The words are in the box, and nothing has started until Start is pressed. */
    async function startsOnlyByHand(page: Page, agent: string) {
      await expect.poll(() => editor(page).innerText()).toBe('order the beans');
      await settle(page);
      expect(await starts(page)).toBe(0);
      await button(page, /^Start/).click();
      await expect.poll(() => started(page)).toEqual({ agent, text: 'order the beans' });
      expect(await starts(page)).toBe(1);
    }

    it.each([390, 1280])('waits for Start when an agent is picked meanwhile (%ipx)', async (width) => {
      const { page, arrive, close } = await waiting({ agent: null, width });
      try {
        await agents(page, 'Pick an agent');
        await pick(page, /Household/);
        await arrive();
        await startsOnlyByHand(page, 'home');
      } finally { await close(); }
    }, 30_000);

    it('doesn’t start with the old agent while another is being chosen', async () => {
      const { page, arrive, close } = await waiting({});
      try {
        await agents(page, 'Roast lab');
        await arrive();
        await settle(page);
        expect(await starts(page)).toBe(0);
        await pick(page, /Roast lab/);
        await startsOnlyByHand(page, 'roast');
      } finally { await close(); }
    }, 30_000);

    it('waits for Start again when the agent changes after Start', async () => {
      const { page, held, close } = await open({ voice: GROQ, autoSend: false, agent: null });
      try {
        await agents(page, 'Pick an agent');
        await pick(page, /Roast lab/);
        await mic(page).click();
        await stop(page).waitFor();
        await button(page, /^Start/).click();
        await expect.poll(() => held.length).toBe(1);
        await agents(page, 'Roast lab');
        await pick(page, /Household/);
        await held[0]!.fulfill({ json: { text: 'order the beans' } });
        await startsOnlyByHand(page, 'home');
      } finally { await close(); }
    }, 30_000);

    it('waits for Start when Browse is opened from the keyboard', async () => {
      const { page, held, close } = await open({ voice: GROQ, width: 1280 });
      try {
        await mic(page).click();
        await stop(page).waitFor();
        await editor(page).focus();
        await page.keyboard.press('Enter');
        await expect.poll(() => held.length).toBe(1);
        await page.keyboard.press('Alt+Enter');
        await page.locator('[data-launcher-browse]').waitFor();
        await held[0]!.fulfill({ json: { text: 'order the beans' } });
        await startsOnlyByHand(page, 'roast');
      } finally { await close(); }
    }, 30_000);

    it('waits for Start when the agent changes while a file is still on its way up', async () => {
      const { page, held, close } = await open({ voice: GROQ });
      const uploads: Route[] = [];
      await page.route('**/api/attachments', (route) => { uploads.push(route); });
      try {
        await page.locator('.ri-launch-dialog input[type="file"]').setInputFiles({ name: 'menu.txt', mimeType: 'text/plain', buffer: Buffer.from('menu') });
        await expect.poll(() => uploads.length).toBe(1);
        await mic(page).click();
        await stop(page).click();
        await expect.poll(() => held.length).toBe(1);
        await held[0]!.fulfill({ json: { text: 'order the beans' } });
        await expect.poll(() => editor(page).innerText()).toContain('order the beans');
        // Both stay in the box as another agent is picked, and the file still arrives.
        await agents(page, 'Roast lab');
        await pick(page, /Household/);
        await uploads[0]!.fulfill({ json: { fileName: '0190.txt', originalName: 'menu.txt', mimeType: 'text/plain', size: 4, uploadedAt: '2026-01-01T00:00:00Z' } });
        await settle(page);
        expect(await starts(page)).toBe(0);
        await expect.poll(() => button(page, /^Start/).isEnabled()).toBe(true);
        await button(page, /^Start/).click();
        await expect.poll(() => started(page)).toMatchObject({ agent: 'home', text: expect.stringMatching(/0190\.txt[^]*order the beans|order the beans[^]*0190\.txt/) });
      } finally { await close(); }
    }, 30_000);

    it('still starts by itself after a second tap on Stop, or on empty space', async () => {
      const { page, arrive, close } = await waiting({});
      try {
        const { x, y } = await center(page, 'Recording stopped');
        await page.touchscreen.tap(x, y);
        await page.locator('.ri-launch-dialog [data-voice-transcribing]').tap();
        await arrive();
        await expect.poll(() => started(page)).toEqual({ agent: 'roast', text: 'order the beans' });
      } finally { await close(); }
    }, 30_000);
  });

  it('keeps a recording that couldn’t be read, to try again', async () => {
    const { page, held, close } = await open({ voice: GROQ });
    try {
      await mic(page).tap();
      await stop(page).tap();
      await expect.poll(() => held.length).toBe(1);
      await held[0]!.fulfill({ status: 500, json: { error: 'The model stopped.' } });
      const kept = page.locator('.ri-launch-dialog [data-voice-failed]');
      await kept.waitFor();
      expect(await kept.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await kept.getByRole('button', { name: 'Try again' }).tap();
      await expect.poll(() => held.length).toBe(2);
      await held[1]!.fulfill({ json: { text: 'taste the new lot' } });
      // They asked for this one, so it's theirs to read before it starts anything.
      await expect.poll(() => editor(page).innerText()).toBe('taste the new lot');
      expect(await started(page)).toBeNull();
    } finally { await close(); }
  }, 30_000);

  it('takes back what was said on Cancel, and keeps what was typed', async () => {
    const { page, held, close } = await open({ voice: GROQ });
    try {
      await editor(page).tap();
      await page.keyboard.type('Only this');
      await mic(page).tap();
      await stop(page).tap();
      await expect.poll(() => held.length).toBe(1);
      await button(page, 'Cancel').tap();
      await mic(page).waitFor();
      await held[0]!.fulfill({ json: { text: 'never mind' } }).catch(() => { /* canceled: the request was aborted */ });
      await page.waitForTimeout(300);
      expect(await editor(page).innerText()).toBe('Only this');
      expect(await started(page)).toBeNull();
    } finally { await close(); }
  }, 30_000);

  it.each([320, 360, 390, 768, 1280])('keeps the microphone in place as it becomes Stop, with everything on screen (%ipx)', async (width) => {
    const { page, close } = await open({ voice: GROQ, width });
    try {
      // Measured once New chat has finished opening, which it slides in to do.
      await page.locator('.ri-launch-dialog').evaluate((dialog) => Promise.all(dialog.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {}))));
      const before = await center(page, 'Voice input');
      const fits = () => page.locator('.ri-launch-dialog').evaluate((dialog) => {
        const box = dialog.getBoundingClientRect();
        return [...dialog.querySelectorAll('button, [role=switch]')].map((element) => ({ name: element.getAttribute('aria-label') ?? element.textContent, ...element.getBoundingClientRect().toJSON() }))
          .filter(({ width, left, right }) => width > 0 && (left < box.left - 0.5 || right > box.right + 0.5)).map(({ name }) => name);
      });
      expect(await fits()).toEqual([]);
      await mic(page).click();
      await stop(page).waitFor();
      // Including once there's more to say about it.
      await page.locator('.ri-launch-dialog [data-recording-note]').getByText('Your words come when you stop').waitFor();
      expect(await center(page, 'Stop recording')).toEqual(before);
      expect(await fits()).toEqual([]);
      await button(page, 'Cancel').waitFor();
      if (process.env.RI_SAVE_SHOTS) await page.screenshot({ path: `${process.env.RI_SAVE_SHOTS}/new-chat-voice-${width}.png` });
    } finally { await close(); }
  }, 30_000);

  it('offers to set voice up where there’s no model yet', async () => {
    const setup = { phase: 'idle', enabled: false, downloadedBytes: 0, totalBytes: 0, models: [], needsNewModel: false };
    const { page, close } = await open({ voice: 'local/parakeet-unified-en-0.6b', local: { available: false, configured: false, setup } });
    try {
      await button(page, 'Set up voice').tap();
      await page.getByText('Set up voice', { exact: true }).waitFor();
      // The card belongs to New chat. Using it doesn't close what's behind it.
      expect(await editor(page).count()).toBe(1);
    } finally { await close(); }
  }, 30_000);
});
