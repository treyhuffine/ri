import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

// RI_MODEL_MENU_BROWSER_TEST=1 pnpm exec vitest run src/components/chat-ui/model-menu/model-menu.browser.test.ts
const enabled = process.env.RI_MODEL_MENU_BROWSER_TEST === '1';
vi.setConfig({ testTimeout: 15_000 });
let browser: Browser;
let server: http.Server;
let address: string;

beforeAll(async () => {
  if (!enabled) return;
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
      import React, {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
      import {TipProvider} from './src/components/ui/tip';
      import {ComposerProviderMenu} from './src/components/executions/composer-provider-menu';
      import {ChatInputEditor} from './src/components/chat/editor/chat-input-editor';
      import {ModelMenuPreview} from './src/components/chat-ui/gallery/model-menu-preview';
      import {ModelControl} from './src/components/workspaces/launcher/launch-controls';
      import {RunsOnPicker} from './src/components/triggers/runs-on-picker';
      import {Dialog as DialogPrimitive} from 'radix-ui';
      import {useSettingsStore,openSettings} from './src/components/settings/settings-store';
      import {SettingsDestinationProvider} from './src/components/settings/settings-destination';
      function App() {
        const params = new URLSearchParams(location.search);
        document.documentElement.classList.toggle('dark',params.has('dark'));
        const [open,setOpen] = useState(false);
        const [model,setModel] = useState('gpt-6.1-sol');
        const [effort,setEffort] = useState('high');
        const [speed,setSpeed] = useState('default');
        const [switched,setSwitched] = useState(null);
        const [launch,setLaunch] = useState({harness:'codex',model:'gpt-6.1-sol',effort:'high',variant:null});
        const [schedule,setSchedule] = useState(params.has('opencode') ? {provider:'opencode',model:'anthropic/claude-sonnet-5-5',effort:null,serviceTier:null} : {provider:'codex',model:'gpt-6.1-sol',effort:'high',serviceTier:null});
        const settings = useSettingsStore();
        const preview = params.get('preview');
        return <TipProvider><main style={params.has('bottom')?{position:'fixed',left:24,bottom:24}:{padding:24}}>
          {preview ? <ModelMenuPreview state={preview} /> : params.has('schedule') ? <>
            <RunsOnPicker value={schedule} onChange={change=>setSchedule(current=>({...current,...change}))}/>
            <output hidden aria-label="Schedule selection">{JSON.stringify(schedule)}</output>
          </> : params.has('launcher') ? <DialogPrimitive.Root open>
            <DialogPrimitive.Content aria-label="New chat" aria-describedby={undefined} style={{position:'fixed',top:100,left:100,width:600,padding:24,overflow:'hidden'}}>
              <DialogPrimitive.Title>New chat</DialogPrimitive.Title>
              <ModelControl selection={launch} label={launch.model === 'opus' ? 'Opus' : '6.1 Sol'} effort={launch.effort} serviceTier={launch.serviceTier} rememberedEfforts={{claude:'max'}} onChange={setLaunch} onEffortChange={effort=>setLaunch(current=>({...current,effort}))}/>
              <output hidden aria-label="Launch selection">{JSON.stringify(launch)}</output>
            </DialogPrimitive.Content>
          </DialogPrimitive.Root> : <>
            {params.has('suggestions') && <ChatInputEditor ariaLabel="Draft" submitOnEnter={false} slashCommands={[{id:'review',name:'review',description:'Review the diff',source:'installed-user',userInvocable:true,available:true,execution:{kind:'provider-slash',provider:'codex',commandText:'/review'}}]} mentionFiles={[{kind:'file',path:'src/index.ts',name:'index.ts'}]} />}
            <ComposerProviderMenu size={params.has('touch') ? 'touch' : 'compact'} open={open} onOpenChange={setOpen} currentProvider="codex" model={model} fallbackLabel={model === 'gpt-6.1-sol' ? '6.1 Sol' : '6 Astra'} effort={effort} serviceTier={speed} onSelectSpeed={setSpeed} onSelectEffort={setEffort} onSelectVariant={()=>{}} onSelectModel={(id,next)=>{setModel(id);if(next)setEffort(next);}} onSwitchProvider={params.has('no-switch') ? undefined : setSwitched} currentProviderOnly={params.has('no-switch')} canChangeModel={!params.has('busy') && !params.has('fixed')} canChangeEffort={!params.has('fixed')} running={params.has('busy')} isEmpty={params.has('empty')} switching={params.has('switching')} selectionDisabled={params.has('busy')} />
            <output hidden aria-label="Speed selection">{speed}</output>
            <output hidden aria-label="Selection">{model + ':' + effort}</output>
            <output hidden aria-label="Switched">{JSON.stringify(switched)}</output>
            <output hidden aria-label="Settings">{settings.open ? settings.section : 'closed'}</output>
          </>}
        </main></TipProvider>;
      }
      createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><SettingsDestinationProvider value={section=>location.search.includes('member')?null:()=>openSettings(section)}><App/></SettingsDestinationProvider></QueryClientProvider>);
    `,
    },
    bundle: true,
    minify: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    define: { 'process.env': '{"NODE_ENV":"production"}' },
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'model-menu-fixtures',
        setup(builder) {
          builder.onResolve({filter:/home-context$/},()=>({path:'home',namespace:'home-fixture'}));
          builder.onLoad({filter:/.*/,namespace:'home-fixture'},()=>({loader:'js',contents:`
            export const useOptionalHomeContext=()=>location.search.includes('member')?{home:{id:'team',kind:'team'},viewer:{id:'member'},capabilities:{manageSignIns:false,privatePlanning:false,configureAgents:false}}:null;
            export const useHomeStorageScope=()=>location.search.includes('member')?{homeId:'team',viewerId:'member'}:null;
            export const useHomeDocumentScope=()=>null;
          `}));
          builder.onResolve(
            {
              filter:
                /^@\/hooks\/(use-harness-models|use-harness-connection|use-default-selection|use-harnesses|use-model-favorites|use-host-info)$/,
            },
            (args) => ({ path: args.path, namespace: 'menu-fixture' }),
          );
          builder.onLoad({ filter: /.*/, namespace: 'menu-fixture' }, () => ({
            loader: 'js',
            resolveDir: process.cwd(),
            contents: `
        import {useState} from 'react';
        import {useQueryClient} from '@tanstack/react-query';
        const fixture = window.__modelMenuFixture ??= {saved:[], refreshes:[], recent:{codex:['gpt-6.1-sol','gpt-6-astra'],claude:['opus']}, models:{
          codex:[{id:'gpt-6.1-sol',label:'6.1 Sol',supportedEfforts:['low','medium','high','xhigh']},{id:'gpt-6-astra',label:'6 Astra',supportedEfforts:['medium','high','max']}],
          claude:[{id:'opus',label:'Opus',supportedEfforts:['low','medium','high','max']}],
          cursor:[{id:'disconnected-model',label:'Disconnected model'}],opencode:[],antigravity:[]
        }};
        // This module loads once per mocked hook, so the fixture is shaped once.
        if(!fixture.shaped) {
        fixture.shaped = true;
        if(location.search.includes('all-enabled')) {
          fixture.models.codex.push({id:'gpt-6-sol',label:'6 Sol'},{id:'gpt-6-luna',label:'6 Luna'},{id:'gpt-5.6-sol',label:'5.6 Sol'},{id:'gpt-5.6-terra',label:'5.6 Terra'},{id:'gpt-5.6-luna',label:'5.6 Luna'});
          fixture.models.claude.push({id:'fable',label:'Fable'},{id:'sonnet',label:'Sonnet'},{id:'haiku',label:'Haiku'});
          fixture.recent.claude = ['opus','fable'];
        }
        if(location.search.includes('opencode')) {
          fixture.models.opencode = [{id:'anthropic/claude-sonnet-5-5',label:'Claude Sonnet 5.5',supportedEfforts:['low','medium','high','xhigh','max']},{id:'anthropic/claude-opus-5-5',label:'Claude Opus 5.5',supportedEfforts:['low','xhigh'],variants:[{id:'thinking',name:'Thinking'}]}];
          fixture.recent.opencode = ['anthropic/claude-sonnet-5-5','anthropic/claude-opus-5-5'];
        }
        if(location.search.includes('no-history')) fixture.recent = {};
        if(location.search.includes('all-providers')) {
          fixture.models.claude = [...fixture.models.claude,{id:'fable',label:'Fable'}];
          fixture.recent.claude = ['opus','fable'];
          fixture.models.cursor = [];
          fixture.models.antigravity = [{id:'gemini-flash',label:'Gemini 3.8 Flash (High)'}];
        }
        if(location.search.includes('speed')) {
          fixture.models.codex[0].serviceTiers = [{id:'default',name:'Standard',availability:'available'},{id:'priority',name:'Fast',availability:'unknown'},{id:'ultrafast',name:'Ultrafast',availability:'unknown'}];
          fixture.models.codex[1].serviceTiers = [{id:'default',name:'Standard',availability:'available'},{id:'priority',name:'Fast',availability:'unavailable',reason:'Disabled by provider'}];
          fixture.models.claude[0].serviceTiers = [{id:'default',name:'Standard',availability:'available'},{id:'fast',name:'Fast',availability:'unknown'}];
        }
        }
        const extra = {codex:[{id:'gpt-6-luna',label:'6 Luna',supportedEfforts:['low','medium','high']},{id:'retired',label:'Retired model',availability:'unavailable'}],claude:[{id:'sonnet',label:'Sonnet',supportedEfforts:['low','medium','high']}],cursor:[],opencode:[],antigravity:[]};
        if(location.search.includes('all-providers')) {
          extra.cursor = Array.from({length:266},(_,i)=>({id:'cursor-model-'+i,label:'Cursor model '+i}));
          extra.antigravity = Array.from({length:12},(_,i)=>({id:'gemini-'+i,label:'Gemini '+i}));
        }
        export const useHarnessModels = (harness,options={}) => ({
          models:options.catalog ? [...(fixture.models[harness]??[]),...(extra[harness]??[]),...(fixture.refreshes.includes(harness)?[{id:'fresh-'+harness,label:'Fresh '+harness+' model'}]:[])] : fixture.models[harness]??[],
          data: harness ? {recentModelIds:fixture.recent[harness]??[],enabledModelIds:(fixture.models[harness]??[]).map(model=>model.id), defaultModel:harness==='codex'?'gpt-6.1-sol':'opus',defaultVariant:'standard',defaultEffort:'xhigh'} : undefined,
          isLoading:false,isError:false,refetch:async()=>{},refresh:async()=>{
            fixture.refreshes.push(harness);
            if(!extra[harness].some(model=>model.id==='fresh-'+harness)) extra[harness].push({id:'fresh-'+harness,label:'Fresh '+harness+' model'});
          }
        });
        export const harnessModelsQueryOptions = (harness,options={}) => ({
          queryKey:["fixture-models",harness,options.catalog],enabled:options.enabled,
          queryFn:async()=>{const result=useHarnessModels(harness,options);return {...result.data,models:result.models}}
        });
        export const useModelFavorites = () => {
          const [favorites,set]=useState(()=>JSON.parse(localStorage.getItem('favorites')??'[]'));
          return {favorites,saving:false,setFavorite:input=>set(current=>{
            const next=current.filter(item=>item.harness!==input.harness||item.modelId!==input.modelId);
            if(input.favorite)next.push({harness:input.harness,modelId:input.modelId});
            localStorage.setItem('favorites',JSON.stringify(next));return next;
          })};
        };
        export const useHostInfo=()=>({data:{hostname:'Test Mac'}});
        export const useRefreshHarnessModels = () => {
          const [,update]=useState(0);const client=useQueryClient();
          return {isPending:false,mutate:providers=>{fixture.refreshes.push(...providers);client.invalidateQueries({queryKey:["fixture-models"]});update(value=>value+1)}};
        };
        export const useSaveHarnessModels = () => ({mutateAsync:async input=>{
          fixture.saved.push(input);
          if(location.search.includes('save-error')) throw new Error('Could not save');
          fixture.models[input.harness] = [...fixture.models[input.harness],...extra[input.harness].filter(model=>input.enabledModelIds.includes(model.id)&&!fixture.models[input.harness].some(row=>row.id===model.id))];
        }});
        export const useHarnesses = () => ({data:{harnesses:[]}});
        export const useAddCustomModel = () => ({});
        export const useRemoveCustomModel = () => ({});
        const connected = harness => harness==='codex'||harness==='claude'||(location.search.includes('opencode')&&harness==='opencode')||(location.search.includes('all-providers')&&['cursor','antigravity'].includes(harness));
        export const useHarnessConnection = harness => ({connection:{connected:connected(harness),status:connected(harness)?'connected':'not_installed'}});
        export const useHarnessConnections = harnesses => harnesses.map(harness => ({harness,connection:{connected:connected(harness)}}));
        export const useRecheckHarnessConnection = () => ({isPending:false,mutate(){}});
        export const useDefaultSelection = () => location.search.includes('different-default') ? {harness:'claude',model:'opus',effort:'high',serviceTier:'default'} : {harness:'codex',model:'gpt-6.1-sol',effort:'high',serviceTier:'default'};
        export const useSetDefaultSelection = () => ({isPending:false,mutate(){}});
      `,
          }));
        },
      },
    ],
  });
  // Exercise the current components and tokens, rather than an exported gallery snapshot.
  const require = createRequire(import.meta.url);
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const css = (await postcss([require('@tailwindcss/postcss')()]).process(
    (await fs.readFile('src/app/globals.css', 'utf8'))+'\n'+(await fs.readFile('src/components/chat-ui/model-menu/model-menu.css','utf8')), { from: path.resolve('src/app/globals.css') },
  )).css;
  const previewHtml = `<meta name="viewport" content="width=device-width, initial-scale=1"><title>Model picker preview</title><style>${css}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`;
  if (process.env.RI_MODEL_MENU_SCREENSHOTS) {
    await fs.mkdir(process.env.RI_MODEL_MENU_SCREENSHOTS,{recursive:true});
    await fs.writeFile(path.join(process.env.RI_MODEL_MENU_SCREENSHOTS,'model-picker-interactive.html'),previewHtml);
  }
  server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(
      `<meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  address = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch({
    executablePath:
      process.env.RI_REVIEW_CHROMIUM,
    headless: true,
  });
}, 90_000);

afterAll(async () => {
  await browser?.close();
  if (server)
    await new Promise<void>((resolve) => server.close(() => resolve()));
}, 30_000);

async function openPage(query = '', width = 1000, height = 800, touch = false) {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
  page.on('pageerror', (error) => {
    console.error('Model menu fixture:', error.message);
  });
  testTimeouts(page, 10_000);
  await page.goto(`${address}/${query}`);
  await page.waitForSelector('main');
  return page;
}

async function openMenu(page: Page) {
  await page.getByRole('button', { name: /Model and settings:/ }).first().click();
  await page.getByRole('combobox', { name: 'Search models' }).waitFor();
}
const picker = (page: Page) => page.locator('[data-model-picker]');
const option = (page: Page, name: string) => page.getByRole('option', { name, exact: true });
const screen = (page: Page, name: string) => page.getByRole('group', { name, exact: true });

it.skipIf(!enabled).each([1000, 390, 360])('keeps the model list, settings and actions reachable at width %s', async width => {
  const page = await openPage('?speed&bottom', width, 800, width < 600);
  try {
    await openMenu(page);
    await option(page, '6.1 Sol').waitFor();
    await page.getByRole('button', { name: 'All', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Favorites', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add provider', exact: true }).click({ trial: true });
    const bounds = await picker(page).boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(801);
    const star = await page.getByRole('button', { name: 'Add 6.1 Sol to favorites' }).boundingBox();
    if (width < 600) expect(star!.height).toBeGreaterThanOrEqual(40);
    if (process.env.RI_MODEL_MENU_SCREENSHOTS) {
      await fs.mkdir(process.env.RI_MODEL_MENU_SCREENSHOTS,{recursive:true});
      await picker(page).screenshot({path:path.join(process.env.RI_MODEL_MENU_SCREENSHOTS,`model-picker-${width}.png`),animations:'disabled'});
    }
  } finally { await page.close(); }
});

it.skipIf(!enabled).each([1000, 390])('favorites a model independently of selection, retains it after reopening and finds other models through search at %s', async width => {
  const page = await openPage('', width, 800, width < 600);
  try {
    await openMenu(page);
    await page.getByRole('button',{name:'Add 6 Astra to favorites'}).click();
    expect(await page.getByLabel('Selection',{exact:true}).textContent()).toBe('gpt-6.1-sol:high');
    await page.getByRole('button',{name:'Favorites',exact:true}).click();
    await option(page,'6 Astra').waitFor();
    expect(await option(page,'6.1 Sol').count()).toBe(0);
    await page.getByRole('button',{name:'Close models'}).click();
    await openMenu(page);
    await page.getByRole('button',{name:'Favorites',exact:true}).click();
    await option(page,'6 Astra').waitFor();
    await page.getByRole('combobox',{name:'Search models'}).fill('Sonnet');
    await option(page,'Sonnet, new chat').waitFor();
    await page.getByRole('combobox',{name:'Search models'}).fill('');
    await page.getByRole('button',{name:'Remove 6 Astra from favorites'}).click();
    expect(await option(page,'6 Astra').count()).toBe(0);
  } finally { await page.close(); }
});

it.skipIf(!enabled)('All shows the catalog without expanding each provider and named provider filters narrow it', async () => {
  const page=await openPage('?all-enabled');
  try {
    await openMenu(page);
    await option(page,'6 Luna').waitFor();
    await option(page,'Sonnet, new chat').waitFor();
    await page.getByRole('button',{name:'Claude Code',exact:true}).click();
    expect(await option(page,'6.1 Sol').count()).toBe(0);
    await option(page,'Opus, new chat').waitFor();
    await page.getByRole('button',{name:'All',exact:true}).click();
    await option(page,'6.1 Sol').waitFor();
  } finally { await page.close(); }
});

it.skipIf(!enabled).each([1000,390])('cancels an unfinished pick on explicit close or outside dismissal and applies the remembered effort explicitly at %s',async width=>{
  const page=await openPage('',width,800,width<600);
  try {
    await openMenu(page);
    await option(page,'6 Astra').click();
    await page.getByRole('button',{name:'Close models'}).click();
    expect(await page.getByLabel('Selection',{exact:true}).textContent()).toBe('gpt-6.1-sol:high');
    await openMenu(page);
    await option(page,'6 Astra').click();
    await page.mouse.click(1,1);
    expect(await page.getByLabel('Selection',{exact:true}).textContent()).toBe('gpt-6.1-sol:high');
    await openMenu(page);
    await option(page,'6 Astra').click();
    await page.getByRole('button',{name:'Use 6 Astra · High',exact:true}).click();
    expect(await page.getByLabel('Selection',{exact:true}).textContent()).toBe('gpt-6-astra:high');
  } finally {await page.close();}
});

it.skipIf(!enabled).each([1000,390])('preserves search on Back, keeps the list beside effort on desktop, and applies an explicit effort at %s',async width=>{
  const page=await openPage('',width,800,width<600);
  try {
    await openMenu(page);
    const search=page.getByRole('combobox',{name:'Search models'});
    await search.fill('Astra');
    await option(page,'6 Astra').click();
    expect(await search.isVisible()).toBe(width>=768);
    await page.getByRole('button',{name:'Back to models'}).click();
    expect(await search.inputValue()).toBe('Astra');
    await option(page,'6 Astra').click();
    await screen(page,'6 Astra').getByRole('menuitemradio',{name:'Max',exact:true}).click();
    expect(await page.getByLabel('Selection',{exact:true}).textContent()).toBe('gpt-6-astra:max');
  } finally {await page.close();}
});

it.skipIf(!enabled)('keyboard search selects a model and Escape backs out before closing',async()=>{
 const page=await openPage();try{
  await openMenu(page);await page.getByRole('combobox',{name:'Search models'}).fill('gpt-6-astra');
  await expect.poll(() => page.getByRole('option').count()).toBe(1);
  await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
  await screen(page,'6 Astra').waitFor();await page.keyboard.press('Escape');
  expect(await page.getByRole('combobox',{name:'Search models'}).inputValue()).toBe('gpt-6-astra');
  await page.keyboard.press('Escape');await picker(page).waitFor({state:'hidden'});
 }finally{await page.close();}
});

it.skipIf(!enabled)('requires Start new chat for a provider switch and remembers its effort',async()=>{
 const page=await openPage();try{
  await openMenu(page);await option(page,'Opus, new chat').click();
  await screen(page,'Switch to Claude Code?').getByRole('menuitemradio',{name:'Max',exact:true}).click();
  expect(await page.getByLabel('Switched',{exact:true}).textContent()).toBe('null');
  await page.getByRole('button',{name:'Start new chat',exact:true}).click();
  expect(JSON.parse((await page.getByLabel('Switched',{exact:true}).textContent())!)).toMatchObject({harness:'claude',model:'opus',effort:'max'});
 }finally{await page.close();}
});

it.skipIf(!enabled).each([1000,390])('refreshes catalog results while retaining search at %s',async width=>{
 const page=await openPage('',width,800,width<600);try{
  await openMenu(page);const search=page.getByRole('combobox',{name:'Search models'});
  await search.fill('Fresh codex model');await page.getByRole('button',{name:'Refresh models',exact:true}).click();
  await option(page,'Fresh codex model').waitFor();expect(await search.inputValue()).toBe('Fresh codex model');
 }finally{await page.close();}
});

it.skipIf(!enabled)('opens provider setup with the computer name and routes directly to sign-in controls',async()=>{
 const page=await openPage();try{
  await openMenu(page);await page.getByRole('button',{name:'Add provider',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Add provider'});
  await dialog.getByText(/Test Mac/).waitFor();
  await dialog.getByRole('button',{name:/Cursor/}).click();
  expect(await page.getByLabel('Settings',{exact:true}).textContent()).toBe('models');
 }finally{await page.close();}
});

it.skipIf(!enabled).each([1000,390])('shares selection and cancellation inside the new-chat launcher at %s',async width=>{
 const page=await openPage('?launcher',width,800,width<600);try{
  await openMenu(page);await option(page,'6 Astra').click();
  await page.getByRole('button',{name:'Close models'}).click();
  expect(JSON.parse((await page.getByLabel('Launch selection').textContent())!)).toMatchObject({model:'gpt-6.1-sol'});
  await openMenu(page);await option(page,'6 Astra').click();
  await screen(page,'6 Astra').getByRole('menuitemradio',{name:'Medium',exact:true}).click();
  expect(JSON.parse((await page.getByLabel('Launch selection').textContent())!)).toMatchObject({model:'gpt-6-astra',effort:'medium'});
 }finally{await page.close();}
});

it.skipIf(!enabled).each([{width:390,height:568},{width:1000,height:480}])('keeps long catalogs and controls usable in a short $width × $height viewport',async({width,height})=>{
 const page=await openPage('?all-providers&bottom&speed',width,height,width<600);try{
  await openMenu(page);await option(page,'6.1 Sol').waitFor();
  await page.getByRole('button',{name:'Close models'}).click({trial:true});
  await page.getByRole('button',{name:'Refresh models',exact:true}).click({trial:true});
  const list=page.getByRole('listbox',{name:'Suggestions'});const box=await list.boundingBox();
  expect(box!.height).toBeGreaterThan(60);
  await page.getByRole('combobox',{name:'Search models'}).fill('Cursor model 265');
  await option(page,'Cursor model 265, new chat').waitFor();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
 }finally{await page.close();}
});

it.skipIf(!enabled).each([1000,390])('renders the picker in dark mode with accessible favorites and current effort at %s',async width=>{
 const page=await openPage('?dark&speed&bottom',width,800,width<600);try{
  await openMenu(page);await page.getByRole('button',{name:'Add 6 Astra to favorites'}).click();
  await page.getByRole('button',{name:'Favorites',exact:true}).click();
  await option(page,'6 Astra').waitFor();
  if(process.env.RI_MODEL_MENU_SCREENSHOTS){
   await fs.mkdir(process.env.RI_MODEL_MENU_SCREENSHOTS,{recursive:true});
   await picker(page).screenshot({path:path.join(process.env.RI_MODEL_MENU_SCREENSHOTS,`model-picker-dark-${width}.png`),animations:'disabled'});
  }
 }finally{await page.close();}
});

it.skipIf(!enabled)('keeps keyboard focus in search on desktop and changes the current effort directly',async()=>{
 const page=await openPage();try{
  await openMenu(page);const search=page.getByRole('combobox',{name:'Search models'});
  expect(await search.evaluate(element=>element===document.activeElement)).toBe(true);
  await page.getByRole('menuitemradio',{name:'Medium',exact:true}).click();
  expect(await page.getByLabel('Selection',{exact:true}).textContent()).toBe('gpt-6.1-sol:medium');
  await picker(page).waitFor({state:'hidden'});
 }finally{await page.close();}
});

it.skipIf(!enabled)('saves native speed ids and leaves provider-disabled speed choices unavailable',async()=>{
 const page=await openPage('?speed');try{
  await openMenu(page);await page.getByRole('button',{name:'Speed: Normal',exact:true}).click();
  await page.getByRole('menuitemradio',{name:'Fast',exact:true}).click();
  expect(await page.getByLabel('Speed selection',{exact:true}).textContent()).toBe('priority');
  await openMenu(page);await option(page,'6 Astra').click();
  await screen(page,'6 Astra').getByRole('menuitemradio',{name:'High',exact:true}).click();
  await openMenu(page);await page.getByRole('button',{name:'Speed: Fast',exact:true}).click();
  expect(await page.getByRole('menuitemradio',{name:'Fast',exact:true}).isDisabled()).toBe(true);
 }finally{await page.close();}
});

it.skipIf(!enabled)('leaves the current selection intact when enabling an additional catalog model fails',async()=>{
 const page=await openPage('?save-error');try{
  await openMenu(page);await option(page,'Sonnet, new chat').click();
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {__modelMenuFixture:{saved:unknown[]}}).__modelMenuFixture.saved.length)).toBe(1);
  expect(await page.getByLabel('Selection',{exact:true}).textContent()).toBe('gpt-6.1-sol:high');
  expect(await page.getByLabel('Switched',{exact:true}).textContent()).toBe('null');
 }finally{await page.close();}
});

it.skipIf(!enabled)('lets a team member favorite and choose enabled models without changing shared settings',async()=>{
 const page=await openPage('?member&all-enabled');try{
  await openMenu(page);expect(await page.getByRole('button',{name:'Add provider',exact:true}).count()).toBe(0);
  expect(await page.getByRole('button',{name:'Manage models',exact:true}).count()).toBe(0);
  await page.getByRole('button',{name:'Add 6 Astra to favorites'}).click();
  await option(page,'6 Astra').click();await screen(page,'6 Astra').getByRole('menuitemradio',{name:'High',exact:true}).click();
  expect(await page.getByLabel('Selection',{exact:true}).textContent()).toBe('gpt-6-astra:high');
  expect(await page.evaluate(()=>(window as unknown as {__modelMenuFixture:{saved:unknown[]}}).__modelMenuFixture.saved)).toEqual([]);
 }finally{await page.close();}
});

it.skipIf(!enabled)('requires an explicit new chat during work and for effort changes unsupported in a started chat',async()=>{
 const page=await openPage('?busy');try{
  await openMenu(page);await option(page,'6 Astra').click();
  await page.getByText(/This chat is working/).waitFor();
  await page.getByRole('button',{name:'Close models'}).click();
  expect(await page.getByLabel('Switched',{exact:true}).textContent()).toBe('null');
  await page.goto(address+'/?fixed');await openMenu(page);await option(page,'6.1 Sol').click();
  const start=page.getByRole('button',{name:'Start new chat',exact:true});expect(await start.isDisabled()).toBe(true);
  await page.getByRole('menuitemradio',{name:'Extra high',exact:true}).click();
  expect(await start.isDisabled()).toBe(false);
 }finally{await page.close();}
});

it.skipIf(!enabled)('keeps unavailable favorites removable without selecting them',async()=>{
 const page=await openPage();try{
  await openMenu(page);await page.getByRole('button',{name:'Add Retired model to favorites'}).click();
  await page.getByRole('button',{name:'Favorites',exact:true}).click();
  expect(await option(page,'Retired model').getAttribute('aria-disabled')).toBe('true');
  expect(await page.getByLabel('Selection',{exact:true}).textContent()).toBe('gpt-6.1-sol:high');
  await page.getByRole('button',{name:'Remove Retired model from favorites'}).click();
  expect(await option(page,'Retired model').count()).toBe(0);
 }finally{await page.close();}
});

it.skipIf(!enabled)('applies a model with no effort directly in a new-chat picker',async()=>{
 const page=await openPage('?launcher&all-providers');try{
  await openMenu(page);const search=page.getByRole('combobox',{name:'Search models'});await search.fill('Cursor model 1');
  await option(page,'Cursor model 1').click();
  expect(JSON.parse((await page.getByLabel('Launch selection').textContent())!)).toMatchObject({harness:'cursor',model:'cursor-model-1'});
  await picker(page).waitFor({state:'hidden'});
 }finally{await page.close();}
});
