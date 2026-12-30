import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeEngine, second, seconds, SECOND, type FakeEngine } from '@/test/fixtures/speech-engine';
import { SpeechEngine } from './engine';
import { Recognizer, splitAtQuiet, type RecognizerOptions } from './recognizer';

// Every one of these runs the real helper process, with a stand-in for the native engine in it.
const LIVE = 'local/parakeet-unified-en-0.6b';
const OTHER = 'local/parakeet-tdt-0.6b-v3';
let root: string;
let fake: FakeEngine;
let recognizer: Recognizer;
const health = vi.fn<(model: string, error: string | null) => void>();

function make(options: Partial<RecognizerOptions> = {}) {
  return new Recognizer({ modelFile: async (id) => `/models/${id.split('/')[1]}`, streams: (id) => id === LIVE, onHealth: health, engineFile: fake.file, ...options });
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-speech-'));
  fake = fakeEngine(root);
  recognizer = make();
  health.mockClear();
});
afterEach(() => { vi.restoreAllMocks(); recognizer.stop(); fs.rmSync(root, { recursive: true, force: true }); });

function listen(model: typeof LIVE | typeof OTHER = LIVE, vocabulary: string[] = []) {
  const texts: string[] = [];
  const sinces: number[] = [];
  const lives: boolean[] = [];
  const dictation = recognizer.listen(model, { vocabulary, spell: (text) => text }, { onText: (text, since) => { texts.push(text); sinces.push(since); }, onLive: (live) => lives.push(live) });
  return { dictation, texts, sinces, lives };
}
const until = (check: () => unknown, message = 'It never happened') => vi.waitFor(() => { if (!check()) throw new Error(message); }, { timeout: 8_000, interval: 5 });

describe('a model that can skip speech', () => {
  // Loud words with a silent second here and there, as people pause.
  const said = seconds(2000, 2001, 0, 2002, 2003, 2004, 0, 2005);
  const all = 'word2000 word2001 word2002 word2003 word2004 word2005';

  it('has the stretch without words read again', async () => {
    recognizer = make({ skips: (id) => id === OTHER });
    fake.behave({ stopsAfter: 2 });
    await expect(recognizer.transcribe(OTHER, said)).resolves.toBe(all);
    expect(fake.log().filter((line) => line.startsWith('run')).length).toBeGreaterThan(1);
  });

  it('is read once when nothing is missing, and only that model is checked', async () => {
    recognizer = make({ skips: (id) => id === OTHER });
    await expect(recognizer.transcribe(OTHER, said)).resolves.toBe(all);
    fake.behave({ stopsAfter: 2 });
    await recognizer.transcribe(LIVE, said);
    expect(fake.log().filter((line) => line.startsWith('run'))).toEqual(['run 8', 'run 8']);
  });
});

describe('live dictation', () => {
  it('shows words as they are spoken, and finishes with the whole recording', async () => {
    const { dictation, texts, lives } = listen(LIVE, ['Ri']);
    dictation.push(second(1));
    await until(() => texts.includes('word1'));
    dictation.push(second(2));
    await until(() => texts.at(-1) === 'word1 word2');
    expect(lives).toEqual([true]);
    await expect(dictation.finish()).resolves.toBe('word1 word2');
    // The second pass is the one that knows the person's spellings.
    expect(fake.log().slice(-2)).toEqual(['close', 'run 2 Ri']);
    expect(fake.log().filter((line) => line.startsWith('load'))).toHaveLength(1);
  });

  it('says which part of the recording new words are from', async () => {
    const { dictation, texts, sinces } = listen();
    dictation.push(second(1));
    await until(() => texts.at(-1) === 'word1');
    // Half a second more says nothing yet.
    dictation.push(second(2).subarray(0, 16_000));
    await until(() => fake.log().filter((line) => line.startsWith('feed')).length === 2);
    dictation.push(second(2).subarray(16_000));
    await until(() => texts.at(-1) === 'word1 word2');
    expect(sinces).toEqual([0, 1_000]);
    await dictation.finish();
    expect(dictation.settledMs).toBe(2_000);
  });

  it('keeps the live words of a recording too long to go over again', async () => {
    const { dictation, texts } = listen();
    dictation.push(seconds(...Array.from({ length: 14 }, (_, index) => index + 1)));
    await until(() => texts.at(-1)?.endsWith('word14'));
    await expect(dictation.finish()).resolves.toMatch(/^word1 .* word14$/);
    expect(fake.log().at(-1)).toBe('close');
    expect(fake.log()).toContain('finalize');
    expect(fake.log().some((line) => line.startsWith('run'))).toBe(false);
  });

  it('says nothing after Cancel, at any point', async () => {
    const early = listen();
    early.dictation.push(second(1));
    early.dictation.cancel();
    await expect(early.dictation.result).rejects.toThrow('cancelled');
    const middle = listen();
    middle.dictation.push(second(2));
    await until(() => middle.texts.length);
    middle.dictation.cancel();
    middle.dictation.push(second(3));
    fake.behave({ pace: 300 });
    const late = listen();
    late.dictation.push(second(4));
    await until(() => late.texts.length);
    void late.dictation.finish().catch(() => {});
    late.dictation.cancel();
    await expect(late.dictation.result).rejects.toThrow('cancelled');
    fake.behave({ pace: 0 });
    await expect(recognizer.transcribe(LIVE, second(9))).resolves.toBe('word9');
    expect(early.texts).toEqual([]);
    expect(middle.texts).toEqual(['word2']);
    expect(late.texts).toEqual(['word4']);
  });

  it('carries on without live words when the helper crashes, and loses nothing', async () => {
    const { dictation, texts, lives } = listen();
    dictation.push(second(1));
    await until(() => texts.length);
    fake.behave({ crash: 'feed' });
    dictation.push(second(2));
    await until(() => lives.length === 2);
    expect(lives).toEqual([true, false]);
    fake.behave({ crash: null });
    dictation.push(second(3));
    await expect(dictation.finish()).resolves.toBe('word1 word2 word3');
  });

  it('kills a helper that hangs, and still writes down everything that was said', async () => {
    recognizer = make({ stepTimeoutMs: 300 });
    const { dictation, texts, lives } = listen();
    dictation.push(second(1));
    await until(() => texts.length);
    fake.behave({ hang: 'feed' });
    dictation.push(second(2));
    await until(() => lives.at(-1) === false);
    fake.behave({ hang: null });
    dictation.push(second(3));
    await expect(dictation.finish()).resolves.toBe('word1 word2 word3');
  });

  it('goes over the recording when the helper stops just before the end', async () => {
    let helper!: ChildProcess;
    recognizer = make({ spawnChild: ((...how: Parameters<typeof spawn>) => (helper = spawn(...how))) as typeof spawn });
    const { dictation, texts } = listen();
    // Too long for a second pass, so nothing else would notice.
    dictation.push(seconds(...Array.from({ length: 14 }, (_, index) => index + 1)));
    await until(() => texts.at(-1)?.endsWith('word14'));
    const gone = once(helper, 'exit');
    helper.kill('SIGKILL');
    await gone;
    await expect(dictation.finish()).resolves.toMatch(/^word1 .* word14$/);
  });

  it('doesn’t keep the next person waiting on a cancelled recording that’s stuck', async () => {
    const { dictation } = listen();
    fake.behave({ hang: 'feed' });
    dictation.push(second(1));
    await until(() => fake.log().includes('feed 1'));
    dictation.cancel();
    fake.behave({ hang: null });
    const cancelled = performance.now();
    await expect(recognizer.transcribe(LIVE, second(2))).resolves.toBe('word2');
    expect(performance.now() - cancelled).toBeLessThan(8_000);
    await expect(dictation.result).rejects.toThrow('cancelled');
  }, 15_000);

  const opened = () => fake.log().filter((line) => line.startsWith('open'));
  /** Speaks faster than the engine can listen, until it gives up on live words. */
  async function tooFast() {
    fake.behave({ pace: 1_100 });
    const { dictation, lives } = listen();
    dictation.push(seconds(1, 2, 3, 4, 5, 6, 7, 8, 9, 10));
    await until(() => lives.at(-1) === false, 'It never gave up');
    expect(lives).toEqual([true, false]);
    fake.behave({ pace: 0 });
    await expect(dictation.finish()).resolves.toMatch(/^word1 .* word10$/);
  }
  async function speak() {
    const { dictation, lives } = listen();
    dictation.push(second(1));
    await expect(dictation.finish()).resolves.toBe('word1');
    return lives;
  }

  it('takes small steps only once this computer has shown it’s fast enough', async () => {
    await speak();
    fake.behave({ pace: 200 });
    await recognizer.transcribe(LIVE, seconds(1, 2, 3, 4, 5));
    await speak();
    fake.behave({ pace: 0 });
    await recognizer.transcribe(LIVE, seconds(1, 2, 3, 4, 5));
    await speak();
    expect(opened()).toEqual(['open 3120', 'open 3120', 'open 1040']);
  });

  it('starts with the smallest steps on a graphics chip', async () => {
    fake.behave({ gpu: true });
    await speak();
    expect(opened()).toEqual(['open 560']);
  });

  it('doesn’t judge this computer for long by a moment it was busy', async () => {
    const goneOver = async () => {
      const before = fake.log().length;
      const { dictation } = listen();
      dictation.push(seconds(1, 2, 3, 4, 5));
      await dictation.finish();
      return fake.log().slice(before).includes('run 5');
    };
    fake.behave({ pace: 400 });
    await recognizer.transcribe(LIVE, seconds(1, 2, 3, 4, 5));
    fake.behave({ pace: 0 });
    // Going over it again would take two seconds, by what's known. That's what would show it wrong.
    await expect(goneOver()).resolves.toBe(false);
    const now = Date.now;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + 11 * 60_000);
    await expect(goneOver()).resolves.toBe(true);
    clock.mockRestore();
    // And now it's known to be fast.
    await expect(goneOver()).resolves.toBe(true);
  }, 15_000);

  it('takes wide steps after falling behind with small ones', async () => {
    await recognizer.transcribe(LIVE, seconds(1, 2, 3, 4, 5));
    await tooFast();
    await expect(speak()).resolves.toEqual([true]);
    expect(opened()).toEqual(['open 1040', 'open 3120']);
  }, 15_000);

  it('takes a recording that was already waiting when wide steps became too much', async () => {
    fake.behave({ pace: 1_100 });
    const first = listen();
    first.dictation.push(seconds(1, 2, 3, 4, 5, 6, 7, 8, 9, 10));
    await until(() => first.texts.length);
    void first.dictation.finish().catch(() => {});
    const next = listen();
    next.dictation.push(second(1));
    await until(() => fake.log().includes('close'), 'It never gave up');
    fake.behave({ pace: 0 });
    first.dictation.cancel();
    await until(() => next.texts.length);
    await expect(next.dictation.finish()).resolves.toBe('word1');
    expect(opened()).toEqual(['open 3120', 'open 3120']);
  }, 15_000);

  it('gives up on live words when wide steps are too much as well, for an hour', async () => {
    await tooFast();
    await expect(speak()).resolves.toEqual([false]);
    expect(opened()).toEqual(['open 3120']);
    const now = Date.now;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + 61 * 60_000);
    await expect(speak()).resolves.toEqual([true]);
    clock.mockRestore();
    expect(opened()).toEqual(['open 3120', 'open 1040']);
  }, 15_000);

  it('hears two people at once: the first one live, both in full, with one model', async () => {
    const first = listen();
    const other = listen();
    first.dictation.push(second(1));
    other.dictation.push(second(5));
    await until(() => first.texts.length);
    expect(other.lives).toEqual([false]);
    await expect(first.dictation.finish()).resolves.toBe('word1');
    await expect(other.dictation.finish()).resolves.toBe('word5');
    expect(other.texts).toEqual([]);
    expect(fake.log().filter((line) => line.startsWith('load'))).toHaveLength(1);
  });

  it('doesn’t keep someone who’s finished waiting on someone who’s still speaking', async () => {
    const first = listen();
    first.dictation.push(second(1));
    await until(() => first.texts.length);
    for (const model of [LIVE, OTHER] as const) {
      const other = listen(model);
      other.dictation.push(second(5));
      await expect(other.dictation.finish()).resolves.toBe('word5');
    }
    // The first gives up its live words for that, and nothing it said.
    expect(first.lives).toEqual([true, false]);
    first.dictation.push(second(2));
    await expect(first.dictation.finish()).resolves.toBe('word1 word2');
  }, 20_000);

  it('uses a model that can’t stream once the recording is over', async () => {
    const { dictation, lives, texts } = listen(OTHER);
    dictation.push(second(1));
    expect(lives).toEqual([false]);
    await expect(dictation.finish()).resolves.toBe('word1');
    expect(texts).toEqual([]);
    expect(fake.log()).toEqual(['load parakeet-tdt-0.6b-v3', 'run 1']);
  });

  it('fails while the person is still speaking when the model can’t be loaded', async () => {
    fake.behave({ refuse: 'load' });
    const { dictation } = listen();
    dictation.push(second(1));
    await expect(dictation.result).rejects.toThrow('could not start: refused load');
    expect(health).toHaveBeenLastCalledWith(LIVE, expect.stringContaining('refused load'));
    fake.behave({ refuse: null });
    await expect(recognizer.transcribe(LIVE, second(1))).resolves.toBe('word1');
    expect(health).toHaveBeenLastCalledWith(LIVE, null);
  });

  it('has nothing to say about silence that never came', async () => {
    const { dictation } = listen();
    await expect(dictation.finish()).resolves.toBe('');
  });
});

describe('finished audio', () => {
  it('waits for live words, and goes ahead between recordings', async () => {
    const { dictation, texts } = listen();
    dictation.push(second(1));
    await until(() => texts.length);
    const file = recognizer.transcribe(LIVE, second(7));
    dictation.push(second(2));
    await until(() => texts.at(-1) === 'word1 word2');
    expect(fake.log().filter((line) => line.startsWith('run'))).toEqual([]);
    await dictation.finish();
    await expect(file).resolves.toBe('word7');
  });

  it('takes a recording someone is waiting for before files that came first', async () => {
    fake.behave({ pace: 100 });
    const done: string[] = [];
    const files = [1, 2, 3].map((name) => recognizer.transcribe(LIVE, second(name)).then((text) => done.push(text)));
    await recognizer.transcribe(LIVE, second(9), { kind: 'dictation' }).then((text) => done.push(text));
    await Promise.all(files);
    expect(done.indexOf('word9')).toBeLessThan(2);
  });

  it('goes over long audio in pieces, so a recording never waits for all of it', async () => {
    const long = Buffer.concat([seconds(...Array.from({ length: 299 }, () => 9)), second(0), seconds(8, 8)]);
    fake.behave({ pace: 2 });
    const file = recognizer.transcribe(LIVE, long);
    await until(() => fake.log().some((line) => line.startsWith('run')));
    const { dictation } = listen();
    dictation.push(second(1));
    await expect(dictation.finish()).resolves.toBe('word1');
    await expect(file).resolves.toContain('word8');
    const work = fake.log().filter((line) => /^(run|open)/.test(line));
    expect(work).toHaveLength(4);
    expect(work[1]).toMatch(/^open/);
  }, 15_000);

  it('tries once more with a new helper after a crash, then says it failed', async () => {
    fake.behave({ crash: 'run' });
    await expect(recognizer.transcribe(LIVE, second(1))).rejects.toThrow('stopped unexpectedly');
    expect(fake.log().filter((line) => line.startsWith('load'))).toHaveLength(2);
  });

  it('stops trying after three crashes in a minute, until someone asks again', async () => {
    fake.behave({ crash: 'run' });
    await expect(recognizer.transcribe(LIVE, second(1))).rejects.toThrow('stopped');
    await expect(recognizer.transcribe(LIVE, second(1))).rejects.toThrow('three times in a minute');
    fake.behave({ crash: null });
    await expect(recognizer.transcribe(LIVE, second(1))).rejects.toThrow('three times in a minute');
    expect(fake.log().filter((line) => line.startsWith('load'))).toHaveLength(3);
    recognizer.forgetCrashes();
    await expect(recognizer.transcribe(LIVE, second(1))).resolves.toBe('word1');
  });

  it('cancels at once, even with work queued behind it', async () => {
    fake.behave({ pace: 4_000 });
    const cancel = new AbortController();
    const first = recognizer.transcribe(LIVE, second(1), { signal: cancel.signal });
    const next = recognizer.transcribe(LIVE, second(2));
    await until(() => fake.log().includes('run 1'));
    const at = Date.now();
    cancel.abort(new Error('Never mind'));
    await expect(first).rejects.toThrow('Never mind');
    expect(Date.now() - at).toBeLessThan(500);
    fake.behave({ pace: 0 });
    await expect(next).resolves.toBe('word2');
    expect(fake.log().filter((line) => line.startsWith('load'))).toHaveLength(1);
  });

  it('switches models without ever holding two', async () => {
    await recognizer.transcribe(LIVE, second(1));
    await recognizer.transcribe(OTHER, second(2));
    expect(fake.log()).toEqual(['load parakeet-unified-en-0.6b', 'run 1', 'load parakeet-tdt-0.6b-v3', 'run 1']);
  });
});

describe('the helper process', () => {
  it('starts ahead of time, and gives its memory back when nobody speaks', async () => {
    recognizer = make({ idleMs: 100 });
    recognizer.prewarm(LIVE);
    await until(() => recognizer.state === 'ready');
    await until(() => recognizer.state === 'idle');
    await expect(recognizer.transcribe(LIVE, second(1))).resolves.toBe('word1');
  });

  it('is killed when it hangs past its deadline', async () => {
    fake.behave({ hang: 'run' });
    const crashed = vi.fn();
    const engine = new SpeechEngine('/models/any', { engineFile: fake.file, onCrash: crashed });
    await expect(engine.request('run', { pcm: second(1), vocabulary: [], timed: false }, 200)).rejects.toThrow('took too long');
    expect(engine.running).toBe(false);
    expect(crashed).not.toHaveBeenCalled();
  });

  it('is killed when it won’t look up from a cancelled computation', async () => {
    fake.behave({ hang: 'run' });
    const engine = new SpeechEngine('/models/any', { engineFile: fake.file });
    const cancel = new AbortController();
    const running = engine.request('run', { pcm: second(1), vocabulary: [], timed: false }, 60_000, cancel.signal);
    await until(() => fake.log().includes('run 1'));
    cancel.abort();
    await expect(running).rejects.toThrow('cancelled');
    expect(engine.running).toBe(false);
  });

  it('fails what it was doing when it’s turned off', async () => {
    fake.behave({ pace: 5_000 });
    const { dictation } = listen();
    const file = recognizer.transcribe(LIVE, second(1));
    recognizer.stop();
    await expect(dictation.result).rejects.toThrow('turned off');
    await expect(file).rejects.toThrow('turned off');
    expect(recognizer.busy).toBe(false);
  });
});

describe('cutting long audio', () => {
  it('cuts where it’s quiet, and keeps every sample', () => {
    const pcm = Buffer.concat([seconds(9, 9, 9, 9, 9, 9), Buffer.alloc(SECOND / 5), seconds(9, 9, 9)]);
    const pieces = splitAtQuiet(pcm, 8);
    expect(pieces).toHaveLength(2);
    expect(Math.abs(pieces[0].length - 6.1 * SECOND)).toBeLessThan(SECOND / 5);
    expect(Buffer.concat(pieces).equals(pcm)).toBe(true);
    expect(splitAtQuiet(Buffer.alloc(0))).toEqual([]);
    expect(splitAtQuiet(second(1))).toHaveLength(1);
  });
});
