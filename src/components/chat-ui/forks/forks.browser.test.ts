/** Going back to a message, to fork from it or to change it, in a real browser against an in-memory Home. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {Toaster} from 'sonner';
    import {TipProvider} from './src/components/ui/tip';
    import {ChatTranscript} from './src/components/chat-ui/chat-transcript';
    import {ArtifactPreviewProvider} from './src/components/chat-ui/artifacts/artifact-preview-provider';
    import {ForkContext} from './src/components/chat-ui/forks/fork-actions';
    import {ForkOrigin} from './src/components/chat-ui/forks/fork-origin';
    import {forkEvents,FORK_CHAT_ID} from './src/components/chat-ui/gallery/turn-changes-home';
    import {CHAT_ID} from './src/components/chat-ui/gallery/fixtures';
    import {useForkChat} from './src/hooks/use-fork-chat';
    import {useRuntimeStatus,useSessionEvents} from './src/hooks/use-execution';
    const query=new URLSearchParams(location.search);const view=query.get('view');
    window.forks=[];window.retries=0;
    const controls=query.has('noFork')?null:{chatId:view==='original'?CHAT_ID:FORK_CHAT_ID,fork:(id)=>window.forks.push(id),pending:query.has('pending'),edit(){}};
    // The chat itself, with the hooks it's shown with in Ri.
    function Chat(){
      const {data:events}=useSessionEvents(CHAT_ID);const {data:runtime}=useRuntimeStatus(CHAT_ID);
      const {edit,isPending}=useForkChat(CHAT_ID,()=>{});
      return <ForkContext.Provider value={{chatId:CHAT_ID,fork(){},edit,pending:isPending}}><ChatTranscript session={{id:CHAT_ID,startedAt:all[0].createdAt}} events={events} isLoading={!events} isRunning={!!runtime?.running} hasOlder={false} isLoadingOlder={false} loadOlder={async()=>0}/></ForkContext.Provider>;
    }
    const all=forkEvents(view);const own=all.filter((each)=>each.sessionId===FORK_CHAT_ID);
    const original=all.filter((each)=>each.sessionId===CHAT_ID);
    const inherited=original.slice(0,original.findIndex((each)=>each.id==='two-ask'));
    const fork=view!=='original';
    const from={...(query.has('replaced')&&{replaced:true}),sessionId:CHAT_ID,beforeEventId:query.has('end')?null:'two-ask',edited:true,history:{sessionId:CHAT_ID,throughEventId:'one-end'},native:null};
    const problem=query.has('problem');
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><TipProvider><ArtifactPreviewProvider><main className="flex h-dvh flex-col bg-background text-foreground">
      {view==='chat'?<Chat/>:<ForkContext.Provider value={controls}><ChatTranscript session={{id:fork?FORK_CHAT_ID:CHAT_ID,startedAt:all[0].createdAt}} events={fork?[...(problem?[]:inherited),...own]:original} isLoading={false} isRunning={query.has('running')} hasOlder={false} isLoadingOlder={false} loadOlder={async()=>0}
        forkOrigin={fork&&<ForkOrigin from={from} started={own.length>0} problem={problem} onRetry={()=>{window.retries++}}/>}/></ForkContext.Provider>}
    </main></ArtifactPreviewProvider><Toaster/></TipProvider></QueryClientProvider>);
  `, [{ name: 'in-memory-home', setup(build) {
    build.onResolve({ filter: /^@\/lib\/trpc\/client$/ }, () => ({ path: 'client', namespace: 'in-memory-home' }));
    build.onResolve({ filter: /^@\/lib\/navigation(\/link)?$/ }, (args) => ({ path: args.path, namespace: 'in-memory-home' }));
    build.onLoad({ filter: /.*/, namespace: 'in-memory-home' }, (args) => ({ resolveDir: process.cwd(), loader: 'ts', contents: args.path === 'client' ? `
      import {createTRPCClient} from '@trpc/client';import {observable} from '@trpc/server/observable';
      import {createTRPCOptionsProxy} from '@trpc/tanstack-react-query';import {QueryClient} from '@tanstack/react-query';
      import {GalleryRuntime} from '@/components/chat-ui/gallery/runtime';
      const home=new GalleryRuntime('message-edits','sent');
      window.sent=[];window.answer=null;
      const link=()=>({op})=>observable((observer)=>{
        (async()=>{
          if(op.path==='sessions.messagesPost'){
            window.sent.push(op.input.body);
            // Held until the test lets it go, as a Home stopping its agent takes a moment.
            const refusal=await new Promise((resolve)=>{window.answer=resolve});
            if(refusal)throw new Error(refusal);
          }
          observer.next({result:{data:await home.invoke(op.path,op.input)}});observer.complete();
        })().catch((error)=>observer.error(error));
      });
      export const trpcClient=createTRPCClient({links:[link]});
      export const terminalTRPCClient=trpcClient;export const browserTRPCClient=trpcClient;export const voiceTRPCClient=trpcClient;
      export const trpc=createTRPCOptionsProxy({client:trpcClient,queryClient:new QueryClient()});`
      : args.path === '@/lib/navigation/link' ? 'import {createElement} from "react";export default function Link({prefetch,replace,scroll,...props}){return createElement("a",props)}'
        : 'export const useRouter=()=>({push(){},replace(){},refresh(){}});export const useSearchParams=()=>new URLSearchParams();export const usePathname=()=>"/";' }));
  } }], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

async function open(query: string, width = 900): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width, height: 760 } });
  await page.goto(`${fixture.url}/?${query}`);
  await page.locator('[data-event-id]').first().waitFor({ timeout: 10_000 });
  return page;
}
const forks = (page: Page) => page.evaluate(() => (window as unknown as { forks: unknown[] }).forks);
const sent = (page: Page) => page.evaluate(() => (window as unknown as { sent: unknown[] }).sent);
/** Let the Home answer for a changed message, with why not when it's refused. */
const answer = async (page: Page, refusal: string | null = null) => {
  await page.waitForFunction(() => !!(window as unknown as { answer: unknown }).answer);
  await page.evaluate((why) => { const home = window as unknown as { answer: ((why: string | null) => void) | null }; home.answer!(why); home.answer = null; }, refusal);
};
/** What's been said, in order, by what it says. */
const said = (page: Page) => page.locator('[data-event-id]').evaluateAll((all) => all.map((each) => each.getAttribute('data-event-id')!).filter((id) => /ask|reply/.test(id)));
const editor = (page: Page) => page.locator('[data-slot="message-editor"]');
const box = (page: Page) => editor(page).locator('[contenteditable="true"]');
/** The buttons under a message that can be seen. */
const buttons = (page: Page, id: string) => page.locator(`[data-event-id="${id}"]`).getByRole('button').evaluateAll((all) => all.filter((each) => getComputedStyle(each).opacity !== '0').map((each) => each.getAttribute('aria-label')));
async function edit(page: Page, id = 'two-ask') {
  const message = page.locator(`[data-event-id="${id}"]`);
  await message.hover();
  await message.getByRole('button', { name: 'Edit', exact: true }).click();
  // The cursor lands in it a moment after it opens.
  await page.waitForFunction(() => !!document.activeElement?.closest('[data-slot="message-editor"]'));
}
const origin = (page: Page) => page.locator('[data-slot="fork-origin"]');

describe('a message', () => {
  it('forks from a reply', async () => {
    const page = await open('view=original');
    await page.locator('[data-event-id="one-reply"]').getByRole('button', { name: 'Fork from here' }).click();
    expect(await forks(page)).toEqual(['one-reply']);
    await page.close();
  });

  it('keeps the buttons under what the person said out of sight until it\'s hovered, then shows them together', async () => {
    const page = await open('view=original');
    expect(await buttons(page, 'two-ask')).toEqual([]);
    await page.locator('[data-event-id="two-ask"]').hover();
    await expect.poll(() => buttons(page, 'two-ask')).toEqual(['Copy message', 'Send to chat', 'Edit']);
    await page.mouse.move(0, 0);
    await expect.poll(() => buttons(page, 'two-ask')).toEqual([]);
    await page.close();
  });

  it('offers no fork of a reply under way, only its message to change, and nothing where a chat can\'t go back', async () => {
    const running = await open('view=original&running');
    expect(await running.getByRole('button', { name: 'Fork from here' }).count()).toBe(1);
    expect(await running.getByRole('button', { name: 'Edit' }).count()).toBe(2);
    await running.close();
    const pending = await open('view=original&pending');
    expect(await pending.getByRole('button', { name: 'Fork from here' }).first().isDisabled()).toBe(true);
    await pending.close();
    const without = await open('view=original&noFork');
    expect(await without.getByRole('button', { name: /Fork from here|Edit/ }).count()).toBe(0);
    await without.close();
  });
});

describe('changing a message', () => {
  it('opens the same words in another window, and closes there once it is over here', async () => {
    const page = await open('view=original');
    const [second] = await Promise.all([page.context().waitForEvent('page'), page.evaluate(() => { window.open(location.href, '_blank', 'popup,width=900,height=760'); })]);
    await second.locator('[data-event-id]').first().waitFor({ timeout: 10_000 });
    await edit(page);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Rewritten here');
    await edit(second);
    await expect.poll(() => box(second).innerText()).toBe('Rewritten here');
    expect(await box(page).innerText()).toBe('Rewritten here');

    await editor(page).getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => editor(second).count()).toBe(0);
    expect(await second.evaluate(() => Object.keys(localStorage).filter(key => key.includes('edit:')))).toEqual([]);
    await page.context().close();
  });

  it('opens where it is, and leaves everything alone until it\'s sent', async () => {
    const page = await open('view=chat');
    const words = await page.locator('[data-event-id="two-ask"]').innerText();
    await edit(page);
    const original = await box(page).innerText();
    expect(words).toContain(original);
    await page.keyboard.type(' But smaller.');
    await page.keyboard.press('Escape');
    await editor(page).waitFor({ state: 'detached' });
    expect(await page.locator('[data-event-id="two-ask"]').innerText()).not.toContain('But smaller.');
    await edit(page);
    expect(await box(page).innerText()).toBe(original);
    await page.keyboard.type(' But smaller.');
    await editor(page).getByRole('button', { name: 'Cancel' }).click();
    await editor(page).waitFor({ state: 'detached' });
    expect(await sent(page)).toEqual([]);
    expect(await said(page)).toEqual(['one-ask', 'one-reply', 'two-ask', 'two-reply']);
    await page.close();
  });

  it('goes on from the new words right there, as soon as they\'re sent, and keeps what was said before', async () => {
    const page = await open('view=chat');
    await edit(page);
    const original = await box(page).innerText();
    await page.keyboard.type(' In blue.');
    await editor(page).getByRole('button', { name: 'Send' }).click();
    // The Home hasn't answered yet, and it already reads as sent, with the agent at work on it.
    await editor(page).waitFor({ state: 'detached' });
    await page.getByText(`${original} In blue.`).waitFor();
    expect(await page.locator('[data-event-id="two-reply"]').count()).toBe(0);
    expect(await page.locator('[data-event-id="one-reply"]').count()).toBe(1);
    await expect.poll(() => sent(page)).toMatchObject([{ content: `${original} In blue.`, replaces: 'two-ask' }]);
    const id = ((await sent(page)) as Array<{ id: string }>)[0]!.id;

    await answer(page);
    await page.getByText('I went on from your message as it is now.').waitFor();
    expect(await said(page)).toEqual(['one-ask', 'one-reply', `${id}-reply`]);
    expect(await page.locator(`[data-event-id="${id}"]`).count()).toBe(1);
    expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes('edit:')))).toEqual([]);

    await page.getByRole('button', { name: 'Edited' }).click();
    const before = page.getByRole('dialog', { name: 'Earlier version' });
    await before.getByText('Weeks start on Monday now').waitFor();
    expect(await before.innerText()).toContain(original);
    expect(await before.innerText()).not.toContain('In blue.');
    expect(await before.getByRole('link', { name: 'Open in a tab' }).getAttribute('href')).toContain('gallery-earlier');
    await page.keyboard.press('Escape');
    await before.waitFor({ state: 'detached' });

    // It's a message like any other, so it can be changed again.
    await edit(page, id);
    await page.keyboard.type(' Or green.');
    await editor(page).getByRole('button', { name: 'Send' }).click();
    await editor(page).waitFor({ state: 'detached' });
    await expect.poll(() => sent(page)).toMatchObject([{ replaces: 'two-ask' }, { content: `${original} In blue. Or green.`, replaces: id }]);
    await answer(page);
    await page.close();
  });

  it('comes back as it was when it\'s refused, still open with the new words, and over a look elsewhere', async () => {
    const page = await open('view=chat');
    await edit(page);
    await page.keyboard.type(' Kept.');
    await page.keyboard.press('Enter');
    await expect.poll(() => said(page)).not.toContain('two-reply');
    await answer(page, 'The computer is offline.');
    await page.getByText("Couldn't change your message").waitFor();
    await page.getByText('The computer is offline.').waitFor();
    expect(await box(page).innerText()).toContain('Kept.');
    expect(await said(page)).toContain('two-reply');
    await page.reload();
    await box(page).waitFor();
    expect(await box(page).innerText()).toContain('Kept.');
    await editor(page).getByRole('button', { name: 'Cancel' }).click();
    await page.reload();
    await page.locator('[data-event-id="two-ask"]').waitFor();
    expect(await editor(page).count()).toBe(0);
    await page.close();
  });

  it('can put the files back first, and takes it back', async () => {
    const page = await open('view=original');
    await edit(page);
    await editor(page).getByText('Files changed after this message.').waitFor();
    await editor(page).getByRole('button', { name: 'Restore files first' }).click();
    // Escape in the preview closes the preview, not the message.
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    expect(await editor(page).count()).toBe(1);
    await editor(page).getByRole('button', { name: 'Restore files first' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^Restore \d/ }).click();
    await editor(page).getByText('The files are back to how they were before this message.').waitFor();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    expect(await editor(page).getByRole('button', { name: 'Undo' }).count()).toBe(1);
    expect(await sent(page)).toEqual([]);
    await page.close();
  });

  it('fits a phone', async () => {
    const page = await open('view=original', 340);
    await edit(page);
    await editor(page).getByRole('button', { name: 'Restore files first' }).waitFor();
    const over = await editor(page).evaluate((root) => [root, ...root.querySelectorAll('*')].filter((each) => each.getBoundingClientRect().right > innerWidth + 0.5).length);
    expect(over).toBe(0);
    const [cancel, send] = await Promise.all(['Cancel', 'Send'].map((name) => editor(page).getByRole('button', { name }).boundingBox()));
    expect(cancel!.y + cancel!.height / 2).toBeCloseTo(send!.y + send!.height / 2, 0);
    await page.close();
  });
});

describe('an earlier version opened in a tab', () => {
  it('says which chat it\'s of, and offers nothing about files', async () => {
    const page = await open('view=started&replaced');
    expect(await origin(page).innerText()).toContain('Earlier version of');
    expect(await origin(page).getByRole('button', { name: /Restore/ }).count()).toBe(0);
    await page.close();
  });
});

describe('a new fork', () => {
  it('shows what it starts with, then where it\'s from, and puts the files back or not', async () => {
    const page = await open('view=new');
    const order = await page.evaluate(() => [...document.querySelectorAll('[data-event-id],[data-slot="fork-origin"]')].map((each) => each.getAttribute('data-event-id') ?? 'origin').filter((id) => /reply|ask|origin/.test(id)));
    expect(order).toEqual(['one-ask', 'one-reply', 'origin']);
    await origin(page).getByText('with changes made after this point').waitFor();
    await origin(page).getByRole('button', { name: 'Restore files to this point' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^Restore \d/ }).click();
    await origin(page).getByText('The files are back to how they were at this point.').waitFor();
    await page.getByRole('dialog').waitFor({ state: 'detached' });

    await origin(page).getByRole('button', { name: 'Undo' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^(Undo|Restore|Put)/ }).first().click();
    await origin(page).getByRole('button', { name: 'Restore files to this point' }).waitFor();
    await page.close();
  });

  it('says nothing about files once it has started, or when it goes on from the end', async () => {
    const started = await open('view=started');
    const order = await started.evaluate(() => [...document.querySelectorAll('[data-event-id],[data-slot="fork-origin"]')].map((each) => each.getAttribute('data-event-id') ?? 'origin').filter((id) => /reply|ask|origin/.test(id)));
    expect(order).toEqual(['one-ask', 'one-reply', 'origin', 'three-ask', 'three-reply']);
    expect(await origin(started).getByRole('button', { name: /Restore/ }).count()).toBe(0);
    await started.close();
    const end = await open('view=new&end');
    expect(await origin(end).getByRole('button', { name: /Restore/ }).count()).toBe(0);
    await end.close();
  });

  it('says when the earlier messages didn\'t load, and asks again', async () => {
    const page = await open('view=started&problem');
    await origin(page).getByText('The earlier messages couldn\'t be loaded.').waitFor();
    await origin(page).getByRole('button', { name: 'Try again' }).click();
    expect(await page.evaluate(() => (window as unknown as { retries: number }).retries)).toBe(1);
    await page.close();
  });

  it('fits a phone', async () => {
    const page = await open('view=new', 340);
    await origin(page).getByRole('button', { name: 'Restore files to this point' }).waitFor();
    const over = await page.evaluate(() => [...document.querySelectorAll('[data-slot="fork-origin"], [data-slot="fork-origin"] *')].filter((each) => each.getBoundingClientRect().right > innerWidth + 0.5).length);
    expect(over).toBe(0);
    await page.close();
  });
});
