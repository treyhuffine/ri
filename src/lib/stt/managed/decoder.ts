/**
 * Any audio file, as the 16 kHz mono samples the speech engine takes.
 *
 * FFmpeg's audio demuxers and decoders, built to one WebAssembly file that
 * runs on every platform (assets/audio-decoder). It runs in a process of its
 * own, one per file, killed when it's done or late: a file from anywhere can
 * be damaged or built to hang a decoder. WebAssembly also keeps it from
 * reaching files or the network, since it only has the few functions below.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { runtimeRepository } from '@/lib/releases/runtime-identity';
import { untraced } from '@/lib/utils/untraced';
import { helperEnvironment } from './engine';

export const SAMPLE_RATE = 16_000;
/** 16-bit mono. */
export const BYTES_PER_SECOND = SAMPLE_RATE * 2;
/** An hour of audio. Longer files are refused rather than cut short. */
export const MAX_FILE_SECONDS = 60 * 60;
/** An hour of the slowest format to decode takes about ten seconds on a laptop. */
const DECODE_TIMEOUT_MS = 2 * 60_000;

const CHILD_SOURCE = String.raw`
const fs = require('node:fs');
const { file, maxBytes } = JSON.parse(process.env.RI_AUDIO_DECODER);
const input = fs.readFileSync(0);
let memory;
const words = () => new Uint32Array(memory.buffer);
const none = () => 8; // Nothing is open: "bad file descriptor".
const wasi = {
  fd_close: none, fd_read: none, fd_seek: none, fd_fdstat_get: none, environ_get: () => 0,
  environ_sizes_get(count, size) { words()[count >> 2] = 0; words()[size >> 2] = 0; return 0; },
  clock_time_get(id, precision, at) { new BigUint64Array(memory.buffer)[at >> 3] = 0n; return 0; },
  fd_write(fd, list, count, written) {
    let bytes = 0;
    for (let i = 0; i < count; i++) bytes += words()[(list >> 2) + i * 2 + 1];
    words()[written >> 2] = bytes;
    return 0;
  },
};
// Its exit code says what was wrong: 10 and up are the decoder's own.
const fail = (code) => process.exit(10 - code);
(async () => {
  const { instance } = await WebAssembly.instantiate(fs.readFileSync(file), { env: { emscripten_notify_memory_growth() {} }, wasi_snapshot_preview1: wasi });
  const decoder = instance.exports;
  memory = decoder.memory;
  decoder._initialize();
  const at = decoder.ri_alloc(input.length);
  if (!at) fail(-4);
  new Uint8Array(memory.buffer).set(input, at);
  const opened = decoder.ri_open(at, input.length);
  if (opened < 0) fail(opened);
  const CAPACITY = 32768;
  const out = decoder.ri_alloc(CAPACITY * 2);
  let total = 0;
  for (;;) {
    const count = decoder.ri_read(out, CAPACITY);
    if (count < 0) fail(count);
    if (count === 0) break;
    total += count * 2;
    if (total > maxBytes) process.exit(20);
    if (!process.stdout.write(Buffer.from(new Uint8Array(memory.buffer, out, count * 2)))) await new Promise((resolve) => process.stdout.once('drain', resolve));
  }
  process.stdout.end();
})().catch(() => process.exit(15));
`;

const PROBLEMS: Record<number, string> = {
  11: 'That file isn’t audio Ri can read.',
  12: 'That file has no sound in it.',
  13: 'That file’s audio format isn’t one Ri can read.',
  14: 'That recording is too large to read.',
  15: 'That recording is damaged.',
  20: `That recording is longer than ${MAX_FILE_SECONDS / 60} minutes.`,
};

export const audioDecoderFile = () => path.join(/* turbopackIgnore: true */ runtimeRepository(), 'assets', 'audio-decoder', 'ri-audio.wasm');

export function decodeAudio(input: Uint8Array, options: { signal?: AbortSignal; node?: string; file?: string; timeoutMs?: number; maxSeconds?: number } = {}): Promise<Buffer> {
  const { signal } = options;
  return new Promise<Buffer>((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const maxBytes = (options.maxSeconds ?? MAX_FILE_SECONDS) * BYTES_PER_SECOND;
    const child = spawn(untraced(options.node ?? process.execPath), ['-e', CHILD_SOURCE], {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...helperEnvironment(), NODE_ENV: process.env.NODE_ENV, ELECTRON_RUN_AS_NODE: '1', RI_AUDIO_DECODER: JSON.stringify({ file: options.file ?? audioDecoderFile(), maxBytes }) },
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (child.exitCode === null) child.kill('SIGKILL');
      if (error) reject(error); else resolve(Buffer.concat(chunks));
    };
    const cancel = () => finish(signal!.reason instanceof Error ? signal!.reason : new Error('Cancelled'));
    const timer = setTimeout(() => finish(new Error('That recording took too long to read.')), options.timeoutMs ?? DECODE_TIMEOUT_MS);
    signal?.addEventListener('abort', cancel, { once: true });
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.once('error', (error) => finish(new Error(`The audio decoder could not start: ${error.message}`)));
    // Closing it early (a file it can't read) breaks the pipe the rest was going down.
    child.stdin.on('error', () => {});
    child.once('close', (code) => finish(code === 0 ? undefined : new Error(PROBLEMS[code ?? 15] ?? PROBLEMS[15])));
    child.stdin.end(input);
  });
}
