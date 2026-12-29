/**
 * A video of what a chat's agent does in the browser, for the person to watch.
 * The pictures are put together in a small browser of its own, so a page being
 * recorded isn't slowed down, and a browser that closes doesn't take the video
 * with it.
 */
import { chromium } from 'playwright-core';
import { ActionError } from '@/lib/actions/types';
import { saveAttachment } from '@/lib/attachments/save';
import type { Attachment } from '@/db/types';
import { processState } from '@/lib/process-state';
import { isBlankPage } from './address';
import { resolveChromium } from './chromium';
import { getConfiguredChromiumPath } from './config';
import { personUsedSince } from './control';
import { createRecorder, RECORDER_OPTIONS, RECORDING_FRAME_RATE, RECORDING_MOST_MS, RECORDING_WIDTH } from './page-recorder';
import { picturesOf } from './peek';
import { isOpen, tabOf, watchWork, workOf } from './runtime';

/** One nobody asks for is let go of. */
const UNCLAIMED_MS = 10 * 60_000;
/** A page that's stuck or asking something ends without one. */
const LAST_LOOK_MS = 3_000;

interface Finished { data: Buffer; type: string; seconds: number; title: string; /** The person started using the tab, and what they do there is theirs. */ taken: boolean }
interface Recording { finish: () => void; finished: Promise<Finished | null> }
const recordings = processState('browser.recordings', () => new Map<string, Recording | null>());

export async function startRecording(chat: string): Promise<void> {
  if (recordings.has(chat)) throw new ActionError('conflict', 'You\'re already recording.', 'Stop that one first.');
  recordings.set(chat, null);
  try { recordings.set(chat, await record(chat)); }
  catch (error) { recordings.delete(chat); throw error; }
}

async function record(chat: string): Promise<Recording> {
  const { executablePath } = resolveChromium(getConfiguredChromiumPath()) ?? {};
  const browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage();
  const recorder = await page.evaluateHandle(createRecorder, RECORDER_OPTIONS);
  const over = new AbortController();
  const finish = () => over.abort();
  browser.once('disconnected', finish);
  const stopWatching = watchWork(chat, at => { if (at) void recorder.evaluate((own, { x, y, click }) => own.point(x, y, click), at).catch(() => {}); });
  const last = setTimeout(finish, RECORDING_MOST_MS);
  const startedAt = Date.now();
  let title = '';
  let taken = false;

  const finished = (async (): Promise<Finished | null> => {
    try {
      const pictures = picturesOf(chat, { everyMs: 1_000 / RECORDING_FRAME_RATE, quality: 85, maxWidth: RECORDING_WIDTH, maxHeight: RECORDING_WIDTH }, () => {}, over.signal);
      for await (const picture of pictures) {
        if (!picture) continue;
        const work = workOf(chat);
        if (work && !work.page.isClosed() && personUsedSince(tabOf(work.page), startedAt)) { taken = true; break; }
        title = picture.title || title;
        if (!await recorder.evaluate((own, { data, width }) => own.showJpeg(data, width), picture)) break;
      }
      // What it did last is what the video is for, and a picture of that may not have come yet.
      const end = taken ? null : await lastLook(chat, startedAt);
      if (end) await recorder.evaluate((own, { data, width }) => own.showJpeg(data, width), end);
      const video = await recorder.evaluate(async own => {
        const made = await own.stop();
        if (!made) return null;
        const url = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(made.video); });
        return { data: url.slice(url.indexOf(',') + 1), type: made.video.type, seconds: made.seconds };
      });
      return video && { ...video, data: Buffer.from(video.data, 'base64'), title, taken };
    } finally {
      clearTimeout(last);
      stopWatching();
      await browser.close().catch(() => {});
    }
  })();
  finished.catch(() => {}).then(() => setTimeout(() => { if (recordings.get(chat)?.finished === finished) recordings.delete(chat); }, UNCLAIMED_MS).unref());
  return { finish, finished };
}

async function lastLook(chat: string, startedAt: number): Promise<{ data: string; width: number } | null> {
  const work = workOf(chat);
  if (!work || !isOpen(work.session) || work.page.isClosed() || isBlankPage(work.page.url())) return null;
  try {
    const picture = await work.page.screenshot({ type: 'jpeg', quality: 85, scale: 'css', caret: 'initial', timeout: LAST_LOOK_MS });
    // The person may have stepped in meanwhile.
    if (personUsedSince(tabOf(work.page), startedAt)) return null;
    return { data: picture.toString('base64'), width: await work.page.evaluate(() => innerWidth) };
  } catch { return null; }
}

/** End it, and keep the video as an attachment. */
export async function stopRecording(chat: string): Promise<{ attachment: Attachment; seconds: number; ended?: string }> {
  const recording = recordings.get(chat);
  if (!recording) throw new ActionError('conflict', 'Nothing is being recorded.', 'Start a recording first, then do what it should show.');
  recordings.delete(chat);
  recording.finish();
  const made = await recording.finished.catch((error: unknown) => { throw new ActionError('unsupported', `The recording didn't work: ${error instanceof Error ? error.message : String(error)}`); });
  if (!made) throw new ActionError('conflict', 'There was nothing to record.', 'Open a page, start again, and then do what it should show.');
  const name = made.title.slice(0, 60).replace(/[\\/:*?"<>|.\s]+/g, ' ').trim();
  const attachment = await saveAttachment({ data: made.data, originalName: `${name || 'Browser'} recording.${made.type === 'video/mp4' ? 'mp4' : 'webm'}`, mimeType: made.type });
  return { attachment, seconds: Math.round(made.seconds), ...(made.taken ? { ended: 'It ended when the person started using the tab. Start another for what comes after.' } : {}) };
}
