/**
 * The Browser view as a person has it: the real component in one real browser,
 * showing another, through the real socket and with the delay of a real network.
 */
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { build } from 'esbuild';
import { chromium, type BrowserContextOptions, type Page } from 'playwright-core';
import { nodeHTTPRequestHandler } from '@trpc/server/adapters/node-http';
import { vi } from 'vitest';
import { z } from 'zod/v4';
import { APP_SHORT_ID } from '@/constants/app';
import type { Attachment } from '@/db/types';
import { writeAuthConfig } from '@/lib/auth/config-file';
import { SESSION_COOKIE_NAME } from '@/lib/auth/session';
import { listBrowserProfiles } from '@/lib/browser/config';
import { forgetSession, frontPage, getSession } from '@/lib/browser/runtime';
import { closeBrowser, isBrowserOpen } from '@/lib/browser/session';
import { browserViewRouter } from '@/lib/browser/viewer-router';
import type { AppDraftPart } from '@/lib/client/app-chat-intent';
import { setLocalApps } from '@/lib/local-apps/list';
import { router, viewerProcedure } from '@/lib/trpc/init';
import { createWebSocketContext } from '@/lib/trpc/ws-auth';
import { createWebSocketServer } from '@/lib/trpc/ws-server';
import { testTimeouts } from './browser-timeouts';
import { createTestHome, type TestHome } from './home';

const APP = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClientProvider} from '@tanstack/react-query';
  import {getQueryClient} from './src/lib/query/client';
  import {TipProvider} from './src/components/ui/tip';
  import {Toaster} from './src/components/ui/sonner';
  import {ArtifactPreviewProvider} from './src/components/chat-ui/artifacts/artifact-preview-provider';
  import {BrowserView} from './src/components/browser/browser-view';
  import {BrowserPeek} from './src/components/browser/browser-peek';
  import {BrowserSection} from './src/components/settings/sections/browser-section';
  import {ConfirmProvider} from './src/components/system/confirm-dialog';
  import {useLocalLinks} from './src/components/browser/use-local-links';
  import {AppWindow, FileText, Globe, SquareTerminal} from 'lucide-react';
  import {FloatingToolsBox, ToolsMini, ToolsRow} from './src/components/executions/workbench/tools-box';
  const params = new URLSearchParams(location.search);
  document.documentElement.classList.toggle('dark', params.has('dark'));
  const tools = [['Preview', AppWindow], ['Files', FileText], ['Browser', Globe], ['Terminal', SquareTerminal]];
  const nothing = () => {};
  const Chat = ({id}) => <div className="@container/chat relative h-full bg-background">
    <FloatingToolsBox list={tools.map(([label, Icon]) => <ToolsRow key={label} icon={<Icon size={15} />} label={label} onClick={nothing} />)} strip={tools.map(([label, Icon]) => <ToolsMini key={label} icon={<Icon size={16} />} label={label} onClick={nothing} />)}
      below={<BrowserPeek chat={id} onOpen={() => { window.opened = (window.opened ?? 0) + 1; }} />} />
  </div>;
  const View = () => <BrowserView profile={params.get('profile') ?? undefined} workspaceId={params.get('agent') ?? undefined} onAddToChat={params.has('beside') ? parts => { (window.added ??= []).push(parts); } : undefined} />;
  const Said = ({href}) => { useLocalLinks(params.has('away')); return <p data-runs-on={params.get('runs-on') ?? undefined} className="absolute bottom-2 left-2 z-50">It's running at <a href={href} target="_blank" rel="noopener">{href}</a></p>; };
  const root = createRoot(document.getElementById('root'));
  window.leave = () => root.unmount();
  root.render(<React.StrictMode><QueryClientProvider client={getQueryClient()}><TipProvider><ConfirmProvider><ArtifactPreviewProvider>
    <main style={{height:'100dvh'}}>{params.has('settings') ? <div className="mx-auto max-w-2xl p-6"><BrowserSection /></div> : params.has('chat') ? <Chat id={params.get('chat')} /> : <View />}{params.has('link') && <Said href={params.get('link')} />}</main><Toaster />
  </ArtifactPreviewProvider></ConfirmProvider></TipProvider></QueryClientProvider></React.StrictMode>);
`;

export interface BrowserViewPage {
  home: TestHome;
  /** Open the view, on a computer or on a phone. */
  open: (options?: { /** On another device than the Home, by its address. */ away?: boolean; profile?: string; agent?: string; dark?: boolean; beside?: boolean; /** The chat itself, with its tools floating over it. */ chat?: string; /** A link in something an agent said. */ link?: string; /** The other computer that agent's chat runs on. */ runsOn?: string; /** Its page in Settings instead. */ settings?: boolean; path?: string; before?: (page: Page) => Promise<void> } & BrowserContextOptions) => Promise<Page>;
  /** The page the view is showing, in the browser it's really in. */
  remote: (profile: string) => Promise<Page>;
  /** What was put in the chat it's beside. */
  added: (page: Page) => Promise<AppDraftPart[][]>;
  /** Files the view saved for it, as they arrived. */
  uploads: File[];
  /** What the view's own page complained about. */
  complaints: string[];
  /** Drop every connection, as a phone losing its signal does. */
  drop: () => void;
  /** Another network: how long everything takes to arrive, and how much the Home can send. */
  slow: (delayMs: number, mbps: number) => void;
  /** Close the ones it opened, after each test, or thirty tests end with thirty of them running. */
  closeBrowsers: () => Promise<void>;
  close: () => Promise<void>;
}

/** Everything through it arrives `ms` later, in order. What the Home sends also takes the time a line of `mbps` needs for it, one thing after another. */
function slowNetwork(port: number, ms: number, mbps: number) {
  const sockets = new Set<net.Socket>();
  let free = 0;
  const server = net.createServer(client => {
    const upstream = net.connect(port, '127.0.0.1');
    for (const [from, to] of [[client, upstream], [upstream, client]] as const) {
      sockets.add(from);
      from.setNoDelay(true);
      // One line, so nothing overtakes what was sent before it. Timers of different lengths can.
      const line: Array<{ chunk: Buffer | null; due: number }> = [];
      let timer: NodeJS.Timeout | null = null;
      const deliver = () => {
        timer = null;
        while (line[0]?.due <= performance.now()) { const { chunk } = line.shift()!; if (!chunk) to.destroy(); else if (!to.destroyed) to.write(chunk); }
        if (line.length) timer = setTimeout(deliver, Math.max(0, line[0].due - performance.now()));
      };
      const send = (chunk: Buffer | null) => {
        const now = performance.now();
        if (from === upstream) free = Math.max(free, now) + ((chunk?.length ?? 0) * 8) / (mbps * 1_000);
        line.push({ chunk, due: Math.max(line.at(-1)?.due ?? 0, (from === upstream ? free : now) + ms) });
        timer ??= setTimeout(deliver, line[0].due - now);
      };
      from.on('data', send);
      from.on('close', () => { sockets.delete(from); send(null); });
      from.on('error', () => {});
    }
  });
  return { server, drop: () => { for (const socket of sockets) socket.destroy(); }, slow: (delay: number, speed: number) => { ms = delay; mbps = speed; } };
}

export async function startBrowserViewPage(executablePath: string, { delayMs = 0, mbps = Infinity } = {}): Promise<BrowserViewPage> {
  const home = await createTestHome({ prefix: 'ri-browser-ui-' });
  // Import finds other browsers in the person's own folder. A test never gets to see whoever runs it.
  const person = vi.spyOn(os, 'homedir').mockReturnValue(home.root);
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  identity.ensureHomeIdentity();
  setLocalApps({ computer: 'Studio Mac', apps: [] });
  const token = (await import('@/lib/auth/bootstrap')).ensureLocalToken().plaintext;
  writeAuthConfig({ browserEnabled: true, browserHeadlessDefault: true, browserIdleCloseMs: 0, browserChromiumPath: executablePath });

  const [bundle, css] = await Promise.all([
    build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: APP }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env': '{"NODE_ENV":"development"}' }, loader: { '.css': 'empty' } }),
    (async () => {
      const require = createRequire(import.meta.url);
      const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
      const file = path.resolve('src/app/globals.css');
      return (await postcss([require('@tailwindcss/postcss')({ base: process.cwd() })]).process(fs.readFileSync(file, 'utf8'), { from: file })).css as string;
    })(),
  ]);

  // What the browser's page in Settings asks for beside them.
  const config = { enabled: true, headlessDefault: true, chromiumPath: null, defaultProfile: 'agent', detected: [{ flavor: 'chrome', label: 'Google Chrome', executablePath: '/Applications/Google Chrome.app' }] };
  const settings = { browser: router({ list: viewerProcedure.input(z.unknown()).query(() => ({ enabled: true, open: false, config, audit: [] })) }), workspaces: router({ list: viewerProcedure.input(z.unknown()).query(() => []) }) };
  const app = router({ ...settings, browserView: browserViewRouter, transport: router({ capabilities: viewerProcedure.query(() => ({ websocket: true })), ping: viewerProcedure.query(() => ({ now: Date.now() })) }) });
  const runtime = createWebSocketServer(app);
  const uploads: File[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, `http://${req.headers.host}`);
    // Slow socket startup asks whether the Home is still reachable. Answer
    // that probe like the real server, including during clipboard tests.
    if (url.pathname === '/api/health') {
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, app: APP_SHORT_ID, port: (server.address() as AddressInfo).port }));
    }
    if (url.pathname === '/api/attachments') {
      return void new Response(Readable.toWeb(req) as ReadableStream, { headers: { 'content-type': req.headers['content-type']! } }).formData().then(form => {
        const file = form.get('file') as File;
        uploads.push(file);
        const attachment: Attachment = { fileName: `${uploads.length}.${file.name.split('.').pop()}`, originalName: file.name, mimeType: file.type, size: file.size, uploadedAt: new Date().toISOString() };
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(attachment));
      });
    }
    if (url.pathname.startsWith('/api/trpc/')) {
      return void nodeHTTPRequestHandler({ req, res, path: url.pathname.replace('/api/trpc/', ''), router: app, createContext: () => createWebSocketContext(new Request(url, { headers: req.headers as Record<string, string> }), null) });
    }
    const [type, body] = url.pathname === '/bundle.js' ? ['text/javascript', bundle.outputFiles[0].text] : url.pathname === '/style.css' ? ['text/css', css]
      : ['text/html', '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Browser</title><link rel="icon" href="data:,"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>'];
    res.writeHead(url.pathname.startsWith('/api/') ? 404 : 200, { 'content-type': `${type}; charset=utf-8` }).end(body);
  });
  server.on('upgrade', (req, socket, head) => runtime.upgrade(req, socket, head));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const network = slowNetwork((server.address() as AddressInfo).port, delayMs, mbps);
  await new Promise<void>(resolve => network.server.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${(network.server.address() as AddressInfo).port}`;

  const browser = await chromium.launch({ headless: true, executablePath });
  const complaints: string[] = [];
  return {
    home, complaints, uploads, drop: network.drop, slow: network.slow,
    added: page => page.evaluate(() => (window as unknown as { added?: AppDraftPart[][] }).added ?? []),
    async open({ away, profile, agent, dark, beside, chat, link, runsOn, settings, before, ...context } = {}) {
      // Browsers take any name under localhost for this computer, and as safe as HTTPS.
      const at = away ? address.replace('127.0.0.1', 'away.localhost') : address;
      const page = testTimeouts(await (await browser.newContext({ viewport: { width: 960, height: 700 }, ...context })).newPage(), 12_000);
      await page.context().addCookies([{ name: SESSION_COOKIE_NAME, value: token, url: at }]);
      page.on('console', message => { if (message.type() === 'error') complaints.push(message.text()); });
      page.on('pageerror', error => complaints.push(String(error)));
      await before?.(page);
      await page.goto(`${at}/?${new URLSearchParams({ ...(profile && { profile }), ...(agent && { agent }), ...(dark && { dark: '1' }), ...(beside && { beside: '1' }), ...(chat && { chat }), ...(link && { link }), ...(runsOn && { 'runs-on': runsOn }), ...(away && { away: '1' }), ...(settings && { settings: '1' }) })}`);
      return page;
    },
    async remote(profile) { return frontPage(await getSession({ profile })); },
    async closeBrowsers() {
      // Every one it has, not only those a test asked for: the switcher opens others.
      await Promise.all(listBrowserProfiles().map(async ({ name }) => {
        if (!await isBrowserOpen(name).catch(() => false)) return;
        await closeBrowser(name).catch(() => {});
        forgetSession(name);
      }));
    },
    async close() {
      await browser.close();
      await runtime.close();
      network.drop();
      server.closeAllConnections();
      await Promise.all([new Promise(resolve => network.server.close(resolve)), new Promise(resolve => server.close(resolve))]);
      // Any that didn't answer above.
      for (const { name } of listBrowserProfiles()) { await closeBrowser(name).catch(() => {}); forgetSession(name); }
      identity.resetHomeIdentityCache();
      person.mockRestore();
      await home.cleanup();
    },
  };
}
