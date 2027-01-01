/** A turn's changes and a restore, from the click to the line in the chat, in a real browser against an in-memory device. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider,useQuery} from '@tanstack/react-query';
    import {Toaster} from 'sonner';
    import {TipProvider} from './src/components/ui/tip';
    import {ChatTranscript} from './src/components/chat-ui/chat-transcript';
    import {ArtifactPreviewProvider} from './src/components/chat-ui/artifacts/artifact-preview-provider';
    import {useTurnChanges} from './src/hooks/use-turn-changes';
    import {events} from '@/lib/trpc/client';
    document.documentElement.classList.toggle('dark',new URLSearchParams(location.search).get('theme')==='dark');
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    function Chat(){
      const {data:changes}=useTurnChanges('chat-a',true,2);
      // The home puts a restore's line in the chat, and the stream brings it.
      const {data:rows}=useQuery({queryKey:['rows'],queryFn:()=>[...events],refetchInterval:100});
      return <ChatTranscript session={{id:'chat-a',startedAt:events[0].createdAt}} events={rows} isLoading={!rows} isRunning={false} hasOlder={false} isLoadingOlder={false} loadOlder={async()=>0} changes={changes}/>;
    }
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><TipProvider><ArtifactPreviewProvider><main className="flex h-dvh flex-col bg-background text-foreground"><Chat/></main></ArtifactPreviewProvider><Toaster/></TipProvider></QueryClientProvider>);
  `, [{ name: 'in-memory-home', setup(build) {
    build.onResolve({ filter: /^@\/lib\/trpc\/client$/ }, () => ({ path: 'client', namespace: 'in-memory-home' }));
    build.onResolve({ filter: /^@\/lib\/navigation(\/link)?$/ }, (args) => ({ path: args.path, namespace: 'in-memory-home' }));
    build.onLoad({ filter: /.*/, namespace: 'in-memory-home' }, (args) => ({ resolveDir: process.cwd(), loader: 'ts', contents: args.path === 'client' ? `
      import {createTRPCClient} from '@trpc/client';import {observable} from '@trpc/server/observable';
      import {createTRPCOptionsProxy} from '@trpc/tanstack-react-query';import {QueryClient} from '@tanstack/react-query';
      import {TurnChangesHome,turnChangesEvents} from '@/components/chat-ui/gallery/turn-changes-home';
      const state=new URLSearchParams(location.search).get('state')??'changes';
      export const events=turnChangesEvents(state);
      const home=new TurnChangesHome(state,events);
      window.asked=[];
      const link=()=>({op})=>observable((observer)=>{
        try{
          if(!op.path.startsWith('turnChanges.'))throw new Error('not here: '+op.path);
          window.asked.push({path:op.path,input:op.input});
          const answer=()=>{observer.next({result:{data:home.invoke(op.path,op.input,()=>{})}});observer.complete();};
          if(window.hold&&op.type==='mutation')window.answer=answer;else answer();
        }catch(error){observer.error(error);}
      });
      export const trpcClient=createTRPCClient({links:[link]});
      export const terminalTRPCClient=trpcClient;export const browserTRPCClient=trpcClient;export const voiceTRPCClient=trpcClient;
      export const trpc=createTRPCOptionsProxy({client:trpcClient,queryClient:new QueryClient()});`
      : args.path === '@/lib/navigation/link' ? 'import {createElement} from "react";export default function Link({prefetch,replace,scroll,...props}){return createElement("a",props)}'
        : 'export const useRouter=()=>({push(){},replace(){},refresh(){}});export const useSearchParams=()=>new URLSearchParams();export const usePathname=()=>"/";' }));
  } }], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

const RESTORE = 'Restore to before this turn';
async function open(state: string, { width = 900, turn = 'one' } = {}): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width, height: 760 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${fixture.url}/?state=${state}`);
  await page.locator(`[data-turn-changes="${turn}"]`).waitFor({ timeout: 10_000 }).catch((error) => { throw new Error(`${errors.join('\n')}\n${error}`); });
  return page;
}
const dialog = (page: Page) => page.getByRole('dialog');
const asked = (page: Page, path: string) => page.evaluate((name) => (window as unknown as { asked: { path: string; input: Record<string, unknown> }[] }).asked.filter((each) => each.path === name).map((each) => each.input), path);

describe("a turn's changes", () => {
  it('names what changed under each reply, and opens to one file at a time', async () => {
    const page = await open('changes');
    const turn = page.locator('[data-turn-changes="one"]');
    expect(await turn.innerText()).toMatch(/3 files changed[\s\S]*week-view\.tsx/);
    // A chip shows that file's change in this turn, right here.
    await turn.getByRole('button', { name: /week-view\.tsx/ }).click();
    await turn.getByText('localDay(event.start)').waitFor();
    expect(await asked(page, 'turnChanges.file')).toEqual([{ sessionId: 'chat-a', turnId: 'one', unit: 'a'.repeat(16), path: 'src/calendar/week-view.tsx' }]);
    expect(await turn.innerText()).toContain('whoever changed it');
    await page.close();
  });

  it('says when a turn was not recorded, and offers no restore there', async () => {
    const page = await open('incomplete');
    const turn = page.locator('[data-turn-changes="two"]');
    expect(await turn.innerText()).toBe('Changes not recorded');
    expect(await turn.getByRole('button', { name: RESTORE }).count()).toBe(0);
    await turn.getByRole('button', { name: 'Changes not recorded' }).click();
    await turn.getByText('Looking at the folder took too long.').waitFor();
    await page.close();
  });

  it('keeps folders apart and says what the list cannot vouch for', async () => {
    const page = await open('linked');
    const turn = page.locator('[data-turn-changes="two"]');
    await turn.getByRole('button', { name: /files changed/ }).click();
    await turn.getByRole('region', { name: 'team-notes' }).getByText('week-notes.md').waitFor();
    const text = await turn.innerText();
    for (const said of ['may be from that chat', '1 background task was still running', '1 file that may hold secrets']) expect(text).toContain(said);
    await page.close();
  });
});

describe('a restore', () => {
  it('shows what it will do, does exactly that, leaves a line in the chat and can be undone', async () => {
    const page = await open('changes');
    await page.locator('[data-turn-changes="one"]').getByRole('button', { name: RESTORE }).click();
    const box = dialog(page);
    await box.getByText(/4 files go back to how they were before .* including changes from 1 later turn/).waitFor();
    for (const said of ['Replace', 'Remove', 'Recreate', 'The conversation stays. Ri will remind the agent to read the files again.']) expect(await box.innerText()).toContain(said);
    // Looking changes nothing.
    expect(await asked(page, 'turnChanges.restore')).toEqual([]);
    await box.getByRole('button', { name: 'Restore 4 files' }).click();
    await box.waitFor({ state: 'detached' });
    expect(await asked(page, 'turnChanges.restore')).toEqual([expect.objectContaining({ aim: { turnId: 'one' }, requestId: 'gallery-request', planHash: '0'.repeat(64), acceptPartial: false })]);

    const line = page.locator('[data-restore="gallery-restore-1"]');
    await line.getByText(/^Restored 4 files to before/).waitFor();
    await line.getByRole('button', { name: 'Undo' }).click();
    await dialog(page).getByRole('heading', { name: 'Undo the restore' }).waitFor();
    await dialog(page).getByRole('button', { name: /^Restore \d files$/ }).click();
    await page.locator('[data-restore="gallery-restore-2"]').getByText(/^Undid a restore of/).waitFor();
    await line.getByText('Undone').waitFor();
    expect(await line.getByRole('button').count()).toBe(0);
    await page.close();
  });

  it("asks for the rest only by saying so, when some files can't go back", async () => {
    const page = await open('conflicts');
    await page.locator('[data-turn-changes="one"]').getByRole('button', { name: RESTORE }).click();
    await dialog(page).getByText('1 file stays as it is').waitFor();
    expect(await dialog(page).innerText()).toContain("Changed since the chat's last turn");
    await dialog(page).getByRole('button', { name: 'Restore the other 3 files' }).click();
    await dialog(page).waitFor({ state: 'detached' });
    expect(await asked(page, 'turnChanges.restore')).toEqual([expect.objectContaining({ acceptPartial: true })]);
    await page.close();
  });

  it('can show every file it would touch, however many', async () => {
    const page = await open('many');
    await page.locator('[data-turn-changes="one"]').getByRole('button', { name: RESTORE }).click();
    await dialog(page).getByRole('button', { name: 'Restore 501 files' }).waitFor();
    const last = dialog(page).getByText('part-501.ts');
    expect(await last.count()).toBe(0);
    await dialog(page).getByRole('button', { name: 'Show 200 more of 301' }).click();
    await dialog(page).getByRole('button', { name: 'Show 101 more of 101' }).click();
    await last.waitFor();
    expect(await dialog(page).getByRole('button', { name: /^Show \d+ more/ }).count()).toBe(0);
    await page.close();
  });

  it('cannot start while something else is working there', async () => {
    const page = await open('busy');
    await page.locator('[data-turn-changes="one"]').getByRole('button', { name: RESTORE }).click();
    await dialog(page).getByText('Stop these first, or wait').waitFor();
    expect(await dialog(page).innerText()).toContain('A terminal in this chat is running pnpm test --watch.');
    expect(await dialog(page).getByRole('button', { name: /^Restore/ }).count()).toBe(0);
    await dialog(page).getByRole('button', { name: 'Check again' }).click();
    await dialog(page).getByRole('button', { name: 'Restore 4 files' }).waitFor();
    await page.close();
  });

  it('looks at the files again every time it opens, for the same turn too', async () => {
    const page = await open('busy');
    const button = page.locator('[data-turn-changes="one"]').getByRole('button', { name: RESTORE });
    await button.click();
    await dialog(page).getByText('Stop these first, or wait').waitFor();
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await dialog(page).waitFor({ state: 'detached' });
    await button.click();
    await dialog(page).getByRole('button', { name: 'Restore 4 files' }).waitFor();
    expect(await asked(page, 'turnChanges.preview')).toHaveLength(2);
    await page.close();
  });

  it('says how it went when the dialog was closed meanwhile', async () => {
    const page = await open('stale');
    await page.locator('[data-turn-changes="one"]').getByRole('button', { name: RESTORE }).click();
    await dialog(page).getByRole('button', { name: 'Restore 4 files' }).waitFor();
    // The home answers only once the dialog is gone.
    await page.evaluate(() => { (window as unknown as { hold: boolean }).hold = true; });
    await dialog(page).getByRole('button', { name: 'Restore 4 files' }).click();
    await dialog(page).getByText('Restoring…').waitFor();
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await dialog(page).waitFor({ state: 'detached' });
    await page.evaluate(() => (window as unknown as { answer: () => void }).answer());
    await page.getByText('Nothing was restored').waitFor();
    await page.getByText('Something changed since you opened this.').waitFor();
    await page.close();
  });

  it('shows it afresh when the files moved on, and restores only what was seen last', async () => {
    const page = await open('stale');
    await page.locator('[data-turn-changes="one"]').getByRole('button', { name: RESTORE }).click();
    await dialog(page).getByRole('button', { name: 'Restore 4 files' }).click();
    await dialog(page).getByText(/Something changed since you opened this, so nothing was restored/).waitFor();
    expect(await page.locator('[data-restore]').count()).toBe(0);
    await dialog(page).getByRole('button', { name: 'Restore 4 files' }).click();
    await dialog(page).waitFor({ state: 'detached' });
    const hashes = (await asked(page, 'turnChanges.restore')).map((input) => input.planHash);
    expect(hashes).toEqual(['0'.repeat(64), `${'0'.repeat(63)}1`]);
    await page.close();
  });

  it('goes back to before the message, from a turn the agent started by itself', async () => {
    const page = await open('by-itself', { turn: 'two' });
    // The turn of the message itself changed nothing, so it has no line of its own.
    expect(await page.locator('[data-turn-changes="one"]').count()).toBe(0);
    const turn = page.locator('[data-turn-changes="two"]');
    expect(await turn.getByRole('button', { name: RESTORE }).count()).toBe(0);
    await turn.getByRole('button', { name: /files changed/ }).click();
    expect(await turn.innerText()).toContain('Restoring goes back to before the last message.');
    await turn.getByRole('button', { name: 'Restore to before the last message' }).click();
    await dialog(page).getByText(/go back to how they were before .* including changes from 1 later turn/).waitFor();
    expect(await asked(page, 'turnChanges.preview')).toEqual([{ sessionId: 'chat-a', aim: { turnId: 'one' } }]);
    await page.close();
  });

  it("keeps one that didn't finish in view until the person settles it", async () => {
    const page = await open('needs-you');
    const trouble = page.locator('[data-restore-trouble]');
    await trouble.getByText("The restore didn't finish").waitFor();
    expect(await trouble.innerText()).toMatch(/local-day\.ts\s+Couldn't be put back/);
    await trouble.getByRole('button', { name: 'Put the files back as they were' }).click();
    await page.getByText("The restore didn't finish. Every file is as it was.").waitFor();
    expect(await asked(page, 'turnChanges.settle')).toEqual([{ sessionId: 'chat-a', id: 'gallery-restore-1', choice: 'put_back' }]);
    await page.close();
  });

  it('fits a phone', async () => {
    const page = await open('conflicts', { width: 360 });
    await page.locator('[data-turn-changes="one"]').getByRole('button', { name: /files changed/ }).click();
    await page.locator('[data-turn-changes="one"]').getByRole('button', { name: RESTORE }).click();
    await dialog(page).getByRole('button', { name: 'Restore the other 3 files' }).waitFor();
    const spill = await page.evaluate(() => [document.documentElement, document.querySelector('[role=dialog]')!].map((el) => el.scrollWidth - el.clientWidth));
    expect(spill).toEqual([0, 0]);
    await page.close();
  });
});
