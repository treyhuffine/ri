/** The actual library and compatible Plugins management flows, against an isolated synthetic API. */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { encodeSource } from '@/lib/chat-sources/reference';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';

let server: http.Server;
let browser: Browser;
let base: string;
const chatId = '01900111-1111-7111-8111-111111111111';
const sources = ['Work', 'Personal'].map(account => ({
  sourceRef: encodeSource({ v: 1, kind: 'integration', toolkitId: 'gmail', account: { accountId: account, authConfigId: null } }),
  label: `Gmail · ${account}`, accountLabel: account, service: 'Gmail', groupId: 'gmail', keywords: [account], status: 'ready', chat: true, view: 'none',
}));
const customServer = { id: 'receipts', slug: 'receipts', displayName: 'Receipts', url: 'https://receipts.example.test/mcp', enabled: true, auth: { kind: 'none' }, lastStatus: 'ok', tools: [{ name: 'list_receipts', description: 'Read receipts', readOnlyHint: true }] };
const skills = [{ ref: 'ri:weekly-review', name: 'Weekly review', description: 'Turn the week’s notes into a clear plan for Monday.', hasErrors: false, location: { kind: 'ri' } }];
const responses: Record<string, unknown> = {
  'connectedApps.catalog': [],
  'integrations.statusGet': { providers: [
    { id: 'google', displayName: 'Google', method: 'oauth2', configured: true },
    { id: 'linear', displayName: 'Linear', method: 'api_key', configured: true, credentialFields: [] },
    { id: 'mcp_receipts', displayName: 'MCP: Receipts', method: 'api_key', configured: true },
  ], redirectUri: 'https://fixture.test/oauth' },
  'integrations.connectionsGet': { connections: sources.map((s, i) => ({ id: `google-${i}`, providerId: 'google', accountId: s.accountLabel, label: s.accountLabel, email: `${s.accountLabel.toLowerCase()}@example.test`, status: 'active', scopes: [] })) },
  'integrations.toolkitsGet': { toolkits: [{ id: 'gmail', providerId: 'google', displayName: 'Gmail', description: 'Mail', scopes: [], actions: [] }] },
  'integrations.writePolicyGet': { toolkits: [] },
  'integrations.authConfigsGet': { configs: [] },
  'integrations.mcpServersGet': { servers: [customServer], approvalSettings: { defaultPolicy: 'writes', override: null } },
  'skills.list': { skills, projects: [] },
  'skills.create': { skill: { ref: 'draft:new-skill' } },
  'coordinatorChat.list': { session: { id: chatId, harness: 'claude' } },
};

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const css = await postcss([require('@tailwindcss/postcss')()]).process(fs.readFileSync('src/app/globals.css', 'utf8'), { from: path.resolve('src/app/globals.css') });
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React,{useState,useEffect} from 'react';
      import {createRoot} from 'react-dom/client';
      import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
      import {TooltipProvider} from '@/components/ui/tooltip';
      import {ConfirmProvider} from '@/components/ui/confirm-dialog';
      import {AppLibrary} from '@/components/apps/app-library';
      import {PluginsSection} from '@/components/settings/sections/plugins-section';
      import {SettingsNav} from '@/components/settings/settings-nav';
      import {useSettingsStore,openSettings,setSettingsSection} from '@/components/settings/settings-store';
      import {receiveChatSources} from '@/lib/client/source-handoff';
      const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
      const mode=new URLSearchParams(location.search);
      if(mode.has('settings'))openSettings('plugins');
      if(mode.has('navigation'))openSettings('general');
      window.actions=[];window.references=[];window.views=[];
      receiveChatSources('${chatId}',offer=>{window.references.push(offer.sourceRef);return true;});
      function Fixture(){
        const [query,setQuery]=useState(Object.fromEntries(mode));
        const [destination,setDestination]=useState('');
        const settings=useSettingsStore();
        useEffect(()=>{const pop=()=>setQuery(Object.fromEntries(new URLSearchParams(location.search)));window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop);},[]);
        const navigate=route=>{if(!route||route.startsWith('?')){history.pushState(null,'',route||'/');setQuery(Object.fromEntries(new URLSearchParams(route)));}else setDestination(route);};
        return <main className="flex h-dvh min-w-0 flex-col">
          {mode.has('navigation')?(settings.open&&<SettingsNav active={settings.section} onSelect={setSettingsSection}/>):destination?<><output data-destination>{destination}</output><button onClick={()=>setDestination('')}>Return to library</button></>:mode.has('settings')?<div className="mx-auto w-full max-w-3xl overflow-auto px-5" data-settings-scroll><PluginsSection/></div>:<AppLibrary query={query} navigate={navigate}/>}
          <output hidden data-settings-open>{String(settings.open)}</output>
          <output hidden data-settings-section>{settings.section}</output>
        </main>;
      }
      createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><TooltipProvider><ConfirmProvider><Fixture/></ConfirmProvider></TooltipProvider></QueryClientProvider>);
    ` },
    bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}' },
    plugins: [{ name: 'isolated-dashboard', setup(api) {
      api.onResolve({ filter: /^@\/contexts\/dashboard-context$/ }, () => ({ path: 'dashboard', namespace: 'fixture' }));
      api.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `export const useDashboard=()=>({setActiveView:view=>window.views.push(view),openSkill:ref=>window.actions.push(['skill',ref]),goHome:()=>window.actions.push(['home']),showPanelTab:tab=>window.actions.push(['panel',tab]),setMobileTab:tab=>window.actions.push(['mobile',tab]),isFocusMode:false});export const useOptionalDashboard=useDashboard;`, loader: 'js' }));
    } }],
  });
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://fixture');
    if (url.pathname.startsWith('/api/trpc/')) {
      let body = ''; for await (const chunk of req) body += chunk;
      const input = JSON.parse(body || url.searchParams.get('input') || '{}');
      const procedure = url.pathname.slice('/api/trpc/'.length);
      const data = procedure === 'chatSources.search' ? { items: sources.map(source => ({ kind: 'source', source })), total: 2 }
        : procedure === 'chatSources.resolve' ? sources.filter(source => input.refs?.includes(source.sourceRef))
        : responses[procedure];
      res.setHeader('content-type', 'application/json');
      if (data === undefined) { res.statusCode = 500; res.end(JSON.stringify({ error: { message: `Unexpected request: ${procedure}`, code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } })); }
      else res.end(JSON.stringify({ result: { data } }));
      return;
    }
    if (url.pathname === '/fixture.js') { res.setHeader('content-type', 'text/javascript'); res.end(bundle.outputFiles[0].text); return; }
    if (url.pathname === '/fixture.css') { res.setHeader('content-type', 'text/css'); res.end(css.css); return; }
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><html class="dark"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const executablePath = testChromiumPath();
  if (!executablePath) throw new Error('Chromium is required for library qualification');
  browser = await chromium.launch({ executablePath, headless: true });
}, BROWSER_SETUP_MS);

afterAll(async () => {
  await browser?.close(); server?.closeAllConnections();
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
});

async function open(query = ''): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1180, height: 900 } });
  testTimeouts(page, 5_000);
  await page.goto(base + query);
  return page;
}
const card = (page: Page, name: string) => page.locator('article').filter({ has: page.getByRole('heading', { name, exact: true }) });

it.each([1180, 390])('opens Apps from the Plugins settings button at %ipx', async width => {
  const page = await open('?navigation');
  try {
    await page.setViewportSize({ width, height: 900 });
    const navigation = page.getByRole('navigation', { name: 'Settings', exact: true });
    await navigation.getByRole('button', { name: 'Voice', exact: true }).click();
    expect(await page.locator('[data-settings-section]').textContent()).toBe('voice');
    expect(await page.locator('[data-settings-open]').textContent()).toBe('true');
    await navigation.getByRole('button', { name: 'Plugins', exact: true }).click();
    await expect.poll(() => page.locator('[data-settings-open]').textContent()).toBe('false');
    expect(await page.evaluate(() => (window as unknown as { views: unknown[] }).views)).toEqual([{ kind: 'apps', route: '' }]);
    expect(await page.locator('[data-settings-section]').textContent()).toBe('voice');
  } finally { await page.close(); }
});

it('shows real capabilities, exact accounts and setup in Apps without opening Settings', async () => {
  const page = await open();
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  try {
    await card(page, 'Google').waitFor();
    expect(await card(page, 'Google').innerText()).toContain('2 accounts');
    expect(await card(page, 'Google').getByRole('button', { name: 'Open', exact: true }).count()).toBe(0);
    expect(await card(page, 'Weekly review').innerText()).toContain('Agent workflow');
    expect(await page.getByRole('heading', { name: 'Receipts', exact: true }).count()).toBe(1);
    await page.screenshot({ path: '/tmp/ri-apps-library-desktop.png' });
    await page.getByRole('button', { name: 'Use Google in chat' }).click();
    await page.getByRole('button', { name: /Gmail · Personal/ }).click();
    expect(await page.evaluate(() => (window as unknown as { references: string[] }).references)).toEqual([sources[1].sourceRef]);
    expect(await page.locator('[data-settings-open]').textContent()).toBe('false');
    await page.getByRole('textbox', { name: 'Search library' }).fill('Personal');
    await card(page, 'Google').getByRole('button', { name: 'Manage' }).click();
    await page.getByText('personal@example.test', { exact: false }).first().waitFor();
    expect(await page.locator('[data-settings-open]').textContent()).toBe('false');
    await page.getByRole('button', { name: 'Apps', exact: true }).click();
    expect(await page.getByRole('textbox', { name: 'Search library' }).inputValue()).toBe('Personal');
    await page.getByRole('button', { name: 'Clear search', exact: true }).click();
    await page.getByRole('button', { name: 'Discover', exact: true }).click();
    await card(page, 'Linear').getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByRole('heading', { name: 'Linear', exact: true }).waitFor();
    await page.goBack();
    await page.getByRole('textbox', { name: 'Search library' }).waitFor();
    expect(await page.getByRole('button', { name: 'Discover', exact: true }).getAttribute('aria-pressed')).toBe('true');
    expect(errors).toEqual([]);
  } finally { await page.close(); }
});

it('opens a managed account\'s application page in Apps, where Connect accounts sends a Gmail that needs you', async () => {
  // Gmail through Composio that needs signing in again: one Gmail row, and its page, without Settings.
  const managed = { id: 'cmpabcd-work', providerId: 'cmpabcd_gmail', accountId: 'work', email: 'work@example.test', status: 'needs_reauth', scopes: [],
    config: { managed: true, sourceId: 'cmpabcd', applicationId: 'gmail' } };
  const account = { connectionId: managed.id, accountId: 'work', toolkitId: managed.providerId, applicationId: 'gmail', applicationName: 'Gmail', sourceId: 'cmpabcd',
    sourceKind: 'composio', sourceLabel: 'Composio', sourceEnabled: true, verifiedEmail: managed.email, label: null, status: 'needs_reauth', calendarUse: null, connectedAt: '2026-01-01' };
  const page = await open('?application=gmail');
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const reply = (data: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ result: { data } }) });
  const connections = responses['integrations.connectionsGet'] as { connections: unknown[] };
  await page.route('**/api/trpc/integrations.connectionsGet*', route => route.fulfill(reply({ connections: [...connections.connections, managed] })));
  await page.route('**/api/trpc/integrationSources.accounts*', route => route.fulfill(reply([account])));
  await page.route('**/api/trpc/integrationSources.overview*', route => route.fulfill(reply({ sources: [] })));
  await page.route('**/api/trpc/integrationSources.method*', route => route.fulfill(reply(null)));
  try {
    await page.reload();
    await page.getByRole('heading', { name: 'Gmail', exact: true }).waitFor();
    await page.getByText('work@example.test', { exact: false }).first().waitFor();
    await page.screenshot({ path: '/tmp/ri-apps-managed-gmail.png' });
    await page.getByText('Sign-in needed', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Reconnect', exact: true }).waitFor();
    expect(await page.locator('[data-settings-open]').textContent()).toBe('false');

    // Back to the library: one Gmail card, never the source-namespaced id, and it opens the same page.
    await page.getByRole('button', { name: /^All connectors/ }).click();
    await card(page, 'Gmail').waitFor();
    expect(await card(page, 'Gmail').innerText()).toContain('Needs attention');
    expect(await page.getByText('cmpabcd_gmail', { exact: false }).count()).toBe(0);
    await card(page, 'Gmail').getByRole('button', { name: 'Manage' }).click();
    await page.getByText('work@example.test', { exact: false }).first().waitFor();
    expect(new URL(page.url()).searchParams.get('application')).toBe('gmail');
    expect(errors).toEqual([]);
  } finally { await page.close(); }
});

it('opens the existing builders and custom MCP controls, including on mobile', async () => {
  const page = await open();
  try {
    await card(page, 'Receipts').waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: '/tmp/ri-apps-library-mobile.png' });
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('menuitem', { name: /Add custom MCP/ }).click();
    await page.getByRole('textbox', { name: 'Server URL' }).waitFor();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('My server');
    await page.getByRole('textbox', { name: 'Server URL' }).fill('https://example.test/mcp');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button', { name: 'Apps', exact: true }).click();
    await card(page, 'Receipts').getByRole('button', { name: 'Manage' }).click();
    await page.getByRole('switch', { name: 'Turn off Receipts' }).waitFor();
    await page.getByRole('button', { name: 'Apps', exact: true }).click();
    await page.getByRole('button', { name: 'Build', exact: true }).click();
    await page.getByRole('menuitem', { name: /Create a skill/ }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { actions: string[][] }).actions)).toContainEqual(['skill', 'draft:new-skill']);
  } finally { await page.close(); }
});

it('keeps connections and skills usable when another catalog fails', async () => {
  const page = await open();
  try {
    await card(page, 'Google').waitFor();
    await card(page, 'Weekly review').waitFor();
    await page.route('**/api/trpc/integrations.statusGet*', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Catalog temporarily unavailable', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } }) }));
    await page.reload();
    await page.getByRole('alert').waitFor();
    await card(page, 'Weekly review').waitFor();
    await card(page, 'Receipts').waitFor();
  } finally { await page.close(); }
});

it('retains Settings Plugins tabs, service browsing, skill creation and custom MCP navigation', async () => {
  const page = await open('?settings');
  try {
    await page.getByRole('tab', { name: 'Connectors', exact: true }).waitFor();
    await page.getByRole('tab', { name: 'Skills', exact: true }).click();
    await page.getByText('Weekly review', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'New skill', exact: true }).waitFor();
    await page.getByRole('tab', { name: 'MCP servers', exact: true }).click();
    await page.getByRole('button', { name: /Receipts/ }).first().click();
    await page.getByRole('switch', { name: 'Turn off Receipts' }).waitFor();
    await page.getByRole('button', { name: 'All MCP servers', exact: true }).click();
    await page.getByRole('button', { name: 'Add MCP server', exact: true }).click();
    await page.getByRole('textbox', { name: 'Server URL' }).waitFor();
    expect(await page.locator('[data-settings-open]').textContent()).toBe('true');
  } finally { await page.close(); }
});
