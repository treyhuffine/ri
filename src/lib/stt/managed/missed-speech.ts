/**
 * Finds speech a model gave no words for, and reads it again.
 *
 * Parakeet V3 sometimes stops listening partway: a recording that ends or
 * starts in the middle of a word can come back with a sentence missing, or
 * empty. It's the model's own fault (it does the same in NVIDIA's format and
 * in ONNX), and the same sound with a second of silence around it, or cut
 * somewhere else, usually reads fine. In a good reading the sound between two
 * words is quiet. In a failed one seconds of speech have no words over them,
 * so the two are easy to tell apart (docs/voice.md has the measurements).
 */
import { BYTES_PER_SECOND } from './decoder';

/** A piece of text and when it was said, in milliseconds. */
export interface TimedText { text: string; from: number; to: number }
interface Stretch { from: number; to: number; spoken: number }
type Read = (pcm: Buffer) => Promise<TimedText[]>;

const FRAME_MS = 30;
const bytes = (ms: number) => Math.round((ms / 1000) * (BYTES_PER_SECOND / 2)) * 2;
const PER_FRAME = bytes(FRAME_MS);
/** Good readings leave 0.7 s at most between two words, failed ones over 3 s. */
const MISSED_MS = 1_500;
/** With no words at all, less than that is already a lost "yes, please". */
const MISSED_EVERYTHING_MS = 500;
/** Words start a little before and end a little after the model says. */
const AROUND_WORD_MS = 160;
const SILENCE = Buffer.alloc(BYTES_PER_SECOND);

/** Which frames have someone speaking: clearly louder than the quiet parts of this recording. */
function spokenFrames(pcm: Buffer): boolean[] {
  const loudness: number[] = [];
  for (let at = 0; at + PER_FRAME <= pcm.length; at += PER_FRAME) {
    let energy = 0;
    for (let i = at; i < at + PER_FRAME; i += 2) energy += pcm.readInt16LE(i) ** 2;
    loudness.push(Math.sqrt(energy / (PER_FRAME / 2)));
  }
  const quiet = [...loudness].sort((a, b) => a - b)[Math.floor(loudness.length / 10)] ?? 0;
  return loudness.map((level) => level > Math.max(100, quiet * 3));
}

/** Stretches with speech and no words over it. */
function missed(spoken: boolean[], lengthMs: number, words: TimedText[]): Stretch[] {
  const least = words.length ? MISSED_MS : MISSED_EVERYTHING_MS;
  const stretches: Stretch[] = [];
  let from = 0;
  for (const word of [...words, { from: lengthMs + AROUND_WORD_MS, to: lengthMs }]) {
    const to = Math.min(lengthMs, word.from - AROUND_WORD_MS);
    let ms = 0;
    for (let frame = Math.ceil(from / FRAME_MS); (frame + 1) * FRAME_MS <= to; frame++) if (spoken[frame]) ms += FRAME_MS;
    if (ms >= least) stretches.push({ from, to, spoken: ms });
    from = Math.max(from, word.to + AROUND_WORD_MS);
  }
  return stretches;
}

/** The quietest tenth of a second in part of a recording, in bytes. */
export function quietest(pcm: Buffer, from: number, to: number): number {
  const window = BYTES_PER_SECOND / 10;
  let least = Infinity;
  let cut = to;
  for (let at = from - (from % 2); at + window <= to; at += window / 4) {
    let energy = 0;
    for (let i = at; i < at + window; i += 2) energy += pcm.readInt16LE(i) ** 2;
    if (energy < least) { least = energy; cut = at + window / 2; }
  }
  return cut - (cut % 2);
}

/** Other ways to give the model the same sound, best first. Each piece says where it starts. */
function* framings(pcm: Buffer): Generator<{ pcm: Buffer; at: number }[]> {
  yield [{ pcm: Buffer.concat([SILENCE, pcm, SILENCE]), at: -1_000 }];
  const milliseconds = (at: number) => (at / BYTES_PER_SECOND) * 1000;
  const cutAt = (cuts: number[]) => [0, ...cuts].map((at, index) => ({ pcm: pcm.subarray(at, cuts[index] ?? pcm.length), at: milliseconds(at) })).filter((piece) => piece.pcm.length >= BYTES_PER_SECOND / 10);
  if (pcm.length > BYTES_PER_SECOND) yield cutAt([quietest(pcm, Math.max(pcm.length / 2, pcm.length - 3 * BYTES_PER_SECOND), pcm.length)]);
  const cuts: number[] = [];
  for (let from = 0; pcm.length - from > 5 * BYTES_PER_SECOND; from = cuts.at(-1)!) cuts.push(quietest(pcm, from + 2.5 * BYTES_PER_SECOND, from + 5 * BYTES_PER_SECOND));
  if (cuts.length) yield cutAt(cuts);
}

/** The words of a recording, with any stretch the model skipped read again (three times at most). */
export async function readWithoutGaps(pcm: Buffer, words: TimedText[], read: Read): Promise<TimedText[]> {
  const lengthMs = (pcm.length / BYTES_PER_SECOND) * 1000;
  const spoken = spokenFrames(pcm);
  const found = [...words];
  for (const stretch of missed(spoken, lengthMs, words)) {
    const sound = pcm.subarray(bytes(stretch.from), bytes(stretch.to));
    const frames = spoken.slice(Math.round(stretch.from / FRAME_MS), Math.round(stretch.to / FRAME_MS));
    let best: TimedText[] = [];
    let left = stretch.spoken;
    for (const pieces of framings(sound)) {
      const again: TimedText[] = [];
      for (const piece of pieces) for (const word of await read(piece.pcm)) again.push({ text: word.text, from: word.from + piece.at, to: word.to + piece.at });
      const still = again.length ? missed(frames, stretch.to - stretch.from, again).reduce((sum, one) => sum + one.spoken, 0) : stretch.spoken;
      if (still < left) { best = again; left = still; }
      if (!left) break;
    }
    found.push(...best.map((word) => ({ text: word.text, from: word.from + stretch.from, to: word.to + stretch.from })));
  }
  return found.sort((a, b) => a.from - b.from);
}
