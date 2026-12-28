/**
 * `@scratchpad` from a message box shown on its own, as a chat beside its
 * agent shows it: no pad panel, nothing else loading the pad. The real chat
 * composer, in a real browser. The Home is played by routed tRPC answers, and
 * the composer's own `onSend` records what would go out (docs/scratchpad.md,
 * "A workstream's pad").
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {TipProvider} from '@/components/ui/tip';
    import {WorkContext} from '@/contexts/work-context';
    import {sessionKey} from '@/lib/query/session-keys';
    import {ExecutionComposer} from '@/components/executions/execution-composer';
    window.sent=[];
    const client=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});
    // The chat belongs to a workstream. Its pad is not in the cache: only the Home has it.
    client.setQueryData(sessionKey('chat-beside'),{id:'chat-beside',executionId:'exec-1',workspaceId:'agent-1',harness:'claude',type:'execution',status:'active'});
    const navigation={openAgent(){},openExecution(){},openTask(){},openNote(){},goHome(){}};
    const activity={activeSessionId:null,streamingSessionIds:new Set(),backgroundSessionIds:new Set(),pendingInputSessionIds:new Set(),setActiveExecutionId(){},setSessionStreaming(){}};
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}><TipProvider><WorkContext navigation={navigation} activity={activity}>
        <main className="bg-background text-foreground" style={{paddingTop:240}}>
          <ExecutionComposer sessionId="chat-beside" autoFocus={false} permissionMode="auto_all" harness="claude" model="opus" effort="medium"
            onSend={(text)=>{window.sent.push(text);}} />
        </main>
      </WorkContext></TipProvider></QueryClientProvider>);
  `, [], { css: true });
}, 120_000);

afterAll(async () => { await fixture?.close(); });

async function open(): Promise<{ page: Page; padRequests: () => number }> {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 700 } });
  testTimeouts(page, 10_000);
  let requests = 0;
  await page.route('**/api/trpc/executions.scratchpadGet**', (route) => {
    requests += 1;
    void route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data: { body: 'Plan the launch', updatedAt: '2026-12-15T10:00:00.000Z' } } }) });
  });
  await page.goto(fixture.url);
  return { page, padRequests: () => requests };
}

describe('@scratchpad from a message box with no pad panel', () => {
  it('loads the pad itself, so the message sends instead of waiting forever', async () => {
    const { page, padRequests } = await open();
    try {
      // The message box loads the pad on its own, before anything is typed.
      await expect.poll(padRequests).toBeGreaterThan(0);
      const editor = page.locator('.ProseMirror[contenteditable="true"]');
      await editor.click();
      await page.keyboard.type('Use @scratchpad');
      await page.locator('.slash-command-popup').getByText('Scratchpad', { exact: true }).waitFor();
      await page.keyboard.press('Enter');
      await expect.poll(() => editor.innerText()).toContain('Scratchpad');
      await page.keyboard.press('Enter');
      await expect.poll(() => page.evaluate(() => (window as unknown as { sent: string[] }).sent)).toEqual(['Use [[scratchpad]]']);
      expect(await page.getByText('The scratchpad is still loading').count()).toBe(0);
    } finally {
      await page.close();
    }
  });
});
