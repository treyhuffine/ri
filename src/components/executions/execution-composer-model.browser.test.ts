/**
 * Picking a model, then Send straight from the open menu, in a real browser.
 * That click closes the menu, which saves the pick, and presses Send at the
 * same time, so the message has to wait its turn. The Home is played by routed
 * tRPC responses.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';

let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  fixture = await browserFixture(`
    import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {Toaster} from 'sonner';
    import {TipProvider} from './src/components/ui/tip';
    import {WorkContext} from './src/contexts/work-context';
    import {ExecutionComposer} from './src/components/executions/execution-composer';
    import {HarnessChat} from './src/components/chat/harness-chat';
    const params=new URLSearchParams(location.search);
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    if (params.has('empty')) client.setQueryData(['session','chat-model','events'],[]);
    window.__log=[];
    const text=node=>(node?.text??'')+(node?.content??[]).map(text).join('');
    const navigation={openAgent(){},openExecution(){},openTask(){},openNote(){},goHome(){}};
    const activity={activeSessionId:null,streamingSessionIds:new Set(),backgroundSessionIds:new Set(),pendingInputSessionIds:new Set(),setActiveExecutionId(){},setSessionStreaming(){}};
    function Chat(){
      const [switching,setSwitching]=useState(false);
      return <ExecutionComposer sessionId="chat-model" autoFocus={false} permissionMode="auto_all" harness="codex" model="sol" effort="high" switchingProvider={switching}
        onSwitchProvider={(next,draft)=>{window.__log.push(['new chat',next.model,text(draft?.doc)]);setSwitching(true);}}
        onSend={message=>{window.__log.push(['send',message]);}}/>;
    }
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}><TipProvider><WorkContext navigation={navigation} activity={activity}>
        <main className="bg-background text-foreground p-4" style={{paddingTop:params.has('main')?0:560,marginLeft:+(params.get('left')??0),width:+(params.get('width')??900),height:740,display:'flex',flexDirection:'column'}}>{params.has('main')?<HarnessChat/>:<Chat/>}</main><Toaster/>
      </WorkContext></TipProvider></QueryClientProvider>);
  `, [{ name: 'no-router', setup(build) {
    build.onResolve({ filter: /^@\/lib\/navigation$/ }, () => ({ path: 'navigation', namespace: 'no-router' }));
    build.onLoad({ filter: /.*/, namespace: 'no-router' }, () => ({ loader: 'js', contents: `
      const router={push(){},replace(){}}, search=new URLSearchParams();
      export const useRouter=()=>router; export const useSearchParams=()=>search; export const usePathname=()=>'/'; export const useParams=()=>({});` }));
  } }], { css: true });
}, 120_000);

afterAll(async () => { await fixture?.close(); });

const model = (id: string, label: string) => ({ id, label, availability: 'available', supportedEfforts: ['low', 'medium', 'high'] });
const CATALOGS: Record<string, { models: ReturnType<typeof model>[]; enabled: string[] }> = {
  codex: { models: [model('sol', '6.1 Sol'), model('astra', '6 Astra'), model('older', 'Older Codex')], enabled: ['sol', 'astra'] },
  claude: { models: [model('opus', 'Opus')], enabled: ['opus'] },
};

/** Opens the composer with a message typed. `saves` answers the model change. */
async function open(query: string, saves: { change?: () => Promise<boolean>; list?: () => Promise<void> } = {}, width = 1000): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width, height: 760 } });
  const log = (entry: unknown[]) => page.evaluate(item => { (window as unknown as { __log: unknown[] }).__log.push(item); }, entry);
  await page.route('**/api/trpc/**', async route => {
    const request = route.request(), url = new URL(request.url());
    const name = url.pathname.split('/').pop()!;
    const answer = (data: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data } }) });
    const input = JSON.parse(request.method() === 'GET' ? url.searchParams.get('input') ?? '{}' : request.postData() ?? '{}');
    if (name === 'harness.modelsGet') {
      const { provider, scope } = input.query;
      const catalog = CATALOGS[provider] ?? { models: [], enabled: [] };
      return answer({ source: 'provider', enabledModelIds: catalog.enabled, customModelIds: [], defaultModel: catalog.enabled[0] ?? null, defaultVariant: null, defaultEffort: 'high',
        models: catalog.models.filter(item => scope === 'catalog' || catalog.enabled.includes(item.id)) });
    }
    const chat = (id: string, harness: string, running: string) => ({ id, harness, model: running, modelVariant: null, effort: 'high', serviceTier: null, permissionMode: 'auto_all',
      type: 'coordinator', workspaceId: null, executionId: null, status: 'active', label: null, createdAt: '2026-12-01T09:00:00.000Z', updatedAt: '2026-12-01T09:00:00.000Z' });
    if (name === 'coordinatorChat.list') return answer({ session: chat('main-1', 'codex', 'sol') });
    if (name === 'coordinatorChat.create') { await log(['new main chat', input.body]); return answer({ session: chat('main-2', 'claude', 'opus') }); }
    if (name === 'sessions.get') return answer(input.params.id === 'main-2' ? chat('main-2', 'claude', 'opus') : chat('main-1', 'codex', 'sol'));
    if (name === 'sessions.eventsGet') return answer(query === 'main' && input.params.id === 'main-1' ? [{ id: 'said', sessionId: 'main-1', role: 'user', source: 'user', content: 'Earlier words', createdAt: '2026-12-01T09:00:00.000Z', attachments: [] }] : []);
    if (name === 'harness.recentModelsGet') return answer({ models: [] });
    if (name === 'harness.modelFavoritesGet') return answer({ favorites: [] });
    if (name === 'harness.authGet') return answer({ revision: 1, authState: input.body.harness in CATALOGS ? 'connected' : 'disconnected', hasSubscription: true, binary: { installed: input.body.harness in CATALOGS } });
    if (name === 'harness.modelsEnabledPut') { await saves.list?.(); await log(['list', input.body.enabledModelIds]); return answer({}); }
    if (name.startsWith('sessions.') && request.method() !== 'GET' && 'model' in (input.body ?? {})) {
      const saved = await saves.change?.() ?? true;
      await log([saved ? 'saved' : 'refused', input.body.model]);
      return saved ? answer({ id: 'chat-model' })
        : route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'The Home is busy', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } }) });
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Not in this test', code: -32004, data: { code: 'NOT_FOUND', httpStatus: 404 } } }) });
  });
  await page.goto(`${fixture.url}/?${query}`);
  await page.locator('.ProseMirror').click();
  await page.keyboard.type('Ship it');
  await page.getByRole('button', { name: /^Model and settings:/ }).click();
  await page.locator('[data-model-picker]').getByRole('option').first().waitFor();
  return page;
}
const pick = async (page: Page, name: string) => {
  await page.getByRole('combobox', { name: 'Search models' }).fill(name);
  await page.locator('[data-model-picker]').getByRole('option', { name: new RegExp(`^${name}`) }).click();
};
const send = (page: Page) => page.getByRole('button', { name: 'Send message', exact: true }).click();
const log = (page: Page) => page.evaluate(() => (window as unknown as { __log: unknown[][] }).__log);
const box = (page: Page) => page.locator('.ProseMirror').innerText();

it.each([
  ['a chat between the sidebar and a side panel', 252, 618],
  ['a wide chat', 252, 1254],
])('centers the model menu on the composer in %s', async (_name, left, width) => {
  const page = await open(`left=${left}&width=${width}`, {}, 1506);
  try {
    await expect.poll(async () => {
      const [row, menu] = [(await page.locator('[data-composer-controls]').boundingBox())!, (await page.locator('[data-slot="popover-content"]').boundingBox())!];
      return {
        centered: Math.abs(row.x + row.width / 2 - (menu.x + menu.width / 2)) <= 1,
        // A chat narrower than the menu lets it out evenly, never far over the sidebar.
        overChat: menu.x >= left - 16 && menu.x + menu.width <= left + width + 16,
        nearButton: row.y - (menu.y + menu.height) >= 0 && row.y - (menu.y + menu.height) <= 8,
      };
    }).toEqual({ centered: true, overChat: true, nearButton: true });
  } finally { await page.close(); }
});

it('keeps the model menu on screen from a narrow chat at the edge', async () => {
  const page = await open('left=1106&width=400', {}, 1506);
  try {
    await expect.poll(async () => {
      const menu = (await page.locator('[data-slot="popover-content"]').boundingBox())!;
      return menu.x >= 0 && menu.x + menu.width <= 1506;
    }).toBe(true);
  } finally { await page.close(); }
});

it('sends once the chat is on the model just picked', async () => {
  let release = () => {};
  const page = await open('', { change: () => new Promise(resolve => { release = () => resolve(true); }) });
  try {
    await pick(page, '6 Astra');
    await send(page);
    await page.locator('[data-model-picker]').waitFor({ state: 'detached' });
    await page.waitForTimeout(150);
    expect(await log(page)).toEqual([]);
    expect(await box(page)).toBe('Ship it');
    release();
    await expect.poll(() => log(page)).toEqual([['saved', 'astra'], ['send', 'Ship it']]);
    expect((await box(page)).trim()).not.toBe('Ship it');
  } finally { await page.close(); }
});

it('keeps the words when the model can’t be changed, and says so', async () => {
  const page = await open('', { change: async () => false });
  try {
    await pick(page, '6 Astra');
    await send(page);
    await page.getByText('Could not change the model').waitFor();
    await page.waitForTimeout(150);
    expect(await log(page)).toEqual([['refused', 'astra']]);
    expect(await box(page)).toBe('Ship it');
    // The same words go out on the next press, on the model the chat still has.
    await send(page);
    await expect.poll(() => log(page)).toEqual([['refused', 'astra'], ['send', 'Ship it']]);
  } finally { await page.close(); }
});

it('doesn’t hold a message while a model joins Visible models', async () => {
  let release = () => {};
  const page = await open('', { list: () => new Promise<void>(resolve => { release = resolve; }) });
  try {
    await pick(page, 'Older Codex');
    await send(page);
    await expect.poll(() => log(page)).toEqual([['saved', 'older'], ['send', 'Ship it']]);
    release();
    await expect.poll(async () => (await log(page)).at(-1)).toEqual(['list', ['sol', 'astra', 'older']]);
  } finally { await page.close(); }
});

it('leaves the words to the new chat when a pick replaces an empty one', async () => {
  const page = await open('empty');
  try {
    await pick(page, 'Opus');
    // Send is already off by the time the click lands, so press it the way a person would.
    const target = (await page.getByRole('button', { name: 'Send message', exact: true }).boundingBox())!;
    await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2, { delay: 60 });
    await page.waitForTimeout(200);
    expect(await log(page)).toEqual([['new chat', 'opus', 'Ship it']]);
  } finally { await page.close(); }
});

it.each([['one with history', 'main', true], ['an empty one', 'main&empty', false]])('moves the words to the main chat that replaces %s', async (_, query, asks) => {
  const page = await open(query);
  try {
    await pick(page, 'Opus');
    if (asks) await page.getByRole('button', { name: 'Start new chat', exact: true }).click();
    else await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Model and settings: Opus/ }).waitFor();
    await expect.poll(() => box(page)).toBe('Ship it');
    const [entry, ...others] = await log(page);
    expect(entry).toMatchObject(['new main chat', { providerId: 'claude', model: 'opus' }]);
    expect(entry[1]).not.toHaveProperty('draft');
    expect(others).toEqual([]);
  } finally { await page.close(); }
});
