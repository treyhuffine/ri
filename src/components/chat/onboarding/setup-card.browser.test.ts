/**
 * The setup card a new Ri opens on, in a real browser at desktop and phone
 * width. The test plays the home: which AI tools are signed in, which
 * projects are on the computer, its address and its devices.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => { fixture = await browserFixture(`import './src/test/fixtures/setup-card';`, [], { css: true }); }, 120_000);
afterAll(async () => { await fixture?.close(); });

const ENGLISH = 'local/parakeet-unified-en-0.6b';
const MODELS: Record<string, string> = { codex: 'gpt-6.1-sol', claude: 'opus' };
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
/** A folder last used `hours` ago, with a chat every minute before that. */
const chats = (name: string, count: number, hours: number) => Array.from({ length: count }, (_, i) => ({ key: `${name}-${i}`, source: i % 2 ? 'codex' : 'claude', updatedAt: ago(hours * 60 + i), imported: false, importable: true }));
const project = (name: string, count: number, hours: number) => ({ id: name, name, cwd: `/Users/sam/code/${name}`, pathExists: true, isProject: true, sessions: chats(name, count, hours) });

/** A new home, as far as the page can tell. */
class Home {
  user: Record<string, unknown> = { name: null, defaultHarness: null, defaultModel: null, defaultEffort: null, coordinatorIntroducedAt: null, onboardedAt: null };
  chat = { id: 'chat-1', harness: 'claude', model: 'opus', effort: 'medium' };
  signedIn = new Set(['codex']);
  installed = new Set(['codex', 'claude']);
  /** Why a signed-in tool doesn't answer. */
  broken: string | null = null;
  projects = [project('shop', 12, 1), project('site', 5, 2), project('blog', 3, 3), project('old-idea', 1, 4)];
  tunnel: string | null = null;
  beamd = false;
  /** The phone, once it has signed in: the links it used. */
  phoneKeys: string[] = [];
  /** Every link made, and who for: a new phone, or one already here. */
  links: Array<{ id: string; code: string; forDevice: string | null }> = [];
  linkMinutes = 30;
  imported: string[][] = [];
  progress: unknown = { running: null, last: null };
  speech = { installed: [] as string[], downloading: 0 };
  skills = false;
  revision = 0;
  unknown = new Set<string>();
  /** Answers with a refusal: the call, its status and its code. */
  refusals = new Map<string, { status: number; code?: string; message: string }>();
  agents: Array<{ id: string; name: string }> = [];
  /** Chats an import can't read. */
  unreadable = 0;
  /** Holds back an answer until the test lets it go. */
  holds = new Map<string, Promise<void>>();

  hold(call: string): () => void {
    let release!: () => void;
    this.holds.set(call, new Promise((resolve) => { release = () => { this.holds.delete(call); resolve(); }; }));
    return release;
  }
  auth(harness: string) {
    const connected = this.signedIn.has(harness);
    return {
      providerType: harness, binary: { installed: this.installed.has(harness) }, options: [], authState: connected ? 'connected' : 'disconnected', source: 'cli',
      checkedAt: ago(0), revision: ++this.revision, hasSubscription: connected, hasApiKey: false, hasBedrock: false, hasConfiguredUpstream: false, apiKeyVar: null, needsSignIn: false,
    };
  }
  urls() { return { tunnel: this.tunnel, lan: 'http://192.168.1.20:4224', local: 'http://localhost:4224', autoTunnel: !!this.tunnel, tunnelName: null, effectiveTunnelName: 'ri', defaultTunnelName: 'ri', tunnelNameLocked: false, tunnelNameEnvVar: 'RI_TUNNEL_NAME' }; }
  devices() {
    const device = { platform: 'darwin', hostname: 'mac', status: 'active', lastSeenAt: null, worker: null };
    const home = { ...device, id: 'home', name: 'Mac mini', kind: 'computer', isHome: true, isThisDevice: true, runsAgents: true, keys: [] };
    if (!this.phoneKeys.length) return [home];
    return [home, { ...device, id: 'phone-1', name: 'My phone', kind: 'phone', isHome: false, isThisDevice: false, runsAgents: false, keys: this.phoneKeys.map((id) => ({ id, role: 'sign_in', revokedAt: null, expiresAt: null, createdAt: ago(1), lastUsedAt: ago(0) })) }];
  }
  link(forDevice: string | null) {
    const n = this.links.length + 1;
    const link = { id: `link-${n}`, code: `rg_code${n}`, forDevice };
    this.links.push(link);
    return { type: 'link', id: link.id, code: link.code, expiresAt: ago(-this.linkMinutes), device: { id: forDevice, name: 'My phone', kind: 'phone' } };
  }
  local() {
    return {
      enabled: this.speech.installed.length > 0, supported: true, helperAvailable: true, cloudFallback: false, oldModel: false, needsNewModel: false,
      phase: this.speech.downloading ? 'downloading' : this.speech.installed.length ? 'installed' : 'not-installed',
      models: [[ENGLISH, true, 731_357_568], ['local/parakeet-tdt-0.6b-v3', false, 739_508_576]].map(([id, live, bytes]) => ({ id, label: id, live, bytes, installed: this.speech.installed.includes(id as string), partial: false })),
      ...(this.speech.downloading ? { downloading: ENGLISH } : {}), downloadedBytes: this.speech.downloading, totalBytes: 731_357_568,
    };
  }
  answer(call: string, input: { body?: Record<string, unknown>; params?: { id: string } }): unknown {
    const body = input.body ?? {};
    switch (call) {
      case 'userState.list': return this.user;
      case 'userState.update': return Object.assign(this.user, body);
      case 'onboarding.personName': return 'Sam';
      case 'onboarding.finish': return Object.assign(this.user, { coordinatorIntroducedAt: ago(0), onboardedAt: ago(0) });
      case 'coordinatorChat.list': return { session: this.chat };
      case 'coordinatorChat.create': this.chat = { id: 'chat-2', harness: body.providerId as string, model: body.model as string, effort: body.effort as string }; return { session: this.chat };
      case 'harness.authPost': case 'harness.authGet': return this.auth(body.harness as string);
      case 'harness.verifyPost': return { ok: !this.broken, errorMessage: this.broken, authentication: this.auth(body.harness as string) };
      case 'harness.skillsGlobalGet': return { configured: this.skills, appOnly: false };
      case 'harness.skillsGlobalPut': this.skills = true; return { configured: true, appOnly: false };
      case 'harness.harnessesGet': return { harnesses: [...this.installed].map((id) => ({ id, settings: { defaultModel: MODELS[id] } })) };
      case 'harness.defaultPut': {
        const saved = { variant: null, serviceTier: null, ultracode: false, ...body, effort: body.effort ?? 'medium' } as Record<string, unknown>;
        Object.assign(this.user, { defaultHarness: saved.harness, defaultModel: saved.model, defaultEffort: saved.effort });
        return saved;
      }
      case 'harness.modelsGet': return { models: [{ id: 'gpt-6.1-sol', label: '6.1 Sol', efforts: ['low', 'medium'], defaultEffort: 'low' }], enabledModelIds: ['gpt-6.1-sol'] };
      case 'imports.agentsGet': return { projects: this.projects };
      case 'imports.agentsPost': {
        const keys = body.sessionKeys as string[];
        this.imported.push(keys);
        return { importedSessions: keys.length - this.unreadable, syncedSessions: 0, failures: Array.from({ length: this.unreadable }, () => ({})) };
      }
      case 'imports.progress': return this.progress;
      case 'settings.baseUrlGet': return this.urls();
      case 'settings.baseUrlBeamdPost': this.tunnel = 'https://ri-sam.example.dev'; return this.urls();
      case 'settings.baseUrlAutoTunnelPost': return this.urls();
      case 'preview.settingsGet': return { beamd: { connected: this.beamd, server: null, error: null } };
      case 'devices.list': return this.devices();
      case 'devices.create': return this.link(null);
      case 'devices.keysPost': return this.link(input.params!.id);
      case 'transcribe.status': return { providers: { local: { available: this.speech.installed.length > 0, configured: true, setup: this.local(), managedModels: this.speech.installed }, groq: { available: false, configured: false } } };
      case 'service.speechPost': this.speech.downloading = 1_000_000; return { ...this.local(), spellings: [] };
      case 'service.speechGet': return { ...this.local(), spellings: [] };
      case 'integrations.statusGet': return { providers: [{ id: 'google', displayName: 'Google' }, { id: 'slack', displayName: 'Slack' }] };
      case 'integrations.connectionsGet': return { connections: [] };
      case 'workspaces.list': return this.agents;
      case 'tasks.list': case 'areas.list': return [];
      default: this.unknown.add(call); return null;
    }
  }
}

async function open(home: Home, { width = 1000, theme = 'light' } = {}) {
  const phone = width < 600;
  const context = await fixture.browser.newContext({ viewport: { width, height: phone ? 844 : 1000 }, isMobile: phone });
  const page = await context.newPage();
  await page.route('**/api/trpc/**', async (route) => {
    const url = new URL(route.request().url());
    const call = url.pathname.split('/api/trpc/')[1]!;
    if (call === 'transport.capabilities') return route.fulfill({ contentType: 'application/json', body: '{"result":{"data":{"websocket":false}}}' });
    await home.holds.get(call);
    const refused = home.refusals.get(call);
    if (refused) return route.fulfill({ status: refused.status, contentType: 'application/json', body: JSON.stringify({ error: { message: refused.message, code: -32009, data: { code: 'CONFLICT', httpStatus: refused.status, domainCode: refused.code } } }) });
    const input = JSON.parse(route.request().postData() ?? url.searchParams.get('input') ?? '{}') ?? {};
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: home.answer(call, input) } }) }).catch(() => {});
  });
  await page.route('**/api/preview/settings/connect-device', async (route) => {
    await home.holds.get('beamd');
    home.beamd = true;
    await route.fulfill({ contentType: 'application/x-ndjson', body: `${JSON.stringify({ phase: 'connected', server: 'example.dev' })}\n` });
  });
  await page.goto(`${fixture.url}/?theme=${theme}`);
  return { page, close: () => context.close() };
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const row = (page: Page, name: string) => page.getByRole('group', { name, exact: true });
const mark = (page: Page, name: string) => row(page, name).getAttribute('data-setup-mark');
const settled = (page: Page) => expect.poll(async () => [await mark(page, 'Runs on'), await mark(page, 'Projects'), await mark(page, 'You')], { timeout: 15_000 }).toEqual(['done', 'done', 'done']);
const fits = async (page: Page) => {
  const over = await page.getByRole('region', { name: 'Set up' }).evaluate((card) => {
    const edge = card.getBoundingClientRect().right;
    return [...card.querySelectorAll('button, p, input, code, img')].filter((node) => node.getBoundingClientRect().right > edge + 0.5 && !node.closest('.overflow-x-auto')).map((node) => node.outerHTML.slice(0, 90));
  });
  expect(over).toEqual([]);
};

describe('a new Ri', () => {
  for (const [width, theme] of [[320, 'light'], [390, 'dark'], [1000, 'light']] as const) it(`fills in what it needs and starts on one click (${width}px, ${theme})`, async () => {
    const home = new Home();
    const { page, close } = await open(home, { width, theme });
    try {
      await settled(page);
      expect(await row(page, 'Runs on').innerText()).toMatch(/Codex/);
      expect(await row(page, 'Projects').innerText()).toMatch(/3 active projects/);
      expect(await page.getByRole('textbox', { name: 'Your name' }).inputValue()).toBe('Sam');
      await fits(page);
      for (const [name, action] of [['Projects', 'Choose'], ['Voice', 'Set up'], ['Apps', 'Connect'], ['Personalize', 'Change']] as const) {
        await button(page, `${action} ${name}`).click();
        await expect.poll(() => row(page, name).locator('[aria-expanded=true]').count()).toBe(1);
        await fits(page);
        await expect.poll(() => button(page, 'Start').isVisible()).toBe(true);
      }

      await button(page, 'Start').click();
      await page.getByText('You’re set, Sam. What’s one thing you need to get done? Type it below.').waitFor();
      expect(await page.getByRole('region', { name: 'Set up' }).count()).toBe(0);
      expect(home.user).toMatchObject({ name: 'Sam', defaultHarness: 'codex', onboardedAt: expect.any(String) });
      await expect.poll(() => home.imported.length).toBe(1);
      expect(home.imported[0]!.slice(0, 3)).toEqual(['shop-0', 'site-0', 'blog-0']);
      expect(home.imported[0]).toHaveLength(20);
      await page.getByText('3 projects brought in').waitFor();
      expect(home.skills).toBe(true);
      expect([...home.unknown]).toEqual([]);
    } finally { await close(); }
  });

  it('opens again from its folded line, then on the usual intro in the next chat', async () => {
    const home = new Home();
    const { page, close } = await open(home);
    try {
      await settled(page);
      await button(page, 'Start').click();
      await button(page, 'Change setup').click();
      await page.getByText('Change anything here. It’s saved as you go.').waitFor();
      await button(page, 'Done').click();
      await page.getByText('You’re set, Sam.').waitFor();
      await page.reload();
      await page.getByText('You’re set, Sam.').waitFor();
      home.chat = { ...home.chat, id: 'chat-3' };
      await page.reload();
      await page.getByText('What do you need to get done?', { exact: true }).waitFor();
      expect(await page.getByText('You’re set').count()).toBe(0);
    } finally { await close(); }
  });

  it('keeps a name, and the cursor, while the chat is swapped for one on the tool it found', async () => {
    const home = new Home();
    const release = home.hold('harness.verifyPost');
    const { page, close } = await open(home);
    try {
      const name = page.getByRole('textbox', { name: 'Your name' });
      // Emptying it before the suggestion is in changes nothing, and then the suggestion fills it.
      await expect.poll(() => name.inputValue()).toBe('Sam');
      await name.fill('');
      await name.pressSequentially('Alex');
      release();
      await page.locator('[data-chat=chat-2]').waitFor();
      await expect.poll(() => name.evaluate((el) => el === document.activeElement)).toBe(true);
      await name.pressSequentially('is');
      expect(await name.inputValue()).toBe('Alexis');
      await button(page, 'Start').click();
      await page.getByText('You’re set, Alexis.').waitFor();
      expect(home.user.name).toBe('Alexis');
    } finally { await close(); }
  });

  it('takes a Start pressed early and goes on when it can', async () => {
    const home = new Home();
    const release = home.hold('harness.verifyPost');
    const found = home.hold('imports.agentsGet');
    const { page, close } = await open(home);
    try {
      await button(page, 'Start').click();
      expect(await button(page, 'Start').isDisabled()).toBe(true);
      expect(home.user.onboardedAt).toBeNull();
      release();
      await page.getByText('You’re set, Sam.').waitFor();
      await page.getByText('Looking for your projects').waitFor();
      found();
      await page.getByText('3 projects brought in').waitFor();
    } finally { await close(); }
  });

  it('brings in only what they tick', async () => {
    const home = new Home();
    const { page, close } = await open(home);
    try {
      await settled(page);
      await button(page, 'Choose Projects').click();
      expect(await page.getByRole('checkbox').count()).toBe(3);
      await button(page, 'Show 1 more').click();
      await page.getByRole('checkbox', { name: /old-idea/ }).click();
      await page.getByRole('checkbox', { name: /shop/ }).click();
      await page.getByRole('checkbox', { name: /site/ }).click();
      expect(await row(page, 'Projects').innerText()).toMatch(/2 projects/);
      await button(page, 'Start').click();
      await expect.poll(() => home.imported[0]).toEqual(['blog-0', 'old-idea-0', 'blog-1', 'blog-2']);
    } finally { await close(); }
  });

  it('starts with no projects at all', async () => {
    const home = new Home();
    home.projects = [];
    const { page, close } = await open(home);
    try {
      await button(page, 'Add a folder Projects').waitFor();
      await expect.poll(() => mark(page, 'Runs on')).toBe('done');
      await button(page, 'Start').click();
      await page.getByText('You’re set, Sam.').waitFor();
      expect(home.imported).toEqual([]);
    } finally { await close(); }
  });

  it('is a plain chat once it’s set up', async () => {
    const home = new Home();
    Object.assign(home.user, { defaultHarness: 'codex', defaultModel: 'gpt-6.1-sol', coordinatorIntroducedAt: ago(9), onboardedAt: ago(9) });
    const { page, close } = await open(home);
    try {
      await page.getByText('What do you need to get done?', { exact: true }).waitFor();
      expect(await page.getByRole('region', { name: 'Set up' }).count()).toBe(0);
    } finally { await close(); }
  });
});

describe('when it doesn’t go to plan', () => {
  it('can’t start while the empty chat is still on another tool, and tries again', async () => {
    const home = new Home();
    home.refusals.set('coordinatorChat.create', { status: 500, message: 'The disk is full.' });
    const { page, close } = await open(home);
    try {
      // It has one more go by itself first, and Try again comes up when that fails too.
      await button(page, 'Try again').waitFor();
      await page.getByRole('alert').getByText('The disk is full.').waitFor();
      // Saved, so only the chat is in the way.
      expect(home.user.defaultHarness).toBe('codex');
      expect(await mark(page, 'Runs on')).toBe('needed');
      expect(await button(page, 'Start').isDisabled()).toBe(true);
      home.refusals.clear();
      await button(page, 'Try again').click();
      await expect.poll(() => mark(page, 'Runs on'), { timeout: 15_000 }).toBe('done');
      expect(await page.locator('[data-chat=chat-2]').count()).toBe(1);
      expect(await button(page, 'Start').isEnabled()).toBe(true);
    } finally { await close(); }
  });

  it('leaves a chat someone is already writing in from another window', async () => {
    const home = new Home();
    home.refusals.set('coordinatorChat.create', { status: 409, code: 'main_chat_in_use', message: 'This chat has your conversation in it, so a new chat wasn’t started.' });
    const { page, close } = await open(home);
    try {
      await settled(page);
      expect(await page.locator('[data-chat=chat-1]').count()).toBe(1);
      expect(await page.getByRole('alert').count()).toBe(0);
    } finally { await close(); }
  });

  it('says which chats didn’t make it, with Try again and Change both there', async () => {
    const home = new Home();
    home.unreadable = 2;
    const { page, close } = await open(home, { width: 390 });
    try {
      await settled(page);
      await button(page, 'Start').click();
      await page.getByText('2 chats left out, 3 projects brought in').waitFor();
      await button(page, 'Change setup').click();
      expect(await row(page, 'Projects').innerText()).toMatch(/2 chats couldn’t come in/);
      home.unreadable = 0;
      await button(page, 'Try again Projects').click();
      await button(page, 'Add more Projects').waitFor();
      expect(home.imported).toHaveLength(2);
    } finally { await close(); }
  });

  it('brings the projects in even if the page is reloaded while it’s looking for them', async () => {
    const home = new Home();
    const found = home.hold('imports.agentsGet');
    const { page, close } = await open(home);
    try {
      await expect.poll(() => mark(page, 'Runs on')).toBe('done');
      await button(page, 'Start').click();
      await page.getByText('Looking for your projects').waitFor();
      // Chrome writes session storage a moment later, and no one reloads that fast.
      await page.waitForTimeout(1_000);
      await page.reload();
      await page.getByText('Looking for your projects').waitFor();
      expect(home.imported).toEqual([]);
      found();
      await page.getByText('3 projects brought in').waitFor();
      expect(home.imported).toHaveLength(1);
    } finally { await close(); }
  });

  it('sends anyone who wants more projects after Start to where they come in', async () => {
    const home = new Home();
    const { page, close } = await open(home);
    try {
      await settled(page);
      await button(page, 'Choose Projects').click();
      await button(page, 'Select none').click();
      await button(page, 'Start').click();
      await button(page, 'Change setup').click();
      expect(await row(page, 'Projects').innerText()).toMatch(/None yet/);
      // Start is behind them, so a list of ticks would do nothing.
      expect(await button(page, 'Choose Projects').count()).toBe(0);
      await button(page, 'Add Projects').waitFor();
      home.agents = [{ id: 'a1', name: 'shop' }, { id: 'a2', name: 'site' }];
      await page.reload();
      await button(page, 'Add more Projects').waitFor();
      expect(await row(page, 'Projects').innerText()).toMatch(/2 agents/);
      expect(home.imported).toEqual([]);
    } finally { await close(); }
  });
});

describe('with no AI tool signed in', () => {
  it('asks for that one thing, notices it, and is ready', async () => {
    const home = new Home();
    home.signedIn.clear();
    const { page, close } = await open(home, { width: 390 });
    try {
      await page.getByText('This is everything I need. Only the first line is a must.').waitFor();
      expect(await button(page, 'Start').isDisabled()).toBe(true);
      await button(page, 'Look around first').click();
      await button(page, 'Finish setting up').click();
      await button(page, 'Sign in Codex').click();
      await page.getByText('codex login', { exact: true }).waitFor();
      await fits(page);
      home.signedIn.add('codex');
      await expect.poll(() => mark(page, 'Runs on'), { timeout: 15_000 }).toBe('done');
      expect(await button(page, 'Start').isEnabled()).toBe(true);
      expect(home.user.defaultHarness).toBe('codex');
    } finally { await close(); }
  });

  it('goes to the tool that didn’t answer, with what it said', async () => {
    const home = new Home();
    home.broken = 'You’ve used all of this week’s limit.';
    const { page, close } = await open(home);
    try {
      await page.getByRole('alert').getByText('You’ve used all of this week’s limit.').waitFor();
      expect(await button(page, 'Start').isDisabled()).toBe(true);
      // It asks once more as the line opens, and Try again comes up when that fails too.
      await button(page, 'Try again').waitFor();
      home.broken = null;
      await button(page, 'Try again').click();
      await expect.poll(() => mark(page, 'Runs on'), { timeout: 15_000 }).toBe('done');
    } finally { await close(); }
  });
});

describe('a phone, from the card', () => {
  const PRIVATE = 'https://ri-sam.example.dev';
  /** The link behind the QR code, as Copy the link gives it. */
  const copied = async (page: Page) => {
    await button(page, 'Copy the link').click();
    return page.evaluate(() => (window as unknown as { copied: string }).copied);
  };
  const openHome = async (home: Home, options?: Parameters<typeof open>[1]) => {
    const { page, close } = await open(home, options);
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { Object.assign(window, { copied: text }); } } }));
    return { page, close, signsInWith: async (id: string) => {
      home.phoneKeys.push(id);
      await page.evaluate(() => (window as unknown as { deviceUpdated(): void }).deviceUpdated());
    } };
  };

  it('opens an address and shows its code in one go, then says it’s in', async () => {
    const home = new Home();
    const { page, close, signsInWith } = await openHome(home, { width: 700 });
    try {
      await settled(page);
      await button(page, 'Set up Phone').click();
      await button(page, 'Sign in to Beamd').click();
      const code = row(page, 'Phone').locator('img');
      await code.waitFor();
      await expect.poll(() => code.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      await page.getByText('Waiting for your phone').waitFor();
      expect(home.tunnel).toBe(PRIVATE);
      expect(await copied(page)).toBe(`${PRIVATE}/pair#pair=rg_code1`);
      await fits(page);

      await signsInWith('link-1');
      await page.getByText(/^Your phone is in\./).waitFor();
      expect(await mark(page, 'Phone')).toBe('done');
      // Spent, so it's not left up.
      expect(await code.count()).toBe(0);
      await fits(page);
    } finally { await close(); }
  });

  it('gives the app on its home screen a link of its own', async () => {
    const home = new Home();
    home.tunnel = PRIVATE;
    const { page, close, signsInWith } = await openHome(home, { width: 600 });
    try {
      await settled(page);
      await button(page, 'Set up Phone').click();
      await page.getByText('Waiting for your phone').waitFor();
      await signsInWith('link-1');
      await button(page, 'Make another link').click();
      await page.getByText(/^Open Ri from your phone’s home screen/).waitFor();
      expect(await copied(page)).toBe(`${PRIVATE}/pair#pair=rg_code2`);
      expect(home.links.map((link) => link.forDevice)).toEqual([null, 'phone-1']);
      expect(await mark(page, 'Phone')).toBe('done');
      await fits(page);
      await signsInWith('link-2');
      await page.getByText('The app on your home screen is signed in too.').waitFor();
    } finally { await close(); }
  });

  it('never shows a used code again, even once that phone is removed', async () => {
    const home = new Home();
    home.tunnel = PRIVATE;
    const { page, close, signsInWith } = await openHome(home);
    try {
      await settled(page);
      await button(page, 'Set up Phone').click();
      await page.getByText('Waiting for your phone').waitFor();
      await signsInWith('link-1');
      await page.getByText(/^Your phone is in\./).waitFor();
      home.phoneKeys = [];
      await page.evaluate(() => (window as unknown as { deviceUpdated(): void }).deviceUpdated());
      await page.getByText('Waiting for your phone').waitFor();
      expect(await copied(page)).toBe(`${PRIVATE}/pair#pair=rg_code2`);
      expect(home.links.map((link) => link.forDevice)).toEqual([null, null]);
    } finally { await close(); }
  });

  it('keeps one code while it’s good, closed or started, and never stores it', async () => {
    const home = new Home();
    home.tunnel = PRIVATE;
    const { page, close, signsInWith } = await openHome(home);
    try {
      await settled(page);
      await button(page, 'Set up Phone').click();
      await page.getByText('Waiting for your phone').waitFor();
      await button(page, 'Close Phone').click();
      await button(page, 'Set up Phone').click();
      await page.getByText('Waiting for your phone').waitFor();
      expect(home.links).toHaveLength(1);
      expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }))).not.toContain('rg_code');

      // Scanned after Start: it still works, and the folded line says so.
      await button(page, 'Start').click();
      await page.getByText('You’re set, Sam.').waitFor();
      await signsInWith('link-1');
      await page.getByText(/phone paired/).waitFor();
    } finally { await close(); }
  });

  it('says when a code has run out, and makes a fresh one', async () => {
    const home = new Home();
    home.tunnel = PRIVATE;
    home.linkMinutes = 1 / 20;
    const { page, close } = await openHome(home);
    try {
      await settled(page);
      await button(page, 'Set up Phone').click();
      await page.getByText('Waiting for your phone').waitFor();
      await page.getByText(/^That code has expired\./).waitFor();
      expect(await row(page, 'Phone').locator('img').count()).toBe(0);
      home.linkMinutes = 30;
      await button(page, 'Make a new code').click();
      await page.getByText('Waiting for your phone').waitFor();
      expect(await copied(page)).toBe(`${PRIVATE}/pair#pair=rg_code2`);
    } finally { await close(); }
  });

  it('opens on a fresh code when the last one ran out while it was closed', async () => {
    const home = new Home();
    home.tunnel = PRIVATE;
    home.linkMinutes = 1 / 20;
    const { page, close } = await openHome(home);
    try {
      await settled(page);
      await button(page, 'Set up Phone').click();
      await page.getByText('Waiting for your phone').waitFor();
      await button(page, 'Close Phone').click();
      home.linkMinutes = 30;
      await page.waitForTimeout(3_500);
      await button(page, 'Set up Phone').click();
      await page.getByText('Waiting for your phone').waitFor();
      expect(home.links).toHaveLength(2);
    } finally { await close(); }
  });

  it('works on this Wi-Fi without an account, and says what won’t', async () => {
    const home = new Home();
    const { page, close, signsInWith } = await openHome(home);
    try {
      await settled(page);
      await button(page, 'Set up Phone').click();
      await button(page, 'Only on this Wi-Fi').click();
      await page.getByText(/The microphone and notifications need a private address/).waitFor();
      await button(page, 'Use a private address').click();
      await button(page, 'Only on this Wi-Fi').click();
      expect(await copied(page)).toBe('http://192.168.1.20:4224/pair#pair=rg_code1');
      await signsInWith('link-1');
      // Its next link is for the address it already uses.
      await button(page, 'Make another link').click();
      await page.getByText(/^Open Ri from your phone’s home screen, then paste the link there/).waitFor();
      expect(await copied(page)).toBe('http://192.168.1.20:4224/pair#pair=rg_code2');
    } finally { await close(); }
  });

  it('is done already when one paired before', async () => {
    const home = new Home();
    home.tunnel = PRIVATE;
    home.phoneKeys = ['earlier'];
    const { page, close } = await openHome(home);
    try {
      await settled(page);
      await expect.poll(() => mark(page, 'Phone')).toBe('done');
      await button(page, 'Show how Phone').click();
      await button(page, 'Make another link').waitFor();
      expect(home.links).toEqual([]);
    } finally { await close(); }
  });
});

it('downloads voice only once they ask, and goes on without them', async () => {
  const home = new Home();
  const { page, close } = await open(home);
  try {
    await settled(page);
    await button(page, 'Set up Voice').click();
    await page.getByRole('radio', { name: /English/ }).waitFor();
    expect(home.speech.downloading).toBe(0);
    await button(page, 'Download').click();
    await expect.poll(() => mark(page, 'Voice')).toBe('busy');
    await button(page, 'Start').click();
    await page.getByText(/voice downloading/).waitFor();
  } finally { await close(); }
});
