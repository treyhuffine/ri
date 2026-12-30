/**
 * One recording, from its first sound to its text.
 *
 * Its sound goes to the Home as it's made, and words come back. All of it is
 * kept here too until it has become text. So when the live connection can't
 * be opened, or is lost, the recording carries on, and is sent whole once
 * it's over. When that fails as well it can be tried again, for as long as
 * the person keeps it.
 */
import { MAX_SEND_SAMPLES, VOICE_SAMPLE_RATE, type VoiceEvent } from './contract';

/** How long the Home gets to take one send. */
const SEND_TIMEOUT_MS = 10_000;

type Mutation<Input> = { mutate: (input: Input, options?: { signal?: AbortSignal }) => Promise<unknown> };
/** The part of the typed API this uses. */
export interface VoiceClient {
  listen: { subscribe: (input: { recording: string; model: string }, on: { onData: (event: VoiceEvent) => void; onError: (error: unknown) => void; onComplete: () => void }) => { unsubscribe: () => void } };
  audio: Mutation<{ recording: string; index: number; sound: string }>;
  finish: Mutation<{ recording: string; samples: number }>;
}
export interface RecordingOptions {
  model: string;
  client: VoiceClient;
  /** Transcribes a finished recording, sent whole. */
  upload: (sound: Blob, signal: AbortSignal) => Promise<string>;
  /** All the words so far. The new ones were said after `since`, by the clock. */
  onText: (text: string, since: number) => void;
  /** Whether words come while the person speaks. */
  onLive: (live: boolean) => void;
  /** The Home can't transcribe this, so there's no use speaking on. */
  onProblem: (error: Error) => void;
}

export class Recording {
  private readonly pieces: Int16Array[] = [];
  private samples = 0;
  private sent = 0;
  private index = 0;
  /** Where the next send starts: which piece, and how far into it. */
  private piece = 0;
  private offset = 0;
  private sending = false;
  private finishing = false;
  private readonly id = crypto.randomUUID();
  private link: 'opening' | 'open' | 'lost' = 'opening';
  private readonly subscription: { unsubscribe: () => void };
  private readonly abort = new AbortController();
  /** By hand: browsers from before 2024 have no `Promise.withResolvers`. */
  private readonly done = (() => {
    let resolve!: (text: string | Promise<string>) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<string>((ok, no) => { resolve = ok; reject = no; });
    return { promise, resolve, reject };
  })();
  private text?: Promise<string>;

  constructor(private readonly options: RecordingOptions) {
    this.done.promise.catch(() => {});
    this.subscription = options.client.listen.subscribe({ recording: this.id, model: options.model }, {
      onData: (event) => this.hear(event),
      onError: (error) => this.fail(error),
      onComplete: () => this.lose(),
    });
  }

  /** The last words that came while it was going. */
  seen = '';
  /** By the clock: when its first sound was made, and since when its newest words were said. */
  private startedAt = Date.now();
  private newestSince = 0;

  /** The newest words were said after this, by the clock. */
  get since(): number { return this.newestSince || this.startedAt; }
  get seconds(): number { return this.samples / VOICE_SAMPLE_RATE; }

  add(sound: Int16Array): void {
    if (this.finishing || this.abort.signal.aborted) return;
    this.pieces.push(sound);
    this.samples += sound.length;
    this.startedAt = Date.now() - this.seconds * 1000;
    void this.send();
  }

  /** No more sound is coming. Resolves with the finished text. */
  finish(): Promise<string> {
    if (this.text) return this.text;
    this.finishing = true;
    if (this.link === 'lost') this.done.resolve(this.uploadAll());
    else void this.send();
    return this.text = this.done.promise;
  }

  /** The person asked to try the same recording again. */
  retry(): Promise<string> { return this.text = this.uploadAll(); }

  /** Drops the recording, here and on the Home. Nothing is reported after this. */
  cancel(): void {
    if (this.abort.signal.aborted) return;
    this.abort.abort(new Error('The recording was cancelled.'));
    this.done.reject(this.abort.signal.reason);
    this.subscription?.unsubscribe();
    this.pieces.length = 0;
  }

  private uploadAll(): Promise<string> { return this.options.upload(wav(this.pieces, this.samples), this.abort.signal); }

  private hear(event: VoiceEvent): void {
    if (this.link === 'lost' || this.abort.signal.aborted) return;
    if (event.type === 'ready') { this.link = 'open'; void this.send(); }
    else if (event.type === 'live') this.options.onLive(event.live);
    else if (event.type === 'text') { this.seen = event.text; this.said(event.since); this.options.onText(event.text, this.since); }
    else { this.said(event.since); this.link = 'lost'; this.subscription.unsubscribe(); this.done.resolve(event.text); }
  }

  /** A Home from before this was told answers without it. Then they could be from any time since the start. */
  private said(since = 0): void { this.newestSince = this.startedAt + since; }

  /** What's waiting, one send at a time. A slow connection makes them larger, never more. */
  private async send(): Promise<void> {
    if (this.sending || this.link !== 'open') return;
    this.sending = true;
    try {
      while (this.link === 'open' && this.sent < this.samples) {
        const sound = this.take();
        await this.options.client.audio.mutate({ recording: this.id, index: this.index++, sound: base64(sound) }, { signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
        this.sent += sound.length;
      }
      if (this.link === 'open' && this.finishing) {
        await this.options.client.finish.mutate({ recording: this.id, samples: this.sent }, { signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
        return; // Still "sending", so it's only said once.
      }
    } catch { this.lose(); }
    this.sending = false;
  }
  private take(): Int16Array {
    const sound = new Int16Array(Math.min(MAX_SEND_SAMPLES, this.samples - this.sent));
    for (let filled = 0; filled < sound.length;) {
      const part = this.pieces[this.piece].subarray(this.offset, this.offset + sound.length - filled);
      sound.set(part, filled);
      filled += part.length;
      this.offset += part.length;
      if (this.offset === this.pieces[this.piece].length) { this.piece++; this.offset = 0; }
    }
    return sound;
  }

  private fail(error: unknown): void {
    if (this.link === 'lost' || this.abort.signal.aborted) return;
    const code = (error as { data?: { code?: string } | null } | null)?.data?.code;
    // The Home answered, and it wasn't about this connection. It won't do better with the whole recording.
    if (!code || code === 'NOT_FOUND' || code === 'CONFLICT' || code === 'PAYLOAD_TOO_LARGE') { this.lose(); return; }
    this.link = 'lost';
    const problem = error instanceof Error ? error : new Error(String(error));
    if (this.finishing) this.done.reject(problem); else this.options.onProblem(problem);
  }
  /** Carries on without the live connection. */
  private lose(): void {
    if (this.link === 'lost' || this.abort.signal.aborted) return;
    this.link = 'lost';
    this.subscription?.unsubscribe();
    this.options.onLive(false);
    if (this.finishing) this.done.resolve(this.uploadAll());
  }
}

function base64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

export function wav(pieces: readonly Int16Array[], samples: number): Blob {
  const header = new DataView(new ArrayBuffer(44));
  const words = (at: number, text: string) => { for (let i = 0; i < text.length; i++) header.setUint8(at + i, text.charCodeAt(i)); };
  words(0, 'RIFF'); header.setUint32(4, 36 + samples * 2, true); words(8, 'WAVEfmt ');
  header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true);
  header.setUint32(24, VOICE_SAMPLE_RATE, true); header.setUint32(28, VOICE_SAMPLE_RATE * 2, true); header.setUint16(32, 2, true); header.setUint16(34, 16, true);
  words(36, 'data'); header.setUint32(40, samples * 2, true);
  return new Blob([header.buffer, ...(pieces as readonly Int16Array<ArrayBuffer>[])], { type: 'audio/wav' });
}
