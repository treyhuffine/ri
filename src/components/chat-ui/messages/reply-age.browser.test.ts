/**
 * A chat at rest says when it finished under its latest reply, and nowhere
 * else: not on older replies, not while it works, not before it has answered.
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
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, enabled: false } } });
    const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000 - 5_000).toISOString();
    const base = { sessionId: 'chat', senderSessionId: null, authorMemberId: null, phase: null, toolName: null, toolInput: null, toolIsError: null, toolExitCode: null, raw: null, externalEventId: null, externalMessageId: null, externalTurnId: null, externalToolCallId: null, externalParentToolCallId: null, sourcePartIndex: 0, partRevision: null, attachments: [], revision: 0 };
    const ev = (id, source, minutesAgo, content) => ({ ...base, id, source, role: source === 'user' ? 'user' : 'assistant', content, createdAt: at(minutesAgo), updatedAt: at(minutesAgo) });
    const events = [
      ev('ask', 'user', 60, 'Move the Friday review.'),
      ev('first', 'agent', 50, 'Moved it to 2 pm.'),
      ev('follow', 'user', 10, 'Check everyone can make it.'),
      ev('note', 'agent', 8, 'Checking the calendars.'),
      ev('reply', 'agent', 4, 'Moved it to 3 pm, when everyone is free.'),
      ...(params.has('asked') ? [ev('again', 'user', 1, 'And tell the team.')] : []),
    ];
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}><TipProvider>
        <div className="flex h-[700px] flex-col bg-background text-foreground">
          <ChatTranscript session={{ id: 'chat', startedAt: at(60) }} events={events} isLoading={false} isRunning={params.has('running')} hasOlder={false} isLoadingOlder={false} loadOlder={async () => 0} />
        </div>
      </TipProvider></QueryClientProvider>,
    );
  `, [nextFramework], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

async function ages(query = ''): Promise<string[]> {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 800 } });
  try {
    await page.goto(`${fixture.url}/?${query}`);
    await page.getByText('Moved it to 3 pm, when everyone is free.').waitFor();
    for (const id of ['first', 'reply']) expect(await page.locator(`[data-event-id="${id}"]`).count()).toBe(1);
    const shown = await page.locator('[data-event-id]:has([data-slot="message-age"])').evaluateAll((els) => els.map((el) => `${el.getAttribute('data-event-id')}: ${el.querySelector('[data-slot="message-age"]')!.textContent}`));
    // Always there, not only under the pointer.
    for (const age of await page.locator('[data-slot="message-age"]').all()) expect(await age.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
    return shown;
  } finally { await page.close(); }
}

it('says when the chat finished, under its latest reply only', async () => {
  expect(await ages()).toEqual(['reply: 4m ago']);
});

it('says nothing while the agent works, or before it has answered', async () => {
  expect(await ages('running')).toEqual([]);
  expect(await ages('asked')).toEqual([]);
});
