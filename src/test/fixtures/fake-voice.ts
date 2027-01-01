// What a browser test speaks with: a microphone (an oscillator), a
// MediaRecorder and the browser's speech recognition. Import it before the
// surface that uses them. `window.voiceFixture` plays the person's voice.

export {};

declare global {
  interface Window {
    voiceFixture: {
      sent: { text: string; viaVoice?: boolean }[];
      recognitions: number;
      aborted: number;
      /** How many microphones are on. */
      microphones(): number;
      /** Opens or closes Quick Capture from outside it, as its shortcut does. */
      capture(open: boolean): void;
      /** Moves the message box to another chat. */
      chat(id: string): void;
      /** Holds every message that's sent from now on, until it's refused. */
      hold: boolean;
      refuse(): void;
      /** Deliver final results to the running recognition, from `index`. */
      say(index: number, ...texts: string[]): void;
      /** The browser ends recognition (after Stop, or on its own). */
      end(): void;
      /** The browser reports a recognition error. */
      fail(code: string): void;
    };
  }
}

// ─── The microphone and recorder ────────────────────────────────
class FakeRecorder {
  static isTypeSupported = () => true;
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() { this.state = 'recording'; }
  requestData() { this.ondataavailable?.({ data: new Blob(['recorded audio']) }); }
  stop() {
    this.state = 'inactive';
    setTimeout(() => { this.requestData(); this.onstop?.(); }, 0);
  }
}
Object.assign(window, { MediaRecorder: FakeRecorder });
const tracks: MediaStreamTrack[] = [];
Object.defineProperty(navigator, 'mediaDevices', {
  configurable: true,
  value: {
    async getUserMedia() {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const out = audio.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      tracks.push(...out.stream.getTracks());
      return out.stream;
    },
  },
});

// ─── Browser speech recognition ─────────────────────────────────
const recognitions: FakeRecognition[] = [];
const running = () => recognitions.at(-1);
const results: { 0: { transcript: string }; isFinal: boolean; length: number }[] = [];
class FakeRecognition {
  continuous = false;
  interimResults = false;
  lang = '';
  onresult: ((event: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor() { recognitions.push(this); }
  onstart: (() => void) | null = null;
  start() { results.length = 0; window.voiceFixture.recognitions += 1; setTimeout(() => this.onstart?.()); }
  stop() { /* The browser finishes on its own time: the test calls end(). */ }
  abort() { window.voiceFixture.aborted += 1; this.onerror?.({ error: 'aborted' }); this.onend?.(); }
}
Object.assign(window, { SpeechRecognition: FakeRecognition });

window.voiceFixture = {
  sent: [],
  recognitions: 0,
  aborted: 0,
  microphones: () => tracks.filter((track) => track.readyState === 'live').length,
  hold: false,
  refuse() {},
  capture() {},
  chat() {},
  say(index, ...texts) {
    texts.forEach((transcript, offset) => { results[index + offset] = { 0: { transcript }, isFinal: true, length: 1 }; });
    running()?.onresult?.({ resultIndex: index, results });
  },
  end() { running()?.onend?.(); },
  fail(code) { running()?.onerror?.({ error: code }); running()?.onend?.(); },
};
