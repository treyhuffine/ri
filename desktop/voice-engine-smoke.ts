/**
 * Local speech in a packaged runtime, on this platform: the release's own Node
 * runs the release's own audio decoder and speech engine with both real
 * models, live and from a file, and the numbers it prints are this platform's
 * (docs/voice.md).
 *
 *   pnpm exec tsx desktop/voice-engine-smoke.ts <runtime package folder> [report.json]
 *   pnpm exec tsx desktop/voice-engine-smoke.ts --checkout [report.json]
 *
 * RI_SPEECH_MODEL_FIXTURE names a folder for the models (1.5 GB).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BYTES_PER_SECOND, audioDecoderFile, decodeAudio } from '../src/lib/stt/managed/decoder';
import { helperEnvironment, speechEngineFile, speechPlatform } from '../src/lib/stt/managed/engine';
import { SPEECH_MODELS, type SpeechModelId } from '../src/lib/stt/managed/model';
import { Recognizer } from '../src/lib/stt/managed/recognizer';
import { SPOKEN, speechModelFixture, wordErrorRate } from './voice-models';

const ENGLISH = 'local/parakeet-unified-en-0.6b' satisfies SpeechModelId;
const LANGUAGES = 'local/parakeet-tdt-0.6b-v3' satisfies SpeechModelId;
/** Both models read this clip with two or three words different from its script. */
const WORST = 0.08;

function memoryMb(pid: number): number | null {
  try {
    if (process.platform === 'win32') {
      const line = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
      return Math.round(Number(line.split('","').at(-1)!.replace(/\D/g, '')) / 1024);
    }
    return Math.round(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' })) / 1024);
  } catch { return null; }
}
const running = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** What packaging left beside the engine, and that this platform can load it from there. */
function checkEngine(server: string, node: string, packaged: boolean) {
  const platform = speechPlatform();
  assert(platform.supported && platform.package, platform.unavailable);
  const engineFile = speechEngineFile();
  assert(engineFile && engineFile.startsWith(fs.realpathSync(server)), `The speech engine isn't in the package: ${engineFile}`);
  const builds = path.join(path.dirname(engineFile), '../../@transcribe-cpp');
  assert.deepEqual(fs.readdirSync(builds).map((name) => `@transcribe-cpp/${name}`), [platform.package], 'Exactly this platform’s engine build ships');
  const folder = fs.realpathSync(path.join(builds, path.basename(platform.package)));
  assert(fs.existsSync(path.join(folder, 'licenses')), 'The engine ships its licenses');
  if (packaged) assert(!fs.readdirSync(folder).some((name) => name.includes('vulkan')), 'The unused graphics-card build stays out of a release');
  const loaded = JSON.parse(execFileSync(node, ['-e', `
    import(${JSON.stringify(pathToFileURL(engineFile).href)}).then(async (engine) => {
      const backends = await engine.getAvailableBackendsAsync();
      process.stdout.write(JSON.stringify({ version: engine.version().version, library: engine.libraryPath(), backends: backends.map((one) => one.name), shared: process.report.getReport().sharedObjects }));
    });`], { encoding: 'utf8', env: { ...helperEnvironment(), TRANSCRIBE_BACKENDS: process.platform === 'darwin' && process.arch === 'arm64' ? 'metal,cpu' : 'cpu' } as unknown as NodeJS.ProcessEnv, timeout: 60_000 })) as { version: string; library: string; backends: string[]; shared: string[] };
  assert(fs.realpathSync(loaded.library).startsWith(folder), `Loaded the engine from somewhere else: ${loaded.library}`);
  // A new Windows PC has no Visual C++ runtime of its own, so ours is the one that must be used.
  if (process.platform === 'win32' && packaged) {
    for (const name of ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']) {
      const from = loaded.shared.filter((file) => path.basename(file).toLowerCase() === name);
      assert(from.some((file) => path.dirname(file).toLowerCase() === folder.toLowerCase()), `${name} was not loaded from beside the engine: ${from.join(', ') || 'not loaded'}`);
    }
  }
  return { version: loaded.version, build: platform.package, backends: loaded.backends };
}

async function main() {
  const [target, reportFile] = process.argv.slice(2);
  assert(target, 'Name the runtime package folder (release/ri-runtime-<version>-<platform>-<arch>), or --checkout');
  const packaged = target !== '--checkout';
  const server = packaged ? path.resolve(target, 'server') : path.resolve(__dirname, '..');
  const node = packaged ? path.resolve(target, process.platform === 'win32' ? 'node/node.exe' : 'node/bin/node') : process.execPath;
  assert(fs.existsSync(node), `No packaged Node at ${node}`);
  // The engine and the decoder are found in the installation this names.
  process.env.RI_RUNTIME_REPO = server;
  const report: Record<string, unknown> = {
    platform: `${process.platform}/${process.arch}`, packaged, processor: os.cpus()[0]?.model, cores: os.availableParallelism(), memoryGb: Math.round(os.totalmem() / 1024 ** 3),
    engine: checkEngine(server, node, packaged),
  };

  assert(audioDecoderFile().startsWith(server) && fs.existsSync(path.join(path.dirname(audioDecoderFile()), 'COPYING.LGPLv2.1')), 'The audio decoder ships with its license');
  let started = performance.now();
  const speech = await decodeAudio(fs.readFileSync(path.resolve(__dirname, '../src/test/fixtures/audio/speech.ogg')), { node });
  const seconds = speech.length / BYTES_PER_SECOND;
  assert(Math.abs(seconds - 27.5) < 0.2, `Decoded ${seconds} seconds`);
  report.decodeMs = Math.round(performance.now() - started);

  const files = { [ENGLISH]: await speechModelFixture(ENGLISH), [LANGUAGES]: await speechModelFixture(LANGUAGES) } as Record<SpeechModelId, string>;
  const problems: string[] = [];
  const recognizer = new Recognizer({
    node, stepTimeoutMs: 20_000, modelFile: async (id) => files[id], streams: (id) => SPEECH_MODELS[id].live, skips: (id) => !!SPEECH_MODELS[id].skips,
    onHealth: (_model, error) => { if (error) problems.push(error); },
  });
  const helper = () => (recognizer as unknown as { engine?: { child?: { pid?: number } } }).engine?.child?.pid;
  /** Speaks at the speed people do, a tenth of a second at a time, as the browser sends it. */
  const dictate = async (middle?: () => void) => {
    const texts: { at: number; text: string }[] = [];
    let live: boolean | undefined;
    const begun = performance.now();
    const dictation = recognizer.listen(ENGLISH, { vocabulary: [], spell: (text) => text }, {
      onText: (text) => texts.push({ at: performance.now() - begun, text }), onLive: (now) => { live = now; },
    });
    const piece = BYTES_PER_SECOND / 10;
    for (let at = 0; at < speech.length; at += piece) {
      dictation.push(speech.subarray(at, at + piece));
      if (middle && at >= speech.length / 2) { middle(); middle = undefined; }
      const wait = begun + (at / BYTES_PER_SECOND) * 1000 + 100 - performance.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    const stillLive = live;
    const spoken = texts.at(-1);
    const stopped = performance.now();
    const text = await dictation.finish();
    return { text, texts, live: stillLive, spoken, finishMs: Math.round(performance.now() - stopped) };
  };
  try {
    const first = await dictate();
    const errors = wordErrorRate(SPOKEN, first.text);
    assert(errors <= WORST, `${(errors * 100).toFixed(1)}% of the words were wrong: ${first.text}`);
    for (const [index, now] of first.texts.entries()) if (index) assert(now.text.startsWith(first.texts[index - 1].text), 'Live text only ever grows');
    assert(first.spoken, 'No words came while it was still listening');
    report.live = { keptUp: first.live, firstWordsMs: Math.round(first.texts[0]?.at ?? -1), wordsBeforeStop: first.spoken?.text.split(' ').length ?? 0, finishMs: first.finishMs, wordErrors: +(errors * 100).toFixed(1), memoryMb: memoryMb(helper()!) };

    // Crash it for real, halfway through a recording. Nothing said is lost.
    const doomed = helper()!;
    const crashed = await dictate(() => process.kill(doomed, 'SIGKILL'));
    assert(wordErrorRate(SPOKEN, crashed.text) <= WORST, `After a crash: ${crashed.text}`);
    assert.notEqual(helper(), doomed);
    report.crash = { recovered: true, finishMs: crashed.finishMs };

    // Freeze it, as a stuck driver would. It's given up on once a step is overdue, and nothing said is lost.
    if (process.platform !== 'win32') {
      const frozen = helper()!;
      const stuck = await dictate(() => process.kill(frozen, 'SIGSTOP'));
      assert(wordErrorRate(SPOKEN, stuck.text) <= WORST, `After it froze: ${stuck.text}`);
      assert(!running(frozen), 'The frozen helper was left behind');
      report.hang = { recovered: true, finishMs: stuck.finishMs };
    }

    const read = async (id: SpeechModelId) => {
      const cold = performance.now();
      await recognizer.transcribe(id, speech.subarray(0, BYTES_PER_SECOND));
      const loadMs = Math.round(performance.now() - cold);
      started = performance.now();
      const text = await recognizer.transcribe(id, speech);
      const ms = performance.now() - started;
      const wrong = wordErrorRate(SPOKEN, text);
      assert(wrong <= WORST, `${SPEECH_MODELS[id].label}: ${(wrong * 100).toFixed(1)}% of the words were wrong: ${text}`);
      return { firstMs: loadMs, ms: Math.round(ms), timesRealTime: +(seconds * 1000 / ms).toFixed(1), wordErrors: +(wrong * 100).toFixed(1), memoryMb: memoryMb(helper()!) };
    };
    report.multilingual = await read(LANGUAGES);
    report.english = await read(ENGLISH);
    const cancel = new AbortController();
    const long = recognizer.transcribe(ENGLISH, Buffer.concat(Array.from({ length: 10 }, () => speech)), { signal: cancel.signal });
    setTimeout(() => cancel.abort(new Error('cancelled')), 300);
    started = performance.now();
    await assert.rejects(long, /cancelled/);
    report.cancelMs = Math.round(performance.now() - started - 300);
    assert.deepEqual(problems, []);
  } finally {
    const last = helper();
    recognizer.stop();
    for (let tries = 0; last && running(last) && tries < 50; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert(!last || !running(last), 'Stopping left a speech helper running');
  }
  console.info(JSON.stringify(report, null, 2));
  if (reportFile) { fs.mkdirSync(path.dirname(path.resolve(reportFile)), { recursive: true }); fs.writeFileSync(reportFile, JSON.stringify(report, null, 2)); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
