/**
 * Inside a chat, each tab speaks for itself, the one you're on included: the
 * bar above says only what's true for the whole chat. A tab waiting on your
 * answer must never look like one that's working.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { TipProvider } from './src/components/ui/tip';
    import { WorkContext } from './src/contexts/work-context';
    import { ExecutionChatTabs } from './src/components/executions/execution-chat-tabs';
    const at = (mins) => new Date(Date.now() + mins * 60_000).toISOString();
    const tab = (id, label, minutes, over = {}) => ({
      id, label, status: 'active', executionId: 'exec-1', tabSortKey: null, running: false, background: false,
      startedAt: at(-60 + minutes), lastActivityAt: at(-10 + minutes), lastOutcomeEventAt: at(-10 + minutes), lastViewedAt: at(-1), unreadMarkerAt: null, ...over,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(['execution', 'exec-1', 'chats'], { sessions: [
      tab('build', 'Build', 1, { running: true }),
      tab('ask', 'Ask', 2, { running: true }),
      tab('review', 'Review', 3, { lastViewedAt: at(-30) }),
      tab('server', 'Server', 4, { background: true }),
      tab('quiet', 'Quiet', 5),
      ...(new URLSearchParams(location.search).has('untitled') ? [
        tab('new', null, 6, { standInTitle: 'Now add tests for it', titleOnItsWay: true }),
        tab('named-late', null, 7, { standInTitle: 'And docs', running: true }),
        tab('empty', null, 8),
      ] : []),
    ] });
    const navigation = { openAgent() {}, openExecution() {}, openTask() {}, openNote() {}, goHome() {} };
    const activity = { activeSessionId: 'build', activeExecutionId: 'exec-1', streamingSessionIds: new Set(['build', 'ask']), backgroundSessionIds: new Set(['server']),
      pendingInputSessionIds: new Set(['ask']), setActiveExecutionId() {}, setSessionStreaming() {} };
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}><TipProvider><WorkContext navigation={navigation} activity={activity}>
        <div className="bg-background text-foreground" style={{ width: 900 }}>
          <ExecutionChatTabs sessionId="build" executionId="exec-1" onNewChat={() => {}} />
        </div>
      </WorkContext></TipProvider></QueryClientProvider>,
    );
  `, [], { css: true });
}, 120_000);

afterAll(async () => { await fixture?.close(); });

async function open(query = ''): Promise<Page> {
  const page = testTimeouts(await fixture.browser.newPage({ viewport: { width: 1000, height: 500 } }), 8_000);
  await page.goto(`${fixture.url}/${query}`);
  await page.locator('[data-slot="chat-tab"]').first().waitFor();
  return page;
}

/** Each tab's name with what its dots draw: unread, then its live state. */
async function tabs(page: Page) {
  return page.locator('[data-slot="chat-tab"]').evaluateAll((els) => els.map((el) => {
    const dots = [...el.querySelectorAll('button span[aria-hidden="true"]')].map((dot) => dot.className);
    const state = dots.map((c) => c.includes('bg-amber-500') ? 'asking' : c.includes('bg-emerald-500') ? 'working' : c.includes('ring-sky-500') ? 'background' : c.includes('bg-primary') ? 'unread' : '?');
    return `${(el as HTMLElement).innerText.trim()}${el.getAttribute('data-current') ? ' (current)' : ''}: ${state.join(' ') || '-'}`;
  }));
}

it('shows each tab its own state, the one you are on included, and a question as a question', async () => {
  const page = await open();
  try {
    expect(await tabs(page)).toEqual([
      'Build (current): working',
      'Ask: asking',
      'Review: unread',
      'Server: background',
      'Quiet: -',
    ]);
    // The pulse for a question is amber, never the green of a turn at work.
    const ask = page.locator('[data-slot="chat-tab"]', { hasText: 'Ask' }).locator('span[aria-hidden="true"]');
    expect(await ask.getAttribute('class')).toContain('animate-pulse');
  } finally { await page.close(); }
});

it('names each tab\u2019s state in All chats', async () => {
  const page = await open();
  try {
    await page.getByRole('button', { name: 'All chats' }).click();
    for (const [name, state] of [['Build', 'Working'], ['Ask', 'Needs input'], ['Server', 'Background task running']]) {
      const row = page.getByRole('button').filter({ hasText: name }).last();
      expect(await row.getByRole('img', { name: state }).count(), name).toBe(1);
    }
    expect(await page.getByRole('button').filter({ hasText: 'Quiet' }).last().getByRole('img').count()).toBe(0);
  } finally { await page.close(); }
});

it('calls a tab by its first message until its title arrives, and holds its rename until then', async () => {
  const page = await open('?untitled');
  try {
    const tab = (name: string) => page.locator('[data-slot="chat-tab"]', { hasText: name });
    expect((await tabs(page)).slice(-3)).toEqual(['Now add tests for it: -', 'And docs: working', 'Untitled chat: -']);
    // Its title is on its way, though its turn is over: nothing to rename.
    await tab('Now add tests for it').getByRole('button').first().dblclick();
    expect(await page.getByRole('textbox', { name: 'Chat title' }).count()).toBe(0);
    // None is coming, so it can be named even as it works, with the message still in view.
    await tab('And docs').getByRole('button').first().dblclick();
    const field = page.getByRole('textbox', { name: 'Chat title' });
    expect(await field.inputValue()).toBe('');
    expect(await field.getAttribute('placeholder')).toBe('And docs');
  } finally { await page.close(); }
});
