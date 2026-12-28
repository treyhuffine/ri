/**
 * The microphone's life around the audio thread: what counts as losing it,
 * what doesn't, and that nothing leaves it on. The browser's parts are played
 * here. voice-path.browser.test.ts runs the real ones.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { canCapture, loadCapture, microphoneProblem, startCapture } from './capture';

class Track extends EventTarget {
  readyState: 'live' | 'ended' = 'live';
  muted = false;
  stop = vi.fn(() => { this.readyState = 'ended'; });
  become(change: Partial<Pick<Track, 'readyState' | 'muted'>>, event: string) { Object.assign(this, change); this.dispatchEvent(new Event(event)); }
}
class Context extends EventTarget {
  state = 'running';
  destination = {};
  audioWorklet = { addModule: vi.fn(async () => {}) };
  createMediaStreamSource = () => ({ connect: vi.fn() });
  resume = vi.fn(async () => {});
  close = vi.fn(async () => { this.state = 'closed'; });
  become(state: string) { this.state = state; this.dispatchEvent(new Event('statechange')); }
}
class Node extends EventTarget {
  port = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: vi.fn((message: unknown) => { if (answers && message === 'stop') { this.say(sound(9)); this.say('done'); } }) };
  connect = vi.fn();
  disconnect = vi.fn();
  say(data: unknown) { this.port.onmessage?.({ data }); }
}

let context: Context;
let node: Node;
let track: Track;
/** Whether the audio thread is there to answer. */
let answers: boolean;
let ask: ReturnType<typeof vi.fn>;
const lock = { release: vi.fn(async () => {}) };
const sound = (value: number) => new Int16Array([value]);
const mic = () => ({ getTracks: () => [track], getAudioTracks: () => [track] });

const heard: number[] = [];
const onLost = vi.fn();
const start = (signal = new AbortController().signal) => startCapture({ signal, onSound: (part) => heard.push(part[0]), onLost });
/** The microphone, the audio thread and the screen are all let go of. */
const expectReleased = () => {
  expect(track.stop).toHaveBeenCalled();
  expect(context.close).toHaveBeenCalledTimes(1);
};

beforeEach(() => {
  vi.useFakeTimers();
  heard.length = 0; onLost.mockReset(); lock.release.mockClear();
  track = new Track(); answers = true;
  ask = vi.fn(async () => mic());
  vi.stubGlobal('fetch', vi.fn(async () => new Response('code', { headers: { 'content-type': 'text/javascript' } })));
  vi.stubGlobal('AudioContext', function () { return (context = new Context()); });
  vi.stubGlobal('AudioWorkletNode', function () { return (node = new Node()); });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: ask }, wakeLock: { request: vi.fn(async () => lock) } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('knows a browser that can’t do it', () => {
  expect(canCapture()).toBe(true);
  vi.stubGlobal('navigator', {});
  expect(canCapture()).toBe(false);
});

it('has the audio thread’s code ready before anyone speaks, and fetches it once', async () => {
  const from = await loadCapture();
  expect(from).toMatch(/^blob:/);
  vi.mocked(fetch).mockClear();
  await start();
  expect(context.audioWorklet.addModule).toHaveBeenCalledWith(from);
  expect(fetch).not.toHaveBeenCalled();
});

it('still records when that code couldn’t be fetched ahead, and tries again next time', async () => {
  vi.resetModules();
  const fresh = await import('./capture');
  vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 502 }));
  await fresh.startCapture({ signal: new AbortController().signal, onSound: () => {}, onLost });
  expect(context.audioWorklet.addModule).toHaveBeenCalledWith('/voice/capture-worklet.js');
  await expect(fresh.loadCapture()).resolves.toMatch(/^blob:/);
});

it('hands over the sound, the last of it after Stop, then lets everything go', async () => {
  const capture = await start();
  node.say(sound(1)); node.say(sound(2));
  const stopped = capture.stop();
  // People press Stop as they say the last word.
  await vi.advanceTimersByTimeAsync(200);
  expect(node.port.postMessage).not.toHaveBeenCalled();
  node.say(sound(3));
  await vi.advanceTimersByTimeAsync(100);
  await stopped;
  expect(heard).toEqual([1, 2, 3, 9]);
  expectReleased();
  expect(lock.release).toHaveBeenCalledTimes(1);
  expect(onLost).not.toHaveBeenCalled();
});

it('hands over nothing once it’s canceled', async () => {
  const capture = await start();
  node.say(sound(1));
  capture.cancel();
  node.say(sound(2));
  expect(heard).toEqual([1]);
  expectReleased();
  capture.cancel();
  await capture.stop();
  expect(context.close).toHaveBeenCalledTimes(1);
});

it('says so once when the microphone is unplugged, and still ends with what it heard', async () => {
  const capture = await start();
  node.say(sound(1));
  track.become({ readyState: 'ended' }, 'ended');
  expect(onLost).toHaveBeenCalledTimes(1);
  const stopped = capture.stop();
  await vi.advanceTimersByTimeAsync(0);
  await stopped;
  expect(heard).toEqual([1, 9]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(onLost).toHaveBeenCalledTimes(1);
});

it('waits out a moment of silence, and not a call that takes the microphone', async () => {
  await start();
  track.become({ muted: true }, 'mute');
  await vi.advanceTimersByTimeAsync(2_900);
  track.become({ muted: false }, 'unmute');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(onLost).not.toHaveBeenCalled();
  track.become({ muted: true }, 'mute');
  await vi.advanceTimersByTimeAsync(3_100);
  expect(onLost).toHaveBeenCalledTimes(1);
});

it('starts sound again when a phone interrupts it, and gives up when it can’t', async () => {
  await start();
  context.become('interrupted');
  expect(context.resume).toHaveBeenCalledTimes(1);
  context.become('running');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(onLost).not.toHaveBeenCalled();
  context.become('suspended');
  await vi.advanceTimersByTimeAsync(3_100);
  expect(onLost).toHaveBeenCalledTimes(1);
});

it('says so when the audio thread fails, and doesn’t wait on it for long', async () => {
  answers = false;
  const capture = await start();
  node.dispatchEvent(new Event('processorerror'));
  expect(onLost).toHaveBeenCalledTimes(1);
  let over = false;
  void capture.stop().then(() => { over = true; });
  await vi.advanceTimersByTimeAsync(1_300);
  expect(over).toBe(true);
  expectReleased();
});

it('knows whether it has the end of what was said', async () => {
  for (const there of [true, false]) {
    track = new Track();
    answers = there;
    const stopped = (await start()).stop();
    await vi.advanceTimersByTimeAsync(1_300);
    expect(await stopped).toBe(there);
  }
});

it('listens for a last word after Stop, and not when someone is already speaking elsewhere', async () => {
  for (const now of [false, true]) {
    track = new Track();
    let over = false;
    void (await start()).stop(now).then(() => { over = true; });
    await vi.advanceTimersByTimeAsync(1);
    expect(over).toBe(now);
    await vi.advanceTimersByTimeAsync(300);
    expect(over).toBe(true);
  }
});

it('doesn’t begin with a microphone that went away while the audio thread was loading', async () => {
  track.readyState = 'ended';
  const problem = await start().catch((error: unknown) => error);
  expect(microphoneProblem(problem)).toContain('microphone');
  expect((problem as DOMException).name).toBe('NotReadableError');
  expectReleased();
});

it('leaves no microphone on when it’s canceled while the browser is still asking', async () => {
  let allow!: () => void;
  ask.mockReturnValue(new Promise((resolve) => { allow = () => resolve(mic()); }));
  const canceling = new AbortController();
  const starting = start(canceling.signal);
  const failed = expect(starting).rejects.toThrow();
  canceling.abort();
  expect(track.stop).not.toHaveBeenCalled();
  allow();
  await failed;
  expectReleased();
  expect(heard).toEqual([]);
});

it('leaves nothing open when the microphone is refused or the audio thread won’t load', async () => {
  ask.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
  const refused = await start().catch((error: unknown) => error);
  expect(microphoneProblem(refused)).toContain('isn’t allowed to use the microphone');
  expect(context.close).toHaveBeenCalledTimes(1);

  let load!: (error: Error) => void;
  vi.stubGlobal('AudioContext', function () {
    context = new Context();
    context.audioWorklet.addModule.mockReturnValue(new Promise<void>((_, reject) => { load = reject; }));
    return context;
  });
  const starting = start().catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(0);
  load(new Error('gone'));
  expect(microphoneProblem(await starting)).toContain('couldn’t be started');
  expectReleased();
});

it('names the problem in words a person can act on', () => {
  expect(microphoneProblem(new DOMException('', 'NotFoundError'))).toContain('No microphone was found');
  expect(microphoneProblem(new DOMException('', 'NotReadableError'))).toContain('in use by another app');
  expect(microphoneProblem('?')).toContain('Try again');
});
