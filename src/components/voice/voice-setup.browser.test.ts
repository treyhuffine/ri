/**
 * Clicking the microphone before there's a speech model, in a real browser: the
 * card it opens, the download, and the microphone that takes its place. The
 * test plays the home: what's downloaded, and how far a download is.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';

const ENGLISH = 'local/parakeet-unified-en-0.6b';
const MANY = 'local/parakeet-tdt-0.6b-v3';
let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => { fixture = await browserFixture(`import './src/test/fixtures/voice-capture';`, [], { css: true }); }, 120_000);
afterAll(async () => { await fixture?.close(); });

/** The home's side of local speech, as far as the page can tell. */
class Home {
  here: string[] = [];
  enabled = false;
  supported = true;
  model: string | null = null;
  download?: { model: string; bytes: number };
  failed?: { model: string; error: string };
  asked: unknown[] = [];
  chose: unknown[] = [];
  /** How many answers about voice are lost on the way. */
  lost = 0;
  /** Holds the answer to a change until the test lets it go. */
  slow?: Promise<void>;
  finish() { this.here.push(this.download!.model); this.enabled = true; this.download = undefined; }
  speech() {
    const target = this.download ?? this.failed;
    return {
      enabled: this.enabled, cloudFallback: false, supported: this.supported, helperAvailable: this.supported, oldModel: false, needsNewModel: false,
      phase: this.download ? 'downloading' : this.here.length ? 'installed' : 'not-installed',
      models: [[ENGLISH, true, 731_357_568], [MANY, false, 739_508_576]].map(([id, live, bytes]) => ({ id, label: id, live, bytes, installed: this.here.includes(id as string), partial: this.failed?.model === id })),
      ...(target ? { downloading: target.model } : {}), downloadedBytes: this.download?.bytes ?? 0, totalBytes: 731_357_568,
      ...(this.failed ? { downloadError: this.failed.error } : {}),
    };
  }
  answer(call: string, input: { body?: { action?: string; model?: string; voiceModel?: string } }): unknown {
    if (call === 'transcribe.status') return { providers: { local: { available: this.enabled && !!this.here.length, configured: true, ...(this.supported ? { setup: this.speech() } : {}), ...(this.enabled ? { managedModels: this.here } : {}) }, groq: { available: false, configured: false } } };
    if (call === 'service.speechGet') return { ...this.speech(), spellings: [] };
    if (call === 'userState.list') return { voiceModel: this.model, voiceAutoSend: false };
    if (call === 'userState.update') { this.chose.push(input.body?.voiceModel); this.model = input.body?.voiceModel ?? null; return input.body; }
    if (call !== 'service.speechPost') return null;
    this.asked.push(input.body);
    const { action, model } = input.body!;
    if (action === 'install' && this.download && this.download.model !== model) throw new Error('Wait for the other model to finish downloading');
    this.failed = undefined;
    if (action === 'install') this.download = { model: model!, bytes: 0 };
    if (action === 'cancel') { this.failed = { model: this.download!.model, error: 'Download paused. Resume to continue.' }; this.download = undefined; }
    return { ...this.speech(), spellings: [] };
  }
}

async function open(home: Home, { surface = 'composer', model = 'none', width = 390, locale = 'en-US' } = {}) {
  const phone = width < 600;
  home.model = model === 'none' ? null : model;
  const context = await fixture.browser.newContext({ viewport: { width, height: 844 }, hasTouch: phone, isMobile: phone, locale });
  const page = await context.newPage();
  await page.route('**/api/trpc/**', async (route) => {
    const url = new URL(route.request().url());
    const calls = url.pathname.split('/api/trpc/')[1].split(',');
    const batch = url.searchParams.has('batch');
    const sent = JSON.parse(route.request().postData() ?? url.searchParams.get('input') ?? '{}');
    if (calls.includes('service.speechPost')) await home.slow;
    if (calls.includes('transcribe.status') && home.lost > 0) { home.lost -= 1; return route.abort(); }
    const answers = calls.map((call, index) => {
      try { return { result: { data: home.answer(call, (batch ? sent[index] : sent) ?? {}) } }; }
      catch (error) { return { error: { message: (error as Error).message, code: -32603, data: { code: 'CONFLICT', httpStatus: 409, path: call } } }; }
    });
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(batch ? answers : answers[0]) });
  });
  await page.goto(`${fixture.url}/?${new URLSearchParams({ surface, model, home: '1' })}`);
  return { page, close: () => context.close() };
}
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const card = (page: Page) => page.getByRole('dialog', { name: 'Set up voice' });
const inView = async (page: Page) => {
  const box = (await card(page).boundingBox())!;
  const { width, height } = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width); expect(box.y + box.height).toBeLessThanOrEqual(height);
  expect(await card(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
};

describe('the microphone before there’s a speech model', () => {
  for (const width of [320, 390, 1000]) it(`downloads one where they are, then listens (${width}px)`, async () => {
    const home = new Home();
    const { page, close } = await open(home, { width });
    try {
      await button(page, 'Set up voice').click();
      expect(await page.getByText(/unavailable/i).count()).toBe(0);
      await button(page, 'Download English').waitFor();
      await inView(page);
      // Looking costs nothing.
      expect(home.asked).toEqual([]);

      await button(page, 'Download English').click();
      await card(page).getByText('Getting voice ready').waitFor();
      expect(home.asked).toEqual([{ action: 'install', model: ENGLISH }]);
      await expect.poll(() => home.chose).toEqual([ENGLISH]);
      home.download!.bytes = 320_000_000;
      await card(page).getByText('320 MB of 731 MB').waitFor();
      await inView(page);
      // It goes on without the card, and the button says how far it is.
      await page.keyboard.press('Escape');
      await card(page).waitFor({ state: 'detached' });
      await button(page, 'Getting voice ready, 43%').waitFor();

      home.finish();
      await button(page, 'Voice input').waitFor();
      await page.getByText('Voice is ready. Use the microphone to speak.').waitFor();
      expect(await button(page, /Set up voice|Getting voice ready/).count()).toBe(0);
    } finally { await close(); }
  });

  // Norwegian isn't one of the 25, so there's no reason to steer someone to that download.
  for (const [locale, first] of [['de-DE', '25 languages'], ['nb-NO', 'English']]) it(`puts ${first} first for a browser in ${locale}, and lists every language before anything is downloaded`, async () => {
    const { page, close } = await open(new Home(), { locale, width: 320 });
    try {
      await button(page, 'Set up voice').click();
      await button(page, 'Download English').waitFor();
      expect((await card(page).getByRole('listitem').first().innerText()).split('\n')[0]).toBe(first);
      await button(page, 'See all').click();
      await card(page).getByText('Bulgarian, Croatian, Czech, Danish, Dutch, English, Estonian, Finnish, French, German, Greek, Hungarian, Italian, Latvian, Lithuanian, Maltese, Polish, Portuguese, Romanian, Russian, Slovak, Slovenian, Spanish, Swedish, Ukrainian.').waitFor();
      await inView(page);
    } finally { await close(); }
  });

  it('doesn’t say it’s ready until the microphone is, when answers are lost on the way', async () => {
    const home = new Home();
    const { page, close } = await open(home);
    try {
      await button(page, 'Set up voice').click();
      await button(page, 'Download English').click();
      await card(page).getByText('Getting voice ready').waitFor();
      home.lost = 2; home.finish();
      await expect.poll(() => home.lost).toBe(0);
      expect(await page.getByText('Voice is ready').count()).toBe(0);
      expect(await card(page).getByText('Getting voice ready').count()).toBe(1);
      await button(page, 'Voice input').waitFor();
      await page.getByText('Voice is ready. Use the microphone to speak.').waitFor();
    } finally { await close(); }
  });

  it('follows another device’s download, instead of choosing a model that isn’t coming', async () => {
    const home = new Home();
    const { page, close } = await open(home, { model: MANY });
    try {
      await button(page, 'Set up voice').click();
      await button(page, 'Download 25 languages').waitFor();
      // Theirs started first, and this page hasn't heard.
      home.download = { model: ENGLISH, bytes: 0 }; home.model = ENGLISH;
      await button(page, 'Download 25 languages').click();
      await page.getByText('Wait for the other model to finish downloading').waitFor();
      await card(page).getByText('Getting voice ready').waitFor();
      expect(home.chose).toEqual([]);
      home.finish();
      await button(page, 'Voice input').waitFor();
      expect(home.model).toBe(ENGLISH);
    } finally { await close(); }
  });

  it('notices a model that came from another device when they return to the page', async () => {
    const home = new Home();
    // Chosen long ago here. The other device picks English.
    const { page, close } = await open(home, { model: MANY, width: 1000 });
    try {
      await button(page, 'Set up voice').waitFor();
      await page.waitForLoadState('networkidle');
      home.here = [ENGLISH]; home.enabled = true; home.model = ENGLISH;
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await button(page, 'Voice input').waitFor();
      await page.getByText('Voice is ready. Use the microphone to speak.').waitFor();
      expect(await button(page, 'Set up voice').count()).toBe(0);
      expect(home.chose).toEqual([]);
    } finally { await close(); }
  });

  it('doesn’t offer to download a model that came while the page was in front of them', async () => {
    const home = new Home();
    const { page, close } = await open(home);
    try {
      await button(page, 'Set up voice').waitFor();
      await page.waitForLoadState('networkidle');
      home.here = [ENGLISH]; home.enabled = true;
      await button(page, 'Set up voice').click();
      // Sooner than the open card would look by itself, every two seconds.
      await button(page, 'Voice input').waitFor({ timeout: 1500 });
      await page.getByText('Voice is ready. Use the microphone to speak.').waitFor();
      expect(home.asked).toEqual([]);
    } finally { await close(); }
  });

  it('pauses, and goes on from there', async () => {
    const home = new Home();
    const { page, close } = await open(home);
    try {
      await button(page, 'Set up voice').click();
      await button(page, 'Download English').click();
      await button(page, 'Pause').click();
      await card(page).getByText('Download paused. Resume to continue.').waitFor();
      await button(page, 'Resume English').click();
      await card(page).getByText('Getting voice ready').waitFor();
      expect(home.asked.at(-1)).toEqual({ action: 'install', model: ENGLISH });
    } finally { await close(); }
  });

  it('offers the model that’s here to someone who chose another, and never switches by itself', async () => {
    const home = new Home(); home.here = [ENGLISH]; home.enabled = true;
    const { page, close } = await open(home, { model: MANY });
    try {
      await button(page, 'Set up voice').click();
      await card(page).getByText('The speech model you chose isn’t here.', { exact: false }).waitFor();
      expect(home.chose).toEqual([]);
      await button(page, 'Use English').click();
      await button(page, 'Voice input').waitFor();
      expect(home.chose).toEqual([ENGLISH]);
      expect(home.asked).toEqual([]);
    } finally { await close(); }
  });

  it('is there in Quick Capture too, and its settings link closes the capture', async () => {
    const home = new Home();
    const { page, close } = await open(home, { surface: 'capture' });
    try {
      await button(page, 'Speak').click();
      await button(page, 'Download English').click();
      await card(page).getByText('Getting voice ready').waitFor();
      await inView(page);
      home.finish();
      await button(page, 'Voice capture').waitFor();
      expect(await button(page, 'Voice capture').isEnabled()).toBe(true);
    } finally { await close(); }
    const again = await open(new Home(), { surface: 'capture' });
    try {
      await button(again.page, 'Speak').click();
      await button(again.page, 'See other ways').click();
      await again.page.getByRole('dialog', { name: 'Quick Capture' }).waitFor({ state: 'detached' });
    } finally { await again.close(); }
  });

  it('offers no download to a computer that has no engine for one', async () => {
    const home = new Home(); home.supported = false;
    const { page, close } = await open(home);
    try {
      await button(page, 'Voice unavailable').waitFor();
      expect(await button(page, 'Set up voice').count()).toBe(0);
    } finally { await close(); }
  });
});

describe('Voice settings', () => {
  for (const width of [390, 1000]) it(`speaks to the first model that’s downloaded, with every card inside the page (${width}px)`, async () => {
    const home = new Home();
    // Chosen long ago, on the service Ri used before.
    const { page, close } = await open(home, { surface: 'settings', model: MANY, width });
    try {
      const english = page.getByRole('listitem', { name: 'Parakeet Unified English' }).or(page.getByRole('listitem', { name: ENGLISH }));
      await english.getByRole('button', { name: 'Download' }).click();
      await english.getByRole('button', { name: 'Pause' }).waitFor();
      expect(home.chose).toEqual([ENGLISH]);
      const outside = await page.locator('main *').evaluateAll((all, edge) => all.filter((el) => el.getBoundingClientRect().right > edge + 0.5).map((el) => el.outerHTML.slice(0, 90)), width);
      expect(outside).toEqual([]);
      home.finish();
      await english.getByText('In use').waitFor();
    } finally { await close(); }
  });

  it('keeps what they pick while a download is still being asked for', async () => {
    const home = new Home();
    let answer = () => {};
    home.slow = new Promise((resolve) => { answer = resolve; });
    const { page, close } = await open(home, { surface: 'settings', model: MANY });
    try {
      await page.getByRole('listitem', { name: ENGLISH }).getByRole('button', { name: 'Download' }).click();
      await page.locator('button', { hasText: 'Whisper' }).first().click();
      await expect.poll(() => home.chose).toHaveLength(1);
      answer();
      await page.getByRole('button', { name: 'Pause' }).waitFor();
      expect(home.chose).toHaveLength(1);
      expect(home.model).toMatch(/^groq/);
    } finally { await close(); }
  });

  it('leaves someone who speaks to Groq with Groq', async () => {
    const home = new Home();
    const { page, close } = await open(home, { surface: 'settings', model: 'groq/whisper-large-v3-turbo' });
    try {
      await page.getByRole('listitem', { name: ENGLISH }).getByRole('button', { name: 'Download' }).click();
      await expect.poll(() => home.asked.length).toBe(1);
      expect(home.chose).toEqual([]);
    } finally { await close(); }
  });
});
