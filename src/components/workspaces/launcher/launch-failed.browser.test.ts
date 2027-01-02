/**
 * A new chat that couldn't start. New chat closes before the Home has answered,
 * so what was typed, said, attached and picked has to come back. The real
 * launcher, editor and `startExecution`, with the Home's answers held here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page, Route } from 'playwright-core';
import type {} from '@/test/fixtures/fake-voice';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';
import { newChatFixture } from '@/test/fixtures/new-chat';

let fixture: Awaited<ReturnType<typeof newChatFixture>>;
beforeAll(async () => { fixture = await newChatFixture(`import './src/test/fixtures/fake-voice';`); }, 120_000);
afterAll(async () => { await fixture?.close(); });

interface Started { sessionId: string; workspaceId: string; prNumber: number | null; taskId: string | null; message: { content: string; eventId: string; attachments: { fileName: string }[] } }

async function open(seed: { workspaceId: string | null; taskId?: string; contextTitle?: string; contextBody?: string } = { workspaceId: null }) {
  const context = await fixture.browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  testTimeouts(page, 6_000);
  /** Each chat and first message the Home is asked for, until it's answered. */
  const chats: Route[] = [], messages: Route[] = [], recordings: Route[] = [];
  await page.route('**/api/trpc/**', (route) => route.fulfill({ status: 404, json: {} }));
  const ready = { available: true, configured: true };
  await page.route('**/api/trpc/transcribe.status?*', (route) => route.fulfill({ json: { result: { data: { providers: { local: ready, groq: ready, web: ready } } } } }));
  await page.route('**/api/trpc/workspaces.sessionsPost*', (route) => { chats.push(route); });
  await page.route('**/api/trpc/sessions.messagesPost*', (route) => { messages.push(route); });
  await page.route('**/api/transcribe', (route) => { recordings.push(route); });
  await page.route('**/api/attachments', (route) => route.fulfill({ json: { fileName: '0190.txt', originalName: 'menu.txt', mimeType: 'text/plain', size: 4, uploadedAt: '2026-01-01T00:00:00Z' } }));
  await page.goto(`${fixture.url}/?realStart&home=home-1&voice=groq/whisper-large-v3-turbo`);
  await page.waitForFunction(() => 'openLauncher' in window);
  const launcher = async (to = seed) => {
    await page.evaluate((to) => (window as unknown as { openLauncher(seed: unknown): void }).openLauncher(to), to);
    await editor(page).waitFor();
  };
  await launcher();
  const starts = () => page.evaluate(() => (window as unknown as { starts?: unknown[] }).starts ?? []) as Promise<Started[]>;
  /** The chat they were taken to. */
  const opened = () => page.evaluate(() => (window as unknown as { opened: string }).opened);
  return { page, chats, messages, recordings, launcher, starts, opened, close: () => context.close() };
}
const dialog = (page: Page) => page.locator('.ri-launch-dialog');
const editor = (page: Page) => page.locator('.ri-launch-dialog .ProseMirror[contenteditable="true"]');
const button = (page: Page, name: string | RegExp) => dialog(page).getByRole('button', { name, exact: true });
const words = (page: Page) => editor(page).innerText().then((text) => text.replace(/\s*\n\s*/g, '\n').trim());
const toast = (page: Page) => page.locator('[data-sonner-toast]');
const arrives = (routes: Route[], n = 1) => expect.poll(() => routes.length).toBe(n);
const agent = async (page: Page, from: string, to: RegExp) => { await button(page, from).click(); await page.getByRole('option', { name: to }).click(); };

describe('a new chat that couldn’t start', () => {
  it('has everything back in New chat: the words, the file, the agent, and what it starts from', async () => {
    const { page, chats, messages, starts, opened, close } = await open();
    try {
      await agent(page, 'Pick an agent', /Roast lab/);
      await button(page, /^Browse/).click();
      await page.getByText('Smoother curves').click();
      await editor(page).click();
      await page.keyboard.type('Look at the last batch');
      await dialog(page).locator('input[type="file"]').setInputFiles({ name: 'menu.txt', mimeType: 'text/plain', buffer: Buffer.from('menu') });
      await expect.poll(() => button(page, /^Start/).isEnabled()).toBe(true);
      await button(page, /^Start/).click();
      await editor(page).waitFor({ state: 'detached' });
      await arrives(chats);
      await chats[0]!.abort();

      await toast(page).getByText('Couldn\'t start that chat').waitFor();
      await toast(page).getByText(/Your message is back in New chat\.$/).waitFor();
      await toast(page).getByRole('button', { name: 'Open New chat' }).click();
      await expect.poll(() => words(page)).toContain('Look at the last batch');
      await button(page, 'Roast lab').waitFor();

      // Started again as it is, it's the same chat they asked for, by the same
      // ids. The first one may have reached the Home, with only its answer lost.
      await button(page, /^Start/).click();
      await arrives(chats, 2);
      const [first, second] = await starts();
      expect(first).toMatchObject({ workspaceId: 'roast', prNumber: 7, message: { attachments: [{ fileName: '0190.txt' }] } });
      const asked = ({ sessionId, workspaceId, prNumber, message }: Started) => ({ sessionId, workspaceId, prNumber, message });
      expect(asked(second!)).toEqual(asked(first!));
      await chats[1]!.fulfill({ json: { result: { data: { id: await opened(), type: 'execution' } } } });
      await arrives(messages);
      await messages[0]!.fulfill({ json: { result: { data: {} } } });

      // It went, so New chat is empty again, with no agent.
      await page.evaluate(() => (window as unknown as { openLauncher(seed: unknown): void }).openLauncher({ workspaceId: null }));
      await button(page, 'Pick an agent').waitFor();
      expect(await words(page)).toBe('');
      expect(await dialog(page).getByText('Smoother curves').count()).toBe(0);
    } finally { await close(); }
  }, 60_000);

  it('goes before what’s been written in New chat since, which stays', async () => {
    const { page, chats, launcher, starts, close } = await open({ workspaceId: 'roast' });
    try {
      await editor(page).click();
      await page.keyboard.type('The first idea');
      await button(page, /^Start/).click();
      await arrives(chats);
      await launcher();
      await editor(page).click();
      await page.keyboard.type('The second idea');
      await chats[0]!.abort();
      await expect.poll(() => words(page)).toBe('The first idea\nThe second idea');
      await page.keyboard.type(' goes on');
      await expect.poll(() => words(page)).toBe('The first idea\nThe second idea goes on');
      expect(await starts()).toHaveLength(1);
    } finally { await close(); }
  }, 60_000);

  it('brings back what was said, and doesn’t send it along with what’s said next', async () => {
    const { page, chats, recordings, launcher, starts, close } = await open({ workspaceId: 'roast' });
    const say = async (text: string) => {
      const before = recordings.length;
      await button(page, 'Voice input').click();
      await button(page, 'Stop recording').click();
      await arrives(recordings, before + 1);
      await recordings[before]!.fulfill({ json: { text } });
    };
    try {
      await say('a long thought');
      await arrives(chats);
      await chats[0]!.abort();
      await toast(page).getByText(/Your message is back in New chat\.$/).waitFor();
      await launcher();
      await expect.poll(() => words(page)).toBe('a long thought');
      await say('and another');
      await expect.poll(() => words(page)).toBe('a long thought and another');
      await page.waitForTimeout(500);
      expect(await starts()).toHaveLength(1);
      await button(page, /^Start/).click();
      await expect.poll(async () => (await starts())[1]?.message.content).toBe('a long thought and another');
    } finally { await close(); }
  }, 60_000);

  it('still waits for the person after Open, which sends nothing and leaves it in the box', async () => {
    const { page, chats, recordings, launcher, starts, close } = await open({ workspaceId: 'roast' });
    try {
      await editor(page).click();
      await page.keyboard.type('Taste the new lot');
      await button(page, /^Start/).click();
      await arrives(chats);
      await chats[0]!.abort();
      await toast(page).getByRole('button', { name: 'Open New chat' }).click();
      await expect.poll(() => words(page)).toBe('Taste the new lot');
      await button(page, 'Open').click();
      await arrives(chats, 2);
      await launcher();
      await button(page, 'Voice input').click();
      await button(page, 'Stop recording').click();
      await arrives(recordings);
      await recordings[0]!.fulfill({ json: { text: 'and the old one' } });
      await expect.poll(() => words(page)).toBe('Taste the new lot and the old one');
      await page.waitForTimeout(500);
      expect(await starts()).toHaveLength(2);
    } finally { await close(); }
  }, 60_000);

  it('comes back to its own task with the words and the file, and never to another task or its agent', async () => {
    const seed = { workspaceId: 'roast', taskId: 't-1', contextTitle: 'Book the venue', contextBody: 'For twelve' };
    const { page, chats, launcher, starts, close } = await open(seed);
    try {
      await editor(page).click();
      await page.keyboard.type('Somewhere by the river');
      await dialog(page).locator('input[type="file"]').setInputFiles({ name: 'menu.txt', mimeType: 'text/plain', buffer: Buffer.from('menu') });
      await expect.poll(() => button(page, /^Start/).isEnabled()).toBe(true);
      // Picking another agent for it changes where it runs, and not whose it is.
      await agent(page, 'Roast lab', /Household/);
      await button(page, /^Start/).click();
      await arrives(chats);
      await chats[0]!.abort();
      const reopen = toast(page).getByRole('button', { name: 'Open New chat' });
      await reopen.waitFor();
      for (const other of [{ workspaceId: 'roast', taskId: 't-2', contextTitle: 'Order the cups' }, { workspaceId: 'home' }, { workspaceId: 'roast' }, { workspaceId: null }]) {
        await launcher(other);
        await dialog(page).getByText(other.contextTitle ?? 'Start from').first().waitFor();
        expect(await words(page)).toBe('');
        expect(await dialog(page).getByText('Book the venue').count()).toBe(0);
      }
      await page.keyboard.press('Escape');
      await editor(page).waitFor({ state: 'detached' });
      await reopen.click();
      await dialog(page).getByText('Book the venue').waitFor();
      await expect.poll(() => words(page)).toContain('Somewhere by the river');
      await button(page, /^Start/).click();
      await arrives(chats, 2);
      const [first, second] = await starts();
      expect(first).toMatchObject({ workspaceId: 'home', taskId: 't-1', message: { attachments: [{ fileName: '0190.txt' }] } });
      expect(second).toEqual(first);
    } finally { await close(); }
  }, 60_000);

  it('is a new chat once it’s been changed, and not the one the Home may have', async () => {
    const { page, chats, starts, close } = await open({ workspaceId: 'roast' });
    try {
      await editor(page).click();
      await page.keyboard.type('Taste the new lot');
      await button(page, /^Start/).click();
      await arrives(chats);
      await chats[0]!.abort();
      await toast(page).getByRole('button', { name: 'Open New chat' }).click();
      await expect.poll(() => words(page)).toBe('Taste the new lot');
      await agent(page, 'Roast lab', /Household/);
      await button(page, /^Start/).click();
      await arrives(chats, 2);
      const [first, second] = await starts();
      expect(second).toMatchObject({ workspaceId: 'home', message: { content: 'Taste the new lot' } });
      expect(second!.sessionId).not.toBe(first!.sessionId);
      expect(second!.message.eventId).not.toBe(first!.message.eventId);
    } finally { await close(); }
  }, 60_000);

  it('is in the chat’s own box when the chat started and only the message didn’t go', async () => {
    const seed = { workspaceId: 'roast', taskId: 't-1', contextTitle: 'Book the venue', contextBody: 'For twelve' };
    const { page, chats, messages, launcher, opened, close } = await open(seed);
    try {
      await editor(page).click();
      await page.keyboard.type('Somewhere by the river');
      await button(page, /^Start/).click();
      await arrives(chats);
      const sessionId = await opened();
      await chats[0]!.fulfill({ json: { result: { data: { id: sessionId, type: 'execution' } } } });
      await arrives(messages);
      await messages[0]!.abort();
      await toast(page).getByText('Couldn\'t send that message').waitFor();
      await toast(page).getByText(/It’s back in the message box\.$/).waitFor();
      const draft = await page.evaluate((id) => Object.entries(localStorage).find(([key]) => key.endsWith(`exec:${id}`))?.[1] ?? '', sessionId);
      // That box has no chips for what was attached, so it's written out.
      for (const part of ['Somewhere by the river', 'Book the venue', 'For twelve']) expect(draft).toContain(part);
      await launcher({ workspaceId: 'roast' });
      expect(await words(page)).toBe('');
    } finally { await close(); }
  }, 60_000);
});
