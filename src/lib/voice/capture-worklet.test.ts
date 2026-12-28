import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

// The file browsers load, run as they run it: 128 samples at a time, at whatever rate the microphone has.
const source = fs.readFileSync(path.join(process.cwd(), 'public/voice/capture-worklet.js'), 'utf8');
interface Processor { process(inputs: Float32Array[][]): boolean; port: { onmessage: (event: { data: string }) => void } }

function record(rate: number, sound: (seconds: number) => number, seconds = 1) {
  const posted: unknown[] = [];
  let Capture!: new () => Processor;
  class AudioWorkletProcessor { port = { onmessage: null, postMessage: (value: unknown) => posted.push(value) }; }
  vm.runInNewContext(source, { AudioWorkletProcessor, registerProcessor: (_name: string, made: typeof Capture) => { Capture = made; }, sampleRate: rate, Float32Array, Int16Array, Math });
  const capture = new Capture();
  const total = Math.round(rate * seconds);
  for (let at = 0; at < total; at += 128) capture.process([[Float32Array.from({ length: Math.min(128, total - at) }, (_, i) => sound((at + i) / rate))]]);
  return { capture, posted, stop: () => { capture.port.onmessage({ data: 'stop' }); return Int16Array.from(posted.filter((piece): piece is Int16Array => piece instanceof Int16Array).flatMap((piece) => [...piece])); } };
}
const tone = (hertz: number, level = 0.5) => (seconds: number) => level * Math.sin(2 * Math.PI * hertz * seconds);
/** How far the samples are from what a 16 kHz recording of that sound would be, in decibels below it. */
function fidelity(samples: Int16Array, sound: (seconds: number) => number) {
  let [signal, noise] = [0, 0];
  for (let i = 400; i < samples.length - 400; i++) {
    const wanted = sound(i / 16_000) * 32_768;
    signal += wanted ** 2; noise += (samples[i] - wanted) ** 2;
  }
  return 10 * Math.log10(signal / noise);
}
const loudness = (samples: Int16Array) => 20 * Math.log10(Math.sqrt(samples.slice(400, -400).reduce((sum, value) => sum + value ** 2, 0) / (samples.length - 800)) / 32_768 + 1e-9);

describe('microphone sound at 16 kHz', () => {
  // Laptops, phones, headsets, and the 8 kHz a Bluetooth headset can drop to.
  it.each([48_000, 44_100, 96_000, 32_000, 24_000, 22_050, 16_000, 8_000])('is the same sound from a %i Hz microphone, in time and level', (rate) => {
    for (const hertz of [150, 1_000, 3_000]) {
      const samples = record(rate, tone(hertz)).stop();
      expect(Math.abs(samples.length - 16_000)).toBeLessThanOrEqual(2);
      expect(fidelity(samples, tone(hertz))).toBeGreaterThan(55);
    }
  });
  it.each([48_000, 44_100, 96_000])('leaves out what 16 kHz can’t hold, instead of folding it back in (%i Hz)', (rate) => {
    for (const hertz of [8_600, 11_000, 15_000, 20_000]) expect(loudness(record(rate, tone(hertz)).stop())).toBeLessThan(-60);
  });
  it('comes in tenths of a second, and all of it by the time it’s done', () => {
    const { posted, stop, capture } = record(48_000, tone(440), 0.55);
    expect(posted).toHaveLength(5);
    expect(posted.every((piece) => (piece as Int16Array).length === 1_600)).toBe(true);
    expect(Math.abs(stop().length - 8_800)).toBeLessThanOrEqual(2);
    expect(posted.at(-1)).toBe('done');
    // Nothing after that, and the browser may drop it.
    const count = posted.length;
    expect(capture.process([[new Float32Array(128)]])).toBe(false);
    capture.port.onmessage({ data: 'stop' });
    expect(posted).toHaveLength(count);
  });
  it('clips what’s too loud instead of wrapping around', () => {
    const samples = record(48_000, () => 2).stop();
    expect(Math.max(...samples)).toBe(32_767);
    expect(Math.min(...samples.slice(100, -100))).toBe(32_767);
  });
  it('waits while the microphone gives nothing', () => {
    const { capture, posted } = record(48_000, () => 0, 0);
    expect(capture.process([[]])).toBe(true);
    expect(posted).toEqual([]);
  });
  it('keeps far ahead of real time', () => {
    const at = performance.now();
    record(48_000, tone(440), 10).stop();
    expect(performance.now() - at).toBeLessThan(2_000);
  });
});
