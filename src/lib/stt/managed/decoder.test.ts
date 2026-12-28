import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { audioDecoderFile, BYTES_PER_SECOND, decodeAudio } from './decoder';

// The decoder that ships, on real recordings of the same tone (440 Hz, one and a half seconds).
const folder = path.join(process.cwd(), 'src/test/fixtures/audio');
const read = (name: string) => fs.readFileSync(path.join(folder, name));

/** How much of the sound is the tone, from 0 to 1. */
function purity(pcm: Buffer, hertz = 440): number {
  let [sine, cosine, power] = [0, 0, 0];
  const count = pcm.length / 2;
  for (let i = 0; i < count; i++) {
    const value = pcm.readInt16LE(i * 2);
    const angle = (2 * Math.PI * hertz * i) / (BYTES_PER_SECOND / 2);
    sine += value * Math.sin(angle); cosine += value * Math.cos(angle); power += value * value;
  }
  return (2 * (sine ** 2 + cosine ** 2)) / count / power;
}

describe('the audio decoder', () => {
  it('ships with the app', () => { expect(fs.statSync(audioDecoderFile()).size).toBeGreaterThan(1_000_000); });

  // What browsers record (WebM, MP4), what phones and recorders save, and what people have lying around.
  it.each(fs.readdirSync(folder).filter((name) => name.startsWith('tone.')))('reads %s as 16 kHz mono', async (name) => {
    const pcm = await decodeAudio(read(name));
    expect(pcm.length / BYTES_PER_SECOND).toBeGreaterThan(1.4);
    expect(pcm.length / BYTES_PER_SECOND).toBeLessThan(1.7);
    expect(purity(pcm)).toBeGreaterThan(0.97);
  });

  it('reads what’s there of a recording that was cut off', async () => {
    const whole = read('tone.webm');
    const pcm = await decodeAudio(whole.subarray(0, Math.floor(whole.length * 0.6)));
    expect(pcm.length / BYTES_PER_SECOND).toBeGreaterThan(0.5);
  });

  it.each([['nothing', Buffer.alloc(0)], ['a text file', Buffer.from('Dear diary, today I wrote a text file.\n'.repeat(50))], ['noise', Buffer.from(Array.from({ length: 5_000 }, (_, i) => (i * 7919) % 251))]])('says plainly it can’t read %s', async (_name, bytes) => {
    await expect(decodeAudio(bytes)).rejects.toThrow(/^That (file|recording)/);
  });

  it('refuses a recording past the limit instead of cutting it short', async () => {
    await expect(decodeAudio(read('tone.wav'), { maxSeconds: 1 })).rejects.toThrow('longer than');
  });

  it('stops at once when it’s cancelled, and when it takes too long', async () => {
    const cancel = new AbortController();
    const reading = decodeAudio(read('tone.wav'), { signal: cancel.signal });
    cancel.abort(new Error('Never mind'));
    await expect(reading).rejects.toThrow('Never mind');
    await expect(decodeAudio(read('tone.wav'), { signal: cancel.signal })).rejects.toThrow('Never mind');
    await expect(decodeAudio(read('tone.wav'), { timeoutMs: 1 })).rejects.toThrow('too long to read');
  });
});
