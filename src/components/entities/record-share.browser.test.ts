/** Send to chat and Copy link, from a note's row and an open note or task, in a real browser. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {Toaster} from './src/components/system/toast';
    import {TipProvider} from './src/components/ui/tip';
    import {HOTKEYS,matchesHotkey} from './src/constants/commands';
    import {WorkContext} from './src/contexts/work-context';
    import {NoteRow} from './src/components/notes/note-row';
    import {EntityActionsMenu} from './src/components/entities/entity-detail-header';
    import {EntitySheet} from './src/components/entities/entity-sheet';
    import {NoteSlideout} from './src/components/notes/note-slideout';
    import {ConfirmProvider} from './src/components/system/confirm-dialog';
    import {DashboardProvider,useDashboard} from './src/contexts/dashboard-context';
    import {ChatInputEditor} from './src/components/chat/editor/chat-input-editor';
    import {NoteEditor} from './src/components/editor/rich-editor';
    const params=new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark',params.get('theme')==='dark');
    window.opened=[];window.saved=[];
    const note={id:'note-1',title:'Launch ideas',bodyExcerpt:'Three ways to open the launch.',bodyLen:30,createdAt:'2026-12-20T12:00:00Z',areaId:null,taskId:null,kind:'note'};
    const navigation={openExecution:id=>window.opened.push('chat:'+id),openCurrentChat:id=>window.opened.push('main:'+id),openNote:id=>window.opened.push('note:'+id),openTask:id=>window.opened.push('task:'+id),openAgent(){},goHome(){}};
    function Fixture(){const box=React.useRef(null);React.useEffect(()=>{window.message=()=>box.current?.getMarkerOutput().text;},[]);
      const [open,setOpen]=React.useState(params.has('sheet'));
      // A slide-over's own shortcut, as note-slideout and task-slideout listen for it.
      React.useEffect(()=>{const full=e=>{if(matchesHotkey(e,HOTKEYS.openFullPage))window.opened.push('full page');};document.addEventListener('keydown',full);return()=>document.removeEventListener('keydown',full);},[]);
      return <main style={{padding:8,maxWidth:680}}>
        <section aria-label="Notes"><NoteRow note={note} onUpdate={()=>{}} onArchive={()=>{}} onOpen={id=>window.opened.push('note:'+id)}/></section>
        <EntitySheet open={open} label="Task" onClose={()=>{window.opened.push('closed');setOpen(false);}}><EntityActionsMenu record={{kind:'task',id:'task-1',title:'Book the venue'}} onArchive={()=>{}}/></EntitySheet>
        {params.has('editors')&&<><section aria-label="Message box" style={{marginTop:40}}><ChatInputEditor ref={box} ariaLabel="Message" onSubmit={()=>{}}/></section>
        <section aria-label="Note body"><NoteEditor title="" body="Before" onTitleChange={()=>{}} onBodyChange={text=>window.saved.push(text)}/></section></>}
      </main>;}
    // The dashboard's own navigation around the real slide-over, as dashboard.tsx has them.
    function Dashboard(){const {activeView,openNote,openNoteId,popSlideout,closeAllSlideouts}=useDashboard();window.view=activeView;
      return <main><button onClick={()=>openNote('note-1')}>Open the note</button><NoteSlideout noteId={openNoteId} onClose={popSlideout} onCloseAll={closeAllSlideouts} hasHistory={false}/><Toaster position="bottom-left" closeButton/></main>;}
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><TipProvider>{params.has('dashboard')?<ConfirmProvider><DashboardProvider><Dashboard/></DashboardProvider></ConfirmProvider>:<WorkContext navigation={navigation} activity={{activeSessionId:params.get('onscreen')}}><Fixture/><Toaster position="bottom-left" closeButton/></WorkContext>}</TipProvider></QueryClientProvider>);
  `, [{ name: 'record-share-data', setup(b) {
    const modules: Record<string, string> = {
      // Every call the page makes, answered from here and kept for the test to read.
      '@/lib/trpc/client': `
        const now='2026-12-29T12:00:00Z';
        const chat=(id,label,rest={})=>({id,label,type:'execution',workspaceId:'agent-1',agentName:'Website',lastActivityAt:now,updatedAt:now,harness:'claude',standInTitle:null,...rest});
        window.busy=window.busy??{};window.fail=null;window.calls=[];
        const answers={
          'coordination.targets':input=>[chat('idle','Plan the launch'),chat('main',null,{type:'coordinator'}),chat('working','Fix the build')].filter(c=>!input.search||(c.label??'').toLowerCase().includes(input.search.toLowerCase())),
          'sessions.runtimeStatusGet':({params})=>({running:params.id==='working',backgroundTasks:false,backgroundTaskIds:[]}),
          'sessions.get':({params})=>({id:params.id,effort:window.persistent?'persistent':'high',goal:null}),
          'notes.get':()=>({id:'note-1',title:'Launch ideas',body:'Three ways to open the launch.',kind:'note',createdAt:now,updatedAt:now,areaId:null,taskId:null,status:'active',attachments:[]}),
          'entities.sessionsGet':()=>({sessions:[{id:'idle',label:'Plan the launch'}]}),
          'workspaces.list':()=>[{id:'agent-1',name:'Website'}],
          'messageQueue.list':()=>({messages:[],limit:window.limit?{resumeAt:window.limit}:null}),
          'entities.titlesGet':({query})=>({titles:query.refs==='note:note-1'?[{type:'note',id:'note-1',title:'Launch ideas',status:'active'}]:[]}),
        };
        const read=path=>async input=>answers[path]?.(input)??null;
        const write=path=>async input=>{
          window.calls.push({path,input:JSON.parse(JSON.stringify(input))});
          if(window.fail&&(!window.failOn||window.failOn===path)){const message=window.fail;window.fail=null;throw new Error(message);}
          return {id:'saved',...(input?.body??{})};
        };
        const make=(path,leaf)=>new Proxy(()=>{},{get:(_,name)=>leaf(path,name)??make([...path,name],leaf)});
        export const trpcClient=make([],(path,name)=>name==='query'?read(path.join('.')):name==='mutate'?write(path.join('.')):undefined);
        export const trpc=make([],(path,name)=>name==='queryKey'||name==='pathKey'||name==='mutationKey'?input=>[path.join('.'),input]:name==='queryOptions'?input=>({queryKey:[path.join('.'),input],queryFn:()=>read(path.join('.'))(input)}):name==='mutationOptions'?options=>({mutationFn:write(path.join('.')),...options}):undefined);
        export const createAppTRPCClient=()=>trpcClient;`,
      '@/components/home/home-context': `export const useOptionalHomeContext=()=>({home:{kind:new URLSearchParams(location.search).has('team')?'team':'personal',id:'home-1'},viewer:{id:'me'},capabilities:{privatePlanning:true}});export const useHomeContext=useOptionalHomeContext;export const useHomeStorageScope=()=>null;export const useHomeDocumentScope=()=>null;export const usePersonalServices=()=>true;export const useHomeDraftScope=()=>null;`,
      '@/components/spaces/space-root': `export const useSpace=()=>null;`,
      // Beside the slide-over's own frame and menu, what it shows has its own tests.
      '@/components/ai-elements/slideout-chat': `export const SlideoutChat=()=>null;export const useDocumentChat=()=>({});`,
      '@/components/shared/linked-references': `export const LinkedReferences=()=>null;`,
      '@/components/chat-ui/edits/entity-history-button': `export const EntityHistoryButton=()=>null;`,
      '@/components/chat-ui/edits/entity-change-banner': `export const EntityChangeBanner=()=>null;`,
      '@/components/entities/entity-agent-view': `export const EntityAgentView=()=>null;`,
      '@/components/spaces/shared-note-body': `export const SharedNoteBody=()=>null;`,
      '@/components/team/team-document-controls': `export const TeamAudience=()=>null;export const TeamEntityHistory=()=>null;`,
      '@/components/team/team-areas': `export const TeamAreaSelect=()=>null;`,
      '@/components/shared/area-select': `export const AreaSelect=()=>null;`,
      '@/components/shared/task-picker': `export const TaskPicker=()=>null;`,
      '@/components/spaces/team-label': `export const TeamLabel=()=>null;`,
      '@/hooks/use-default-selection': `export const useDefaultSelection=()=>({harness:'claude',model:'opus',effort:'high',variant:null});export const useSetDefaultSelection=()=>({mutate(){}});`,
      '@/hooks/use-harness-models': `export const useHarnessModels=()=>({models:[{id:'opus',label:'Opus'}]});export const useRefreshHarnessModels=()=>({mutate(){}});export const harnessModelsQueryOptions=()=>({queryKey:['models'],queryFn:async()=>({models:[]})});`,
      '@/lib/navigation': `export const useRouter=()=>({push:url=>window.opened.push('page:'+url),back(){}});export const useSearchParams=()=>new URLSearchParams(location.search);export const usePathname=()=>'/';`,
    };
    for (const [name, contents] of Object.entries(modules)) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
      b.onResolve({ filter: new RegExp(`^${escaped}$`) }, () => ({ path: name, namespace: 'share-data' }));
      b.onLoad({ filter: new RegExp(`^${escaped}$`), namespace: 'share-data' }, () => ({ contents, loader: 'tsx', resolveDir: process.cwd() }));
    }
  } }], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

async function open(query = '', viewport = { width: 1000, height: 900 }): Promise<Page> {
  const touch = viewport.width < 500;
  const context = await fixture.browser.newContext({ viewport, hasTouch: touch, isMobile: touch, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  testTimeouts(page, 5000);
  await page.goto(`${fixture.url}/?${query}`);
  return page;
}
const calls = (page: Page) => page.evaluate('window.calls') as Promise<{ path: string; input: unknown }[]>;
const opened = (page: Page) => page.evaluate('window.opened') as Promise<string[]>;
const pick = async (page: Page, menu: string, item: string) => {
  await page.getByRole('button', { name: menu, exact: true }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
};
const shot = async (page: Page, name: string) => {
  if (process.env.RI_SHARE_SCREENSHOTS) await page.screenshot({ path: `${process.env.RI_SHARE_SCREENSHOTS}/${name}.png` });
};

it('sends a note with a message to an idle chat, and stays put', async () => {
  const page = await open();
  try {
    await page.getByRole('region', { name: 'Notes' }).hover();
    await pick(page, 'More note actions', 'Send to chat');
    const dialog = page.getByRole('dialog', { name: 'Send to chat' });
    await dialog.waitFor();
    const send = dialog.getByRole('button', { name: 'Send to chat', exact: true });
    expect(await send.isDisabled()).toBe(true);
    await dialog.getByRole('button', { name: /^Plan the launch/ }).click();
    await dialog.getByRole('textbox', { name: 'Your message, optional' }).fill('Turn this into a plan.');
    await shot(page, 'send-note');
    await send.click();
    await dialog.waitFor({ state: 'detached' });

    const [sent, ...rest] = await calls(page);
    expect(rest).toEqual([]);
    expect(sent.path).toBe('sessions.messagesPost');
    expect(sent.input).toMatchObject({ params: { id: 'idle' }, body: { content: 'Turn this into a plan.\n\n[[note:note-1]]' } });
    // Nothing in the menu or the window reached the row, which would have opened the note.
    expect(await opened(page)).toEqual([]);

    await page.getByText('Sent to Plan the launch').waitFor();
    await page.getByRole('button', { name: 'Open chat' }).click();
    expect(await opened(page)).toEqual(['chat:idle']);
  } finally { await page.context().close(); }
});

it('keeps the words when a send fails, and sends that message once', async () => {
  const page = await open();
  try {
    await page.getByRole('region', { name: 'Notes' }).hover();
    await pick(page, 'More note actions', 'Send to chat');
    const dialog = page.getByRole('dialog', { name: 'Send to chat' });
    await dialog.getByRole('button', { name: /^Plan the launch/ }).click();
    const words = dialog.getByRole('textbox', { name: 'Your message, optional' });
    await words.fill('Read this.');
    await page.evaluate(() => { Reflect.set(window, 'fail', 'Your Ri could not be reached.'); });
    await dialog.getByRole('button', { name: 'Send to chat', exact: true }).click();
    await page.getByText('Your Ri could not be reached.').waitFor();
    expect(await words.inputValue()).toBe('Read this.');
    await dialog.getByRole('button', { name: 'Send to chat', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    const ids = (await calls(page)).map((call) => (call.input as { body: { id: string } }).body.id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  } finally { await page.context().close(); }
});

it('waits behind a working chat, and joins the turn of one that works for hours', async () => {
  for (const persistent of [false, true]) {
    const page = await open();
    try {
      await page.evaluate((value) => { Reflect.set(window, 'persistent', value); }, persistent);
      await page.getByRole('region', { name: 'Notes' }).hover();
      await pick(page, 'More note actions', 'Send to chat');
      const dialog = page.getByRole('dialog', { name: 'Send to chat' });
      await dialog.getByRole('button', { name: /^Fix the build/ }).click();
      await dialog.getByRole('button', { name: 'Send to chat', exact: true }).click();
      await dialog.waitFor({ state: 'detached' });
      const [call] = await calls(page);
      if (persistent) {
        expect(call.path).toBe('sessions.messagesPost');
        await page.getByText('Sent to Fix the build').waitFor();
      } else {
        expect(call.path).toBe('messageQueue.add');
        // With no words, the note goes alone, and Edit in the queue has its chip.
        expect(call.input).toMatchObject({ sessionId: 'working', content: '[[note:note-1]]' });
        expect(JSON.stringify(call.input)).toContain('"title":"Launch ideas"');
        await page.getByText('Waiting in Fix the build').waitFor();
      }
    } finally { await page.context().close(); }
  }
});

it('opens a main chat where main chats live', async () => {
  const page = await open();
  try {
    await page.getByRole('region', { name: 'Notes' }).hover();
    await pick(page, 'More note actions', 'Send to chat');
    const dialog = page.getByRole('dialog', { name: 'Send to chat' });
    await dialog.getByRole('button', { name: /^Agent main chat/ }).click();
    await dialog.getByRole('button', { name: 'Send to chat', exact: true }).click();
    await page.getByRole('button', { name: 'Open chat' }).click();
    expect(await opened(page)).toEqual(['main:agent-1']);
  } finally { await page.context().close(); }
});

it('starts a new chat from an open task, named after it when there are no words', async () => {
  const page = await open('sheet');
  try {
    await pick(page, 'More actions', 'Send to chat');
    const dialog = page.getByRole('dialog', { name: 'Send to chat' });
    await dialog.getByRole('radio', { name: 'New chat', exact: true }).click();
    const send = dialog.getByRole('button', { name: 'Send to chat', exact: true });
    expect(await send.isDisabled()).toBe(true);
    await dialog.getByRole('combobox', { name: 'Filter by agent' }).selectOption('agent-1');
    await shot(page, 'send-task-new-chat');
    await send.click();
    await dialog.waitFor({ state: 'detached' });
    const [created, sent] = await calls(page);
    expect(created.input).toMatchObject({ body: { label: 'Book the venue' } });
    expect(sent.input).toMatchObject({ body: { content: '[[task:task-1]]' } });
    await page.getByText('New chat started').waitFor();
  } finally { await page.context().close(); }
});

it('opens the chat from the confirmation over an open task, and leaves the task open when that is dismissed', async () => {
  for (const [viewport, press] of [[{ width: 1000, height: 900 }, 'click'], [{ width: 390, height: 760 }, 'tap']] as const) {
    const page = await open('sheet', viewport);
    try {
      const sendIt = async () => {
        await page.getByRole('button', { name: 'More actions', exact: true })[press]();
        await page.getByRole('menuitem', { name: 'Send to chat', exact: true })[press]();
        const dialog = page.getByRole('dialog', { name: 'Send to chat' });
        await dialog.getByRole('button', { name: /^Plan the launch/ })[press]();
        await dialog.getByRole('button', { name: 'Send to chat', exact: true })[press]();
        await dialog.waitFor({ state: 'detached' });
      };
      await sendIt();
      await page.getByRole('button', { name: 'Close toast' })[press]();
      await page.getByText('Sent to Plan the launch').waitFor({ state: 'detached' });
      expect(await opened(page)).toEqual([]);

      await sendIt();
      await page.getByRole('button', { name: 'Open chat' })[press]();
      await expect.poll(() => opened(page)).toEqual(['chat:idle']);
    } finally { await page.context().close(); }
  }
});

it('puts an open note away for the chat it opens, from the confirmation and from the chats that mention it', async () => {
  for (const phone of [false, true]) {
    const page = await open('dashboard', phone ? { width: 390, height: 760 } : { width: 1400, height: 900 });
    const press = (name: string | RegExp, role: 'button' | 'menuitem' = 'button') => page.getByRole(role, { name, exact: true })[phone ? 'tap' : 'click']();
    const view = () => page.evaluate('window.view') as Promise<{ kind: string; id?: string }>;
    try {
      const note = page.getByRole('dialog', { name: 'Note', exact: true });
      await press('Open the note');
      await note.getByText('Three ways to open the launch.').waitFor();
      const send = async () => {
        await press('More actions');
        await press('Send to chat', 'menuitem');
        const dialog = page.getByRole('dialog', { name: 'Send to chat' });
        await dialog.getByRole('button', { name: /^Plan the launch/ })[phone ? 'tap' : 'click']();
        await dialog.getByRole('textbox', { name: 'Your message, optional' }).focus();
        await page.keyboard.press('ControlOrMeta+Enter');
        await dialog.waitFor({ state: 'detached' });
      };
      await send();
      await shot(page, `slideout-sent${phone ? '-phone' : ''}`);
      await press('Close toast');
      await page.getByText('Sent to Plan the launch').waitFor({ state: 'detached' });
      expect(await note.isVisible()).toBe(true);

      await send();
      await press('Open chat');
      await note.waitFor({ state: 'detached' });
      expect(await view()).toMatchObject({ kind: 'execution', id: 'idle' });
      // ⌘Enter never reached the note, whose own ⌘Enter opens its full page.
      expect(await opened(page)).toEqual([]);

      await page.evaluate(() => window.history.replaceState(null, '', '/?dashboard'));
      await press('Open the note');
      await press('1 sessions reference this');
      await press('Plan the launch');
      await note.waitFor({ state: 'detached' });
      expect(await view()).toMatchObject({ kind: 'execution', id: 'idle' });
    } finally { await page.context().close(); }
  }
});

it('sends on ⌘Enter, and never hands the key to what is behind the window', async () => {
  const page = await open('sheet');
  try {
    await pick(page, 'More actions', 'Send to chat');
    const dialog = page.getByRole('dialog', { name: 'Send to chat' });
    const words = dialog.getByRole('textbox', { name: 'Your message, optional' });
    await words.fill('Find three places.');
    // Nowhere to send it yet, so the words stay.
    await page.keyboard.press('ControlOrMeta+Enter');
    expect(await words.inputValue()).toBe('Find three places.');
    expect(await calls(page)).toEqual([]);
    await dialog.getByRole('button', { name: /^Plan the launch/ }).click();
    await words.focus();
    await page.keyboard.press('ControlOrMeta+Enter');
    await dialog.waitFor({ state: 'detached' });
    expect((await calls(page)).map((call) => call.path)).toEqual(['sessions.messagesPost']);
    expect(await opened(page)).toEqual([]);
  } finally { await page.context().close(); }
});

it('tries a new chat again in the chat the first try made', async () => {
  const page = await open('sheet');
  try {
    await page.evaluate(() => { Reflect.set(window, 'failOn', 'sessions.messagesPost'); Reflect.set(window, 'fail', 'This month is over budget.'); });
    await pick(page, 'More actions', 'Send to chat');
    const dialog = page.getByRole('dialog', { name: 'Send to chat' });
    await dialog.getByRole('radio', { name: 'New chat', exact: true }).click();
    await dialog.getByRole('combobox', { name: 'Filter by agent' }).selectOption('agent-1');
    const send = dialog.getByRole('button', { name: 'Send to chat', exact: true });
    await send.click();
    await page.getByText('This month is over budget.').waitFor();
    await send.click();
    await dialog.waitFor({ state: 'detached' });
    const all = await calls(page) as { path: string; input: { params: { id: string }; body: { id?: string; sessionId?: string } } }[];
    expect(all).toHaveLength(4);
    const [created, sent, createdAgain, sentAgain] = all;
    expect(created.input.body.sessionId).toBeTruthy();
    expect(createdAgain.input.body.sessionId).toBe(created.input.body.sessionId);
    expect(sentAgain.input.params.id).toBe(sent.input.params.id);
    expect(sentAgain.input.body.id).toBe(sent.input.body.id);
  } finally { await page.context().close(); }
});

it('lists the chat on screen first, and says when a usage limit lets a message go', async () => {
  const page = await open('onscreen=working');
  try {
    await page.evaluate(() => { Reflect.set(window, 'limit', new Date(Date.now() + 3 * 3600_000).toISOString()); });
    await page.getByRole('region', { name: 'Notes' }).hover();
    await pick(page, 'More note actions', 'Send to chat');
    const dialog = page.getByRole('dialog', { name: 'Send to chat' });
    const first = dialog.getByLabel('Chats by recent activity').getByRole('button').first();
    await first.waitFor();
    expect(await first.innerText()).toMatch(/Fix the build\s+Website · Open now/);
    await dialog.getByRole('button', { name: /^Plan the launch/ }).click();
    await dialog.getByRole('button', { name: 'Send to chat', exact: true }).click();
    await page.getByText(/^It goes when the usage limit resets, (tomorrow )?at \d+:\d\d [AP]M\.$/).waitFor();
    expect((await calls(page)).map((call) => call.path)).toEqual(['messageQueue.add']);
  } finally { await page.context().close(); }
});

it('closes the window alone on Escape, and gives focus back to the menu button', async () => {
  const page = await open('sheet');
  try {
    await pick(page, 'More actions', 'Send to chat');
    const dialog = page.getByRole('dialog', { name: 'Send to chat' });
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    expect(await opened(page)).toEqual([]);
    await expect.poll(() => page.evaluate(() => document.activeElement?.outerHTML.slice(0, 160))).toContain('aria-label="More actions"');
  } finally { await page.context().close(); }
});

it('copies the link @ writes, which names the team in a team', async () => {
  for (const [query, link] of [['', '[[note:note-1]]'], ['team', '[[note:home-1/note-1]]']]) {
    const page = await open(query);
    try {
      await page.getByRole('region', { name: 'Notes' }).hover();
      await pick(page, 'More note actions', 'Copy link');
      await page.getByText('Link copied').waitFor();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
      expect(await opened(page)).toEqual([]);
      await page.getByRole('button', { name: 'More note actions', exact: true }).click();
      expect(await page.getByRole('menuitem', { name: 'Send to chat' }).count()).toBe(query ? 0 : 1);
      await shot(page, `menu${query && '-team'}`);
    } finally { await page.context().close(); }
  }
});

it('pastes a link as its chip in a message box and in a note', async () => {
  const page = await open('editors');
  try {
    const paste = async (text: string) => {
      await page.evaluate((value) => navigator.clipboard.writeText(value), text);
      await page.keyboard.press('ControlOrMeta+v');
    };
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.click();
    await page.keyboard.type('Read ');
    await paste('[[note:note-1]]');
    await box.getByText('Launch ideas').waitFor();
    await page.keyboard.type('first');
    expect(await page.evaluate('window.message()')).toBe('Read [[note:note-1]] first');
    // One this Home doesn't have says so, and another Home's stays as it was pasted. Both still send.
    await paste('\n[[task:gone]] [[note:team-9/n1]]');
    await box.getByText('Task not found').waitFor();
    expect(await page.evaluate('window.message()')).toBe('Read [[note:note-1]] first\n[[task:gone]] [[note:team-9/n1]]');

    const body = page.getByRole('region', { name: 'Note body' }).locator('.rich-editor-body');
    await body.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' ');
    await paste('[[note:note-1]]');
    await body.getByText('Launch ideas').waitFor();
    await shot(page, 'pasted');
    await expect.poll(() => page.evaluate('window.saved.at(-1)?.trim()')).toBe('Before [[note:note-1]]');
  } finally { await page.context().close(); }
});

it('drops the team from a link pasted into that team, so it counts as a reference there', async () => {
  const page = await open('editors&team');
  try {
    const body = page.getByRole('region', { name: 'Note body' }).locator('.rich-editor-body');
    await body.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' ');
    await page.evaluate(() => navigator.clipboard.writeText('[[note:home-1/note-1]] [[note:team-9/n1]]'));
    await page.keyboard.press('ControlOrMeta+v');
    await expect.poll(() => page.evaluate('window.saved.at(-1)?.trim()')).toBe('Before [[note:note-1]] [[note:team-9/n1]]');
  } finally { await page.context().close(); }
});

it('fits a phone without scrolling sideways', async () => {
  const page = await open('theme=dark', { width: 375, height: 760 });
  try {
    await page.getByRole('button', { name: 'More note actions', exact: true }).tap();
    await page.getByRole('menuitem', { name: 'Send to chat', exact: true }).tap();
    const dialog = page.getByRole('dialog', { name: 'Send to chat' });
    await dialog.waitFor();
    // No keyboard over the chats until a box is tapped.
    expect(await page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('dialog');
    expect(await dialog.getByRole('button', { name: 'Send to chat', exact: true }).evaluate((el) => el.getBoundingClientRect().height)).toBe(40);
    await shot(page, 'send-note-phone');
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  } finally { await page.context().close(); }
});
