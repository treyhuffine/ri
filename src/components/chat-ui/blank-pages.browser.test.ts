/**
 * Pages that draw nothing (finished background commands) are read past, in
 * Chromium: a chat that ends in them opens at its latest message, and going
 * back through them lands on the messages before, with the reader's place kept.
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
    import React, { useCallback, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { TipProvider } from './src/components/ui/tip';
    import { ChatTranscript } from './src/components/chat-ui/chat-transcript';
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, enabled: false } } });
    const at = (minute) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();
    const row = (id, minute, more) => ({ senderSessionId: null, authorMemberId: null, phase: null, toolName: null, toolInput: null, toolIsError: null, toolExitCode: null, raw: null, externalEventId: null, externalMessageId: null, externalTurnId: null, externalToolCallId: null, externalParentToolCallId: null, sourcePartIndex: 0, partRevision: null, attachments: [], revision: 0, sessionId: 'a', id, createdAt: at(minute), updatedAt: at(minute), ...more });
    const command = (id, minute) => row(id, minute, { source: 'background_task', role: 'system', content: 'Run the tests', raw: { type: 'background_task', providerType: 'claude', phase: 'completed', status: 'completed', taskId: id, taskType: 'process' } });
    let minute = 100000;
    const commands = () => Array.from({ length: 1000 }, () => command('c' + minute, minute--)).reverse();
    // A thousand rows, of which only the conversation's few draw.
    const talk = (name, said) => { const rows = Array.from({ length: 1000 - said.length }, () => command('c' + minute, minute--)); return [...said.map((text, i) => row(name + i, minute--, { source: 'agent', role: 'assistant', content: text })), ...rows].reverse(); };
    const long = Array.from({ length: 30 }, (_, i) => i === 0 ? 'The queue flushes first.' : 'Checked step ' + i + '. '.repeat(3));
    // Newest first.
    const pages = [commands(), commands(), talk('latest', long), commands(), commands(), talk('older', ['An earlier answer.'])];
    window.__loads = 0;
    const fails = new URLSearchParams(location.search).has('fail');
    function Chat() {
      const [loaded, setLoaded] = useState(1);
      const [loading, setLoading] = useState(false);
      const loadOlder = useCallback(async () => {
        window.__loads++;
        setLoading(true);
        await new Promise(done => setTimeout(done, 20));
        setLoading(false);
        if (fails) throw new Error('offline');
        setLoaded(n => n + 1);
        return 1000;
      }, []);
      return <div className="flex h-[600px] flex-col"><ChatTranscript session={{ id: 'a', startedAt: at(0) }} events={pages.slice(0, loaded).reverse().flat()} isLoading={false} isRunning={false} hasOlder={loaded < pages.length} isLoadingOlder={loading} loadOlder={loadOlder} /></div>;
    }
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><TipProvider><Chat /></TipProvider></QueryClientProvider>);
  `, [nextFramework], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

const loads = 'window.__loads';
const log = 'document.querySelector(\'[role="log"]\').firstElementChild';

it('opens at the latest message, and reads no further', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(fixture.url);
    await page.getByText('The queue flushes first.').waitFor();
    await page.waitForTimeout(300);
    expect(await page.evaluate(loads)).toBe(2);
    expect(await page.evaluate(`${log}.scrollHeight - ${log}.clientHeight - ${log}.scrollTop`)).toBeLessThanOrEqual(1);
  } finally { await page.close(); }
});

it('goes back through blank pages in one scroll, and keeps the place', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(fixture.url);
    await page.getByText('The queue flushes first.').waitFor();
    await page.waitForTimeout(300);
    // As a wheel scrolls: it says the reader is leaving the bottom before anything moves. Without that, a chat
    // that changes size at the same moment, as on a busy computer, glides back down first.
    await page.evaluate(`${log}.dispatchEvent(new WheelEvent('wheel', { deltaY: -1000, bubbles: true })); ${log}.scrollTop = 200`);
    const top = 'document.querySelector("[data-event-id=latest5]").getBoundingClientRect().top';
    const before = await page.evaluate(top) as number;
    await page.getByText('An earlier answer.').waitFor({ state: 'attached' });
    await page.waitForTimeout(300);
    expect(await page.evaluate(loads)).toBe(5);
    expect(Math.abs(await page.evaluate(top) as number - before)).toBeLessThanOrEqual(1);
  } finally { await page.close(); }
});

it('asks once for a page that fails, and leaves the button to try again', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`${fixture.url}?fail`);
    await page.waitForTimeout(500);
    expect(await page.evaluate(loads)).toBe(1);
    expect(await page.getByRole('button', { name: 'Load earlier messages' }).isEnabled()).toBe(true);
  } finally { await page.close(); }
});
