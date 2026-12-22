/**
 * Plays what a page plays on the Home. Packets arrive unevenly, so the first
 * waits a little and the rest follow it without gaps.
 */
import type { SoundPackets } from '@/lib/browser/sound';

/** Enough to ride out an ordinary connection, and short enough to stay with the picture. */
const LEAD_S = 0.15;
/** After a stall everything comes at once. This far behind, it skips to now. */
const BEHIND_S = 0.8;
/** Opus always comes out at this rate, whatever went in. */
const RATE = 48_000;

interface Voice { decoder: AudioDecoder; channels: number; at: number; timestamp: number }

export class SoundPlayer {
  private context: AudioContext | null = null;
  private readonly voices = new Map<string, Voice>();
  private readonly wake = () => { void this.context?.resume(); };

  /** Whether this device can play Opus as it comes. All but older Safaris can. */
  static supported(): boolean {
    return typeof AudioDecoder !== 'undefined' && typeof AudioContext !== 'undefined';
  }

  play({ source, channels, packets }: SoundPackets): void {
    this.context ??= this.start();
    let voice = this.voices.get(source);
    if (!voice || voice.channels !== channels || voice.decoder.state === 'closed') this.voices.set(source, voice = this.voice(channels));
    for (const packet of packets) {
      voice.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: voice.timestamp, data: Uint8Array.from(atob(packet), character => character.charCodeAt(0)) }));
      voice.timestamp += 20_000;
    }
  }

  /** Quiet at once, with nothing left to finish. */
  stop(): void {
    for (const { decoder } of this.voices.values()) if (decoder.state !== 'closed') decoder.close();
    this.voices.clear();
    void this.context?.close();
    this.context = null;
    for (const event of ['pointerdown', 'keydown']) removeEventListener(event, this.wake, true);
  }

  private start(): AudioContext {
    const context = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
    // A page that hasn't been clicked since it loaded may not make a sound yet.
    for (const event of ['pointerdown', 'keydown']) addEventListener(event, this.wake, true);
    return context;
  }

  private voice(channels: number): Voice {
    const decoder = new AudioDecoder({ output: data => this.schedule(voice, data), error: () => { /* the next packet starts another */ } });
    const voice: Voice = { decoder, channels, at: 0, timestamp: 0 };
    decoder.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: channels });
    return voice;
  }

  private schedule(voice: Voice, data: AudioData): void {
    const { context } = this;
    if (!context || context.state !== 'running') return data.close();
    const { numberOfChannels, numberOfFrames, sampleRate, duration } = data;
    const now = context.currentTime;
    if (voice.at < now) voice.at = now + LEAD_S;
    if (voice.at > now + BEHIND_S) return data.close();
    const buffer = context.createBuffer(numberOfChannels, numberOfFrames, sampleRate);
    for (let channel = 0; channel < numberOfChannels; channel++) data.copyTo(buffer.getChannelData(channel), { planeIndex: channel, format: 'f32-planar' });
    data.close();
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(context.destination);
    node.start(voice.at);
    voice.at += duration / 1_000_000;
  }
}
