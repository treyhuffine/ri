import { afterAll, beforeAll, expect, it } from 'vitest';
import { browserFixture } from '../src/test/fixtures/browser-fixture';
import { testTimeouts } from '../src/test/fixtures/browser-timeouts';
import { noteTitleField, openNoteChat } from './renderer-locators';

let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import {TipProvider} from '@/components/ui/tip';
    import {Dialog,DialogContent,DialogTitle,DialogTrigger} from '@/components/ui/dialog';
    import {NoteEditor} from '@/components/editor/rich-editor';
    import {SlideoutChat} from '@/components/ai-elements/slideout-chat';
    const chatMode=new URLSearchParams(location.search).get('chat');
    window.titleWrites=[];
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}><TipProvider>
        <main data-note><NoteEditor title="Saved note title" body="Saved body." onTitleChange={value=>window.titleWrites.push(value)}/></main>
        <textarea hidden aria-label="Note title" defaultValue="Inactive editor"/>
        {chatMode && <>
          <div contentEditable aria-label="Unrelated chat" suppressContentEditableWarning/>
          <div hidden aria-label="Chat about this note"><div contentEditable aria-label="Inactive chat"/></div>
          <SlideoutChat slideoutWidth={chatMode==='docked'?1400:800} collapseThreshold={1240}
            contextLabel="this note" disabled={false}
            chat={{sessionId:'note-chat',status:'ready',isLoading:false,newChat:{isPending:false}}}/>
        </>}
        <Dialog><DialogTrigger asChild><button>Quick Capture</button></DialogTrigger>
          <DialogContent><DialogTitle>Quick Capture</DialogTitle><input aria-label="Capture draft"/></DialogContent>
        </Dialog>
      </TipProvider></QueryClientProvider>
    );
  `, [{name:'chat-transport-fixture',setup(build){
    build.onLoad({filter:/components\/chat\/harness-chat\.tsx$/},()=>({loader:'tsx',contents:`
      export const HarnessChatSession=()=> <div contentEditable aria-label="Message" suppressContentEditableWarning/>;
    `}));
  }}]);
}, 60_000);

afterAll(async () => {
  await fixture?.close();
});

it.each(['bubble', 'docked'])('opens the %s note chat and leaves it open on a second lookup', async mode => {
  const page = await fixture.browser.newPage();
  testTimeouts(page, 5000);
  try {
    await page.goto(`${fixture.url}?chat=${mode}`);
    await noteTitleField(page).waitFor();
    const composer = await openNoteChat(page);
    expect(await composer.count()).toBe(1);
    await composer.fill('Retained note chat draft');
    expect(await (await openNoteChat(page)).innerText()).toBe('Retained note chat draft');
    expect(await page.getByLabel('Unrelated chat', { exact: true }).innerText()).toBe('');
  } finally {
    await page.close();
  }
});

it('reads the retained note under a modal without matching an inactive editor', async () => {
  const page = await fixture.browser.newPage();
  testTimeouts(page, 5000);
  try {
    await page.goto(fixture.url);
    await page.getByRole('button', { name: 'Quick Capture', exact: true }).click();
    await page.getByRole('dialog', { name: 'Quick Capture', exact: true }).waitFor();
    expect(await page.locator('[data-note] textarea').evaluate(el => !!el.closest('[aria-hidden="true"]')))
      .toBe(true);
    const title = noteTitleField(page);
    expect(await title.count()).toBe(1);
    expect(await title.inputValue()).toBe('Saved note title');
    expect(await page.getByRole('dialog', { name: 'Quick Capture', exact: true }).isVisible()).toBe(true);
  } finally {
    await page.close();
  }
});

it('lets packaged acceptance flows find and edit the real note title', async () => {
  const page = await fixture.browser.newPage();
  testTimeouts(page, 5000);
  try {
    await page.goto(fixture.url);
    await page.getByRole('textbox', { name: 'Note title', exact: true }).waitFor();
    const title = noteTitleField(page);
    expect(await title.count()).toBe(1);
    expect(await title.inputValue()).toBe('Saved note title');
    await title.fill('Retained desktop edit');
    expect(await title.inputValue()).toBe('Retained desktop edit');
    expect(await page.evaluate(() => (window as unknown as { titleWrites: string[] }).titleWrites))
      .toContain('Retained desktop edit');
  } finally {
    await page.close();
  }
});
