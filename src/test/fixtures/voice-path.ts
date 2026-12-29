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
import { prepareResource } from '@/lib/mcp-apps/resource';
import { voiceRouter } from '@/lib/voice/router';
import { browserFixture } from './browser-fixture';
import { createTestHome } from './home';

/** A tone, a minute long, so the microphone always has something to say. */
export function toneFile(file: string): string {
  const rate = 48_000;
  const sound = Buffer.alloc(44 + 60 * rate * 2);
  sound.write('RIFF', 0); sound.writeUInt32LE(sound.length - 8, 4); sound.write('WAVEfmt ', 8); sound.writeUInt32LE(16, 16); sound.writeUInt16LE(1, 20); sound.writeUInt16LE(1, 22);
  sound.writeUInt32LE(rate, 24); sound.writeUInt32LE(rate * 2, 28); sound.writeUInt16LE(2, 32); sound.writeUInt16LE(16, 34); sound.write('data', 36); sound.writeUInt32LE(sound.length - 44, 40);
  for (let i = 0; i < 60 * rate; i++) sound.writeInt16LE(Math.round(8_000 * Math.sin((2 * Math.PI * 300 * i) / rate)), 44 + i * 2);
  fs.writeFileSync(file, sound);
  return file;
}

/** One connected app with one open screen, as Ri's own procedures answer for it. */
function appRouters(app: { html: string; call(args: Record<string, unknown>): void }) {
  const uri = 'ui://field-notes/app';
  const resource = prepareResource({ contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: app.html }] }, uri, false);
  const any = (input: unknown) => input as Record<string, unknown>;
  return {
    connectedApps: router({
      open: viewerProcedure.input(any).mutation(() => ({ id: 'view-1', captureId: 'capture-1', chatId: null, serverId: 'field-notes', sourceRef: 'field-notes', title: 'Field Notes', resource,
        input: {}, result: { content: [] }, revision: 0, legacy: false, kind: 'global', deepLink: null, file: null, modelContext: null, tool: 'open_field_notes', app: 'Field Notes', icons: [] })),
      status: viewerProcedure.input(any).query(() => ({ revision: 0, expiresAt: Date.now() + 60_000 })),
      invoke: viewerProcedure.input(any).mutation(({ input }) => { app.call(input.args as Record<string, unknown>); return { kind: 'result', result: { content: [] } }; }),
    }),
    personalApps: router({ hubOffer: viewerProcedure.input(any).mutation(() => ({})) }),
  };
}

export interface VoiceHome {
  speech: ManagedSpeech;
  open: (options: { surface?: 'composer' | 'capture' | 'app'; model: SpeechModelId; autoSend?: boolean; width?: number; sound: string }) => Promise<{ page: Page; context: BrowserContext }>;
  /** Cuts every live connection. With `down`, nothing else gets through either. */
  cut: (down?: boolean) => void;
  restore: () => void;
  close: () => Promise<void>;
}

/**
 * `models`: which are downloaded, and the file each one is. `app`: the HTML of
 * a connected app's screen for `surface: 'app'`, and what its tool calls get.
 */
export async function voiceHome(options: { engineFile?: string; stepTimeoutMs?: number; models: Partial<Record<SpeechModelId, string>>; app?: { html: string; call(args: Record<string, unknown>): void } }): Promise<VoiceHome> {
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
    ...(options.app ? appRouters(options.app) : {}),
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
