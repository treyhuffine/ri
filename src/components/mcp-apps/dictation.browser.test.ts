/**
 * Speaking to an app, end to end (fixture: src/test/fixtures/voice-path.ts): a real sandboxed view asks
 * Ri to listen, the browser's own microphone goes to the real Home side of voice, and the view gets the words.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Page } from 'playwright-core';
import { fakeEngine, type FakeEngine } from '@/test/fixtures/speech-engine';
import { toneFile, voiceHome, type VoiceHome } from '@/test/fixtures/voice-path';

const LIVE = 'local/parakeet-unified-en-0.6b';
vi.mock('@/lib/stt/managed/model', async (original) => {
  const real = await original<typeof import('@/lib/stt/managed/model')>();
  return { ...real, SPEECH_MODELS: Object.fromEntries(Object.entries(real.SPEECH_MODELS).map(([id, model]) => [id, { ...model, file: { ...model.file, size: 5 } }])) };
});

/** The view reports what it was told and what each request answered. It asks once by itself, with nobody tapping. */
const guest = `<html><body style="margin:0"><textarea id="note" style="width:100%;height:200px"></textarea><button id="talk">Talk</button><button id="twice">Talk twice</button><button id="stop">Stop asking</button><script>
let id=0;const pending=new Map();const rpc=(method,params)=>new Promise((resolve,reject)=>{const request=++id;pending.set(request,{resolve,reject});parent.postMessage({jsonrpc:'2.0',id:request,method,params},'*')});
const notify=(method,params)=>parent.postMessage({jsonrpc:'2.0',method,params},'*');
const report=(event,data)=>rpc('tools/call',{name:'probe',arguments:{event,...data}});
addEventListener('message',event=>{if(event.source!==parent)return;const m=event.data;if(m.method==='ui/notifications/host-context-changed'&&m.params.safeAreaInsets)void report('insets',m.params.safeAreaInsets);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}});
const dictate=async event=>{const answer=await rpc('ri/dictate',{}).then(result=>({result}),error=>({error:error.message}));if(answer.result?.text)document.getElementById('note').value+=answer.result.text;await report(event,answer)};
document.getElementById('talk').onclick=()=>dictate('talk');
document.getElementById('twice').onclick=()=>{dictate('first');dictate('second')};
document.getElementById('stop').onclick=()=>{void dictate('stopped');const request=id;setTimeout(()=>notify('notifications/cancelled',{requestId:request}),800)};
rpc('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'Field Notes',version:'1.0.0'},appCapabilities:{}}).then(async r=>{
  notify('ui/notifications/initialized',{});
  let microphone='refused';try{await navigator.mediaDevices.getUserMedia({audio:true});microphone='given'}catch{}
  await report('init',{dictation:r.hostCapabilities.experimental?.['ri/dictation']??null,microphone});
  await dictate('alone');
});
</script></body></html>`;

let root: string, engine: FakeEngine, home: VoiceHome, sound: string;
const probes: Record<string, unknown>[] = [];
const probe = (event: string) => probes.find((entry) => entry.event === event);
beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-dictation-files-'));
  engine = fakeEngine(path.join(root, 'engine'));
  engine.behave({ count: true });
  const model = path.join(root, 'model'); fs.writeFileSync(model, 'model');
  sound = toneFile(path.join(root, 'tone.wav'));
  home = await voiceHome({ engineFile: engine.file, stepTimeoutMs: 4_000, models: { [LIVE]: model }, app: { html: guest, call: (args) => { probes.push(args); } } });
}, 120_000);
afterAll(async () => { await home?.close(); fs.rmSync(root, { recursive: true, force: true }); });

const slow = { timeout: 15_000 };
const card = (page: Page) => page.getByRole('region', { name: 'Talk to Field Notes' });
const button = (page: Page, name: string) => card(page).getByRole('button', { name, exact: true });
const view = (page: Page) => page.frameLocator('iframe').frameLocator('iframe');

it('listens for an app in Ri’s own panel, gives it the words on Done, and never the microphone', async () => {
  for (const width of [1000, 390]) {
    probes.length = 0;
    const { page, context } = await home.open({ surface: 'app', model: LIVE, width, sound });
    try {
      // Nobody tapped, so Ri asks first and hears nothing until the person says so.
      await button(page, 'Start talking').waitFor(slow);
      expect(probe('init')).toEqual({ event: 'init', dictation: {}, microphone: 'refused' });
      expect(await card(page).textContent()).toContain('Field Notes wants to listen to what you say.');
      expect(await card(page).locator('[data-voice-words]').count()).toBe(0);
      await button(page, 'Close').click();
      await expect.poll(() => probe('alone'), slow).toEqual({ event: 'alone', result: { text: null } });

      // A tap in the app: Ri listens at once, shows the words, and hands them over on Done.
      await view(page).locator('#talk').click();
      await expect.poll(async () => await card(page).locator('[data-voice-words]').count() ? card(page).locator('[data-voice-words]').innerText() : '', slow).toMatch(/^one two/);
      expect(probe('talk')).toBeUndefined();
      const box = (await card(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      await button(page, 'Done').click();
      await expect.poll(() => probe('talk'), slow).toEqual({ event: 'talk', result: { text: expect.stringMatching(/^one two/) } });
      expect(await view(page).locator('#note').inputValue()).toMatch(/^one two/);
      expect(await card(page).count()).toBe(0);

      // Canceled: the app is told, and gets nothing that was said.
      probes.length = 0;
      await view(page).locator('#talk').click();
      await button(page, 'Done').waitFor(slow);
      await button(page, 'Cancel').click();
      await expect.poll(() => probe('talk'), slow).toEqual({ event: 'talk', result: { text: null } });

      // One at a time, and an app that gives up turns the microphone off.
      await view(page).locator('#twice').click();
      await expect.poll(() => probe('second'), slow).toEqual({ event: 'second', error: 'Finish what is being said first' });
      await button(page, 'Cancel').click();
      await expect.poll(() => probe('first'), slow).toEqual({ event: 'first', result: { text: null } });
      await view(page).locator('#stop').click();
      await button(page, 'Done').waitFor(slow);
      await expect.poll(() => card(page).count(), slow).toBe(0);

      // A phone's keyboard opens over the bottom of the page. The app is told how much of it is hidden, and Ri's
      // panel stays above the keyboard. Closed again, both go back.
      const keyboard = (height: number) => page.evaluate((height) => {
        Object.defineProperty(window.visualViewport!, 'height', { configurable: true, value: innerHeight - height });
        window.visualViewport!.dispatchEvent(new Event('resize'));
        return innerHeight - height;
      }, height);
      const frame = (await page.locator('iframe').first().boundingBox())!;
      const visible = await keyboard(330);
      await expect.poll(() => probe('insets'), slow).toEqual({ event: 'insets', top: 0, right: 0, left: 0, bottom: Math.round(frame.y + frame.height - visible) });
      await view(page).locator('#talk').click();
      await button(page, 'Cancel').waitFor(slow);
      const lifted = (await card(page).boundingBox())!;
      expect(lifted.y + lifted.height).toBeLessThanOrEqual(visible);
      await button(page, 'Cancel').click();
      probes.length = 0;
      await keyboard(0);
      await expect.poll(() => probe('insets'), slow).toEqual({ event: 'insets', top: 0, right: 0, left: 0, bottom: 0 });
    } finally { await context.close(); }
  }
}, 90_000);
