/**
 * The composer's message queue in a real browser (docs/message-queue.md).
 * While the chat works, Enter queues and ⌘Enter sends now: straight into the
 * turn on a harness that takes messages mid-turn, through the queue (which
 * stops the turn first) on one that doesn't. Idle, both send as before. The
 * queue shows above the box, says it's paused once the chat has stayed idle,
 * and Edit brings a message back into the box. The home is played by routed
 * tRPC responses.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page, Request } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { DEFAULT_COMPOSER_PLACEHOLDER } from './execution-composer';

let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {TipProvider} from './src/components/ui/tip';
    import {WorkContext} from './src/contexts/work-context';
    import {trpc} from './src/lib/trpc/client';
    import {ExecutionComposer} from './src/components/executions/execution-composer';
    const params=new URLSearchParams(location.search);
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    const queued=JSON.parse(params.get('queued')??'[]');
    const limit=JSON.parse(params.get('limit')??'null');
    client.setQueryData(trpc.messageQueue.list.queryKey({sessionId:'chat-queue'}),{messages:queued,limit});
    window.__sends=[];
    window.__shown=[];
    Element.prototype.scrollIntoView=function(){window.__shown.push(this.getAttribute('data-event-id'));};
    client.setQueryData(['session','chat-queue','events'],[{id:'sent-schedule',sessionId:'chat-queue',role:'user',source:'user',content:'Check on progress',createdAt:'2026-12-01T09:00:00.000Z',attachments:[]}]);
    const navigation={openAgent(){},openExecution(){},openTask(){},openNote(){},goHome(){}};
    const activity={activeSessionId:null,streamingSessionIds:new Set(),backgroundSessionIds:new Set(),pendingInputSessionIds:new Set(),setActiveExecutionId(){},setSessionStreaming(){}};
    function Box(props){const [chat,setChat]=React.useState('chat-queue');window.__chat=setChat;return <ExecutionComposer sessionId={chat} {...props}/>;}
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}><TipProvider><WorkContext navigation={navigation} activity={activity}>
        <main className="bg-background text-foreground p-4" style={{paddingTop:200}}><div style={{width:720}}>
          <div data-event-id="sent-schedule">Check on progress</div>
          <Box autoFocus={false} permissionMode="auto_all" harness={params.get('harness')} model={null} effort={null}
            isRunning={params.get('running')==='1'} onStop={()=>{}} onSend={(text)=>{window.__sends.push(text);if(params.get('refuses'))return new Promise((_,refuse)=>{window.__refuse=()=>refuse(new Error('refused'));});}}/>
        </div></main>
      </WorkContext></TipProvider></QueryClientProvider>);
  `, [], { css: true });
}, 120_000);

afterAll(async () => { await fixture?.close(); });

interface Home { adds: Record<string, unknown>[]; removes: Record<string, unknown>[]; schedules: Record<string, unknown>[] }

/** Open the composer with the home's queue procedures answered, recording what was asked. */
async function open(options: { harness: string; running: boolean; queued?: unknown[]; limit?: unknown; triggers?: unknown[]; phone?: boolean; refuses?: boolean }): Promise<{ page: Page; home: Home }> {
  const page = await fixture.browser.newPage(options.phone ? { viewport: { width: 800, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1000, height: 700 } });
  const home: Home = { adds: [], removes: [], schedules: [] };
  const body = (request: Request) => JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;
  await page.route('**/api/trpc/messageQueue.add**', async (route) => {
    const input = body(route.request());
    home.adds.push(input);
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: { queued: { id: input.id, content: input.content, attachments: [], draft: input.draft, createdAt: '2026-11-24T00:00:00.000Z', sendAt: input.sendAt ?? null, automatic: false, waitsForLimit: false }, sent: null } } }) });
  });
  await page.route('**/api/trpc/messageQueue.remove**', async (route) => {
    const input = body(route.request());
    home.removes.push(input);
    const message = (options.queued as { id: string }[] | undefined)?.find((item) => item.id === input.id) ?? null;
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: message } }) });
  });
  // What already arrived by time, for Send later's History.
  await page.route('**/api/trpc/messageQueue.history**', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: [
      { eventId: 'sent-schedule', content: 'Check on progress and keep going.', how: 'schedule', scheduleName: 'Check on progress', at: new Date(Date.now() - 30 * 60_000).toISOString() },
      { eventId: 'sent-later', content: 'Summarize the export logs', how: 'later', scheduleName: null, at: new Date(Date.now() - 3 * 60 * 60_000).toISOString() },
    ] } }) });
  });
  // Schedules that send into chats, for Up next, and Repeat's new one.
  await page.route('**/api/trpc/triggers.list**', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: options.triggers ?? [] } }) });
  });
  await page.route('**/api/trpc/triggers.create**', async (route) => {
    const input = (body(route.request()) as { body: Record<string, unknown> }).body;
    home.schedules.push(input);
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: { id: 'new-trigger', enabled: true, nextRunAt: null, ...input } } }) });
  });
  const queued = encodeURIComponent(JSON.stringify(options.queued ?? []));
  const limit = encodeURIComponent(JSON.stringify(options.limit ?? null));
  await page.goto(`${fixture.url}/?harness=${options.harness}&running=${options.running ? 1 : 0}&queued=${queued}&limit=${limit}${options.refuses ? '&refuses=1' : ''}`);
  await page.locator('.ProseMirror').waitFor();
  return { page, home };
}

const placeholder = (page: Page) => page.evaluate(() => getComputedStyle(document.querySelector('.ProseMirror p.is-editor-empty')!, '::before').content);
const sends = (page: Page) => page.evaluate(() => (window as unknown as { __sends: string[] }).__sends);
const modEnter = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';

async function type(page: Page, text: string) {
  await page.locator('.ProseMirror').click();
  await page.keyboard.type(text);
}

it('queues on Enter while the chat works, and names the key for Send now', async () => {
  const { page, home } = await open({ harness: 'claude', running: true });
  try {
    expect(await placeholder(page)).toBe(JSON.stringify('Queue a follow-up, ⌘↩ to send now'));
    await type(page, 'then write the tests');
    await page.keyboard.press('Enter');
    await expect.poll(() => home.adds.length).toBe(1);
    expect(home.adds[0]).toMatchObject({ sessionId: 'chat-queue', content: 'then write the tests', attachments: [] });
    expect(home.adds[0]!.sendNow).toBeFalsy();
    // The composer's own document goes with it, for Edit.
    expect(home.adds[0]!.draft).toMatchObject({ type: 'doc' });
    expect(await sends(page)).toEqual([]);
    // Shown in the queue above the box, and the box is empty again.
    await expect.poll(() => page.locator('[data-slot="message-queue"]').textContent()).toContain('then write the tests');
    expect(await page.locator('.ProseMirror').textContent()).toBe('');
  } finally { await page.close(); }
});

it('sends now on ⌘Enter, straight into the turn on a harness that takes messages mid-turn', async () => {
  const { page, home } = await open({ harness: 'claude', running: true });
  try {
    await type(page, 'actually use the other file');
    await page.keyboard.press(modEnter);
    await expect.poll(() => sends(page)).toEqual(['actually use the other file']);
    expect(home.adds).toEqual([]);
  } finally { await page.close(); }
});

it('sends now on ⌘Enter through the queue where the harness takes one message at a time', async () => {
  const { page, home } = await open({ harness: 'opencode', running: true });
  try {
    await type(page, 'stop and do this');
    await page.keyboard.press(modEnter);
    await expect.poll(() => home.adds.length).toBe(1);
    expect(home.adds[0]).toMatchObject({ content: 'stop and do this', sendNow: true });
    expect(await sends(page)).toEqual([]);
  } finally { await page.close(); }
});

it('sends as before when the chat is idle', async () => {
  const { page, home } = await open({ harness: 'claude', running: false });
  try {
    expect(await placeholder(page)).toBe(JSON.stringify(DEFAULT_COMPOSER_PLACEHOLDER));
    await type(page, 'start the work');
    await page.keyboard.press('Enter');
    await expect.poll(() => sends(page)).toEqual(['start the work']);
    expect(home.adds).toEqual([]);
  } finally { await page.close(); }
});

it('puts a message that couldn’t be sent back in the box, and never over what’s been typed since', async () => {
  const boxText = (page: Page) => page.locator('.ProseMirror').innerText();
  const refuse = (page: Page) => page.evaluate(() => (window as unknown as { __refuse(): void }).__refuse());
  for (const next of ['', 'and the second']) {
    const { page } = await open({ harness: 'claude', running: false, refuses: true });
    try {
      await type(page, 'The first');
      await page.keyboard.press('Enter');
      await expect.poll(() => sends(page)).toEqual(['The first']);
      await page.keyboard.type(next);
      await refuse(page);
      await page.waitForTimeout(200);
      // The one that failed is in the chat with a Retry too, so the next one is left alone.
      expect((await boxText(page)).trim()).toBe(next || 'The first');
    } finally { await page.close(); }
  }
  // One that couldn't be queued is nowhere else, so both are kept.
  const { page } = await open({ harness: 'claude', running: true });
  let fail!: () => void;
  const held = new Promise<void>((resolve) => { fail = resolve; });
  await page.route('**/api/trpc/messageQueue.add**', async (route) => { await held; await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'no', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } }) }); });
  try {
    await type(page, 'The first');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await boxText(page)).trim()).toBe('');
    await page.keyboard.type('and the second');
    fail();
    await expect.poll(async () => (await boxText(page)).split(/\s*\n\s*/).filter(Boolean)).toEqual(['The first', 'and the second']);
  } finally { fail(); await page.close(); }
});

it('puts a message that couldn’t be queued back in the chat it was written in, not the one on screen', async () => {
  const boxText = async (page: Page) => (await page.locator('.ProseMirror').innerText()).trim();
  const go = (page: Page, chat: string) => page.evaluate((id) => (window as unknown as { __chat(id: string): void }).__chat(id), chat);
  const { page } = await open({ harness: 'claude', running: true });
  let fail!: () => void;
  const held = new Promise<void>((resolve) => { fail = resolve; });
  await page.route('**/api/trpc/messageQueue.add**', async (route) => { await held; await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'no', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } }) }); });
  try {
    const refused = page.waitForResponse((response) => response.url().includes('messageQueue.add'));
    await type(page, 'For the first chat');
    await page.keyboard.press('Enter');
    await expect.poll(() => boxText(page)).toBe('');
    await go(page, 'chat-other');
    await type(page, 'For the other');
    fail();
    await refused;
    await page.waitForTimeout(300);
    expect(await boxText(page)).toBe('For the other');
    await go(page, 'chat-queue');
    await expect.poll(() => boxText(page)).toBe('For the first chat');
  } finally { fail(); await page.close(); }
});

it('shows both ways to send, with their keys, under the arrow beside the send button while the chat works', async () => {
  const { page } = await open({ harness: 'claude', running: true });
  try {
    await type(page, 'one more thing');
    await page.getByRole('button', { name: 'More ways to send' }).click();
    const menu = page.locator('[data-slot="popover-content"]');
    await menu.waitFor();
    const text = await menu.textContent();
    expect(text).toContain('Queue');
    expect(text).toContain('↩');
    expect(text).toContain('Send now');
    expect(text).toContain('⌘↩');
    expect(text).toContain('The agent reads it at its next step in this turn');
  } finally { await page.close(); }
});

const QUEUED = [
  { id: '01a210d0-0000-7000-8000-000000000001', content: 'then write the tests', attachments: [], draft: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'then write the tests' }] }] }, createdAt: '2026-11-24T00:00:00.000Z', sendAt: null, automatic: false, waitsForLimit: false },
  { id: '01a210d0-0000-7000-8000-000000000002', content: 'and update the guide', attachments: [], draft: null, createdAt: '2026-11-24T00:00:01.000Z', sendAt: null, automatic: false, waitsForLimit: false },
];

it('says the queue is paused once the chat has stayed idle, never in the gap between turns', async () => {
  const { page } = await open({ harness: 'claude', running: false, queued: QUEUED });
  try {
    const strip = page.locator('[data-slot="message-queue"]');
    await strip.waitFor();
    expect(await strip.textContent()).not.toContain('Paused');
    await expect.poll(() => strip.textContent()).toContain('Paused. Send one now, and the rest follow.');
    expect(await strip.getByRole('button', { name: 'Send now' }).count()).toBe(2);
  } finally { await page.close(); }
});

it('brings a queued message back into the box to edit, after what is typed there', async () => {
  const { page, home } = await open({ harness: 'claude', running: true, queued: QUEUED });
  try {
    await type(page, 'first this');
    await page.getByRole('button', { name: 'Edit queued message' }).first().click();
    await expect.poll(() => home.removes.length).toBe(1);
    expect(home.removes[0]).toMatchObject({ sessionId: 'chat-queue', id: QUEUED[0]!.id });
    // Its own paragraph after the typed one: sent, that's one line each.
    await expect.poll(() => page.locator('.ProseMirror p').allTextContents()).toEqual(['first this', 'then write the tests']);
    expect(await page.locator('[data-slot="message-queue"]').textContent()).not.toContain('then write the tests');
  } finally { await page.close(); }
});

// Send later and the usage-limit wait (docs/send-later.md).

it('schedules from a right-click on the idle send button, at the picked time', async () => {
  const { page, home } = await open({ harness: 'claude', running: false });
  try {
    await type(page, 'check CI on #212');
    await page.getByRole('button', { name: 'Send message' }).click({ button: 'right' });
    await page.getByRole('button', { name: /^Send later/ }).click();
    const before = Date.now();
    await page.getByRole('button', { name: /^In 1 hour/ }).click();
    await expect.poll(() => home.adds.length).toBe(1);
    expect(home.adds[0]).toMatchObject({ content: 'check CI on #212' });
    const sendAt = Date.parse(String(home.adds[0]!.sendAt));
    expect(sendAt).toBeGreaterThan(before + 59 * 60_000);
    expect(sendAt).toBeLessThan(Date.now() + 61 * 60_000);
    // Nothing was sent now, the box is empty, and it waits in the strip with a clock.
    expect(await sends(page)).toEqual([]);
    await expect.poll(() => page.locator('[data-slot="message-queue"] [data-scheduled]').count()).toBe(1);
  } finally { await page.close(); }
});

it('reads a typed time in the picker', async () => {
  const { page, home } = await open({ harness: 'claude', running: false });
  try {
    await type(page, 'write the weekly update');
    await page.getByRole('button', { name: 'Send message' }).click({ button: 'right' });
    await page.getByRole('button', { name: /^Send later/ }).click();
    await page.getByLabel('Type a time').fill('in 2 hours');
    await expect.poll(() => page.locator('[data-slot="send-later-picker"] [role="status"]').textContent()).toMatch(/↩ to send (today|tomorrow) at \d/);
    await page.getByLabel('Type a time').press('Enter');
    await expect.poll(() => home.adds.length).toBe(1);
    expect(Date.parse(String(home.adds[0]!.sendAt))).toBeGreaterThan(Date.now() + 119 * 60_000);
  } finally { await page.close(); }
});

it('offers Send later beside Queue and Send now while the chat works', async () => {
  const { page } = await open({ harness: 'claude', running: true });
  try {
    await type(page, 'one more thing');
    await page.getByRole('button', { name: 'More ways to send' }).click();
    const menu = page.locator('[data-slot="popover-content"]');
    await menu.waitFor();
    expect(await menu.textContent()).toContain('Send later');
  } finally { await page.close(); }
});

it('waits out a usage limit like a working chat: the box says when it resets, Enter queues and ⌘Enter sends', async () => {
  const resetAt = new Date(Date.now() + 2 * 60 * 60_000);
  resetAt.setSeconds(0, 0);
  const limit = { eventId: 'limit', harness: 'claude', resetAt: resetAt.toISOString(), resumeAt: new Date(resetAt.getTime() + 60_000).toISOString(), limit: '5-hour limit', stops: 1, retrying: true, autoContinue: false };
  const { page, home } = await open({ harness: 'claude', running: false, limit });
  try {
    expect(await placeholder(page)).toMatch(/^"Claude resets (at|tomorrow at) \d{1,2}:\d{2} (AM|PM)\. Your message will wait\."$/);
    await type(page, 'also update the README');
    await page.keyboard.press('Enter');
    await expect.poll(() => home.adds.length).toBe(1);
    // The home decides its time: the limit's.
    expect(home.adds[0]!.sendAt).toBeUndefined();
    expect(await sends(page)).toEqual([]);

    await type(page, 'try it now');
    await page.keyboard.press(modEnter);
    await expect.poll(() => sends(page)).toEqual(['try it now']);
    expect(home.adds).toHaveLength(1);
  } finally { await page.close(); }
});

// Repeat and Up next (docs/send-later.md).

it('repeats a message from Send later: a schedule that sends into this chat', async () => {
  const { page, home } = await open({ harness: 'claude', running: false });
  try {
    await type(page, 'check on the deploy and keep going');
    await page.getByRole('button', { name: 'Send message' }).click({ button: 'right' });
    await page.getByRole('button', { name: /^Send later/ }).click();
    await page.getByRole('button', { name: /^Repeat/ }).click();
    await page.getByRole('button', { name: /^Every hour/ }).click();
    await expect.poll(() => home.schedules.length).toBe(1);
    expect(home.schedules[0]).toMatchObject({
      prompt: 'check on the deploy and keep going', targetKind: 'session', targetSessionId: 'chat-queue',
      kind: 'every', intervalSeconds: 3600, cronExpression: null, runAt: null,
    });
    expect(home.schedules[0]!.timezone).toEqual(expect.any(String));
    // Nothing sent now, nothing queued, and the box is empty.
    expect(await sends(page)).toEqual([]);
    expect(home.adds).toEqual([]);
    await expect.poll(() => page.locator('.ProseMirror').textContent()).toBe('');
  } finally { await page.close(); }
});

it('reads "every 2 hours" typed in the picker as a repeat', async () => {
  const { page, home } = await open({ harness: 'claude', running: false });
  try {
    await type(page, 'look for new review comments');
    await page.getByRole('button', { name: 'Send message' }).click({ button: 'right' });
    await page.getByRole('button', { name: /^Send later/ }).click();
    await page.getByLabel('Type a time').fill('every 2 hours');
    await expect.poll(() => page.locator('[data-slot="send-later-picker"] [role="status"]').textContent()).toContain('to repeat every 2 hours');
    await page.getByLabel('Type a time').press('Enter');
    await expect.poll(() => home.schedules.length).toBe(1);
    expect(home.schedules[0]).toMatchObject({ kind: 'every', intervalSeconds: 7200 });
  } finally { await page.close(); }
});

it("lists this chat's schedules in Up next, and only this chat's", async () => {
  const next = new Date(Date.now() + 40 * 60_000).toISOString();
  const trigger = (id: string, chat: string, prompt: string) => ({ id, name: prompt, prompt, targetKind: 'session', targetSessionId: chat, kind: 'every', intervalSeconds: 3600, cronExpression: null, runAt: null, timezone: null, nextRunAt: next, enabled: true });
  const { page } = await open({ harness: 'claude', running: false, triggers: [trigger('mine', 'chat-queue', 'Check on progress'), trigger('theirs', 'another-chat', 'Not this one')] });
  try {
    const strip = page.locator('[data-slot="message-queue"]');
    await strip.waitFor();
    await expect.poll(() => strip.textContent()).toContain('Check on progress');
    expect(await strip.textContent()).toContain('Every hour, next');
    expect(await strip.textContent()).not.toContain('Not this one');
    expect(await strip.getByRole('button', { name: 'Pause' }).count()).toBe(1);
  } finally { await page.close(); }
});

it("shows what already went by time in Send later's History, with nothing up next, and brings a pick into view", async () => {
  const { page } = await open({ harness: 'claude', running: false });
  try {
    expect(await page.locator('[data-slot="message-queue"]').count()).toBe(0);
    await type(page, 'one more thing');
    await page.getByRole('button', { name: 'Send message' }).click({ button: 'right' });
    await page.getByRole('button', { name: /^Send later/ }).click();
    await page.getByRole('button', { name: /^History/ }).click();
    const list = page.locator('[data-slot="send-later-history"]');
    await list.waitFor();
    expect(await list.textContent()).toContain('From Check on progress');
    expect(await list.textContent()).toContain('Sent later');
    await page.getByRole('button', { name: /Check on progress and keep going/ }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __shown: string[] }).__shown)).toEqual(['sent-schedule']);
    expect(await page.locator('[data-slot="send-later-picker"]').count()).toBe(0);
  } finally { await page.close(); }
});

it('opens the ways to send from the arrow beside the send button, written or not', async () => {
  const { page, home } = await open({ harness: 'claude', running: false });
  try {
    // Written: the arrow's Send later sends it at the time.
    await type(page, 'check CI on #212');
    await page.getByRole('button', { name: 'More ways to send' }).click();
    await page.getByRole('button', { name: /^Send later/ }).click();
    await page.getByRole('button', { name: /^In 1 hour/ }).click();
    await expect.poll(() => home.adds.length).toBe(1);
    expect(home.adds[0]).toMatchObject({ content: 'check CI on #212' });

    // Not written yet: the box takes the time, and nothing is queued.
    await page.getByRole('button', { name: 'More ways to send' }).click();
    await page.getByRole('button', { name: /^Send later/ }).click();
    await page.getByRole('button', { name: /^Tomorrow morning/ }).click();
    await expect.poll(() => page.locator('[data-slot="composer-band"]').textContent()).toContain('Sends');
    expect(home.adds).toHaveLength(1);
    expect(await sends(page)).toEqual([]);
  } finally { await page.close(); }
});

it('opens the ways to send on a phone from a held send button, in view, with no arrow', async () => {
  const { page, home } = await open({ harness: 'claude', running: false, phone: true });
  try {
    await type(page, 'check CI on #212');
    expect(await page.getByRole('button', { name: 'More ways to send' }).count()).toBe(0);
    await page.locator('[data-slot="send-split"]').dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true, bubbles: true });
    const menu = page.locator('[data-slot="popover-content"]');
    await menu.waitFor();
    // It hangs from the send control, on a touch screen as wide as the fixture's box.
    const box = (await menu.boundingBox())!;
    const send = (await page.locator('[data-slot="send-split"]').boundingBox())!;
    expect(Math.abs(box.x + box.width - (send.x + send.width))).toBeLessThan(2);
    expect(box.y + box.height).toBeLessThanOrEqual(send.y);
    expect(box.y).toBeGreaterThan(0);
    await page.getByRole('button', { name: /^Send later/ }).click();
    await page.getByRole('button', { name: /^In 1 hour/ }).click();
    await expect.poll(() => home.adds.length).toBe(1);
  } finally { await page.close(); }
});
