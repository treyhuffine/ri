/**
 * Speech to text on this computer: which models are here, whether Ri may use
 * them, and the one recognizer that runs them (docs/voice.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { getConfigDir, getWorkDir } from '@/lib/config/paths';
import { atomicWriteFile } from '@/lib/config/atomic-file';
import { processState } from '@/lib/process-state';
import { beginActivity } from '@/lib/service/maintenance';
import { decodeAudio } from './decoder';
import { downloadModelFile, verifyModelFile } from './download';
import { speechEngineFile, speechPlatform } from './engine';
import { isSpeechModel, RETIRED_MODEL_REVISION, SPEECH_MODEL_IDS, SPEECH_MODELS, speechModelUrl, type SpeechModel, type SpeechModelId } from './model';
import { Recognizer, type Dictation, type DictationEvents, type RecognizerOptions } from './recognizer';
import { makeSpeller, spellingsSchema, type Spelling } from './spelling';

export type SpeechPhase = 'not-installed' | 'downloading' | 'verifying' | 'installed' | 'starting' | 'ready' | 'transcribing' | 'error';
export interface SpeechModelStatus {
  id: SpeechModelId;
  label: string;
  /** Words come while the person speaks. */
  live: boolean;
  installed: boolean;
  /** Some of it is here, from a download that didn't finish. */
  partial: boolean;
  bytes: number;
  /** It's here, but couldn't be started last time. */
  error?: string;
}
export interface ManagedSpeechStatus extends SpeechPreferences {
  /** `error`: every model that's here has one. A download that fails is `downloadError`, and stops nothing else. */
  phase: SpeechPhase;
  supported: boolean;
  /** Why this computer can't run local speech at all, for the person. Absent where it can. */
  unavailable?: string;
  /** This build has the speech engine for this computer. */
  helperAvailable: boolean;
  models: SpeechModelStatus[];
  /** The model being downloaded or checked, or the one `downloadError` is about. */
  downloading?: SpeechModelId;
  downloadedBytes: number;
  totalBytes: number;
  /** Why the last download or repair stopped. */
  downloadError?: string;
  error?: string;
  /** The model for the engine Ri used before this one is still here. Nothing can read it. */
  oldModel: boolean;
  /** Local speech is on, and that's the only model there is. */
  needsNewModel: boolean;
}
export interface SpeechPreferences { enabled: boolean; cloudFallback: boolean; spellings: Spelling[] }

/** Files transcribed at once, and recordings going on at once. Each holds its audio in memory. */
const MAX_FILES = 4;
const MAX_DICTATIONS = 4;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** Longer than an hour of audio takes on a slow processor. Every step inside has its own, shorter limit. */
const FILE_TIMEOUT_MS = 45 * 60_000;
const SPARE_BYTES = 256 * 1024 ** 2;
export const MAX_TEXT_LENGTH = 200_000;

export function speechPaths() {
  const root = path.join(/* turbopackIgnore: true */ getWorkDir(), 'speech');
  return { root, settings: path.join(/* turbopackIgnore: true */ getConfigDir(), 'managed-speech.json') };
}
export function speechModelPaths({ revision, file }: SpeechModel) {
  const { root } = speechPaths();
  const folder = path.join(/* turbopackIgnore: true */ root, revision);
  return {
    folder, staging: `${folder}.staging`, previous: `${folder}.previous`,
    file: path.join(/* turbopackIgnore: true */ folder, file.name),
    verified: path.join(/* turbopackIgnore: true */ folder, 'verified.json'),
  };
}

export function speechPreferences(): SpeechPreferences {
  try {
    const value = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ speechPaths().settings, 'utf8'));
    return { enabled: value.enabled === true, cloudFallback: value.cloudFallback === true, spellings: spellingsSchema.safeParse(value.spellings).data ?? [] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { enabled: false, cloudFallback: false, spellings: [] };
    throw error;
  }
}
/** The person's spellings, applied to text from any speech service. They never leave this computer. */
export const spell = (text: string): string => makeSpeller(speechPreferences().spellings)(text);

const exists = (file: string) => fs.existsSync(/* turbopackIgnore: true */ file);
const installed = (model: SpeechModel) => exists(speechModelPaths(model).verified);

export class ManagedSpeech {
  /** Why each model couldn't be started, last time. */
  private readonly problems = new Map<SpeechModelId, string>();
  private downloaded = 0;
  private download?: { model: SpeechModelId; phase: 'downloading' | 'verifying'; abort: AbortController; done: Promise<void> };
  private failed?: { model: SpeechModelId; error: string };
  private removing = false;
  private files = 0;
  private dictations = 0;
  private ownership?: Database.Database;
  private readonly recognizer: Recognizer;
  private readonly platform: ReturnType<typeof speechPlatform>;
  private readonly hasEngine: () => boolean;

  constructor(options: { platform?: ReturnType<typeof speechPlatform>; hasEngine?: () => boolean; recognizer?: Partial<RecognizerOptions> } = {}) {
    this.platform = options.platform ?? speechPlatform();
    this.hasEngine = options.hasEngine ?? (() => speechEngineFile() !== null);
    this.recognizer = new Recognizer({
      modelFile: (id) => this.usableFile(SPEECH_MODELS[id]),
      streams: (id) => SPEECH_MODELS[id].live,
      skips: (id) => !!SPEECH_MODELS[id].skips,
      onHealth: (id, error) => { if (error) this.problems.set(id, error); else this.problems.delete(id); },
      ...options.recognizer,
    });
  }

  status(): ManagedSpeechStatus {
    const preferences = speechPreferences();
    const models = SPEECH_MODEL_IDS.map((id): SpeechModelStatus => {
      const model = SPEECH_MODELS[id];
      const here = installed(model);
      const problem = here ? this.problems.get(id) : undefined;
      return { id, label: model.label, live: model.live, installed: here, partial: exists(speechModelPaths(model).staging), bytes: model.file.size, ...(problem ? { error: problem } : {}) };
    });
    const here = models.filter((model) => model.installed);
    const error = here.every((model) => model.error) ? here[0]?.error : undefined;
    const oldModel = exists(path.join(/* turbopackIgnore: true */ speechPaths().root, RETIRED_MODEL_REVISION));
    const target = this.download?.model ?? this.failed?.model;
    const { supported, unavailable } = this.platform;
    const running = this.recognizer.state;
    return {
      ...preferences, supported, ...(unavailable ? { unavailable } : {}), models,
      phase: this.download?.phase ?? (error ? 'error' : running !== 'idle' ? running : here.length ? 'installed' : 'not-installed'),
      helperAvailable: supported && this.hasEngine(),
      ...(target ? { downloading: target } : {}),
      downloadedBytes: this.downloaded, totalBytes: target ? SPEECH_MODELS[target].file.size : 0,
      ...(this.failed ? { downloadError: this.failed.error } : {}), ...(error ? { error } : {}),
      oldModel, needsNewModel: preferences.enabled && !here.length && oldModel,
    };
  }

  /** One Ri server runs local speech for a Home, so two never load the model twice or write the same files. */
  private claim() {
    if (this.ownership) return;
    fs.mkdirSync(/* turbopackIgnore: true */ speechPaths().root, { recursive: true, mode: 0o700 });
    const file = path.join(/* turbopackIgnore: true */ speechPaths().root, 'owner.sqlite');
    fs.closeSync(fs.openSync(/* turbopackIgnore: true */ file, 'a', 0o600));
    const lock = new Database(file, { timeout: 0 });
    try { lock.exec('BEGIN EXCLUSIVE'); this.ownership = lock; }
    catch { lock.close(); throw new Error('Another Ri backend manages local speech for this installation'); }
  }
  private get busy() { return this.files > 0 || this.dictations > 0; }

  configure(changes: Partial<SpeechPreferences>) {
    const release = beginActivity();
    try {
      // Changing how words are spelled never has to wait. Turning the engine on or off does.
      if (changes.enabled !== undefined && (this.busy || this.download || this.removing)) throw new Error('Wait for the current local speech operation before changing settings');
      this.claim();
      atomicWriteFile(speechPaths().settings, JSON.stringify({ ...speechPreferences(), ...changes }));
      if (changes.enabled !== undefined) {
        // Turning it on again is how someone says "try again" after a failed start.
        this.recognizer.stop();
        this.problems.clear();
        this.failed = undefined;
      }
      return this.status();
    } finally { release(); }
  }

  /** Downloads a model, or checks the one that's here and replaces it if it's damaged. */
  install(id: SpeechModelId) {
    if (this.removing) throw new Error('Local speech is being removed');
    if (this.download) {
      if (this.download.model === id) return this.status();
      throw new Error(`Wait for ${SPEECH_MODELS[this.download.model].label} to finish downloading`);
    }
    if (this.busy) throw new Error('Wait for the active transcription before repairing local speech');
    const status = this.status();
    if (!status.helperAvailable) throw new Error(status.unavailable ?? 'This build does not include the local speech engine');
    this.claim();
    this.recognizer.stop();
    this.recognizer.forgetCrashes();
    const release = beginActivity();
    const abort = new AbortController();
    this.problems.delete(id); this.failed = undefined; this.downloaded = 0;
    const download = { model: id, phase: 'downloading' as const, abort, done: Promise.resolve() };
    this.download = download;
    download.done = this.installFile(SPEECH_MODELS[id], AbortSignal.any([abort.signal, AbortSignal.timeout(2 * 60 * 60_000)])).catch((error) => {
      this.failed = { model: id, error: abort.signal.aborted ? 'Download paused. Resume to continue.' : error instanceof Error ? error.message : String(error) };
    }).finally(() => { this.download = undefined; release(); });
    return this.status();
  }
  private async installFile(model: SpeechModel, signal: AbortSignal) {
    const paths = speechModelPaths(model);
    const { root } = speechPaths();
    const staged = path.join(/* turbopackIgnore: true */ paths.staging, model.file.name);
    if (!exists(paths.folder) && exists(paths.previous)) await fs.promises.rename(/* turbopackIgnore: true */ paths.previous, paths.folder);
    fs.mkdirSync(/* turbopackIgnore: true */ paths.staging, { recursive: true, mode: 0o700 });
    // Repair keeps an intact model and downloads only a damaged one.
    if (await verifyModelFile(paths.file, model.file)) {
      this.downloaded = model.file.size;
      await fs.promises.rm(/* turbopackIgnore: true */ paths.staging, { recursive: true, force: true });
      await this.finishInstall(paths.folder, model, paths.file);
      return;
    }
    // Paused while it was being checked, all of it is here under its own name.
    const sizeOf = (file: string) => fs.promises.stat(/* turbopackIgnore: true */ file).then((stat) => stat.size, () => 0);
    const here = await sizeOf(staged) || await sizeOf(`${staged}.partial`);
    const disk = fs.statfsSync(/* turbopackIgnore: true */ root);
    const needed = model.file.size - here + SPARE_BYTES;
    if (disk.bavail * disk.bsize < needed) throw new Error(`Local speech needs ${Math.ceil(needed / 1e8) / 10} GB of free disk space`);
    await downloadModelFile({ directory: paths.staging, spec: model.file, url: speechModelUrl(model), signal, progress: (bytes) => { this.downloaded = bytes; }, verifying: () => { if (this.download) this.download.phase = 'verifying'; } });
    signal.throwIfAborted();
    await this.markVerified(paths.staging, model, staged);
    // The model that was here stays usable until the complete new one is in its place.
    await fs.promises.rm(/* turbopackIgnore: true */ paths.previous, { recursive: true, force: true });
    if (exists(paths.folder)) await fs.promises.rename(/* turbopackIgnore: true */ paths.folder, paths.previous);
    try { await fs.promises.rename(/* turbopackIgnore: true */ paths.staging, paths.folder); }
    catch (error) { if (exists(paths.previous)) await fs.promises.rename(/* turbopackIgnore: true */ paths.previous, paths.folder); throw error; }
    // So a power cut can't undo the renames. Windows has no way to ask for it.
    if (process.platform !== 'win32') {
      const directory = await fs.promises.open(/* turbopackIgnore: true */ root, 'r');
      try { await directory.sync(); } finally { await directory.close(); }
    }
    await fs.promises.rm(/* turbopackIgnore: true */ paths.previous, { recursive: true, force: true });
    await this.finishInstall(paths.folder, model, paths.file);
  }
  private async markVerified(folder: string, model: SpeechModel, file: string) {
    const { mtimeMs } = await fs.promises.stat(/* turbopackIgnore: true */ file);
    atomicWriteFile(path.join(/* turbopackIgnore: true */ folder, 'verified.json'), JSON.stringify({ revision: model.revision, mtimeMs, verifiedAt: new Date().toISOString() }));
  }
  private async finishInstall(folder: string, model: SpeechModel, file: string) {
    await this.markVerified(folder, model, file);
    await this.removeRetired();
    atomicWriteFile(speechPaths().settings, JSON.stringify({ ...speechPreferences(), enabled: true }));
  }
  /** The previous engine's model, which nothing can read any more. */
  private async removeRetired() {
    for (const suffix of ['', '.staging', '.previous']) await fs.promises.rm(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ speechPaths().root, `${RETIRED_MODEL_REVISION}${suffix}`), { recursive: true, force: true });
  }
  async cancel() {
    const download = this.download;
    download?.abort.abort();
    await download?.done;
    return this.status();
  }
  /** Removes one model, or what's here of it. Without one: everything, the old engine's model too. */
  async uninstall(id?: SpeechModelId) {
    if (this.busy || this.removing) throw new Error('Wait for the current local speech operation before removing it');
    const release = beginActivity();
    this.removing = true;
    try {
      this.claim();
      if (!id || this.download?.model === id) await this.cancel();
      this.recognizer.stop();
      const wasUsable = Object.values(SPEECH_MODELS).some(installed);
      for (const one of id ? [id] : SPEECH_MODEL_IDS) {
        const paths = speechModelPaths(SPEECH_MODELS[one]);
        // Windows lets go of the model a moment after the helper that had it open is gone.
        for (const folder of [paths.folder, paths.staging, paths.previous]) await fs.promises.rm(/* turbopackIgnore: true */ folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        this.problems.delete(one);
      }
      if (!id) await this.removeRetired();
      // Throwing away part of a download turns nothing off.
      if (!Object.values(SPEECH_MODELS).some(installed) && (wasUsable || !id)) atomicWriteFile(speechPaths().settings, JSON.stringify({ ...speechPreferences(), enabled: false }));
      if (!this.download) { this.failed = undefined; this.downloaded = 0; }
      return this.status();
    } finally { this.removing = false; release(); }
  }

  /** Removes the old engine's model, and nothing of the new ones. */
  async removeOld() {
    if (this.busy || this.removing) throw new Error('Wait for the current local speech operation before removing it');
    this.claim();
    await this.removeRetired();
    // With no other model here, there's no local speech to have on. Downloading one turns it on.
    if (!Object.values(SPEECH_MODELS).some(installed)) atomicWriteFile(speechPaths().settings, JSON.stringify({ ...speechPreferences(), enabled: false }));
    return this.status();
  }

  /** The model's file, checked: by size and date, and by hash when the date changed since it was verified. */
  private async usableFile(model: SpeechModel): Promise<string> {
    const paths = speechModelPaths(model);
    const damaged = () => new Error('The local speech model is damaged. Use Check and repair in Voice settings.');
    let stat: fs.Stats;
    let verified: { mtimeMs?: number };
    try {
      stat = await fs.promises.stat(/* turbopackIgnore: true */ paths.file);
      verified = JSON.parse(await fs.promises.readFile(/* turbopackIgnore: true */ paths.verified, 'utf8'));
    } catch { throw damaged(); }
    if (stat.size !== model.file.size) throw damaged();
    if (stat.mtimeMs !== verified.mtimeMs) {
      if (!(await verifyModelFile(paths.file, model.file))) throw damaged();
      atomicWriteFile(paths.verified, JSON.stringify({ ...verified, mtimeMs: stat.mtimeMs }));
    }
    return paths.file;
  }
  private use(id: string): SpeechModelId {
    if (!isSpeechModel(id)) throw new Error('That model doesn’t run in Ri. Choose a local model in Voice settings, or turn local speech off to use your own speech service.');
    const status = this.status();
    if (!status.helperAvailable) throw new Error(status.unavailable ?? 'This build does not include the local speech engine');
    if (!status.enabled) throw new Error('Local speech is turned off in Voice settings');
    if (!installed(SPEECH_MODELS[id])) throw new Error(`${SPEECH_MODELS[id].label} isn’t downloaded. Download it in Voice settings.`);
    if (this.removing || this.download?.model === id) throw new Error('Local speech is busy. Try again after the current operation');
    this.claim();
    return id;
  }

  /** Loads the model, since someone is about to speak. */
  prewarm(id: string): void {
    if (this.download) return;
    this.recognizer.prewarm(this.use(id));
  }

  /** An audio file in any format Ri can read. */
  async transcribe(file: Blob, id: string, { signal, spoken = false }: { signal?: AbortSignal; /** Someone just said it and is waiting. */ spoken?: boolean } = {}): Promise<string> {
    if (!file.size || file.size > MAX_FILE_BYTES) throw new Error('Audio must be between 1 byte and 50 MiB');
    if (this.files >= MAX_FILES) throw new Error('Local speech is busy. Try again in a moment.');
    const model = this.use(id);
    const release = beginActivity();
    this.files++;
    const bounded = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(FILE_TIMEOUT_MS)]);
    try {
      bounded.throwIfAborted();
      const pcm = await decodeAudio(new Uint8Array(await file.arrayBuffer()), { signal: bounded });
      const { spellings } = speechPreferences();
      const text = await this.recognizer.transcribe(model, pcm, { vocabulary: spellings.map(({ word }) => word), signal: bounded, kind: spoken ? 'dictation' : 'file' });
      if (text.length > MAX_TEXT_LENGTH) throw new Error('That recording has too many words to transcribe at once');
      return makeSpeller(spellings)(text);
    } finally { this.files--; release(); }
  }

  /** Speech as it's spoken. The caller must finish or cancel it. */
  listen(id: string, events: DictationEvents): Dictation {
    if (this.dictations >= MAX_DICTATIONS) throw new Error('Too many recordings are going at once. Finish one first.');
    const model = this.use(id);
    const release = beginActivity();
    this.dictations++;
    const { spellings } = speechPreferences();
    const dictation = this.recognizer.listen(model, { vocabulary: spellings.map(({ word }) => word), spell: makeSpeller(spellings) }, events);
    const done = () => { this.dictations--; release(); };
    dictation.result.then(done, done);
    return dictation;
  }

  /** Test and shutdown cleanup. The helper also stops by itself when the server goes away. */
  async dispose() { await this.cancel(); this.recognizer.stop(); this.ownership?.close(); this.ownership = undefined; }
}
export const managedSpeech = () => processState('managed-speech', () => new ManagedSpeech());
