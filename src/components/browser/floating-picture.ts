/**
 * What a chat's agent is browsing, in a little window that stays on top of
 * every other app: a video in the browser's own picture-in-picture, made of the
 * same pictures the chat's corner shows. It belongs to no part of the screen,
 * so it stays when they go to another chat, another tab or another app.
 */
import { useSyncExternalStore } from 'react';
import { followPeek } from '@/hooks/use-browser-peek';
import type { BrowserPeek } from '@/lib/browser/viewer-contract';

/** An agent closes one page and opens another, and connections drop. Longer than this and there's nothing to see. */
const GONE_MS = 30_000;

let floating: { chat: string; stop: () => void } | null = null;
const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };
const listen = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** The chat whose picture is floating. */
export const useFloatingChat = () => useSyncExternalStore(listen, () => floating?.chat ?? null, () => null);

export const canFloat = () => typeof document !== 'undefined' && document.pictureInPictureEnabled && 'captureStream' in HTMLCanvasElement.prototype;

export function stopFloating() {
  const was = floating;
  floating = null;
  was?.stop();
  changed();
}

/** Call it from their click, with the picture they're looking at to begin with. */
export async function floatPicture(chat: string, seed: HTMLImageElement | null): Promise<void> {
  stopFloating();
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d')!;
  const video = document.createElement('video');
  let gone: ReturnType<typeof setTimeout> | undefined;
  let latest: BrowserPeek | null = null;
  let stopped = false;

  const draw = (image: HTMLImageElement | ImageBitmap, width: number, height: number) => {
    // Changing the size empties it, and the window then changes shape too.
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    // While they're in another tab this shows once the next one is drawn. The Home sends the last one twice, so that shows too.
    context.drawImage(image, 0, 0);
  };
  const show = async (peek: BrowserPeek | null) => {
    if (stopped) return;
    if (!peek) { gone ??= setTimeout(stop, GONE_MS); return; }
    clearTimeout(gone);
    gone = undefined;
    latest = peek;
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(peek.data), char => char.charCodeAt(0))], { type: 'image/jpeg' })).catch(() => null);
    // A newer one got here first.
    if (image && latest === peek && !stopped) draw(image, image.width, image.height);
    image?.close();
  };

  const stream = canvas.captureStream();
  if (seed?.naturalWidth) draw(seed, seed.naturalWidth, seed.naturalHeight);
  else { canvas.width = 640; canvas.height = 400; context.fillRect(0, 0, 640, 400); }
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  video.setAttribute('aria-hidden', 'true');
  // Safari only floats a video that's in the page.
  video.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;opacity:0;pointer-events:none';
  document.body.append(video);
  const leave = followPeek({ chat, large: true }, peek => void show(peek));
  const own = {
    chat,
    stop: () => {
      stopped = true;
      leave();
      clearTimeout(gone);
      if (document.pictureInPictureElement === video) void document.exitPictureInPicture().catch(() => {});
      for (const track of stream.getTracks()) track.stop();
      video.srcObject = null;
      video.remove();
    },
  };
  const stop = () => { if (floating === own) stopFloating(); };
  floating = own;
  changed();
  video.addEventListener('leavepictureinpicture', stop);
  try {
    await video.play();
    if (video.readyState < HTMLMediaElement.HAVE_METADATA) await new Promise(resolve => video.addEventListener('loadedmetadata', resolve, { once: true }));
    await video.requestPictureInPicture();
    // They stopped it while it was opening.
    if (stopped) await document.exitPictureInPicture().catch(() => {});
  } catch (cause) {
    if (stopped) return;
    stop();
    throw cause;
  }
}
