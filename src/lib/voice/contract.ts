/**
 * What a recording says to the Home while it's going, and what comes back.
 * Client-safe: types, limits and schemas only (docs/voice.md).
 */
import { z } from 'zod/v4';

export const VOICE_SAMPLE_RATE = 16_000;
/** The longest recording. The browser ends it there, and the Home stops taking sound shortly after. */
export const MAX_RECORDING_SECONDS = 20 * 60;
/** One send: up to two seconds of 16-bit sound. Usually a tenth of one. */
export const MAX_SEND_SAMPLES = 2 * VOICE_SAMPLE_RATE;

export type VoiceEvent =
  /** The Home is listening. Sound can be sent. */
  | { type: 'ready' }
  /** Whether words come while the person speaks. If not, they come when the recording ends. */
  | { type: 'live'; live: boolean }
  /** All the words so far. Each one takes the place of the last. `since`: the new ones were said after this much of the recording, in milliseconds. */
  | { type: 'text'; text: string; since?: number }
  /** The finished text. The last thing sent. */
  | { type: 'done'; text: string; since?: number };

const recording = z.uuid();
export const voicePrepareSchema = z.object({ model: z.string().min(1).max(100) }).strict();
export const voiceListenSchema = voicePrepareSchema.extend({ recording }).strict();
export const voiceAudioSchema = z.object({
  recording,
  /** The first is 0. Out of order means some is missing. */
  index: z.number().int().min(0).max(1_000_000),
  /** 16-bit little-endian mono at 16 kHz. */
  sound: z.base64().min(4).max(Math.ceil((MAX_SEND_SAMPLES * 2) / 3) * 4),
}).strict();
/** `samples`: how much was sent, so a recording with a hole in it is never taken as whole. */
export const voiceFinishSchema = z.object({ recording, samples: z.number().int().min(0).max(MAX_RECORDING_SECONDS * VOICE_SAMPLE_RATE * 2) }).strict();
