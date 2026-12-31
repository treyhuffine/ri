import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoiceEvent } from './contract';
import { Recording, wav, type VoiceClient } from './recording';

type On = Parameters<VoiceClient['listen']['subscribe']>[1];
let home: { on: On; input: { recording: string; model: string }; heard: number[]; indexes: number[]; finished: number[]; unsubscribed: number; take: () => Promise<unknown> };
let upload: ReturnType<typeof vi.fn<(sound: Blob, signal: AbortSignal) => Promise<string>>>;
let told: { texts: string[]; lives: boolean[]; problems: string[] };
beforeEach(() => {
  home = { on: null as never, input: null as never, heard: [], indexes: [], finished: [], unsubscribed: 0, take: async () => {} };
  upload = vi.fn(async () => 'uploaded words');
  told = { texts: [], lives: [], problems: [] };
});
afterEach(() => { vi.useRealTimers(); });

const client: VoiceClient = {
  listen: { subscribe: (input, on) => { home.on = on; home.input = input; return { unsubscribe: () => { home.unsubscribed++; } }; } },
  audio: { mutate: async (input) => {
    expect(input.recording).toBe(home.input.recording);
    await home.take();
    const bytes = Buffer.from(input.sound, 'base64');
    for (let at = 0; at < bytes.length; at += 2) home.heard.push(bytes.readInt16LE(at));
    home.indexes.push(input.index);
  } },
  finish: { mutate: async (input) => { home.finished.push(input.samples); } },
};
const make = () => new Recording({ model: 'local/test', client, upload, onText: (text) => told.texts.push(text), onLive: (live) => told.lives.push(live), onProblem: (error) => told.problems.push(error.message) });
const say = (event: VoiceEvent) => home.on.onData(event);
const piece = (from: number, count = 4) => Int16Array.from({ length: count }, (_, i) => from + i);
const settled = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const homeError = (code: string, message: string) => Object.assign(new Error(message), { data: { code } });

describe('a recording', () => {
  it('sends every sample once, in order, and ends with the Home’s text', async () => {
    const recording = make();
    recording.add(piece(0)); recording.add(piece(4));
    expect(home.heard).toEqual([]);
    say({ type: 'ready' }); say({ type: 'live', live: true });
    await settled();
    recording.add(piece(8));
    say({ type: 'text', text: 'hello' });
    const text = recording.finish();
    recording.add(piece(100)); // Too late to be part of it.
    await settled();
    expect(home.heard).toEqual(Array.from({ length: 12 }, (_, i) => i));
    expect(home.indexes).toEqual([0, 1]);
    expect(home.finished).toEqual([12]);
    say({ type: 'done', text: 'Hello.' });
    await expect(text).resolves.toBe('Hello.');
    expect(told).toEqual({ texts: ['hello'], lives: [true], problems: [] });
    expect(upload).not.toHaveBeenCalled();
  });

  it('knows by the clock when its words were said', async () => {
    vi.useFakeTimers({ now: 100_000 });
    try {
      const sinces: number[] = [];
      const recording = new Recording({ model: 'local/test', client, upload, onText: (_text, since) => sinces.push(since), onLive: () => {}, onProblem: () => {} });
      say({ type: 'ready' });
      // Three seconds of sound, the first of it made at 102.
      for (let n = 1; n <= 3; n++) { vi.setSystemTime(102_000 + n * 1_000); recording.add(piece(0, 16_000)); }
      expect(recording.since).toBe(102_000);
      vi.setSystemTime(105_900);
      say({ type: 'text', text: 'hello', since: 1_120 });
      const text = recording.finish();
      say({ type: 'done', text: 'Hello there.', since: 2_240 });
      await text;
      expect(sinces).toEqual([103_120]);
      expect(recording.since).toBe(104_240);
      // A Home from before this doesn't say.
      const old = new Recording({ model: 'local/test', client, upload, onText: (_text, since) => sinces.push(since), onLive: () => {}, onProblem: () => {} });
      old.add(piece(0, 16_000));
      say({ type: 'text', text: 'hello' });
      expect(sinces.at(-1)).toBe(104_900);
    } finally { vi.useRealTimers(); }
  });

  it('sends one thing at a time over a slow connection, in larger pieces', async () => {
    const recording = make();
    say({ type: 'ready' });
    const waiting: Array<() => void> = [];
    home.take = () => new Promise<void>((resolve) => { waiting.push(resolve); });
    for (let i = 0; i < 50; i++) { recording.add(piece(i * 1_600, 1_600)); await settled(); }
    expect(waiting).toHaveLength(1);
    waiting.shift()!(); await settled();
    expect(home.heard).toHaveLength(1_600);
    // Two seconds is the most one send carries.
    waiting.shift()!(); await settled();
    expect(home.heard).toHaveLength(1_600 + 32_000);
    while (waiting.length) { waiting.shift()!(); await settled(); }
    expect(home.heard).toHaveLength(80_000);
    expect(home.heard.every((value, i) => value === ((i + 32_768) % 65_536) - 32_768)).toBe(true);
  });

  it.each([
    ['the connection is lost', () => home.on.onError(new Error('closed'))],
    ['the Home no longer knows it', () => home.on.onError(homeError('NOT_FOUND', 'That recording has ended.'))],
    ['the Home hangs up', () => home.on.onComplete()],
  ])('carries on when %s, and sends the whole recording at the end', async (_when, lose) => {
    const recording = make();
    say({ type: 'ready' }); recording.add(piece(0)); await settled();
    lose();
    expect(told.lives).toEqual([false]);
    say({ type: 'text', text: 'late' });
    recording.add(piece(4));
    await expect(recording.finish()).resolves.toBe('uploaded words');
    const sound = Buffer.from(await upload.mock.calls[0][0].arrayBuffer());
    expect(sound.length).toBe(44 + 16);
    expect(sound.readInt16LE(44 + 14)).toBe(7);
    expect(told.texts).toEqual([]);
    expect(home.unsubscribed).toBeGreaterThan(0);
  });

  it('sends the whole recording when the Home stops taking sound, even after Stop', async () => {
    vi.useFakeTimers();
    const recording = make();
    say({ type: 'ready' });
    home.take = () => Promise.reject(new Error('timed out'));
    const text = recording.finish();
    await settled();
    expect(home.finished).toEqual([0]);
    home.on.onError(new Error('closed'));
    await expect(text).resolves.toBe('uploaded words');
    const next = make();
    say({ type: 'ready' }); next.add(piece(0));
    await expect(next.finish()).resolves.toBe('uploaded words');
  });

  it('stops the person when the Home can’t transcribe at all, and keeps what they said', async () => {
    const recording = make();
    say({ type: 'ready' }); recording.add(piece(0)); await settled();
    home.on.onError(homeError('INTERNAL_SERVER_ERROR', 'The local speech model is damaged.'));
    expect(told.problems).toEqual(['The local speech model is damaged.']);
    await expect(recording.retry()).resolves.toBe('uploaded words');
    expect(upload.mock.calls[0][0].size).toBe(44 + 8);
  });

  it('fails when the Home fails after Stop, and can be tried again as often as asked', async () => {
    const recording = make();
    say({ type: 'ready' }); recording.add(piece(0));
    const text = recording.finish();
    await settled();
    home.on.onError(homeError('INTERNAL_SERVER_ERROR', 'Local speech stopped unexpectedly.'));
    await expect(text).rejects.toThrow('stopped unexpectedly');
    expect(upload).not.toHaveBeenCalled();
    upload.mockRejectedValueOnce(new Error('offline'));
    await expect(recording.retry()).rejects.toThrow('offline');
    await expect(recording.retry()).resolves.toBe('uploaded words');
  });

  it('says nothing after Cancel, wherever it was', async () => {
    const early = make(); early.cancel();
    say({ type: 'ready' }); say({ type: 'text', text: 'no' });
    early.add(piece(0));
    expect(home.unsubscribed).toBe(1);
    const late = make();
    say({ type: 'ready' }); late.add(piece(0));
    const text = late.finish(); await settled();
    late.cancel();
    say({ type: 'done', text: 'no' });
    await expect(text).rejects.toThrow('cancelled');
    const lost = make(); home.on.onError(new Error('closed'));
    upload.mockImplementation((_sound, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
    const uploading = lost.finish(); lost.cancel();
    await expect(uploading).rejects.toThrow('cancelled');
    expect(told.texts).toEqual([]);
  });

  it('makes a WAV file anything can read', async () => {
    const bytes = Buffer.from(await wav([piece(1, 2), piece(3, 1)], 3).arrayBuffer());
    expect(bytes.toString('latin1', 0, 4) + bytes.toString('latin1', 8, 16)).toBe('RIFFWAVEfmt ');
    expect([bytes.readUInt32LE(24), bytes.readUInt16LE(22), bytes.readUInt32LE(40)]).toEqual([16_000, 1, 6]);
    expect([44, 46, 48].map((at) => bytes.readInt16LE(at))).toEqual([1, 2, 3]);
  });
});
