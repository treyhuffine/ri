import { hasActiveInput, hasInputOnScreen } from '@/lib/client/active-input';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseHTML } from 'linkedom';
import { act, createElement, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVoiceInput, type UseVoiceInputReturn } from './use-voice-input';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const home = vi.hoisted(() => ({ personal: true }));
vi.mock('@/components/home/use-personal-services', () => ({ usePersonalServices: () => home.personal }));
const client = vi.hoisted(() => ({ get: vi.fn(), upload: vi.fn() }));
vi.mock('@/lib/api/client', () => ({ api: client, apiErrorText: (error: unknown) => (error as Error).message }));
/** The Home, for a recording that goes to it as it's made. */
const live = vi.hoisted(() => ({ on: null as null | { onData: (event: unknown) => void; onError: (error: unknown) => void }, model: '', sounds: 0, finished: 0, dropped: 0, prepared: [] as string[] }));
vi.mock('@/lib/trpc/client', () => ({
  trpc: { transcribe: { status: { queryKey: () => ['test-transcription-providers'] } }, userState: { list: { queryKey: () => ['test-user-state'] } } }, trpcClient: { transcribe: { status: { query: client.get } } },
  voiceTRPCClient: { voice: {
    listen: { subscribe: (input: { model: string }, on: typeof live.on) => { live.on = on; live.model = input.model; return { unsubscribe: () => { live.dropped++; } }; } },
    audio: { mutate: async () => { live.sounds++; } }, finish: { mutate: async () => { live.finished++; } },
    prepare: { mutate: async (input: { model: string }) => { live.prepared.push(input.model); } },
  } },
}));
const mic = vi.hoisted(() => ({ available: true, onSound: (_sound: Int16Array) => {}, onLost: () => {}, stopped: 0, cancelled: 0, refuse: null as Error | null, allowed: null as Promise<void> | null, ending: null as Promise<void> | null, whole: true, atOnce: false }));
vi.mock('@/lib/voice/capture', async (original) => ({
  ...await original<typeof import('@/lib/voice/capture')>(),
  canCapture: () => mic.available,
  startCapture: async (options: { onSound: typeof mic.onSound; onLost: typeof mic.onLost }) => {
    await mic.allowed;
    if (mic.refuse) throw mic.refuse;
    Object.assign(mic, options);
    return { stream: 'microphone', stop: async (now = false) => { mic.stopped++; mic.atOnce = now; await mic.ending; return mic.whole; }, cancel: () => { mic.cancelled++; } };
  },
}));
const user = vi.hoisted(() => ({ state: undefined as { voiceModel?: string } | undefined }));
vi.mock('@/hooks/use-user-state', () => ({ useUserState: () => ({ data: user.state }) }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

class Recorder {
  static all: Recorder[] = [];
  static isTypeSupported = () => true;
  state = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  onstop: (() => void) | null = null;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  constructor() { Recorder.all.push(this); }
  start() { this.state = 'recording'; }
  requestData() { this.ondataavailable?.({ data: new Blob(['recorded audio']) }); }
  stop() {
    this.state = 'inactive';
    queueMicrotask(() => { this.requestData(); this.onstop?.(); });
  }
}

/** The browser's speech recognition: results and its end arrive when the test says. */
class Recognition {
  static all: Recognition[] = [];
  continuous = false;
  interimResults = false;
  lang = '';
  aborted = false;
  onresult: ((event: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  private results: { 0: { transcript: string }; isFinal: boolean }[] = [];
  constructor() { Recognition.all.push(this); }
  onstart: (() => void) | null = null;
  static asking = false;
  start() { if (!Recognition.asking) this.onstart?.(); }
  stop() {}
  abort() { this.aborted = true; this.onerror?.({ error: 'aborted' }); this.onend?.(); }
  say(index: number, ...texts: string[]) {
    texts.forEach((transcript, offset) => { this.results[index + offset] = { 0: { transcript }, isFinal: true }; });
    this.onresult?.({ resultIndex: index, results: this.results });
  }
}

let root: Root | undefined;
/** Ri runs local speech itself, with these models downloaded. */
function managed(...models: string[]) {
  client.get.mockResolvedValue({ providers: { local: { available: models.length > 0, configured: true, managedModels: models }, groq: { available: true, configured: true } } });
}
/** The app's query cache, fresh for each test so a cached provider probe never carries over. */
let queries: QueryClient;
let voice: UseVoiceInputReturn;
let microphone: ReturnType<typeof vi.fn>;
let track: { stop: ReturnType<typeof vi.fn> };
const local = 'local/parakeet-tdt-0.6b-v3';
const groq = 'groq/whisper-large-v3-turbo';
const web = 'web/speech-recognition';

/** The drafts of chats that aren't on screen. */
const drafts = { full: false, saved: [] as string[], placed: '', save: (chat: string, text: string) => { if (!drafts.full) drafts.saved.push(`${chat}: ${text}`); return !drafts.full; } };
/** What each chat's box was ever given, on any render. */
const given = new Set<string>();
/** Each box on the page, by its chat. */
const boxes: Record<string, UseVoiceInputReturn> = {};
function Harness({ model = local, chat }: { model?: string; chat?: string }) {
  const value = useVoiceInput(model === 'none' ? undefined : model, chat, drafts.save, () => drafts.placed);
  useLayoutEffect(() => { voice = value; boxes[chat ?? ''] = value; if (value.transcript) given.add(`${chat}: ${value.transcript}`); });
  return null;
}

/** Lets answers from the home, and what React Query makes of them, arrive. */
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
async function mount(model = local, chat?: string) {
  root ??= createRoot(document.createElement('div'));
  await act(async () => { root!.render(createElement(QueryClientProvider, { client: queries }, createElement(Harness, { model, chat }))); });
  await settle();
}
/** A chat with Quick Capture over it, say: two boxes at once. */
async function mountTwo(model: string) {
  root ??= createRoot(document.createElement('div'));
  await act(async () => { root!.render(createElement(QueryClientProvider, { client: queries }, createElement(Harness, { model, chat: 'one' }), createElement(Harness, { model, chat: 'two' }))); });
  await settle();
}
async function start() { await act(async () => { voice.startRecording(); }); }
async function finish() {
  await act(async () => { voice.stopRecording(); await vi.advanceTimersByTimeAsync(500); });
}

beforeEach(() => {
  home.personal = true;
  user.state = {};
  Object.assign(live, { on: null, model: '', sounds: 0, finished: 0, dropped: 0, prepared: [] });
  Object.assign(mic, { available: true, stopped: 0, cancelled: 0, refuse: null, allowed: null, ending: null, whole: true, atOnce: false });
  toast.error.mockReset();
  toast.success.mockReset();
  Object.assign(drafts, { full: false, saved: [], placed: '' });
  Recognition.asking = false;
  given.clear();
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.useFakeTimers();
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>');
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('MediaRecorder', Recorder);
  Object.assign(window, { MediaRecorder: Recorder, isSecureContext: true, SpeechRecognition: vi.fn() });
  track = { stop: vi.fn() };
  microphone = vi.fn().mockResolvedValue({ getTracks: () => [track] });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: microphone } });
  Recorder.all = [];
  Recognition.all = [];
  client.get.mockReset().mockResolvedValue({ providers: {
    local: { available: true, configured: true }, groq: { available: true, configured: true }, web: { available: true, configured: true },
  } });
  client.upload.mockReset().mockResolvedValue({ text: 'recognized words' });
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('voice privacy and asynchronous lifecycle', () => {
  it('does not fall back to Groq or browser recognition when selected local is unavailable', async () => {
    client.get.mockResolvedValue({ providers: {
      local: { available: false, configured: true }, groq: { available: true, configured: true }, web: { available: true, configured: true },
    } });
    await mount();
    expect(voice.captureMode).toBeNull();
    expect(voice.provider).toBe('local');
    await start();
    expect(microphone).not.toHaveBeenCalled();
    expect(window.SpeechRecognition).not.toHaveBeenCalled();
  });

  it('tells a model that’s only missing from voice that can’t work here', async () => {
    const providers = (local: object) => client.get.mockResolvedValue({ providers: { local: { available: false, configured: true, ...local }, groq: { available: false, configured: false } } });
    providers({ setup: {} });
    await mount();
    expect(voice).toMatchObject({ captureMode: null, needsModel: true });
    await start();
    expect(microphone).not.toHaveBeenCalled();
    // No engine for this computer, or the person's own service is down: a download isn't what's missing.
    providers({ reason: 'Your own speech service isn’t answering.' });
    void queries.invalidateQueries({ queryKey: ['test-transcription-providers'] });
    await settle();
    expect(voice).toMatchObject({ captureMode: null, needsModel: false, unsupportedReason: 'Your own speech service isn’t answering.' });
    // Groq has no model to download either.
    providers({ setup: {} });
    await mount(groq);
    expect(voice).toMatchObject({ captureMode: null, needsModel: false });
  });

  it('says voice is ready when the microphone works, and not before', async () => {
    const english = 'local/parakeet-unified-en-0.6b';
    const providers = (local: object) => ({ providers: { local: { available: false, configured: true, setup: { phase: 'not-installed' }, ...local }, groq: { available: false, configured: false } } });
    const ask = () => { void queries.invalidateQueries({ queryKey: ['test-transcription-providers'] }); return settle(); };
    client.get.mockResolvedValue(providers({}));
    await mount(english);
    expect(voice.needsModel).toBe(true);
    // An answer that's lost on the way changes nothing.
    client.get.mockRejectedValueOnce(new Error('offline'));
    await ask();
    expect(voice).toMatchObject({ captureMode: null, needsModel: true });
    // An older one that comes late doesn't count.
    const late = deferred<unknown>();
    client.get.mockReturnValueOnce(late.promise);
    await act(async () => { void queries.invalidateQueries({ queryKey: ['test-transcription-providers'] }); });
    expect(toast.success).not.toHaveBeenCalled();
    client.get.mockResolvedValue(providers({ available: true, managedModels: [english] }));
    await ask();
    await act(async () => { late.resolve(providers({})); });
    expect(voice).toMatchObject({ captureMode: 'live', needsModel: false });
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it('knows at once when they choose a model that’s here', async () => {
    const english = 'local/parakeet-unified-en-0.6b';
    client.get.mockResolvedValue({ providers: { local: { available: true, configured: true, setup: { phase: 'installed' }, managedModels: [english] }, groq: { available: false, configured: false } } });
    await mount();
    expect(voice).toMatchObject({ captureMode: null, needsModel: true });
    await mount(english);
    expect(voice).toMatchObject({ captureMode: 'live', needsModel: false });
    expect(client.get).toHaveBeenCalledTimes(1);
  });

  it('says what’s wrong with the page before offering a download that wouldn’t help', async () => {
    client.get.mockResolvedValue({ providers: { local: { available: false, configured: true, setup: {} }, groq: { available: false, configured: false } } });
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: undefined });
    mic.available = false;
    await mount();
    expect(voice).toMatchObject({ captureMode: null, needsModel: false });
    expect(voice.unsupportedReason).toMatch(/HTTPS|audio recording/);
  });

  it('captures the selected provider when recording starts', async () => {
    await mount();
    await start();
    await mount(groq);
    await finish();
    expect((client.upload.mock.calls[0][1] as FormData).get('voiceModel')).toBe(local);
    expect(voice.transcript).toBe('recognized words');
    expect(hasActiveInput()).toBe(false);
  });

  it('never records for a model that isn’t downloaded', async () => {
    managed(local);
    await mount('local/parakeet-unified-en-0.6b');
    expect(voice.captureMode).toBeNull();
    expect(voice.unsupportedReason).toContain('Parakeet Unified English isn’t downloaded');
    await start();
    expect(microphone).not.toHaveBeenCalled();
  });

  it('keeps a recording that couldn’t be sent, and tries it again only when asked', async () => {
    client.upload.mockRejectedValueOnce(new Error('Groq error 500'));
    await mount(groq); await start(); await finish();
    expect(voice.failed).toBe('Groq error 500');
    expect(voice.transcript).toBe('');
    expect(voice.isTranscribing).toBe(false);
    expect(hasActiveInput()).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(client.upload).toHaveBeenCalledTimes(1);
    // Nothing new starts over the one that's kept.
    await start();
    expect(microphone).toHaveBeenCalledTimes(1);
    await act(async () => { voice.retryRecording(); });
    expect(client.upload).toHaveBeenCalledTimes(2);
    const [first, second] = client.upload.mock.calls.map((call) => (call[1] as FormData).get('file') as File);
    expect(second.size).toBe(first.size);
    expect(voice).toMatchObject({ failed: null, transcript: 'recognized words', transcriptComplete: false });
    expect(hasActiveInput()).toBe(false);
  });

  it('lets go of a recording that couldn’t be sent when it’s discarded', async () => {
    client.upload.mockRejectedValueOnce(new Error('offline'));
    await mount(groq); await start(); await finish();
    await act(async () => { voice.cancelRecording(); });
    expect(voice.failed).toBeNull();
    expect(hasActiveInput()).toBe(false);
    await act(async () => { voice.retryRecording(); });
    expect(client.upload).toHaveBeenCalledTimes(1);
  });

  it('cancels an upload and ignores its late result while another recording runs', async () => {
    const result = deferred<{ text: string }>();
    client.upload.mockReturnValueOnce(result.promise);
    await mount(); await start(); await finish();
    expect(voice.isTranscribing).toBe(true);
    const signal = client.upload.mock.calls[0][2].signal as AbortSignal;
    await act(async () => { voice.cancelRecording(); });
    expect(signal.aborted).toBe(true);
    expect(voice.isTranscribing).toBe(false);
    await start();
    await act(async () => { result.resolve({ text: 'canceled transcript' }); });
    expect(voice.transcript).toBe('');
    expect(voice.isRecording).toBe(true);
    expect(hasActiveInput()).toBe(true);
  });

  it('reads as transcribing from Stop, through the recorder flush and a slow answer', async () => {
    const result = deferred<{ text: string }>();
    client.upload.mockReturnValueOnce(result.promise);
    await mount(groq); await start();
    await act(async () => { voice.stopRecording(); });
    expect(voice.isRecording).toBe(false);
    expect(voice.isTranscribing).toBe(true);
    expect(client.upload).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(client.upload).toHaveBeenCalledTimes(1);
    expect(voice.isTranscribing).toBe(true);
    expect(voice.transcript).toBe('');
    await act(async () => { result.resolve({ text: 'the whole thing' }); });
    expect(voice.isTranscribing).toBe(false);
    expect(voice.transcript).toBe('the whole thing');
    expect(hasActiveInput()).toBe(false);
  });

  it('does not upload when canceled during the recorder stop delay', async () => {
    await mount(); await start();
    await act(async () => { voice.stopRecording(); voice.cancelRecording(); await vi.advanceTimersByTimeAsync(500); });
    expect(client.upload).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
    expect(hasActiveInput()).toBe(false);
  });

  it('stops recording on unmount without uploading its final data event', async () => {
    await mount(); await start();
    expect(hasActiveInput()).toBe(true);
    await act(async () => { root!.unmount(); root = undefined; });
    expect(client.upload).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
    expect(Recorder.all[0].state).toBe('inactive');
    expect(hasActiveInput()).toBe(false);
  });

  it('finishes a recording for a chat left right after Stop', async () => {
    await mount(groq, 'one'); await start();
    await act(async () => { voice.stopRecording(); });
    await mount(groq, 'two');
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(track.stop).toHaveBeenCalled();
    expect(drafts.saved).toEqual(['one: recognized words']);
    expect(hasActiveInput()).toBe(false);
  });

  it('ends a recording when its chat is left, and keeps what was said in that chat', async () => {
    await mount(groq, 'one'); await start();
    await mount(groq, 'two');
    expect(voice).toMatchObject({ isRecording: false, isTranscribing: false, stream: null });
    expect(hasActiveInput()).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(track.stop).toHaveBeenCalled();
    expect(drafts.saved).toEqual(['one: recognized words']);
    expect(hasActiveInput()).toBe(false);
  });

  it('records nothing until it knows what there is, and then only for the model that’s chosen', async () => {
    const answer = deferred<unknown>();
    client.get.mockReturnValue(answer.promise);
    await mount();
    expect(voice).toMatchObject({ captureMode: null, isSupported: false, unsupportedReason: null });
    await start();
    expect(voice.isRecording).toBe(false);
    expect(microphone).not.toHaveBeenCalled();
    answer.resolve({ providers: { local: { available: true, configured: true, managedModels: [local] }, groq: { available: true, configured: true } } });
    await settle();
    expect(voice.captureMode).toBe('live');
    // The model in Ri never hears what's said after they chose Groq.
    await mount(groq);
    expect(voice.captureMode).toBe('media-recorder');
    await start(); await finish();
    expect((client.upload.mock.calls[0][1] as FormData).get('voiceModel')).toBe(groq);
    expect(live.on).toBeNull();
  });

  it('records nothing until it knows what the person chose', async () => {
    const english = 'local/parakeet-unified-en-0.6b';
    managed(english, local);
    user.state = undefined;
    await mount('none');
    expect(voice).toMatchObject({ captureMode: null, needsModel: false, unsupportedReason: null });
    await start();
    expect(voice.isRecording).toBe(false);
    user.state = { voiceModel: english };
    await mount('none'); await start();
    expect(live.model).toBe(english);
  });

  it('aborts transcription on unmount', async () => {
    const result = deferred<{ text: string }>();
    client.upload.mockReturnValueOnce(result.promise);
    await mount(); await start(); await finish();
    const signal = client.upload.mock.calls[0][2].signal as AbortSignal;
    await act(async () => { root!.unmount(); root = undefined; });
    expect(signal.aborted).toBe(true);
    await act(async () => { result.resolve({ text: 'late transcript' }); });
    expect(hasActiveInput()).toBe(false);
  });

  it('discards late microphone permission results after cancellation', async () => {
    const pending = deferred<{ getTracks: () => { stop: ReturnType<typeof vi.fn> }[] }>();
    microphone.mockReturnValueOnce(pending.promise);
    await mount(); await start();
    await act(async () => { voice.cancelRecording(); });
    await act(async () => { pending.resolve({ getTracks: () => [track] }); });
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(Recorder.all).toHaveLength(0);
    expect(voice.isRecording).toBe(false);
  });

  it('refreshes availability after managed speech changes without reloading', async () => {
    const providers = {
      local: { available: false, configured: true }, groq: { available: true, configured: true }, web: { available: false, configured: false },
    };
    client.get.mockResolvedValueOnce({ providers });
    await mount();
    expect(voice.captureMode).toBeNull();
    expect(voice.providerStatus?.web.available).toBe(true);
    void queries.invalidateQueries({ queryKey: ['test-transcription-providers'] });
    await settle();
    expect(voice.captureMode).toBe('media-recorder');
  });
});

describe('a model in Ri', () => {
  const english = 'local/parakeet-unified-en-0.6b';
  const say = (event: unknown) => act(async () => { live.on!.onData(event); });
  beforeEach(() => { managed(english, local); });

  it('doesn’t call it recording until the microphone is on', async () => {
    const asking = deferred<void>();
    mic.allowed = asking.promise;
    await mount(english); await start();
    expect(voice).toMatchObject({ isRecording: true, isStarting: true, wordsLater: null, stream: null });
    mic.allowed = null;
    await act(async () => { asking.resolve(); });
    expect(voice).toMatchObject({ isRecording: true, isStarting: false, stream: 'microphone' });
  });

  it('shows words as they come, then the finished text once, and never records a file', async () => {
    await mount(english);
    expect(voice.captureMode).toBe('live');
    await start();
    expect(live.model).toBe(english);
    expect(voice).toMatchObject({ isRecording: true, live: null, wordsLater: null, stream: 'microphone' });
    expect(hasActiveInput()).toBe(true);
    await say({ type: 'ready' }); await say({ type: 'live', live: true });
    await act(async () => { mic.onSound(new Int16Array(1600)); });
    expect(live.sounds).toBe(1);
    await say({ type: 'text', text: 'call the', since: 200 });
    expect(voice).toMatchObject({ live: true, wordsLater: null, liveText: 'call the', transcript: '' });
    // By the clock, so what was typed meanwhile can go after it.
    expect(voice.wordsSince).toBeGreaterThan(Date.now() - 1000);
    await act(async () => { voice.stopRecording(); });
    expect(voice).toMatchObject({ isRecording: false, isTranscribing: true, liveText: 'call the', stream: null });
    expect([mic.stopped, live.finished]).toEqual([1, 1]);
    await say({ type: 'done', text: 'Call the dentist.' });
    expect(voice).toMatchObject({ isTranscribing: false, liveText: '', transcript: 'Call the dentist.', transcriptComplete: true });
    expect(Recorder.all).toHaveLength(0);
    expect(client.upload).not.toHaveBeenCalled();
    expect(hasActiveInput()).toBe(false);
  });

  it('uses a downloaded model when none was chosen, and a chosen one always', async () => {
    managed(english);
    await mount('none');
    await start();
    expect(live.model).toBe(english);
    await act(async () => { voice.cancelRecording(); });
    user.state = { voiceModel: local };
    await mount('none');
    expect(voice.captureMode).toBeNull();
    expect(voice.unsupportedReason).toContain('Parakeet V3 isn’t downloaded');
  });

  it('says nothing after Cancel, while recording and while finishing', async () => {
    await mount(english); await start();
    await say({ type: 'ready' }); await say({ type: 'text', text: 'never' });
    const first = live.on!;
    await act(async () => { voice.cancelRecording(); });
    expect(voice).toMatchObject({ isRecording: false, liveText: '', transcript: '' });
    expect([mic.cancelled, live.dropped]).toEqual([1, 1]);
    await start(); await say({ type: 'ready' });
    await act(async () => { first.onData({ type: 'text', text: 'late' }); first.onData({ type: 'done', text: 'late' }); });
    expect(voice).toMatchObject({ isRecording: true, liveText: '', transcript: '' });
    await act(async () => { voice.stopRecording(); });
    await act(async () => { voice.cancelRecording(); });
    await say({ type: 'done', text: 'late' });
    expect(voice).toMatchObject({ isTranscribing: false, transcript: '', failed: null });
    expect(hasActiveInput()).toBe(false);
  });

  it('carries on when the connection is lost, and sends the recording when it’s over', async () => {
    await mount(english); await start(); await say({ type: 'ready' }); await say({ type: 'live', live: true });
    await say({ type: 'text', text: 'call the' });
    await act(async () => { mic.onSound(new Int16Array(1600)); live.on!.onError(new Error('closed')); });
    expect(voice).toMatchObject({ isRecording: true, live: false, liveText: 'call the', wordsLater: 'Still recording. The rest of your words come when you stop.', error: null });
    await act(async () => { voice.stopRecording(); });
    expect(voice.wordsLater).toBeNull();
    expect((client.upload.mock.calls[0][1] as FormData).get('voiceModel')).toBe(english);
    expect(((client.upload.mock.calls[0][1] as FormData).get('file') as File).size).toBe(44 + 3200);
    expect(voice).toMatchObject({ transcript: 'recognized words', transcriptComplete: true });
  });

  it('stops at once when the Home can’t transcribe, and keeps what was said', async () => {
    await mount(english); await start(); await say({ type: 'ready' });
    await act(async () => { mic.onSound(new Int16Array(1600)); live.on!.onError(Object.assign(new Error('The local speech model is damaged.'), { data: { code: 'INTERNAL_SERVER_ERROR' } })); });
    expect(voice).toMatchObject({ isRecording: false, isTranscribing: false, failed: 'The local speech model is damaged.' });
    expect(mic.cancelled).toBe(1);
    client.upload.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => { voice.retryRecording(); });
    expect(voice.failed).toBe('Ri couldn’t be reached.');
    await act(async () => { voice.retryRecording(); });
    expect(voice).toMatchObject({ failed: null, transcript: 'recognized words', transcriptComplete: false });
  });

  it('ends by itself when the microphone goes away, without counting it as finished', async () => {
    await mount(english); await start(); await say({ type: 'ready' });
    await act(async () => { mic.onLost(); });
    await say({ type: 'done', text: 'half a thought' });
    expect(voice).toMatchObject({ transcript: 'half a thought', transcriptComplete: false, error: expect.stringContaining('microphone stopped') });
    // Taking the words doesn't take the reason with them.
    await act(async () => { voice.clearTranscript(); });
    expect(voice).toMatchObject({ transcript: '', error: expect.stringContaining('microphone stopped') });
    await act(async () => { voice.clearError(); });
    expect(voice.error).toBeNull();
  });

  it('warns a minute before the longest recording, then ends it', async () => {
    await mount(english); await start(); await say({ type: 'ready' });
    await act(async () => { await vi.advanceTimersByTimeAsync(19 * 60_000); });
    expect(voice).toMatchObject({ nearLimit: true, isRecording: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await say({ type: 'done', text: 'so much' });
    expect(voice).toMatchObject({ nearLimit: false, isRecording: false, transcript: 'so much', transcriptComplete: false, error: expect.stringContaining('20 minutes') });
  });

  it('turns the microphone off when the recording can’t begin', async () => {
    const { voiceTRPCClient } = await import('@/lib/trpc/client');
    const listen = vi.spyOn(voiceTRPCClient.voice.listen, 'subscribe').mockImplementation(() => { throw new Error('no'); });
    await mount(english); await start();
    expect(voice).toMatchObject({ isRecording: false, error: expect.any(String) });
    expect(mic.cancelled).toBe(1);
    listen.mockRestore();
  });

  it('keeps a finished recording for the chat it was said in', async () => {
    await mount(english, 'one'); await start(); await say({ type: 'ready' });
    client.upload.mockRejectedValueOnce(new Error('Groq error 500'));
    await act(async () => { mic.onSound(new Int16Array(1600)); live.on!.onError(new Error('closed')); voice.stopRecording(); });
    expect(voice.failed).toBe('Groq error 500');
    await mount(english, 'two');
    expect(voice).toMatchObject({ failed: null, isTranscribing: false, error: null });
    // It would still go with the page, so closing that asks first.
    expect(hasActiveInput()).toBe(true);
    // Hiding the window loses nothing, and there's nothing on screen to finish.
    expect(hasInputOnScreen()).toBe(false);
    await start(); await say({ type: 'ready' });
    // Back again, even after the box was closed. What was being said in the other chat is over, and stays there.
    await act(async () => { root!.unmount(); root = undefined; });
    await say({ type: 'done', text: 'over there' });
    expect(drafts.saved).toEqual(['two: over there']);
    await mount(english, 'one');
    expect(voice).toMatchObject({ failed: 'Groq error 500', isRecording: false });
    await act(async () => { voice.retryRecording(); });
    expect(((client.upload.mock.calls.at(-1)![1] as FormData).get('file') as File).size).toBe(44 + 3200);
    expect(voice).toMatchObject({ failed: null, transcript: 'recognized words', transcriptComplete: false });
    await act(async () => { voice.clearTranscript(); });
    await mount(english, 'two');
    expect(voice).toMatchObject({ failed: null, transcript: '' });
    expect(hasActiveInput()).toBe(false);
  });

  it('turns the microphone off when its chat is left, and puts every word in that chat’s draft', async () => {
    const lastSound = deferred<void>(); mic.ending = lastSound.promise;
    await mount(english, 'one'); await start(); await say({ type: 'ready' }); await say({ type: 'live', live: true });
    await say({ type: 'text', text: 'I was just' });
    await mount(english, 'two');
    expect([mic.stopped, mic.cancelled]).toEqual([1, 0]);
    expect(voice).toMatchObject({ isRecording: false, isTranscribing: false, liveText: '', stream: null, error: null });
    await act(async () => { lastSound.resolve(); });
    expect(live.finished).toBe(1);
    await say({ type: 'done', text: 'I was just saying.' });
    expect(drafts.saved).toEqual(['one: I was just saying.']);
    expect([...given]).toEqual([]);
    expect(hasActiveInput()).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('adds only the rest to a draft that has the words so far', async () => {
    await mount(english, 'one'); await start(); await say({ type: 'ready' }); await say({ type: 'live', live: true });
    await say({ type: 'text', text: 'I was just' });
    drafts.placed = 'I was just';
    await mount(english, 'two');
    await act(async () => {});
    await say({ type: 'done', text: 'I was just saying.' });
    expect(drafts.saved).toEqual(['one: saying.']);
    expect(hasActiveInput()).toBe(false);
    // Nothing more to say, so nothing to add.
    drafts.placed = '';
    await start(); await say({ type: 'ready' }); await say({ type: 'text', text: 'over here' });
    drafts.placed = 'over here';
    await mount(english, 'one');
    await act(async () => {});
    await say({ type: 'done', text: 'Over here.' });
    expect(drafts.saved).toEqual(['one: saying.']);
    expect(hasActiveInput()).toBe(false);
  });

  it('adds only the rest when they’re back before it’s there, however often they went', async () => {
    await mount(english, 'one'); await start(); await say({ type: 'ready' });
    await say({ type: 'text', text: 'I was just' });
    drafts.placed = 'I was just';
    await mount(english, 'two');
    drafts.placed = '';
    for (const chat of ['one', 'two', 'one']) await mount(english, chat);
    await say({ type: 'done', text: 'I was just saying.' });
    expect(voice).toMatchObject({ transcript: 'saying.', transcriptComplete: false });
    expect(drafts.saved).toEqual([]);
  });

  it('says whether some of a recording that failed is there already', async () => {
    client.upload.mockRejectedValue(new Error('Groq error 500'));
    for (const [seen, partly] of [['pay the', true], ['', false]] as const) {
      await mount(english, 'one'); await start(); await say({ type: 'ready' });
      if (seen) await say({ type: 'text', text: seen });
      await act(async () => { mic.onSound(new Int16Array(1600)); live.on!.onError(new Error('closed')); voice.stopRecording(); });
      expect(voice).toMatchObject({ failed: 'Groq error 500', failedPartly: partly });
      await mount(english, 'two');
      await mount(english, 'one');
      expect(voice).toMatchObject({ failed: 'Groq error 500', failedPartly: partly });
      await act(async () => { voice.cancelRecording(); });
    }
  });

  it('says so when what was said in a chat that’s been left can’t be had, and still has it there', async () => {
    await mount(english, 'one'); await start(); await say({ type: 'ready' });
    client.upload.mockRejectedValueOnce(new Error('Speech recognition is busy.'));
    await act(async () => { mic.onSound(new Int16Array(1600)); live.on!.onError(new Error('closed')); });
    await mount(english, 'two');
    await act(async () => {});
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error.mock.calls[0][0]).toContain('another chat');
    expect(hasActiveInput()).toBe(true);
    await mount(english, 'one');
    expect(voice.failed).toBe('Speech recognition is busy.');
    await act(async () => { voice.retryRecording(); });
    expect(voice).toMatchObject({ failed: null, transcript: 'recognized words', transcriptComplete: false });
    expect(hasActiveInput()).toBe(false);
  });

  it('listens for one box at a time, and each keeps its own words', async () => {
    await mountTwo(english);
    await act(async () => { boxes.one.startRecording(); });
    const first = live.on!;
    await act(async () => { first.onData({ type: 'ready' }); first.onData({ type: 'live', live: true }); first.onData({ type: 'text', text: 'the first' }); });
    await act(async () => { boxes.two.startRecording(); });
    // At once: what's said from here on is for the second one.
    expect([mic.stopped, mic.atOnce]).toEqual([1, true]);
    expect(boxes.one).toMatchObject({ isRecording: false, isTranscribing: true });
    expect(boxes.two).toMatchObject({ isRecording: true, liveText: '' });
    await act(async () => { first.onData({ type: 'done', text: 'the first thought' }); });
    // Nobody pressed Stop here, so it's to be read before it's sent.
    expect(boxes.one).toMatchObject({ transcript: 'the first thought', transcriptComplete: false, error: expect.stringContaining('somewhere else') });
    await act(async () => { boxes.two.stopRecording(); });
    await say({ type: 'done', text: 'the second' });
    expect(boxes.two).toMatchObject({ transcript: 'the second', transcriptComplete: true, error: null });
    expect(boxes.one.transcript).toBe('the first thought');
    expect(hasActiveInput()).toBe(false);
  });

  it('gives the microphone to the box that asked last, even while the browser is still asking', async () => {
    const asking = deferred<void>(); mic.allowed = asking.promise;
    await mountTwo(english);
    await act(async () => { boxes.one.startRecording(); });
    await act(async () => { boxes.two.startRecording(); });
    await act(async () => { asking.resolve(); });
    expect(boxes.one).toMatchObject({ isRecording: false, error: null, stream: null });
    expect(boxes.two).toMatchObject({ isRecording: true, isStarting: false });
    expect(mic.cancelled).toBe(1);
    await act(async () => { boxes.two.cancelRecording(); });
  });

  it('leaves sending to the person when the end of the recording may be missing', async () => {
    mic.whole = false;
    await mount(english); await start(); await say({ type: 'ready' });
    await act(async () => { voice.stopRecording(); });
    await say({ type: 'done', text: 'pay the invoice, but not' });
    expect(voice).toMatchObject({ transcript: 'pay the invoice, but not', transcriptComplete: false, error: expect.stringContaining('may be missing') });
  });

  it('keeps the words that were on screen when all of it reads as silence, for the person to read', async () => {
    await mount(english); await start(); await say({ type: 'ready' });
    await say({ type: 'text', text: 'pay the' });
    await act(async () => { voice.stopRecording(); });
    expect(mic.atOnce).toBe(false);
    await say({ type: 'done', text: '' });
    expect(voice).toMatchObject({ transcript: 'pay the', transcriptComplete: false, error: expect.stringContaining('may be missing') });
  });

  it('puts the words in the draft of a chat left right after Stop, and holds nothing up', async () => {
    const lastSound = deferred<void>(); mic.ending = lastSound.promise;
    await mount(english, 'one'); await start(); await say({ type: 'ready' });
    await act(async () => { mic.onSound(new Int16Array(1600)); voice.stopRecording(); });
    // Gone before the microphone has handed over the end of it.
    await mount(english, 'two');
    expect(voice).toMatchObject({ isTranscribing: false, transcript: '' });
    await act(async () => { mic.onSound(new Int16Array(1600)); lastSound.resolve(); });
    expect(hasActiveInput()).toBe(true);
    await say({ type: 'done', text: 'every last word' });
    expect(drafts.saved).toEqual(['one: every last word']);
    expect(hasActiveInput()).toBe(false);
    expect(client.upload).not.toHaveBeenCalled();
    await mount(english, 'one');
    expect(voice).toMatchObject({ transcript: '', isTranscribing: false, failed: null });
  });

  it('takes up where it was in a chat that’s come back to, however often', async () => {
    await mount(english, 'one'); await start(); await say({ type: 'ready' });
    await act(async () => { mic.onSound(new Int16Array(1600)); voice.stopRecording(); });
    for (let visit = 0; visit < 3; visit++) {
      await mount(english, 'two');
      await mount(english, 'one');
      expect(voice.isTranscribing).toBe(true);
    }
    await say({ type: 'done', text: 'said once' });
    // They've been elsewhere, so it's theirs to read before it goes.
    expect(voice).toMatchObject({ transcript: 'said once', transcriptComplete: false, isTranscribing: false });
    expect(client.upload).not.toHaveBeenCalled();
    expect(drafts.saved).toEqual([]);
    expect(hasActiveInput()).toBe(false);
  });

  it('holds on to words that couldn’t be saved until their chat is back', async () => {
    drafts.full = true;
    await mount(english, 'one'); await start(); await say({ type: 'ready' });
    await act(async () => { voice.stopRecording(); });
    await mount(english, 'two');
    await say({ type: 'done', text: 'still here' });
    expect(hasActiveInput()).toBe(true);
    await mount(english, 'one');
    expect(voice).toMatchObject({ transcript: 'still here', transcriptComplete: false });
    expect(hasActiveInput()).toBe(false);
  });

  it('never gives words to the chat the box is just moving to', async () => {
    await mount(english, 'one'); await start(); await say({ type: 'ready' });
    await act(async () => { voice.stopRecording(); });
    // They arrive with the move, in one go.
    await act(async () => {
      live.on!.onData({ type: 'done', text: 'for the first chat' });
      await Promise.resolve();
      root!.render(createElement(QueryClientProvider, { client: queries }, createElement(Harness, { model: english, chat: 'two' })));
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect([...given]).toEqual([]);
    expect(drafts.saved).toEqual(['one: for the first chat']);
    expect(hasActiveInput()).toBe(false);
  });

  it('forgets why a recording ended once the box moves on', async () => {
    await mount(english, 'one'); await start(); await say({ type: 'ready' });
    await act(async () => { mic.onLost(); });
    await say({ type: 'done', text: 'half a thought' });
    await act(async () => { voice.clearTranscript(); });
    expect(voice.error).toContain('microphone stopped');
    await mount(english, 'two');
    expect(voice.error).toBeNull();
  });

  it('says what to do about the microphone', async () => {
    mic.refuse = Object.assign(new Error('no'), { name: 'NotAllowedError' });
    await mount(english); await start();
    expect(voice).toMatchObject({ isRecording: false, error: expect.stringContaining('Allow it for this site') });
    expect(live.on).toBeNull();
  });

  it('says so when nothing was heard', async () => {
    await mount(english); await start(); await say({ type: 'ready' });
    await act(async () => { voice.stopRecording(); });
    await say({ type: 'done', text: '' });
    expect(voice).toMatchObject({ transcript: '', failed: null, error: expect.stringContaining('No words were heard') });
  });

  it('gets the model ready before the first word, and not again every time the pointer passes', async () => {
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await mount(english);
    await act(async () => { voice.prepare(); voice.prepare(); });
    expect(live.prepared).toEqual([english]);
    await mount(groq);
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await act(async () => { voice.prepare(); });
    expect(live.prepared).toEqual([english]);
  });

  it('records a file for it in a browser without an audio thread', async () => {
    mic.available = false;
    await mount(english);
    expect(voice.captureMode).toBe('media-recorder');
    await start(); await finish();
    expect(voice.transcript).toBe('recognized words');
  });
});

describe('browser speech', () => {
  beforeEach(() => { Object.assign(window, { SpeechRecognition: Recognition }); });
  const recognition = () => Recognition.all.at(-1)!;

  it('holds results until recognition ends, then publishes the whole transcript once', async () => {
    await mount(web); await start();
    expect(voice.isRecording).toBe(true);
    await act(async () => { recognition().say(0, 'buy milk'); });
    expect(voice.transcript).toBe('');
    await act(async () => { voice.stopRecording(); });
    expect(voice.isRecording).toBe(false);
    expect(voice.isTranscribing).toBe(true);
    // Its last words come after Stop, and a settled result can be delivered again.
    await act(async () => { recognition().say(0, 'buy milk', ' and eggs '); });
    expect(voice.transcript).toBe('');
    await act(async () => { recognition().onend?.(); });
    expect(voice.isTranscribing).toBe(false);
    expect(voice).toMatchObject({ transcript: 'buy milk and eggs', transcriptComplete: true, error: null });
    expect(hasActiveInput()).toBe(false);
  });

  it('ends at the longest a recording can be, like any other', async () => {
    await mount(web); await start();
    await act(async () => { recognition().say(0, 'so much'); await vi.advanceTimersByTimeAsync(19 * 60_000); });
    expect(voice).toMatchObject({ nearLimit: true, isRecording: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); recognition().onend?.(); });
    expect(voice).toMatchObject({ nearLimit: false, isRecording: false, transcript: 'so much', transcriptComplete: false, error: expect.stringContaining('20 minutes') });
  });

  it('isn’t recording while the browser asks for the microphone', async () => {
    Recognition.asking = true;
    await mount(web); await start();
    expect(voice).toMatchObject({ isStarting: true, wordsLater: null });
    await act(async () => { recognition().onstart?.(); });
    expect(voice).toMatchObject({ isStarting: false, isRecording: true, wordsLater: 'Recording. Your words come when you stop.' });
  });

  it('keeps the browser’s last results for a chat left right after Stop', async () => {
    await mount(web, 'one'); await start();
    await act(async () => { recognition().say(0, 'buy milk'); voice.stopRecording(); });
    await mount(web, 'two');
    await act(async () => { recognition().say(1, 'and eggs'); recognition().onend?.(); });
    expect(drafts.saved).toEqual(['one: buy milk and eggs']);
  });

  it('stops listening when its chat is left, and keeps what was said there', async () => {
    await mount(web, 'one'); await start();
    await act(async () => { recognition().say(0, 'buy milk'); });
    await mount(web, 'two');
    expect(recognition().aborted).toBe(false);
    await act(async () => { recognition().say(1, 'and eggs'); recognition().onend?.(); });
    expect(drafts.saved).toEqual(['one: buy milk and eggs']);
  });

  it('publishes what was heard when recognition ends on its own', async () => {
    await mount(web); await start();
    await act(async () => { recognition().say(0, 'a long pause'); recognition().onend?.(); });
    expect(voice.isRecording).toBe(false);
    // The browser gave up on a pause. The person isn't done until they say so.
    expect(voice).toMatchObject({ transcript: 'a long pause', transcriptComplete: false, error: expect.stringContaining('stopped listening') });
  });

  it('publishes nothing when canceled after Stop, even if results arrive late', async () => {
    await mount(web); await start();
    const canceled = recognition();
    await act(async () => { canceled.say(0, 'never mind'); voice.stopRecording(); });
    await act(async () => { voice.cancelRecording(); });
    expect(canceled.aborted).toBe(true);
    expect(voice.isTranscribing).toBe(false);
    await act(async () => { canceled.say(1, 'late words'); canceled.onend?.(); });
    expect(voice.transcript).toBe('');
    expect(hasActiveInput()).toBe(false);
  });

  it('keeps what was heard before recognition failed, for the person to read', async () => {
    await mount(web); await start();
    await act(async () => { recognition().say(0, 'half a'); const failed = recognition(); failed.onerror?.({ error: 'network' }); failed.onend?.(); });
    expect(voice).toMatchObject({ transcript: 'half a', transcriptComplete: false, error: 'Your browser couldn’t reach its speech service. What you said until then is here.' });
    expect(voice.isRecording || voice.isTranscribing).toBe(false);
    // After Stop as well: the end of it may be missing.
    await act(async () => { voice.clearTranscript(); }); await start();
    await act(async () => { recognition().say(0, 'and then'); voice.stopRecording(); recognition().onerror?.({ error: 'network' }); });
    expect(voice).toMatchObject({ transcript: 'and then', transcriptComplete: false });
  });

  it('says why when nothing was heard', async () => {
    await mount(web);
    for (const [error, why] of [['not-allowed', 'isn’t allowed to use the microphone'], ['no-speech', 'No words were heard'], ['bad-grammar', 'stopped working']]) {
      await start();
      await act(async () => { recognition().onerror?.({ error }); });
      expect(voice).toMatchObject({ transcript: '', error: expect.stringContaining(why) });
    }
  });
});

it('uses browser speech in a Team without probing or repairing the host provider', async () => {
  home.personal = false;
  await mount();
  expect(voice.provider).toBe('web');
  expect(voice.captureMode).toBe('web-speech');
  expect(client.get).not.toHaveBeenCalled();
  await act(async () => { root!.unmount(); root = undefined; });
  delete window.SpeechRecognition;
  await mount();
  expect(voice.captureMode).toBeNull();
  expect(voice.unsupportedReason).toContain('browser with speech recognition support');
  expect(voice.unsupportedReason).not.toMatch(/Parakeet|Groq|another provider/);
});
