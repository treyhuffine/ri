/**
 * Voice from the microphone to the message box, assembled: Chromium's own
 * microphone (playing a sound file), the shipped capture worklet, the real
 * live transport over a real WebSocket, the Home's voice service, and the real
 * helper process. The engine in the helper is the stand-in from
 * `speech-engine.ts`, or the real one with real models when they're given.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo, Socket } from 'node:net';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { nodeHTTPRequestHandler } from '@trpc/server/adapters/node-http';
import { SESSION_COOKIE_NAME } from '@/lib/auth/session';
import { processState } from '@/lib/process-state';
import { ManagedSpeech, speechModelPaths, speechPaths } from '@/lib/stt/managed/manager';
import { SPEECH_MODELS, type SpeechModelId } from '@/lib/stt/managed/model';
import { router, viewerProcedure } from '@/lib/trpc/init';
import { createWebSocketContext } from '@/lib/trpc/ws-auth';
import { createWebSocketServer } from '@/lib/trpc/ws-server';
import { getProviderStatus } from '@/lib/stt/transcribe';
import { voiceRouter } from '@/lib/voice/router';
import { browserFixture } from './browser-fixture';
import { createTestHome } from './home';

export interface VoiceHome {
  speech: ManagedSpeech;
  open: (options: { surface?: 'composer' | 'capture'; model: SpeechModelId; autoSend?: boolean; width?: number; sound: string }) => Promise<{ page: Page; context: BrowserContext }>;
  /** Cuts every live connection. With `down`, nothing else gets through either. */
  cut: (down?: boolean) => void;
  restore: () => void;
  close: () => Promise<void>;
}

/** `models`: which are downloaded, and the file each one is. */
export async function voiceHome(options: { engineFile?: string; stepTimeoutMs?: number; models: Partial<Record<SpeechModelId, string>> }): Promise<VoiceHome> {
  const home = await createTestHome({ prefix: 'ri-voice-path-' });
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  identity.ensureHomeIdentity();
  const token = (await import('@/lib/auth/bootstrap')).ensureLocalToken().plaintext;
  for (const [id, file] of Object.entries(options.models)) {
    const paths = speechModelPaths(SPEECH_MODELS[id as SpeechModelId]);
    fs.mkdirSync(paths.folder, { recursive: true });
    fs.symlinkSync(file, paths.file);
    fs.writeFileSync(paths.verified, JSON.stringify({ mtimeMs: fs.statSync(file).mtimeMs }));
  }
  fs.writeFileSync(speechPaths().settings, JSON.stringify({ enabled: true, cloudFallback: false, spellings: [] }));
  const speech = processState('managed-speech', () => new ManagedSpeech(options.engineFile
    ? { platform: { supported: true, package: 'any' }, hasEngine: () => true, recognizer: { engineFile: options.engineFile, stepTimeoutMs: options.stepTimeoutMs } } : {}));

  const api = router({
    transport: router({ capabilities: viewerProcedure.query(() => ({ websocket: true })), ping: viewerProcedure.query(() => ({ now: Date.now() })) }),
    transcribe: router({ status: viewerProcedure.input((input) => input).query(async () => ({ providers: await getProviderStatus() })) }),
    voice: voiceRouter,
  });
  const sockets = createWebSocketServer(api);
  const { POST } = await import('@/app/api/transcribe/route');
  const page = await browserFixture(`import './src/test/fixtures/voice-path-page';`, [], { css: true });
  await page.browser.close();
  const [bundle, css, html] = await Promise.all(['/bundle.js', '/style.css', '/'].map(async (file) => (await fetch(page.url + file)).text()));
  await page.close();

  let down = false;
  const open = new Set<Socket>();
  const live = new Set<Socket>();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, `http://${req.headers.host}`);
    const send = (type: string, body: string | Buffer) => { res.setHeader('content-type', type); res.end(body); };
    if (url.pathname === '/bundle.js') return send('text/javascript; charset=utf-8', bundle);
    if (url.pathname === '/style.css') return send('text/css; charset=utf-8', css);
    if (url.pathname === '/voice/capture-worklet.js') return send('text/javascript; charset=utf-8', fs.readFileSync(path.join(process.cwd(), 'public', url.pathname)));
    if (!url.pathname.startsWith('/api/')) return send('text/html; charset=utf-8', html);
    if (down) { req.socket.destroy(); return; }
    if (url.pathname === '/api/transcribe') {
      const parts: Buffer[] = [];
      req.on('data', (part) => parts.push(part)).on('end', () => void (async () => {
        const answer = await POST(new Request(url, { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: Buffer.concat(parts) }) as never);
        res.writeHead(answer.status, { 'content-type': 'application/json' }).end(await answer.text());
      })());
      return;
    }
    void nodeHTTPRequestHandler({ req, res, path: url.pathname.replace('/api/trpc/', ''), router: api, createContext: () => createWebSocketContext(new Request(url, { headers: req.headers as Record<string, string> }), null) });
  });
  server.on('connection', (socket) => { open.add(socket); socket.once('close', () => { open.delete(socket); live.delete(socket); }); });
  server.on('upgrade', (req, socket, head) => {
    if (down) { socket.destroy(); return; }
    live.add(socket as Socket);
    sockets.upgrade(req, socket, head);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // One browser per sound: Chromium takes the microphone's sound as a launch flag.
  const browsers = new Map<string, Promise<Browser>>();

  return {
    speech,
    async open({ surface = 'composer', model, autoSend = true, width = 1000, sound }) {
      let browser = browsers.get(sound);
      if (!browser) browsers.set(sound, browser = chromium.launch({
        headless: true, executablePath: process.env.RI_REVIEW_CHROMIUM,
        args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${sound}%noloop`],
      }));
      const phone = width < 600;
      const context = await (await browser).newContext({ viewport: { width, height: 800 }, hasTouch: phone, isMobile: phone });
      await context.addCookies([{ name: SESSION_COOKIE_NAME, value: token, url }]);
      const page = await context.newPage();
      await page.goto(`${url}/?${new URLSearchParams({ surface, model, autoSend: autoSend ? '1' : '0' })}`);
      return { page, context };
    },
    cut(all = false) { down = all; for (const socket of live) socket.destroy(); },
    restore() { down = false; },
    async close() {
      await Promise.all([...browsers.values()].map(async (browser) => (await browser).close()));
      await speech.dispose();
      await sockets.close();
      for (const socket of open) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      identity.resetHomeIdentityCache();
      await home.cleanup();
    },
  };
}
