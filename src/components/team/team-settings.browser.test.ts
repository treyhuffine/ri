import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

const enabled = process.env.RI_SPACES_BROWSER_TEST === '1';
let browser: Browser;
let server: http.Server;
let address: string;

beforeAll(async () => {
  if (!enabled) return;
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React, {useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
      import {TeamSettings} from './src/components/team/team-settings';
      import {APPEARANCE_SCRIPT} from './src/lib/client/appearance-script';
      import {ClientAppearance} from './src/lib/client/theme';
      import {TeamContext,useTeamNav} from './src/components/team/team-context';
      import {TeamRailFooter} from './src/components/team/team-rail-footer';
      import {MobileTopBar} from './src/components/mobile/mobile-top-bar';
      import {ExternalAiSection} from './src/components/settings/sections/external-ai-section';
      import {useSettingsStore,setSettingsSection} from './src/components/settings/settings-store';
      import {SettingsNav} from './src/components/settings/settings-nav';
      const params = new URLSearchParams(location.search);
      function Personal() {const {section}=useSettingsStore();return <div className='mx-auto my-6 flex w-full max-w-[900px] min-w-0 flex-col gap-6 p-4 sm:flex-row'><SettingsNav active={section} onSelect={setSettingsSection}/><main style={{minWidth:0,flex:1}}>{section==='external-ai'&&<ExternalAiSection/>}</main></div>; }
      if(params.has('personal'))setSettingsSection(params.has('external')?'external-ai':'profile');
      const identity={team:{id:'team',name:'Team Huffine',members:2,hostedOn:'Mac Mini'},member:{id:'owner',name:'Trey',role:params.get('role')==='member'?'member':'owner'}};
      function TeamFixture(){const nav=useTeamNav();return <>{params.has('rail')&&<aside className={'fixed bottom-0 left-0 '+(params.has('collapsed')?'w-14':'w-64')}><TeamRailFooter collapsed={params.has('collapsed')}/></aside>}{params.has('phone-bar')&&<MobileTopBar onOpenSettings={()=>nav.openPanel('settings')} onOpenAccount={()=>nav.openSettings('access')}/>}<TeamSettings/></>;}
      // The root layout's head script and drawing component, as every document has them.
      new Function(APPEARANCE_SCRIPT)();
      createRoot(document.getElementById('root')).render(<><ClientAppearance/><QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}})}>{params.has('personal')?<Personal/>:<TeamContext.Provider value={identity}><TeamFixture/></TeamContext.Provider>}</QueryClientProvider></>);
    ` },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env': '{"NODE_ENV":"development"}' },
    plugins: [{ name: 'team-settings-fixture', setup(b) {
      b.onResolve({ filter: /contexts\/dashboard-context$/ }, () => ({ path: 'dashboard', namespace: 'fixture' }));
      b.onResolve({ filter: /team-(?:logo|color)$/ }, () => ({ path: 'logo', namespace: 'fixture' }));
      b.onResolve({ filter: /dashboard\/rate-limits-pill$/ }, () => ({ path: 'usage', namespace: 'fixture' }));
      b.onResolve({ filter: /settings\/(?:harness-settings-panel|default-model-section)$/ }, () => ({ path: 'models', namespace: 'fixture' }));
      b.onResolve({ filter: /home-context$/ }, () => ({ path: 'home', namespace: 'fixture' }));
      b.onResolve({ filter: /^@\/lib\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }));
      b.onResolve({ filter: /lib\/trpc\/client$/ }, () => ({ path: 'api', namespace: 'fixture' }));
      b.onResolve({ filter: /team-chat$/ }, () => ({ path: 'chat', namespace: 'fixture' }));
      b.onResolve({ filter: /use-team$/ }, () => ({ path: 'members', namespace: 'fixture' }));
      b.onResolve({ filter: /team-areas$/ }, () => ({ path: 'areas-dialog', namespace: 'fixture' }));
      b.onResolve({ filter: /hooks\/use-areas$/ }, () => ({ path: 'areas', namespace: 'fixture' }));
      b.onResolve({ filter: /spaces\/space-root$/ }, () => ({ path: 'space', namespace: 'fixture' }));
      b.onResolve({ filter: /spaces\/my-ri-client$/ }, () => ({ path: 'my-ri', namespace: 'fixture' }));
      b.onResolve({ filter: /ui\/confirm-dialog$/ }, () => ({ path: 'confirm', namespace: 'fixture' }));
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'tsx', resolveDir: process.cwd(), contents: {
        dashboard: `export const useOptionalDashboard=()=>null;export const useDashboard=()=>({setActiveView:()=>{}});`,
        logo: `export const TeamLogo=()=>null;export const TeamColor=()=>null;`,
        usage: `export const RateLimitsPill=()=>null;`,
        models: `export const HarnessSettingsPanel=()=>null;export const DefaultModelSection=()=>null;`,
        home: `export const useHomeContext=()=>({home:{id:'team',kind:'team',name:'Team Huffine'},viewer:{id:'owner'},capabilities:{manageSignIns:!location.search.includes('member'),configureAgents:!location.search.includes('member'),administerMembers:!location.search.includes('member'),deletePermanently:!location.search.includes('member'),privatePlanning:false}});export const useOptionalHomeContext=useHomeContext;export const useHomeStorageScope=()=>({homeId:'team',viewerId:'owner'});export const useHomeDocumentScope=useHomeStorageScope;`,
        navigation: `import {useSyncExternalStore} from 'react';const subscribe=fn=>{addEventListener('popstate',fn);return()=>removeEventListener('popstate',fn);};const go=(url,replace=false)=>{history[replace?'replaceState':'pushState']({},'',url);dispatchEvent(new PopStateEvent('popstate'));};const router={push:url=>go(url),replace:url=>go(url,true)};export const useRouter=()=>router;export const usePathname=()=>location.pathname;export const useSearchParams=()=>new URLSearchParams(useSyncExternalStore(subscribe,()=>location.search));`,
        chat: `import {useQuery} from '@tanstack/react-query';import {trpc} from '@/lib/trpc/client';export const useTeamAiStatus=()=>useQuery(trpc.team.ai.status.queryOptions());`,
        members: `export const initials=name=>name.slice(0,1);export const useTeamMembers=()=>({active:[{id:'owner',name:'Trey',role:'owner'},{id:'member',name:'Sam',role:'member'}]});`,
        'areas-dialog': `export const NewAreaDialog=()=>null;`,
        areas: `export const useAreas=()=>({data:[]});export const useUpdateArea=()=>({});`,
        space: `export const useSpace=()=>new URLSearchParams(location.search).has('connected')?{id:'connected-team'}:null;`,
        'my-ri': `export const myRiClient={spaces:{list:{query:async()=>[]},identity:{query:async()=>null},personalContext:{query:async()=>null}}};`,
        confirm: `export const useConfirm=()=>async()=>true;`,
        api: `
          window.connectionCalls=[];window.setUpCalls=[];window.linkCalls=[];window.addressCalls=[];let clients=[];const params=new URLSearchParams(location.search);const local=params.has('local');
          let teamAddress=params.has('unconfigured')?null:'https://team.example.test';let autoTunnel=params.get('method')==='beamd';let tunnelName='team-huffine';window.addressOnline=params.has('online');let failBeamd=params.has('beamd-failure');
          const labels={claude_code:'Claude Code',codex:'Codex',cursor:'Cursor',ri:'Another Ri',other:'MCP client'};
          const makeKey=input=>({keyId:String(clients.length),name:input.name??labels[input.client]??input.client,client:input.client,createdAt:'2026-10-14',lastUsedAt:null});
          let agents=[{kind:'claude_code',installed:true,connection:null,stale:null,config:'~/.claude.json'},{kind:'codex',installed:true,connection:null,stale:null,config:'~/.codex/config.toml'},{kind:'cursor',installed:false,connection:null,stale:null,config:'~/.cursor/mcp.json'}];
          let status={enabled:false,state:'off',legacyProfileAvailable:!new URLSearchParams(location.search).has('fresh')};
          const query=(name,fn=()=>[])=>({queryKey:()=>[name],queryOptions:()=>({queryKey:[name],queryFn:async()=>fn()})});
          export const trpc={userState:{list:query('user-state',()=>({})),update:{mutationKey:()=>['user-state','update']}},homeContext:query('home'),homeExecutionChoices:query('execution'),team:{
            me:query('me'),members:query('members'),invitations:{list:query('invitations')},signIns:{list:query('signIns')},
            address:{get:query('address',()=>({address:teamAddress,tunnelName,suggestedName:'team-huffine',autoTunnel,nameLocked:false})),status:query('address-status',()=>{window.addressCalls.push('check');return {address:teamAddress,method:autoTunnel?'beamd':'custom',status:teamAddress?(window.addressOnline?'online':'offline'):'not_configured',checkedAt:new Date().toISOString(),message:window.addressOnline?null:'Could not verify this team at that address.'};})},
            aiClients:{list:query('clients',()=>clients),address:query('teamAddress',()=>({mcpUrl:'https://team.example.test/api/team/mcp',reachable:true}))},ai:{coordinator:query('coordinator'),status:query('status',()=>status),configuration:query('configuration',()=>({enabled:status.enabled})),chats:{list:query('chats')}}
          }};
          for(const root of ['tasks','notes','areas']) trpc[root]={pathKey:()=>[root],list:query(root),get:query(root+'-detail')};
          trpc.spaces={list:query('connected-teams'),identity:query('team-identity',()=>null),personalContext:query('my-ri-context',()=>null)};
          trpc.results={capabilities:query('result-capabilities',()=>({handoffsEnabled:false,aiReviewEnabled:false}))};
          trpc.externalAi={list:query('personalClients',()=>clients),address:query('personalAddress',()=>({mcpUrl:(local?'http://localhost:4224':'https://home.example.test')+'/api/home/mcp',reachable:!local,server:'ri',tokenVar:'RI_MCP_TOKEN'})),local:query('localAgents',()=>({device:'Mac Mini',agents}))};
          trpc.harness={skillsGlobalGet:query('skill',()=>({appOnly:false,enabled:true,configured:true,installed:true,conflicts:[],folders:['~/.agents/skills','~/.claude/skills','~/.gemini/config/skills']}))};
          const link=kind=>({mutate:async()=>{window.linkCalls.push(kind);return window.addressOnline?{reachable:true,link:teamAddress+'/join#'+(kind==='invite'?'invite':'sign-in')+'=fictional-link',expiresAt:'2030-01-01'}:{reachable:false};}});
          export const trpcClient={team:{
            invitations:{createRemote:link('invite')},signIns:{createRemote:link('sign-in')},
            address:{configureBeamd:{mutate:async({name})=>{window.addressCalls.push('beamd:'+name);if(failBeamd){failBeamd=false;throw Error('That name is already taken.');}tunnelName=name;autoTunnel=true;teamAddress='https://'+name+'-trey.beamd.run';window.addressOnline=true;return {address:teamAddress};}},set:{mutate:async({address})=>{window.addressCalls.push('custom:'+address);teamAddress=address;autoTunnel=false;window.addressOnline=true;return {address};}},savePrefix:{mutate:async({name})=>{tunnelName=name;return {};}}},
            aiClients:{create:{mutate:async input=>{window.connectionCalls.push(input);const client=makeKey(input);clients=[...clients,client];return {client,token:'fictional-test-token',mcpUrl:'https://team.example.test/api/team/mcp',reachable:true};}},revoke:{mutate:async()=>{clients=[];}}},
            ai:{configure:{mutate:async input=>{status={...status,...input};}},setEnabled:{mutate:async({enabled})=>{status={...status,enabled,state:enabled?'ready':'off'};}}}
          }};
          trpcClient.userState={list:{query:async()=>(params.has('personal')?{defaultHarness:'claude'}:{})},update:{mutate:async input=>input}};
          const skillParams=new URLSearchParams(location.search);const skillOwner=skillParams.get('role')!=='member';
          const makeSkill=(ref,body={})=>({ref,name:ref.split(':')[1],location:{kind:ref.split(':')[0]},description:'Review shared team work.',body:'Read the shared review checklist.',content:'Original skill file',hash:'initial',updatedAt:'2026-10-20',editable:skillOwner,linkedFrom:null,hasErrors:false,uncommitted:false,dir:'<team-home>/skills/'+ref.split(':')[1],otherKeys:[],frontmatterError:null,problems:[],files:[],git:null,canWriteGlobal:false,...body});
          let skills=[makeSkill('ri:weekly-review')];window.skillWrites=[];
          const one=ref=>{const skill=skills.find(skill=>skill.ref===ref);if(!skill)throw Error('Skill not found');return skill;};
          trpcClient.skills={list:{query:async()=>({skills:skills.filter(skill=>skillOwner||skill.location.kind==='ri'),projects:[],canWriteGlobal:false})},
            RefGet:{query:async({params})=>({skill:one(params.ref)})},
            create:{mutate:async()=>{if(!skillOwner)throw Error('Owner only');const skill=makeSkill('draft:new-skill',{description:'',body:'',hasErrors:true,problems:[{level:'error',field:'description',message:'Add a description before installing.'}]});skills.push(skill);return{skill};}},
            RefPut:{mutate:async({params,body})=>{if(!skillOwner)throw Error('Owner only');window.skillWrites.push({ref:params.ref,body});const before=one(params.ref);const skill=makeSkill(params.ref,{...before,...body,hash:before.hash+'+',hasErrors:!body.description&&!before.description,problems:[]});skills=skills.map(value=>value.ref===params.ref?skill:value);return{skill,renamedFrom:null};}},
            moveRefPost:{mutate:async({params,body})=>{if(!skillOwner)throw Error('Owner only');const old=one(params.ref);const skill=makeSkill(body.to+':'+old.name,{...old,ref:body.to+':'+old.name,location:{kind:body.to}});skills=skills.map(value=>value.ref===params.ref?skill:value);return{skill};}}
          };
          trpcClient.harness={skillsGlobalPut:{mutate:async()=>({})}};
          const personalAddress=()=>({mcpUrl:(local?'http://localhost:4224':'https://home.example.test')+'/api/home/mcp',reachable:!local,server:'ri',tokenVar:'RI_MCP_TOKEN'});
          trpcClient.externalAi={create:{mutate:async input=>{window.connectionCalls.push(input);const client=makeKey(input);clients=[...clients,client];return {client,token:'fictional-personal-token',...personalAddress()};}},revoke:{mutate:async()=>{clients=[];}},
            setUp:{mutate:async({client})=>{window.setUpCalls.push(client);const connection=makeKey({client,name:labels[client]+' on Mac Mini'});clients=[...clients,connection];agents=agents.map(a=>a.kind===client?{...a,connection}:a);return {kind:client,connection,config:'~/.codex/config.toml',server:'ri',skills:{state:'ready',blocked:[]},next:'Start a new Codex session, in the CLI or the Codex app. Run /mcp there to see ri.'};}},
            disconnectLocal:{mutate:async({client})=>{const id=agents.find(a=>a.kind===client)?.connection?.keyId;clients=clients.filter(c=>c.keyId!==id);agents=agents.map(a=>a.kind===client?{...a,connection:null}:a);return {removed:true,revoked:true};}}};
        `,
      }[path]! }));
    } }],
  });
  const require = createRequire(import.meta.url);
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const tailwind = require('@tailwindcss/postcss');
  const cssFile = path.resolve('src/app/globals.css');
  const css = await postcss([tailwind({ base: process.cwd() })]).process(fs.readFileSync(cssFile, 'utf8'), { from: cssFile });
  server = http.createServer((req, res) => {
    res.setHeader('content-type', req.url === '/bundle.js' ? 'text/javascript' : req.url === '/style.css' ? 'text/css' : 'text/html');
    res.end(req.url === '/bundle.js' ? bundle.outputFiles[0].text : req.url === '/style.css' ? css.css : '<!doctype html><html class="dark"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body style="font-family:Arial,sans-serif"><div id="root"></div><script src="/bundle.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  address = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await chromium.launch({ headless: true, executablePath: process.env.RI_REVIEW_CHROMIUM });
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async options => { const page = await newPage(options); page.on('pageerror', error => console.error('Settings fixture browser error:', error.stack)); return page; };
  browser.on('context', context => context.on('page', page => testTimeouts(page, 5_000)));
}, 90_000);

afterAll(async () => {
  await browser?.close();
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
});

it.skipIf(!enabled).each(['owner', 'member'])('shares browser appearance with a standalone %s without personal settings authority', async role => {
  const page = await browser.newPage({ viewport: { width: 390, height: 812 } });
  try {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(`${address}/?panel=settings&settings=general&role=${role}`);
    const themes = page.getByRole('radiogroup', { name: 'Theme' });
    const automatic = themes.getByRole('radio', { name: 'Automatic', exact: true });
    const light = themes.getByRole('radio', { name: 'Light', exact: true });
    await automatic.waitFor();
    expect(await automatic.isChecked()).toBe(true);
    expect(await page.locator('html').evaluate(element => element.classList.contains('dark'))).toBe(true);
    await light.click();
    expect(await light.isChecked()).toBe(true);
    expect(await page.locator('html').evaluate(element => element.classList.contains('dark'))).toBe(false);
    await page.reload();
    await light.waitFor();
    expect(await light.isChecked()).toBe(true);
    expect(await page.locator('html').evaluate(element => element.classList.contains('dark'))).toBe(false);
    expect(await page.getByRole('dialog').innerText()).not.toMatch(/Restart service|Install update|Local desktop/);
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
  } finally { await page.close(); }
}, 30_000);

async function screenshot(page: Page, name: string) {
  if (!process.env.RI_ARTIFACT_SCREENSHOTS) return;
  await page.screenshot({ path: path.join(process.env.RI_ARTIFACT_SCREENSHOTS, name), animations: 'disabled' });
}

it.skipIf(!enabled).each([1280, 390])('finishes Connect to My Ri after Beamd setup, preserving a failed attempt at %ipx', async width => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  try {
    await page.goto(`${address}/?panel=settings&unconfigured=1&beamd-failure=1`);
    const nav = page.getByRole('navigation', { name: 'Team settings' });
    expect(await nav.getByRole('button').first().innerText()).toBe('Your account');
    await page.getByRole('button', { name: 'Connect to My Ri', exact: true }).click();
    const recovery = page.getByRole('region', { name: 'Connect to My Ri: Team address' });
    await recovery.getByRole('button', { name: 'Use Beamd', exact: true }).click();
    await recovery.getByRole('textbox', { name: 'Team prefix', exact: true }).fill('family-review');
    await recovery.getByRole('button', { name: 'Use Beamd address', exact: true }).click();
    await recovery.getByRole('alert').getByText('That name is already taken.').waitFor();
    expect(await recovery.getByRole('textbox', { name: 'Team prefix', exact: true }).inputValue()).toBe('family-review');
    expect(new URL(page.url()).searchParams.get('settings')).toBeNull();
    expect(await page.locator('code').count()).toBe(0);
    await screenshot(page, `team-account-setup-retry-${width}.png`);
    await recovery.getByRole('button', { name: 'Use Beamd address', exact: true }).click();
    await page.locator('code', { hasText: 'https://family-review-trey.beamd.run/join#sign-in=fictional-link' }).waitFor();
    await page.getByText('paste it in your own Ri', { exact: false }).waitFor();
    expect(await page.evaluate('window.linkCalls')).toEqual(['sign-in', 'sign-in']);
    expect(await recovery.count()).toBe(0);
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    await screenshot(page, `team-account-connected-link-${width}.png`);
  } finally { await page.close(); }
}, 30_000);

it.skipIf(!enabled)('shows checked address status and reconnects Beamd without changing its name', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`${address}/?panel=settings&settings=remote&method=beamd`);
    await page.getByText('Not reachable', { exact: true }).waitFor();
    await screenshot(page, 'team-address-offline.png');
    await page.getByRole('button', { name: 'Reconnect Beamd', exact: true }).click();
    await page.getByText('Online', { exact: true }).waitFor();
    await page.getByText('https://team-huffine-trey.beamd.run', { exact: true }).waitFor();
    expect(await page.evaluate('window.addressCalls')).toContain('beamd:team-huffine');
    await page.getByRole('button', { name: 'Check connection', exact: true }).click();
    await page.getByText('Verified that this address reaches your team.', { exact: false }).waitFor();
    expect(await page.evaluate('window.linkCalls')).toEqual([]);
    expect(await page.locator('form').count()).toBe(0);
    await screenshot(page, 'team-address-online.png');
  } finally { await page.close(); }
}, 30_000);

it.skipIf(!enabled).each([false, true])('opens Your account directly from the sidebar avatar, collapsed=%s', async collapsed => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`${address}/?rail=1${collapsed ? '&collapsed=1' : ''}`);
    const footer = page.locator('footer');
    await footer.getByRole('button', { name: 'Your account', exact: true }).click();
    await page.getByRole('heading', { name: 'Your account', exact: true }).waitFor();
    expect(new URL(page.url()).searchParams.get('settings')).toBe('access');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await footer.getByRole('button', { name: 'Connect to My Ri', exact: true }).click();
    await page.getByRole('heading', { name: 'Your account', exact: true }).waitFor();
    await screenshot(page, `team-account-sidebar-${collapsed ? 'collapsed' : 'wide'}.png`);
  } finally { await page.close(); }
}, 30_000);

it.skipIf(!enabled)('offers Your account from the phone Team menu', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${address}/?phone-bar=1`);
    await page.getByRole('button', { name: 'Space: Team Huffine. Switch space', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Your account', exact: true }).click();
    await page.getByRole('heading', { name: 'Your account', exact: true }).waitFor();
    expect(new URL(page.url()).searchParams.get('settings')).toBe('access');
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    await screenshot(page, 'team-account-phone.png');
  } finally { await page.close(); }
}, 30_000);

it.skipIf(!enabled)('shows the existing My Ri connection in the account and sidebar', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`${address}/?rail=1&connected=1&panel=settings&settings=access`);
    await page.getByText('Connected to My Ri.', { exact: false }).first().waitFor();
    expect(await page.getByRole('button', { name: 'Connect to My Ri', exact: true, includeHidden: true }).count()).toBe(0);
    expect(await page.locator('footer').getByRole('status', { includeHidden: true }).innerText()).toBe('Connected to My Ri');
    expect(await page.evaluate('window.linkCalls')).toEqual([]);
    await screenshot(page, 'team-account-personal-connection.png');
  } finally { await page.close(); }
}, 30_000);

it.skipIf(!enabled)('keeps fresh phone setup useful with AI off and without host credential forms', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${address}/?panel=settings&settings=ai&fresh=1`);
    await page.getByText('Tasks and notes work without AI.', { exact: false }).waitFor();
    expect(await page.getByRole('button', { name: 'Turn on', exact: true }).isDisabled()).toBe(false);
    expect(await page.getByRole('button', { name: 'Save authentication', exact: true }).count()).toBe(0);
    expect(await page.locator('input[type=password]').count()).toBe(0);
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    await screenshot(page, 'team-settings-fresh-ai-off-phone.png');
  } finally { await page.close(); }
}, 30_000);

it.skipIf(!enabled)('uses linked sections, preserves drafts and finishes an invitation with inline address setup', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`${address}/?panel=settings&settings=general`);
    const nav = page.getByRole('navigation', { name: 'Team settings' });
    await page.getByRole('textbox', { name: 'Team name', exact: true }).fill('Unsaved team name');
    await nav.getByRole('button', { name: 'AI & Models', exact: true }).click();
    expect(new URL(page.url()).searchParams.get('settings')).toBe('ai');
    await page.getByRole('button', { name: 'Turn on', exact: true }).waitFor();
    expect(await page.getByRole('button', { name: 'Create key', exact: true }).count()).toBe(0);
    expect(await page.locator('input[type=password]').count()).toBe(0);
    await screenshot(page, 'team-settings-ai-desktop.png');
    await nav.getByRole('button', { name: 'General', exact: true }).click();
    expect(await page.getByRole('textbox', { name: 'Team name', exact: true }).inputValue()).toBe('Unsaved team name');
    await nav.getByRole('button', { name: 'People', exact: true }).click();
    await page.getByRole('button', { name: 'Invite people', exact: true }).click();
    const recovery = page.getByRole('region', { name: 'Invite people: Team address' });
    await recovery.getByText('finish making your link automatically', { exact: false }).waitFor();
    expect(new URL(page.url()).searchParams.get('settings')).toBe('people');
    await recovery.getByRole('button', { name: 'Change address', exact: true }).click();
    await recovery.getByRole('button', { name: 'Use an HTTPS address', exact: true }).click();
    await recovery.getByRole('textbox', { name: 'Team address', exact: true }).fill('https://updated-team.example.test');
    await recovery.getByRole('button', { name: 'Use this address', exact: true }).click();
    await page.locator('code', { hasText: 'https://updated-team.example.test/join#invite=fictional-link' }).waitFor();
    expect(await page.evaluate('window.linkCalls')).toEqual(['invite', 'invite']);
    await page.getByRole('heading', { name: 'People', exact: true }).first().waitFor();
  } finally { await page.close(); }
}, 30_000);

it.skipIf(!enabled)('lists every agent and makes a key inside its item the moment its steps need one', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`${address}/?panel=settings&settings=external-ai`);
    await page.getByText('Connected agents work on Team Huffine’s shared tasks', { exact: false }).waitFor();
    await page.getByText('You don’t need this to use the team in Ri.', { exact: false }).waitFor();
    const order = await page.locator('[data-agent-client]').evaluateAll(items => items.map(item => item.getAttribute('data-agent-client')));
    expect(order.slice(0, 4)).toEqual(['claude_code', 'codex', 'cursor', 'vscode']);
    expect(order.slice(-3)).toEqual(['chatgpt', 'ri', 'other']);
    const claude = page.locator('[data-agent-client=claude_code]');
    await claude.getByRole('button', { name: /Claude Code/ }).click();
    // The whole steps first, with the key's place waiting for one. No key yet, and no Set up on a team.
    await claude.getByText("export RI_TEAM_HUFFINE_TOKEN='<your key>'", { exact: true }).waitFor();
    expect(await claude.getByRole('button', { name: 'Set up', exact: true }).count()).toBe(0);
    expect(await page.evaluate('window.connectionCalls')).toEqual([]);
    await claude.getByRole('button', { name: 'Create key', exact: true }).click();
    await claude.getByText("export RI_TEAM_HUFFINE_TOKEN='fictional-test-token'", { exact: true }).waitFor();
    expect(await claude.locator('ol pre').nth(1).textContent()).toBe("claude mcp add --transport http --scope user ri-team-huffine 'https://team.example.test/api/team/mcp' --header 'Authorization: Bearer ${RI_TEAM_HUFFINE_TOKEN}'");
    expect(await page.evaluate('window.connectionCalls')).toEqual([{ client: 'claude_code' }]);
    await claude.getByText('Not used yet', { exact: true }).waitFor();
    await screenshot(page, 'team-settings-external-desktop.png');
    const codex = page.locator('[data-agent-client=codex]');
    await codex.getByRole('button', { name: /Codex/ }).click();
    await codex.getByRole('button', { name: 'Create key', exact: true }).click();
    await codex.locator('ol pre', { hasText: 'Bearer fictional-test-token' }).waitFor();
    expect(await codex.locator('ol pre').first().textContent()).toBe('[mcp_servers.ri-team-huffine]\nurl = "https://team.example.test/api/team/mcp"\nhttp_headers = { Authorization = "Bearer fictional-test-token" }');
    expect(await page.evaluate('window.connectionCalls')).toEqual([{ client: 'claude_code' }, { client: 'codex' }]);
    await page.locator('[data-agent-client=chatgpt]').getByRole('button', { name: /ChatGPT/ }).click();
    // ChatGPT signs in to a personal Ri, so a team's item says where to connect it instead.
    await page.getByText('ChatGPT signs in to a personal Ri', { exact: false }).waitFor();
    expect(await page.locator('[data-agent-client=chatgpt]').getByText('In ChatGPT', { exact: true }).count()).toBe(0);
  } finally { await page.close(); }
}, 30_000);

it.skipIf(!enabled)('shows Ri’s server fields on a phone and uses the existing member identity', async () => {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  try {
    await page.goto(`${address}/?panel=settings&settings=external-ai&role=member`);
    await page.getByText('as Trey, with their own model, using your existing membership', { exact: false }).waitFor();
    const ri = page.locator('[data-agent-client=ri]');
    await ri.getByRole('button', { name: /Another Ri/ }).click();
    await ri.getByRole('button', { name: 'Create key', exact: true }).click();
    await ri.getByText('fictional-test-token', { exact: true }).waitFor();
    expect(await ri.locator('ol pre').allTextContents()).toEqual(['Team Huffine', 'https://team.example.test/api/team/mcp', 'fictional-test-token']);
    await ri.getByText('Choose Bearer token under Auth', { exact: false }).waitFor();
    await ri.getByText('Click Add and connect, then start a new chat', { exact: false }).waitFor();
    expect(await page.evaluate('window.connectionCalls')).toEqual([{ client: 'ri' }]);
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    await screenshot(page, 'team-mcp-ri-phone.png');
  } finally { await page.close(); }
}, 30_000);

it.skipIf(!enabled)('keeps all phone sections reachable and hides owner-only settings from members', async () => {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  try {
    await page.goto(`${address}/?panel=settings&settings=remote&role=member`);
    const nav = page.getByRole('navigation', { name: 'Team settings' });
    await page.getByRole('textbox', { name: 'Your name', exact: true }).waitFor();
    expect(await nav.getByRole('button', { name: 'Team address', exact: true }).count()).toBe(0);
    await nav.getByRole('button', { name: 'Your account', exact: true }).click();
    await page.getByRole('button', { name: 'Sign in on another device', exact: true }).click();
    await page.getByText('Ask a team owner', { exact: false }).waitFor();
    await nav.getByRole('button', { name: 'Team in other agents', exact: true }).click();
    await page.locator('[data-agent-client=claude_code]').waitFor();
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    // A long blurb truncates, keeping every item's chevron inside the list.
    const listRight = await page.locator('[data-agent-client=codex]').evaluate(item => item.getBoundingClientRect().right);
    const chevronRight = await page.locator('[data-agent-client=codex] [data-slot=accordion-trigger-icon]').first().evaluate(icon => icon.getBoundingClientRect().right);
    expect(chevronRight).toBeLessThanOrEqual(listRight);
    const navBox = await nav.boundingBox();
    const closeBox = await page.getByRole('button', { name: 'Close', exact: true }).boundingBox();
    expect(navBox!.x + navBox!.width).toBeLessThanOrEqual(closeBox!.x);
    await screenshot(page, 'team-settings-external-phone.png');
    await nav.getByRole('button', { name: 'AI & Models', exact: true }).click();
    expect(await page.getByRole('button', { name: 'Turn on', exact: true }).count()).toBe(0);
    await screenshot(page, 'team-settings-ai-phone.png');
  } finally { await page.close(); }
}, 30_000);

it.skipIf(!enabled)('opens personal settings on Profile, with no setup checklist, and searches them', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`${address}/?personal=1`);
    const nav = page.getByRole('navigation', { name: 'Settings', exact: true });
    expect(await nav.getByRole('button').first().textContent()).toBe('Profile');
    expect(await nav.getByRole('button', { name: 'Profile', exact: true }).getAttribute('aria-current')).toBe('page');
    expect(await nav.getByText('Get started').count()).toBe(0);
    await page.getByRole('textbox', { name: 'Search settings', exact: true }).fill('models');
    expect(await nav.getByRole('button').count()).toBe(1);
    await nav.getByRole('button', { name: 'Models', exact: true }).click();
    expect(await nav.getByRole('button', { name: 'Models', exact: true }).getAttribute('aria-current')).toBe('page');
    // MCP is only in descriptions: Ri's own MCP server, and the servers Ri's agents use.
    await page.getByRole('textbox', { name: 'Search settings', exact: true }).fill('mcp');
    expect(await nav.getByRole('button').allInnerTexts()).toEqual(['Apps', 'Ri in other agents']);
  } finally { await page.close(); }
}, 20_000);

it.skipIf(!enabled)('sets up an agent on this computer in one click, and disconnects it', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`${address}/?personal=1&external=1`);
    await page.getByText('Agents on other computers use your remote address.', { exact: false }).waitFor();
    await page.getByText('You don’t need this to use Ri.', { exact: false }).waitFor();
    // Ri runs on Claude Code here, and its item says connecting it is only for using it on its own.
    const claude = page.locator('[data-agent-client=claude_code]');
    await claude.getByText('Ri runs on this', { exact: true }).waitFor();
    await claude.getByRole('button', { name: /Claude Code/ }).click();
    await claude.getByText('Ri already runs on Claude Code, so you can chat with it in Ri now.', { exact: false }).waitFor();
    await claude.getByRole('button', { name: /Claude Code/ }).click();
    await page.getByText('https://home.example.test/api/home/mcp', { exact: true }).waitFor();
    // Ri's skills close the section, with no key.
    await page.getByRole('heading', { name: 'Ri’s skills', exact: true }).waitFor();
    const codex = page.locator('[data-agent-client=codex]');
    await codex.getByText('Installed', { exact: true }).waitFor();
    expect(await page.locator('[data-agent-client=cursor]').getByText('Installed', { exact: true }).count()).toBe(0);
    await codex.getByRole('button', { name: /Codex/ }).click();
    await codex.getByText('On Mac Mini', { exact: true }).waitFor();
    await codex.getByRole('button', { name: 'Set up', exact: true }).click();
    // Connected waits for the agent's first request. Until then the item says what to do there.
    await codex.getByText('Waiting for Codex to reach Ri.', { exact: false }).waitFor();
    await codex.getByText('Ri’s skill is installed for it.', { exact: false }).waitFor();
    await codex.getByText('Not used yet', { exact: true }).waitFor();
    await codex.getByText('Try it: ask Codex “What’s on my plate in Ri?”', { exact: true }).waitFor();
    expect(await page.evaluate('window.setUpCalls')).toEqual(['codex']);
    // Its key is the connection here, never listed again among the others.
    expect(await codex.getByText('Codex on Mac Mini', { exact: true }).count()).toBe(0);
    expect(await page.evaluate('window.connectionCalls')).toEqual([]);
    await screenshot(page, 'personal-external-ai-desktop.png');
    await codex.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await codex.getByRole('button', { name: 'Set up', exact: true }).waitFor();
  } finally { await page.close(); }
}, 30_000);

it.skipIf(!enabled)('copies a setup prompt with a new key, and opens an agent’s own install link', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: address });
  const page = await context.newPage();
  try {
    await page.goto(`${address}/?personal=1&external=1`);
    const cursor = page.locator('[data-agent-client=cursor]');
    await cursor.getByRole('button', { name: /Cursor/ }).click();
    expect(await cursor.getByRole('button', { name: 'Set up', exact: true }).count()).toBe(0);
    await cursor.getByRole('button', { name: 'Copy setup prompt', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('fictional-personal-token');
    const prompt = await page.evaluate(() => navigator.clipboard.readText());
    expect(prompt).toContain('Connect Cursor on this computer to my Ri');
    expect(prompt).toContain('Authorization: Bearer fictional-personal-token');
    expect(prompt).toContain('~/.cursor/mcp.json');
    expect(await page.evaluate('window.connectionCalls')).toEqual([{ client: 'cursor' }]);
    // The same key fills the steps, shown once.
    await cursor.getByText('"Authorization": "Bearer fictional-personal-token"', { exact: false }).waitFor();
    const launched = page.waitForRequest(request => request.url().startsWith('cursor://'), { timeout: 2_000 }).then(request => request.url()).catch(() => null);
    await cursor.getByRole('button', { name: 'Add to Cursor', exact: true }).click();
    const href = await launched;
    if (href) expect(href).toMatch(/^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=ri&config=/);
    expect(await page.evaluate('window.connectionCalls')).toEqual([{ client: 'cursor' }]);
  } finally { await context.close(); }
}, 30_000);

it.skipIf(!enabled)('explains local-only personal access on a phone and links to Devices', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${address}/?personal=1&external=1&local=1`);
    await page.getByText('To connect one on another computer, set a remote address first.', { exact: false }).waitFor();
    const other = page.locator('[data-agent-client=other]');
    await other.getByRole('button', { name: /Any MCP client/ }).click();
    await other.getByRole('button', { name: 'Create key', exact: true }).first().click();
    await other.getByText('This is a local address', { exact: false }).waitFor();
    expect(await other.locator('ol pre').first().textContent()).toBe('http://localhost:4224/api/home/mcp');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await screenshot(page, 'personal-external-ai-phone.png');
    await page.getByRole('button', { name: 'Remote access in Devices', exact: true }).click();
    expect(await page.getByRole('navigation', { name: 'Settings', exact: true }).getByRole('button', { name: 'Devices', exact: true }).getAttribute('aria-current')).toBe('page');
  } finally { await page.close(); }
}, 30_000);


it.skipIf(!enabled).each([390,1280])('reuses the catalog and file editor with AI off for owners and read-only members at %ipx', async width => {
  const owner = await browser.newPage({ viewport: { width, height: 900 } });
  try {
    await owner.goto(`${address}/?panel=settings&settings=skills&fresh=1`);
    await owner.getByRole('button',{name:/^weekly-review/}).click();
    await owner.getByLabel('When to use it',{exact:true}).fill('Review this Home’s shared work.');
    await owner.getByLabel('Instructions',{exact:true}).click();
    await owner.keyboard.press('ControlOrMeta+A');
    await owner.keyboard.insertText('Use the approved shared checklist and preserve member attribution.');
    await expect.poll(()=>owner.evaluate('window.skillWrites.length')).toBeGreaterThan(0);
    await expect.poll(()=>owner.getByText('Saved',{exact:true}).count()).toBe(1);
    expect(await owner.getByLabel('Instructions',{exact:true}).innerText()).toBe('Use the approved shared checklist and preserve member attribution.');
    await owner.getByRole('button',{name:'Installed in Ri',exact:true}).click();
    expect(await owner.getByRole('menuitem',{name:/Global|project/}).count()).toBe(0);
    await owner.keyboard.press('Escape');
    await screenshot(owner,`shared-skill-owner-${width}.png`);
    expect(await owner.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    await owner.getByRole('button',{name:'Back',exact:true}).click();
    await owner.getByRole('button',{name:'New skill',exact:true}).click();
    await owner.getByLabel('When to use it',{exact:true}).fill('Use for shared release checks.');
    await owner.getByLabel('Instructions',{exact:true}).click();
    await owner.keyboard.press('ControlOrMeta+A');
    await owner.keyboard.insertText('Review the current release checklist.');
    await expect.poll(()=>owner.getByText('Saved',{exact:true}).count()).toBe(1);
    await owner.getByRole('button',{name:'Install',exact:true}).click();
    await owner.getByRole('menuitem',{name:/^Ri /}).click();
    await owner.getByRole('button',{name:'Installed in Ri',exact:true}).waitFor();
    expect(await owner.locator('input[type=password]').count()).toBe(0);
  } finally { await owner.close(); }
  const member = await browser.newPage({ viewport: { width, height: 900 } });
  try {
    await member.goto(`${address}/?panel=settings&settings=skills&fresh=1&role=member`);
    expect(await member.getByRole('button',{name:'New skill',exact:true}).count()).toBe(0);
    await member.getByRole('button',{name:/^weekly-review/}).click();
    expect(await member.getByLabel('When to use it',{exact:true}).getAttribute('readonly')).not.toBeNull();
    expect(await member.getByLabel('Instructions',{exact:true}).getAttribute('contenteditable')).toBe('false');
    expect(await member.getByRole('button',{name:'Installed in Ri',exact:true}).count()).toBe(0);
    expect(await member.getByRole('dialog').innerText()).not.toContain('links this skill in from');
    expect(await member.evaluate('window.skillWrites.length')).toBe(0);
    expect(await member.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    await screenshot(member,`shared-skill-member-${width}.png`);
  } finally { await member.close(); }
},60000);
