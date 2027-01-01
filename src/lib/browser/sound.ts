/**
 * What a page plays, for the person watching it from another device.
 *
 * Nobody hears a hidden browser: it's started with its own output turned off
 * (`SOUND_ARGS`), so the Home stays quiet. The page's tab is captured from
 * inside instead, in a world of its own that the page can't reach, and sent
 * as Opus. It only listens on a page someone has clicked, since browsers keep
 * the others silent anyway.
 */
import type { BrowserContext, CDPSession, Page } from 'playwright-core';

/**
 * For a browser with no window. A tab may capture itself without asking,
 * because there's nobody at this browser to ask. `HIDE_CAPTURE` keeps
 * that to Ri. Chromium puts a "sharing this tab" bar on every page while one
 * is captured. With two captured, going to another page made it look for a bar
 * that wasn't there and it crashed, all its tabs with it. Nobody sees the bars
 * here, so there are none.
 *
 * On a Mac, Chromium won't capture a page it thinks is out of view. On macOS 15
 * it thought so of every page here as soon as one tab had been closed, and still
 * did after a restart, so nothing was heard again. The last one stops it looking.
 * Ri's pages already run as if they're in view, so it costs nothing more.
 */
export const SOUND_ARGS = ['--disable-audio-output', '--auto-accept-this-tab-capture', '--disable-infobars', '--disable-backgrounding-occluded-windows'];

export interface SoundPackets {
  /** The page it's from, so two that play at once don't get mixed up. */
  source: string;
  channels: number;
  /** Opus packets, base64, in order. */
  packets: string[];
}

export interface PageSound {
  /** Whether it can be heard right now. */
  playing: () => boolean;
  stop: () => void;
}

const WORLD = 'ri-sound';
/** Longer than the gap between two sends, so a song isn't over between them. */
const QUIET_MS = 1_500;

/** Run something in every page of a browser before it's used, and in those already open. */
export async function runInPages(context: BrowserContext, script: string): Promise<void> {
  const hidden = Promise.all([context.addInitScript(script), ...context.pages().map(page => (async () => {
    // Not through Playwright, which counts as a click.
    const cdp = await context.newCDPSession(page);
    await cdp.send('Runtime.evaluate', { expression: script }).finally(() => cdp.detach().catch(() => {}));
  })().catch(() => {}))]);
  hidden.catch(() => {});
  // A page that's stuck does this first if it ever comes back. Nobody waits for it.
  await Promise.race([hidden, new Promise(resolve => setTimeout(resolve, 1_000))]);
}
/** A page that captured itself could read what other sites show inside it. Nothing here could be shared anyway. */
export const HIDE_CAPTURE = 'delete globalThis.MediaDevices?.prototype.getDisplayMedia';

/** Resolves once the page is being listened to. Rejects when it can't be: a site can forbid it, and one without HTTPS has no way to. */
export async function listenToPage(page: Page, source: string, heard: (sound: SoundPackets) => void, ended: () => void): Promise<PageSound> {
  const cdp = await page.context().newCDPSession(page);
  let lastAt = 0;
  let over = false;
  const stop = () => {
    if (over) return;
    over = true;
    // The page may be gone already, and its capture with it.
    void release(cdp).catch(() => {}).finally(() => cdp.detach().catch(() => {}));
  };
  const end = () => { if (!over) { stop(); ended(); } };
  try {
    cdp.on('Runtime.bindingCalled', ({ name, payload }) => {
      if (name !== 'riSound' || over) return;
      if (payload === 'ended') return end();
      lastAt = Date.now();
      heard({ source, ...JSON.parse(payload) as Omit<SoundPackets, 'source'> });
    });
    cdp.on('Page.frameNavigated', ({ frame }) => { if (!frame.parentId) end(); });
    page.once('close', end);
    await Promise.all([cdp.send('Page.enable'), cdp.send('Runtime.enable')]);
    await cdp.send('Runtime.addBinding', { name: 'riSound', executionContextName: WORLD });
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: WORLD });
    // Capturing needs a click, which the page has had. This doesn't let it do anything its own didn't.
    const { exceptionDetails } = await cdp.send('Runtime.evaluate', { contextId: executionContextId, expression: CAPTURE, awaitPromise: true, userGesture: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  } catch (error) { stop(); throw error; }
  return { playing: () => !over && Date.now() - lastAt < QUIET_MS, stop };
}

async function release(cdp: CDPSession): Promise<void> {
  const { frameTree } = await cdp.send('Page.getFrameTree');
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: WORLD });
  await cdp.send('Runtime.evaluate', { contextId: executionContextId, expression: 'globalThis.stopRiSound?.()' });
}

/** Runs in the page's own process, apart from its scripts. 20 ms packets, three at a time, and nothing while it's silent. */
const CAPTURE = `(async () => {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    preferCurrentTab: true, video: { width: 16, height: 16, frameRate: 1 },
    audio: { autoGainControl: false, echoCancellation: false, noiseSuppression: false, channelCount: 2 },
  });
  for (const track of stream.getVideoTracks()) track.stop();
  const [track] = stream.getAudioTracks();
  if (!track) throw new Error('No sound to capture');
  let packets = [], channels = 0, rate = 0, loudAt = -Infinity;
  const encoder = new AudioEncoder({
    error: () => track.stop(),
    output: chunk => {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      packets.push(btoa(String.fromCharCode(...bytes)));
      if (packets.length === 3) { riSound(JSON.stringify({ channels, packets })); packets = []; }
    },
  });
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  globalThis.stopRiSound = () => { track.stop(); void reader.cancel(); };
  void (async () => {
    let samples = new Float32Array(0);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (samples.length < value.numberOfFrames) samples = new Float32Array(value.numberOfFrames);
      value.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
      if (samples.some(sample => sample > 0.0005 || sample < -0.0005)) loudAt = performance.now();
      if (performance.now() - loudAt < 1000) {
        if (channels !== value.numberOfChannels || rate !== value.sampleRate) {
          channels = value.numberOfChannels; rate = value.sampleRate;
          encoder.configure({ codec: 'opus', sampleRate: rate, numberOfChannels: channels, bitrate: channels > 1 ? 128000 : 80000 });
        }
        encoder.encode(value);
      }
      value.close();
    }
  })().catch(() => {}).finally(() => riSound('ended'));
})()`;
