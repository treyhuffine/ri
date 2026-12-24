/**
 * The microphone, as the 16 kHz mono samples speech models take.
 *
 * Runs on the browser's audio thread, which plays by its own rules: it loads
 * as a plain file, can't import the app's code, and must never fall behind.
 * src/lib/voice/capture.ts starts it. It posts 16-bit pieces a tenth of a
 * second long, and after `stop` whatever is left, then `done`.
 */

const RATE = 16000;
const PIECE = 1600;

/**
 * Changes the sample rate one block at a time.
 *
 * Every output sample is a weighted sum of the input around it, with a
 * windowed sinc for weights, so sound above half the new rate is removed
 * instead of folding back into the speech. The rates are whole numbers, so
 * output falls on a fixed set of positions between input samples and the
 * weights for each are worked out once.
 */
class Resampler {
  constructor(from, to = RATE) {
    const divisor = greatestCommonDivisor(from, to);
    this.phases = to / divisor;
    this.step = from / divisor;
    const cutoff = (0.92 * Math.min(from, to)) / 2 / from;
    this.reach = Math.ceil(24 / (2 * cutoff));
    this.taps = 2 * this.reach + 1;
    this.weights = [];
    for (let phase = 0; phase < this.phases; phase++) {
      const weights = new Float32Array(this.taps);
      let sum = 0;
      for (let tap = 0; tap < this.taps; tap++) {
        const distance = tap - this.reach - phase / this.phases;
        const x = 2 * Math.PI * cutoff * distance;
        weights[tap] = (x === 0 ? 1 : Math.sin(x) / x) * kaiser(distance / (this.reach + 1));
        sum += weights[tap];
      }
      for (let tap = 0; tap < this.taps; tap++) weights[tap] /= sum;
      this.weights.push(weights);
    }
    // Silence before the first sample, so it has something on both sides.
    this.input = new Float32Array(this.reach);
    this.length = this.reach;
    this.at = 0;
    this.phase = 0;
  }
  /** Appends to `output`, a plain array. */
  add(block, output) {
    if (this.length + block.length > this.input.length) {
      const larger = new Float32Array((this.length + block.length) * 2);
      larger.set(this.input.subarray(0, this.length));
      this.input = larger;
    }
    this.input.set(block, this.length);
    this.length += block.length;
    while (this.at + this.taps <= this.length) {
      const weights = this.weights[this.phase];
      let sum = 0;
      for (let tap = 0; tap < this.taps; tap++) sum += this.input[this.at + tap] * weights[tap];
      output.push(sum);
      this.phase += this.step;
      this.at += Math.floor(this.phase / this.phases);
      this.phase %= this.phases;
    }
    this.input.copyWithin(0, this.at, this.length);
    this.length -= this.at;
    this.at = 0;
  }
  /** The end of the sound, which was waiting for more after it. */
  flush(output) { this.add(new Float32Array(this.reach), output); }
}

function greatestCommonDivisor(a, b) { return b ? greatestCommonDivisor(b, a % b) : a; }

/** The window that ends the sinc smoothly, from -1 to 1. Keeps folded sound about 70 dB down. */
function kaiser(position) {
  const bessel = (x) => {
    let sum = 1;
    let term = 1;
    for (let k = 1; k < 25; k++) { term *= (x / (2 * k)) ** 2; sum += term; }
    return sum;
  };
  const beta = 7;
  return Math.abs(position) >= 1 ? 0 : bessel(beta * Math.sqrt(1 - position * position)) / bessel(beta);
}

class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.resampler = new Resampler(sampleRate);
    this.waiting = [];
    this.over = false;
    this.port.onmessage = ({ data }) => {
      if (data !== 'stop' || this.over) return;
      this.over = true;
      this.resampler.flush(this.waiting);
      this.send(1);
      this.port.postMessage('done');
    };
  }
  send(least) {
    while (this.waiting.length >= least) {
      const samples = this.waiting.splice(0, PIECE);
      const piece = new Int16Array(samples.length);
      for (let i = 0; i < samples.length; i++) piece[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768)));
      this.port.postMessage(piece, [piece.buffer]);
    }
  }
  process([input]) {
    if (this.over) return false;
    // No channel at all while the microphone has nothing to give.
    if (input[0]) { this.resampler.add(input[0], this.waiting); this.send(PIECE); }
    return true;
  }
}

registerProcessor('ri-voice-capture', VoiceCapture);
