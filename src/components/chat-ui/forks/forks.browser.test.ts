/** Forking from the message to the new tab's first screen, in a real browser against an in-memory device. */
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
    const query=new URLSearchParams(location.search);const view=query.get('view');
    window.forks=[];window.retries=0;
    const controls=query.has('noFork')?null:{fork:(kind,event)=>window.forks.push({kind,id:event.id}),pending:query.has('pending')};
    const all=forkEvents(view);const own=all.filter((each)=>each.sessionId===FORK_CHAT_ID);
    const original=all.filter((each)=>each.sessionId===CHAT_ID);
    const inherited=original.slice(0,original.findIndex((each)=>each.id==='two-ask'));
    const fork=view!=='original';
    const from={sessionId:CHAT_ID,beforeEventId:query.has('end')?null:'two-ask',edited:true,history:{sessionId:CHAT_ID,throughEventId:'one-end'},native:null};
    const problem=query.has('problem');
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><TipProvider><ArtifactPreviewProvider><main className="flex h-dvh flex-col bg-background text-foreground">
      <ForkContext.Provider value={controls}><ChatTranscript session={{id:fork?FORK_CHAT_ID:CHAT_ID,startedAt:all[0].createdAt}} events={fork?[...(problem?[]:inherited),...own]:original} isLoading={false} isRunning={query.has('running')} hasOlder={false} isLoadingOlder={false} loadOlder={async()=>0}
        forkOrigin={fork&&<ForkOrigin from={from} started={own.length>0} problem={problem} onRetry={()=>{window.retries++}}/>}/></ForkContext.Provider>
    </main></ArtifactPreviewProvider><Toaster/></TipProvider></QueryClientProvider>);
  `, [{ name: 'in-memory-home', setup(build) {
    build.onResolve({ filter: /^@\/lib\/trpc\/client$/ }, () => ({ path: 'client', namespace: 'in-memory-home' }));
    build.onResolve({ filter: /^next\/(navigation|link)$/ }, (args) => ({ path: args.path, namespace: 'in-memory-home' }));
    build.onLoad({ filter: /.*/, namespace: 'in-memory-home' }, (args) => ({ resolveDir: process.cwd(), loader: 'ts', contents: args.path === 'client' ? `
      import {createTRPCClient} from '@trpc/client';import {observable} from '@trpc/server/observable';
      import {createTRPCOptionsProxy} from '@trpc/tanstack-react-query';import {QueryClient} from '@tanstack/react-query';
      import {TurnChangesHome} from '@/components/chat-ui/gallery/turn-changes-home';
      const home=new TurnChangesHome('changes',[]);
      const link=()=>({op})=>observable((observer)=>{
        try{
          if(!op.path.startsWith('turnChanges.'))throw new Error('not here: '+op.path);
          observer.next({result:{data:home.invoke(op.path,op.input,()=>{})}});observer.complete();
        }catch(error){observer.error(error);}
      });
      export const trpcClient=createTRPCClient({links:[link]});
      export const terminalTRPCClient=trpcClient;export const browserTRPCClient=trpcClient;
      export const trpc=createTRPCOptionsProxy({client:trpcClient,queryClient:new QueryClient()});`
      : args.path === 'next/link' ? 'import {createElement} from "react";export default function Link({prefetch,replace,scroll,...props}){return createElement("a",props)}'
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
const origin = (page: Page) => page.locator('[data-slot="fork-origin"]');

describe('a message', () => {
  it('forks from a reply, or goes back to before what the person said', async () => {
    const page = await open('view=original');
    const reply = page.locator('[data-event-id="one-reply"]').getByRole('button', { name: 'Fork from here' });
    await reply.click();
    const asked = page.locator('[data-event-id="two-ask"]');
    await asked.hover();
    await asked.getByRole('button', { name: 'Edit and resend' }).click();
    expect(await forks(page)).toEqual([{ kind: 'reply', id: 'one-reply' }, { kind: 'edit', id: 'two-ask' }]);
    await page.close();
  });

  it('offers nothing in the turn under way, while a fork is being made, or where a chat can\'t be forked', async () => {
    const running = await open('view=original&running');
    expect(await running.getByRole('button', { name: 'Fork from here' }).count()).toBe(1);
    expect(await running.getByRole('button', { name: 'Edit and resend' }).count()).toBe(1);
    await running.close();
    const pending = await open('view=original&pending');
    expect(await pending.getByRole('button', { name: 'Fork from here' }).first().isDisabled()).toBe(true);
    await pending.close();
    const without = await open('view=original&noFork');
    expect(await without.getByRole('button', { name: /Fork from here|Edit and resend/ }).count()).toBe(0);
    await without.close();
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
