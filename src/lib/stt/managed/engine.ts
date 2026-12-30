/**
 * The speech engine, in a process of its own.
 *
 * transcribe.cpp is native code holding a 700 MB model. In a child process a
 * crash or a hang in it never reaches the server, and killing the child gives
 * back all of its memory. The child's code is the string below, run with
 * `node -e` (as local search does, src/lib/embeddings/local/engine.ts), so no
 * extra file has to ship or be found at runtime.
 *
 * It does one thing at a time, because the engine allows one computation and
 * one open stream per model. Deciding what runs next is recognizer.ts's job.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runtimeRequire } from '@/lib/releases/runtime-identity';
import { untraced } from '@/lib/utils/untraced';
import type { TimedText } from './missed-speech';

/** Reading the model and, the first time on a Mac, compiling its GPU programs (about 6 s on an M4). */
const LOAD_TIMEOUT_MS = 2 * 60_000;
/** How long a cancelled computation gets to stop by itself before the child is killed. */
const CANCEL_GRACE_MS = 2_000;

const CHILD_SOURCE = String.raw`
const { pathToFileURL } = require('node:url');
const config = JSON.parse(process.env.RI_SPEECH_ENGINE);
let model, session, stream, running;
// 16-bit samples from the server, as the -1 to 1 floats the engine takes.
function samples(bytes) {
  const from = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const to = new Float32Array(from.length);
  for (let i = 0; i < from.length; i++) to[i] = from[i] / 32768;
  return to;
}
const operations = {
  async run({ pcm, vocabulary, timed }) {
    running = new AbortController();
    try {
      const words = vocabulary.length && model.supports('vocabulary') ? { vocabulary } : {};
      const heard = await session.run(samples(pcm), { timestamps: timed ? 'token' : 'none', signal: running.signal, ...words });
      return { text: heard.text, words: timed ? heard.tokens.map((token) => ({ text: token.text, from: token.t0Ms, to: token.t1Ms })) : undefined };
    } finally { running = undefined; }
  },
  async open({ leftMs, chunkMs, rightMs }) {
    stream = await session.stream({ timestamps: 'none', family: { kind: 'parakeet_buffered', leftMs, chunkMs, rightMs } });
    return {};
  },
  // What the engine has settled on. It never takes these words back.
  async feed({ pcm }) { const { audioCommittedMs } = await stream.feed(samples(pcm)); return { text: stream.text.committed, settledMs: audioCommittedMs }; },
  async close({ finalize }) {
    // This helper took over from one that stopped, and never heard any of it.
    if (!stream && finalize) throw new Error('No stream is open.');
    if (!stream) return { text: '' };
    if (finalize) await stream.finalize();
    const text = stream.text.full;
    stream.reset();
    stream = undefined;
    return { text };
  },
};
process.on('message', async (message) => {
  if (message.cancel) { if (running) running.abort(); return; }
  const started = performance.now();
  try { process.send({ id: message.id, ...(await operations[message.op](message)), ms: performance.now() - started }); }
  catch (error) { process.send({ id: message.id, error: String((error && error.message) || error) }); }
});
// Without the server there's nothing to do, and a computation can't be waited for.
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));
(async () => {
  const { TranscribeModel } = await import(pathToFileURL(config.engine));
  model = await TranscribeModel.load(config.model, { backend: config.backend });
  session = model.createSession({ nThreads: config.threads });
  process.send({ ready: true, device: model.device.description, gpu: model.device.deviceType === 'gpu', streaming: model.capabilities.supportsStreaming });
})().catch((error) => process.send({ fatal: String((error && error.message) || error) }, () => process.exit(1)));
`;

export interface EngineReady { device: string; gpu: boolean; streaming: boolean }
export interface EngineRequests {
  /** `timed`: with when each part of the text was said. */
  run: { pcm: Buffer; vocabulary: string[]; timed: boolean };
  open: { leftMs: number; chunkMs: number; rightMs: number };
  feed: { pcm: Buffer };
  close: { finalize: boolean };
}
/** `settledMs`: how much of a stream's sound its words are settled for. */
export interface EngineReply { text?: string; words?: TimedText[]; settledMs?: number; ms: number }
type ChildMessage = ({ ready: true } & EngineReady) | { fatal: string } | ({ id: number } & EngineReply) | { id: number; error: string };

/** The helper stopped, by crashing or because it had to be killed. The next request starts a new one. */
export class EngineStopped extends Error { name = 'EngineStopped'; }

/** The engine's own packages for this computer, or why there are none. */
export function speechPlatform(platform: string = process.platform, arch: string = process.arch, glibc = hasGlibc()): { supported: boolean; package?: string; unavailable?: string } {
  const builds: Record<string, string> = {
    'darwin-arm64': 'darwin-arm64-metal', 'darwin-x64': 'darwin-x64-cpu',
    'linux-x64': 'linux-x64-cpu-vulkan', 'linux-arm64': 'linux-arm64-cpu-vulkan', 'win32-x64': 'win32-x64-cpu-vulkan',
  };
  const build = builds[`${platform}-${arch}`];
  if (!build || (platform === 'linux' && !glibc)) return { supported: false, unavailable: 'Local speech isn’t available on this computer. Its speech engine has no build for it.' };
  return { supported: true, package: `@transcribe-cpp/${build}` };
}
function hasGlibc(): boolean {
  if (process.platform !== 'linux') return true;
  const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header;
  return !!header?.glibcVersionRuntime;
}

/**
 * The bindings' entry file, in this installation. They're published for
 * `import` only, which `require.resolve` refuses, so look where it would.
 */
export function speechEngineFile(build = speechPlatform().package): string | null {
  if (!build) return null;
  const require = runtimeRequire();
  for (const folder of require.resolve.paths('transcribe-cpp') ?? []) {
    const entry = path.join(/* turbopackIgnore: true */ folder, 'transcribe-cpp', 'dist', 'index.js');
    if (!fs.existsSync(/* turbopackIgnore: true */ entry)) continue;
    // The native library is a dependency of the bindings, one package per platform.
    const real = fs.realpathSync(/* turbopackIgnore: true */ entry);
    for (const near of require.resolve.paths(build) ?? []) {
      if (fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ near, build, 'contract.json'))) return real;
    }
    for (let at = path.dirname(real); at !== path.dirname(at); at = path.dirname(at)) {
      if (fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ at, 'node_modules', build, 'contract.json'))) return real;
    }
  }
  return null;
}

/** What the child needs from the environment, and nothing else (no keys, no Home paths). */
export function helperEnvironment(): Record<string, string> {
  const names = ['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'LANG'];
  return Object.fromEntries(names.flatMap((name) => { const value = process.env[name]; return value === undefined ? [] : [[name, value]]; }));
}

/** Half the cores, from two to eight: the engine's threads spin while they wait, so all of them would slow everything else. */
export function engineThreads(cores = os.availableParallelism()): number {
  return Math.min(cores, 8, Math.max(2, Math.floor(cores / 2)));
}

export interface EngineOptions {
  /** Runs the engine instead of this process's own Node (the packaged runtime's, in its smoke test). */
  node?: string;
  /** The bindings' entry file, when it isn't this installation's. */
  engineFile?: string;
  /** Apple chips use the GPU. Everywhere else it's the processor, the only thing Ri has been tested on there. */
  backend?: 'metal' | 'cpu';
  spawnChild?: typeof spawn;
  /** It stopped without being asked to. */
  onCrash?: () => void;
}

/** One helper process with one model in it. Once stopped it stays stopped. */
export class SpeechEngine {
  private child?: ChildProcess;
  private loading?: Promise<EngineReady>;
  private current?: { id: number; resolve: (reply: EngineReply) => void; reject: (error: Error) => void; done: () => void };
  private nextId = 1;
  private stopped = false;
  private stderr = '';

  constructor(private readonly model: string, private readonly options: EngineOptions = {}) {}

  get running(): boolean { return !!this.child && !this.stopped; }

  start(): Promise<EngineReady> { return this.loading ??= this.load(); }

  /** One computation. Past its deadline the helper is stuck, so it's killed and the request fails. */
  async request<Op extends keyof EngineRequests>(op: Op, input: EngineRequests[Op], deadlineMs: number, signal?: AbortSignal): Promise<EngineReply> {
    signal?.throwIfAborted();
    await this.start();
    if (this.stopped || !this.child) throw new EngineStopped('Local speech stopped.');
    if (this.current) throw new Error('The speech engine does one thing at a time');
    signal?.throwIfAborted();
    const child = this.child;
    const id = this.nextId++;
    return new Promise<EngineReply>((resolve, reject) => {
      let grace: NodeJS.Timeout | undefined;
      const deadline = setTimeout(() => this.stop('Local speech took too long and was stopped.'), deadlineMs);
      const cancel = () => {
        child.send({ cancel: true });
        // The engine only looks up between steps, and one step can be long.
        grace = setTimeout(() => this.stop('The transcription was cancelled.'), CANCEL_GRACE_MS);
      };
      const done = () => {
        clearTimeout(deadline); clearTimeout(grace);
        signal?.removeEventListener('abort', cancel);
        this.current = undefined;
        child.channel?.unref();
      };
      this.current = { id, resolve, reject, done };
      signal?.addEventListener('abort', cancel, { once: true });
      // Held open only while something is wanted of it, so a CLI process can exit.
      child.channel?.ref();
      child.send({ id, op, ...input }, (error) => { if (error && this.current?.id === id) { done(); reject(new EngineStopped('Local speech stopped.')); } });
    });
  }

  /** Kills the helper. Native code can't be asked to leave in the middle of a computation. */
  stop(reason = 'Local speech stopped.'): void {
    if (this.stopped) return;
    this.stopped = true;
    const child = this.child;
    this.child = undefined;
    if (child && child.exitCode === null) child.kill('SIGKILL');
    this.settle(new EngineStopped(reason));
  }

  private settle(error: Error): void {
    const waiting = this.current;
    if (!waiting) return;
    waiting.done();
    waiting.reject(error);
  }

  private load(): Promise<EngineReady> {
    if (this.stopped) return Promise.reject(new EngineStopped('Local speech stopped.'));
    const engine = this.options.engineFile ?? speechEngineFile();
    if (!engine) return Promise.reject(new Error('This build does not include the local speech engine.'));
    const backend = this.options.backend ?? (process.platform === 'darwin' && process.arch === 'arm64' ? 'metal' : 'cpu');
    const config = { engine, model: this.model, backend, threads: engineThreads() };
    const child = (this.options.spawnChild ?? spawn)(untraced(this.options.node ?? process.execPath), ['-e', CHILD_SOURCE], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      serialization: 'advanced',
      env: {
        ...helperEnvironment(), NODE_ENV: process.env.NODE_ENV,
        // Makes an Electron binary act as Node. Plain Node ignores it.
        ELECTRON_RUN_AS_NODE: '1',
        // A Mac still needs its processor beside the GPU, for what the GPU can't do.
        TRANSCRIBE_BACKENDS: backend === 'cpu' ? 'cpu' : `${backend},cpu`,
        RI_SPEECH_ENGINE: JSON.stringify(config),
      },
      windowsHide: true,
    });
    child.unref();
    this.child = child;
    // The engine's own log lines. Never a transcript, and kept only to explain a failed start.
    child.stderr?.on('data', (chunk: Buffer) => { this.stderr = (this.stderr + chunk.toString()).slice(-2000); });
    (child.stderr as { unref?: () => void } | null)?.unref?.();
    return new Promise<EngineReady>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new EngineStopped('Local speech took too long to start.')); this.stop(); }, LOAD_TIMEOUT_MS);
      let ready = false;
      child.on('message', (message: ChildMessage) => {
        if ('ready' in message) { ready = true; clearTimeout(timer); child.channel?.unref(); resolve(message); return; }
        if ('fatal' in message) { clearTimeout(timer); reject(new Error(`Local speech could not start: ${message.fatal}`)); this.stop(); return; }
        if (this.current?.id !== message.id) return;
        const { resolve: answer, reject: refuse, done } = this.current;
        done();
        if ('error' in message) refuse(new Error(message.error)); else answer(message);
      });
      const gone = (error: Error) => {
        clearTimeout(timer);
        if (!ready) reject(error);
        if (this.stopped) return;
        this.stopped = true;
        this.child = undefined;
        this.settle(error);
        this.options.onCrash?.();
      };
      child.once('error', (error) => gone(new EngineStopped(`Local speech could not start: ${error.message}`)));
      child.once('exit', (code, signal) => gone(new EngineStopped(ready
        ? 'Local speech stopped unexpectedly.'
        : `Local speech stopped while starting (${signal ?? code}). ${this.stderr.trim().split('\n').at(-1) ?? ''}`.trim())));
    });
  }
}
