/**
 * The microphone, as 16 kHz mono sound, a tenth of a second at a time. The
 * work is done on the audio thread by public/voice/capture-worklet.js.
 */

const WORKLET = '/voice/capture-worklet.js';
/** Kept after Stop, since people press it as they say the last word. */
const TAIL_MS = 250;
/** A headset switching over, or a notification taking the sound for a moment, isn't a lost microphone. */
const LOST_MS = 3_000;

export interface Capture {
  /** For drawing the waveform. */
  stream: MediaStream;
  /** Ends the recording. Its sound has been handed over once this resolves. False: the end of it may be missing. `now`: without listening for a last word. */
  stop: (now?: boolean) => Promise<boolean>;
  /** Ends it now. No more sound is handed over. */
  cancel: () => void;
}

/** Past this, a recording asks for it again in its own way. */
const LOAD_MS = 10_000;
let code: Promise<string> | undefined;
/**
 * Gets the audio thread's code ahead of time, and keeps it. Otherwise a slow
 * connection would hold up the recording of someone who's already speaking.
 */
export function loadCapture(): Promise<string> {
  return code ??= fetch(WORKLET, { signal: AbortSignal.timeout(LOAD_MS) }).then(async (answer) => {
    if (!answer.ok) throw new Error(`The recorder couldn’t be loaded (${answer.status}).`);
    return URL.createObjectURL(await answer.blob());
  }).catch((error) => { code = undefined; throw error; });
}

export const canCapture = () => typeof AudioWorkletNode !== 'undefined' && typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';

/**
 * Call it straight from the press: a phone only lets sound start inside one.
 * `onLost` is called once if the microphone goes away: unplugged, taken by a
 * call, or stopped because the screen locked.
 */
export async function startCapture({ signal, onSound, onLost }: { signal: AbortSignal; onSound: (sound: Int16Array) => void; onLost: () => void }): Promise<Capture> {
  const context = new AudioContext();
  let stream: MediaStream | undefined;
  let node: AudioWorkletNode | undefined;
  let awake: { release: () => Promise<void> } | undefined;
  let lost: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    clearTimeout(lost);
    signal.removeEventListener('abort', end);
    if (node) { node.port.onmessage = null; node.disconnect(); }
    stream?.getTracks().forEach((track) => track.stop());
    void awake?.release().catch(() => {});
    void context.close().catch(() => {});
  };
  signal.addEventListener('abort', end, { once: true });
  try {
    const asked = navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    // Whatever happens before the recording starts, nobody is left with an open microphone:
    // canceling while the browser is asking, or the audio thread failing to load.
    asked.then((mic) => { if (over) mic.getTracks().forEach((track) => track.stop()); else stream = mic; }, () => {});
    const [mic] = await Promise.all([asked, loadCapture().then((from) => context.audioWorklet.addModule(from)).catch(() => context.audioWorklet.addModule(WORKLET))]);
    signal.throwIfAborted();
    let finished: () => void;
    const allSent = new Promise<void>((resolve) => { finished = resolve; });
    node = new AudioWorkletNode(context, 'ri-voice-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' });
    node.port.onmessage = ({ data }: MessageEvent<Int16Array | 'done'>) => { if (data === 'done') finished(); else onSound(data); };
    context.createMediaStreamSource(mic).connect(node);
    // It plays nothing. Browsers only run what leads to an output.
    node.connect(context.destination);

    const [track] = mic.getAudioTracks();
    // It went away while the audio thread was loading.
    if (track.readyState === 'ended') throw new DOMException('The microphone ended.', 'NotReadableError');
    const gone = () => { if (!over) { clearTimeout(lost); lost = undefined; onLost(); } };
    const check = () => {
      if (over) return;
      if (track.readyState === 'ended') { gone(); return; }
      if (!track.muted && context.state === 'running') { clearTimeout(lost); lost = undefined; return; }
      lost ??= setTimeout(gone, LOST_MS);
      void context.resume().catch(() => {});
    };
    track.addEventListener('ended', check);
    track.addEventListener('mute', check);
    track.addEventListener('unmute', check);
    context.addEventListener('statechange', check);
    node.addEventListener('processorerror', gone);
    check();
    // A phone that dims and locks itself would end the recording mid-sentence.
    void navigator.wakeLock?.request('screen').then((lock) => { if (over) void lock.release(); else awake = lock; }, () => {});

    return {
      stream: mic,
      async stop(now = false) {
        if (over) return true;
        if (!now && track.readyState === 'live' && context.state === 'running') await new Promise((resolve) => setTimeout(resolve, TAIL_MS));
        node?.port.postMessage('stop');
        // The audio thread answers in a millisecond, unless the browser has already taken it away.
        const whole = await Promise.race([allSent.then(() => true), new Promise<boolean>((resolve) => setTimeout(resolve, 1_000, false))]);
        end();
        return whole;
      },
      cancel: end,
    };
  } catch (error) { end(); throw error; }
}

/** What to tell the person when the microphone can't be used. */
export function microphoneProblem(error: unknown): string {
  const name = error instanceof Error || error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Ri isn’t allowed to use the microphone. Allow it for this site in your browser’s settings, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found. Connect one and try again.';
  if (name === 'NotReadableError' || name === 'AbortError') return 'The microphone is in use by another app. Close it there and try again.';
  return 'The microphone couldn’t be started. Try again.';
}
