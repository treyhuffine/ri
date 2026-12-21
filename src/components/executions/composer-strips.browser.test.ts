/**
 * The strip on top of the message box (docs/send-later.md): Up next keeps its
 * own rounded top and lists only what will arrive, so a paused repeat isn't
 * there. Real composer. Progress and live tasks sit above this strip
 * without adding another tab to the composer.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';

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
    document.documentElement.classList.toggle('dark',params.get('theme')==='dark');
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    client.setQueryData(trpc.messageQueue.list.queryKey({sessionId:'chat-a'}),{messages:[],limit:null});
    client.setQueryData(['session','chat-a','events'],[]);
    const navigation={openAgent(){},openExecution(){},openTask(){},openNote(){},goHome(){}};
    const activity={activeSessionId:null,streamingSessionIds:new Set(),backgroundSessionIds:new Set(),pendingInputSessionIds:new Set(),setActiveExecutionId(){},setSessionStreaming(){}};
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}><TipProvider><WorkContext navigation={navigation} activity={activity}>
        <main className="bg-background text-foreground" style={{minHeight:'100vh',display:'flex',flexDirection:'column',justifyContent:'flex-end',paddingBottom:16}}>
          <div className="flex-shrink-0">
            <ExecutionComposer sessionId="chat-a" autoFocus={false} permissionMode="auto_all" harness="claude" model="opus" effort="medium" onSend={()=>{}}/>
          </div>
        </main>
      </WorkContext></TipProvider></QueryClientProvider>);
  `, [], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

async function open(): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 500 } });
  const next = new Date(Date.now() + 20 * 60_000).toISOString();
  await page.route('**/api/trpc/triggers.list**', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: [
    { id: 'r', name: 'Check on progress', prompt: 'Check on progress and keep going', targetKind: 'session', targetSessionId: 'chat-a', kind: 'every', intervalSeconds: 3600, cronExpression: null, runAt: null, timezone: null, nextRunAt: next, enabled: true },
    { id: 'p', name: 'Review check', prompt: 'Check the independent review and act on it', targetKind: 'session', targetSessionId: 'chat-a', kind: 'every', intervalSeconds: 1800, cronExpression: null, runAt: null, timezone: null, nextRunAt: null, enabled: false },
  ] } }) }));
  await page.goto(`${fixture.url}/`);
  await page.locator('[data-slot="message-queue"]').waitFor();
  return page;
}

const radius = (page: Page) => page.locator('[data-slot="message-queue"]').evaluate((el) => getComputedStyle(el).borderTopLeftRadius);

it('keeps its own rounded top on its own, and lists only what will arrive', async () => {
  const page = await open();
  try {
    expect(await radius(page)).not.toBe('0px');
    const text = await page.locator('[data-slot="message-queue"]').textContent();
    expect(text).toContain('Check on progress and keep going');
    expect(text).not.toContain('Check the independent review');
  } finally { await page.close(); }
});

it("draws the send arrow's chevron the size of the model chip's beside it", async () => {
  const page = await open();
  try {
    const size = (selector: string) => page.locator(selector).first().evaluate((el) => el.getBoundingClientRect().width);
    const model = await size('button[aria-label^="Model and settings"] svg.lucide-chevron-down');
    expect(await size('[data-slot="send-split"] svg.lucide-chevron-down')).toBe(model);
  } finally { await page.close(); }
});
