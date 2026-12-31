/**
 * Shares the one speech engine between live dictation and finished audio.
 *
 * The engine does one computation at a time and holds one open stream, and a
 * second copy of the model would cost another 700 MB. So everything goes
 * through one loop, in this order: audio for the open stream, finished
 * dictations, then files. Every dictation keeps its whole recording here
 * until it's done. That's what makes the rest simple: if the stream is lost
 * (the helper crashed, this computer is too slow, someone else needs the
 * engine) the recording goes on, and its text comes from the recording once
 * it ends.
 *
 * Live text is the engine's own streaming output, never a recording
 * transcribed over and over. When a recording ends it's transcribed once more
 * as a whole if that takes under a second and a half: the model is more
 * accurate with the full sentence to look at, and only then does it take the
 * person's spellings (docs/voice.md has the measurements).
 */
import { EngineStopped, SpeechEngine, type EngineOptions, type EngineReady, type EngineReply, type EngineRequests } from './engine';
import { BYTES_PER_SECOND } from './decoder';
import { quietest, readWithoutGaps } from './missed-speech';
import type { SpeechModelId } from './model';

const IDLE_MS = 5 * 60_000;
const CRASH_WINDOW_MS = 60_000;
/**
 * How much sound each piece of live text is read with. A small step shows
 * words sooner, but every step reads the sound around it again, so the wide
 * one takes under a third of the computing. Both get as many words right
 * (docs/voice.md).
 */
const WIDE = { leftMs: 2800, chunkMs: 3120, rightMs: 1040 };
const WINDOWS = {
  gpu: [{ leftMs: 5600, chunkMs: 560, rightMs: 560 }, WIDE],
  cpu: [{ leftMs: 5600, chunkMs: 1040, rightMs: 1040 }, WIDE],
};
/** The most of its time a computer may be expected to spend on live text. */
const SPARE = 0.7;
/** How long a slow measurement counts. This computer may only have been busy. A fast one can't be a fluke. */
const SPEED_MS = 10 * 60_000;
/** Shorter sound takes longer for each second of it, so it says little about longer sound. */
const MEASURED_MS = 5_000;
/** How long a window this computer fell behind with isn't tried again. It may only have been busy. */
const FELL_BEHIND_MS = 60 * 60_000;
/** The most audio handed over in one step, so catching up never holds the engine for long. */
const FEED_BYTES = 2 * BYTES_PER_SECOND;
/** One step takes a fraction of a second. Past this the helper is stuck. */
const STEP_TIMEOUT_MS = 60_000;
/** Giving a stream up takes no computing. */
const RESET_TIMEOUT_MS = 5_000;
/** Text that arrives this late isn't live. */
const BEHIND_MS = 3_000;
const SECOND_PASS_MS = 1_500;
/** Long audio is transcribed in pieces, cut where it's quiet. Memory grows with the length of a piece. */
const PIECE_SECONDS = 5 * 60;
/** How long finished audio waits before an open stream gives way to it. */
const PATIENCE_MS = { dictation: 5_000, file: 60_000 };

/** The person's spellings: told to the engine, and applied to what it wrote. */
export interface Words { vocabulary: string[]; spell: (text: string) => string }

export interface DictationEvents {
  /** All the words so far. The engine only ever adds words. A spelling can still change the last few. The new ones were said after `since` (ms) of the recording. */
  onText?: (text: string, since: number) => void;
  /** Whether words are coming while the person speaks. False: they come when the recording ends. */
  onLive?: (live: boolean) => void;
}

interface Job {
  kind: 'dictation' | 'file';
  model: SpeechModelId;
  pieces: Buffer[];
  words: string[];
  vocabulary: string[];
  since: number;
  retried: boolean;
  abort: AbortController;
  resolve: (text: string) => void;
  reject: (error: Error) => void;
}

/** Where to cut 16-bit audio so no piece is longer than `seconds`: the quietest tenth of a second near the end of each. */
export function splitAtQuiet(pcm: Buffer, seconds = PIECE_SECONDS): Buffer[] {
  const pieces: Buffer[] = [];
  let from = 0;
  while (pcm.length - from > seconds * BYTES_PER_SECOND) {
    const end = from + seconds * BYTES_PER_SECOND;
    const cut = quietest(pcm, end - Math.min(15, seconds / 2) * BYTES_PER_SECOND, end);
    pieces.push(pcm.subarray(from, cut));
    from = cut;
  }
  if (pcm.length > from) pieces.push(pcm.subarray(from));
  return pieces;
}

export class Dictation {
  private readonly chunks: Buffer[] = [];
  private bytes = 0;
  /** What the open stream has been given. */
  fed = 0;
  spentMs = 0;
  /** Which of the WINDOWS its stream has. */
  window = 0;
  text = '';
  /** How much of the recording those words are settled for. */
  settledMs = 0;
  live: boolean | undefined;
  finishing = false;
  cancelled = false;
  /** Its text, or its failure, has been reported. */
  over = false;
  job?: Job;
  /** Stops what the helper is doing for its stream. */
  readonly abort = new AbortController();
  private resolve!: (text: string) => void;
  private reject!: (error: Error) => void;
  readonly result = new Promise<string>((resolve, reject) => { this.resolve = resolve; this.reject = reject; });

  constructor(readonly model: SpeechModelId, readonly words: Words, private readonly events: DictationEvents, private readonly wake: (dictation: Dictation) => void) {
    // Nobody may be waiting for it when it's cancelled.
    this.result.catch(() => {});
  }

  get waitingMs(): number { return ((this.bytes - this.fed) / BYTES_PER_SECOND) * 1000; }
  get audioMs(): number { return (this.bytes / BYTES_PER_SECOND) * 1000; }

  push(pcm: Buffer): void {
    if (this.finishing || this.over) return;
    this.chunks.push(pcm);
    this.bytes += pcm.length;
    this.wake(this);
  }
  /** No more audio is coming. */
  finish(): Promise<string> {
    if (!this.finishing && !this.over) { this.finishing = true; this.wake(this); }
    return this.result;
  }
  /** Drops the recording. Nothing it said is reported after this. */
  cancel(): void {
    if (this.over) return;
    this.cancelled = true;
    const cancelled = new Error('The recording was cancelled.');
    this.job?.abort.abort(cancelled);
    this.abort.abort(cancelled);
    this.fail(cancelled);
    this.wake(this);
  }

  /** The next audio for the stream. */
  take(): Buffer {
    const wanted = Math.min(FEED_BYTES, this.bytes - this.fed);
    const parts: Buffer[] = [];
    let skip = this.fed;
    let left = wanted;
    for (const chunk of this.chunks) {
      if (skip >= chunk.length) { skip -= chunk.length; continue; }
      const part = chunk.subarray(skip, skip + left);
      parts.push(part);
      left -= part.length;
      skip = 0;
      if (!left) break;
    }
    this.fed += wanted;
    return Buffer.concat(parts);
  }
  recording(): Buffer { return Buffer.concat(this.chunks); }
  heard(text: string, settledMs = this.settledMs): void {
    const since = this.settledMs;
    this.settledMs = settledMs;
    if (this.over || text === this.text) return;
    this.text = text;
    this.events.onText?.(this.words.spell(text.trim()), since);
  }
  setLive(live: boolean): void {
    if (this.live === live) return;
    this.live = live;
    if (!this.over) this.events.onLive?.(live);
  }
  settle(text: string): void { this.release(); this.resolve(this.words.spell(text.trim())); }
  fail(error: Error): void { this.release(); this.reject(error); }
  private release(): void { this.over = true; this.chunks.length = 0; this.bytes = this.fed = 0; }
}

export interface RecognizerOptions extends Omit<EngineOptions, 'onCrash'> {
  modelFile: (model: SpeechModelId) => Promise<string>;
  streams: (model: SpeechModelId) => boolean;
  /** The model can skip speech, so what it returns is checked against the sound. */
  skips?: (model: SpeechModelId) => boolean;
  /** The model couldn't be loaded, or could again. */
  onHealth?: (model: SpeechModelId, error: string | null) => void;
  idleMs?: number;
  stepTimeoutMs?: number;
  createEngine?: (file: string, options: EngineOptions) => SpeechEngine;
}

export class Recognizer {
  private engine?: SpeechEngine;
  private loaded?: SpeechModelId;
  private ready?: EngineReady;
  private open?: Dictation;
  private readonly waiting: Dictation[] = [];
  private readonly jobs: Job[] = [];
  private warm?: SpeechModelId;
  private driving = false;
  private idle?: NodeJS.Timeout;
  private patience?: NodeJS.Timeout;
  private crashes: number[] = [];
  /** The windows, counted from the smallest, that this computer fell behind with. */
  private readonly behind = new Map<SpeechModelId, { windows: number; at: number }>();
  /** Time to transcribe a second of audio, as measured here. */
  private readonly speed = new Map<SpeechModelId, { perSecond: number; at: number }>();

  private readonly stepTimeout: number;

  constructor(private readonly options: RecognizerOptions) { this.stepTimeout = options.stepTimeoutMs ?? STEP_TIMEOUT_MS; }

  get state(): 'idle' | 'starting' | 'ready' | 'transcribing' {
    if (this.engine?.running && !this.ready) return 'starting';
    if (this.busy) return 'transcribing';
    return this.engine?.running ? 'ready' : 'idle';
  }
  get busy(): boolean { return !!this.open || this.waiting.length > 0 || this.jobs.length > 0; }

  /** Loads the model now, since it's about to be wanted. */
  prewarm(model: SpeechModelId): void {
    if (this.busy) return;
    this.warm = model;
    void this.drive();
  }

  transcribe(model: SpeechModelId, pcm: Buffer, options: { vocabulary?: string[]; signal?: AbortSignal; kind?: Job['kind'] } = {}): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const job = this.job(options.kind ?? 'file', model, pcm, options.vocabulary ?? [], resolve, reject);
      const cancel = () => { job.abort.abort(options.signal!.reason); this.drop(job, options.signal!.reason); };
      if (options.signal?.aborted) { reject(options.signal.reason); return; }
      options.signal?.addEventListener('abort', cancel, { once: true });
      const done = () => options.signal?.removeEventListener('abort', cancel);
      job.resolve = (text) => { done(); resolve(text); };
      job.reject = (error) => { done(); reject(error); };
      this.enqueue(job);
    });
  }

  listen(model: SpeechModelId, words: Words, events: DictationEvents): Dictation {
    const dictation = new Dictation(model, words, events, (changed) => this.changed(changed));
    // One stream at a time: a second recording isn't live, unless the first is over or just ending.
    const live = this.options.streams(model) && this.tooSmall(model) < WINDOWS.cpu.length && !this.waiting.some((other) => other.live !== false) && (!this.open || this.open.finishing || this.open.over);
    if (!live) { dictation.setLive(false); this.warm = model; }
    this.waiting.push(dictation);
    void this.drive();
    return dictation;
  }

  /** Stops the engine. Whatever was in progress fails. */
  stop(): void {
    clearTimeout(this.idle); clearTimeout(this.patience);
    const error = new Error('Local speech was turned off.');
    this.release();
    for (const dictation of [...this.waiting.splice(0), ...(this.open ? [this.open] : [])]) dictation.fail(error);
    this.open = undefined;
    for (const job of this.jobs.splice(0)) { job.abort.abort(error); job.reject(error); }
    this.warm = undefined;
  }
  /** Lets the person try again at once after it stopped several times. */
  forgetCrashes(): void { this.crashes = []; }

  private job(kind: Job['kind'], model: SpeechModelId, pcm: Buffer, vocabulary: string[], resolve: Job['resolve'], reject: Job['reject']): Job {
    return { kind, model, pieces: splitAtQuiet(pcm), words: [], vocabulary, since: Date.now(), retried: false, abort: new AbortController(), resolve, reject };
  }
  private enqueue(job: Job): void {
    const firstFile = job.kind === 'dictation' ? this.jobs.findIndex((other) => other.kind === 'file') : -1;
    this.jobs.splice(firstFile === -1 ? this.jobs.length : firstFile, 0, job);
    void this.drive();
  }
  private leave(job: Job): void {
    const at = this.jobs.indexOf(job);
    if (at !== -1) this.jobs.splice(at, 1);
  }
  private drop(job: Job, error: Error): void { this.leave(job); job.reject(error); }

  private changed(dictation: Dictation): void {
    if (dictation.cancelled) {
      const at = this.waiting.indexOf(dictation);
      if (at !== -1) this.waiting.splice(at, 1);
      if (dictation.job) this.drop(dictation.job, new Error('The recording was cancelled.'));
    } else if (dictation.finishing && dictation.live === false) {
      // It was never live, so now it's finished audio like any other, and won't wait long for someone still speaking.
      const at = this.waiting.indexOf(dictation);
      if (at !== -1) { this.waiting.splice(at, 1); this.transcribeDictation(dictation); }
    }
    void this.drive();
  }

  private async drive(): Promise<void> {
    if (this.driving) return;
    this.driving = true;
    clearTimeout(this.idle); clearTimeout(this.patience);
    try {
      for (let step = this.next(); step; step = this.next()) await step();
    } finally { this.driving = false; }
    if (this.busy) {
      // An open stream with nothing to do: come back when finished audio has waited long enough.
      const job = this.jobs[0];
      if (job) { this.patience = setTimeout(() => void this.drive(), Math.max(0, job.since + PATIENCE_MS[job.kind] - Date.now()) + 1); this.patience.unref(); }
    } else if (this.engine) {
      this.idle = setTimeout(() => this.release(), this.options.idleMs ?? IDLE_MS);
      this.idle.unref();
    }
  }

  /** The next thing to do, or nothing until something changes. */
  private next(): (() => Promise<void>) | undefined {
    const open = this.open;
    const job = this.jobs[0];
    if (open) {
      if (open.over) return () => this.close(open);
      if (job && Date.now() - job.since >= PATIENCE_MS[job.kind]) return () => this.close(open);
      if (open.waitingMs > 0) return () => this.feed(open);
      if (open.finishing) return () => this.end(open);
      return undefined;
    }
    if (job?.kind === 'dictation') return () => this.run(job);
    const next = this.waiting.findIndex((dictation) => dictation.live !== false);
    if (next !== -1) { const [dictation] = this.waiting.splice(next, 1); return () => this.start(dictation); }
    if (job) return () => this.run(job);
    const warm = this.warm;
    this.warm = undefined;
    if (warm) return () => this.use(warm).then(() => {}, (error) => this.unusable(warm, error));
    return undefined;
  }

  /** The model can't be loaded. Say so while someone is recording, not after they've said it all. */
  private unusable(model: SpeechModelId, error: unknown): void {
    // It stopped, rather than refusing to start: the end of the recording tries once more.
    if (error instanceof EngineStopped) return;
    for (const dictation of this.waiting.filter((one) => one.model === model)) {
      this.waiting.splice(this.waiting.indexOf(dictation), 1);
      dictation.fail(asError(error));
    }
  }

  private async start(dictation: Dictation): Promise<void> {
    this.open = dictation;
    let ready: EngineReady;
    try { ready = await this.use(dictation.model); }
    catch (error) {
      this.fallBack(dictation);
      this.unusable(dictation.model, error);
      return;
    }
    if (!ready.streaming) { this.fallBack(dictation); return; }
    try {
      const windows = ready.gpu ? WINDOWS.gpu : WINDOWS.cpu;
      const fits = windows.findIndex(({ leftMs, chunkMs, rightMs }) => ((leftMs + chunkMs + rightMs) / chunkMs) * this.perSecond(dictation.model) <= SPARE * 1000);
      dictation.window = Math.min(windows.length - 1, Math.max(this.tooSmall(dictation.model), fits === -1 ? windows.length : fits));
      await this.compute(dictation.model, 'open', windows[dictation.window], this.stepTimeout, dictation.abort.signal);
      dictation.setLive(true);
    } catch { await this.close(dictation); }
  }
  private async feed(dictation: Dictation): Promise<void> {
    const pcm = dictation.take();
    try {
      const reply = await this.compute(dictation.model, 'feed', { pcm }, this.stepTimeout, dictation.abort.signal);
      dictation.spentMs += reply.ms;
      dictation.heard(reply.text ?? '', reply.settledMs);
    } catch { await this.close(dictation); return; }
    const fedMs = (dictation.fed / BYTES_PER_SECOND) * 1000;
    if (fedMs > 4_000 && dictation.spentMs > fedMs * 0.9 && dictation.waitingMs > BEHIND_MS) {
      this.behind.set(dictation.model, { windows: dictation.window + 1, at: Date.now() });
      await this.close(dictation);
    }
  }
  /** The recording ended with its stream open. */
  private async end(dictation: Dictation): Promise<void> {
    if (dictation.audioMs * this.perSecond(dictation.model) / 1000 <= SECOND_PASS_MS) {
      await this.close(dictation);
      return;
    }
    try {
      const reply = await this.compute(dictation.model, 'close', { finalize: true }, this.stepTimeout, dictation.abort.signal);
      this.open = undefined;
      dictation.settle(reply.text ?? '');
    } catch { await this.close(dictation); }
  }
  /** Gives the stream up. The recording, if it's still wanted, is transcribed whole. */
  private async close(dictation: Dictation): Promise<void> {
    // Nothing to close in a helper that stopped: its stream went with it.
    if (this.engine?.running) await this.engine.request('close', { finalize: false }, Math.min(this.stepTimeout, RESET_TIMEOUT_MS)).catch(() => {});
    this.fallBack(dictation);
  }
  private fallBack(dictation: Dictation): void {
    if (this.open === dictation) this.open = undefined;
    if (dictation.over) return;
    if (dictation.finishing) { this.transcribeDictation(dictation); return; }
    dictation.setLive(false);
    this.waiting.push(dictation);
  }
  private transcribeDictation(dictation: Dictation): void {
    dictation.job = this.job('dictation', dictation.model, dictation.recording(), dictation.words.vocabulary, (text) => dictation.settle(text), (error) => dictation.fail(error));
    this.enqueue(dictation.job);
  }

  /** One piece of finished audio. Between pieces a live recording can go ahead. */
  private async run(job: Job): Promise<void> {
    const pcm = job.pieces[0];
    if (!pcm) { this.leave(job); job.resolve(''); return; }
    const audioMs = (pcm.length / BYTES_PER_SECOND) * 1000;
    try {
      const timed = this.options.skips?.(job.model) ?? false;
      const read = (sound: Buffer) => this.compute(job.model, 'run', { pcm: sound, vocabulary: job.vocabulary, timed }, 60_000 + 3 * audioMs, job.abort.signal);
      // Reading a stretch again can fail without losing the rest.
      const unlessOver = (error: unknown) => { if (error instanceof EngineStopped || job.abort.signal.aborted) throw error; return []; };
      const reply = await read(pcm);
      if (audioMs >= MEASURED_MS) this.speed.set(job.model, { perSecond: (reply.ms / audioMs) * 1000, at: Date.now() });
      const text = reply.words
        ? (await readWithoutGaps(pcm, reply.words, (sound) => read(sound).then((again) => again.words ?? [], unlessOver))).map((word) => word.text).join('')
        : reply.text;
      if (text?.trim()) job.words.push(text.trim());
      job.pieces.shift();
      job.retried = false;
      job.since = Date.now();
    } catch (error) {
      // A helper that stopped under it gets one new try with a new helper.
      if (error instanceof EngineStopped && !job.abort.signal.aborted && !job.retried) { job.retried = true; return; }
      this.drop(job, job.abort.signal.aborted ? asError(job.abort.signal.reason) : asError(error));
      return;
    }
    if (job.pieces.length) return;
    this.leave(job);
    job.resolve(job.words.join(' '));
  }

  /** How many windows, from the smallest, are too much for this computer. All of them: no live words. */
  private tooSmall(model: SpeechModelId): number {
    const behind = this.behind.get(model);
    return behind && Date.now() - behind.at < FELL_BEHIND_MS ? behind.windows : 0;
  }
  /** Milliseconds to read a second of sound. */
  private perSecond(model: SpeechModelId): number {
    const usual = this.ready?.gpu ? 30 : 120;
    const speed = this.speed.get(model);
    return speed && (speed.perSecond <= usual || Date.now() - speed.at < SPEED_MS) ? speed.perSecond : usual;
  }

  private async compute<Op extends keyof EngineRequests>(model: SpeechModelId, op: Op, input: EngineRequests[Op], deadlineMs: number, signal?: AbortSignal): Promise<EngineReply> {
    await this.use(model);
    return this.engine!.request(op, input, deadlineMs, signal);
  }

  /** The engine with this model in it. Only one model is ever loaded. */
  private async use(model: SpeechModelId): Promise<EngineReady> {
    if (this.engine && (!this.engine.running && this.ready || this.loaded !== model)) this.release();
    if (!this.engine) {
      const now = Date.now();
      this.crashes = this.crashes.filter((at) => now - at < CRASH_WINDOW_MS);
      if (this.crashes.length >= 3) throw new Error('Local speech stopped three times in a minute. Wait a minute, or repair it in Voice settings.');
      const options: EngineOptions = { ...this.options, onCrash: () => { this.crashes.push(Date.now()); } };
      const file = await this.options.modelFile(model).catch((error) => { this.options.onHealth?.(model, asError(error).message); throw error; });
      this.engine = this.options.createEngine?.(file, options) ?? new SpeechEngine(file, options);
      this.loaded = model;
    }
    const engine = this.engine;
    try {
      const ready = await engine.start();
      if (this.engine !== engine) throw new EngineStopped('Local speech was turned off.');
      this.ready = ready;
      this.options.onHealth?.(model, null);
      return ready;
    } catch (error) {
      if (this.engine === engine) { this.release(); this.options.onHealth?.(model, asError(error).message); }
      throw error;
    }
  }
  private release(): void {
    this.engine?.stop();
    this.engine = undefined;
    this.loaded = undefined;
    this.ready = undefined;
  }
}

const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));
