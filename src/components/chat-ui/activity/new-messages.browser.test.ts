/**
 * The New line in the real transcript, in Chromium with the app's CSS: it
 * sits between the person's last message and the steps that started what's
 * new, in the Unread mark's color, and a chat read on arrival has none. A
 * command still running at the last read counts by its folded result, and a
 * teammate's message is news.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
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

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { TipProvider } from './src/components/ui/tip';
    import { ChatTranscript } from './src/components/chat-ui/chat-transcript';
    const params = new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark', params.get('theme') === 'dark');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, enabled: false } } });
    const at = (minute) => '2026-10-19T13:' + String(minute).padStart(2, '0') + ':00.000Z';
    const base = { sessionId: 'chat', senderSessionId: null, authorMemberId: null, phase: null, toolName: null, toolInput: null, toolIsError: null, toolExitCode: null, raw: null, externalEventId: null, externalMessageId: null, externalTurnId: null, externalToolCallId: null, externalParentToolCallId: null, sourcePartIndex: 0, partRevision: null, attachments: [], revision: 0 };
    const ev = (id, source, minute, extra) => ({ ...base, id, source, role: source === 'user' ? 'user' : 'assistant', content: null, createdAt: at(minute), updatedAt: at(minute), ...extra });
    const events = [
      ev('ask', 'user', 0, { content: 'Move the Friday review to the afternoon.' }),
      ev('first', 'agent', 1, { content: 'Moved it to 2 pm.' }),
      ev('follow', 'user', 5, { content: 'Check everyone can make it.', authorMemberId: params.get('author') }),
      ev('call', 'tool_call', 6, { toolName: 'Bash', toolInput: { command: 'ri calendar free' }, externalToolCallId: 'tool' }),
      ev('result', 'tool_result', 7, { content: 'Everyone is free at 3 pm.', externalToolCallId: 'tool' }),
      ev('reply', 'agent', 8, { content: 'Moved it to 3 pm, when everyone is free.' }),
    ];
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}><TipProvider>
        <div className="flex h-[700px] flex-col bg-background text-foreground">
          <ChatTranscript session={{ id: 'chat', startedAt: at(0) }} events={events} isLoading={false} isRunning={false} hasOlder={false} isLoadingOlder={false} loadOlder={async () => 0} newSince={params.get('since')} readerMemberId={params.get('reader')} />
        </div>
        <span data-probe className="text-attention">probe</span>
      </TipProvider></QueryClientProvider>,
    );
  `, [nextFramework], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

const READ_AFTER_FIRST_REPLY = '2026-10-19T13:02:00.000Z';

for (const theme of ['light', 'dark']) {
  it(`draws the line between your message and what's new (${theme})`, async () => {
    const page = await fixture.browser.newPage({ viewport: { width: 900, height: 800 } });
    try {
      await page.goto(`${fixture.url}/?theme=${theme}&since=${encodeURIComponent(READ_AFTER_FIRST_REPLY)}`);
      const line = page.getByRole('separator', { name: 'New since you last read this chat' });
      await line.waitFor();
      expect(await line.count()).toBe(1);
      expect(await line.innerText()).toBe('New');
      // Your follow-up stays above it, the folded steps and the reply below.
      const box = async (text: string) => (await page.getByText(text, { exact: true }).first().boundingBox())!;
      const lineBox = (await line.boundingBox())!;
      const follow = await box('Check everyone can make it.');
      const steps = await box('1 tool call');
      expect(lineBox.y).toBeGreaterThan(follow.y + follow.height);
      expect(lineBox.y + lineBox.height).toBeLessThan(steps.y);
      expect(lineBox.y).toBeGreaterThan((await box('Moved it to 2 pm.')).y);
      // In the Unread mark's color, in either theme.
      const color = (selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).color);
      expect(await color('[data-new-messages]')).toBe(await color('[data-probe]'));
    } finally {
      await page.close();
    }
  });
}

it('counts a command still running at the last read by its folded result', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 800 } });
  try {
    // Read at 13:06:30: the command called at 13:06 was running, and its result came at 13:07.
    await page.goto(`${fixture.url}/?since=${encodeURIComponent('2026-10-19T13:06:30.000Z')}`);
    const line = page.getByRole('separator', { name: 'New since you last read this chat' });
    await line.waitFor();
    const steps = (await page.getByText('1 tool call', { exact: true }).boundingBox())!;
    const lineBox = (await line.boundingBox())!;
    expect(lineBox.y + lineBox.height).toBeLessThan(steps.y);
  } finally {
    await page.close();
  }
});

it('puts a teammate’s message under the line in a team chat', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 800 } });
  try {
    await page.goto(`${fixture.url}/?since=${encodeURIComponent(READ_AFTER_FIRST_REPLY)}&author=teammate&reader=me`);
    const line = page.getByRole('separator', { name: 'New since you last read this chat' });
    await line.waitFor();
    const message = (await page.getByText('Check everyone can make it.', { exact: true }).boundingBox())!;
    expect((await line.boundingBox())!.y).toBeLessThan(message.y);
    // Read by the one who wrote it, it stays above the line.
    await page.goto(`${fixture.url}/?since=${encodeURIComponent(READ_AFTER_FIRST_REPLY)}&author=me&reader=me`);
    await line.waitFor();
    const own = (await page.getByText('Check everyone can make it.', { exact: true }).boundingBox())!;
    expect((await line.boundingBox())!.y).toBeGreaterThan(own.y + own.height);
  } finally {
    await page.close();
  }
});

it('draws no line in a chat read on arrival', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 800 } });
  try {
    await page.goto(`${fixture.url}/`);
    await page.getByText('Moved it to 3 pm, when everyone is free.', { exact: true }).waitFor();
    expect(await page.locator('[data-new-messages]').count()).toBe(0);
  } finally {
    await page.close();
  }
});
