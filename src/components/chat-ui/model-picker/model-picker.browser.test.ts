import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

// RI_MODEL_PICKER_BROWSER_TEST=1 pnpm exec vitest run src/components/chat-ui/model-picker/model-picker.browser.test.ts
// The real menus, hooks and draft run here. Only the server's answers are made up.
const enabled = process.env.RI_MODEL_PICKER_BROWSER_TEST === '1';
const screenshots = process.env.RI_MODEL_PICKER_SCREENSHOTS;
vi.setConfig({ testTimeout: 20_000 });
let browser: Browser;
let server: http.Server;
let address: string;

/** Catalogs as long as real ones, so a layout that only works for five models fails here. */
const SERVER = `
  const has = name => new URLSearchParams(location.search).has(name);
  const EFFORTS = ['low','medium','high','xhigh','max'];
  const tier = (id,name,availability='available',reason) => ({id,name,availability,reason});
  const model = (id,label,extra={}) => ({id,label,availability:'available',supportedEfforts:EFFORTS,...extra});
  const filler = (prefix,label,count,extra) => Array.from({length:count},(_,i)=>model(prefix+i,label+' '+i,extra));
  const speeds = {serviceTiers:[tier('default','Standard'),tier('priority','Fast','unknown'),tier('ultrafast','Ultrafast','unknown')]};
  // A Claude Code from before the switch says nothing about it.
  const ultracode = supportsUltracode => has('old-claude') ? {} : {supportsUltracode};
  const catalogs = {
    codex:[model('sol','6.1 Sol',speeds),model('astra','6 Astra',{serviceTiers:[tier('default','Standard'),tier('priority','Fast','unavailable','Disabled by provider')]}),model('luna','6 Luna',speeds),model('retired','Retired model',{availability:'unavailable',availabilityReason:'Retired'}),...filler('codex-','Older Codex',6,{})],
    claude:[model('opus','Opus',{...ultracode(true),serviceTiers:[tier('default','Standard'),tier('fast','Fast','unknown')]}),model('sonnet','Sonnet',ultracode(true)),model('haiku','Haiku',ultracode(false)),...filler('claude-','Older Claude',7,{})],
    opencode:[model('anthropic/sonnet','Claude Sonnet 5.5',{providerName:'Anthropic'}),model('grok','Grok',{providerName:'xAI',supportedEfforts:[]}),model('modes','Model with modes',{providerName:'xAI',supportedEfforts:[],variants:[{id:'quick',name:'Quick',isDefault:true},{id:'thinking',name:'Thinking'}]}),...filler('openai/gpt-','GPT example',80,{providerName:'OpenAI'}),...filler('anthropic/','Claude example',19,{providerName:'Anthropic'})],
    antigravity:filler('gemini-','Gemini',12,{}),
    cursor:[],
  };
  const enabled = {codex:['sol','astra','luna'],claude:['opus','sonnet','haiku'],opencode:['anthropic/sonnet','grok','modes'],antigravity:['gemini-0','gemini-1'],cursor:[]};
  const day = 86400000;
  const recent = has('unused') ? [] : [['codex','astra',1],['claude','opus',2],['codex','sol',3],['claude','sonnet',5],['opencode','grok',9],['codex','luna',20]]
    .map(([harness,model,days])=>({harness,model,usedAt:Date.now()-days*day}));
  const f = window.fixture ??= {calls:[],enabled,favorites:JSON.parse(localStorage.getItem('favorites')??'[]'),default:{harness:'codex',model:'sol',serviceTier:'default'},release:[]};
  const call = (name,input) => { f.calls.push([name,input]); };
  const wait = () => new Promise(resolve=>f.release.push(resolve));
`;

beforeAll(async () => {
  if (!enabled) return;
  const real = path.resolve('src/lib/trpc/client.ts');
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React, {useRef,useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
      import {Dialog} from 'radix-ui';
      import {Toaster} from 'sonner';
      import {TipProvider} from './src/components/ui/tip';
      import {ComposerProviderMenu} from './src/components/executions/composer-provider-menu';
      import {ChatInputEditor} from './src/components/chat/editor/chat-input-editor';
      import {ModelControl} from './src/components/workspaces/launcher/launch-controls';
      import {RunsOnPicker} from './src/components/triggers/runs-on-picker';
      import {useSettingsStore,openSettings} from './src/components/settings/settings-store';
      import {SettingsDestinationProvider} from './src/components/settings/settings-destination';
      const params = new URLSearchParams(location.search);
      document.documentElement.classList.toggle('dark',params.has('dark'));
      const LABELS = {sol:'6.1 Sol',astra:'6 Astra',luna:'6 Luna',opus:'Opus',sonnet:'Sonnet',haiku:'Haiku',grok:'Grok',modes:'Model with modes','gemini-0':'Gemini 0','codex-3':'Older Codex 3'};
      const ROW = {display:'flex',width:'100%'};
      function Chat() {
        const row = useRef(null);
        const [open,setOpen] = useState(false);
        const [chat,setChat] = useState({model:params.get('model')??'sol',effort:'high',serviceTier:'default',modelVariant:null,ultracode:params.has('ultracode')});
        const [sent,setSent] = useState([]);
        const [switched,setSwitched] = useState([]);
        const fixed = !params.has('fixed');
        return <>
          {params.has('suggestions') && <ChatInputEditor ariaLabel="Draft" submitOnEnter={false} slashCommands={[{id:'review',name:'review',description:'Review the diff',source:'installed-user',userInvocable:true,available:true,execution:{kind:'provider-slash',provider:'codex',commandText:'/review'}}]} mentionFiles={[]} />}
          <div ref={row} style={{...ROW,justifyContent:'flex-end'}}><ComposerProviderMenu rowRef={row} size={params.has('touch')?'touch':'compact'} open={open} onOpenChange={setOpen}
            currentProvider={params.get('provider')??'codex'} model={chat.model} fallbackLabel={LABELS[chat.model]??chat.model} effort={chat.effort} serviceTier={chat.serviceTier} ultracode={chat.ultracode} variant={chat.modelVariant}
            onChange={change=>{setSent(list=>[...list,change]);setChat(current=>({...current,...change}));}}
            onSwitchProvider={params.has('no-switch')?undefined:next=>setSwitched(list=>[...list,next])}
            canChangeModel={fixed} canChangeEffort={fixed} canChangeVariant={fixed} running={params.has('busy')} isEmpty={params.has('empty')} /></div>
          <output hidden aria-label="Sent">{JSON.stringify(sent)}</output>
          <output hidden aria-label="Switched">{JSON.stringify(switched)}</output>
        </>;
      }
      function Launch() {
        const row = useRef(null);
        const [launch,setLaunch] = useState({harness:'codex',model:'sol',effort:'high',variant:null});
        return <Dialog.Root open><Dialog.Content aria-label="New chat" aria-describedby={undefined} style={{position:'fixed',top:100,left:0,width:'min(600px,100vw)',padding:24}}>
          <Dialog.Title>New chat</Dialog.Title>
          <div ref={row} style={ROW}><ModelControl rowRef={row} selection={launch} label={LABELS[launch.model]??launch.model} effort={launch.effort} serviceTier={launch.serviceTier} ultracode={launch.ultracode} rememberedEfforts={{claude:'max'}} onChange={setLaunch} onEffortChange={effort=>setLaunch(current=>({...current,effort}))}/></div>
          <output hidden aria-label="Launch">{JSON.stringify(launch)}</output>
        </Dialog.Content></Dialog.Root>;
      }
      function Schedule() {
        const row = useRef(null);
        const [schedule,setSchedule] = useState({provider:'codex',model:null,effort:null,serviceTier:null});
        const [changes,setChanges] = useState([]);
        return <><div ref={row} style={ROW}><RunsOnPicker rowRef={row} value={schedule} onChange={change=>{setChanges(list=>[...list,change]);setSchedule(current=>({...current,...change}))}}/></div><output hidden aria-label="Schedule">{JSON.stringify(changes)}</output></>;
      }
      function App() {
        const settings = useSettingsStore();
        return <TipProvider><main style={params.has('top')?{padding:24,display:'grid',gap:320}:{position:'fixed',left:8,right:8,bottom:16,display:'flex',justifyContent:'flex-end'}}>
          {params.has('launcher') ? <Launch/> : params.has('schedule') ? <Schedule/> : <Chat/>}
          <output hidden aria-label="Settings">{settings.open ? settings.section : 'closed'}</output><Toaster/>
        </main></TipProvider>;
      }
      createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><SettingsDestinationProvider value={section=>params.has('member')?null:()=>openSettings(section)}><App/></SettingsDestinationProvider></QueryClientProvider>);
    ` },
    bundle: true, minify: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env': '{"NODE_ENV":"production"}' }, loader: { '.css': 'empty' },
    plugins: [{ name: 'model-picker-server', setup(builder) {
      const answer = (filter: RegExp, contents: string) => {
        const namespace = `answer-${filter.source}`;
        builder.onResolve({ filter }, args => ({ path: args.path, namespace }));
        builder.onLoad({ filter: /.*/, namespace }, () => ({ loader: 'js', resolveDir: process.cwd(), contents }));
      };
      answer(/home-context$/, `
        export const useOptionalHomeContext=()=>location.search.includes('member')?{home:{id:'team',kind:'team'},viewer:{id:'member'},capabilities:{manageSignIns:false,privatePlanning:false,configureAgents:false}}:null;
        export const useHomeStorageScope=()=>location.search.includes('member')?{homeId:'team',viewerId:'member'}:null;
        export const useHomeDocumentScope=()=>null;`);
      answer(/^@\/hooks\/use-harness-connection$/, `
        const connected = harness => harness !== 'cursor';
        export const useHarnessConnection = harness => ({connection:{connected:connected(harness),status:connected(harness)?'connected':'not_installed'}});
        export const useHarnessConnections = harnesses => harnesses.map(harness => ({harness,connection:{connected:connected(harness)}}));
        export const useRecheckHarnessConnection = () => ({isPending:false,mutate(){}});`);
      answer(/^@\/hooks\/use-host-info$/, `export const useHostInfo=()=>({data:{hostname:'Test Mac'}});`);
      answer(/^@\/lib\/trpc\/client$/, `
        export * from ${JSON.stringify(real)};
        ${SERVER}
        const later = value => new Promise(resolve => setTimeout(() => resolve(value), 5));
        const catalog = async ({query}) => {
          const {provider,scope,refresh} = query;
          if (refresh) { call('refresh',provider); if (!catalogs[provider].some(item=>item.id==='fresh')) catalogs[provider].push(model('fresh','Fresh '+provider)); }
          if (has('slow') && provider === 'opencode' && scope === 'catalog') await wait();
          const kept = f.enabled[provider];
          return later({source:'provider',enabledModelIds:[...kept],customModelIds:[],defaultModel:kept[0]??null,defaultVariant:null,defaultEffort:'high',defaultServiceTier:null,
            models:catalogs[provider].filter(item=>scope==='catalog'||(kept.includes(item.id)&&item.availability!=='unavailable'))});
        };
        export const trpcClient = {
          harness:{
            modelsGet:{query:catalog}, recentModelsGet:{query:()=>later({models:recent})}, harnessesGet:{query:()=>later({harnesses:[]})},
            modelFavoritesGet:{query:()=>later({favorites:[...f.favorites]})},
            modelFavoritesPut:{mutate:async({body:{favorite,...item}})=>{
              call('favorite',{...item,favorite});await later();
              f.favorites=f.favorites.filter(other=>other.harness!==item.harness||other.modelId!==item.modelId).concat(favorite?[item]:[]);
              localStorage.setItem('favorites',JSON.stringify(f.favorites));return {favorites:[...f.favorites]};
            }},
            modelsEnabledPut:{mutate:async({body})=>{call('enable',body);if(has('save-error'))throw new Error('Could not save');f.enabled[body.harness]=body.enabledModelIds;return later({});}},
            defaultPut:{mutate:async({body})=>{call('default',body);f.default=body;return later({});}},
          },
          userState:{list:{query:()=>later({defaultHarness:f.default.harness,defaultModel:f.default.model,defaultServiceTier:f.default.serviceTier,defaultUltracode:f.default.ultracode??null})}},
        };`);
    } }],
  });
  // The current components and tokens, rather than an exported gallery snapshot.
  const require = createRequire(import.meta.url);
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const css = (await postcss([require('@tailwindcss/postcss')()]).process(await fs.readFile('src/app/globals.css', 'utf8'), { from: path.resolve('src/app/globals.css') })).css;
  const html = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`;
  if (screenshots) await fs.mkdir(screenshots, { recursive: true });
  server = http.createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(html); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  address = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch({ executablePath: process.env.RI_REVIEW_CHROMIUM, headless: true });
}, 90_000);

afterAll(async () => {
  await browser?.close();
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
}, 30_000);

const PHONE = { width: 390, height: 844 };
const COMPUTER = { width: 1100, height: 800 };
const SIZES = [['a computer', COMPUTER], ['a phone', PHONE]] as const;

async function using(query: string, size: { width: number; height: number }, run: (page: Page) => Promise<void>) {
  const phone = size.width < 768;
  const page = await browser.newPage({ viewport: size, hasTouch: phone, isMobile: phone });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  testTimeouts(page, 5_000);
  try {
    await page.goto(`${address}/?${query}`);
    await openMenu(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}
async function openMenu(page: Page) {
  await page.getByRole('button', { name: /^Model and settings:/ }).click();
  await page.getByRole('option').first().waitFor();
}
const picker = (page: Page) => page.locator('[data-model-picker]');
const search = (page: Page) => page.getByRole('combobox', { name: 'Search models' });
const option = (page: Page, label: string) => page.getByRole('option', { name: new RegExp(`^${label.replace('.', '\\.')},`) });
const effort = (page: Page, name: string) => picker(page).getByRole('menuitemradio', { name: new RegExp(`^${name}`) });
/** The star shows once the pointer is on its row. */
const star = async (page: Page, label: string) => {
  await option(page, label).hover();
  await option(page, label).getByRole('button', { name: /favorites$/ }).click();
};
const press = (page: Page, name: string | RegExp) => picker(page).getByRole('button', { name, exact: true }).click();
const closed = (page: Page) => picker(page).waitFor({ state: 'hidden' });
const read = async (page: Page, label: string) => JSON.parse((await page.getByLabel(label, { exact: true }).textContent())!);
const sent = (page: Page) => read(page, 'Sent');
const switched = (page: Page) => read(page, 'Switched');
type Fixture = { fixture: { calls: [string, unknown][]; release: (() => void)[] } };
const calls = (page: Page, name: string) => page.evaluate(wanted => (window as unknown as Fixture).fixture.calls.filter(([key]) => key === wanted).map(([, input]) => input), name);
const labels = (page: Page) => page.getByRole('option').evaluateAll(items => items.map(item => item.getAttribute('aria-label')?.split(',')[0] ?? item.textContent));
async function capture(page: Page, name: string) {
  if (!screenshots) return;
  await page.screenshot({ path: path.join(screenshots, `${name}.png`), animations: 'disabled' });
}

describe.skipIf(!enabled)('where it opens', () => {
  it.each(SIZES)('shows favorites and recent models first on %s, with the current one marked', async (name, size) => {
    await using('', size, async page => {
      expect(await labels(page)).toEqual(['6 Astra', 'Opus', '6.1 Sol', 'Sonnet', 'Grok', '6 Luna']);
      expect(await option(page, '6.1 Sol').getAttribute('aria-label')).toBe('6.1 Sol, Codex, current');
      // The whole first list fits without scrolling.
      for (const row of await page.getByRole('option').all()) expect(await row.evaluate(node => { const box = node.getBoundingClientRect(); const list = node.closest('[cmdk-list]')!.getBoundingClientRect(); return box.top >= list.top && box.bottom <= list.bottom + 1; })).toBe(true);
      await capture(page, `open-${name.split(' ')[1]}`);
    });
  });

  it('starts on every model when nothing is starred or used, and stays there', async () => {
    await using('unused', COMPUTER, async page => {
      expect((await labels(page)).slice(0, 4)).toEqual(['6.1 Sol', '6 Astra', '6 Luna', '6 more in Codex']);
      await star(page, 'Haiku');
      await expect.poll(() => calls(page, 'favorite')).toHaveLength(1);
      expect((await labels(page))[0]).toBe('6.1 Sol');
    });
  });

  it('opens without waiting for a slow provider, and says it is still loading', async () => {
    await using('slow', COMPUTER, async page => {
      expect(await labels(page)).toEqual(['6 Astra', 'Opus', '6.1 Sol', 'Sonnet', '6 Luna']);
      await page.getByText('Loading more models...').waitFor();
      await page.evaluate(() => (window as unknown as Fixture).fixture.release.forEach(go => go()));
      await option(page, 'Grok').waitFor();
      expect(await page.getByText('Loading more models...').count()).toBe(0);
    });
  });

  it.each([[1100, 480], [820, 600], [390, 568], [360, 640], [320, 568]])('fits and scrolls inside a %s by %s window', async (width, height) => {
    await using('', { width, height }, async page => {
      // The menu grows when its models arrive, and is placed again a moment later.
      await expect.poll(async () => { const { y, height: tall } = (await picker(page).boundingBox())!; return y >= 0 && y + tall <= height; }).toBe(true);
      const box = (await picker(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await press(page, width < 768 ? 'All' : 'All your models');
      const list = page.locator('[cmdk-list]');
      expect((await list.boundingBox())!.height).toBeGreaterThan(90);
      expect(await list.evaluate(node => { node.scrollTo({ top: 1e6 }); return node.scrollTop; })).toBeGreaterThan(0);
      if (width < 768) for (const button of await picker(page).getByRole('button').all()) {
        if (await button.isVisible()) expect((await button.boundingBox())!.height, await button.innerText()).toBeGreaterThanOrEqual(32);
      }
      if (width < 768) expect(await search(page).evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);
    });
  });
});

describe.skipIf(!enabled)('a pick stays, however the menu closes', () => {
  const ways: [string, (page: Page) => Promise<void>][] = [
    ['Done', page => press(page, 'Done')],
    ['a click outside', page => page.mouse.click(3, 3)],
  ];
  for (const [place, size] of SIZES) it.each(ways)(`with %s on ${place}`, async (_way, close) => {
    await using('', size, async page => {
      await picker(page).getByRole('button', { name: 'Close', exact: true }).waitFor();
      await option(page, '6 Astra').click();
      await close(page);
      await closed(page);
      expect(await sent(page)).toEqual([{ model: 'astra', effort: 'high' }]);
      expect(await switched(page)).toEqual([]);
    });
  });

  it('with Escape, and picks by number close at once', async () => {
    await using('', COMPUTER, async page => {
      await option(page, '6 Luna').click();
      await page.keyboard.press('Escape');
      await closed(page);
      expect(await sent(page)).toEqual([{ model: 'luna', effort: 'high' }]);
      await openMenu(page);
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+1' : 'Control+1');
      await closed(page);
      expect((await sent(page)).at(-1)).toEqual({ model: 'astra', effort: 'high' });
    });
  });

  it('changes nothing when nothing was picked, or when the pick was put back', async () => {
    await using('', COMPUTER, async page => {
      await press(page, 'Close');
      await closed(page);
      await openMenu(page);
      await option(page, '6 Astra').click();
      await option(page, '6.1 Sol').click();
      await press(page, 'Close');
      await closed(page);
      expect(await sent(page)).toEqual([]);
    });
  });

  it('sends speed, model and effort as one change', async () => {
    await using('', COMPUTER, async page => {
      const speed = page.getByRole('group', { name: 'Speed' });
      await speed.getByRole('button', { name: 'Ultrafast' }).click();
      await effort(page, 'Low').click();
      await closed(page);
      expect(await sent(page)).toEqual([{ effort: 'low', serviceTier: 'ultrafast' }]);
      await openMenu(page);
      await option(page, '6 Astra').click();
      // Ultrafast isn't offered here, and a tier the provider turned off can't be picked.
      expect(await speed.getByRole('button', { name: 'Fast' }).isDisabled()).toBe(true);
      await press(page, 'Done');
      expect((await sent(page)).at(-1)).toEqual({ model: 'astra', effort: 'low', serviceTier: 'default' });
    });
  });
});

describe.skipIf(!enabled)('speed', () => {
  const speed = (page: Page, name: string) => page.getByRole('group', { name: 'Speed' }).getByRole('button', { name, exact: true });

  it('stays as it was set while another model is picked, where that model has it', async () => {
    await using('', COMPUTER, async page => {
      await speed(page, 'Ultrafast').click();
      await option(page, '6 Luna').click();
      expect(await speed(page, 'Ultrafast').getAttribute('aria-pressed')).toBe('true');
      await press(page, 'Done');
      await closed(page);
      expect(await sent(page)).toEqual([{ model: 'luna', effort: 'high', serviceTier: 'ultrafast' }]);
      // Turned off, it stays off for the next pick too.
      await openMenu(page);
      await speed(page, 'Normal').click();
      await option(page, '6.1 Sol').click();
      expect(await speed(page, 'Normal').getAttribute('aria-pressed')).toBe('true');
      await press(page, 'Done');
      await closed(page);
      expect((await sent(page)).at(-1)).toEqual({ model: 'sol', effort: 'high', serviceTier: 'default' });
    });
  });

  it('goes back to Normal on a model without it, and isn’t taken to another provider', async () => {
    await using('', COMPUTER, async page => {
      await speed(page, 'Ultrafast').click();
      await option(page, '6 Astra').click();
      expect(await speed(page, 'Normal').getAttribute('aria-pressed')).toBe('true');
      await option(page, '6 Luna').click();
      await speed(page, 'Fast').click();
      await option(page, 'Opus').click();
      expect(await speed(page, 'Normal').getAttribute('aria-pressed')).toBe('true');
    });
  });
});

describe.skipIf(!enabled)('effort', () => {
  it('takes the list’s place on a phone after a pick, with the current level checked', async () => {
    await using('', PHONE, async page => {
      await search(page).fill('Astra');
      await option(page, '6 Astra').click();
      expect(await search(page).isVisible()).toBe(false);
      expect(await effort(page, 'High').getAttribute('aria-checked')).toBe('true');
      await capture(page, 'effort-phone');
      await press(page, 'Back to models');
      expect(await search(page).inputValue()).toBe('Astra');
      await option(page, '6 Astra').click();
      await effort(page, 'Max').click();
      await closed(page);
      expect(await sent(page)).toEqual([{ model: 'astra', effort: 'max' }]);
    });
  });

  it('opens for the current model from its row at the bottom of a phone', async () => {
    await using('', PHONE, async page => {
      await picker(page).getByRole('button', { name: /^Effort/ }).click();
      await effort(page, 'Low').click();
      await closed(page);
      expect(await sent(page)).toEqual([{ effort: 'low' }]);
    });
  });

  it('sits beside the list on a computer, where the keyboard goes from search to effort', async () => {
    await using('', COMPUTER, async page => {
      expect(await search(page).evaluate(node => node === document.activeElement)).toBe(true);
      await page.keyboard.type('6 astra');
      await page.keyboard.press('Enter');
      await expect.poll(() => effort(page, 'High').evaluate(node => node === document.activeElement)).toBe(true);
      expect(await search(page).isVisible()).toBe(true);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await closed(page);
      expect(await sent(page)).toEqual([{ model: 'astra', effort: 'xhigh' }]);
    });
  });

  it('is skipped for a model without levels, and offers a model’s variants', async () => {
    await using('provider=opencode&model=anthropic%2Fsonnet', COMPUTER, async page => {
      await option(page, 'Grok').click();
      await closed(page);
      expect((await sent(page))[0]).toMatchObject({ model: 'grok' });
      await openMenu(page);
      await search(page).fill('modes');
      await option(page, 'Model with modes').click();
      expect(await effort(page, 'Quick').getAttribute('aria-checked')).toBe('true');
      await effort(page, 'Thinking').click();
      await closed(page);
      expect((await sent(page))[1]).toMatchObject({ model: 'modes', modelVariant: 'thinking' });
    });
  });

  it('is held while a turn runs, and says so', async () => {
    await using('busy', COMPUTER, async page => {
      await page.getByText('You can change this when the current turn finishes.').waitFor();
      expect(await effort(page, 'Low').isDisabled()).toBe(true);
      expect(await page.getByRole('group', { name: 'Speed' }).getByRole('button', { name: 'Ultrafast' }).isDisabled()).toBe(true);
    });
  });
});

describe.skipIf(!enabled)('Ultracode', () => {
  const ultracode = (page: Page) => picker(page).getByRole('switch', { name: /^Ultracode/ });
  const chat = 'provider=claude&model=opus';
  const button = (page: Page) => page.getByRole('button', { name: /^Model and settings:/ });
  /** A phone keeps it with effort, one step in. */
  const toEffort = async (page: Page, size: { width: number }) => { if (size.width < 768) await picker(page).getByRole('button', { name: /^Effort/ }).click(); };

  it.each(SIZES)('goes with any effort on %s, and goes out with it as one change', async (name, size) => {
    await using(chat, size, async page => {
      await toEffort(page, size);
      expect(await ultracode(page).getAttribute('aria-checked')).toBe('false');
      // Anywhere on the row turns it on, and the menu stays open for the effort.
      await picker(page).getByText('Ultracode', { exact: true }).click();
      expect(await ultracode(page).getAttribute('aria-checked')).toBe('true');
      expect(await effort(page, 'High').getAttribute('aria-checked')).toBe('true');
      expect(await sent(page)).toEqual([]);
      await capture(page, `ultracode-${name.split(' ')[1]}`);
      await effort(page, 'Low').click();
      await closed(page);
      expect(await sent(page)).toEqual([{ effort: 'low', ultracode: true }]);
      expect(await button(page).getAttribute('aria-label')).toBe('Model and settings: Opus, Low effort, Ultracode, Normal');
      await capture(page, `ultracode-button-${name.split(' ')[1]}`);
    });
  });

  it('turns off on its own, and says it’s on beside a phone’s effort', async () => {
    await using(`${chat}&ultracode&touch`, PHONE, async page => {
      expect(await picker(page).getByRole('button', { name: /^Effort/ }).innerText()).toContain('High \u00b7 Ultracode');
      await capture(page, 'ultracode-phone-list');
      await toEffort(page, PHONE);
      await ultracode(page).click();
      await press(page, 'Done');
      await closed(page);
      expect(await sent(page)).toEqual([{ ultracode: false }]);
    });
  });

  it('works from the keyboard', async () => {
    await using(chat, COMPUTER, async page => {
      await search(page).fill('Opus');
      await page.keyboard.press('Enter');
      await expect.poll(() => effort(page, 'High').evaluate(node => node === document.activeElement)).toBe(true);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Space');
      expect(await ultracode(page).getAttribute('aria-checked')).toBe('true');
      // Back to the effort, where Enter keeps it and closes the menu.
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Enter');
      await closed(page);
      expect(await sent(page)).toEqual([{ ultracode: true }]);
    });
  });

  it('shows only for a model that can use it, and turns off on the way to one that can’t', async () => {
    await using(`${chat}&ultracode`, COMPUTER, async page => {
      await option(page, 'Sonnet').click();
      expect(await ultracode(page).getAttribute('aria-checked')).toBe('true');
      await option(page, '6.1 Sol').click();
      expect(await ultracode(page).count()).toBe(0);
      await press(page, 'Stay in this chat');
      await search(page).fill('Haiku');
      await option(page, 'Haiku').click();
      expect(await ultracode(page).count()).toBe(0);
      await press(page, 'Done');
      await closed(page);
      expect(await sent(page)).toEqual([{ model: 'haiku', effort: 'high', ultracode: false }]);
      expect(await button(page).getAttribute('aria-label')).not.toContain('Ultracode');
    });
  });

  it.each(SIZES)('stays as it was set while another model is picked on %s', async (_name, size) => {
    const back = async (page: Page) => { if (size.width < 768) await press(page, 'Back to models'); };
    await using(`${chat}&ultracode`, size, async page => {
      await toEffort(page, size);
      await ultracode(page).click();
      await back(page);
      await option(page, 'Sonnet').click();
      expect(await ultracode(page).getAttribute('aria-checked')).toBe('false');
      // The chat's own model is another pick, not a way back to what was saved.
      await back(page);
      await option(page, 'Opus').click();
      expect(await ultracode(page).getAttribute('aria-checked')).toBe('false');
      await back(page);
      await option(page, 'Sonnet').click();
      await press(page, 'Done');
      await closed(page);
      expect(await sent(page)).toEqual([{ model: 'sonnet', effort: 'high', ultracode: false }]);
    });
    await using(chat, size, async page => {
      await toEffort(page, size);
      await ultracode(page).click();
      await back(page);
      // Past a model and a provider without it, and back on with one that has it.
      await search(page).fill('Haiku');
      await option(page, 'Haiku').click();
      expect(await ultracode(page).count()).toBe(0);
      await back(page);
      await search(page).fill('Sonnet');
      await option(page, 'Sonnet').click();
      expect(await ultracode(page).getAttribute('aria-checked')).toBe('true');
      await press(page, 'Done');
      await closed(page);
      expect(await sent(page)).toEqual([{ model: 'sonnet', effort: 'high', ultracode: true }]);
      // It was for that menu. The next one starts from what the chat has.
      await openMenu(page);
      await toEffort(page, size);
      expect(await ultracode(page).getAttribute('aria-checked')).toBe('true');
    });
  });

  it('stays as it was set when the model is picked by number', async () => {
    await using(`${chat}&ultracode`, COMPUTER, async page => {
      await ultracode(page).click();
      const number = (await labels(page)).indexOf('Sonnet') + 1;
      await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+${number}`);
      await closed(page);
      expect(await sent(page)).toEqual([{ model: 'sonnet', effort: 'high', ultracode: false }]);
    });
  });

  it('stays hidden on an older Claude Code, except to turn it off', async () => {
    await using(`${chat}&old-claude`, COMPUTER, async page => { expect(await ultracode(page).count()).toBe(0); });
    await using(`${chat}&old-claude&ultracode`, COMPUTER, async page => {
      await ultracode(page).click();
      await press(page, 'Done');
      await closed(page);
      expect(await sent(page)).toEqual([{ ultracode: false }]);
    });
  });

  it('is held while a turn runs', async () => {
    await using(`${chat}&busy`, COMPUTER, async page => { expect(await ultracode(page).isDisabled()).toBe(true); });
  });

  it('starts a new chat on Claude with it, off until it’s asked for', async () => {
    await using('', COMPUTER, async page => {
      await option(page, 'Opus').click();
      expect(await ultracode(page).getAttribute('aria-checked')).toBe('false');
      await ultracode(page).click();
      await press(page, 'Start new chat');
      await closed(page);
      expect(await switched(page)).toMatchObject([{ harness: 'claude', model: 'opus', ultracode: true }]);
    });
  });

  it('joins the default, and a launch and a schedule', async () => {
    await using(chat, COMPUTER, async page => {
      await press(page, 'Make default');
      await page.getByRole('button', { name: 'Make default' }).waitFor({ state: 'hidden' });
      await ultracode(page).click();
      await press(page, 'Make default');
      await expect.poll(async () => (await calls(page, 'default')).at(-1)).toMatchObject({ harness: 'claude', model: 'opus', ultracode: true });
      await page.getByRole('button', { name: 'Make default' }).waitFor({ state: 'hidden' });
    });
    await using('launcher', COMPUTER, async page => {
      await option(page, 'Opus').click();
      await ultracode(page).click();
      await press(page, 'Done');
      await closed(page);
      expect(await read(page, 'Launch')).toMatchObject({ harness: 'claude', model: 'opus', ultracode: true });
      // With only the effort changed, it stays.
      await openMenu(page);
      await effort(page, 'Low').click();
      await closed(page);
      expect(await read(page, 'Launch')).toMatchObject({ effort: 'low', ultracode: true });
    });
    await using('schedule', COMPUTER, async page => {
      await option(page, 'Opus').click();
      await ultracode(page).click();
      await press(page, 'Done');
      await closed(page);
      expect(await read(page, 'Schedule')).toMatchObject([{ provider: 'claude', model: 'opus', ultracode: true }]);
    });
  });
});

describe.skipIf(!enabled)('a pick that needs a new chat', () => {
  it.each(SIZES)('asks first on %s, and starts it with the effort chosen', async (name, size) => {
    await using('', size, async page => {
      await option(page, 'Opus').click();
      await page.getByText(/^Starts a fresh chat on Claude Code with Opus\./).waitFor();
      await effort(page, 'Max').click();
      expect(await switched(page)).toEqual([]);
      await capture(page, `new-chat-${name.split(' ')[1]}`);
      await press(page, 'Start new chat');
      await closed(page);
      expect(await switched(page)).toEqual([{ harness: 'claude', model: 'opus', effort: 'max', serviceTier: 'default', ultracode: false }]);
      expect(await sent(page)).toEqual([]);
    });
  });

  it.each(['Close', 'Escape', 'Stay in this chat'])('keeps an earlier pick for this chat after %s', async way => {
    await using('', COMPUTER, async page => {
      await option(page, '6 Astra').click();
      await option(page, 'Opus').click();
      await page.getByText(/^Starts a fresh chat/).waitFor();
      if (way === 'Escape') await page.keyboard.press('Escape'); else await press(page, way);
      if (way !== 'Close') {
        expect(await page.getByText(/^Starts a fresh chat/).count()).toBe(0);
        await press(page, 'Done');
      }
      await closed(page);
      expect(await switched(page)).toEqual([]);
      expect(await sent(page)).toEqual([{ model: 'astra', effort: 'high' }]);
    });
  });

  it('replaces an empty chat without asking', async () => {
    await using('empty', COMPUTER, async page => {
      await option(page, 'Opus').click();
      await press(page, 'Done');
      await closed(page);
      expect(await switched(page)).toMatchObject([{ harness: 'claude', model: 'opus' }]);
    });
  });

  it('says why when the chat is working, or its provider holds the model or effort', async () => {
    await using('busy', COMPUTER, async page => {
      await option(page, '6 Astra').click();
      await page.getByText(/^This chat is working/).waitFor();
      await press(page, 'Close');
      await page.goto(`${address}/?fixed`);
      await openMenu(page);
      await effort(page, 'Low').click();
      await page.getByText(/^Codex can't change effort once a chat has started/).waitFor();
      await press(page, 'Start new chat');
      expect(await switched(page)).toMatchObject([{ harness: 'codex', model: 'sol', effort: 'low' }]);
    });
  });
});

describe.skipIf(!enabled)('finding a model', () => {
  it('searches past what Settings shows, and adds what you pick to Visible models', async () => {
    await using('', COMPUTER, async page => {
      await search(page).fill('Older Codex 3');
      await option(page, 'Older Codex 3').click();
      expect(await calls(page, 'enable')).toEqual([]);
      await press(page, 'Done');
      await expect.poll(() => sent(page)).toEqual([{ model: 'codex-3', effort: 'high' }]);
      await expect.poll(() => calls(page, 'enable')).toMatchObject([{ harness: 'codex', enabledModelIds: ['sol', 'astra', 'luna', 'codex-3'] }]);
    });
  });

  it('still uses it when that can’t be saved, and says so', async () => {
    await using('save-error', COMPUTER, async page => {
      await search(page).fill('Older Codex 3');
      await option(page, 'Older Codex 3').click();
      await press(page, 'Done');
      await page.getByText('Could not add Older Codex 3 to your visible models').waitFor();
      expect(await sent(page)).toEqual([{ model: 'codex-3', effort: 'high' }]);
    });
  });

  it.each(SIZES)('keeps a favorite that can’t run, says why, and lets go of it on %s', async (name, size) => {
    const page = await browser.newPage({ viewport: size, hasTouch: size.width < 768, isMobile: size.width < 768 });
    testTimeouts(page, 5_000);
    try {
      await page.goto(address);
      await page.evaluate(() => localStorage.setItem('favorites', JSON.stringify([
        { harness: 'cursor', modelId: 'signed-out' }, { harness: 'codex', modelId: 'retired' }, { harness: 'claude', modelId: 'gone' }, { harness: 'codex', modelId: 'luna' }])));
      await page.reload();
      await openMenu(page);
      await expect.poll(async () => (await labels(page)).slice(0, 4)).toEqual(['signed-out', 'Retired model', 'gone', '6 Luna']);
      await capture(page, `unavailable-${name.split(' ')[1]}`);
      for (const [label, reason] of [['signed-out', 'Connect this provider to use this model.'], ['Retired model', 'Retired'], ['gone', 'This model is no longer listed by this provider.']]) {
        const row = option(page, label);
        expect(await row.getAttribute('aria-disabled')).toBe('true');
        if (size.width < 768) expect(await row.innerText()).toContain(reason);
        else {
          await row.getByText('Unavailable', { exact: true }).hover();
          await page.getByRole('tooltip').getByText(reason, { exact: true }).waitFor();
        }
        await row.getByRole('button', { name: `Remove ${label} from favorites`, exact: true }).click();
        await row.waitFor({ state: 'detached' });
      }
      await expect.poll(() => calls(page, 'favorite')).toEqual([
        { harness: 'cursor', modelId: 'signed-out', favorite: false }, { harness: 'codex', modelId: 'retired', favorite: false }, { harness: 'claude', modelId: 'gone', favorite: false }]);
      expect(await sent(page)).toEqual([]);
      expect(await picker(page).isVisible()).toBe(true);
    } finally { await page.close(); }
  });

  it('lets go of one from the keyboard, since arrows skip a row that can’t be picked', async () => {
    await using('', COMPUTER, async page => {
      await page.evaluate(() => localStorage.setItem('favorites', JSON.stringify([{ harness: 'codex', modelId: 'retired' }])));
      await page.reload();
      await openMenu(page);
      const remove = page.getByRole('button', { name: 'Remove Retired model from favorites' });
      for (let presses = 0; presses < 12 && !(await remove.evaluate(node => node === document.activeElement)); presses++) await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await option(page, 'Retired model').waitFor({ state: 'detached' });
      expect(await sent(page)).toEqual([]);
    });
  });

  it('narrows to a provider, grouped by the companies it carries', async () => {
    await using('', COMPUTER, async page => {
      await press(page, 'All your models');
      await page.getByRole('option', { name: '99 more in OpenCode' }).click();
      expect(await page.locator('[cmdk-group-heading]').allTextContents()).toEqual(['Your OpenCode models', 'OpenAI', 'Anthropic']);
      expect(await page.locator('[cmdk-list]').evaluate(node => node.scrollTop)).toBe(0);
      await press(page, 'Check for new models');
      await expect.poll(() => calls(page, 'refresh')).toEqual(['opencode']);
    });
  });

  it('checks every provider for a model it can’t find', async () => {
    await using('', COMPUTER, async page => {
      await search(page).fill('Fresh codex');
      await page.getByText('No models match.').waitFor();
      await page.locator('[cmdk-empty]').getByRole('button', { name: 'Check for new models' }).click();
      await option(page, 'Fresh codex').waitFor();
      expect((await calls(page, 'refresh')).sort()).toEqual(['antigravity', 'claude', 'codex', 'opencode']);
      expect(await search(page).inputValue()).toBe('Fresh codex');
    });
  });

  it('keeps favorites on top in the order they were starred, without picking them', async () => {
    await using('', COMPUTER, async page => {
      await star(page, '6 Luna');
      await star(page, 'Opus');
      await expect.poll(async () => (await labels(page)).slice(0, 2)).toEqual(['6 Luna', 'Opus']);
      await expect.poll(() => calls(page, 'favorite')).toHaveLength(2);
      await press(page, 'Close');
      expect(await sent(page)).toEqual([]);
      await page.reload();
      await openMenu(page);
      expect((await labels(page)).slice(0, 2)).toEqual(['6 Luna', 'Opus']);
      await star(page, '6 Luna');
      await expect.poll(async () => (await labels(page))[0]).toBe('Opus');
    });
  });
});

describe.skipIf(!enabled)('around the list', () => {
  it('makes the picked model the default, once', async () => {
    await using('', COMPUTER, async page => {
      expect(await page.getByRole('button', { name: 'Make default' }).count()).toBe(0);
      await option(page, '6 Astra').click();
      await press(page, 'Make default');
      await expect.poll(() => calls(page, 'default')).toMatchObject([{ harness: 'codex', model: 'astra', effort: 'high' }]);
      await page.getByRole('button', { name: 'Make default' }).waitFor({ state: 'hidden' });
    });
  });

  it('goes to provider setup and to Settings', async () => {
    await using('', COMPUTER, async page => {
      await press(page, 'Add provider');
      const dialog = page.getByRole('dialog', { name: 'Add provider' });
      await dialog.getByText(/Test Mac/).waitFor();
      await dialog.getByRole('button', { name: /Cursor/ }).click();
      expect(await page.getByLabel('Settings', { exact: true }).textContent()).toBe('models');
    });
    await using('', PHONE, async page => {
      await press(page, 'Choose which models show');
      expect(await page.getByLabel('Settings', { exact: true }).textContent()).toBe('models');
    });
  });

  it('lets a team member star and pick what the owner enabled, and nothing else', async () => {
    await using('member', COMPUTER, async page => {
      for (const name of ['Add provider', 'Choose which models show', 'Make default']) expect(await page.getByRole('button', { name }).count()).toBe(0);
      await search(page).fill('Older');
      await page.getByText('No models match.').waitFor();
      await search(page).fill('');
      await option(page, '6 Astra').click();
      await press(page, 'Done');
      expect(await sent(page)).toEqual([{ model: 'astra', effort: 'high' }]);
      expect(await calls(page, 'enable')).toEqual([]);
    });
  });

  it('offers only this chat’s provider where no other chat can be started', async () => {
    await using('no-switch', COMPUTER, async page => {
      expect(await labels(page)).toEqual(['6 Astra', '6.1 Sol', '6 Luna']);
    });
  });

  it('opens over a message with a suggestion menu showing', async () => {
    const page = await browser.newPage({ viewport: COMPUTER });
    testTimeouts(page, 5_000);
    try {
      await page.goto(`${address}/?suggestions&top`);
      await page.getByRole('textbox', { name: 'Draft' }).click();
      await page.keyboard.type('/re');
      await page.getByText('Review the diff').waitFor();
      await openMenu(page);
      expect(await page.getByText('Review the diff').count()).toBe(0);
      await page.keyboard.press('Escape');
      await closed(page);
    } finally { await page.close(); }
  });

  it.each(SIZES)('reads well in the dark on %s', async (name, size) => {
    await using('dark', size, async page => {
      await star(page, 'Opus');
      await capture(page, `dark-${name.split(' ')[1]}`);
      await press(page, 'OpenCode');
      await capture(page, `dark-provider-${name.split(' ')[1]}`);
    });
  });
});

describe.skipIf(!enabled)('before a chat starts', () => {
  it.each(SIZES)('picks any provider without asking on %s, with the effort last used there', async (name, size) => {
    await using('launcher', size, async page => {
      await option(page, 'Opus').click();
      await capture(page, `launcher-${name.split(' ')[1]}`);
      await press(page, 'Done');
      await closed(page);
      expect(await read(page, 'Launch')).toMatchObject({ harness: 'claude', model: 'opus', effort: 'max', serviceTier: 'default' });
      await openMenu(page);
      await search(page).fill('Grok');
      await option(page, 'Grok').click();
      await closed(page);
      expect(await read(page, 'Launch')).toMatchObject({ harness: 'opencode', model: 'grok', effort: null });
    });
  });

  it('leaves a schedule on its default model when only the effort changes', async () => {
    await using('schedule', COMPUTER, async page => {
      await effort(page, 'Low').click();
      await closed(page);
      expect(await read(page, 'Schedule')).toEqual([{ effort: 'low' }]);
    });
  });
});
