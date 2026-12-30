/**
 * Makes a video of a page from its pictures, with the pointer and clicks drawn
 * in. It runs in a page itself: Ri's own for what the person records, and one
 * of its own for what an agent does (recording.ts). So `createRecorder` uses
 * nothing from outside itself.
 */

/** Enough to follow what happens, and half the work of a film. */
export const RECORDING_FRAME_RATE = 15;
/** Wide enough to read a page. */
export const RECORDING_WIDTH = 1280;
/** A forgotten one ends by itself. */
export const RECORDING_MOST_MS = 5 * 60_000;
/** Under what a chat takes as an attachment. */
const MOST_BYTES = 48 * 1024 * 1024;
export const RECORDER_OPTIONS = { frameRate: RECORDING_FRAME_RATE, width: RECORDING_WIDTH, mostBytes: MOST_BYTES };

export interface RecorderResult { video: Blob; seconds: number; /** The moments asked for, in one picture. */ picture: Blob | null }
export type Recorder = ReturnType<typeof createRecorder>;

export function createRecorder({ frameRate, width: widest, mostBytes }: typeof RECORDER_OPTIONS) {
  /** As the pointer moves in the Browser itself. */
  const GLIDE_MS = 180, RING_MS = 480, IDLE_MS = 500, MOMENT_WIDTH = 720;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: false })!;
  const arrow = new Path2D('M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z');
  const chunks: Blob[] = [];
  /** Small files, since a long recording has many and a phone has little memory for pictures. */
  const moments: Array<{ at: number; image: Promise<Blob | null> }> = [];
  /** What the page looks like now, and how wide it is in its own pixels. */
  let shown: { image: CanvasImageSource; width: number; height: number; page: number } | null = null;
  let pointer: { from: [number, number]; to: [number, number]; at: number; click: number | null } | null = null;
  let recorder: MediaRecorder | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let began = 0;
  /** Something to draw since the last time, and when that was. */
  let changed = false;
  let paintedAt = 0;
  let bytes = 0;
  let full = false;

  const pointerAt = (now: number): [number, number] => {
    const { from, to, at } = pointer!;
    const left = (1 - Math.min(1, (now - at) / GLIDE_MS)) ** 3;
    return [to[0] + (from[0] - to[0]) * left, to[1] + (from[1] - to[1]) * left];
  };
  /** The page fits the size it began with, whatever it's resized to. A still one has a ring where a click was, and nothing over it. */
  const paint = (still?: 'clicked' | 'plain') => {
    if (!shown || !shown.width || !shown.height) return;
    changed = false;
    paintedAt = performance.now();
    const fit = Math.min(canvas.width / shown.width, canvas.height / shown.height);
    // Its size was rounded to begin with, which isn't an edge to show.
    const whole = (size: number, all: number) => (all - size < 4 ? all : size);
    const width = whole(shown.width * fit, canvas.width), height = whole(shown.height * fit, canvas.height);
    const left = (canvas.width - width) / 2, top = (canvas.height - height) / 2;
    context.fillStyle = '#18181b';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(shown.image, left, top, width, height);
    if (!pointer || still === 'plain') return;
    const now = performance.now();
    const scale = width / shown.page;
    const [x, y] = still ? pointer.to : pointerAt(now);
    const pressed = pointer.click === null ? 1 : (now - pointer.click) / RING_MS;
    context.save();
    context.translate(left + x * scale, top + y * scale);
    context.beginPath();
    if (still) {
      for (const [color, line] of [['#fff', 6], ['#1a6fd4', 3.5]] as const) {
        context.arc(0, 0, 26 * Math.max(1, scale), 0, 2 * Math.PI);
        context.strokeStyle = color;
        context.lineWidth = line;
        context.stroke();
      }
      context.restore();
      return;
    }
    if (pressed >= 0 && pressed < 1) {
      context.arc(0, 0, (8 + 14 * pressed) * Math.max(1, scale), 0, 2 * Math.PI);
      context.fillStyle = `rgba(26, 111, 212, ${0.45 * (1 - pressed)})`;
      context.fill();
      context.lineWidth = 2.5;
      context.strokeStyle = `rgba(26, 111, 212, ${1 - pressed / 2})`;
      context.stroke();
    }
    context.translate(-4, -4);
    context.fillStyle = '#1a6fd4';
    context.strokeStyle = '#fff';
    context.lineWidth = 1.5;
    context.lineJoin = 'round';
    context.fill(arrow);
    context.stroke(arrow);
    context.restore();
  };
  const begin = () => {
    const { width, height } = shown!;
    const fit = Math.min(1, widest / width);
    // Video sizes are even.
    canvas.width = Math.max(2, Math.round((width * fit) / 2) * 2);
    canvas.height = Math.max(2, Math.round((height * fit) / 2) * 2);
    paint();
    // MP4 plays everywhere. The free codecs are for a Chromium that comes without the other.
    const type = ['video/mp4;codecs=avc1.640033', 'video/mp4;codecs=avc1.42E01F', 'video/mp4;codecs=vp9', 'video/webm;codecs=vp9', 'video/webm'].find(type => MediaRecorder.isTypeSupported(type));
    recorder = new MediaRecorder(canvas.captureStream(frameRate), { mimeType: type, videoBitsPerSecond: 4_000_000 });
    recorder.ondataavailable = ({ data }) => {
      if (full) return;
      // What there is so far still plays.
      full = bytes + data.size > mostBytes;
      if (full) return;
      bytes += data.size;
      chunks.push(data);
    };
    recorder.start(1_000);
    began = performance.now();
    // A page standing still is part of it too, at next to no work.
    timer = setInterval(() => {
      const now = performance.now();
      if (changed || (pointer && now - pointer.at < GLIDE_MS + RING_MS) || now - paintedAt > IDLE_MS) paint();
    }, 1_000 / frameRate);
  };

  return {
    /** What the page looks like now. */
    show(image: CanvasImageSource, width: number, height: number, page: number) {
      shown = { image, width, height, page };
      changed = true;
      if (!recorder && width && height) begin();
    },
    async showJpeg(data: string, page: number) {
      const image = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${data}`)).blob());
      const before = shown?.image;
      this.show(image, image.width, image.height, page);
      if (before instanceof ImageBitmap) before.close();
      return !full;
    },
    point(x: number, y: number, click: boolean) {
      const now = performance.now();
      const from = pointer ? pointerAt(now) : [x, y] as [number, number];
      pointer = { from, to: [x, y], at: now, click: click ? now : pointer?.click ?? null };
    },
    /** Keep how it looks right now. Returns how far in that is, in seconds. */
    moment(clicked: boolean): number {
      const at = recorder ? (performance.now() - began) / 1_000 : 0;
      const image = document.createElement('canvas');
      image.width = MOMENT_WIDTH;
      image.height = Math.round((canvas.height / canvas.width) * MOMENT_WIDTH);
      paint(clicked ? 'clicked' : 'plain');
      image.getContext('2d')!.drawImage(canvas, 0, 0, image.width, image.height);
      paint();
      moments.push({ at, image: new Promise(resolve => image.toBlob(blob => { image.width = 0; resolve(blob); }, 'image/jpeg', 0.92)) });
      return at;
    },
    isFull: () => full,
    /** The video, and the moments at these places side by side, numbered in order. */
    async stop(keep: number[] = []): Promise<RecorderResult | null> {
      clearInterval(timer);
      if (!recorder) return null;
      // How it ended stays up for a moment. The recording also leaves out a last picture with nothing after it.
      for (let left = Math.ceil(frameRate / 2); left; left--) {
        paint();
        await new Promise(resolve => setTimeout(resolve, 1_000 / frameRate));
      }
      const seconds = (performance.now() - began) / 1_000;
      if (recorder.state !== 'inactive') {
        const stopped = new Promise(resolve => { recorder!.onstop = resolve; });
        recorder.stop();
        await stopped;
      }
      for (const track of recorder.stream.getTracks()) track.stop();
      const kept: Array<{ at: number; image: ImageBitmap }> = [];
      for (const index of keep) {
        const { at, image } = moments[index] ?? {};
        const file = await image;
        if (file) kept.push({ at: at!, image: await createImageBitmap(file) });
      }
      let picture: Blob | null = null;
      if (kept.length) {
        const GAP = 16, LABEL = 34;
        const across = kept.length < 5 ? Math.min(2, kept.length) : 3;
        const { width, height } = kept[0].image;
        const sheet = document.createElement('canvas');
        sheet.width = across * (width + GAP) + GAP;
        sheet.height = Math.ceil(kept.length / across) * (height + LABEL + GAP) + GAP;
        const draw = sheet.getContext('2d', { alpha: false })!;
        draw.fillStyle = '#e4e4e7';
        draw.fillRect(0, 0, sheet.width, sheet.height);
        draw.fillStyle = '#18181b';
        draw.font = '600 22px system-ui, sans-serif';
        for (const [index, { at, image }] of kept.entries()) {
          const x = GAP + (index % across) * (width + GAP), y = GAP + Math.floor(index / across) * (height + LABEL + GAP);
          draw.fillText(`${index + 1}  ·  ${Math.floor(at / 60)}:${String(Math.floor(at % 60)).padStart(2, '0')}`, x + 2, y + 23);
          draw.drawImage(image, x, y + LABEL);
        }
        picture = await new Promise<Blob | null>(resolve => sheet.toBlob(resolve, 'image/jpeg', 0.85));
      }
      return { video: new Blob(chunks, { type: recorder.mimeType.split(';')[0] }), seconds, picture };
    },
  };
}
