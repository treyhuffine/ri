/**
 * A recording coming in from a browser while it's being made.
 *
 * It lives exactly as long as its subscription. When that ends for any reason
 * (Cancel, a closed tab, a lost connection) the recording here is dropped and
 * nothing it said goes anywhere. The browser still has the sound, and can send
 * it whole to `/api/transcribe` instead. Only the sign-in that started a
 * recording can add to it.
 */
import { TRPCError } from '@trpc/server';
import { managedSpeech } from '@/lib/stt/managed/manager';
import { processState } from '@/lib/process-state';
import type { Dictation } from '@/lib/stt/managed/recognizer';
import { MAX_RECORDING_SECONDS, VOICE_SAMPLE_RATE, type VoiceEvent } from './contract';

/** No sound for this long means the browser is gone or asleep. A quiet room still sends sound. */
const SILENT_MS = 60_000;
/** The browser ends a recording at the limit. This covers what was still on its way. */
const MAX_SAMPLES = (MAX_RECORDING_SECONDS + 10) * VOICE_SAMPLE_RATE;

interface Listening { owner: string; dictation: Dictation; next: number; samples: number; heardAt: number; finishing: boolean }
const listening = processState('voice-listening', () => new Map<string, Listening>());

function mine(recording: string, owner: string): Listening {
  const found = listening.get(recording);
  if (!found || found.owner !== owner) throw new TRPCError({ code: 'NOT_FOUND', message: 'That recording has ended.' });
  return found;
}

export async function* listen(input: { recording: string; model: string }, owner: string, signal: AbortSignal | undefined): AsyncGenerator<VoiceEvent> {
  if (listening.has(input.recording)) throw new TRPCError({ code: 'CONFLICT', message: 'That recording is already going.' });
  // Only the newest text matters, so a slow connection never builds up a line of old ones.
  let text: string | undefined;
  let live: boolean | undefined;
  let result: { text: string } | { error: Error } | undefined;
  let wake = () => {};
  const dictation = managedSpeech().listen(input.model, {
    onText: (words) => { text = words; wake(); },
    onLive: (now) => { live = now; wake(); },
  });
  const entry: Listening = { owner, dictation, next: 0, samples: 0, heardAt: Date.now(), finishing: false };
  listening.set(input.recording, entry);
  dictation.result.then((words) => { result = { text: words }; wake(); }, (error: Error) => { result ??= { error }; wake(); });
  const stop = () => { dictation.cancel(); wake(); };
  signal?.addEventListener('abort', stop, { once: true });
  const silence = setInterval(() => {
    if (!entry.finishing && Date.now() - entry.heardAt > SILENT_MS) { result ??= { error: new Error('No sound has arrived for a minute.') }; stop(); }
  }, 5_000);
  silence.unref();
  try {
    if (signal?.aborted) stop();
    yield { type: 'ready' };
    while (!signal?.aborted) {
      if (live !== undefined) { const now = live; live = undefined; yield { type: 'live', live: now }; continue; }
      if (result) {
        if ('error' in result) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: result.error.message, cause: result.error });
        yield { type: 'done', text: result.text };
        return;
      }
      if (text !== undefined) { const now = text; text = undefined; yield { type: 'text', text: now }; continue; }
      await new Promise<void>((resolve) => { wake = resolve; });
    }
  } finally {
    clearInterval(silence);
    signal?.removeEventListener('abort', stop);
    dictation.cancel();
    listening.delete(input.recording);
  }
}

/** Answers once the sound is taken, which is how the browser knows not to send faster than that. */
export function takeSound(input: { recording: string; index: number; sound: string }, owner: string): void {
  const entry = mine(input.recording, owner);
  if (entry.finishing) throw new TRPCError({ code: 'CONFLICT', message: 'That recording is finished.' });
  if (input.index !== entry.next) throw new TRPCError({ code: 'CONFLICT', message: 'Some of the recording is missing.' });
  const pcm = Buffer.from(input.sound, 'base64');
  if (!pcm.length || pcm.length % 2) throw new TRPCError({ code: 'BAD_REQUEST', message: 'That isn’t 16-bit sound.' });
  if (entry.samples + pcm.length / 2 > MAX_SAMPLES) throw new TRPCError({ code: 'PAYLOAD_TOO_LARGE', message: `A recording can be ${MAX_RECORDING_SECONDS / 60} minutes long.` });
  entry.next++;
  entry.samples += pcm.length / 2;
  entry.heardAt = Date.now();
  entry.dictation.push(pcm);
}

/** The recording is over. Its text comes as the subscription's last event. */
export function finishListening(input: { recording: string; samples: number }, owner: string): void {
  const entry = mine(input.recording, owner);
  if (input.samples !== entry.samples) throw new TRPCError({ code: 'CONFLICT', message: 'Some of the recording is missing.' });
  entry.finishing = true;
  void entry.dictation.finish().catch(() => {});
}

export function cancelListening(input: { recording: string }, owner: string): void {
  // Already over is what was wanted.
  const entry = listening.get(input.recording);
  if (entry?.owner === owner) entry.dictation.cancel();
}

/** Someone is about to speak, so have the model ready. */
export function prepareToListen(model: string): void { managedSpeech().prewarm(model); }
