import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DictationEvents } from '@/lib/stt/managed/recognizer';
import { MAX_RECORDING_SECONDS, voiceAudioSchema, type VoiceEvent } from './contract';
import { finishListening, listen, takeSound } from './listen';

/** The one place this touches the engine. */
const engine = vi.hoisted(() => ({ made: [] as Array<{ model: string; events: { onText?: (text: string, since: number) => void; onLive?: (live: boolean) => void }; heard: number; finished: boolean; cancelled: boolean; settle: (text: string) => void; fail: (error: Error) => void }>, refuse: null as Error | null }));
vi.mock('@/lib/stt/managed/manager', () => ({
  managedSpeech: () => ({
    listen(model: string, events: DictationEvents) {
      if (engine.refuse) throw engine.refuse;
      const promise = Promise.withResolvers<string>();
      promise.promise.catch(() => {});
      const made = { model, events, heard: 0, finished: false, cancelled: false, settle: promise.resolve, fail: promise.reject };
      engine.made.push(made);
      return {
        push: (pcm: Buffer) => { made.heard += pcm.length; },
        finish: () => { made.finished = true; return promise.promise; },
        cancel: () => { made.cancelled = true; promise.reject(new Error('The recording was cancelled.')); },
        result: promise.promise,
        settledMs: 1_120,
      };
    },
  }),
}));

const MODEL = 'local/parakeet-unified-en-0.6b';
const sound = (samples = 1600) => Buffer.alloc(samples * 2).toString('base64');
let aborts: AbortController[];
beforeEach(() => { engine.made.length = 0; engine.refuse = null; aborts = []; });
afterEach(() => { for (const abort of aborts) abort.abort(); vi.useRealTimers(); });

function start(owner = 'phone', recording: string = randomUUID()) {
  const abort = new AbortController();
  aborts.push(abort);
  const events: VoiceEvent[] = [];
  const iterator = listen({ recording, model: MODEL }, owner, abort.signal);
  const over = (async () => { for await (const event of iterator) events.push(event); })();
  over.catch(() => {});
  return { recording, abort, events, over, engine: engine.made.at(-1)! };
}
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('a recording coming in', () => {
  it('takes the sound in order, sends the words, and ends with the finished text', async () => {
    const { recording, events, over } = start();
    await turn();
    const dictation = engine.made[0];
    expect(dictation.model).toBe(MODEL);
    dictation.events.onLive!(true);
    takeSound({ recording, index: 0, sound: sound() }, 'phone');
    dictation.events.onText!('hello', 0); await turn();
    takeSound({ recording, index: 1, sound: sound() }, 'phone');
    dictation.events.onText!('hello there', 560); await turn();
    finishListening({ recording, samples: 3200 }, 'phone');
    expect(dictation).toMatchObject({ heard: 6400, finished: true });
    dictation.settle('Hello there.');
    await over;
    expect(events).toEqual([{ type: 'ready' }, { type: 'live', live: true }, { type: 'text', text: 'hello', since: 0 }, { type: 'text', text: 'hello there', since: 560 }, { type: 'done', text: 'Hello there.', since: 1_120 }]);
    // It's gone, so late sound has nowhere to go.
    expect(() => takeSound({ recording, index: 2, sound: sound() }, 'phone')).toThrow('has ended');
  });

  it('sends only the newest words to a connection that’s behind', async () => {
    const abort = new AbortController(); aborts.push(abort);
    const iterator = listen({ recording: randomUUID(), model: MODEL }, 'phone', abort.signal);
    await iterator.next();
    for (const [n, text] of ['a', 'a b', 'a b c'].entries()) engine.made[0].events.onText!(text, 560 * (n + 1));
    // Some of them were said that long ago.
    expect((await iterator.next()).value).toEqual({ type: 'text', text: 'a b c', since: 560 });
  });

  it('is dropped when its connection goes away, and says nothing more', async () => {
    const { recording, abort, events, over } = start();
    await turn();
    takeSound({ recording, index: 0, sound: sound() }, 'phone');
    abort.abort();
    engine.made[0].events.onText!('too late', 0);
    await over;
    expect(engine.made[0].cancelled).toBe(true);
    expect(events).toEqual([{ type: 'ready' }]);
    expect(() => finishListening({ recording, samples: 1600 }, 'phone')).toThrow('has ended');
  });

  it('belongs to the sign-in that started it', async () => {
    const { recording } = start('phone');
    await turn();
    expect(() => takeSound({ recording, index: 0, sound: sound() }, 'someone else')).toThrow('has ended');
    expect(() => finishListening({ recording, samples: 0 }, 'someone else')).toThrow('has ended');
    await expect(listen({ recording, model: MODEL }, 'someone else', undefined).next()).rejects.toThrow('already going');
    expect(engine.made[0].cancelled).toBe(false);
  });

  it('never takes a recording with a hole in it as whole', async () => {
    const { recording } = start();
    await turn();
    takeSound({ recording, index: 0, sound: sound() }, 'phone');
    expect(() => takeSound({ recording, index: 2, sound: sound() }, 'phone')).toThrow('missing');
    expect(() => takeSound({ recording, index: 0, sound: sound() }, 'phone')).toThrow('missing');
    expect(() => finishListening({ recording, samples: 9999 }, 'phone')).toThrow('missing');
    expect(engine.made[0].finished).toBe(false);
    finishListening({ recording, samples: 1600 }, 'phone');
    expect(() => takeSound({ recording, index: 1, sound: sound() }, 'phone')).toThrow('finished');
  });

  it('stops at the longest recording, and when no sound comes at all', async () => {
    vi.useFakeTimers();
    const long = start();
    await vi.advanceTimersByTimeAsync(0);
    const two = sound(32_000);
    let index = 0;
    for (; index < (MAX_RECORDING_SECONDS + 10) / 2; index++) takeSound({ recording: long.recording, index, sound: two }, 'phone');
    expect(() => takeSound({ recording: long.recording, index, sound: two }, 'phone')).toThrow('20 minutes');
    const quiet = start();
    await vi.advanceTimersByTimeAsync(66_000);
    await expect(quiet.over).rejects.toThrow('No sound has arrived');
  });

  it('passes on what went wrong', async () => {
    engine.refuse = new Error('Parakeet V3 isn’t downloaded.');
    await expect(start().over).rejects.toThrow('isn’t downloaded');
    engine.refuse = null;
    const { over } = start();
    await turn();
    engine.made[0].fail(new Error('Local speech stopped unexpectedly.'));
    await expect(over).rejects.toThrow('stopped unexpectedly');
  });

  it('refuses sound that isn’t sound', async () => {
    const recording = randomUUID();
    expect(voiceAudioSchema.safeParse({ recording, index: 0, sound: 'not base64!' }).success).toBe(false);
    expect(voiceAudioSchema.safeParse({ recording, index: 0, sound: sound(40_000) }).success).toBe(false);
    expect(voiceAudioSchema.safeParse({ recording, index: 0, sound: sound(32_000) }).success).toBe(true);
    start('phone', recording);
    await turn();
    expect(() => takeSound({ recording, index: 0, sound: Buffer.alloc(3).toString('base64') }, 'phone')).toThrow('16-bit');
  });
});
