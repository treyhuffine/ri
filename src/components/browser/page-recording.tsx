'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/system/button';
import { apiErrorText } from '@/lib/api/client';
import { uploadAttachment } from '@/lib/attachments/client';
import { recordedPage, type RecordedMoment } from '@/lib/browser/page-items';
import { createRecorder, RECORDER_OPTIONS, RECORDING_MOST_MS } from '@/lib/browser/page-recorder';
import type { AppDraftPart } from '@/lib/client/app-chat-intent';

/** A second click this soon is the same one. */
const SAME_MS = 600;
/** More than these and none of them can be read. */
const MOST_MOMENTS = 9;

interface Where { url: string; title: string }

/**
 * What the person does on a page, for the chat: a video, and since an agent
 * can't watch one, its moments in a picture with words. A moment is each click
 * as it's made, with the start and the end.
 */
export class PageRecording {
  readonly startedAt = Date.now();
  private readonly recorder = createRecorder(RECORDER_OPTIONS);
  private readonly moments: RecordedMoment[] = [];
  private clickedAt = 0;

  constructor(private readonly where: () => Where) {}

  /** What the page looks like now, and how wide it is in its own pixels. */
  show(image: CanvasImageSource, width: number, height: number, page: number): void {
    this.recorder.show(image, width, height, page);
    if (!this.moments.length) this.keep('start');
  }

  point(x: number, y: number, click: boolean, by: 'person' | 'agent'): void {
    this.recorder.point(x, y, click);
    if (!click || !this.moments.length || Date.now() - this.clickedAt < SAME_MS) return;
    this.clickedAt = Date.now();
    this.keep(by);
  }

  get full(): boolean { return this.recorder.isFull(); }

  private keep(kind: RecordedMoment['kind']): void { this.moments.push({ kind, at: this.recorder.moment(kind === 'person' || kind === 'agent'), ...this.where() }); }

  async finish(): Promise<AppDraftPart[]> {
    if (!this.moments.length) throw new Error('There was nothing on the page to record.');
    this.keep('end');
    const { moments } = this;
    const kept = moments.length <= MOST_MOMENTS ? [...moments.keys()] : Array.from({ length: MOST_MOMENTS }, (_, index) => Math.round((index * (moments.length - 1)) / (MOST_MOMENTS - 1)));
    const made = (await this.recorder.stop(kept))!;
    const words = recordedPage(made.seconds, kept.map(index => moments[index]), moments.length);
    const name = `${moments[0].title.slice(0, 60)} recording`.replace(/[\\/:*?"<>|.\s]+/g, ' ').trim();
    const [video, picture] = await Promise.all([
      uploadAttachment(new File([made.video], `${name}.${made.video.type === 'video/mp4' ? 'mp4' : 'webm'}`, { type: made.video.type })),
      uploadAttachment(new File([made.picture!], `${name} moments.jpg`, { type: 'image/jpeg' })),
    ]);
    return [{ type: 'file', attachment: video }, { type: 'file', attachment: picture }, { type: 'snippet', ...words }];
  }
}

/** Recording the page in front, and what's made of it once it stops. */
export function usePageRecording(where: Where, onDone: ((parts: AppDraftPart[]) => void) | undefined) {
  const [recording, setRecording] = useState<PageRecording | null>(null);
  const [saving, setSaving] = useState(false);
  const latest = useRef({ where, onDone });
  useEffect(() => { latest.current = { where, onDone }; });
  const running = useRef<PageRecording | null>(null);

  const stop = useCallback(async () => {
    const made = running.current;
    if (!made) return;
    running.current = null;
    setRecording(null);
    setSaving(true);
    try { latest.current.onDone?.(await made.finish()); }
    catch (cause) { toast.error(apiErrorText(cause)); }
    setSaving(false);
  }, []);
  const start = useCallback(() => {
    if (running.current) return;
    running.current = new PageRecording(() => latest.current.where);
    setRecording(running.current);
  }, []);
  // Leaving the Browser ends it, and what there is still goes to the chat.
  useEffect(() => () => { void stop(); }, [stop]);
  return { recording, saving, start, stop: () => void stop() };
}

/** How long it's been going, and the way to end it. */
export function StopRecording({ recording, saving, touch, onStop }: { recording: PageRecording | null; saving: boolean; touch?: boolean; onStop: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      if (recording.full || Date.now() - recording.startedAt > RECORDING_MOST_MS) onStop();
    }, 500);
    return () => clearInterval(timer);
  }, [recording, onStop]);
  if (!recording) return saving ? <span role="status" className="shrink-0 px-2 text-[13px] text-muted-foreground">Adding the recording</span> : null;
  const seconds = Math.max(0, Math.floor((now - recording.startedAt) / 1_000));
  return (
    <Button size={touch ? 'touch' : 'sm'} variant="secondary" className="shrink-0" aria-label="Stop recording" onClick={onStop}>
      <Square className="fill-red-500 stroke-red-500" aria-hidden />
      <span className="tabular-nums">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
      Stop
    </Button>
  );
}
