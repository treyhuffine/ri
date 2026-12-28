/** The real chat scratchpad pane and its real saver, against a server simulated in the page. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  fixture = await browserFixture(`
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {ScratchpadPane} from '@/components/executions/scratchpad-pane';
    window.inserted=[];
    function App() {
      const [tab,setTab]=useState('tab-1');
      return <QueryClientProvider client={new QueryClient()}>
        <div style={{height:'100vh',display:'flex',flexDirection:'column'}}>
          <button type="button" onClick={()=>setTab(t=>t==='tab-1'?'tab-2':'tab-1')}>Switch tab</button>
          <span data-tab>{tab}</span>
          <div style={{flex:1,minHeight:0,display:'flex'}}>
            <ScratchpadPane executionId="exec-1" sessionId={tab} workspaceId={null}
              onInsertText={text=>window.inserted.push({tab,text})} onInsertChip={()=>{}} />
          </div>
        </div>
      </QueryClientProvider>;
    }
    createRoot(document.getElementById('root')).render(<App />);
  `, [{
    name: 'workstream-pad-data',
    setup(api) {
      api.onResolve({ filter: /^@\/(hooks\/use-scratchpad|components\/home\/home-context|lib\/api\/(tasks|notes))$/ },
        () => ({ path: 'workstream-pad-data', namespace: 'fixture' }));
      api.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
        loader: 'tsx', resolveDir: process.cwd(), contents: `
          import {useEffect, useState, useSyncExternalStore} from 'react';
          import {ScratchpadSaver} from '@/lib/client/scratchpad-saver';
          import {mergeScratchpad} from '@/lib/scratchpad/merge';
          // The server, kept in localStorage so it outlives a reload like a real Home.
          const read=()=>JSON.parse(localStorage.getItem('test-server')||'{"body":"Stored line","n":0}');
          const write=state=>localStorage.setItem('test-server',JSON.stringify(state));
          window.writes=[];
          export const useOptionalHomeContext=()=>null;
          export const useHomeStorageScope=()=>null;
          export const tasksApi={create:async input=>({id:'task-1',...input})};
          export const notesApi={create:async input=>({id:'note-1',...input})};
          export function useWorkstreamScratchpad(executionId) {
            const [saver]=useState(()=>new ScratchpadSaver(async ({body,base})=>{
              window.writes.push({body,base});
              if (localStorage.getItem('test-offline')) throw new Error('offline');
              const state=read();
              const merged=state.body!==base;
              const next=merged?mergeScratchpad(base,body,state.body):body;
              write({body:next,n:state.n+1});
              return {record:{body:next,updatedAt:'t'+(state.n+1)},merged};
            },()=>localStorage,'ri:scratchpad-draft:v1:execution:'+executionId));
            const snapshot=useSyncExternalStore(saver.subscribe,saver.snapshot,saver.snapshot);
            useEffect(()=>{
              window.deliver=()=>{ const state=read(); saver.observe({body:state.body,updatedAt:'t'+state.n}); };
              // Another device saving, then this window refetching.
              window.push=body=>{ const state=read(); write({body,n:state.n+1}); window.deliver(); };
              if (!location.search.includes('hold')) window.deliver();
            },[saver]);
            useEffect(()=>saver.attach(),[saver]);
            return {saver,snapshot,loadError:null,retry:()=>{}};
          }
        `,
      }));
    },
  }], { css: true });
}, 60_000);

afterAll(async () => { await fixture?.close(); });

async function open(query = ''): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 700 } });
  testTimeouts(page, 10_000);
  await page.goto(fixture.url + query);
  return page;
}

const editor = (page: Page) => page.getByLabel('Scratchpad editor');
const footer = (page: Page) => page.getByRole('status');
// What the simulated server holds: the starting text until the first save.
const server = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem('test-server') ?? 'null')?.body ?? 'Stored line') as string);

async function typeAtEnd(page: Page, text: string) {
  await editor(page).click();
  await editor(page).press('ControlOrMeta+End');
  await page.keyboard.type(text);
}

describe('the chat scratchpad pane', () => {
  it('waits for the stored text before there is anything to type into, then shows it', async () => {
    const page = await open('?hold=1');
    await page.getByText('Loading…').waitFor();
    expect(await editor(page).count()).toBe(0);
    await page.evaluate(() => (window as unknown as { deliver(): void }).deliver());
    await expect.poll(() => editor(page).innerText()).toContain('Stored line');
    // Nothing was saved just for opening it.
    expect(await page.evaluate(() => (window as unknown as { writes: unknown[] }).writes)).toEqual([]);
    await page.close();
  });

  it('keeps one editor, with its undo, across tabs, and To chat goes to the tab on screen', async () => {
    const page = await open();
    await typeAtEnd(page, ' plus a thought');
    await page.getByRole('button', { name: 'Switch tab' }).click();
    await expect.poll(() => page.locator('[data-tab]').innerText()).toBe('tab-2');
    expect(await editor(page).innerText()).toContain('Stored line plus a thought');
    // Same editor: its undo history came along.
    await editor(page).focus();
    await editor(page).press('ControlOrMeta+z');
    await expect.poll(() => editor(page).innerText()).not.toContain('plus a thought');
    await editor(page).press('ControlOrMeta+a');
    await page.getByRole('button', { name: 'To chat' }).click();
    expect(await page.evaluate(() => (window as unknown as { inserted: { tab: string }[] }).inserted.at(-1)?.tab)).toBe('tab-2');
    await page.close();
  });

  it('says a save failed until one succeeds, and keeps the typing through a reload meanwhile', async () => {
    const page = await open();
    await page.evaluate(() => localStorage.setItem('test-offline', '1'));
    await typeAtEnd(page, ' written offline');
    await expect.poll(() => footer(page).innerText()).toBe('Not saved yet. Trying again.');
    expect(await server(page)).not.toContain('written offline');

    // Closing and reopening while offline loses nothing: the typing comes back from this browser.
    await page.reload();
    await expect.poll(() => editor(page).innerText()).toContain('Stored line written offline');
    await expect.poll(() => footer(page).innerText()).toBe('Not saved yet. Trying again.');

    // Back online, the next retry saves it and the warning clears.
    await page.evaluate(() => localStorage.removeItem('test-offline'));
    await expect.poll(() => server(page), { timeout: 8_000 }).toContain('written offline');
    await expect.poll(() => footer(page).innerText()).toBe('Auto-saves while you type');
    await page.close();
  });

  it("takes in another device's line without dropping the caret's own typing", async () => {
    const page = await open();
    await page.evaluate(() => localStorage.removeItem('test-server'));
    await page.reload();
    await expect.poll(() => editor(page).innerText()).toContain('Stored line');
    await page.evaluate(() => (window as unknown as { push(body: string): void }).push('Stored line\n\nFrom the phone'));
    await expect.poll(() => editor(page).innerText()).toContain('From the phone');
    await typeAtEnd(page, ' and the desk');
    await expect.poll(() => server(page)).toBe('Stored line\n\nFrom the phone and the desk');
    await page.close();
  });
});
