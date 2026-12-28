import { describe, expect, it, vi } from 'vitest';
import { BYTES_PER_SECOND } from './decoder';
import { quietest, readWithoutGaps, type TimedText } from './missed-speech';

/** Half-second words with a tenth of a second of quiet after each, at a loudness that names them. */
const WORD_MS = 600;
function say(...names: number[]): Buffer {
  const samples = (BYTES_PER_SECOND / 2) * (WORD_MS / 1000);
  const pcm = Buffer.alloc(names.length * samples * 2);
  names.forEach((name, word) => { for (let i = 0; i < samples * (5 / 6); i++) pcm.writeInt16LE(i % 2 ? name : -name, (word * samples + i) * 2); });
  return pcm;
}
/** Reads such a recording perfectly. */
function hear(pcm: Buffer): TimedText[] {
  const words: TimedText[] = [];
  let at = 0;
  while (at + 4 <= pcm.length) {
    const name = Math.abs(pcm.readInt16LE(at));
    if (!name) { at += 2; continue; }
    const from = (at / BYTES_PER_SECOND) * 1000;
    while (at + 2 <= pcm.length && Math.abs(pcm.readInt16LE(at)) === name) at += 2;
    words.push({ text: ` ${name}`, from, to: (at / BYTES_PER_SECOND) * 1000 });
  }
  return words;
}
const text = (words: TimedText[]) => words.map((word) => word.text).join('').trim();
const names = (count: number) => Array.from({ length: count }, (_, index) => 1000 + index);

describe('speech the model skipped', () => {
  it('reads nothing again when every word is there', async () => {
    const pcm = say(...names(20));
    const read = vi.fn();
    expect(text(await readWithoutGaps(pcm, hear(pcm), read))).toBe(names(20).join(' '));
    expect(read).not.toHaveBeenCalled();
  });

  it('reads only the missing part again, and puts it back where it was said', async () => {
    const pcm = say(...names(20));
    const words = hear(pcm).filter((_, index) => index < 6 || index > 14);
    const read = vi.fn(async (sound: Buffer) => hear(sound));
    expect(text(await readWithoutGaps(pcm, words, read))).toBe(names(20).join(' '));
    expect(read).toHaveBeenCalledTimes(1);
    // Nine words of 0.6 s, with a second of silence on each side.
    expect(read.mock.calls[0][0].length / BYTES_PER_SECOND).toBeCloseTo(9 * 0.6 + 2 - 0.4, 0);
  });

  it('tries other ways to cut an empty result, and keeps the best one', async () => {
    const pcm = say(...names(20));
    let tries = 0;
    // With silence around it only the first words come back. Cut in two, all of them do.
    const read = async (sound: Buffer) => (++tries === 1 ? hear(sound).slice(0, 3) : hear(sound));
    expect(text(await readWithoutGaps(pcm, [], read))).toBe(names(20).join(' '));
    expect(tries).toBe(3);
  });

  it('gives up after three ways, with the most words any of them found', async () => {
    const pcm = say(...names(20));
    const read = vi.fn(async (sound: Buffer) => hear(sound).slice(0, 1));
    const found = await readWithoutGaps(pcm, [], read);
    // The third way has the most pieces, so the most words.
    expect(found.length).toBeGreaterThan(1);
    expect(read.mock.calls.length).toBeLessThan(10);
  });

  it('leaves silence, and steady noise, alone', async () => {
    const read = vi.fn();
    const noise = Buffer.alloc(8 * BYTES_PER_SECOND);
    for (let at = 0; at < noise.length; at += 2) noise.writeInt16LE((at / 2) % 2 ? 900 : -900, at);
    expect(await readWithoutGaps(Buffer.alloc(8 * BYTES_PER_SECOND), [], read)).toEqual([]);
    expect(await readWithoutGaps(noise, [], read)).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it('notices one short lost sentence when there are no words at all, but not a cough between words', async () => {
    const lost = say(1000, 1001);
    expect(text(await readWithoutGaps(lost, [], async (sound) => hear(sound)))).toBe('1000 1001');
    const cough = say(...names(5));
    const read = vi.fn();
    await readWithoutGaps(cough, hear(cough).filter((_, index) => index !== 2), read);
    expect(read).not.toHaveBeenCalled();
  });

  it('cuts between words, on a whole sample', () => {
    const pcm = say(...names(10));
    const cut = quietest(pcm, BYTES_PER_SECOND, 2 * BYTES_PER_SECOND);
    expect(cut % 2).toBe(0);
    expect(pcm.readInt16LE(cut)).toBe(0);
  });
});
