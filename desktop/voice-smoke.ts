/** Speaking into the packaged app: Chromium's own microphone (playing a
 * recording instead of a real one), the capture worklet, the Home's WebSocket,
 * the packaged speech engine with both real models, and Quick Capture and chat.
 * A disposable Home, with the models put in place instead of downloaded.
 *
 *   RI_DESKTOP_PACKAGE=... RI_SPEECH_MODEL_FIXTURE=... pnpm exec tsx desktop/voice-smoke.ts */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { acceptance, api, bounded, eventually, nativeNavigate, type AcceptanceFixture } from './acceptance-fixture';
import { desktopPackageLayout } from './package-layout';
import { SPOKEN, speechModelFixture, wordErrorRate } from './voice-models';
import { serviceStatus, stopService } from '../src/lib/service/client';
import { BYTES_PER_SECOND, decodeAudio } from '../src/lib/stt/managed/decoder';
import { SPEECH_MODELS, SPEECH_MODEL_IDS, type SpeechModelId } from '../src/lib/stt/managed/model';
import type { ManagedSpeechStatus } from '../src/lib/stt/managed/manager';
import { wav } from '../src/lib/voice/recording';

const ENGLISH = 'local/parakeet-unified-en-0.6b' satisfies SpeechModelId;
const LANGUAGES = 'local/parakeet-tdt-0.6b-v3' satisfies SpeechModelId;

/** This Home's speech helpers: children of its service running the engine's code. */
function helpers(root: number): number[] {
  if (process.platform === 'win32') return [];
  const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 ** 2 }).split('\n')
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter((row) => row !== null);
  const parent = new Map(rows.map((row) => [Number(row[1]), Number(row[2])]));
  const inside = (pid: number) => { for (let at: number | undefined = pid; at; at = parent.get(at)) if (at === root) return true; return false; };
  return rows.filter((row) => row[3].includes('RI_SPEECH_ENGINE')).map((row) => Number(row[1])).filter(inside);
}
const speech = (page: Page) => api<ManagedSpeechStatus>(page, '/api/service/speech');

async function openCapture(fixture: AcceptanceFixture) {
  await bounded(fixture.app!.evaluate(({ Menu, BrowserWindow }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById('ri-quick-capture');
    if (!item?.enabled) throw new Error('Native Quick Capture command is unavailable');
    item.click(item, BrowserWindow.getAllWindows()[0], {} as never);
  }), 'open native capture');
  const capture = fixture.page!.getByRole('dialog', { name: 'Quick Capture', exact: true });
  await capture.locator('textarea').waitFor();
  return capture;
}

void acceptance('voice-smoke', async (fixture) => {
  // The models, as an installation leaves them.
  for (const id of SPEECH_MODEL_IDS) {
    const model = SPEECH_MODELS[id];
    const folder = path.join(fixture.root, '.work/speech', model.revision);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    fs.copyFileSync(await speechModelFixture(id), path.join(folder, model.file.name), fs.constants.COPYFILE_FICLONE);
    fs.writeFileSync(path.join(folder, 'verified.json'), JSON.stringify({ revision: model.revision, sha256: model.file.sha256 }));
  }
  fs.mkdirSync(path.join(fixture.root, '.config'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(fixture.root, '.config/managed-speech.json'), JSON.stringify({ enabled: true, cloudFallback: false }), { mode: 0o600 });

  // What the microphone hears: two seconds of quiet, the recording, then quiet.
  const { resources } = desktopPackageLayout(process.env.RI_DESKTOP_PACKAGE!);
  const node = path.join(resources, process.platform === 'win32' ? 'node/node.exe' : 'node/bin/node');
  const ogg = path.resolve(__dirname, '../src/test/fixtures/audio/speech.ogg');
  const spoken = await decodeAudio(fs.readFileSync(ogg), { node, file: path.join(resources, 'server/assets/audio-decoder/ri-audio.wasm') });
  const quiet = Buffer.alloc(2 * BYTES_PER_SECOND);
  const sound = Buffer.concat([quiet, spoken, quiet]);
  const microphone = path.join(fixture.base, 'microphone.wav');
  fs.writeFileSync(microphone, Buffer.from(await wav([new Int16Array(new Uint8Array(sound).buffer)], sound.length / 2).arrayBuffer()));

  // No --use-fake-ui-for-media-stream: the app's own rule decides who may use the microphone.
  // Chromium's audio process reads the file, which its sandbox forbids. Pages keep theirs.
  const page = await fixture.launch(['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${microphone}%noloop`, '--disable-features=AudioServiceSandbox']);
  const service = await serviceStatus();
  assert(service?.phase === 'running');
  assert.equal(await page.evaluate(() => window.isSecureContext), true);
  await api(page, '/api/stream/autonomy', 'PUT', { mode: 'manual_only' });
  await api(page, '/api/user-state', 'PATCH', { voiceModel: ENGLISH, voiceAutoSend: false });
  const ready = await speech(page);
  assert.deepEqual(ready.models.map((model) => model.installed), [true, true]);
  assert.equal(ready.helperAvailable, true);
  assert.equal(helpers(service.pid).length, 0, 'The model waits until it is needed');

  await nativeNavigate(page, `${fixture.origin}/?settings=voice`, fixture.report);
  const settings = page.locator('section[aria-label="Speech on this computer"]');
  await settings.getByText('In use', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(fixture.base, 'voice-settings.png') });
  fixture.check('Voice settings show both models downloaded and the English one in use');

  await nativeNavigate(page, `${fixture.origin}/`, fixture.report);
  let capture = await openCapture(fixture);
  const text = capture.locator('textarea');
  await text.fill('Typed first.');
  await capture.getByRole('button', { name: 'Voice capture', exact: true }).click();
  const spokenBy = Date.now() + (sound.length / BYTES_PER_SECOND) * 1000 + 10_000;
  /** Whether the words so far reach this. A computer that can't keep up says so instead, and has them all at the end. */
  const live = async (reached: string) => (await page.waitForFunction((phrase) => (
    document.querySelector<HTMLTextAreaElement>('[role=dialog] textarea')?.value.includes(phrase) ? 'yes' : document.querySelector('[role=dialog]')?.textContent?.includes('come when you stop') ? 'no' : null
  ), reached, { timeout: 90_000 }).then((found) => found.jsonValue())) === 'yes';
  await live('circumnavigation');
  // Even the slowest computers show some before they fall behind.
  const early = await text.inputValue();
  assert(/^Typed first\. \S/.test(early), `No words appeared while speaking: ${early}`);
  // The words go on coming while they type, and theirs stays whole among them.
  await text.focus();
  await page.keyboard.type(' [Typed while speaking.]', { delay: 40 });
  await page.screenshot({ path: path.join(fixture.base, 'voice-live.png') });
  // Reaching the last clause is progress, not an exact-word accuracy test.
  // The CPU engine on Intel has heard the final word as "wars". Score the
  // complete transcript against the same word-error budget on every target.
  const keptUp = await live('northern');
  // Let the complete microphone recording play even when its last clause
  // appears in a partial result. Final recognition can correct those words.
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, spokenBy - Date.now())));
  const stopped = Date.now();
  await capture.getByRole('button', { name: 'Stop', exact: true }).last().click();
  await capture.locator('[data-voice-panel]').waitFor({ state: 'detached', timeout: 180_000 });
  const finishMs = Date.now() - stopped;
  const draft = await text.inputValue();
  assert(draft.startsWith('Typed first. '), draft);
  assert.equal(draft.split(' [Typed while speaking.]').length, 2, draft);
  const heard = draft.slice('Typed first. '.length).replace(' [Typed while speaking.]', '');
  const errors = wordErrorRate(SPOKEN, heard);
  assert(errors <= 0.08, `${(errors * 100).toFixed(1)}% of the words were wrong: ${heard}`);
  const [helper, ...others] = helpers(service.pid);
  if (process.platform !== 'win32') { assert(helper, 'The service runs the speech helper'); assert.equal(others.length, 0, 'One helper, one model'); }
  await page.screenshot({ path: path.join(fixture.base, 'voice-final.png') });
  fixture.check('Words go into the draft while speaking, around what was typed before and during it', { keptUp, wordErrors: +(errors * 100).toFixed(1), finishMs });

  // Cancel while speaking leaves nothing behind.
  await capture.getByRole('button', { name: 'Voice capture', exact: true }).click();
  await capture.getByRole('button', { name: 'Cancel', exact: true }).waitFor();
  await capture.getByRole('button', { name: 'Cancel', exact: true }).click();
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  assert.equal(await text.inputValue(), draft, 'A cancelled recording changed the draft');
  fixture.check('A cancelled recording never reaches the draft');

  // The other model, from a compressed file through the packaged decoder.
  const file = await bounded(page.evaluate(async ({ bytes, model }) => {
    const form = new FormData();
    form.set('file', new Blob([Uint8Array.from(atob(bytes), (one) => one.charCodeAt(0))], { type: 'audio/ogg' }), 'speech.ogg');
    form.set('voiceModel', model);
    const started = performance.now();
    const response = await fetch('/api/transcribe', { method: 'POST', body: form, signal: AbortSignal.timeout(180_000) });
    if (!response.ok) throw new Error(await response.text());
    return { ...await response.json() as { provider: string; text: string }, ms: Math.round(performance.now() - started) };
  }, { bytes: fs.readFileSync(ogg).toString('base64'), model: LANGUAGES }), 'transcribe a file', 200_000);
  assert.equal(file.provider, 'local');
  assert(wordErrorRate(SPOKEN, file.text) <= 0.08, file.text);
  if (process.platform !== 'win32') assert.equal(helpers(service.pid).length, 1, 'Changing models leaves one helper');
  fixture.check('The multilingual model transcribes an Ogg file, in the place of the English one', { ms: file.ms });

  // The helper belongs to the service: closing the window keeps it, stopping the service ends it.
  capture = fixture.page!.getByRole('dialog', { name: 'Quick Capture', exact: true });
  await capture.locator('textarea').fill('');
  const before = helpers(service.pid);
  await fixture.quit();
  assert.equal((await serviceStatus())?.runId, service.runId, 'Closing the app replaced or stopped the service');
  assert.deepEqual(helpers(service.pid), before);
  await stopService();
  await eventually(async () => before.every((pid) => { try { process.kill(pid, 0); return false; } catch { return true; } }), 'the speech helper to end with the service');
  fixture.check('Closing the app keeps the speech helper, and stopping the service ends it');
});
