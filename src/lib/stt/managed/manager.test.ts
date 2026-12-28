import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMaintenance, writeMaintenance } from '@/lib/service/maintenance';
import { fakeEngine, second, type FakeEngine } from '@/test/fixtures/speech-engine';
import { speechPlatform } from './engine';
import { ManagedSpeech, speechModelPaths, speechPaths, speechPreferences, spell } from './manager';
import { RETIRED_MODEL_REVISION, SPEECH_MODELS } from './model';

const LIVE = 'local/parakeet-unified-en-0.6b';
const MANY = 'local/parakeet-tdt-0.6b-v3';
// Models small enough to download here, with everything else about them real.
vi.mock('./model', async (original) => {
  const { createHash } = await import('node:crypto');
  const real = await original<typeof import('./model')>();
  const small = Object.fromEntries(Object.entries(real.SPEECH_MODELS).map(([id, model]) => [id, { ...model, file: { name: model.file.name, size: id.length, sha256: createHash('sha256').update(id).digest('hex') } }]));
  return { ...real, SPEECH_MODELS: small };
});

let root: string;
let fake: FakeEngine;
let manager: ManagedSpeech;
const make = () => new ManagedSpeech({ platform: { supported: true, package: 'any' }, hasEngine: () => true, recognizer: { engineFile: fake.file } });
const serve = (url: unknown) => {
  const model = Object.values(SPEECH_MODELS).find(({ repo, revision }) => String(url).startsWith(`https://huggingface.co/${repo}/resolve/${revision}/`));
  return Promise.resolve(model ? new Response(model.id) : new Response('no', { status: 404 }));
};
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-managed-speech-'));
  vi.stubEnv('RI_ROOT', path.join(root, 'home'));
  vi.stubGlobal('fetch', vi.fn(serve));
  fake = fakeEngine(path.join(root, 'engine'));
  manager = make();
});
afterEach(async () => { vi.restoreAllMocks(); clearMaintenance(); await manager.dispose(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); fs.rmSync(root, { recursive: true, force: true }); });

async function installed(id: typeof LIVE | typeof MANY) {
  manager.install(id);
  await vi.waitFor(() => expect(['downloading', 'verifying']).not.toContain(manager.status().phase), { timeout: 5_000, interval: 5 });
}
const has = (id: string) => manager.status().models.find((model) => model.id === id)?.installed;
/** A WAV file of that sound. */
function wav(pcm: Buffer) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24); header.writeUInt32LE(32_000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return new Blob([new Uint8Array(Buffer.concat([header, pcm]))]);
}

describe('getting a model', () => {
  it('downloads nothing until someone asks, then turns local speech on', async () => {
    expect(manager.status()).toMatchObject({ phase: 'not-installed', enabled: false, cloudFallback: false, needsNewModel: false });
    expect(fetch).not.toHaveBeenCalled();
    await installed(LIVE);
    expect(manager.status()).toMatchObject({ phase: 'installed', enabled: true });
    expect([has(LIVE), has(MANY)]).toEqual([true, false]);
  });

  it('keeps both, and removes one without touching the other', async () => {
    await installed(LIVE); await installed(MANY);
    expect([has(LIVE), has(MANY)]).toEqual([true, true]);
    await manager.uninstall(LIVE);
    expect([has(LIVE), has(MANY)]).toEqual([false, true]);
    expect(manager.status().enabled).toBe(true);
    fs.writeFileSync(path.join(speechPaths().root, 'unrelated'), 'keep');
    await manager.uninstall();
    expect(manager.status()).toMatchObject({ phase: 'not-installed', enabled: false });
    expect(fs.existsSync(speechModelPaths(SPEECH_MODELS[MANY]).folder)).toBe(false);
    expect(fs.readFileSync(path.join(speechPaths().root, 'unrelated'), 'utf8')).toBe('keep');
  });

  it('checks a model that’s here, and downloads it again only when it’s damaged', async () => {
    const { file } = speechModelPaths(SPEECH_MODELS[LIVE]);
    await installed(LIVE); vi.mocked(fetch).mockClear();
    await installed(LIVE);
    expect(fetch).not.toHaveBeenCalled();
    fs.writeFileSync(file, 'x'.repeat(LIVE.length));
    await installed(LIVE);
    expect(fetch).toHaveBeenCalledOnce();
    expect(createHash('sha256').update(fs.readFileSync(file)).digest('hex')).toBe(SPEECH_MODELS[LIVE].file.sha256);
  });

  it('refuses a download that isn’t the pinned model, and says so', async () => {
    vi.mocked(fetch).mockImplementation(async () => new Response('x'.repeat(LIVE.length)));
    await installed(LIVE);
    expect(manager.status()).toMatchObject({ phase: 'not-installed', enabled: false, downloading: LIVE, downloadError: expect.stringContaining('checksum') });
    expect(has(LIVE)).toBe(false);
  });

  it('pauses, and picks up where it was after a restart', async () => {
    vi.mocked(fetch).mockImplementation(async (_url, options) => new Response(new ReadableStream({
      start(stream) {
        stream.enqueue(new TextEncoder().encode(LIVE.slice(0, 5)));
        options!.signal!.addEventListener('abort', () => stream.error(new Error('cut off')));
      },
    })));
    manager.install(LIVE);
    await vi.waitFor(() => expect(manager.status().downloadedBytes).toBe(5));
    expect((await manager.cancel()).downloadError).toContain('paused');
    await manager.dispose();
    manager = make();
    expect(manager.status().models.find((model) => model.id === LIVE)).toMatchObject({ installed: false, partial: true });
    vi.mocked(fetch).mockImplementation(async (_url, options) => {
      expect(options!.headers).toEqual({ Range: 'bytes=5-' });
      return new Response(LIVE.slice(5), { status: 206, headers: { 'Content-Range': `bytes 5-${LIVE.length - 1}/${LIVE.length}` } });
    });
    await installed(LIVE);
    expect(has(LIVE)).toBe(true);
  });

  it('checks what’s already here on a disk without room for it twice, and downloads none of it again', async () => {
    const { bavail, bsize } = { bavail: 256 * 1024 ** 2 + 5, bsize: 1 };
    vi.spyOn(fs, 'statfsSync').mockReturnValue({ bavail, bsize } as ReturnType<typeof fs.statfsSync>);
    for (const ending of ['', '.partial']) {
      const { staging } = speechModelPaths(SPEECH_MODELS[LIVE]);
      fs.mkdirSync(staging, { recursive: true });
      fs.writeFileSync(path.join(staging, SPEECH_MODELS[LIVE].file.name + ending), LIVE);
      await installed(LIVE);
      expect(manager.status().downloadError).toBeUndefined();
      expect(has(LIVE)).toBe(true);
      await manager.uninstall(LIVE);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('goes on with the model that works while another’s download is paused or fails', async () => {
    await installed(MANY);
    vi.mocked(fetch).mockResolvedValue(new Response('no', { status: 500 }));
    await installed(LIVE);
    expect(manager.status()).toMatchObject({ phase: 'installed', enabled: true, downloading: LIVE, downloadError: expect.stringContaining('500') });
    expect(manager.status().error).toBeUndefined();
    await expect(manager.transcribe(wav(second(1)), MANY)).resolves.toBe('word1');
    // What came of it can be thrown away, and that turns nothing off.
    const status = await manager.uninstall(LIVE);
    expect(status).toMatchObject({ enabled: true, models: [{ id: LIVE, installed: false, partial: false }, { id: MANY, installed: true }] });
    expect(status.downloadError).toBeUndefined();
  });

  it('brings back the model that was here when a repair was cut off halfway through the swap', async () => {
    await installed(LIVE); vi.mocked(fetch).mockClear();
    const { folder, previous } = speechModelPaths(SPEECH_MODELS[LIVE]);
    fs.renameSync(folder, previous);
    await installed(LIVE);
    expect(has(LIVE)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does one thing at a time', async () => {
    vi.mocked(fetch).mockImplementation(async (_url, options) => new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => reject(new Error('cancelled')))));
    manager.install(LIVE);
    expect(manager.install(LIVE).phase).toBe('downloading');
    expect(() => manager.install(MANY)).toThrow('Wait for Parakeet Unified English');
    expect(() => manager.configure({ enabled: false })).toThrow('current local speech operation');
    const removing = manager.uninstall();
    expect(() => manager.install(LIVE)).toThrow('being removed');
    await removing;
    expect(manager.status()).toMatchObject({ phase: 'not-installed', enabled: false });
  });

  it('changes nothing while Ri is updating', async () => {
    writeMaintenance({ phase: 'draining', token: 'test', startedAt: new Date().toISOString() });
    expect(() => manager.install(LIVE)).toThrow('preparing an update');
    expect(manager.status().phase).toBe('not-installed');
    expect(() => manager.configure({ cloudFallback: true })).toThrow('preparing an update');
    await expect(manager.uninstall()).rejects.toThrow('preparing an update');
  });

  it('belongs to one server at a time', async () => {
    manager.configure({ cloudFallback: true });
    const other = make();
    expect(() => other.configure({ cloudFallback: false })).toThrow('Another Ri backend');
    await manager.dispose();
    expect(other.configure({ cloudFallback: false }).cloudFallback).toBe(false);
    await other.dispose();
  });
});

describe('a model from the engine Ri used before', () => {
  const old = () => path.join(speechPaths().root, RETIRED_MODEL_REVISION);
  beforeEach(() => { fs.mkdirSync(old(), { recursive: true }); fs.writeFileSync(path.join(old(), 'encoder-model.int8.onnx'), 'old'); manager.configure({ enabled: true }); });

  it('says a new one is needed and never downloads it by itself', async () => {
    expect(manager.status()).toMatchObject({ needsNewModel: true, enabled: true, phase: 'not-installed' });
    await expect(manager.transcribe(wav(second(1)), MANY)).rejects.toThrow('Parakeet V3 isn’t downloaded. Download it in Voice settings.');
    expect(fetch).not.toHaveBeenCalled();
    expect(fs.existsSync(old())).toBe(true);
  });
  it('removes the old one once the new one is in place, and not before', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response('no', { status: 500 }));
    await installed(MANY);
    expect(fs.existsSync(old())).toBe(true);
    vi.mocked(fetch).mockImplementation(serve);
    await installed(MANY);
    expect(fs.existsSync(old())).toBe(false);
    expect(manager.status()).toMatchObject({ needsNewModel: false, oldModel: false, phase: 'installed' });
  });
  it('can be removed by someone who doesn’t want a new one', async () => {
    expect(manager.configure({ enabled: false })).toMatchObject({ oldModel: true, needsNewModel: false });
    expect(await manager.removeOld()).toMatchObject({ oldModel: false, enabled: false });
    expect(fs.existsSync(old())).toBe(false);
  });
  it('goes without touching what’s here of a new one', async () => {
    const { staging } = speechModelPaths(SPEECH_MODELS[LIVE]);
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(staging, `${SPEECH_MODELS[LIVE].file.name}.part`), 'mo');
    expect(await manager.removeOld()).toMatchObject({ oldModel: false, models: [{ id: LIVE, partial: true }, { id: MANY }] });
  });
});

describe('transcribing', () => {
  beforeEach(async () => { await installed(LIVE); });

  it('reads the file, spells words the person’s way, and tells the engine too', async () => {
    manager.configure({ spellings: [{ word: 'Ri', heardAs: ['word7'] }] });
    await expect(manager.transcribe(wav(Buffer.concat([second(7), second(8)])), LIVE)).resolves.toBe('Ri word8');
    expect(fake.log()).toEqual([`load ${SPEECH_MODELS[LIVE].file.name}`, 'run 2 Ri']);
    expect(spell('word7')).toBe('Ri');
    expect(speechPreferences().spellings).toEqual([{ word: 'Ri', heardAs: ['word7'] }]);
  });

  it('spells words the person’s way while they speak, too', async () => {
    manager.configure({ spellings: [{ word: 'Ri', heardAs: ['word7'] }] });
    const texts: string[] = [];
    const dictation = manager.listen(LIVE, { onText: (text) => texts.push(text) });
    dictation.push(second(7));
    await vi.waitFor(() => expect(texts).toEqual(['Ri']), { timeout: 5_000 });
    await expect(dictation.finish()).resolves.toBe('Ri');
  });

  it('never uses another model than the one asked for', async () => {
    await expect(manager.transcribe(wav(second(1)), MANY)).rejects.toThrow('isn’t downloaded');
    await expect(manager.transcribe(wav(second(1)), 'local/parakeet-tdt-0.6b-v2')).rejects.toThrow('doesn’t run in Ri');
    expect(fake.log()).toEqual([]);
  });

  it('starts nothing for a request that was already cancelled, an empty file, or when it’s off', async () => {
    const cancel = new AbortController(); cancel.abort(new Error('Never mind'));
    await expect(manager.transcribe(wav(second(1)), LIVE, { signal: cancel.signal })).rejects.toThrow('Never mind');
    await expect(manager.transcribe(new Blob([]), LIVE)).rejects.toThrow('between 1 byte');
    manager.configure({ enabled: false });
    await expect(manager.transcribe(wav(second(1)), LIVE)).rejects.toThrow('turned off');
    expect(() => manager.listen(LIVE, {})).toThrow('turned off');
    expect(fake.log()).toEqual([]);
  });

  it('says what’s wrong when the engine won’t start, and tries again when asked', async () => {
    fake.behave({ refuse: 'load' });
    await expect(manager.transcribe(wav(second(1)), LIVE)).rejects.toThrow('refused load');
    expect(manager.status()).toMatchObject({ phase: 'error', error: expect.stringContaining('refused load') });
    // It's this model that has the problem, not the others.
    fake.behave({ refuse: null });
    await installed(MANY);
    expect(manager.status()).toMatchObject({ phase: 'installed', models: [{ id: LIVE, error: expect.stringContaining('refused load') }, { id: MANY }] });
    expect(manager.status().models[1].error).toBeUndefined();
    fake.behave({ refuse: null });
    expect(manager.configure({ enabled: true })).toMatchObject({ phase: 'installed' });
    await expect(manager.transcribe(wav(second(1)), LIVE)).resolves.toBe('word1');
  });

  it('notices a damaged model and says how to fix it', async () => {
    const { file } = speechModelPaths(SPEECH_MODELS[LIVE]);
    fs.writeFileSync(file, 'x'.repeat(LIVE.length));
    fs.utimesSync(file, new Date(0), new Date(0));
    await expect(manager.transcribe(wav(second(1)), LIVE)).rejects.toThrow('Check and repair');
    expect(manager.status().phase).toBe('error');
    await installed(LIVE);
    await expect(manager.transcribe(wav(second(1)), LIVE)).resolves.toBe('word1');
  });

  it('isn’t removed, repaired or turned off under a recording, but spellings can change', async () => {
    const dictation = manager.listen(LIVE, {});
    expect(() => manager.install(LIVE)).toThrow('active transcription');
    expect(() => manager.configure({ enabled: false })).toThrow('current local speech operation');
    await expect(manager.uninstall()).rejects.toThrow('current local speech operation');
    expect(manager.configure({ spellings: [{ word: 'Ri', heardAs: [] }] }).spellings).toHaveLength(1);
    dictation.cancel();
    await expect(dictation.result).rejects.toThrow('cancelled');
    expect(manager.configure({ enabled: false }).enabled).toBe(false);
  });

  it('takes four recordings at once and no more', async () => {
    const four = Array.from({ length: 4 }, () => manager.listen(LIVE, {}));
    expect(() => manager.listen(LIVE, {})).toThrow('Too many recordings');
    for (const dictation of four) dictation.cancel();
    await Promise.allSettled(four.map((dictation) => dictation.result));
    manager.listen(LIVE, {}).cancel();
  });
});

describe('where local speech runs', () => {
  it('has an engine for every computer Ri has an installer for', () => {
    expect(speechPlatform('darwin', 'arm64')).toEqual({ supported: true, package: '@transcribe-cpp/darwin-arm64-metal' });
    expect(speechPlatform('darwin', 'x64')).toEqual({ supported: true, package: '@transcribe-cpp/darwin-x64-cpu' });
    expect(speechPlatform('linux', 'x64', true)).toEqual({ supported: true, package: '@transcribe-cpp/linux-x64-cpu-vulkan' });
    expect(speechPlatform('linux', 'arm64', true)).toEqual({ supported: true, package: '@transcribe-cpp/linux-arm64-cpu-vulkan' });
    expect(speechPlatform('win32', 'x64')).toEqual({ supported: true, package: '@transcribe-cpp/win32-x64-cpu-vulkan' });
  });
  it('says plainly when there’s none, and offers no download', async () => {
    expect(speechPlatform('win32', 'arm64')).toMatchObject({ supported: false, unavailable: expect.stringContaining('no build for it') });
    expect(speechPlatform('linux', 'x64', false).supported).toBe(false);
    const other = new ManagedSpeech({ platform: speechPlatform('win32', 'arm64') });
    expect(other.status()).toMatchObject({ supported: false, helperAvailable: false });
    expect(() => other.install(LIVE)).toThrow('isn’t available on this computer');
    const without = new ManagedSpeech({ platform: { supported: true }, hasEngine: () => false });
    expect(() => without.install(LIVE)).toThrow('does not include');
    expect(fetch).not.toHaveBeenCalled();
  });
});
