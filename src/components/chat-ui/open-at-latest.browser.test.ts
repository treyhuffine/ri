/**
 * Opening a chat lands on its latest message with no visible scrolling, in
 * Chromium with the app's CSS. A chat keeps settling for a moment after it
 * opens: a card at the top fills in, a bar appears under the transcript, a
 * handoff card at the bottom loads. None of that may show as a glide. Once it
 * has settled, new messages still follow smoothly, and a person who scrolled
 * up is never pulled back down.
 *
 * Every check samples the scroller on each animation frame, so it sees what
 * was painted, not just where the scroll ended.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import type { Plugin } from 'esbuild';
import { browserFixture } from '@/test/fixtures/browser-fixture';

/** Outside Next, as the gallery: no router behind the transcript's links. */
const nextFramework: Plugin = {
  name: 'next-framework',
  setup(build) {
    build.onResolve({ filter: /^@\/lib\/navigation(\/link)?$/ }, (args) => ({ path: args.path, namespace: 'navigation' }));
    build.onLoad({ filter: /.*/, namespace: 'navigation' }, (args) => ({
      loader: 'js',
      resolveDir: process.cwd(),
      contents: args.path === '@/lib/navigation/link'
        ? 'import {createElement} from "react";export default function Link({prefetch,replace,scroll,...props}){return createElement("a",props)}'
        : 'export const useRouter=()=>({push(){},replace(){},refresh(){}});export const useSearchParams=()=>new URLSearchParams();export const usePathname=()=>"/";',
    }));
  },
};

/** How long the transcript holds its bottom after a chat opens (`OPEN_SETTLE_MS`). */
const SETTLE_MS = 2_000;

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { TipProvider } from './src/components/ui/tip';
    import { ChatTranscript } from './src/components/chat-ui/chat-transcript';
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, enabled: false } } });
    const at = (minute) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();
    const base = { senderSessionId: null, authorMemberId: null, phase: null, toolName: null, toolInput: null, toolIsError: null, toolExitCode: null, raw: null, externalEventId: null, externalMessageId: null, externalTurnId: null, externalToolCallId: null, externalParentToolCallId: null, sourcePartIndex: 0, partRevision: null, attachments: [], revision: 0 };
    const reply = 'Checked the queue and the store. The upload runs after the flush, so a suspended app loses the rest of the batch. '.repeat(4);
    const chat = (sessionId, turns) => Array.from({ length: turns }, (_, i) => [
      { ...base, sessionId, id: sessionId + '-ask-' + i, source: 'user', role: 'user', content: 'Turn ' + i + ': what changed in the sync queue?', createdAt: at(i * 2), updatedAt: at(i * 2) },
      { ...base, sessionId, id: sessionId + '-reply-' + i, source: 'agent', role: 'assistant', content: reply, createdAt: at(i * 2 + 1), updatedAt: at(i * 2 + 1) },
    ]).flat();
    const chats = { a: chat('a', 24), b: chat('b', 18) };
    const root = createRoot(document.getElementById('root'));
    // top: a card above the messages that fills in late. bottom: a card under
    // the last message that loads late. bar: a bar under the transcript that
    // takes height from it. extra: messages that arrived since it opened.
    // Each change commits inside a frame, after that frame's sample, so a
    // sample always shows the frame painted before it: what the person saw.
    // Resolves with when it committed, to tell the frames before it from after.
    // Playwright's clock advances animation frames but not ResizeObserver.
    // Give the browser a layout and paint between the commit and the next
    // simulated frame so samples never include an unpainted layout.
    const paint = window.requestAnimationFrame.bind(window);
    window.__paint = () => new Promise(done => paint(() => paint(done)));
    window.__render = (scene) => new Promise((done) => requestAnimationFrame(() => {
      flushSync(() => draw(scene));
      done(performance.now());
    }));
    const draw = ({ session, loading = false, top = 0, bottom = 0, bar = 0, extra = 0 }) => {
      // Sending a user message explicitly scrolls to the end. Only append
      // agent replies here so a lost scroll lock cannot go unnoticed.
      const events = loading ? undefined : [...chats[session], ...chat(session + '-new', extra).filter(e => e.source === 'agent')];
      const last = events?.at(-1)?.id;
      root.render(
        <QueryClientProvider client={client}><TipProvider>
          <div className="flex h-[600px] flex-col bg-background text-foreground">
            <ChatTranscript
              session={{ id: session, startedAt: at(0) }}
              events={events}
              isLoading={loading}
              isRunning={false}
              hasOlder={false}
              isLoadingOlder={false}
              loadOlder={async () => 0}
              before={<div data-top style={{ height: top }} />}
              eventFooter={(event) => event.id === last ? <div data-bottom style={{ height: bottom }} /> : null}
            />
            <div data-bar style={{ height: bar, flexShrink: 0 }} />
          </div>
        </TipProvider></QueryClientProvider>,
      );
    };
    // Distance from the bottom on every painted frame, and where the scroller
    // sits. Read in the frame's first callback, before anything changes in it.
    window.__frames = [];
    const scroller = () => document.querySelector('[role="log"]')?.firstElementChild;
    const sample = () => {
      const el = scroller();
      if (el) window.__frames.push({ t: performance.now(), gap: el.scrollHeight - el.clientHeight - el.scrollTop, top: el.scrollTop });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    window.__mark = () => { window.__frames = []; };
  `, [nextFramework], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

interface Frame { t: number; gap: number; top: number }
type Scene = { session: string; loading?: boolean; top?: number; bottom?: number; bar?: number; extra?: number };

const render = (page: Page, scene: Scene) => page.evaluate((s) => (window as unknown as { __render(s: Scene): Promise<number> }).__render(s), scene);
const mark = (page: Page) => page.evaluate(() => (window as unknown as { __mark(): void }).__mark());
const frames = (page: Page) => page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);
/** The worst gap to the bottom among the painted frames. */
const worstGap = (all: Frame[]) => Math.max(...all.map((f) => f.gap));

async function openPage() {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 700 } });
  await page.goto(fixture.url);
  await page.waitForFunction(() => typeof (window as unknown as { __render?: unknown }).__render === 'function');
  return page;
}

/**
 * Opening holds for a bounded moment. Rendering the cards can take longer
 * than that on a busy runner, so advance browser time independently of CPU
 * speed while checking behavior inside that window.
 */
async function pauseOpeningClock(page: Page) {
  await page.clock.install({ time: new Date('2026-12-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-01T00:00:01Z'));
}

/** Advance a paused browser clock through the frame that commits the scene. */
async function renderWithClock(page: Page, scene: Scene) {
  const committed = render(page, scene);
  await page.clock.runFor(16);
  const at = await committed;
  await page.evaluate('window.__paint()');
  return at;
}

/** A card above fills in, a bar appears, then a card below loads during opening. */
async function settle(page: Page, session: string) {
  await page.clock.runFor(80);
  await renderWithClock(page, { session, top: 90 });
  await page.clock.runFor(80);
  await renderWithClock(page, { session, top: 90, bar: 40 });
  await page.clock.runFor(80);
  await renderWithClock(page, { session, top: 90, bar: 40, bottom: 320 });
  await page.clock.runFor(500);
}

it('opens at the latest message and stays there while the chat settles', async () => {
  const page = await openPage();
  try {
    await pauseOpeningClock(page);
    await renderWithClock(page, { session: 'a', loading: true });
    await page.clock.runFor(100);
    await mark(page);
    const opened = await renderWithClock(page, { session: 'a' });
    await page.clock.runFor(50);
    await settle(page, 'a');
    const painted = (await frames(page)).filter((f) => f.t > opened);
    expect(painted.at(-1)!.t - opened).toBeLessThan(SETTLE_MS);
    expect(painted.length).toBeGreaterThan(10);
    expect(painted[0]!.top).toBeGreaterThan(1_000);
    expect(worstGap(painted)).toBeLessThanOrEqual(1);
  } finally {
    await page.close();
  }
});

it('opens the next chat at its latest message too, even after scrolling up in the last one', async () => {
  const page = await openPage();
  try {
    await pauseOpeningClock(page);
    await renderWithClock(page, { session: 'a' });
    await page.clock.runFor(SETTLE_MS + 200);
    await page.mouse.move(450, 300);
    await page.mouse.wheel(0, -1_500);
    await page.evaluate('window.__paint()');
    await page.clock.runFor(300);
    // Straight to the next chat, its transcript already loaded.
    await mark(page);
    const switched = await renderWithClock(page, { session: 'b' });
    await settle(page, 'b');
    const painted = (await frames(page)).filter((f) => f.t > switched);
    expect(painted.at(-1)!.t - switched).toBeLessThan(SETTLE_MS);
    expect(painted.length).toBeGreaterThan(10);
    expect(worstGap(painted)).toBeLessThanOrEqual(1);
  } finally {
    await page.close();
  }
});

it('leaves you where you scrolled to while the chat settles', async () => {
  const page = await openPage();
  try {
    await pauseOpeningClock(page);
    const opened = await renderWithClock(page, { session: 'a' });
    await page.clock.runFor(100);
    await page.mouse.move(450, 300);
    await page.mouse.wheel(0, -800);
    await page.evaluate('window.__paint()');
    await page.clock.runFor(200);
    const before = (await frames(page)).at(-1)!;
    expect(before.gap).toBeGreaterThan(400);
    await mark(page);
    await renderWithClock(page, { session: 'a', bottom: 320, bar: 40 });
    await page.clock.runFor(500);
    const painted = await frames(page);
    expect(painted.at(-1)!.t - opened).toBeLessThan(SETTLE_MS);
    expect(painted.length).toBeGreaterThan(10);
    // The card below and the bar don't pull the view back down.
    expect(Math.min(...painted.map((f) => f.top))).toBeGreaterThanOrEqual(before.top - 1);
    expect(Math.max(...painted.map((f) => f.top))).toBeLessThanOrEqual(before.top + 1);
  } finally {
    await page.close();
  }
});

it('keeps the latest message visible when the message box resizes after the chat has settled', async () => {
  const page = await openPage();
  try {
    await pauseOpeningClock(page);
    await renderWithClock(page, { session: 'a' });
    await page.clock.runFor(SETTLE_MS + 200);
    await mark(page);
    for (const bar of [145, 35, 145]) {
      await renderWithClock(page, { session: 'a', bar });
      await page.clock.runFor(100);
    }
    const painted = await frames(page);
    expect(painted.length).toBeGreaterThan(10);
    expect(worstGap(painted)).toBeLessThanOrEqual(1);
  } finally {
    await page.close();
  }
});

it('keeps a reader who scrolled up in place as the message box shrinks and the next reply arrives', async () => {
  const page = await openPage();
  try {
    await pauseOpeningClock(page);
    await renderWithClock(page, { session: 'a', bar: 145 });
    await page.clock.runFor(SETTLE_MS + 200);
    await page.mouse.move(450, 300);
    await page.mouse.wheel(0, -800);
    await page.evaluate('window.__paint()');
    await page.clock.runFor(300);
    const before = (await frames(page)).at(-1)!;
    expect(before.gap).toBeGreaterThan(400);
    await renderWithClock(page, { session: 'a' });
    await page.clock.runFor(100);
    await renderWithClock(page, { session: 'a', extra: 2 });
    await page.clock.runFor(1_200);
    expect((await frames(page)).at(-1)!.top).toBe(before.top);
  } finally { await page.close(); }
});

it('still follows the next reply smoothly after the space below the transcript shrinks', async () => {
  const page = await openPage();
  try {
    await render(page, { session: 'a', bar: 145 });
    await page.waitForTimeout(SETTLE_MS + 300);
    for (const bar of [35, 0]) {
      await render(page, { session: 'a', bar });
      await page.evaluate('window.__paint()');
      await page.waitForTimeout(80);
    }
    // Resizing can release the scroll lock even though the last message
    // is still in view. Only appending a reply reveals that we lost it.
    await mark(page);
    await render(page, { session: 'a', extra: 2 });
    await page.waitForTimeout(1_200);
    const painted = await frames(page);
    // It glides: some frame shows it on the way down, and it arrives.
    expect(worstGap(painted)).toBeGreaterThan(20);
    expect(painted.at(-1)!.gap).toBeLessThanOrEqual(1);
  } finally {
    await page.close();
  }
});
