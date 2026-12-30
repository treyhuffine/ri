import { VIDEO_CODEC, type BrowserViewVideo } from '@/lib/browser/viewer-contract';

let supported: Promise<boolean> | null = null;
/** Whether this browser can play what the Home would send. */
export function canPlayVideo(): Promise<boolean> {
  return supported ??= typeof VideoDecoder === 'undefined' ? Promise.resolve(false)
    : VideoDecoder.isConfigSupported({ codec: VIDEO_CODEC, codedWidth: 1280, codedHeight: 800, optimizeForLatency: true }).then(answer => !!answer.supported, () => false);
}

/** Turns the pictures that came as video back into pictures. Each needs the one before, so none can be skipped. */
export class VideoPlayer {
  private decoder: VideoDecoder | null = null;
  private readonly waiting = new Map<number, { done: (picture: VideoFrame) => void; failed: (error: unknown) => void }>();

  play({ id, key, data }: BrowserViewVideo): Promise<VideoFrame> {
    return new Promise((done, failed) => {
      this.waiting.set(id, { done, failed });
      try {
        if (!this.decoder) {
          if (!key) throw new Error('It needs the ones before it');
          this.begin();
        }
        this.decoder!.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: id, data: Uint8Array.from(atob(data), char => char.charCodeAt(0)) }));
      } catch (error) { this.fail(error); }
    });
  }

  close(): void { this.fail(new Error('Nobody is looking any more')); }

  private begin(): void {
    const decoder: VideoDecoder = this.decoder = new VideoDecoder({
      output: picture => {
        const { done } = this.waiting.get(picture.timestamp) ?? {};
        this.waiting.delete(picture.timestamp);
        if (done) done(picture); else picture.close();
      },
      error: error => { if (this.decoder === decoder) this.fail(error); },
    });
    decoder.configure({ codec: VIDEO_CODEC, optimizeForLatency: true });
  }

  private fail(error: unknown): void {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = null;
    for (const { failed } of this.waiting.values()) failed(error);
    this.waiting.clear();
  }
}
